pub mod adult_block;
mod allowances;
mod applocks;
pub mod attention;
pub mod attention_agent;
pub mod background;
mod blockedpage;
mod blockreasons;
pub mod browser;
pub(crate) mod camera;
pub mod capabilities;
pub mod cli;
mod clock;
pub mod database;
mod desktop_settings;
pub mod dns_proxy;
pub(crate) mod engine;
pub(crate) mod engine_lock;
pub mod focus;
mod frozen;
pub mod integrity;
pub mod ipc;
pub mod launch;
mod lifecycle;
pub mod lifecycle_log;
mod locks;
pub mod macos_hosts;
pub mod models;
mod notifications;
pub mod platform;
pub mod pomodoro;
pub mod privileged_helper;
mod quit;
mod rewards;
mod schedules;
pub mod screen_time;
mod sessions;
mod settings;
mod setup;
mod stats;
mod tamper;
pub mod tray;
pub mod updater;
pub mod websites;
pub mod windows_firewall;
pub mod windows_hosts;
use ipc::IpcClient;
use models::{Action, Snapshot};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};

#[derive(Default)]
struct ExitApproved(AtomicBool);

pub(crate) struct ManagedGuiLock(pub Mutex<Option<GuiLock>>);

impl ManagedGuiLock {
    pub(crate) fn release(&self) {
        if let Ok(mut guard) = self.0.lock() {
            drop(guard.take());
        }
    }
}

pub struct GuiLock {
    file: std::fs::File,
    path: std::path::PathBuf,
}

impl GuiLock {
    pub fn try_acquire(dir: &std::path::Path) -> Option<Self> {
        use fs2::FileExt;
        let _ = std::fs::create_dir_all(dir);
        let lock_path = dir.join("gui.lock");
        for _ in 0..3 {
            if let Ok(file) = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(&lock_path)
            {
                if file.try_lock_exclusive().is_ok() {
                    use std::io::{Seek, SeekFrom, Write};
                    let mut f = file;
                    let _ = f.set_len(0);
                    let _ = f.seek(SeekFrom::Start(0));
                    let _ = writeln!(f, "{}", std::process::id());
                    let _ = f.flush();
                    // On Windows, write the PID to an unlocked sidecar file (gui.pid)
                    // so that monitoring processes can read the PID without triggering
                    // mandatory byte-range lock violations (ERROR_LOCK_VIOLATION).
                    let _ =
                        std::fs::write(dir.join("gui.pid"), format!("{}\n", std::process::id()));
                    return Some(Self {
                        file: f,
                        path: lock_path,
                    });
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        None
    }
}

impl Drop for GuiLock {
    fn drop(&mut self) {
        let _ = self.file.set_len(0);
        let _ = std::fs::remove_file(&self.path);
        let _ = std::fs::remove_file(self.path.with_file_name("gui.pid"));
    }
}
/// M6: whether the main window was auto-hidden at this launch
/// (login launch, idle, no user login preference — see
/// `quit::login_window_action`). While set, the idle tray menu
/// also offers "Show Preelock"; cleared by `show_window`.
#[derive(Default)]
struct StartHidden(AtomicBool);
use tauri::Manager;

pub(crate) fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

// Run native work off the event loop via authenticated IPC to `--background`.
#[tauri::command]
async fn snapshot(app: tauri::AppHandle) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<IpcClient>().snapshot())
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
fn integrity_status(app: tauri::AppHandle) -> integrity::IntegrityStatus {
    integrity::current_integrity(&app)
}

fn enforce_action_integrity_with_status(
    status: &integrity::IntegrityStatus,
    action: &Action,
    is_currently_paused: bool,
) -> Result<(), String> {
    if !status.valid && integrity::action_blocked_for_tamper(action, is_currently_paused) {
        return Err(status.summary.clone());
    }
    Ok(())
}

fn enforce_action_integrity(app: &tauri::AppHandle, action: &Action) -> Result<(), String> {
    let status = if integrity::action_requires_fresh_integrity_check(action) {
        integrity::refresh_app_integrity(app)
    } else {
        integrity::current_integrity(app)
    };
    if status.valid {
        return Ok(());
    }
    let is_paused = if matches!(action, Action::TogglePower) {
        let client = app.state::<IpcClient>();
        client
            .snapshot()
            .or_else(|_| {
                crate::cli::load_snapshot_readonly(&crate::cli::db_path(client.data_dir()))
            })
            .map(|snap| snap.preferences.paused)
            .unwrap_or(false)
    } else {
        false
    };
    enforce_action_integrity_with_status(&status, action, is_paused)
}

#[tauri::command]
async fn execute(action: Action, app: tauri::AppHandle) -> Result<Snapshot, String> {
    let app_for_task = app.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        enforce_action_integrity(&app_for_task, &action)?;
        let client = app_for_task.state::<IpcClient>();
        if matches!(
            &action,
            Action::TogglePower | Action::SetPower { enabled: true }
        ) && client.ping().is_err()
        {
            let db_path = crate::cli::db_path(client.data_dir());
            if crate::cli::load_snapshot_readonly(&db_path)?
                .preferences
                .paused
            {
                background::manual_restart_background(client.data_dir())?;
            }
        }
        client.execute(action)
    })
    .await
    .map_err(|e| e.to_string())??;
    // Keep open-at-login in sync with session AND schedule state (step
    // 6a): registered while a session is active or any schedule is
    // enabled, removed otherwise.
    sync_login_for_sessions(&app);
    Ok(snapshot)
}

fn cancel_session_when_engine_down(
    data_dir: &std::path::Path,
    id: &str,
) -> Result<Snapshot, String> {
    let path = crate::cli::db_path(data_dir);
    let mut db = crate::database::Database::open(&path)?;
    let mut data = db.load()?;
    let now = crate::clock::now();
    let s = data
        .sessions
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(|| "Session not found.".to_string())?;
    if matches!(
        s.status,
        models::Status::Running | models::Status::Paused | models::Status::Preparing
    ) {
        s.status = models::Status::Ended;
        s.ended_at = Some(now);
        s.deadline_ms = None;
        s.grace_until_ms = None;
        s.preparing_since_ms = None;
        s.preparing_error = None;
        s.preparing_had_connected_browser = false;
        s.extension_bypassed = false;
        s.browser_fail_closed = false;
        crate::rewards::clear(s);
        crate::locks::clear_state(&mut s.lock_state);
        s.report.enforcement = "Cancelled after background engine error".into();
        s.report.active_app.clear();
        s.report.camera_status = "off".into();
        s.report.event(
            now,
            "cancelled_on_error",
            "Session cancelled because background engine was unavailable.",
        );
        db.save(&data)?;
        let _ = crate::lifecycle::write_session_checkpoint(
            &path.with_extension("lifecycle.json"),
            crate::lifecycle::current_boot_id(),
            crate::lifecycle::ending(),
            None,
        );
    }
    clear_session_blocks_from_store(data_dir)?;
    Ok(data)
}

#[tauri::command]
async fn cancel_errored_session(id: String, app: tauri::AppHandle) -> Result<Snapshot, String> {
    let app_for_task = app.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let client = app_for_task.state::<IpcClient>();
        if client
            .ping_with_timeout(std::time::Duration::from_millis(1500))
            .is_ok()
        {
            return client.execute(Action::EndSession {
                id,
                password: None,
                challenge_answer: None,
            });
        }
        let dir = client.data_dir().to_path_buf();
        crate::background::stop_background(&dir);
        cancel_session_when_engine_down(&dir, &id)
    })
    .await
    .map_err(|e| e.to_string())??;
    sync_login_for_sessions(&app);
    Ok(snapshot)
}

pub(crate) fn login_registration_decision(app: &tauri::AppHandle) -> bool {
    let user_pref = app
        .path()
        .app_data_dir()
        .map(|dir| crate::settings::login_user_pref_enabled(&dir))
        .unwrap_or(false);
    app.state::<IpcClient>()
        .snapshot()
        .map(|snapshot| {
            let has_active = !snapshot.preferences.paused
                && snapshot.sessions.iter().any(|s| {
                    matches!(
                        s.status,
                        models::Status::Running
                            | models::Status::Paused
                            | models::Status::Preparing
                    )
                });
            crate::schedules::login_registration_needed(has_active, &snapshot.schedules, user_pref)
        })
        .unwrap_or(user_pref)
}

fn sync_login_for_sessions(app: &tauri::AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    let register = login_registration_decision(app);
    if register {
        if let Err(e) = desktop_settings::login(true) {
            log::warn!("Could not enable open-at-login: {e}");
        }
    } else {
        if let Err(e) = desktop_settings::login(false) {
            log::warn!("Could not disable open-at-login: {e}");
        }
        // The supervisor is not the open-at-login preference above: it must
        // stay registered even with no session, because it is what reopens the
        // GUI and resumes an active session when the user signs back in after
        // a restart or shutdown. It opens no window unless a session is live.
        if let Err(e) = crate::platform::ensure_background_login() {
            log::warn!("Could not keep the background supervisor registered at sign-in: {e}");
        }
    }
}
#[tauri::command]
async fn block_attempts(app: tauri::AppHandle) -> Result<Vec<crate::stats::BlockAttempt>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<IpcClient>().block_attempts())
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn export_statistics(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<IpcClient>().export_statistics())
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn delete_statistics(app: tauri::AppHandle) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<IpcClient>().delete_statistics())
        .await
        .map_err(|e| e.to_string())?
}
/// Screen Time row icon: the app's real icon as a base64 PNG (macOS
/// only), or null when the app has no resolvable icon. AppKit icon work
/// dispatches to the main thread inside the native call, so this is safe
/// off the event loop like the other commands. The frontend falls back to
/// a letter tile on null.
#[tauri::command]
async fn get_app_icon(identity: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || platform::app_icon(&identity))
        .await
        .ok()
        .flatten()
}
#[tauri::command]
fn capabilities() -> Vec<capabilities::Capability> {
    capabilities::list()
}
#[tauri::command]
async fn installed_applications() -> Result<Vec<platform::Application>, String> {
    tauri::async_runtime::spawn_blocking(platform::installed_applications)
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn focus_setup(
    app: tauri::AppHandle,
    browser_id: Option<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let applications = platform::applications().unwrap_or_default();
        let mut browsers: Vec<_> = applications
            .iter()
            .filter(|a| focus::supported_browser(&a.id))
            .cloned()
            .collect();
        for installed in platform::installed_browsers() {
            if focus::supported_browser(&installed.id)
                && !browsers
                    .iter()
                    .any(|b| b.id.eq_ignore_ascii_case(&installed.id))
            {
                browsers.push(installed);
            }
        }
        let extension_directory = if cfg!(debug_assertions) {
            setup::extension_dir(&app)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default()
        } else {
            String::new()
        };
        let default_browser = setup::default_browser_id();
        // Default to the first known browser, matching the wizard's dropdown.
        let browser_id = browser_id
            .filter(|s| !s.is_empty())
            .or_else(|| browsers.first().map(|b| b.id.clone()))
            .unwrap_or_default();
        let setup_info = app.state::<IpcClient>().browser_setup_info(browser_id)?;
        Ok(serde_json::json!({
            "platform":platform::name(),
            "native_available":platform::supported(),
            "applications":applications,
            "browsers":browsers,
            "camera_permission":platform::camera_permission(),
            "accessibility_permission":platform::web_permission(),
            "browser":setup_info.browser,
            "connected_browsers":setup_info.connected_browsers,
            "pairing_token":setup_info.pairing_token,
            "extension_directory":extension_directory,
            "default_browser":default_browser
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn open_setup(
    app: tauri::AppHandle,
    target: String,
    browser_id: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || setup::open(&app, &target, &browser_id))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
fn request_camera() -> Result<(), String> {
    platform::request_camera()
}
#[tauri::command]
async fn reset_browser_pairing(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<IpcClient>().reset_browser_pairing())
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn settings_action(
    app: tauri::AppHandle,
    action: settings::SettingsAction,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || settings::run(&app, action))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
fn dns_proxy_status() -> serde_json::Value {
    dns_proxy::get_status()
}
#[tauri::command]
fn get_dns_consent() -> Option<bool> {
    dns_proxy::has_user_consent()
}
#[tauri::command]
fn set_dns_consent(granted: bool) -> Result<(), String> {
    dns_proxy::set_user_consent(granted)
}
#[tauri::command]
fn is_native_blocking_setup_required() -> bool {
    dns_proxy::is_admin_setup_required()
}
#[tauri::command]
fn setup_native_blocking() -> Result<(), String> {
    dns_proxy::run_admin_setup()
}
#[tauri::command]
fn is_privileged_helper_installed() -> bool {
    let installed = privileged_helper::is_helper_installed();
    log::info!("[COMMAND] is_privileged_helper_installed -> {installed}");
    installed
}
#[tauri::command]
fn install_privileged_helper() -> Result<(), String> {
    log::info!("[COMMAND] install_privileged_helper invoked");
    let result = privileged_helper::run_admin_install_helper();
    match &result {
        Ok(()) => log::info!("[COMMAND] install_privileged_helper succeeded"),
        Err(e) => log::error!("[COMMAND] install_privileged_helper failed: {e}"),
    }
    result
}
fn enforce_helper_uninstall_allowed(data_dir: &std::path::Path) -> Result<(), String> {
    let check = crate::cli::uninstall_check_in_dir(data_dir);
    if !check.allowed {
        return Err(
            "Cannot uninstall the blocking helper during an active strict focus session.".into(),
        );
    }
    Ok(())
}

fn uninstall_privileged_helper_core(
    data_dir: &std::path::Path,
    uninstall: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    enforce_helper_uninstall_allowed(data_dir)?;
    uninstall()
}

#[tauri::command]
fn uninstall_privileged_helper(app: tauri::AppHandle) -> Result<(), String> {
    log::info!("[COMMAND] uninstall_privileged_helper invoked");
    let data_dir = app.state::<IpcClient>().data_dir().to_path_buf();
    let result = uninstall_privileged_helper_core(&data_dir, privileged_helper::uninstall_helper);
    match &result {
        Ok(()) => log::info!("[COMMAND] uninstall_privileged_helper succeeded"),
        Err(e) => log::error!("[COMMAND] uninstall_privileged_helper failed: {e}"),
    }
    result
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct SessionControlGuards {
    pub session_id: String,
    pub committed: bool,
    pub frozen: bool,
    pub stuck: bool,
    pub show_continue_without_extension: bool,
    pub show_cancel_session: bool,
    pub problem_text: Option<String>,
    pub can_pause: bool,
    pub can_resume: bool,
    pub can_end: bool,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct SecurityGuards {
    pub strict_live: bool,
    pub strict_apps_locked: bool,
    pub strict_sites_locked: bool,
    pub strict_adult_locked: bool,
    pub strict_lock_ids: Vec<String>,
    pub locked_schedule_ids: Vec<String>,
    pub session_controls: Option<SessionControlGuards>,
    pub integrity_valid: bool,
    pub integrity_summary: String,
}

fn is_live_session_status(status: &models::Status) -> bool {
    matches!(
        status,
        models::Status::Running | models::Status::Paused | models::Status::Preparing
    )
}

fn has_youtube_rules(focus: &crate::focus::FocusConfig) -> bool {
    !focus.youtube_blocked_channels.is_empty()
        || !focus.youtube_allowed_channels.is_empty()
        || focus.youtube_study_mode
        || focus.youtube_block_entertainment
        || focus.youtube_allow_watch_later
}

fn session_needs_browser(focus: &crate::focus::FocusConfig) -> bool {
    !focus.general_internet
        || !focus.domains.is_empty()
        || (focus.mode != crate::focus::Mode::Standard && !focus.browser_app.is_empty())
        || !focus.attention.work_domains.is_empty()
        || has_youtube_rules(focus)
        || (focus.frozen.enabled && !focus.browser_app.is_empty())
}

fn schedule_locked_active(schedule: &crate::schedules::Schedule, now_ms: i64) -> bool {
    if !(crate::schedules::locked_and_active(schedule, now_ms)
        || crate::schedules::lock_gate_active(schedule, now_ms))
    {
        return false;
    }
    if schedule.lock_state.delay_for.as_deref() == Some("change")
        && schedule
            .lock_state
            .delay_until_ms
            .is_some_and(|until| until <= now_ms)
    {
        return false;
    }
    true
}

fn compute_session_controls(
    session: &models::Session,
    browser: Option<&crate::browser::BrowserStatus>,
    now_ms: i64,
    is_engine_down: bool,
) -> SessionControlGuards {
    let committed = session.focus.mode != crate::focus::Mode::Standard;
    let frozen = session.focus.frozen.enabled;

    let (stuck, show_continue_without_extension, show_cancel_session, problem_text) = if session
        .status
        != models::Status::Preparing
    {
        if !matches!(
            session.status,
            models::Status::Running | models::Status::Paused
        ) {
            (false, false, false, None)
        } else {
            let post_start_err = if is_engine_down {
                "Background engine unavailable — blocking is paused or stuck. Cancel session to clear all blocks.".to_string()
            } else {
                session
                    .preparing_error
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .to_string()
            };
            if post_start_err.is_empty() {
                (false, false, false, None)
            } else {
                (true, false, true, Some(post_start_err))
            }
        }
    } else {
        let full_duration_ms = u64::from(session.duration_minutes) * 60_000;
        let zero_elapsed = session.started_at.is_none()
            && session.focused_ms == 0
            && session.remaining_ms >= full_duration_ms;
        if !zero_elapsed && !is_engine_down {
            (false, false, false, None)
        } else {
            let preparing_err = session
                .preparing_error
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_string();
            let browser_err = browser.map(|b| b.error.trim()).unwrap_or("");
            let elapsed_preparing_ms = session
                .preparing_since_ms
                .map(|since| now_ms.saturating_sub(since));
            let timed_out_preparing = elapsed_preparing_ms.is_none_or(|elapsed| elapsed >= 15_000);
            let problem = if is_engine_down {
                "Background engine unavailable — session cannot start.".to_string()
            } else if !preparing_err.is_empty() {
                preparing_err
            } else if !browser_err.is_empty() {
                format!("Extension acknowledgement not received: {browser_err}")
            } else if timed_out_preparing {
                "Session did not finish preparing within 15 seconds.".to_string()
            } else {
                String::new()
            };
            if problem.is_empty() {
                (false, false, false, None)
            } else {
                let has_extension_features =
                    has_youtube_rules(&session.focus) || session_needs_browser(&session.focus);
                let was_connected_at_start = session.preparing_had_connected_browser;
                let lower = problem.to_ascii_lowercase();
                let non_extension_issue = is_engine_down
                    || lower.contains("helper")
                    || lower.contains("browser not detected")
                    || lower.contains("website not detected")
                    || lower.contains("dns")
                    || lower.contains("permission")
                    || lower.contains("background engine");
                let browser_connected = browser.is_some_and(|b| b.connected);
                let extension_unreachable = !browser_connected
                    || !browser_err.is_empty()
                    || lower.contains("extension acknowledgement not received")
                    || lower.contains("extension");
                let show_continue = zero_elapsed
                    && has_extension_features
                    && was_connected_at_start
                    && !non_extension_issue
                    && extension_unreachable;
                (true, show_continue, true, Some(problem))
            }
        }
    };

    let can_pause =
        session.status == models::Status::Running && session.allow_pause && !committed && !frozen;
    let can_resume = session.status == models::Status::Paused;
    let can_end =
        is_live_session_status(&session.status) && !committed && !frozen && !show_cancel_session;

    SessionControlGuards {
        session_id: session.id.clone(),
        committed,
        frozen,
        stuck,
        show_continue_without_extension,
        show_cancel_session,
        problem_text,
        can_pause,
        can_resume,
        can_end,
    }
}

pub fn compute_security_guards(
    snapshot: &Snapshot,
    now_ms: i64,
    is_engine_down: bool,
) -> SecurityGuards {
    let strict_live = snapshot
        .sessions
        .iter()
        .any(|s| is_live_session_status(&s.status) && s.focus.mode == crate::focus::Mode::Strict);
    let strict_apps_locked = snapshot.strict_apps.strict
        && snapshot
            .strict_apps
            .ends_at_ms
            .is_some_and(|ends_at| now_ms < ends_at);
    let strict_sites_locked = snapshot.strict_sites.strict
        && snapshot
            .strict_sites
            .ends_at_ms
            .is_some_and(|ends_at| now_ms < ends_at);
    let strict_adult_locked = snapshot.adult_block.strict;
    let strict_lock_ids = snapshot
        .app_locks
        .iter()
        .filter(|lock| {
            crate::applocks::strict_active(lock, now_ms)
                || match lock.kind {
                    crate::allowances::TargetKind::App => strict_apps_locked,
                    crate::allowances::TargetKind::Site => strict_sites_locked,
                }
        })
        .map(|lock| lock.id.clone())
        .collect();
    let locked_schedule_ids = snapshot
        .schedules
        .iter()
        .filter(|s| schedule_locked_active(s, now_ms))
        .map(|s| s.id.clone())
        .collect();
    let session_controls = snapshot
        .sessions
        .iter()
        .find(|s| is_live_session_status(&s.status))
        .map(|session| {
            compute_session_controls(session, snapshot.browser.as_ref(), now_ms, is_engine_down)
        });

    SecurityGuards {
        strict_live,
        strict_apps_locked,
        strict_sites_locked,
        strict_adult_locked,
        strict_lock_ids,
        locked_schedule_ids,
        session_controls,
        integrity_valid: true,
        integrity_summary: String::new(),
    }
}

#[tauri::command]
async fn security_guards(
    app: tauri::AppHandle,
    is_engine_down: bool,
) -> Result<SecurityGuards, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let client = app.state::<IpcClient>();
        let snapshot = if is_engine_down {
            let db_path = crate::cli::db_path(client.data_dir());
            crate::cli::load_snapshot_readonly(&db_path).unwrap_or_default()
        } else {
            match client.snapshot() {
                Ok(snap) => snap,
                Err(_) => {
                    let db_path = crate::cli::db_path(client.data_dir());
                    crate::cli::load_snapshot_readonly(&db_path).unwrap_or_default()
                }
            }
        };
        let mut guards = compute_security_guards(&snapshot, crate::clock::now(), is_engine_down);
        let integrity = integrity::current_integrity(&app);
        guards.integrity_valid = integrity.valid;
        guards.integrity_summary = integrity.summary;
        Ok(guards)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn get_system_blocking_status() -> serde_json::Value {
    privileged_helper::get_system_blocking_status()
}
fn surviving_non_session_blocks_in_store(data_dir: &std::path::Path) -> (Vec<String>, bool) {
    let db_path = crate::cli::db_path(data_dir);
    let Ok(snapshot) = crate::cli::load_snapshot_readonly(&db_path) else {
        return (Vec::new(), false);
    };
    if snapshot.preferences.paused {
        return (Vec::new(), false);
    }
    let now = crate::clock::now();
    let day_ms = crate::screen_time::local_day_start_ms(now);
    let mut domains = crate::allowances::exhausted_site_rules(&snapshot.allowances, now);
    domains.extend(crate::applocks::locked_site_rules(
        &snapshot.app_locks,
        &snapshot.screen_time_usage,
        day_ms,
        now,
    ));
    let mut normalized: Vec<String> = domains
        .into_iter()
        .map(|d| crate::dns_proxy::normalize_domain(&d))
        .filter(|d| !d.is_empty())
        .collect();
    normalized.sort();
    normalized.dedup();
    (normalized, snapshot.adult_block.enabled)
}

fn clear_session_blocks_from_store(data_dir: &std::path::Path) -> Result<(), String> {
    let (surviving_app_locks, surviving_adult) = surviving_non_session_blocks_in_store(data_dir);
    if surviving_app_locks.is_empty() && !surviving_adult {
        #[cfg(all(not(test), any(target_os = "macos", target_os = "windows")))]
        let _ = crate::dns_proxy::handle_policy_update(None);
    }
    privileged_helper::clear_session_blocks_preserving(&surviving_app_locks, surviving_adult)
}

fn flush_system_blocks_core(data_dir: &std::path::Path) -> Result<(), String> {
    log::info!("[COMMAND] flush_system_blocks invoked (session-only)");
    let client = IpcClient::new(data_dir);
    let engine_alive = client
        .ping_with_timeout(std::time::Duration::from_millis(1000))
        .is_ok();
    let live_session = active_session_for_quit(data_dir);
    if engine_alive && live_session {
        return Err(
            "A focus session is currently active. End the session instead of flushing blocks."
                .into(),
        );
    }
    if live_session {
        mark_sessions_completed(data_dir, None);
        let db_path = crate::cli::db_path(data_dir);
        let _ = crate::lifecycle::write_session_checkpoint(
            &db_path.with_extension("lifecycle.json"),
            crate::lifecycle::current_boot_id(),
            crate::lifecycle::ending(),
            None,
        );
    }
    clear_session_blocks_from_store(data_dir)
}

#[tauri::command]
async fn flush_system_blocks(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<IpcClient>().data_dir().to_path_buf();
        flush_system_blocks_core(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Engine-free escape for a wedged background engine: end every live
/// session through the direct-store path (the same write the watchdog and
/// the startup safety net use), drop the recovery checkpoint so nothing can
/// "expect a resume", then clear ONLY the `"session"` owner's OS blocks
/// (timed app locks and adult blocking survive). No IPC — this is what
/// the engine-down banner escape buttons call, and it must work with no
/// engine at all.
fn cancel_stuck_session_core(data_dir: &std::path::Path) -> Result<(), String> {
    log::info!("[COMMAND] cancel_stuck_session invoked");
    mark_sessions_completed(data_dir, None);
    let db_path = crate::cli::db_path(data_dir);
    let _ = crate::lifecycle::write_session_checkpoint(
        &db_path.with_extension("lifecycle.json"),
        crate::lifecycle::current_boot_id(),
        crate::lifecycle::ending(),
        None,
    );
    clear_session_blocks_from_store(data_dir)
}
#[tauri::command]
async fn cancel_stuck_session(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<IpcClient>().data_dir().to_path_buf();
        cancel_stuck_session_core(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn prepare_store_for_clean_restart(data_dir: &std::path::Path) {
    if quit_store_state(data_dir) == QuitStoreState::StuckPhantom {
        mark_sessions_completed(data_dir, None);
        let db_path = crate::cli::db_path(data_dir);
        let _ = crate::lifecycle::write_session_checkpoint(
            &db_path.with_extension("lifecycle.json"),
            crate::lifecycle::current_boot_id(),
            crate::lifecycle::ending(),
            None,
        );
        let _ = clear_session_blocks_from_store(data_dir);
    }
}

#[tauri::command]
async fn restart_background_engine(app: tauri::AppHandle) -> Result<(), String> {
    log::info!("[COMMAND] restart_background_engine invoked by user");
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<IpcClient>().data_dir().to_path_buf();
        prepare_store_for_clean_restart(&dir);
        background::manual_restart_background(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn turn_preelock_off_core(data_dir: &std::path::Path) -> Result<(models::Snapshot, bool), String> {
    let client = IpcClient::new(data_dir);
    if let Ok(snap) = client.execute_with_timeout(
        Action::SetPower { enabled: false },
        std::time::Duration::from_secs(4),
    ) {
        return Ok((snap, false));
    }

    log::warn!("[COMMAND] turn_preelock_off: engine unresponsive/slow; applying fallback off");
    if !cfg!(test) {
        background::stop_background(data_dir);
    }

    let mut cleanup_errors = Vec::new();
    if let Err(error) = privileged_helper::unblock_everything("Preelock turned off") {
        cleanup_errors.push(error);
    }
    #[cfg(all(not(test), any(target_os = "macos", target_os = "windows")))]
    if let Err(error) = crate::dns_proxy::handle_policy_update(None) {
        cleanup_errors.push(error);
    }

    let db_path = crate::cli::db_path(data_dir);
    let mut db = crate::database::Database::open(&db_path)?;
    let mut data = db.load()?;
    data.preferences.paused = true;
    db.save(&data)?;

    if !cleanup_errors.is_empty() {
        return Err(format!(
            "Preelock was turned off, but blocking cleanup failed: {}",
            cleanup_errors.join("; ")
        ));
    }

    Ok((data, true))
}

#[tauri::command]
async fn turn_preelock_off(app: tauri::AppHandle) -> Result<models::Snapshot, String> {
    log::info!("[COMMAND] turn_preelock_off invoked by user");
    let app_for_notice = app.clone();
    let (snapshot, used_fallback) = tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<IpcClient>().data_dir().to_path_buf();
        turn_preelock_off_core(&dir)
    })
    .await
    .map_err(|e| e.to_string())??;

    if used_fallback {
        show_in_window(
            &app_for_notice,
            "Preelock turned off",
            "Background engine did not respond in time; blocking was cleared directly.",
        );
    } else {
        show_in_window(&app_for_notice, "Preelock turned off", "Blocking paused.");
    }
    Ok(snapshot)
}
fn show_window(app: &tauri::AppHandle) {
    log::info!("lifecycle event=window_show");
    // M6: the window is visible again, so later tray-menu rebuilds
    // use the normal menu (no "Show Preelock" item).
    if let Some(hidden) = app.try_state::<StartHidden>() {
        hidden.0.store(false, Ordering::Release);
    }
    platform::activate_app();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// M6: tray menu for the current state. A live session shows the
/// timer (shared `tray::build_menu`); idle normally shows only
/// Quit — except while the main window is auto-hidden after a
/// login launch, where the menu also offers "Show Preelock" so
/// the window stays reachable without relaunching (on Windows
/// there is no Dock Reopen event to fall back on). Once the
/// window is shown, `show_window` clears the flag and later
/// rebuilds use the normal menu.
fn build_menu_for_state(
    app: &tauri::AppHandle,
    live: Option<&models::Session>,
    start_hidden: bool,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    if live.is_some() || !start_hidden {
        return crate::tray::build_menu(app, live);
    }
    let show = tauri::menu::MenuItem::with_id(app, "show", "Show Preelock", true, None::<&str>)?;
    let quit = tauri::menu::MenuItem::with_id(app, "quit", "Quit Preelock", true, None::<&str>)?;
    tauri::menu::Menu::with_items(app, &[&show, &quit])
}
fn notify_with_app_prefs(app: &tauri::AppHandle, title: &str, body: &str) {
    let (enabled, sound, volume) = app
        .try_state::<IpcClient>()
        .and_then(|c| c.ping_for_quit().ok().map(|p| p.notification_prefs))
        .unwrap_or((true, true, 50));
    if enabled {
        desktop_settings::notify(title, body);
        if sound {
            desktop_settings::sound(volume);
        }
    }
}
/// The Tauri event name the window listens on for messages it must show
/// itself. Pinned by a test because the other half of the contract is a
/// string in `src/components/AppNotice.tsx`: if either side is renamed, the
/// notification silently stops appearing in the window again.
pub(crate) const NOTICE_EVENT: &str = "preelock-notice";

/// Tell the window to show `title`/`body` itself.
///
/// Needed because macOS will not present a banner for the app that is already
/// frontmost: it asks the delegate, the delegate answers, and nothing appears
/// (measured directly, `event=notification_present active=1` with no banner,
/// for both `.banner` and `.alert`). Any message the user can only trigger
/// from inside the window — a refused close, a refused quit — therefore has
/// to be shown in the window, or it is heard and never seen.
///
/// Best effort: a closed or not-yet-created window simply means the OS
/// notification carried the message, which is the right outcome when some
/// other app has focus.
pub(crate) fn show_in_window(app: &tauri::AppHandle, title: &str, body: &str) {
    use tauri::Emitter;
    if let Err(error) = app.emit(
        NOTICE_EVENT,
        serde_json::json!({ "title": title, "body": body }),
    ) {
        log::debug!("[NOTICE] could not reach the window: {error}");
    }
}
fn blocked_quit(app: &tauri::AppHandle) {
    show_window(app);
    let (title, body) = (
        "Session in progress",
        "Finish your focus session before closing Preelock.",
    );
    // The window is shown by this very action, so Preelock is the active app
    // and the OS banner will be suppressed. Show it in the window as well;
    // the notification still goes out for the cases where Preelock is not
    // frontmost (tray menu, Cmd+Q from another app).
    show_in_window(app, title, body);
    notify_with_app_prefs(app, title, body);
}

/// Marks live sessions completed directly in SQLite (best effort). Used by
/// the watchdog, the startup safety net, and the engine-down escape command
/// when the engine cannot be reached, so a dead engine can never resurrect
/// a finished session.
fn mark_sessions_completed(data_dir: &std::path::Path, only: Option<&str>) {
    let path = crate::cli::db_path(data_dir);
    let Ok(mut db) = crate::database::Database::open(&path) else {
        return;
    };
    let Ok(mut data) = db.load() else {
        return;
    };
    let now = crate::clock::now();
    let mut changed = false;
    for session in &mut data.sessions {
        if only.is_none_or(|id| session.id == id)
            && matches!(
                session.status,
                models::Status::Running | models::Status::Paused | models::Status::Preparing
            )
        {
            session.status = models::Status::Completed;
            session.ended_at = Some(now);
            session.deadline_ms = None;
            changed = true;
        }
    }
    if changed {
        let _ = db.save(&data);
    }
}

fn has_enforced_system_blocks_in_store(data_dir: &std::path::Path) -> bool {
    let db_path = crate::cli::db_path(data_dir);
    let Ok(snapshot) = crate::cli::load_snapshot_readonly(&db_path) else {
        return false;
    };
    if snapshot.preferences.paused {
        return false;
    }
    if snapshot.adult_block.enabled {
        return true;
    }
    let now = crate::clock::now();
    let day_ms = crate::screen_time::local_day_start_ms(now);
    if snapshot
        .app_locks
        .iter()
        .any(|lock| crate::applocks::is_enforced(lock, &snapshot.screen_time_usage, day_ms, now))
    {
        return true;
    }
    !crate::allowances::exhausted_site_rules(&snapshot.allowances, now).is_empty()
}

/// Startup safety net: remove blocks that no live engine or active commitment owns.
///
/// A crash or orphaned session must never leave the machine blocked after a
/// relaunch. Blocks are preserved whenever:
/// - the `--background` engine is already alive (it owns all active sessions,
///   app/website locks, allowances, and adult blocking), OR
/// - a live session has a durable shutdown checkpoint expecting recovery, OR
/// - active standalone locks / adult blocking exist in the store for the
///   background engine that is about to start.
fn startup_safety_net(data_dir: &std::path::Path) {
    let client = IpcClient::new(data_dir);
    let db_path = crate::cli::db_path(data_dir);
    let now_secs = (crate::clock::now() / 1000).max(0) as u64;
    if let Err(error) = crate::windows_hosts::sweep_expired_hosts_section(now_secs) {
        log::warn!("[SAFETY_NET] Expired Windows hosts lease sweep failed: {error}");
    }
    let live_from_store = crate::cli::load_snapshot_readonly(&db_path)
        .map(|snapshot| {
            !snapshot.preferences.paused
                && snapshot.sessions.iter().any(|session| {
                    matches!(
                        session.status,
                        models::Status::Running
                            | models::Status::Paused
                            | models::Status::Preparing
                    )
                })
        })
        .unwrap_or_else(|_| {
            crate::lifecycle::read_checkpoint(&db_path.with_extension("lifecycle.json"))
                .and_then(|checkpoint| checkpoint.active_session)
                .is_some_and(|session| {
                    matches!(session.status.as_str(), "running" | "paused" | "preparing")
                })
        });

    // Liveness is a ping that succeeds — nothing else. Holding the engine
    // lock is NOT liveness: a wedged engine would veto its own cleanup on
    // every launch, which is exactly how the 2026-11 "Background engine
    // unavailable" phantom-session trap kept its blocks forever.
    let mut engine_alive = client.ping().is_ok();
    if !engine_alive && live_from_store {
        // Give a just-started engine a moment to come up and answer ping
        // before declaring the stored session orphaned.
        for _ in 0..15 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if client.ping().is_ok() {
                engine_alive = true;
                break;
            }
        }
    }

    if engine_alive {
        log::info!(
            "[SAFETY_NET] Background engine is live and owns enforcement; leaving blocks in place."
        );
        return;
    }

    if live_from_store {
        // A durable checkpoint that expects a resume is NOT an orphan. After
        // an OS shutdown/restart the engine has not started yet when this
        // runs (the GUI is the one that starts it), so ending "ownerless"
        // sessions here would silently drop the session the shutdown was
        // supposed to preserve — and clear its blocks. Keep it; the engine
        // resumes the same session id with its remaining time on its next
        // start, exactly as `Engine::open_recovery` already does.
        let resume_expected =
            crate::lifecycle::read_checkpoint(&db_path.with_extension("lifecycle.json"))
                .is_some_and(|checkpoint| {
                    let reboot = checkpoint.boot != crate::lifecycle::current_boot_id();
                    let live = checkpoint.active_session.is_some_and(|session| {
                        matches!(session.status.as_str(), "running" | "paused" | "preparing")
                    });
                    live && (checkpoint.orderly || reboot)
                });
        if resume_expected {
            log::info!(
                "[SAFETY_NET] Durable checkpoint expects this session to resume after an OS shutdown; keeping it and its blocks."
            );
            return;
        }
        log::warn!(
            "[SAFETY_NET] Session from a previous run has no live engine; ending it and clearing its blocks."
        );
        mark_sessions_completed(data_dir, None);
    }

    if has_enforced_system_blocks_in_store(data_dir) {
        log::info!(
            "[SAFETY_NET] Active app/website locks or adult blocking present in store; preserving blocks for background engine startup."
        );
        return;
    }

    match crate::privileged_helper::unblock_everything("startup safety net") {
        Ok(()) => log::info!("[SAFETY_NET] No ownerless blocks remain."),
        Err(error) => log::warn!("[SAFETY_NET] Cleanup incomplete: {error}"),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QuitStoreState {
    Idle,
    StuckPhantom,
    HealthyActive,
}

fn is_stuck_phantom_session(session: &models::Session) -> bool {
    session.status == models::Status::Preparing
        || (matches!(
            session.status,
            models::Status::Running | models::Status::Paused
        ) && (session.preparing_error.is_some() || session.started_at.is_none()))
}

fn quit_store_state(data_dir: &std::path::Path) -> QuitStoreState {
    let db_path = crate::cli::db_path(data_dir);
    match crate::cli::load_snapshot_readonly(&db_path) {
        Ok(snapshot) => {
            if snapshot.preferences.paused {
                return QuitStoreState::Idle;
            }
            let live: Vec<&models::Session> = snapshot
                .sessions
                .iter()
                .filter(|session| {
                    matches!(
                        session.status,
                        models::Status::Running
                            | models::Status::Paused
                            | models::Status::Preparing
                    )
                })
                .collect();
            if live.is_empty() {
                return QuitStoreState::Idle;
            }
            if live.iter().all(|s| is_stuck_phantom_session(s)) {
                return QuitStoreState::StuckPhantom;
            }
            return QuitStoreState::HealthyActive;
        }
        Err(error) => {
            log::warn!("Could not read session state while evaluating GUI quit: {error}");
        }
    }

    match crate::lifecycle::read_checkpoint(&db_path.with_extension("lifecycle.json"))
        .and_then(|checkpoint| checkpoint.active_session)
    {
        Some(session) if session.status == "preparing" => QuitStoreState::StuckPhantom,
        Some(session) if matches!(session.status.as_str(), "running" | "paused") => {
            QuitStoreState::HealthyActive
        }
        _ => QuitStoreState::Idle,
    }
}

fn active_session_for_quit(data_dir: &std::path::Path) -> bool {
    quit_store_state(data_dir) != QuitStoreState::Idle
}

/// Authoritative UI Quit handler (Cmd+Q / Dock Quit / Tray Quit / Alt+F4 /
/// the macOS `applicationShouldTerminate:` guard).
///
/// Anti-bypass rule (`crate::quit::quit_action`): quitting the window while
/// a healthy session is live refuses the quit and shows the window.
///
/// When the engine is down AND every live session in the store is a stuck or
/// phantom one (`Preparing` with no timer, or failed to start), quit is
/// allowed and cleans up ONLY the `"session"` owner — timed app locks and
/// adult blocking remain enforced.
///
/// When no session is live, quitting exits ONLY the thin GUI process:
/// `--background` stays running so scheduled sessions, "Start once at"
/// one-shot timers, Screen Time app/website locks, allowances, adult
/// website blocking, and notifications continue operating independently of
/// whether the GUI window is open or closed.
fn quit(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = app.state::<IpcClient>().inner().clone();
        let dir = client.data_dir().to_path_buf();
        // The authoritative live-session check, with a strict time budget:
        // a busy or wedged engine must never be able to hold the quit path
        // open (that looked identical to "the app won't close", and pushed
        // users to Force Quit). Falls back to the read-only store/checkpoint
        // when the engine cannot answer — a force-quit background engine must
        // not turn Cmd+Q into a bypass for a healthy session, while a stuck
        // phantom session must not trap the user.
        let ping_result = client.ping_for_quit();
        let (has_active, stuck_phantom_when_engine_down) = match &ping_result {
            Ok(info) => (info.has_active, false),
            Err(_) => match quit_store_state(&dir) {
                QuitStoreState::HealthyActive => (true, false),
                QuitStoreState::StuckPhantom => (false, true),
                QuitStoreState::Idle => (false, false),
            },
        };
        if crate::quit::quit_action(has_active) == crate::quit::QuitAction::RefuseAndShowWindow {
            // Refuse the quit: nothing exits, nothing is released, and the
            // session keeps its remaining time and blocks. If the engine
            // died, bring it back first so enforcement is not lost.
            if ping_result.is_err() {
                if let Err(error) = background::ensure_running(&dir) {
                    log::warn!("[QUIT] Could not restart the background engine: {error}");
                }
            }
            log::warn!(
                "lifecycle event=quit_refused active=true — session and blocks preserved; showing the window"
            );
            blocked_quit(&app);
            return;
        }
        if stuck_phantom_when_engine_down {
            log::warn!(
                "[QUIT] Engine is down with only a stuck/phantom session; ending it, clearing session blocks only, and allowing quit."
            );
            crate::background::stop_background(&dir);
            mark_sessions_completed(&dir, None);
            let db_path = crate::cli::db_path(&dir);
            let _ = crate::lifecycle::write_session_checkpoint(
                &db_path.with_extension("lifecycle.json"),
                crate::lifecycle::current_boot_id(),
                crate::lifecycle::ending(),
                None,
            );
            if let Err(error) = clear_session_blocks_from_store(&dir) {
                log::warn!("[QUIT] Session block cleanup incomplete: {error}");
            }
            disconnect_ui(&app);
            return;
        }
        // Keep `--background` running across GUI quits so scheduled sessions,
        // one-shot timers, app/website locks, adult blocking, and Screen Time
        // remain active until completion.
        if ping_result.is_err() {
            if let Err(error) = background::ensure_running(&dir) {
                log::warn!("[QUIT] Could not ensure background engine is running: {error}");
            }
        }
        if client.ping_for_quit().is_ok() {
            client.ui_exiting_for_quit();
            background::clear_desktop_heartbeat(&dir);
        } else if !background::engine_process_alive(&dir) {
            match clear_session_blocks_from_store(&dir) {
                Ok(()) => log::info!(
                    "[QUIT] Session blocks cleared before exit (standalone locks preserved)."
                ),
                Err(error) => log::warn!("[QUIT] Session block cleanup incomplete: {error}"),
            }
            if !has_enforced_system_blocks_in_store(&dir) {
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                crate::dns_proxy::cleanup_at_exit();
            }
        }
        disconnect_ui(&app);
    });
}
fn disconnect_ui(app: &tauri::AppHandle) {
    desktop_settings::approve_quit();
    app.state::<ExitApproved>().0.store(true, Ordering::Release);
    app.exit(0);
    // Hard exit fallback: if webviews or OS AppKit event loop hangs on exit, terminate cleanly after 500ms
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(500));
        std::process::exit(0);
    });
}
/// Step 12 Frozen Turkey overlay sync, run on every 1-second tick
/// from the tray thread (see `run`). The overlay is a fullscreen,
/// always-on-top Tauri window (label `frozen`) showing the frozen
/// timer; it is the visible lock only — the engine's app + website
/// blocking is the real enforcement and never depends on it.
/// A frozen Running session needs the window: it is created when
/// it does not exist (start, resume after kill/restart, or the
/// user closed it — re-created on the next tick) and unminimized
/// when it was minimized. A visible window is left alone:
/// re-focusing it every second would steal focus from the allowed
/// app. Anything else (expiry, natural completion, schedule window
/// end) destroys it: `destroy` is attempted first, and if the
/// platform's close handler prevents the destroy (the frozen
/// window's own close requests are always prevented, see
/// `on_window_event`), the window is hidden instead, which is
/// visually the same — and the next tick retries the destroy.
/// If creation fails, enforcement continues and the failure is
/// recorded as a report event on the frozen session (once per run
/// of failures, see `Engine::note_frozen_overlay_failure`); the
/// block never fail-opens because the window failed.
/// HONEST LIMITS (see `frozen.rs`): on macOS a fullscreen window
/// lives on its own Space and the user can switch Spaces away from
/// it; on Windows Task Manager can kill the process. Neither
/// defeats the engine blocking, which is why the overlay is a
/// deterrent, not the lock itself.
fn sync_frozen_overlay(app: &tauri::AppHandle, snapshot: &models::Snapshot) {
    // Step 14: a frozen session in grace is not yet frozen — the
    // overlay waits out the grace period exactly like enforcement
    // does, and appears when grace ends (or never, if the session
    // ends during grace).
    let now = crate::clock::now();
    let frozen_running = !snapshot.preferences.paused
        && snapshot.sessions.iter().any(|s| {
            crate::frozen::is_enforced(s.focus.frozen.enabled, s.status == models::Status::Running)
                && !crate::notifications::grace_active(s.grace_until_ms, now)
        });
    let window = app.get_webview_window("frozen");
    let action = crate::frozen::overlay_action(
        window.is_some(),
        window
            .as_ref()
            .and_then(|w| w.is_minimized().ok())
            .unwrap_or(false),
        frozen_running,
    );
    match action {
        crate::frozen::OverlayAction::None => {}
        crate::frozen::OverlayAction::Destroy => {
            if let Some(window) = window {
                // Destroy bypasses the close-requested handler on
                // most platforms; if the window still exists
                // afterwards, hide it as a fallback.
                let _ = window.destroy();
                if app.get_webview_window("frozen").is_some() {
                    let _ = window.hide();
                }
            }
        }
        crate::frozen::OverlayAction::Reassert => {
            if let Some(window) = window {
                let _ = window.unminimize();
                let _ = window.show();
            }
        }
        crate::frozen::OverlayAction::Create => {
            // The window loads the same frontend as the main
            // window; the frontend renders the overlay itself when
            // it sees its own window label is `frozen` (see
            // `App.tsx`) — no hash URL is needed, so there is no
            // asset-protocol fragment for a platform to drop.
            let result = tauri::WebviewWindowBuilder::new(
                app,
                "frozen",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Preelock — Frozen")
            .fullscreen(true)
            .always_on_top(true)
            .decorations(false)
            .skip_taskbar(true)
            .build();
            if let Err(e) = result {
                log::warn!("Could not open the frozen lock overlay: {e}");
                let _ = app.state::<IpcClient>().note_frozen_overlay_failure();
            }
        }
    }
}
// M2: the live-session predicate, timer text, and tray menu now live
// in `crate::tray`, shared by the GUI tray and the `--tray` process
// so the two icons can never drift apart.
fn migrate_legacy_data(new_dir: &std::path::Path) -> std::io::Result<()> {
    if new_dir.exists() {
        return Ok(());
    }
    let Some(parent) = new_dir.parent() else {
        return Ok(());
    };
    let legacy_dir = parent.join("com.vystriq.desktop");
    if !legacy_dir.is_dir() {
        return Ok(());
    }
    log::info!(
        "Migrating Preelock data from {} to {}",
        legacy_dir.display(),
        new_dir.display()
    );
    copy_directory(&legacy_dir, new_dir)?;
    for suffix in ["", "-wal", "-shm"] {
        let old = new_dir.join(format!("vystriq.sqlite{suffix}"));
        if old.exists() {
            std::fs::rename(old, new_dir.join(format!("preelock.sqlite{suffix}")))?;
        }
    }
    Ok(())
}

fn copy_directory(source: &std::path::Path, destination: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(destination)?;
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        if source_path.is_dir() {
            copy_directory(&source_path, &destination_path)?;
        } else {
            std::fs::copy(source_path, destination_path)?;
        }
    }
    Ok(())
}

pub fn run() {
    lifecycle_log::init();
    let correlation = lifecycle_log::log_process_start("gui");
    let dir = std::env::var_os("PREELOCK_DATA_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| background::data_dir().unwrap_or_default());
    let _ = std::fs::create_dir_all(&dir);

    // Single-instance enforcement BEFORE initializing Tauri / AppKit. A
    // losing launch asks LaunchServices to activate the winner, then exits
    // without creating another application instance.
    let gui_lock = match GuiLock::try_acquire(&dir) {
        Some(lock) => lock,
        None => {
            let activated = platform::activate_existing_instance();
            log::info!(
                "lifecycle event=second_instance correlation={correlation} activated={activated}"
            );
            platform::deactivate_and_exit();
        }
    };
    // The GUI owns the delegate before its run loop starts so a cold-launch
    // notification response is delivered, not dropped.
    platform::install_notification_delegate();
    // Windows: claim the AppUserModelID before any window exists. Microsoft
    // requires it during the initial startup routine; without it the taskbar
    // groups the window under the raw executable and the notification
    // platform has a registered identity that no running process owns, so a
    // toast click can look like nothing happened. macOS must NOT do this — the
    // GUI is the only holder of the bundle identity there (see ARCHITECTURE
    // 2.1a) and any AppKit call from a headless mode is what created the
    // duplicate, unquittable Dock icons.
    #[cfg(target_os = "windows")]
    crate::platform::settings_windows::advertise_app_user_model_id();
    let setup_dir = dir.clone();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_notification::init());
    let result = builder
        .setup(move |app| {
            let dir = setup_dir;
            app.manage(ManagedGuiLock(Mutex::new(Some(gui_lock))));
            let initial_integrity = integrity::verify_app_integrity(app.handle());
            app.manage(integrity::IntegrityState(Mutex::new(initial_integrity)));
            // Before anything else: a crash or force-quit must never leave
            // the previous run's blocks active. Runs even when the engine
            // is dead, and keeps them only for a live engine-owned session.
            startup_safety_net(&dir);
            desktop_settings::request_authorization();
            migrate_legacy_data(&dir)?;
            if let Err(error) = background::ensure_running(&dir) {
                // A dead engine must never abort the launch: the user gets
                // the banner and the manual restart button instead of a
                // process that exits and is relaunched into a Dock storm.
                log::warn!("Could not start the background engine: {error}");
            }
            background::touch_desktop(&dir);
            // Open-at-login is strictly session/schedule-conditional: the
            // app should only auto-open after a restart if there was an
            // ACTIVE session when the PC shut down, or if any schedule
            // is enabled (step 6a). Never enable it unconditionally.
            // In dev mode (not a bundled .app), always unregister to clean
            // up any bad registration of the raw debug binary (which would
            // launch via Terminal with a white screen).
            #[cfg(target_os = "macos")]
            {
                let bundled = std::env::current_exe().ok().is_some_and(|p| {
                    p.ancestors().any(|a| {
                        a.extension().is_some_and(|e| e == "app")
                            && a.join("Contents").join("Info.plist").exists()
                    })
                });
                if !bundled {
                    // Dev mode: remove any stale login registration of the
                    // debug binary. Never register the dev binary.
                    let _ = desktop_settings::login(false);
                }
            }
            #[cfg(target_os = "windows")]
            {
                // Dev mode: remove any stale login registration of the raw
                // dev exe (target\debug / target\release). Never register it.
                let is_dev = std::env::current_exe().ok().is_some_and(|p| {
                    let s = p.to_string_lossy().to_lowercase().replace('/', "\\");
                    s.contains("\\target\\debug\\") || s.contains("\\target\\release\\")
                });
                if is_dev {
                    let _ = desktop_settings::login(false);
                }
            }
            // Remove the legacy unconditional marker so the old behavior
            // (enable on first run) can never apply again.
            let _ = std::fs::remove_file(dir.join(".login_configured"));
            let client = IpcClient::new(&dir);
            let initial_ping = match client.wait_ready(std::time::Duration::from_secs(12)) {
                Ok(ping) => ping,
                Err(err) => {
                    let detail = background::startup_diagnostic(&dir)
                        .map(|d| format!("{err} Diagnostic: {d}"))
                        .unwrap_or(err);
                    log::warn!("Background engine unavailable at startup: {detail}");
                    crate::ipc::PingInfo {
                        pid: 0,
                        has_active: false,
                        has_active_strict: false,
                        recovered_after_os_shutdown: false,
                        notification_prefs: (true, true, 50),
                    }
                }
            };
            let _ = client.ui_heartbeat();
            let initial_snapshot = client.snapshot().unwrap_or_else(|err| {
                log::warn!("Could not load the initial snapshot: {err}");
                models::Snapshot::default()
            });
            // A click consumes the handoff exactly once. It forces the window
            // visible even when the launch rules would start hidden.
            let pending_click = lifecycle_log::take_pending_notification_click(&dir);
            if let Some(click) = &pending_click {
                log::info!(
                    "lifecycle event=notification_open correlation={} request={} action={} kind={} received_at_ms={}",
                    click.correlation,
                    click.request_identifier,
                    click.action_identifier,
                    click.kind,
                    click.received_at_ms
                );
            }
            app.manage(client);
            app.manage(Mutex::new(settings::Runtime::default()));
            app.manage(ExitApproved::default());
            app.manage(StartHidden::default());
            app.manage(updater::PendingUpdateState::default());
            app.manage(updater::UpdateNotifyGuard::default());
            desktop_settings::install_quit_guard(app.handle()).map_err(std::io::Error::other)?;
            sync_login_for_sessions(app.handle());
            // The GUI is the one and only process that may own this bundle's
            // LaunchServices application identity. There is no tray-process
            // handover to wait for any more (`crate::tray` explains why it was
            // removed), so the icon is built immediately below.
            let start_hidden = pending_click.is_none()
                && crate::quit::login_window_action(
                    initial_ping.has_active,
                    crate::settings::login_user_pref_enabled(&dir),
                    initial_ping.recovered_after_os_shutdown,
                ) == crate::quit::LoginWindowAction::StartHidden;
            if start_hidden {
                if let Some(hidden) = app.try_state::<StartHidden>() {
                    hidden.0.store(true, Ordering::Release);
                }
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            } else {
                show_window(app.handle());
            }
            let app_handle = app.handle();
            let (initial_menu, mut showing_timer) = {
                let live = crate::tray::live_session(&initial_snapshot);
                (
                    build_menu_for_state(app_handle, live, start_hidden)?,
                    live.is_some(),
                )
            };
            let mut tray = tauri::tray::TrayIconBuilder::with_id("focus-controller")
                .tooltip("Preelock focus controller")
                .menu(&initial_menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "timer" => show_window(app),
                    "show" => show_window(app),
                    "quit" => self::quit(app),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }

            tray.build(app)?;
            // Watchdog state: the live session's id, deadline, and whether it
            // requires a dead/wedged engine check before firing (`Preparing`
            // or an attention session before its first focused tick).
            let watchdog_state: std::sync::Arc<Mutex<Option<(String, i64, bool)>>> =
                Default::default();
            let watchdog_dir = dir.clone();
            {
                let state = watchdog_state.clone();
                std::thread::spawn(move || {
                    let mut fired: Option<String> = None;
                    let mut ticks_since_store_read = 0u32;
                    let client = IpcClient::new(&watchdog_dir);
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(1));
                        let mut current = state.lock().ok().and_then(|guard| guard.clone());
                        if current.is_none() {
                            ticks_since_store_read += 1;
                            // Fallback: a session may have started while the
                            // UI was detached. Read the store at most every
                            // 10 s so SQLite is not polled per second.
                            if ticks_since_store_read >= 10 {
                                ticks_since_store_read = 0;
                                let db_path = crate::cli::db_path(&watchdog_dir);
                                if let Ok(snapshot) = crate::cli::load_snapshot_readonly(&db_path)
                                {
                                    current = crate::tray::live_session(&snapshot)
                                        .filter(|session| {
                                            matches!(
                                                session.status,
                                                models::Status::Running
                                                    | models::Status::Preparing
                                            )
                                        })
                                        .and_then(|session| {
                                            crate::tray::session_end_ms(session).map(|deadline| {
                                                let require_engine_down = session.status
                                                    == models::Status::Preparing
                                                    || (session.focus.attention.enabled
                                                        && session.deadline_ms.is_none());
                                                (session.id.clone(), deadline, require_engine_down)
                                            })
                                        });
                                }
                            }
                        } else {
                            ticks_since_store_read = 0;
                        }
                        let Some((id, deadline, require_engine_down)) = current else {
                            fired = None;
                            continue;
                        };
                        if crate::clock::now() > deadline + 2_000
                            && fired.as_deref() != Some(id.as_str())
                        {
                            // A live responsive engine owns `Preparing` (15 s
                            // Continue/Cancel UX) and unfocused attention
                            // sessions — only fire the watchdog when the
                            // engine is unresponsive or a real wall-clock
                            // deadline expired.
                            if require_engine_down
                                && client
                                    .ping_with_timeout(std::time::Duration::from_millis(1000))
                                    .is_ok()
                            {
                                continue;
                            }
                            log::warn!(
                                "[WATCHDOG] Session {id} passed its end time; lifting session blocks without waiting for the engine."
                            );
                            fired = Some(id.clone());
                            match clear_session_blocks_from_store(&watchdog_dir) {
                                Ok(()) => log::warn!(
                                    "[WATCHDOG] Session {id} expired; session blocks removed and verified."
                                ),
                                Err(error) => {
                                    log::error!("[WATCHDOG] Session unblock failed: {error}")
                                }
                            }
                            mark_sessions_completed(&watchdog_dir, Some(&id));
                            // Best effort: end it in the engine too, but
                            // never on this thread (a hung engine would
                            // block the watchdog).
                            let client = client.clone();
                            let id_for_engine = id.clone();
                            std::thread::spawn(move || {
                                let _ = client.execute(Action::EndSession {
                                    id: id_for_engine,
                                    password: None,
                                    challenge_answer: None,
                                });
                            });
                        }
                    }
                });
            }
            let integrity_handle = app.handle().clone();
            std::thread::Builder::new()
                .name("preelock-integrity-timer".into())
                .spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(15));
                    let _ = integrity::refresh_app_integrity(&integrity_handle);
                })
                .map_err(std::io::Error::other)?;
            let handle = app.handle().clone();
            let mut tray_menu = initial_menu;
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                let client = handle.state::<IpcClient>().inner().clone();
                let _ = client.ui_heartbeat();
                let Ok(data) = client.snapshot() else {
                    continue;
                };
                // Keep the watchdog's view of the live deadline fresh.
                // It does the clock check on its own thread, so this
                // only has to publish the current session.
                match crate::tray::live_session(&data)
                    .filter(|session| {
                        matches!(
                            session.status,
                            models::Status::Running | models::Status::Preparing
                        )
                    })
                    .and_then(|session| {
                        crate::tray::session_end_ms(session).map(|deadline| {
                            let require_engine_down = session.status == models::Status::Preparing
                                || (session.focus.attention.enabled
                                    && session.deadline_ms.is_none());
                            (session.id.clone(), deadline, require_engine_down)
                        })
                    })
                {
                    Some(live) => {
                        if let Ok(mut guard) = watchdog_state.lock() {
                            *guard = Some(live);
                        }
                    }
                    None => {
                        if let Ok(mut guard) = watchdog_state.lock() {
                            *guard = None;
                        }
                    }
                }
                sync_frozen_overlay(&handle, &data);
                blockedpage::sync_overlay(&handle, &data);
                let live = crate::tray::live_session(&data);
                let active = live.is_some();
                if active != showing_timer {
                    let hidden = handle
                        .try_state::<StartHidden>()
                        .map(|s| s.0.load(Ordering::Acquire))
                        .unwrap_or(false);
                    if let Ok(next) = build_menu_for_state(&handle, live, hidden) {
                        if let Some(tray) = handle.tray_by_id("focus-controller") {
                            if tray.set_menu(Some(next.clone())).is_ok() {
                                tray_menu = next;
                                showing_timer = active;
                            }
                        }
                    }
                    sync_login_for_sessions(&handle);
                } else if active {
                    if let (Some(session), Some(kind)) = (live, tray_menu.get("timer")) {
                        if let Some(item) = kind.as_menuitem() {
                            let _ = item
                                .set_text(crate::tray::timer_text(session, crate::clock::now()));
                        }
                    }
                }
                if let Ok(mut runtime) = handle.state::<Mutex<settings::Runtime>>().lock() {
                    runtime.update(&handle, &data);
                }
            });
            #[cfg(target_os = "macos")]
            dns_proxy::cleanup_stale_redirect();
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "frozen" {
                    api.prevent_close();
                    return;
                }
                if window.label() == "blocked-app" {
                    let _ = window
                        .app_handle()
                        .state::<IpcClient>()
                        .dismiss_blocked_app_page();
                    return;
                }
                if lifecycle::ending() {
                    return;
                }
                let ping = window
                    .app_handle()
                    .state::<IpcClient>()
                    .ping_for_quit();
                let (has_active, _has_strict) = match &ping {
                    Ok(info) => (info.has_active, info.has_active_strict),
                    Err(_) => {
                        let active_in_store = active_session_for_quit(window.app_handle().state::<IpcClient>().data_dir());
                        (active_in_store, false)
                    }
                };
                api.prevent_close();
                #[cfg(target_os = "windows")]
                if _has_strict {
                    blocked_quit(window.app_handle());
                    return;
                }
                let action = match &ping {
                    Ok(info) => crate::quit::close_action(info.has_active, true),
                    Err(_) => crate::quit::close_action(has_active, false),
                };
                match action {
                    crate::quit::WindowCloseAction::HideWindow => {
                        let _ = window.hide();
                    }
                    crate::quit::WindowCloseAction::ShowBlockedNotice => {
                        blocked_quit(window.app_handle());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            security_guards,
            integrity_status,
            execute,
            cancel_errored_session,
            block_attempts,
            export_statistics,
            delete_statistics,
            get_app_icon,
            capabilities,
            focus_setup,
            installed_applications,
            request_camera,
            reset_browser_pairing,
            open_setup,
            settings_action,
            blockedpage::dismiss_blocked_app_page,
            dns_proxy_status,
            get_dns_consent,
            set_dns_consent,
            is_native_blocking_setup_required,
            setup_native_blocking,
            is_privileged_helper_installed,
            install_privileged_helper,
            uninstall_privileged_helper,
            get_system_blocking_status,
            flush_system_blocks,
            cancel_stuck_session,
            restart_background_engine,
            turn_preelock_off,
            updater::check_for_update,
            updater::install_and_relaunch_update,
            updater::notify_update_available,
            updater::open_store_update
        ])
        .build(context());
    match result {
        Ok(app) => app.run(|app, event| match event {
            tauri::RunEvent::ExitRequested { .. } if lifecycle::ending() => {
                desktop_settings::approve_quit();
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                if app
                    .try_state::<IpcClient>()
                    .is_none_or(|c| !background::engine_process_alive(c.data_dir()))
                {
                    dns_proxy::cleanup_at_exit();
                }
                // Background engine handles OS shutdown checkpointing cleanly.
            }
            tauri::RunEvent::ExitRequested { api, .. }
                if !lifecycle::ending()
                    && !app.state::<ExitApproved>().0.load(Ordering::Acquire) =>
            {
                api.prevent_exit();
                #[cfg(target_os = "windows")]
                {
                    let has_strict = app
                        .try_state::<IpcClient>()
                        .and_then(|c| c.ping_for_quit().ok().map(|p| p.has_active_strict))
                        .unwrap_or_else(|| {
                            let dir = app
                                .try_state::<IpcClient>()
                                .map(|c| c.data_dir().to_path_buf())
                                .unwrap_or_default();
                            quit_store_state(&dir) == QuitStoreState::HealthyActive
                        });
                    if has_strict {
                        blocked_quit(app);
                        return;
                    }
                }
                quit(app);
            }
            tauri::RunEvent::ExitRequested { .. } => {
                desktop_settings::approve_quit();
                // Never run dns_proxy::cleanup_at_exit() on normal GUI exit:
                // `--background` stays running and owns active blocks.
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                log::info!("lifecycle event=reopen_apple_event");
                show_window(app);
            }
            _ => {}
        }),
        Err(error) => {
            log::error!("Preelock startup failed: {error}");
            eprintln!("Preelock could not start: {error}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quit_fallback_treats_checkpointed_live_session_as_active() {
        let dir = tempfile::tempdir().unwrap();
        let lifecycle_path = crate::cli::db_path(dir.path()).with_extension("lifecycle.json");
        crate::lifecycle::write(
            &lifecycle_path,
            &crate::lifecycle::Checkpoint {
                active_session: Some(crate::lifecycle::SessionCheckpoint {
                    status: "running".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .unwrap();

        assert!(active_session_for_quit(dir.path()));
    }

    #[test]
    fn safety_net_keeps_a_session_the_shutdown_checkpoint_expected_to_resume() {
        // Regression: the safety net ran before the engine started and
        // ended a live session it found "ownerless", so a restart (and the
        // login after an OS shutdown) silently dropped the session and
        // cleared its blocks. A durable checkpoint that expects a resume
        // must win.
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            let created = engine
                .execute(Action::CreateSession {
                    title: "Resume me".into(),
                    minutes: 25,
                    allow_pause: true,
                    focus: crate::focus::FocusConfig::default(),
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = created.sessions[0].id.clone();
            engine.execute(Action::StartSession { id }).unwrap();
        }
        let lifecycle_path = db_path.with_extension("lifecycle.json");
        crate::lifecycle::write_session_checkpoint(
            &lifecycle_path,
            Some("previous-boot".into()),
            true,
            Some(crate::lifecycle::SessionCheckpoint {
                session_id: "resume-1".into(),
                status: "running".into(),
                mode: "standard".into(),
                remaining_ms: 10 * 60_000,
                ..Default::default()
            }),
        )
        .unwrap();

        startup_safety_net(dir.path());

        let snapshot = crate::cli::load_snapshot_readonly(&db_path).unwrap();
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(
            snapshot.sessions[0].status,
            models::Status::Running,
            "a shutdown checkpoint must keep the live session for the engine to resume"
        );
        assert_eq!(snapshot.sessions[0].remaining_ms, 25 * 60_000);
    }

    #[test]
    fn safety_net_no_longer_vetoes_cleanup_for_a_lock_holding_unresponsive_engine() {
        // Regression: the 2026-11 "Background engine unavailable" trap.
        // A wedged engine still holds its lock file, and the old
        // `ping().is_ok() || engine_process_alive()` clause let that count
        // as alive — so the safety net skipped its own cleanup on every
        // launch and the phantom session's blocks were re-applied forever.
        // Liveness is now a ping that succeeds, nothing else.
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        let mut engine = crate::engine::Engine::open(&db_path).unwrap();
        let created = engine
            .execute(Action::CreateSession {
                title: "Wedged".into(),
                minutes: 25,
                allow_pause: true,
                focus: crate::focus::FocusConfig::default(),
                lock: Default::default(),
                lock_password: None,
            })
            .unwrap();
        let id = created.sessions[0].id.clone();
        engine.execute(Action::StartSession { id }).unwrap();
        drop(engine);
        // Simulate the wedged `--background` process: it still owns the OS
        // lock on background.lock (the state the removed
        // `|| engine_process_alive()` clause counted as alive) but never
        // answers the IPC ping, which is what the net now checks.
        let wedge_lock = std::fs::File::create(dir.path().join("background.lock")).unwrap();
        fs2::FileExt::try_lock_exclusive(&wedge_lock).unwrap();
        assert!(crate::background::engine_process_alive(dir.path()));
        // Adult blocking keeps the net past its session cleanup and returns
        // before any real helper/hosts work, which a test must not touch.
        {
            let mut db = crate::database::Database::open(&db_path).unwrap();
            let mut data = db.load().unwrap();
            data.adult_block.enabled = true;
            db.save(&data).unwrap();
        }

        startup_safety_net(dir.path());

        let snapshot = crate::cli::load_snapshot_readonly(&db_path).unwrap();
        assert_eq!(
            snapshot.sessions[0].status,
            models::Status::Completed,
            "a lock-holder that never answers ping must not veto its own cleanup"
        );
    }

    #[test]
    fn cancel_stuck_session_ends_live_sessions_and_clears_the_resume_checkpoint() {
        // The engine-down escape hatch runs entirely in the GUI process:
        // no IPC, no helper round-trip (flush is cfg(test)-skipped here);
        // it only rewrites the store and the lifecycle checkpoint so the
        // phantom session can never resume or veto cleanup.
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            let created = engine
                .execute(Action::CreateSession {
                    title: "Phantom".into(),
                    minutes: 25,
                    allow_pause: true,
                    focus: crate::focus::FocusConfig::default(),
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = created.sessions[0].id.clone();
            engine.execute(Action::StartSession { id }).unwrap();
        }
        // The engine checkpointed the live session as expecting recovery.
        assert!(
            crate::lifecycle::read_checkpoint(&db_path.with_extension("lifecycle.json"))
                .and_then(|c| c.active_session)
                .is_some()
        );

        cancel_stuck_session_core(dir.path()).unwrap();

        let snapshot = crate::cli::load_snapshot_readonly(&db_path).unwrap();
        assert_eq!(snapshot.sessions[0].status, models::Status::Completed);
        assert!(
            crate::lifecycle::read_checkpoint(&db_path.with_extension("lifecycle.json"))
                .and_then(|c| c.active_session)
                .is_none()
        );
    }

    #[test]
    fn gui_lock_single_instance_acquisition_and_release() {
        let dir = tempfile::tempdir().unwrap();
        let lock1 = GuiLock::try_acquire(dir.path());
        assert!(lock1.is_some(), "First GUI lock acquisition must succeed");

        // Concurrent attempt in the same data directory must fail.
        let lock2 = GuiLock::try_acquire(dir.path());
        assert!(
            lock2.is_none(),
            "Concurrent GUI lock acquisition must be rejected"
        );

        // Dropping first lock must release flock immediately.
        drop(lock1);
        let lock3 = GuiLock::try_acquire(dir.path());
        assert!(
            lock3.is_some(),
            "Re-acquisition after drop must succeed cleanly"
        );
    }

    /// The window-side half of this contract is the literal
    /// `'preelock-notice'` in `src/components/AppNotice.tsx`. Renaming either
    /// side alone would make the close-refused message invisible again — the
    /// exact bug this exists to fix — so both halves are asserted here.
    #[test]
    fn notice_event_name_matches_the_window_listener() {
        assert_eq!(NOTICE_EVENT, "preelock-notice");
        let component = include_str!("../../src/components/AppNotice.tsx");
        assert!(
            component.contains("'preelock-notice'") || component.contains("\"preelock-notice\""),
            "AppNotice.tsx no longer listens on the event Rust emits"
        );
    }

    /// A refused close must reach the window *and* the notification centre.
    /// macOS will not banner a notification to the app that is already
    /// frontmost (measured: `event=notification_present active=1`, no banner,
    /// for `.banner` and `.alert`), and refusing a close only happens while
    /// the user is in the window — so dropping either half loses the message.
    #[test]
    fn a_refused_close_notifies_the_window_and_the_notification_centre() {
        let source = include_str!("lib.rs");
        let start = source
            .find("fn blocked_quit(")
            .expect("blocked_quit disappeared");
        let end = (start + 900).min(source.len());
        let body = &source[start..end];
        assert!(
            body.contains("show_in_window(app, title, body)"),
            "blocked_quit must show the message in the window"
        );
        assert!(
            body.contains("notify_with_app_prefs(app, title, body)"),
            "blocked_quit must still send the OS notification"
        );
        assert!(
            body.contains("show_window(app)"),
            "blocked_quit must bring the window forward"
        );
    }

    #[test]
    fn gui_lock_different_directories_are_independent() {
        let dir1 = tempfile::tempdir().unwrap();
        let dir2 = tempfile::tempdir().unwrap();
        let lock1 = GuiLock::try_acquire(dir1.path());
        let lock2 = GuiLock::try_acquire(dir2.path());
        assert!(lock1.is_some());
        assert!(lock2.is_some());
    }

    #[test]
    fn gui_lock_cleans_up_file_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("gui.lock");
        let pid_path = dir.path().join("gui.pid");
        let lock = GuiLock::try_acquire(dir.path()).expect("acquire");
        assert!(lock_path.exists());
        assert!(pid_path.exists());
        let pid_str = std::fs::read_to_string(&pid_path).unwrap();
        assert_eq!(pid_str.trim(), std::process::id().to_string());
        #[cfg(unix)]
        {
            let lock_pid_str = std::fs::read_to_string(&lock_path).unwrap();
            assert_eq!(lock_pid_str.trim(), std::process::id().to_string());
        }
        drop(lock);
        assert!(!lock_path.exists(), "gui.lock must be removed on drop");
        assert!(!pid_path.exists(), "gui.pid must be removed on drop");
    }

    #[test]
    fn enforced_system_blocks_detected_for_app_locks_and_adult_block() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        let mut engine = crate::engine::Engine::open(&db_path).unwrap();
        assert!(!has_enforced_system_blocks_in_store(dir.path()));

        // Active timed website lock keeps system blocks enforced even with no active session.
        let snap = engine
            .execute(Action::CreateAppLock {
                title: "Block YouTube".into(),
                kind: crate::allowances::TargetKind::Site,
                target: "youtube.com".into(),
                rule: crate::applocks::AppLockRuleInput::Timed { minutes: 30 },
            })
            .unwrap();
        assert!(has_enforced_system_blocks_in_store(dir.path()));

        // Global pause suspends enforcement.
        engine.execute(Action::SetPower { enabled: false }).unwrap();
        assert!(!has_enforced_system_blocks_in_store(dir.path()));
        engine.execute(Action::SetPower { enabled: true }).unwrap();
        assert!(has_enforced_system_blocks_in_store(dir.path()));

        // Removing the lock and enabling adult block still counts as enforced.
        let lock_id = snap.app_locks[0].id.clone();
        engine
            .execute(Action::DeleteAppLock { id: lock_id })
            .unwrap();
        assert!(!has_enforced_system_blocks_in_store(dir.path()));

        engine
            .execute(Action::SetAdultBlock {
                enabled: true,
                strict: false,
                minutes: None,
            })
            .unwrap();
        assert!(has_enforced_system_blocks_in_store(dir.path()));
    }

    #[test]
    fn cancel_session_when_engine_down_ends_strict_session_in_store() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        let mut engine = crate::engine::Engine::open(&db_path).unwrap();
        let snap = engine
            .execute(Action::CreateSession {
                title: "Strict Work".into(),
                minutes: 25,
                allow_pause: false,
                focus: crate::focus::FocusConfig {
                    mode: crate::focus::Mode::Strict,
                    apps: vec!["com.apple.TextEdit".into()],
                    domains: vec!["github.com".into()],
                    browser_app: "com.google.Chrome".into(),
                    ..Default::default()
                },
                lock: Default::default(),
                lock_password: None,
            })
            .unwrap();
        let id = snap.sessions[0].id.clone();
        engine
            .execute(Action::StartSession { id: id.clone() })
            .unwrap();
        drop(engine);

        let updated = cancel_session_when_engine_down(dir.path(), &id).unwrap();
        assert_eq!(updated.sessions[0].status, models::Status::Ended);
        assert!(updated.sessions[0].ended_at.is_some());
        assert!(updated.sessions[0].preparing_error.is_none());
        assert!(!active_session_for_quit(dir.path()));
    }

    #[test]
    fn escape_paths_clear_only_session_owner_and_preserve_app_locks_and_adult_block() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            engine
                .execute(Action::CreateAppLock {
                    title: "Timed Reddit Lock".into(),
                    kind: crate::allowances::TargetKind::Site,
                    target: "reddit.com".into(),
                    rule: crate::applocks::AppLockRuleInput::Timed { minutes: 30 },
                })
                .unwrap();
            engine
                .execute(Action::SetAdultBlock {
                    enabled: true,
                    strict: false,
                    minutes: None,
                })
                .unwrap();
            let created = engine
                .execute(Action::CreateSession {
                    title: "Phantom".into(),
                    minutes: 25,
                    allow_pause: true,
                    focus: crate::focus::FocusConfig::default(),
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = created.sessions[0].id.clone();
            engine.execute(Action::StartSession { id }).unwrap();
        }

        // 1. cancel_stuck_session_core must never call unblock_everything and must
        //    preserve timed app locks + adult block.
        crate::privileged_helper::reset_test_clear_tracking();
        cancel_stuck_session_core(dir.path()).unwrap();
        let (unblocks, session_clears) = crate::privileged_helper::take_test_clear_tracking();
        assert_eq!(unblocks, 0);
        assert_eq!(session_clears, vec![(vec!["reddit.com".to_string()], true)]);
        assert!(has_enforced_system_blocks_in_store(dir.path()));

        // 2. Re-create a live session and test cancel_session_when_engine_down.
        let session2 = {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            let created = engine
                .execute(Action::CreateSession {
                    title: "Phantom 2".into(),
                    minutes: 25,
                    allow_pause: true,
                    focus: crate::focus::FocusConfig::default(),
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = created.sessions[1].id.clone();
            engine
                .execute(Action::StartSession { id: id.clone() })
                .unwrap();
            id
        };
        crate::privileged_helper::reset_test_clear_tracking();
        let updated = cancel_session_when_engine_down(dir.path(), &session2).unwrap();
        assert_eq!(updated.sessions[1].status, models::Status::Ended);
        let (unblocks, session_clears) = crate::privileged_helper::take_test_clear_tracking();
        assert_eq!(unblocks, 0);
        assert_eq!(session_clears, vec![(vec!["reddit.com".to_string()], true)]);

        // 3. flush_system_blocks_core when engine is down must also end stuck session
        //    and preserve timed app locks + adult block.
        {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            let created = engine
                .execute(Action::CreateSession {
                    title: "Phantom 3".into(),
                    minutes: 25,
                    allow_pause: true,
                    focus: crate::focus::FocusConfig::default(),
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = created.sessions[2].id.clone();
            engine.execute(Action::StartSession { id }).unwrap();
        }
        crate::privileged_helper::reset_test_clear_tracking();
        flush_system_blocks_core(dir.path()).unwrap();
        let (unblocks, session_clears) = crate::privileged_helper::take_test_clear_tracking();
        assert_eq!(unblocks, 0);
        assert_eq!(session_clears, vec![(vec!["reddit.com".to_string()], true)]);
        let snapshot = crate::cli::load_snapshot_readonly(&db_path).unwrap();
        assert_eq!(snapshot.sessions[2].status, models::Status::Completed);
        assert!(has_enforced_system_blocks_in_store(dir.path()));

        // 4. The fallback turns power off and clears every blocking owner.
        crate::privileged_helper::reset_test_clear_tracking();
        let (off_snap, used_fallback) = turn_preelock_off_core(dir.path()).unwrap();
        assert!(used_fallback);
        assert!(off_snap.preferences.paused);
        let (unblocks, session_clears) = crate::privileged_helper::take_test_clear_tracking();
        assert_eq!(unblocks, 1);
        assert!(session_clears.is_empty());
        assert!(!has_enforced_system_blocks_in_store(dir.path()));
    }

    #[test]
    fn quit_allows_stuck_phantom_sessions_when_engine_down_but_refuses_healthy_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        // 1. Healthy Running session -> HealthyActive (refuses quit).
        let id = {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            let created = engine
                .execute(Action::CreateSession {
                    title: "Healthy".into(),
                    minutes: 25,
                    allow_pause: true,
                    focus: crate::focus::FocusConfig::default(),
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = created.sessions[0].id.clone();
            engine
                .execute(Action::StartSession { id: id.clone() })
                .unwrap();
            id
        };
        assert_eq!(quit_store_state(dir.path()), QuitStoreState::HealthyActive);

        // 2. Preparing session (no timer started) -> StuckPhantom (allows quit).
        {
            let mut db = crate::database::Database::open(&db_path).unwrap();
            let mut data = db.load().unwrap();
            data.sessions[0].status = models::Status::Preparing;
            data.sessions[0].started_at = None;
            db.save(&data).unwrap();
        }
        assert_eq!(quit_store_state(dir.path()), QuitStoreState::StuckPhantom);

        // 3. Running session with preparing_error / failed-to-start -> StuckPhantom.
        {
            let mut db = crate::database::Database::open(&db_path).unwrap();
            let mut data = db.load().unwrap();
            data.sessions[0].status = models::Status::Running;
            data.sessions[0].preparing_error = Some("Failed to start".into());
            db.save(&data).unwrap();
        }
        assert_eq!(quit_store_state(dir.path()), QuitStoreState::StuckPhantom);

        // 4. prepare_store_for_clean_restart clears StuckPhantom and writes ending checkpoint.
        prepare_store_for_clean_restart(dir.path());
        assert_eq!(quit_store_state(dir.path()), QuitStoreState::Idle);
        let after = crate::cli::load_snapshot_readonly(&db_path).unwrap();
        assert_eq!(after.sessions[0].status, models::Status::Completed);
        let cp = crate::lifecycle::read_checkpoint(&db_path.with_extension("lifecycle.json"))
            .expect("ending checkpoint written");
        assert_eq!(cp.orderly, crate::lifecycle::ending());
        assert!(cp.active_session.is_none());
        let _ = id;
    }

    #[test]
    fn uninstall_privileged_helper_rejects_active_strict_and_allows_idle() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        // Idle -> allowed
        let mut called = false;
        assert!(uninstall_privileged_helper_core(dir.path(), || {
            called = true;
            Ok(())
        })
        .is_ok());
        assert!(called);

        // Active strict session -> rejected without calling uninstall
        {
            let mut db = crate::database::Database::open(&db_path).unwrap();
            let mut data = db.load().unwrap();
            let session: models::Session = serde_json::from_value(serde_json::json!({
                "id": "strict-1",
                "title": "Strict",
                "duration_minutes": 25,
                "remaining_ms": 25 * 60_000,
                "focused_ms": 0,
                "allow_pause": false,
                "status": "running",
                "started_at": 1000,
                "focus": { "mode": "strict" }
            }))
            .unwrap();
            data.sessions.push(session);
            db.save(&data).unwrap();
        }
        let mut called_during_strict = false;
        let err = uninstall_privileged_helper_core(dir.path(), || {
            called_during_strict = true;
            Ok(())
        })
        .unwrap_err();
        assert!(!called_during_strict);
        assert!(err.contains("strict focus session"));
    }

    #[test]
    fn compute_security_guards_matches_frontend_decisions() {
        let now_ms = 1_700_000_000_000i64;
        let mut snap = Snapshot {
            strict_apps: models::StrictBlockState {
                enabled: true,
                strict: true,
                ends_at_ms: Some(now_ms + 60_000),
                activating_until_ms: None,
                created_at_ms: now_ms - 1_000,
            },
            ..Default::default()
        };
        snap.adult_block.strict = true;
        snap.app_locks.push(crate::applocks::AppLock {
            id: "lock-app".into(),
            title: "App".into(),
            kind: crate::allowances::TargetKind::App,
            target: "com.example.App".into(),
            rule: crate::applocks::LockRule::Timed {
                ends_at_ms: now_ms + 60_000,
            },
            enabled: true,
            strict: false,
            strict_until_ms: None,
            created_at: now_ms - 1_000,
        });
        snap.app_locks.push(crate::applocks::AppLock {
            id: "lock-site".into(),
            title: "Site".into(),
            kind: crate::allowances::TargetKind::Site,
            target: "example.com".into(),
            rule: crate::applocks::LockRule::Timed {
                ends_at_ms: now_ms + 60_000,
            },
            enabled: true,
            strict: true,
            strict_until_ms: None,
            created_at: now_ms - 1_000,
        });
        // A daily-limit strict block past its chosen duration no longer
        // counts as strict in the guards, even though its block remains.
        snap.app_locks.push(crate::applocks::AppLock {
            id: "lock-expired".into(),
            title: "Expired".into(),
            kind: crate::allowances::TargetKind::Site,
            target: "example.org".into(),
            rule: crate::applocks::LockRule::DailyLimit { limit_ms: 60_000 },
            enabled: true,
            strict: true,
            strict_until_ms: Some(now_ms - 1),
            created_at: now_ms - 1_000,
        });
        snap.schedules.push(crate::schedules::Schedule {
            id: "sched-locked".into(),
            title: "Locked".into(),
            days: vec![0, 1, 2, 3, 4, 5, 6],
            start_time: "00:00".into(),
            end_time: "23:59".into(),
            focus: Default::default(),
            lock_changes: true,
            lock: Default::default(),
            lock_state: Default::default(),
            warning_fired: vec![],
            had_connected_extension: false,
            enabled: true,
            created_at: now_ms - 1_000,
        });
        let prep_session: models::Session = serde_json::from_value(serde_json::json!({
            "id": "s-prep",
            "title": "Prep",
            "duration_minutes": 25,
            "remaining_ms": 25 * 60_000,
            "focused_ms": 0,
            "allow_pause": true,
            "status": "preparing",
            "focus": {
                "mode": "strict",
                "domains": ["example.com"]
            },
            "preparing_since_ms": now_ms - 20_000,
            "preparing_had_connected_browser": true
        }))
        .unwrap();
        snap.sessions.push(prep_session);

        let guards = compute_security_guards(&snap, now_ms, false);
        assert!(guards.strict_live);
        assert!(guards.strict_apps_locked);
        assert!(!guards.strict_sites_locked);
        assert!(guards.strict_adult_locked);
        assert_eq!(guards.strict_lock_ids, vec!["lock-app", "lock-site"]);
        assert_eq!(guards.locked_schedule_ids, vec!["sched-locked"]);
        let ctrl = guards.session_controls.unwrap();
        assert_eq!(ctrl.session_id, "s-prep");
        assert!(ctrl.committed);
        assert!(ctrl.stuck);
        assert!(ctrl.show_continue_without_extension);
        assert!(ctrl.show_cancel_session);
        assert!(!ctrl.can_pause);
        assert!(!ctrl.can_end);

        // Elapsed change delay unlocks schedule
        snap.schedules[0].lock_state.delay_for = Some("change".into());
        snap.schedules[0].lock_state.delay_until_ms = Some(now_ms);
        let unlocked = compute_security_guards(&snap, now_ms, false);
        assert!(unlocked.locked_schedule_ids.is_empty());
    }

    #[test]
    fn enforce_action_integrity_blocks_new_sessions_and_blocks_keeps_escape_paths() {
        let tampered = integrity::IntegrityStatus::from_violations(
            vec!["modified:browser-extension/worker.js".into()],
            1_000,
        );
        assert!(!tampered.valid);
        let err = enforce_action_integrity_with_status(
            &tampered,
            &Action::StartSession { id: "s1".into() },
            false,
        )
        .unwrap_err();
        assert_eq!(err, integrity::TAMPER_SUMMARY);
        assert!(enforce_action_integrity_with_status(
            &tampered,
            &Action::CreateAppLock {
                title: "Ex".into(),
                kind: crate::allowances::TargetKind::Site,
                target: "example.com".into(),
                rule: crate::applocks::AppLockRuleInput::Timed { minutes: 10 },
            },
            false,
        )
        .is_err());
        assert!(enforce_action_integrity_with_status(
            &tampered,
            &Action::EndSession {
                id: "s1".into(),
                password: None,
                challenge_answer: None,
            },
            false,
        )
        .is_ok());
        assert!(enforce_action_integrity_with_status(
            &tampered,
            &Action::SetPower { enabled: false },
            false,
        )
        .is_ok());
    }
}

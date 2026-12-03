//! In-app update checks, Store-safe channel detection, and updater-triggered restart recovery.
use crate::{
    background, desktop_settings, ipc::IpcClient, models, platform, ExitApproved, ManagedGuiLock,
};
use serde::Serialize;
use std::{
    path::Path,
    sync::{atomic::Ordering, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

/// Microsoft Store Product ID for Preelock.
pub const STORE_PRODUCT_ID: &str = "9MSZQ1BG05P6";
/// Fixed Microsoft Store deep link opened for Store-installed builds.
pub const STORE_UPDATE_URL: &str = "ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6";
/// Event emitted to the main window while a direct update downloads/installs.
pub const UPDATE_PROGRESS_EVENT: &str = "preelock-update-progress";
/// Minimum interval between OS update notifications for the same or newer pending release.
const NOTIFY_COOLDOWN: Duration = Duration::from_secs(6 * 60 * 60);
/// Maximum 0.1s polls to wait for the old GUI process to exit before `kill -9` (30 seconds).
#[cfg(any(target_os = "macos", test))]
const MACOS_RELAUNCH_MAX_WAIT_POLLS: u32 = 300;
/// Filename for the bounded macOS post-update relaunch diagnostic log in the app data directory.
#[cfg(any(target_os = "macos", test))]
pub const UPDATER_RESTART_LOG_FILE: &str = "preelock-updater-restart.log";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallChannel {
    Direct,
    MicrosoftStore,
}

#[derive(Clone, Debug, Serialize)]
pub struct UpdateCheckResult {
    pub available: bool,
    pub required: bool,
    pub mandatory: bool,
    pub check_failed: bool,
    pub version: String,
    pub notes: String,
    pub pub_date: String,
    pub channel: InstallChannel,
    pub store_url: String,
}

impl UpdateCheckResult {
    fn none(channel: InstallChannel) -> Self {
        Self {
            available: false,
            required: false,
            mandatory: false,
            check_failed: false,
            version: String::new(),
            notes: String::new(),
            pub_date: String::new(),
            channel,
            store_url: STORE_UPDATE_URL.to_string(),
        }
    }

    fn failed(channel: InstallChannel) -> Self {
        Self {
            check_failed: true,
            ..Self::none(channel)
        }
    }
}

/// Parses the optional `"required"` boolean from an `updates.json` payload.
/// Defaults to `false` when absent or non-boolean so Store builds never enforce
/// a mandatory update before the Store submission goes live.
pub fn parse_required_flag(raw_json: &serde_json::Value) -> bool {
    raw_json
        .get("required")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

#[derive(Default)]
pub struct PendingUpdateState(pub Mutex<Option<tauri_plugin_updater::Update>>);

#[derive(Default)]
pub struct UpdateNotifyGuard(pub Mutex<Option<Instant>>);

impl UpdateNotifyGuard {
    /// Returns true and records the timestamp if enough time has passed since the last notice.
    pub fn try_acquire(&self, now: Instant, cooldown: Duration) -> bool {
        let Ok(mut guard) = self.0.lock() else {
            return false;
        };
        if let Some(last) = *guard {
            if now.saturating_duration_since(last) < cooldown {
                return false;
            }
        }
        *guard = Some(now);
        true
    }
}

/// Pure semver comparison: true only when `candidate` is strictly newer than `current`.
pub fn is_strictly_newer(current: &str, candidate: &str) -> bool {
    let parse = |raw: &str| {
        let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
        semver::Version::parse(trimmed).ok()
    };
    match (parse(current), parse(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

/// Pure install-channel classifier so Store vs direct detection is testable on every host.
///
/// Safe default on Windows: if package identity cannot be reliably proven to be
/// absent (`Ok(false)`), or the executable path cannot be read, treat the build
/// as Store/non-self-updatable so an MSIX install can never attempt self-update.
pub fn classify_install_channel(
    build_channel: Option<&str>,
    target_os: &str,
    exe_path: Option<&str>,
    package_identity: Result<bool, ()>,
) -> InstallChannel {
    if matches!(
        build_channel
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref(),
        Some("msix") | Some("store")
    ) {
        return InstallChannel::MicrosoftStore;
    }
    match target_os {
        "macos" => InstallChannel::Direct,
        "windows" => {
            let Some(path) = exe_path else {
                return InstallChannel::MicrosoftStore;
            };
            if platform::packaging::is_packaged_exe(path) {
                return InstallChannel::MicrosoftStore;
            }
            match package_identity {
                Ok(false) => InstallChannel::Direct,
                Ok(true) | Err(()) => InstallChannel::MicrosoftStore,
            }
        }
        _ => InstallChannel::MicrosoftStore,
    }
}

#[cfg(target_os = "windows")]
fn windows_package_identity() -> Result<bool, ()> {
    const APPMODEL_ERROR_NO_PACKAGE: i32 = 0x80073D54_u32 as i32;
    match windows::ApplicationModel::Package::Current() {
        Ok(_) => Ok(true),
        Err(err) if err.code().0 == APPMODEL_ERROR_NO_PACKAGE => Ok(false),
        Err(err) => {
            log::warn!("[UPDATER] Could not confirm Windows package identity ({err}); defaulting to Store-safe mode");
            Err(())
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn windows_package_identity() -> Result<bool, ()> {
    Ok(false)
}

/// Determines whether this running build may self-update (`Direct`) or must
/// redirect to the Microsoft Store (`MicrosoftStore`).
pub fn install_channel() -> InstallChannel {
    let exe = std::env::current_exe().ok();
    let exe_str = exe.as_ref().and_then(|p| p.to_str());
    classify_install_channel(
        option_env!("PREELOCK_DIST_CHANNEL"),
        std::env::consts::OS,
        exe_str,
        windows_package_identity(),
    )
}

/// Ensures direct self-update is permitted for the detected install channel.
pub fn ensure_direct_install_allowed(channel: InstallChannel) -> Result<(), String> {
    match channel {
        InstallChannel::Direct => Ok(()),
        InstallChannel::MicrosoftStore => {
            Err("Microsoft Store installs update through the Microsoft Store.".into())
        }
    }
}

fn data_dir_for_app(app: &tauri::AppHandle) -> std::path::PathBuf {
    if let Some(client) = app.try_state::<IpcClient>() {
        return client.data_dir().to_path_buf();
    }
    std::env::var_os("PREELOCK_DATA_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| background::data_dir().unwrap_or_default())
}

/// Writes an orderly lifecycle checkpoint if a focus session is currently live.
///
/// On Windows, the NSIS installer stops `--background` before replacing files and
/// starts it again afterwards on the same boot. Marking the checkpoint `orderly: true`
/// ensures `startup_safety_net` preserves the session and its blocks across the brief
/// restart so `Engine::open_recovery` resumes them immediately.
pub fn prepare_orderly_checkpoint_if_active(data_dir: &Path) -> Result<bool, String> {
    let db_path = crate::cli::db_path(data_dir);
    let Ok(snapshot) = crate::cli::load_snapshot_readonly(&db_path) else {
        return Ok(false);
    };
    if snapshot.preferences.paused {
        return Ok(false);
    }
    let live = snapshot.sessions.iter().find(|s| {
        matches!(
            s.status,
            models::Status::Running | models::Status::Paused | models::Status::Preparing
        )
    });
    let Some(session) = live else {
        return Ok(false);
    };
    let lifecycle_path = db_path.with_extension("lifecycle.json");
    let now = crate::clock::now();
    let mode = match session.focus.mode {
        crate::focus::Mode::Strict => "strict",
        crate::focus::Mode::Standard => "standard",
        crate::focus::Mode::Deep => "deep",
    };
    let status = match session.status {
        models::Status::Running => "running",
        models::Status::Paused => "paused",
        models::Status::Preparing => "preparing",
        _ => "running",
    };
    let is_allowlist_apps = !matches!(session.focus.mode, crate::focus::Mode::Standard);
    let (blocked_apps, allowed_apps) = if is_allowlist_apps {
        (Vec::new(), session.focus.apps.clone())
    } else {
        (session.focus.apps.clone(), Vec::new())
    };
    let existing =
        crate::lifecycle::read_checkpoint(&lifecycle_path).and_then(|c| c.active_session);
    let mut summary = existing.unwrap_or_else(|| crate::lifecycle::SessionCheckpoint {
        session_id: session.id.clone(),
        kind: if session.schedule_id.is_some() {
            "scheduled".into()
        } else {
            "focus".into()
        },
        status: status.into(),
        mode: mode.into(),
        schedule_id: session.schedule_id.clone(),
        schedule_title: None,
        weekdays: Vec::new(),
        start_time: None,
        end_time: None,
        started_at_ms: session.started_at,
        intended_end_at_ms: session.durability.intended_end_at_ms,
        remaining_ms: session.remaining_ms,
        blocked_apps,
        allowed_apps,
        blocked_sites: session.focus.domains.clone(),
        allowed_sites: Vec::new(),
        recovery_status: "updater_restart".into(),
        last_checkpoint_ms: now,
        last_enforcement_at_ms: Some(now),
    });
    summary.recovery_status = "updater_restart".into();
    summary.last_checkpoint_ms = now;
    crate::lifecycle::write_session_checkpoint(
        &lifecycle_path,
        crate::lifecycle::current_boot_id(),
        true,
        Some(summary),
    )?;
    Ok(true)
}

fn prepare_for_update_restart(app: &tauri::AppHandle) {
    let dir = data_dir_for_app(app);
    if let Err(err) = prepare_orderly_checkpoint_if_active(&dir) {
        log::warn!("[UPDATER] Could not write orderly restart checkpoint: {err}");
    }
    desktop_settings::approve_quit();
    if let Some(approved) = app.try_state::<ExitApproved>() {
        approved.0.store(true, Ordering::Release);
    }
    if let Some(lock) = app.try_state::<ManagedGuiLock>() {
        lock.release();
    }
}

fn build_updater(
    app: &tauri::AppHandle,
) -> Result<tauri_plugin_updater::Updater, tauri_plugin_updater::Error> {
    let app_for_exit = app.clone();
    let mut builder = app.updater_builder().on_before_exit(move || {
        prepare_for_update_restart(&app_for_exit);
    });
    if cfg!(debug_assertions) {
        if let Ok(raw) = std::env::var("PREELOCK_UPDATER_ENDPOINT") {
            if let Ok(url) = tauri::Url::parse(raw.trim()) {
                builder = builder.endpoints(vec![url])?;
            }
        }
    }
    builder.build()
}

fn emit_progress(app: &tauri::AppHandle, event: &str, downloaded: u64, total: Option<u64>) {
    let percent = total.and_then(|t| {
        if t > 0 {
            Some(((downloaded as f64 / t as f64) * 100.0).min(100.0).round() as u32)
        } else {
            None
        }
    });
    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        serde_json::json!({
            "event": event,
            "downloaded": downloaded,
            "total": total,
            "percent": percent,
        }),
    );
}

#[cfg(any(target_os = "macos", test))]
pub fn updater_restart_log_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join(UPDATER_RESTART_LOG_FILE)
}

#[cfg(any(target_os = "macos", test))]
fn macos_app_bundle_root(exe: &Path) -> Option<std::path::PathBuf> {
    let macos_dir = exe.parent()?;
    if macos_dir.file_name().and_then(|s| s.to_str()) != Some("MacOS") {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name().and_then(|s| s.to_str()) != Some("Contents") {
        return None;
    }
    let bundle_root = contents_dir.parent()?;
    if bundle_root.extension().and_then(|s| s.to_str()) == Some("app") {
        Some(bundle_root.to_path_buf())
    } else {
        None
    }
}

/// Builds the detached POSIX shell script that waits for the old GUI PID to exit,
/// force-kills it only if still alive after 30s, relaunches the `.app` via `/usr/bin/open -a`
/// (retrying once after 1s on failure, never using `-n`), and appends one bounded log line.
#[cfg(any(target_os = "macos", test))]
pub fn build_macos_relaunch_script(open_bin: &str, max_wait_polls: u32) -> String {
    let quoted_open = shell_single_quote(open_bin);
    format!(
        r#"pid="$1"
bundle="$2"
log_file="$3"
data_dir="$4"
i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt {max_wait_polls} ]; do
  sleep 0.1
  i=$((i + 1))
done
exited="graceful"
if kill -0 "$pid" 2>/dev/null; then
  kill -9 "$pid" 2>/dev/null || true
  sleep 1
  if kill -0 "$pid" 2>/dev/null; then
    exited="alive"
  else
    exited="force_killed"
  fi
fi
open_ok="false"
err_msg=""
if [ "$exited" = "alive" ]; then
  err_msg="old_pid_still_alive_after_kill9"
else
  run_open() {{
    if [ -n "$data_dir" ]; then
      {quoted_open} --env "PREELOCK_DATA_DIR=$data_dir" -a "$bundle" 2>&1
    else
      {quoted_open} -a "$bundle" 2>&1
    fi
  }}
  if out=$(run_open); then
    open_ok="true"
  else
    rc=$?
    sleep 1
    if out2=$(run_open); then
      open_ok="true"
      err_msg="retry_succeeded_after_rc=${{rc}}: ${{out}}"
    else
      rc2=$?
      open_ok="false"
      err_msg="rc=${{rc}}(${{out}}); retry_rc=${{rc2}}(${{out2}})"
    fi
  fi
fi
if [ -n "$log_file" ]; then
  err_clean=$(printf '%s' "$err_msg" | tr '\r\n"' '   ')
  ts=$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date)
  mkdir -p "$(dirname "$log_file")" 2>/dev/null || true
  printf '%s pid=%s bundle="%s" exited=%s open=%s err="%s"\n' \
    "$ts" "$pid" "$bundle" "$exited" "$open_ok" "$err_clean" >> "$log_file" 2>/dev/null || true
  tmp_log="${{log_file}}.tmp.$$"
  tail -n 100 "$log_file" > "$tmp_log" 2>/dev/null && mv -f "$tmp_log" "$log_file" 2>/dev/null || rm -f "$tmp_log" 2>/dev/null || true
fi"#
    )
}

#[cfg(target_os = "macos")]
fn relaunch_after_update(app: &tauri::AppHandle) {
    use std::os::unix::process::CommandExt;

    prepare_for_update_restart(app);
    let pid = std::process::id();
    let data_dir = data_dir_for_app(app);
    let log_path = updater_restart_log_path(&data_dir);
    let data_dir_env = std::env::var("PREELOCK_DATA_DIR")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_default();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(bundle_root) = macos_app_bundle_root(&exe) {
            // Wait until this GUI process is confirmed dead before calling
            // `/usr/bin/open -a` (never `-n`, preserving single LaunchServices identity).
            let script =
                build_macos_relaunch_script("/usr/bin/open", MACOS_RELAUNCH_MAX_WAIT_POLLS);
            let mut cmd = std::process::Command::new("/bin/sh");
            cmd.arg("-c")
                .arg(script)
                .arg("_")
                .arg(pid.to_string())
                .arg(bundle_root)
                .arg(log_path)
                .arg(data_dir_env)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            // Detach into its own session so LaunchServices teardown of the
            // exiting GUI process cannot kill the relaunch helper mid-wait.
            unsafe {
                cmd.pre_exec(|| {
                    libc::setsid();
                    Ok(())
                });
            }
            let _ = cmd.spawn();
        } else {
            let _ = std::process::Command::new(exe)
                .stdin(std::process::Stdio::null())
                .spawn();
        }
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(500));
        std::process::exit(0);
    });
    app.exit(0);
}

#[cfg(any(target_os = "macos", test))]
fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Checks the configured update endpoint silently. Network/endpoint errors
/// fail open (`available: false`, `check_failed: true`) so the app still opens
/// with a warning rather than locking the user out.
#[tauri::command]
pub async fn check_for_update(app: tauri::AppHandle) -> Result<UpdateCheckResult, String> {
    let channel = install_channel();
    let updater = match build_updater(&app) {
        Ok(u) => u,
        Err(err) => {
            log::warn!("[UPDATER] Could not initialize updater (fail-open): {err}");
            return Ok(UpdateCheckResult::failed(channel));
        }
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            if let Some(state) = app.try_state::<PendingUpdateState>() {
                if let Ok(mut guard) = state.0.lock() {
                    *guard = None;
                }
            }
            return Ok(UpdateCheckResult::none(channel));
        }
        Err(err) => {
            log::warn!("[UPDATER] Update check failed (fail-open): {err}");
            return Ok(UpdateCheckResult::failed(channel));
        }
    };
    let current = app.package_info().version.to_string();
    if !is_strictly_newer(&current, &update.version) {
        return Ok(UpdateCheckResult::none(channel));
    }
    let required = parse_required_flag(&update.raw_json);
    let mandatory = matches!(channel, InstallChannel::Direct) || required;
    let result = UpdateCheckResult {
        available: true,
        required,
        mandatory,
        check_failed: false,
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        pub_date: update
            .raw_json
            .get("pub_date")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
            .or_else(|| update.date.map(|d| d.to_string()))
            .unwrap_or_default(),
        channel,
        store_url: STORE_UPDATE_URL.to_string(),
    };
    if let Some(state) = app.try_state::<PendingUpdateState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(update);
        }
    }
    Ok(result)
}

/// Sends at most one OS notification per 6-hour check cycle while an update is pending.
#[tauri::command]
pub fn notify_update_available(app: tauri::AppHandle, version: String) {
    let clean = version.trim().strip_prefix('v').unwrap_or(version.trim());
    if clean.is_empty() {
        return;
    }
    if let Some(guard) = app.try_state::<UpdateNotifyGuard>() {
        if !guard.try_acquire(Instant::now(), NOTIFY_COOLDOWN) {
            return;
        }
    }
    let title = "Preelock update available";
    let body = format!("Preelock update available — version {clean} is ready");
    crate::notify_with_app_prefs(&app, title, &body);
}

/// Opens the Microsoft Store product page for Preelock (`9MSZQ1BG05P6`).
#[tauri::command]
pub fn open_store_update() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // `explorer.exe ms-windows-store://...` ignores the URL and opens
        // a File Explorer window instead. Handing the link to the shell
        // with ShellExecuteW lets Windows resolve the `ms-windows-store:`
        // protocol to the Microsoft Store app.
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let operation: Vec<u16> = "open\0".encode_utf16().collect();
        let url: Vec<u16> = STORE_UPDATE_URL
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                url.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        // ShellExecuteW returns a value greater than 32 on success.
        if result as isize <= 32 {
            return Err(format!(
                "ShellExecuteW failed to open Microsoft Store URL (code {}).",
                result as isize
            ));
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(STORE_UPDATE_URL)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Microsoft Store is only available on Windows.".into())
    }
}

/// Downloads, verifies, and installs the pending direct update, then relaunches Preelock.
/// Refuses unconditionally on Microsoft Store builds.
#[tauri::command]
pub async fn install_and_relaunch_update(app: tauri::AppHandle) -> Result<(), String> {
    ensure_direct_install_allowed(install_channel())?;
    let cached = app
        .try_state::<PendingUpdateState>()
        .and_then(|s| s.0.lock().ok().and_then(|g| g.clone()));
    let update = match cached {
        Some(u) => u,
        None => {
            let updater = build_updater(&app).map_err(|e| e.to_string())?;
            updater
                .check()
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "No update is currently available.".to_string())?
        }
    };
    let current = app.package_info().version.to_string();
    if !is_strictly_newer(&current, &update.version) {
        return Err("Preelock is already up to date.".into());
    }

    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();
    let mut downloaded: u64 = 0;
    let mut total_size: Option<u64> = None;
    let mut started = false;
    update
        .download_and_install(
            move |chunk_len, content_len| {
                if total_size.is_none() {
                    total_size = content_len;
                }
                if !started {
                    started = true;
                    emit_progress(&app_for_chunk, "started", 0, total_size);
                }
                downloaded = downloaded.saturating_add(chunk_len as u64);
                emit_progress(&app_for_chunk, "progress", downloaded, total_size);
            },
            move || {
                emit_progress(&app_for_finish, "finished", downloaded, total_size);
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    {
        relaunch_after_update(&app);
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        prepare_for_update_restart(&app);
        app.restart();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_requires_strictly_newer_version() {
        assert!(is_strictly_newer("0.5.21", "0.5.22"));
        assert!(is_strictly_newer("0.5.21", "v0.6.0"));
        assert!(is_strictly_newer("0.5.21", "1.0.0"));
        assert!(!is_strictly_newer("0.5.21", "0.5.21"));
        assert!(!is_strictly_newer("0.5.21", "v0.5.21"));
        assert!(!is_strictly_newer("0.5.21", "0.5.20"));
        assert!(!is_strictly_newer("0.5.21", "invalid"));
    }

    #[test]
    fn install_channel_detects_store_and_defaults_safely_on_windows() {
        assert_eq!(
            classify_install_channel(
                Some("msix"),
                "windows",
                Some(r"C:\Preelock\preelock.exe"),
                Ok(false)
            ),
            InstallChannel::MicrosoftStore
        );
        assert_eq!(
            classify_install_channel(
                None,
                "windows",
                Some(
                    r"C:\Program Files\WindowsApps\Prashantpd7.Preelock_1.5.21.0_x64__abc\Preelock.exe"
                ),
                Ok(true),
            ),
            InstallChannel::MicrosoftStore
        );
        // Runtime detection error on Windows must default safely to Store (never self-update).
        assert_eq!(
            classify_install_channel(None, "windows", Some(r"C:\Preelock\preelock.exe"), Err(())),
            InstallChannel::MicrosoftStore
        );
        // Unreadable exe path must default safely to Store.
        assert_eq!(
            classify_install_channel(None, "windows", None, Ok(false)),
            InstallChannel::MicrosoftStore
        );
        // Proven unpackaged direct Windows build allows direct self-update.
        assert_eq!(
            classify_install_channel(
                None,
                "windows",
                Some(r"C:\Users\User\AppData\Local\Preelock\preelock.exe"),
                Ok(false),
            ),
            InstallChannel::Direct
        );
        // Direct macOS build allows direct self-update.
        assert_eq!(
            classify_install_channel(
                None,
                "macos",
                Some("/Applications/Preelock.app/Contents/MacOS/preelock"),
                Ok(false)
            ),
            InstallChannel::Direct
        );
    }

    #[test]
    fn store_channel_refuses_direct_self_update() {
        assert!(ensure_direct_install_allowed(InstallChannel::Direct).is_ok());
        assert!(ensure_direct_install_allowed(InstallChannel::MicrosoftStore).is_err());
    }

    #[test]
    fn notification_guard_rate_limits_within_six_hours() {
        let guard = UpdateNotifyGuard::default();
        let t0 = Instant::now();
        assert!(guard.try_acquire(t0, NOTIFY_COOLDOWN));
        assert!(!guard.try_acquire(t0 + Duration::from_secs(60), NOTIFY_COOLDOWN));
        assert!(!guard.try_acquire(t0 + Duration::from_secs(6 * 60 * 60 - 1), NOTIFY_COOLDOWN));
        assert!(guard.try_acquire(t0 + Duration::from_secs(6 * 60 * 60), NOTIFY_COOLDOWN));
    }

    #[test]
    fn active_blocking_session_survives_updater_restart_checkpoint_and_safety_net() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        let session_id = {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            let mut focus = crate::focus::FocusConfig {
                mode: crate::focus::Mode::Strict,
                apps: vec!["com.apple.TextEdit".into()],
                domains: vec!["youtube.com".into()],
                website_blocking: crate::focus::WebsiteBlocking::Blocklist,
                browser_app: "com.apple.Safari".into(),
                ..Default::default()
            };
            focus.attention.work_apps = vec!["com.apple.TextEdit".into()];
            let snap = engine
                .execute(models::Action::CreateSession {
                    title: "Update restart survival".into(),
                    minutes: 45,
                    allow_pause: false,
                    focus,
                    lock: Default::default(),
                    lock_password: None,
                })
                .unwrap();
            let id = snap.sessions[0].id.clone();
            engine
                .execute(models::Action::StartSession { id: id.clone() })
                .unwrap();
            id
        };

        // Simulate updater restart preparing the orderly checkpoint before exiting/restarting.
        assert!(prepare_orderly_checkpoint_if_active(dir.path()).unwrap());

        // Even if the background engine ticks once more before being stopped by the
        // installer and writes orderly=false, the updater_restart marker must remain intact.
        let lifecycle_path = db_path.with_extension("lifecycle.json");
        let existing_summary = crate::lifecycle::read_checkpoint(&lifecycle_path)
            .and_then(|c| c.active_session)
            .expect("updater restart checkpoint written");
        crate::lifecycle::write_session_checkpoint(
            &lifecycle_path,
            crate::lifecycle::current_boot_id(),
            false,
            Some(existing_summary),
        )
        .unwrap();
        assert!(
            crate::lifecycle::read_checkpoint(&lifecycle_path)
                .unwrap()
                .orderly
        );

        // Even if the background engine had to restart on the same boot, startup_safety_net
        // must preserve the active session and its blocks instead of ending it.
        crate::startup_safety_net(dir.path());

        let snapshot = crate::cli::load_snapshot_readonly(&db_path).unwrap();
        let recovered = snapshot
            .sessions
            .iter()
            .find(|s| s.id == session_id)
            .expect("session preserved across startup_safety_net");
        assert!(matches!(
            recovered.status,
            models::Status::Running | models::Status::Preparing | models::Status::Paused
        ));
        assert_eq!(recovered.remaining_ms, 45 * 60_000);
        assert_eq!(recovered.focus.domains, vec!["youtube.com".to_string()]);
        assert_eq!(recovered.focus.apps, vec!["com.apple.TextEdit".to_string()]);

        // Simulate the restarted background engine consuming the orderly marker at startup.
        let resume =
            crate::lifecycle::startup(&lifecycle_path, crate::lifecycle::current_boot_id())
                .unwrap();
        assert!(resume);

        // Re-opening the engine resumes the live session and keeps its blocks intact.
        let engine = crate::engine::Engine::open(&db_path).unwrap();
        let resumed = engine
            .current()
            .sessions
            .into_iter()
            .find(|s| s.id == session_id)
            .unwrap();
        assert!(matches!(
            resumed.status,
            models::Status::Running | models::Status::Preparing
        ));
        assert_eq!(resumed.remaining_ms, 45 * 60_000);
        assert_eq!(resumed.focus.domains, vec!["youtube.com".to_string()]);
        assert_eq!(resumed.focus.apps, vec!["com.apple.TextEdit".to_string()]);
    }

    #[test]
    fn configured_app_and_site_blocks_survive_updater_restart_and_safety_net() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = crate::cli::db_path(dir.path());
        let (app_lock_id, site_lock_id) = {
            let mut engine = crate::engine::Engine::open(&db_path).unwrap();
            engine
                .execute(models::Action::CreateAppLock {
                    title: "Block TextEdit".into(),
                    kind: crate::allowances::TargetKind::App,
                    target: "com.apple.TextEdit".into(),
                    rule: crate::applocks::AppLockRuleInput::Timed { minutes: 30 },
                })
                .unwrap();
            let snap = engine
                .execute(models::Action::CreateAppLock {
                    title: "Block YouTube".into(),
                    kind: crate::allowances::TargetKind::Site,
                    target: "youtube.com".into(),
                    rule: crate::applocks::AppLockRuleInput::Timed { minutes: 30 },
                })
                .unwrap();
            (snap.app_locks[0].id.clone(), snap.app_locks[1].id.clone())
        };

        // Preparing an updater restart with no active session does not fail or clear blocks.
        assert!(!prepare_orderly_checkpoint_if_active(dir.path()).unwrap());
        assert!(crate::has_enforced_system_blocks_in_store(dir.path()));

        // Startup safety net after restart preserves standalone app and site blocks.
        crate::startup_safety_net(dir.path());
        assert!(crate::has_enforced_system_blocks_in_store(dir.path()));

        // Re-opening the engine reloads both locks and keeps them actively enforced.
        let engine = crate::engine::Engine::open(&db_path).unwrap();
        let snap = engine.current();
        assert_eq!(snap.app_locks.len(), 2);
        assert!(snap
            .app_locks
            .iter()
            .any(|l| l.id == app_lock_id && l.enabled));
        assert!(snap
            .app_locks
            .iter()
            .any(|l| l.id == site_lock_id && l.enabled));

        let now = crate::clock::now();
        let day_ms = crate::screen_time::local_day_start_ms(now);
        assert!(crate::applocks::enforced_lock_for_app(
            &snap.app_locks,
            &snap.screen_time_usage,
            day_ms,
            now,
            "com.apple.TextEdit",
        )
        .is_some());
        assert!(crate::applocks::enforced_lock_for_site(
            &snap.app_locks,
            &snap.screen_time_usage,
            day_ms,
            now,
            "youtube.com",
        )
        .is_some());
        assert_eq!(
            crate::applocks::locked_site_rules(
                &snap.app_locks,
                &snap.screen_time_usage,
                day_ms,
                now
            ),
            vec!["youtube.com".to_string()]
        );
    }

    #[test]
    fn required_flag_and_fail_open_result_behave_safely() {
        assert!(!parse_required_flag(&serde_json::json!({})));
        assert!(!parse_required_flag(
            &serde_json::json!({ "required": false })
        ));
        assert!(!parse_required_flag(
            &serde_json::json!({ "required": "true" })
        ));
        assert!(parse_required_flag(
            &serde_json::json!({ "required": true })
        ));

        let failed = UpdateCheckResult::failed(InstallChannel::Direct);
        assert!(!failed.available);
        assert!(!failed.required);
        assert!(!failed.mandatory);
        assert!(failed.check_failed);
    }

    #[test]
    fn tauri_conf_updater_config_matches_release_contract() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["bundle"]["createUpdaterArtifacts"], true);
        let pubkey = conf["plugins"]["updater"]["pubkey"].as_str().unwrap();
        assert!(!pubkey.trim().is_empty());
        let endpoints = conf["plugins"]["updater"]["endpoints"].as_array().unwrap();
        assert_eq!(endpoints.len(), 2);
        for ep in endpoints {
            let url = ep.as_str().unwrap();
            assert!(
                url.starts_with("https://"),
                "production updater endpoints must use HTTPS: {url}"
            );
        }
        assert_eq!(
            endpoints[0].as_str().unwrap(),
            "https://preelock.vercel.app/updates.json"
        );
        assert_eq!(
            endpoints[1].as_str().unwrap(),
            "https://raw.githubusercontent.com/Prashantpd7/Preelock-Productivity-App/main/public/updates.json"
        );
    }

    #[test]
    fn release_updates_json_format_has_required_platforms_and_fields() {
        let sample = serde_json::json!({
            "version": "0.5.22",
            "notes": "Release notes",
            "pub_date": "2026-11-29T17:00:00Z",
            "required": false,
            "platforms": {
                "darwin-aarch64": {
                    "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=",
                    "url": "https://preelock.vercel.app/downloads/Preelock-macOS-Apple-Silicon.app.tar.gz"
                },
                "darwin-x86_64": {
                    "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=",
                    "url": "https://preelock.vercel.app/downloads/Preelock-macOS-Intel.app.tar.gz"
                },
                "windows-x86_64": {
                    "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=",
                    "url": "https://preelock.vercel.app/downloads/Preelock-Windows-Setup.exe"
                }
            }
        });
        assert!(is_strictly_newer(
            "0.5.21",
            sample["version"].as_str().unwrap()
        ));
        assert_eq!(sample["required"].as_bool(), Some(false));
        for target in ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"] {
            assert!(sample["platforms"][target]["signature"].as_str().is_some());
            assert!(sample["platforms"][target]["url"]
                .as_str()
                .unwrap()
                .starts_with("https://preelock.vercel.app/downloads/"));
        }
    }

    #[test]
    fn macos_relaunch_script_enforces_wait_kill9_retry_single_instance_and_logging() {
        let log_path = updater_restart_log_path(Path::new("/tmp/preelock-data"));
        assert_eq!(
            log_path,
            Path::new("/tmp/preelock-data/preelock-updater-restart.log")
        );
        assert_eq!(
            macos_app_bundle_root(Path::new(
                "/Applications/Preelock.app/Contents/MacOS/preelock"
            )),
            Some(std::path::PathBuf::from("/Applications/Preelock.app"))
        );
        assert_eq!(
            macos_app_bundle_root(Path::new("/usr/local/bin/preelock")),
            None
        );

        let script = build_macos_relaunch_script("/usr/bin/open", MACOS_RELAUNCH_MAX_WAIT_POLLS);
        assert!(script.contains("sleep 0.1"));
        assert!(script.contains("300"));
        assert!(script.contains("kill -9"));
        assert!(script.contains("sleep 1"));
        assert!(script.contains("'/usr/bin/open'"));
        assert!(script.contains("PREELOCK_DATA_DIR"));
        assert!(script.contains("tail -n 100"));
        for open_line in script
            .lines()
            .filter(|line| line.contains("'/usr/bin/open'"))
        {
            assert!(!open_line.contains(" -n "));
            assert!(!open_line.contains("\"-n\""));
            assert!(open_line.contains("-a \"$bundle\""));
        }
    }

    #[cfg(unix)]
    #[test]
    fn macos_relaunch_script_retries_open_and_caps_restart_log_at_100_lines() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let log_path = updater_restart_log_path(dir.path());
        let seed: String = (1..=105).map(|i| format!("old-line-{i}\n")).collect();
        std::fs::write(&log_path, seed).unwrap();

        let state_file = dir.path().join("open-attempts.txt");
        let mock_open = dir.path().join("mock-open.sh");
        let mock_body = format!(
            "#!/bin/sh\necho \"$*\" >> '{}'\ncount=$(wc -l < '{}')\nif [ \"$count\" -eq 1 ]; then\n  echo \"LaunchServices busy\" >&2\n  exit 1\nfi\nexit 0\n",
            state_file.display(),
            state_file.display()
        );
        std::fs::write(&mock_open, mock_body).unwrap();
        std::fs::set_permissions(&mock_open, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut child = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg("sleep 0.2")
            .spawn()
            .unwrap();
        let child_pid = child.id();
        std::thread::spawn(move || {
            let _ = child.wait();
        });

        let script = build_macos_relaunch_script(mock_open.to_str().unwrap(), 50);
        let status = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .arg("_")
            .arg(child_pid.to_string())
            .arg("/Applications/Preelock.app")
            .arg(&log_path)
            .arg(dir.path())
            .status()
            .unwrap();
        assert!(status.success());

        let attempts = std::fs::read_to_string(&state_file).unwrap();
        let attempt_lines: Vec<&str> = attempts.lines().collect();
        assert_eq!(attempt_lines.len(), 2);
        assert!(attempt_lines[0].contains("PREELOCK_DATA_DIR="));
        assert!(attempt_lines[0].contains("-a /Applications/Preelock.app"));

        let log_content = std::fs::read_to_string(&log_path).unwrap();
        let lines: Vec<&str> = log_content.lines().collect();
        assert_eq!(lines.len(), 100);
        assert_eq!(lines[0], "old-line-7");
        let last = lines[99];
        assert!(last.contains(&format!("pid={child_pid}")));
        assert!(last.contains("bundle=\"/Applications/Preelock.app\""));
        assert!(last.contains("exited=graceful"));
        assert!(last.contains("open=true"));
        assert!(last.contains("retry_succeeded_after_rc=1"));
    }

    #[cfg(unix)]
    #[test]
    fn macos_relaunch_script_force_kills_stuck_pid_before_open() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let log_path = updater_restart_log_path(dir.path());
        let alive_marker = dir.path().join("pid-alive-at-open.txt");

        let mut child = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg("trap '' TERM; sleep 30")
            .spawn()
            .unwrap();
        let child_pid = child.id();
        std::thread::spawn(move || {
            let _ = child.wait();
        });

        let mock_open = dir.path().join("mock-open.sh");
        let mock_body = format!(
            "#!/bin/sh\nif kill -0 {child_pid} 2>/dev/null; then echo alive > '{}'; else echo dead > '{}'; fi\nexit 0\n",
            alive_marker.display(),
            alive_marker.display()
        );
        std::fs::write(&mock_open, mock_body).unwrap();
        std::fs::set_permissions(&mock_open, std::fs::Permissions::from_mode(0o755)).unwrap();

        let script = build_macos_relaunch_script(mock_open.to_str().unwrap(), 2);
        let status = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .arg("_")
            .arg(child_pid.to_string())
            .arg("/Applications/Preelock.app")
            .arg(&log_path)
            .arg("")
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(
            std::fs::read_to_string(&alive_marker).unwrap().trim(),
            "dead"
        );

        let log_content = std::fs::read_to_string(&log_path).unwrap();
        let last = log_content.lines().last().unwrap();
        assert!(last.contains(&format!("pid={child_pid}")));
        assert!(last.contains("exited=force_killed"));
        assert!(last.contains("open=true"));
    }
}

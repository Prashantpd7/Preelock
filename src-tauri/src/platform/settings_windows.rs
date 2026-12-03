//! Windows settings use native dialogs, per-user startup registration and OS alerts.
use crate::platform::packaging::{self, StartupState};
use std::sync::OnceLock;
use tauri_plugin_notification::NotificationExt;
use winreg::{enums::*, RegKey};
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// The Application User Model ID this app claims.
///
/// One constant for all three places Windows needs it, because a mismatch
/// between them is silent and breaks toast clicks: the
/// `HKCU\Software\Classes\AppUserModelId\<AUMID>` entry that gives the toast
/// its display name and icon, the AUMID passed to
/// `CreateToastNotifierWithId`, and — the one that used to be missing — the
/// *process* AUMID. Tauri's notification plugin sets the same value on the
/// toast (`notification.app_id(&self.identifier)`), and Tauri's NSIS/MSI
/// installers tag the Start-Menu shortcut with it, which is what the
/// notification platform uses to resolve a click back to the app.
///
/// MSIX builds get their AUMID from the package identity instead, and dev
/// builds (`target/debug`) have no shortcut at all, so both are excluded by
/// `should_advertise_aumid`.
pub const AUMID: &str = "com.preelock.desktop";

/// Whether this process may claim `AUMID` as its own.
///
/// Pure so the rule is testable on every host OS: claiming an AUMID that no
/// Start-Menu shortcut owns would make the shell group the window under an
/// identity the notification platform cannot activate — the Windows analogue
/// of the macOS "Preelock is not open anymore" dead-end.
pub fn should_advertise_aumid(exe_dir: &str, packaged: bool) -> bool {
    if packaged {
        return false;
    }
    let dir = exe_dir.replace('\\', "/").to_lowercase();
    // Mirrors tauri-plugin-notification's own carve-out for `cargo run` /
    // `tauri dev`, where notifications go through the always-registered
    // PowerShell AUMID instead.
    !(dir.ends_with("/target/debug") || dir.ends_with("/target/release"))
}

/// An MSIX package installs under `WindowsApps` and virtualises HKCU writes,
/// so a registry Run entry is invisible at sign-in. Installed packages use the
/// manifest `startupTask` extension through the Windows API instead.
pub fn is_packaged() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.to_str().map(packaging::is_packaged_exe))
        .unwrap_or(false)
}
fn startup_task() -> Result<windows::ApplicationModel::StartupTask, String> {
    use windows::core::HSTRING;
    windows::ApplicationModel::StartupTask::GetAsync(&HSTRING::from(packaging::STARTUP_TASK_ID))
        .and_then(|operation| operation.join())
        .map_err(|error| error.message())
}
fn packaged_login_value() -> i32 {
    match startup_task().and_then(|task| task.State().map_err(|error| error.message())) {
        Ok(state) => StartupState::from_winrt(state.0).login_value(),
        Err(error) => {
            log::warn!("Could not read the Windows startup task: {error}");
            -1
        }
    }
}
fn set_packaged_login(on: bool) -> Result<(), String> {
    let task = startup_task()?;
    if on {
        task.RequestEnableAsync()
            .and_then(|operation| operation.join())
            .map_err(|error| error.message())?;
    } else {
        task.Disable().map_err(|error| error.message())?;
    }
    // Report what Windows actually stored instead of assuming the request won.
    let state = StartupState::from_winrt(task.State().map_err(|error| error.message())?.0);
    let stored_as_requested = match on {
        true => state.is_on(),
        false => !state.is_on(),
    };
    if stored_as_requested {
        return Ok(());
    }
    Err(match state {
        StartupState::PolicyOff => {
            "Windows policy prevents Preelock from opening when you sign in.".into()
        }
        StartupState::PolicyOn => {
            "Windows policy keeps Preelock opening when you sign in; change it in your organization's policy.".into()
        }
        _ if on => {
            "Windows did not enable Preelock at sign-in. Enable it in Settings > Apps > Startup."
                .into()
        }
        _ => "Windows did not disable Preelock at sign-in.".into(),
    })
}

pub fn enable_background_startup() -> Result<(), String> {
    if !is_packaged() {
        return Ok(());
    }
    let task = windows::ApplicationModel::StartupTask::GetAsync(&windows::core::HSTRING::from(
        packaging::BACKGROUND_STARTUP_TASK_ID,
    ))
    .and_then(|operation| operation.join())
    .map_err(|error| error.message())?;
    task.RequestEnableAsync()
        .and_then(|operation| operation.join())
        .map_err(|error| error.message())?;
    let state = StartupState::from_winrt(task.State().map_err(|error| error.message())?.0);
    if state.is_on() {
        Ok(())
    } else {
        Err("Windows did not enable the Preelock background startup task.".into())
    }
}
pub fn approve_quit() {}

pub fn install_quit_guard(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if let Err(error) = migrate_login_label() {
        log::warn!("Startup label migration deferred: {error}");
    }
    if is_packaged() {
        if let Err(error) = migrate_packaged_startup_task() {
            log::warn!("Packaged startup task migration deferred: {error}");
        }
    }
    APP.set(app.clone())
        .map_err(|_| "Settings already initialized.".to_string())?;
    let window = app
        .get_webview_window("main")
        .ok_or("Main window unavailable")?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    if unsafe {
        windows_sys::Win32::UI::Shell::SetWindowSubclass(hwnd.0.cast(), Some(shutdown_proc), 1, 0)
    } == 0
    {
        return Err("Could not install Windows shutdown handler".into());
    }
    Ok(())
}

// Observe the OS's confirmed shutdown, not a query that can be cancelled.
unsafe extern "system" fn shutdown_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    message: u32,
    wparam: usize,
    lparam: isize,
    _id: usize,
    _data: usize,
) -> isize {
    use windows_sys::Win32::UI::{
        Shell::DefSubclassProc,
        WindowsAndMessaging::{WM_ENDSESSION, WM_QUERYENDSESSION},
    };
    if message == WM_QUERYENDSESSION {
        return 1;
    }
    if message == WM_ENDSESSION && wparam != 0 {
        crate::lifecycle::system_shutdown();
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}
fn enabled(key: &str, value: &str) -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(key)
        .ok()
        .and_then(|k| k.get_value::<u32, _>(value).ok())
        .unwrap_or(1)
        != 0
}
// Rename only an existing opt-in registration. Preserve Windows' disabled state
// before creating the new value; never enable startup for a user without one.
fn migrate_login_label() -> Result<bool, String> {
    if is_packaged() {
        return Ok(false);
    }
    let Ok(key) =
        RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(RUN, KEY_READ | KEY_WRITE)
    else {
        return Ok(false);
    };
    let legacy = key.get_value::<String, _>("VYSTRIQ").ok();
    let mut migrated = false;
    if key.get_value::<String, _>("Preelock").is_err() {
        let Some(legacy) = legacy.as_ref() else {
            return Ok(false);
        };
        key.set_value("Preelock", legacy)
            .map_err(|e| e.to_string())?;
        migrated = true;
    }
    let approval = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    if let Ok(state) =
        RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(approval, KEY_READ | KEY_WRITE)
    {
        if state.get_raw_value("Preelock").is_err() {
            if let Ok(value) = state.get_raw_value("VYSTRIQ") {
                state
                    .set_raw_value("Preelock", &value)
                    .map_err(|e| e.to_string())?;
                migrated = true;
            }
        }
    }
    if legacy.is_some() {
        key.delete_value("VYSTRIQ").map_err(|e| e.to_string())?;
    }
    Ok(migrated)
}

fn migrate_packaged_startup_task() -> Result<bool, String> {
    use windows::core::HSTRING;
    let Ok(legacy_task) = windows::ApplicationModel::StartupTask::GetAsync(&HSTRING::from(
        packaging::LEGACY_STARTUP_TASK_ID,
    ))
    .and_then(|operation| operation.join()) else {
        return Ok(false);
    };
    let Ok(state) = legacy_task.State() else {
        return Ok(false);
    };
    let legacy_state = StartupState::from_winrt(state.0);
    let mut migrated = false;
    if legacy_state.is_on() {
        if let Ok(new_task) = startup_task() {
            let _ = new_task.RequestEnableAsync().and_then(|op| op.join());
            migrated = true;
        }
    }
    let _ = legacy_task.Disable();
    Ok(migrated)
}
pub fn info() -> Result<serde_json::Value, String> {
    use windows_sys::Win32::{Foundation::SYSTEMTIME, System::SystemInformation::GetLocalTime};
    let mut time: SYSTEMTIME = unsafe { std::mem::zeroed() };
    unsafe {
        GetLocalTime(&mut time);
    }
    let packaged = is_packaged();
    let login = if packaged {
        packaged_login_value()
    } else if RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN)
        .ok()
        .and_then(|k| k.get_value::<String, _>("Preelock").ok())
        .is_some()
    {
        1
    } else {
        0
    };
    // A packaged app's per-app notification switch lives under its package
    // family name, not the unpackaged identifier, so only the global switch is
    // reported there rather than claiming a state we cannot read.
    let notifications = enabled(
        r"Software\Microsoft\Windows\CurrentVersion\PushNotifications",
        "ToastEnabled",
    ) && (packaged
        || enabled(
            r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\com.preelock.desktop",
            "Enabled",
        ));
    Ok(serde_json::json!({
        "login": login,
        "notifications": if notifications {2} else {1},
        "accessibility": if crate::platform::accessibility_status(false).is_granted() { 1 } else { 0 },
        "day": time.wDayOfWeek,
        "date": format!("{}-{}-{}", time.wYear,time.wMonth,time.wDay),
        "time": format!("{:02}:{:02}",time.wHour,time.wMinute)
    }))
}
pub fn login(on: bool) -> Result<(), String> {
    // Never register a dev/build binary for open-at-login: the registry
    // would launch the raw exe outside its installed context. Only the
    // installed app (NSIS/MSIX) qualifies. Always allow unregister
    // (cleanup of a bad entry).
    if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let p = exe.to_string_lossy().to_lowercase().replace('/', "\\");
        if p.contains("\\target\\debug\\") || p.contains("\\target\\release\\") {
            return Err("Open at login is available in the installed app.".into());
        }
    }
    if is_packaged() {
        return set_packaged_login(on);
    }
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(RUN)
        .map_err(|e| e.to_string())?;
    if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        key.set_value("Preelock", &format!("\"{}\"", exe.display()))
            .map_err(|e| e.to_string())?;
        key.set_value(
            "Preelock Background",
            &format!("\"{}\" --background", exe.display()),
        )
        .map_err(|e| e.to_string())
    } else {
        let _ = key.delete_value("Preelock Background");
        match key.delete_value("Preelock") {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}
/// Keep the background supervisor registered to start at sign-in.
///
/// `login` follows the open-at-login preference, which is session/schedule
/// conditional and removes both Run values when it is off. The supervisor is
/// not that preference: it is the process that reopens the GUI and resumes an
/// active session after a restart or shutdown, and macOS gets it
/// unconditionally from its launchd LaunchAgent. It opens no window on its
/// own; only a healthy active session makes it reopen the GUI.
pub fn register_background_login() -> Result<(), String> {
    if is_packaged() {
        return enable_background_startup();
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let path = exe.to_string_lossy().to_lowercase().replace('/', "\\");
    // Same dev-binary carve-out as `login`: never register a build.
    if path.contains("\\target\\debug\\") || path.contains("\\target\\release\\") {
        return Ok(());
    }
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(RUN)
        .map_err(|e| e.to_string())?;
    key.set_value(
        "Preelock Background",
        &format!("\"{}\" --background", exe.display()),
    )
    .map_err(|e| e.to_string())
}
pub fn permission() -> bool {
    info().is_ok_and(|i| i["notifications"] == 2)
}
pub fn ensure_aumid_registered() {
    if is_packaged() {
        return;
    }
    if let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(format!(r"Software\Classes\AppUserModelId\{AUMID}"))
    {
        let _ = key.set_value("DisplayName", &"Preelock");
        let _ = key.set_value("ShowInSettings", &1u32);
        if let Ok(exe) = std::env::current_exe() {
            let _ = key.set_value("IconUri", &exe.to_string_lossy().to_string());
        }
    }
}

/// Bind `AUMID` to this process.
///
/// Microsoft requires an application to set its AppUserModelID during the
/// initial startup routine, before it presents any UI. Without it:
///
///   * the window groups under the raw executable instead of "Preelock" on the
///     taskbar, so a reopened app can look like a second, unrelated button;
///   * the `AppUserModelId` registry entry above and the installer's
///     Start-Menu shortcut describe an identity no running process claims,
///     which is why a toast click can appear to do nothing on an unpackaged
///     (NSIS or raw `.exe`) install.
///
/// Called from the GUI before the Tauri builder exists. Best-effort: a failure
/// is logged and startup continues, because notifications still render (the
/// registry entry covers that) and losing taskbar grouping must never stop the
/// app from opening.
pub fn advertise_app_user_model_id() {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|parent| parent.display().to_string()))
        .unwrap_or_default();
    if !should_advertise_aumid(&exe_dir, is_packaged()) {
        return;
    }
    ensure_aumid_registered();
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    let wide: Vec<u16> = std::ffi::OsStr::new(AUMID)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    match unsafe { SetCurrentProcessExplicitAppUserModelID(PCWSTR(wide.as_ptr())) } {
        Ok(()) => log::info!("Advertised Windows AppUserModelID {AUMID} for this process."),
        Err(error) => log::warn!("Could not set the Windows AppUserModelID: {error}"),
    }
}
pub fn request_authorization() {
    ensure_aumid_registered();
}
/// Whether an OS notification can be shown from this process.
/// When the GUI handle is installed, notifications use Tauri's plugin;
/// in `--background`, notifications use Windows ToastNotificationManager
/// directly in the logged-in user's interactive session.
pub fn can_notify() -> bool {
    true
}

/// Windows keeps the engine's in-app reminder: there is no OS-scheduled
/// calendar notification here, so the engine tick still posts it.
pub fn system_reminder_scheduling() -> bool {
    false
}

pub fn schedule_daily_reminder(_time: &str, _days: &[u32], _sound: bool) {}

pub fn cancel_daily_reminder() {}

fn escape_toast_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn notify_headless_toast(title: &str, body: &str) -> Result<(), String> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED},
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    ensure_aumid_registered();
    let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
    let xml = format!(
        "<toast activationType=\"foreground\"><visual><binding template=\"ToastText02\"><text id=\"1\">{}</text><text id=\"2\">{}</text></binding></visual><audio src=\"ms-winsoundevent:Notification.Default\"/></toast>",
        escape_toast_xml(title),
        escape_toast_xml(body)
    );
    let doc = XmlDocument::new().map_err(|e| e.message())?;
    doc.LoadXml(&HSTRING::from(xml)).map_err(|e| e.message())?;
    let toast = ToastNotification::CreateToastNotification(&doc).map_err(|e| e.message())?;
    let notifier = if is_packaged() {
        ToastNotificationManager::CreateToastNotifier()
    } else {
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))
    }
    .map_err(|e| e.message())?;
    notifier.Show(&toast).map_err(|e| e.message())
}

/// The kind travels with the text on Windows too; the toast activation path does
/// not need it, so this is the same delivery as `notify`. (There is no in-process
/// centre delegate to install here: WinRT activation owns toast clicks, and
/// `platform::install_notification_delegate` is the shared no-op stub.)
pub fn notify_kind(_kind: &str, title: &str, body: &str) {
    notify(title, body);
}

pub fn notify(title: &str, body: &str) {
    if cfg!(test) {
        return;
    }
    if let Some(app) = APP.get() {
        if let Err(error) = app.notification().builder().title(title).body(body).show() {
            log::warn!("Windows notification failed: {error}");
        }
        return;
    }
    if let Err(error) = notify_headless_toast(title, body) {
        log::warn!("Windows headless toast notification failed: {error}");
    }
}

/// Post a notification and report the outcome.
///
/// WinRT `Show()` is synchronous, so a short-lived CLI process cannot lose the
/// toast the way macOS can; the only real difference from `notify` is that the
/// error reaches the caller instead of only the log. An AUMID that the
/// notification platform cannot resolve shows up here, which is exactly the
/// failure that makes a toast click do nothing.
pub fn notify_checked(_kind: &str, title: &str, body: &str) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    if let Some(app) = APP.get() {
        return app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .show()
            .map_err(|error| error.to_string());
    }
    notify_headless_toast(title, body)
}
pub fn sound(volume: u32) {
    if cfg!(test) || volume == 0 {
        return;
    }
    // A short PCM chime with its own gain; never change the system volume.
    std::thread::spawn(move || {
        use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_MEMORY, SND_NODEFAULT};
        let count = 11025u32;
        let mut wav = Vec::new();
        wav.extend(b"RIFF");
        wav.extend((36 + count * 2).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(44100u32.to_le_bytes());
        wav.extend(88200u32.to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend((count * 2).to_le_bytes());
        for i in 0..count {
            let envelope = (1.0 - i as f32 / count as f32).min(i as f32 / 441.0);
            let sample = ((i as f32 * 880.0 * std::f32::consts::TAU / 44100.0).sin()
                * envelope
                * volume.min(100) as f32
                / 100.0
                * 12000.0) as i16;
            wav.extend(sample.to_le_bytes());
        }
        unsafe {
            PlaySoundW(
                wav.as_ptr().cast(),
                std::ptr::null_mut(),
                SND_MEMORY | SND_NODEFAULT,
            );
        }
    });
}
pub fn file(save: bool, name: &str) -> Result<String, String> {
    let extension = if name.ends_with(".csv") {
        "csv"
    } else {
        "json"
    };
    let dialog = rfd::FileDialog::new()
        .set_file_name(name)
        .add_filter("Preelock files", &[extension]);
    let path = if save {
        dialog.save_file()
    } else {
        dialog.pick_file()
    };
    Ok(path
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::should_advertise_aumid;

    /// An installed, unpackaged build is the one case that must claim the
    /// AUMID: it has a Start-Menu shortcut the installer tagged with it, which
    /// is how the notification platform resolves a toast click back to the app.
    #[test]
    fn installed_unpackaged_builds_advertise_the_aumid() {
        assert!(should_advertise_aumid(r"C:\Program Files\Preelock", false));
        assert!(should_advertise_aumid("/opt/preelock", false));
    }

    /// MSIX owns its AUMID through the package identity. Overriding it would
    /// split the toast, the taskbar button and the package apart.
    #[test]
    fn packaged_builds_keep_their_package_identity() {
        assert!(!should_advertise_aumid(
            r"C:\Program Files\WindowsApps\com.preelock_0.5.20_x64__p028m5nv22zw2",
            true
        ));
    }

    /// `cargo run` and `tauri dev` have no shortcut carrying the AUMID, and
    /// the plugin deliberately routes dev notifications through the
    /// always-registered PowerShell AUMID. Claiming an unbacked AUMID there
    /// would change notification behaviour during development.
    #[test]
    fn dev_builds_do_not_advertise_an_unbacked_aumid() {
        assert!(!should_advertise_aumid(
            r"C:\Users\dev\My_Workspace\Preelock\src-tauri\target\debug",
            false
        ));
        assert!(!should_advertise_aumid(
            r"C:\Users\dev\My_Workspace\Preelock\src-tauri\target\release",
            false
        ));
        // Case and separator insensitive: Windows paths arrive both ways.
        assert!(!should_advertise_aumid(
            "/home/dev/Preelock/src-tauri/Target/Debug",
            false
        ));
        // A directory that merely contains "target" is not a dev build.
        assert!(should_advertise_aumid(
            r"C:\Users\dev\target\Preelock",
            false
        ));
    }
}

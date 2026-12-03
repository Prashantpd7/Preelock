//! Small native settings adapter; unsupported platforms return explicit errors.
#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CStr, CString};
    unsafe extern "C" {
        fn preelock_install_quit_guard(callback: extern "C" fn(), shutdown: extern "C" fn())
            -> i32;
        fn preelock_settings_info() -> *mut c_char;
        fn preelock_login(enabled: i32) -> *mut c_char;
        fn preelock_notification_permission() -> i32;
        fn preelock_request_notification_authorization();
        fn preelock_notify_ctx(
            identifier: *const c_char,
            kind: *const c_char,
            title: *const c_char,
            body: *const c_char,
        );
        fn preelock_notify_ctx_wait(
            identifier: *const c_char,
            kind: *const c_char,
            title: *const c_char,
            body: *const c_char,
            timeout_ms: i32,
            error_out: *mut c_char,
            error_cap: i32,
        ) -> i32;
        fn preelock_sound(volume: f32);
        fn preelock_file_panel(save: i32, filename: *const c_char) -> *mut c_char;
        fn preelock_free(p: *mut c_char);
        fn preelock_schedule_daily_reminder(
            time: *const c_char,
            days: *const c_char,
            title: *const c_char,
            body: *const c_char,
            sound: i32,
        ) -> i32;
        fn preelock_cancel_daily_reminder();
    }
    fn text(p: *mut c_char) -> Result<String, String> {
        if p.is_null() {
            return Err("System settings unavailable.".into());
        }
        let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
        unsafe { preelock_free(p) };
        Ok(s)
    }
    static QUIT_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
    extern "C" fn native_quit_requested() {
        if let Some(app) = QUIT_APP.get() {
            crate::quit(app);
        }
    }
    pub fn approve_quit() {
        crate::platform::approve_quit();
    }
    pub fn install_quit_guard(app: &tauri::AppHandle) -> Result<(), String> {
        QUIT_APP
            .set(app.clone())
            .map_err(|_| "Quit guard already installed.")?;
        if unsafe {
            preelock_install_quit_guard(native_quit_requested, crate::lifecycle::system_shutdown)
        } == 0
        {
            return Err("Could not install the Mac quit guard.".into());
        }
        Ok(())
    }
    pub fn info() -> Result<serde_json::Value, String> {
        serde_json::from_str(&text(unsafe { preelock_settings_info() })?).map_err(|e| e.to_string())
    }
    pub fn login(enabled: bool) -> Result<(), String> {
        let error = text(unsafe { preelock_login(i32::from(enabled)) })?;
        if error.is_empty() {
            Ok(())
        } else {
            Err(error)
        }
    }
    pub fn permission() -> bool {
        unsafe { preelock_notification_permission() != 0 }
    }
    pub fn request_authorization() {
        unsafe { preelock_request_notification_authorization() };
    }
    /// macOS notifications go through the native `preelock_notify_ctx`
    /// call, which needs no app handle: they can be shown from any
    /// process, including the background engine.
    pub fn can_notify() -> bool {
        true
    }
    pub fn notify(title: &str, body: &str) {
        notify_kind("general", title, body);
    }
    /// Post a notification and report whether the notification centre accepted
    /// it. Only for short-lived processes (the CLI): a plain `notify` from a
    /// process that exits immediately is dropped by `usernoted`, because it
    /// validates the sender by pid after the call already returned.
    pub fn notify_checked(kind: &str, title: &str, body: &str) -> Result<(), String> {
        let identifier = super::stable_notification_id(kind, title, body);
        let identifier = CString::new(identifier).unwrap_or_default();
        let kind = CString::new(kind).unwrap_or_default();
        let (t, b) = (CString::new(title), CString::new(body));
        let (t, b) = (t.map_err(|e| e.to_string())?, b.map_err(|e| e.to_string())?);
        let mut buffer = [0_u8; 256];
        let status = unsafe {
            preelock_notify_ctx_wait(
                identifier.as_ptr(),
                kind.as_ptr(),
                t.as_ptr(),
                b.as_ptr(),
                2500,
                buffer.as_mut_ptr().cast::<std::os::raw::c_char>(),
                buffer.len() as i32,
            )
        };
        match status {
            // -2: unbundled development build, delivered through osascript.
            0 | -2 => Ok(()),
            1 => Err(format!(
                "the notification centre rejected it: {}",
                CStr::from_bytes_until_nul(&buffer)
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|_| "no detail".into())
            )),
            _ => Err(
                "the notification centre never answered — check that Preelock is \
                 allowed to send notifications in System Settings → Notifications"
                    .into(),
            ),
        }
    }
    /// Post a notification with a non-sensitive kind (`reminder`, `warning`,
    /// `general`). The kind and a stable identifier travel with the request so a
    /// click that cold-launches the GUI can be understood without logging the
    /// notification text, and so one reminder replaces itself instead of
    /// stacking duplicate banners.
    pub fn notify_kind(kind: &str, title: &str, body: &str) {
        let identifier = super::stable_notification_id(kind, title, body);
        let identifier = CString::new(identifier).unwrap_or_default();
        let kind = CString::new(kind).unwrap_or_default();
        if let (Ok(t), Ok(b)) = (CString::new(title), CString::new(body)) {
            unsafe {
                preelock_notify_ctx(identifier.as_ptr(), kind.as_ptr(), t.as_ptr(), b.as_ptr())
            };
        }
    }
    pub fn sound(volume: u32) {
        if cfg!(test) || volume == 0 {
            return;
        }
        unsafe { preelock_sound(volume.min(100) as f32 / 100.0) };
    }
    /// True when reminders are delivered by the system instead of the engine
    /// tick. A scheduled calendar notification fires at its time even with
    /// Preelock closed, which an in-process tick can never do.
    pub fn system_reminder_scheduling() -> bool {
        true
    }
    /// Replace the system-scheduled daily focus reminder with one weekly
    /// notification per selected day at `time` (`"HH:MM"`). Days use the
    /// preference numbering (0 = Sunday). An empty day list removes it.
    pub fn schedule_daily_reminder(time: &str, days: &[u32], sound: bool) {
        let days = days
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let (Ok(time), Ok(days), Ok(title), Ok(body)) = (
            CString::new(time),
            CString::new(days),
            CString::new("Time to focus"),
            CString::new("Choose a task when you’re ready."),
        ) else {
            return;
        };
        unsafe {
            preelock_schedule_daily_reminder(
                time.as_ptr(),
                days.as_ptr(),
                title.as_ptr(),
                body.as_ptr(),
                i32::from(sound),
            );
        }
    }
    pub fn cancel_daily_reminder() {
        unsafe { preelock_cancel_daily_reminder() }
    }
    pub fn file(save: bool, name: &str) -> Result<String, String> {
        let name = CString::new(name).map_err(|e| e.to_string())?;
        text(unsafe { preelock_file_panel(i32::from(save), name.as_ptr()) })
    }
}
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod other {
    pub fn approve_quit() {}
    pub fn install_quit_guard(_: &tauri::AppHandle) -> Result<(), String> {
        Ok(())
    }
    pub fn info() -> Result<serde_json::Value, String> {
        Ok(serde_json::json!({"notifications":-1,"login":-1}))
    }
    pub fn login(_: bool) -> Result<(), String> {
        Err("Open at login is available on Mac only.".into())
    }
    pub fn permission() -> bool {
        false
    }
    pub fn request_authorization() {}
    /// Stub platform (Linux dev builds): `notify` is a no-op, so
    /// delivery is assumed — this keeps the engine's fire-once
    /// semantics identical to the shipped platforms. Only Windows
    /// gates on a real channel (see
    /// `settings_windows::can_notify`).
    pub fn can_notify() -> bool {
        true
    }
    pub fn notify(_: &str, _: &str) {}
    pub fn notify_kind(_: &str, _: &str, _: &str) {}
    pub fn notify_checked(_: &str, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    pub fn sound(_: u32) {}
    /// Other platforms keep the engine's in-app reminder.
    pub fn system_reminder_scheduling() -> bool {
        false
    }
    pub fn schedule_daily_reminder(_: &str, _: &[u32], _: bool) {}
    pub fn cancel_daily_reminder() {}
    pub fn file(_: bool, _: &str) -> Result<String, String> {
        Err("File tools are available on Mac only.".into())
    }
}
/// Stable notification identifier: the same kind and text map to the same id, so
/// a repeated reminder replaces the previous request rather than stacking.
/// FNV-1a, 64-bit — a stable hash across runs and processes (unlike
/// `DefaultHasher`, whose seed is not guaranteed).
/// Only the macOS module posts through it; Windows deliveries reuse the text
/// as-is (WinRT toast activation owns the click), so this stays test-covered
/// on those targets without being called in a production build.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn stable_notification_id(kind: &str, title: &str, body: &str) -> String {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut hash = OFFSET;
    for byte in kind
        .bytes()
        .chain(std::iter::once(0x1f_u8))
        .chain(title.bytes())
        .chain(std::iter::once(0x1f_u8))
        .chain(body.bytes())
    {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(PRIME);
    }
    format!("preelock-{hash:016x}")
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub use other::*;

#[cfg(target_os = "windows")]
pub use crate::platform::settings_windows::*;

#[cfg(test)]
mod tests {
    use super::stable_notification_id;

    #[test]
    fn notification_identifier_is_stable_and_kind_specific() {
        let first = stable_notification_id("reminder", "Time to focus", "Choose a task.");
        assert_eq!(
            first,
            stable_notification_id("reminder", "Time to focus", "Choose a task.")
        );
        assert!(first.starts_with("preelock-"));
        // Kind is part of the identity: a warning never overwrites a reminder.
        assert_ne!(
            first,
            stable_notification_id("warning", "Time to focus", "Choose a task.")
        );
        assert_ne!(
            first,
            stable_notification_id("reminder", "Time to focus", "Choose a task!")
        );
    }
}

use super::{Application, Sample};
use std::cell::RefCell;
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM},
    System::{
        SystemInformation::GetTickCount,
        Threading::{
            GetCurrentProcess, OpenProcess, QueryFullProcessImageNameW,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
    UI::{
        Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
        WindowsAndMessaging::{
            EnumChildWindows, EnumWindows, GetClassNameW, GetForegroundWindow,
            GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
            ShowWindowAsync, SW_MINIMIZE,
        },
    },
};

struct Camera {
    capture: windows::Media::Capture::MediaCapture,
    detector: windows::Media::FaceAnalysis::FaceDetector,
}

thread_local! {
    static CAMERA: RefCell<Option<Camera>> = const { RefCell::new(None) };
    static CAMERA_STATUS: RefCell<String> = RefCell::new("not_requested".into());
}

fn set_camera_status(status: &str) {
    CAMERA_STATUS.with(|current| *current.borrow_mut() = status.into());
}

fn windows_error_status(error: &windows::core::Error) -> &'static str {
    match error.code().0 as u32 {
        0x80070005 => "denied",
        0xC00DABE0 | 0x80070490 => "no_camera",
        _ => "camera_unavailable",
    }
}

fn ensure_windows_runtime() -> Result<(), String> {
    unsafe {
        windows::Win32::System::WinRT::RoInitialize(
            windows::Win32::System::WinRT::RO_INIT_MULTITHREADED,
        )
    }
    .map_err(|error| {
        if error.code().0 as u32 == 0x80010106 {
            String::new()
        } else {
            error.to_string()
        }
    })
}
// GetPackageFamilyName lives in kernel32 but windows-sys 0.61 does not
// expose it under the features this crate enables, so declare it
// directly (HANDLE = isize, PWSTR = *mut u16 in windows-sys terms).
// Two-call pattern: first call with a null buffer returns
// ERROR_INSUFFICIENT_BUFFER (122) and the required length; a process
// with no package returns APPMODEL_ERROR_NO_PACKAGE (15700).
extern "system" {
    fn GetPackageFamilyName(
        process: isize,
        package_family_name_length: *mut u32,
        package_family_name: *mut u16,
    ) -> i32;
}
fn image_of_pid(pid: u32) -> Option<String> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    let mut buffer = vec![0u16; 32768];
    let mut size = buffer.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size) };
    unsafe {
        CloseHandle(handle);
    }
    (ok != 0).then(|| String::from_utf16_lossy(&buffer[..size as usize]))
}
fn identity(hwnd: HWND) -> Option<(String, u32)> {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
    }
    image_of_pid(pid).map(|path| (path, pid))
}
fn file_name(path: &str) -> &str {
    path.rsplit(&['\\', '/'][..]).next().unwrap_or(path)
}
fn current_package_family_name() -> Option<String> {
    let process = unsafe { GetCurrentProcess() } as isize;
    let mut length = 0u32;
    let status = unsafe { GetPackageFamilyName(process, &mut length, std::ptr::null_mut()) };
    if status != 122 || length < 2 {
        return None;
    }

    let mut buffer = vec![0u16; length as usize];
    let status = unsafe { GetPackageFamilyName(process, &mut length, buffer.as_mut_ptr()) };
    (status == 0).then(|| {
        String::from_utf16_lossy(&buffer)
            .trim_end_matches('\0')
            .to_string()
    })
}
fn is_application_frame_host(exe_path: &str) -> bool {
    file_name(exe_path).eq_ignore_ascii_case("ApplicationFrameHost.exe")
}
/// Step 4: the foreground window's title, or empty when unavailable.
fn window_title(hwnd: HWND) -> String {
    let len = unsafe { GetWindowTextLengthW(hwnd) };
    if len <= 0 {
        return String::new();
    }
    let mut buffer = vec![0u16; len as usize + 1];
    let n = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    if n <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buffer[..n as usize])
    }
}
/// Step 4: resolve the Store app hosted inside an ApplicationFrameHost
/// window. UWP/MSIX apps run hosted: the foreground window belongs to
/// ApplicationFrameHost.exe, while the real app window is a child window
/// owned by the app's own process. Enumerate the child windows, take the
/// first child whose process has a package family name, and return
/// (store id, hosted pid, display name). None when no child resolves —
/// the caller must then fail open (keep skipping the host), never block
/// ApplicationFrameHost itself.
struct HostedSearch {
    afh_pid: u32,
    found: Option<(String, u32, String)>,
}
unsafe extern "system" fn collect_hosted(hwnd: HWND, param: LPARAM) -> i32 {
    let search = unsafe { &mut *(param as *mut HostedSearch) };
    if search.found.is_some() {
        return 0;
    }
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
    }
    if pid == 0 || pid == search.afh_pid {
        return 1;
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return 1;
    }
    let mut len = 0u32;
    let err = unsafe { GetPackageFamilyName(handle as isize, &mut len, std::ptr::null_mut()) };
    let pfn = if err == 122 && len > 1 {
        let mut buffer = vec![0u16; len as usize];
        let ok = unsafe { GetPackageFamilyName(handle as isize, &mut len, buffer.as_mut_ptr()) };
        unsafe {
            CloseHandle(handle);
        }
        if ok != 0 {
            return 1;
        }
        // Read up to the first NUL rather than trusting the returned
        // length's null-terminator convention.
        String::from_utf16_lossy(&buffer)
            .trim_end_matches('\0')
            .to_string()
    } else {
        unsafe {
            CloseHandle(handle);
        }
        return 1;
    };
    let Some(store_id) = crate::focus::store_id_from_pfn(&pfn) else {
        return 1;
    };
    if is_system_store_pfn(&pfn) {
        return 1;
    }
    let name = store_display_name(&pfn)
        .or_else(|| {
            image_of_pid(pid)
                .map(|exe| display_name(&exe))
                .filter(|n| !n.is_empty())
        })
        .unwrap_or_default();
    search.found = Some((store_id, pid, name));
    0
}
fn hosted_store_app(hwnd: HWND, afh_pid: u32) -> Option<(String, u32, String)> {
    let mut search = HostedSearch {
        afh_pid,
        found: None,
    };
    unsafe {
        EnumChildWindows(
            hwnd,
            Some(collect_hosted),
            &mut search as *mut HostedSearch as LPARAM,
        );
    }
    search.found
}
/// Windows system host / overlay / lock / search / notification processes that
/// are never user applications — skip them in Screen Time and App Lock.
const SYSTEM_PROCESSES: &[&str] = &[
    "ApplicationFrameHost.exe",
    "TextInputHost.exe",
    "WindowsInternal.ComposableShell.Experiences.TextInput.InputApp.exe",
    "ShellExperienceHost.exe",
    "ShellHost.exe",
    "StartMenuExperienceHost.exe",
    "SearchHost.exe",
    "SearchApp.exe",
    "SearchUI.exe",
    "SearchIndexer.exe",
    "MiniSearchHost.exe",
    "LockApp.exe",
    "LogonUI.exe",
    "winlogon.exe",
    "consent.exe",
    "CredentialUIBroker.exe",
    "UserOOBEBroker.exe",
    "SystemSettings.exe",
    "RuntimeBroker.exe",
    "sihost.exe",
    "ctfmon.exe",
    "dwm.exe",
    "csrss.exe",
    "conhost.exe",
    "dllhost.exe",
    "backgroundTaskHost.exe",
    "PickerHost.exe",
    "PeopleExperienceHost.exe",
    "ScreenClippingHost.exe",
    "SmartScreen.exe",
    "WWAHost.exe",
    "Widgets.exe",
    "WidgetService.exe",
    "WebExperienceHost.exe",
    "SecurityHealthSystray.exe",
    "msedgewebview2.exe",
    "explorer.exe",
];
const SYSTEM_STORE_PFN_PREFIXES: &[&str] = &[
    "microsoft.windows.shellexperiencehost_",
    "microsoft.windows.startmenuexperiencehost_",
    "microsoft.windows.search_",
    "microsoft.lockapp_",
    "microsoftwindows.client.",
    "microsoft.windows.cloudexperiencehost_",
    "microsoft.windows.contentdeliverymanager_",
    "microsoft.windows.apprep.chxapp_",
    "microsoft.windows.assignedaccesslockapp_",
    "microsoft.windows.capturepicker_",
    "microsoft.windows.oobebenefits",
    "microsoft.windows.oobenetwork",
    "microsoft.windows.parentalcontrols_",
    "microsoft.windows.peopleexperiencehost_",
    "microsoft.windows.pinningconfirmationdialog_",
    "microsoft.windows.sechealthui_",
    "microsoft.windows.xgpuejectdialog_",
    "microsoft.windows.callingshellapp_",
    "microsoft.bioenrollment_",
    "microsoft.creddialoghost_",
    "microsoft.aad.brokerplugin_",
    "microsoft.accountscontrol_",
    "microsoft.asynctextservice_",
    "microsoft.ecapp_",
    "microsoft.win32webviewhost_",
    "microsoft.xboxgamecallableui_",
    "microsoft.ui.xaml.",
    "microsoft.vclibs.",
    "microsoft.net.native.",
    "microsoft.windowsappruntime.",
    "microsoft.services.store.engagement_",
    "windows.immersivecontrolpanel_",
    "windows.cbspreview_",
    "ncsiuwpapp_",
    "1527c705-839a-4832-9118-54d4bd6a0c89_",
    "c5e2524a-ea46-4f67-841f-6a9465d9d515_",
    "e2a4f912-2574-4a75-9bb0-0d023378592b_",
    "f46d4000-fd22-4db4-ac8e-4e1ddde828fe_",
];
fn is_system_store_pfn(pfn: &str) -> bool {
    let lower = pfn.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    if current_package_family_name().is_some_and(|self_pfn| self_pfn.eq_ignore_ascii_case(&lower)) {
        return true;
    }
    SYSTEM_STORE_PFN_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}
fn is_system_process(exe_path: &str) -> bool {
    let exe = file_name(exe_path);
    if exe.to_ascii_lowercase().ends_with(".scr") {
        return true;
    }
    if SYSTEM_PROCESSES.iter().any(|s| s.eq_ignore_ascii_case(exe)) {
        return true;
    }
    let lower = exe_path.replace('/', "\\").to_ascii_lowercase();
    lower.contains("\\windows\\systemapps\\")
        || lower.contains("\\windows\\immersivecontrolpanel\\")
}
fn is_system_sample_target(id: &str, path: &str) -> bool {
    if let Some(pfn) = crate::focus::pfn_from_store_id(id) {
        return is_system_store_pfn(pfn) || (!path.is_empty() && is_system_process(path));
    }
    is_system_process(id) || (!path.is_empty() && is_system_process(path))
}
fn window_class_name(hwnd: HWND) -> String {
    let mut buffer = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    if n <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buffer[..n as usize])
    }
}
fn is_explorer_non_app_window(hwnd: HWND, exe_path: &str) -> bool {
    if !file_name(exe_path).eq_ignore_ascii_case("explorer.exe") {
        return false;
    }
    let class = window_class_name(hwnd);
    // Only real File Explorer folder windows count as app screen time;
    // Desktop, Taskbar, System Tray, and Alt-Tab switcher are shell UI.
    !(class.eq_ignore_ascii_case("CabinetWClass") || class.eq_ignore_ascii_case("ExploreWClass"))
}
fn clean_app_name(raw: &str) -> String {
    raw.trim_matches(|c: char| {
        c.is_whitespace()
            || ('\u{200E}'..='\u{200F}').contains(&c)
            || ('\u{202A}'..='\u{202E}').contains(&c)
            || c == '\u{FEFF}'
    })
    .to_string()
}
fn store_display_name(pfn: &str) -> Option<String> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = pfn.to_ascii_lowercase();
    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(&key) {
            return (!cached.is_empty()).then(|| cached.clone());
        }
    }
    let _ = ensure_windows_runtime();
    let resolved = (|| -> Option<String> {
        let manager = windows::Management::Deployment::PackageManager::new().ok()?;
        let packages = manager
            .FindPackagesByUserSecurityIdPackageFamilyName(
                &windows::core::HSTRING::new(),
                &windows::core::HSTRING::from(pfn),
            )
            .ok()?;
        for pkg in packages {
            if let Ok(entries) = pkg
                .GetAppListEntries()
                .or_else(|_| pkg.GetAppListEntriesAsync().and_then(|op| op.join()))
            {
                for entry in entries {
                    if let Ok(info) = entry.DisplayInfo() {
                        if let Ok(name) = info.DisplayName() {
                            let cleaned = clean_app_name(&name.to_string());
                            if !cleaned.is_empty() && !cleaned.starts_with("ms-resource:") {
                                return Some(cleaned);
                            }
                        }
                    }
                }
            }
            if let Ok(name) = pkg.DisplayName() {
                let cleaned = clean_app_name(&name.to_string());
                if !cleaned.is_empty() && !cleaned.starts_with("ms-resource:") {
                    return Some(cleaned);
                }
            }
        }
        None
    })();
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, resolved.clone().unwrap_or_default());
    }
    resolved
}
/// Proper display name for an exe: read the FileDescription from its version
/// resource (e.g. Code.exe -> "Visual Studio Code"). Queries the binary's
/// translation table first so localized / language-neutral resources resolve
/// cleanly, then falls back to common US-English codepages and finally the
/// exe stem.
fn display_name(exe_path: &str) -> String {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
    };
    let wide: Vec<u16> = OsStr::new(exe_path).encode_wide().chain(Some(0)).collect();
    let size = unsafe { GetFileVersionInfoSizeW(wide.as_ptr(), std::ptr::null_mut()) };
    if size != 0 {
        let mut data = vec![0u8; size as usize];
        if unsafe { GetFileVersionInfoW(wide.as_ptr(), 0, size, data.as_mut_ptr() as _) } != 0 {
            let mut langs: Vec<String> = Vec::new();
            let trans_sub: Vec<u16> = OsStr::new("\\VarFileInfo\\Translation")
                .encode_wide()
                .chain(Some(0))
                .collect();
            let mut tptr: *mut std::ffi::c_void = std::ptr::null_mut();
            let mut tlen = 0u32;
            if unsafe {
                VerQueryValueW(data.as_ptr() as _, trans_sub.as_ptr(), &mut tptr, &mut tlen)
            } != 0
                && !tptr.is_null()
                && tlen >= 4
            {
                let count = (tlen as usize) / 4;
                let pairs = unsafe { std::slice::from_raw_parts(tptr as *const [u16; 2], count) };
                for &[lang, cp] in pairs {
                    langs.push(format!("{lang:04X}{cp:04X}"));
                }
            }
            for fallback in ["040904B0", "040904E4", "000004B0"] {
                if !langs.iter().any(|l| l.eq_ignore_ascii_case(fallback)) {
                    langs.push(fallback.to_string());
                }
            }
            for lang in &langs {
                let sub: Vec<u16> =
                    OsStr::new(&format!("\\StringFileInfo\\{lang}\\FileDescription"))
                        .encode_wide()
                        .chain(Some(0))
                        .collect();
                let mut ptr: *mut std::ffi::c_void = std::ptr::null_mut();
                let mut len = 0u32;
                if unsafe { VerQueryValueW(data.as_ptr() as _, sub.as_ptr(), &mut ptr, &mut len) }
                    != 0
                    && !ptr.is_null()
                    && len > 1
                {
                    let slice = unsafe {
                        std::slice::from_raw_parts(ptr as *const u16, (len - 1) as usize)
                    };
                    let s = clean_app_name(&String::from_utf16_lossy(slice));
                    if !s.is_empty() {
                        return s;
                    }
                }
            }
        }
    }
    let file = file_name(exe_path);
    file.strip_suffix(".exe")
        .or_else(|| file.strip_suffix(".EXE"))
        .unwrap_or(file)
        .to_string()
}
unsafe extern "system" fn collect(hwnd: HWND, param: LPARAM) -> i32 {
    if unsafe { IsWindowVisible(hwnd) } != 0 {
        if let Some((id, pid)) = identity(hwnd) {
            let list = unsafe { &mut *(param as *mut Vec<Application>) };
            // Step 4: a running Store app appears under its store id
            // with its display name, so it can be picked in the wizard.
            // Unresolvable hosts keep the old behavior: skipped.
            if is_application_frame_host(&id) {
                if let Some((store_id, _, name)) = hosted_store_app(hwnd, pid) {
                    if !list.iter().any(|a| a.id == store_id) {
                        list.push(Application { id: store_id, name });
                    }
                }
                return 1;
            }
            if is_system_process(&id) {
                return 1;
            }
            if !list.iter().any(|a| a.id == id) {
                let name = display_name(&id);
                list.push(Application { id, name });
            }
        }
    }
    1
}
pub fn applications() -> Result<Vec<Application>, String> {
    let mut apps = vec![];
    if unsafe { EnumWindows(Some(collect), &mut apps as *mut Vec<Application> as LPARAM) } == 0 {
        return Err("Cannot enumerate application windows.".into());
    }
    Ok(apps)
}
pub fn installed_applications() -> Result<Vec<Application>, String> {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use winreg::{enums::*, RegKey};

    let _ = ensure_windows_runtime();
    let _ = unsafe {
        windows::Win32::System::Com::CoInitializeEx(
            None,
            windows::Win32::System::Com::COINIT_MULTITHREADED,
        )
    };

    let env_vars: Vec<(String, String)> = std::env::vars().collect();
    fn expand_env(input: &str, vars: &[(String, String)]) -> String {
        let mut out = String::with_capacity(input.len());
        let mut rest = input;
        while let Some(start) = rest.find('%') {
            out.push_str(&rest[..start]);
            let after_start = &rest[start + 1..];
            if let Some(end) = after_start.find('%') {
                let name = &after_start[..end];
                if let Some((_, val)) = vars.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)) {
                    out.push_str(val);
                } else {
                    out.push('%');
                    out.push_str(name);
                    out.push('%');
                }
                rest = &after_start[end + 1..];
            } else {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
        out.push_str(rest);
        out
    }

    fn is_helper_or_installer_name(name: &str, exe_path: &str) -> bool {
        let lower_name = name.to_ascii_lowercase();
        let lower_exe = file_name(exe_path).to_ascii_lowercase();
        let lower_path = exe_path.replace('/', "\\").to_ascii_lowercase();
        if !lower_exe.ends_with(".exe") {
            return true;
        }
        // Skip Windows system/administrative CLI & diagnostic binaries and
        // Python/Conda toolchain executables.
        if [
            "cmd.exe",
            "powershell.exe",
            "pwsh.exe",
            "mmc.exe",
            "control.exe",
            "regedit.exe",
            "perfmon.exe",
            "resmon.exe",
            "msconfig.exe",
            "dfrgui.exe",
            "cleanmgr.exe",
            "charmap.exe",
            "dxdiag.exe",
            "msinfo32.exe",
            "narrator.exe",
            "osk.exe",
            "magnify.exe",
            "mstsc.exe",
            "psr.exe",
            "iscsicpl.exe",
            "odbcad32.exe",
            "rstrui.exe",
            "sdclt.exe",
            "mrt.exe",
            "sndvol.exe",
            "python.exe",
            "pythonw.exe",
            "conda.exe",
        ]
        .contains(&lower_exe.as_str())
        {
            return true;
        }
        if lower_path.contains("\\anaconda") || lower_path.contains("\\miniconda") {
            return true;
        }
        for bad in [
            "uninstall",
            "unins000",
            "uninst",
            "msiexec",
            "update.exe",
            "updater",
            "crashpad",
            "redistributable",
            "readme",
            "release notes",
            "documentation",
            "manual",
            "license",
            "command prompt",
            "anaconda",
        ] {
            if lower_exe.contains(bad) || lower_name.contains(bad) {
                return true;
            }
        }
        false
    }

    fn resolve_squirrel_target(update_exe: &Path, args: &str) -> Option<String> {
        let mut parts = args.split_whitespace();
        while let Some(part) = parts.next() {
            if part.eq_ignore_ascii_case("--processStart")
                || part.eq_ignore_ascii_case("--processStartAndWait")
            {
                let raw = parts.next()?.trim_matches('"');
                let target_leaf = file_name(raw);
                if target_leaf.is_empty() {
                    return None;
                }
                let root = update_exe.parent()?;
                let entries = std::fs::read_dir(root).ok()?;
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.to_ascii_lowercase().starts_with("app-"))
                    {
                        let candidate = p.join(target_leaf);
                        if candidate.is_file() {
                            return Some(candidate.to_string_lossy().into_owned());
                        }
                    }
                }
            }
        }
        None
    }

    fn resolve_lnk(lnk_path: &Path, vars: &[(String, String)]) -> Option<String> {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{Interface, PCWSTR};
        use windows::Win32::System::Com::{
            CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ,
        };
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

        let link: IShellLinkW =
            unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }.ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        let wide_lnk: Vec<u16> = lnk_path.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe { persist.Load(PCWSTR(wide_lnk.as_ptr()), STGM_READ) }.ok()?;

        let mut path_buf = [0u16; 1024];
        unsafe { link.GetPath(&mut path_buf, std::ptr::null_mut(), 0) }.ok()?;
        let len = path_buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(path_buf.len());
        let raw_target = expand_env(&String::from_utf16_lossy(&path_buf[..len]), vars);
        if raw_target.is_empty() {
            return None;
        }
        if file_name(&raw_target).eq_ignore_ascii_case("Update.exe") {
            let mut args_buf = [0u16; 1024];
            if unsafe { link.GetArguments(&mut args_buf) }.is_ok() {
                let alen = args_buf
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(args_buf.len());
                let args = String::from_utf16_lossy(&args_buf[..alen]);
                if let Some(resolved) = resolve_squirrel_target(Path::new(&raw_target), &args) {
                    return Some(resolved);
                }
            }
            return None;
        }
        Path::new(&raw_target).is_file().then_some(raw_target)
    }

    let mut by_key: HashMap<String, Application> = HashMap::new();
    let mut insert_app = |id: String, name: String| {
        let id = id.trim().to_string();
        let name = clean_app_name(&name);
        if id.is_empty()
            || name.is_empty()
            || crate::focus::protected(&id)
            || is_system_sample_target(&id, &id)
        {
            return;
        }
        if !crate::focus::is_store_id(&id) && is_helper_or_installer_name(&name, &id) {
            return;
        }
        let key = if crate::focus::is_store_id(&id) {
            id.to_ascii_lowercase()
        } else {
            format!(
                "exe:{}",
                id.strip_prefix("\\\\?\\")
                    .unwrap_or(&id)
                    .replace('/', "\\")
                    .to_ascii_lowercase()
            )
        };
        by_key.entry(key).or_insert(Application { id, name });
    };

    // 1. Start Menu .lnk shortcuts (clean user-facing app names).
    fn scan_start_menu(
        dir: &Path,
        depth: u8,
        vars: &[(String, String)],
        insert: &mut dyn FnMut(String, String),
    ) {
        if depth > 5 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let folder_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if matches!(
                    folder_name.as_str(),
                    "administrative tools"
                        | "windows administrative tools"
                        | "windows system"
                        | "windows powershell"
                        | "accessibility"
                        | "maintenance"
                        | "system tools"
                        | "startup"
                ) || folder_name.starts_with("python ")
                    || folder_name.starts_with("anaconda")
                {
                    continue;
                }
                scan_start_menu(&path, depth + 1, vars, insert);
            } else if path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("lnk"))
            {
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if let Some(target_exe) = resolve_lnk(&path, vars) {
                    insert(target_exe, stem.to_string());
                }
            }
        }
    }
    for env_root in ["ProgramData", "APPDATA"] {
        if let Some(root) = std::env::var_os(env_root) {
            let programs = PathBuf::from(root)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs");
            scan_start_menu(&programs, 0, &env_vars, &mut insert_app);
        }
    }

    // 2. Microsoft Store / MSIX packages for the current user.
    if let Ok(manager) = windows::Management::Deployment::PackageManager::new() {
        if let Ok(packages) = manager.FindPackagesByUserSecurityId(&windows::core::HSTRING::new()) {
            for pkg in packages {
                if pkg.IsFramework().unwrap_or(false)
                    || pkg.IsResourcePackage().unwrap_or(false)
                    || pkg.IsBundle().unwrap_or(false)
                    || pkg.IsStub().unwrap_or(false)
                {
                    continue;
                }
                let Ok(pkg_id) = pkg.Id() else {
                    continue;
                };
                let Ok(pfn_h) = pkg_id.FamilyName() else {
                    continue;
                };
                let pfn = pfn_h.to_string();
                if is_system_store_pfn(&pfn) {
                    continue;
                }
                let installed_path = pkg
                    .InstalledPath()
                    .map(|p| p.to_string())
                    .unwrap_or_default();
                if !installed_path.is_empty() && is_system_process(&installed_path) {
                    continue;
                }
                let Ok(entries) = pkg
                    .GetAppListEntries()
                    .or_else(|_| pkg.GetAppListEntriesAsync().and_then(|op| op.join()))
                else {
                    continue;
                };
                let mut found_name = None;
                for entry in entries {
                    if let Ok(info) = entry.DisplayInfo() {
                        if let Ok(name) = info.DisplayName() {
                            let cleaned = clean_app_name(&name.to_string());
                            if !cleaned.is_empty() && !cleaned.starts_with("ms-resource:") {
                                found_name = Some(cleaned);
                                break;
                            }
                        }
                    }
                }
                let Some(name) = found_name else {
                    continue;
                };
                if let Some(store_id) = crate::focus::store_id_from_pfn(&pfn) {
                    insert_app(store_id, name);
                }
            }
        }
    }

    // 3. Registry App Paths and Uninstall entries for Win32 apps without Start Menu links.
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            if let Ok(app_paths) = RegKey::predef(hive).open_subkey_with_flags(
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths",
                KEY_READ | view,
            ) {
                for sub in app_paths.enum_keys().flatten() {
                    if let Ok(k) = app_paths.open_subkey_with_flags(&sub, KEY_READ | view) {
                        if let Ok(raw_val) = k.get_value::<String, _>("") {
                            let cleaned = expand_env(raw_val.trim().trim_matches('"'), &env_vars);
                            if Path::new(&cleaned).is_file() {
                                let name = display_name(&cleaned);
                                insert_app(cleaned, name);
                            }
                        }
                    }
                }
            }
            if let Ok(uninstall) = RegKey::predef(hive).open_subkey_with_flags(
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                KEY_READ | view,
            ) {
                for sub in uninstall.enum_keys().flatten() {
                    let Ok(k) = uninstall.open_subkey_with_flags(&sub, KEY_READ | view) else {
                        continue;
                    };
                    if k.get_value::<u32, _>("SystemComponent").unwrap_or(0) == 1 {
                        continue;
                    }
                    if k.get_value::<String, _>("ParentKeyName").is_ok() {
                        continue;
                    }
                    let Ok(disp_name) = k.get_value::<String, _>("DisplayName") else {
                        continue;
                    };
                    let Ok(disp_icon) = k.get_value::<String, _>("DisplayIcon") else {
                        continue;
                    };
                    let exe = disp_icon
                        .split(',')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .trim_matches('"');
                    let exe = expand_env(exe, &env_vars);
                    if Path::new(&exe).is_file() && exe.to_ascii_lowercase().ends_with(".exe") {
                        insert_app(exe, disp_name);
                    }
                }
            }
        }
    }

    // 4. Installed browsers + currently running GUI apps (e.g. portable .exe).
    for b in installed_browsers() {
        insert_app(b.id, b.name);
    }
    if let Ok(running) = applications() {
        for app in running {
            insert_app(app.id, app.name);
        }
    }

    let mut apps: Vec<Application> = by_key.into_values().collect();
    apps.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.to_lowercase().cmp(&b.id.to_lowercase()))
    });
    Ok(apps)
}
pub fn sample() -> Result<Sample, String> {
    let hwnd = unsafe { GetForegroundWindow() };
    let (mut id, mut pid) =
        identity(hwnd).ok_or("Foreground application is unavailable or protected.")?;
    let mut input = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    if unsafe { GetLastInputInfo(&mut input) } == 0 {
        return Err("Idle-time API unavailable.".into());
    }
    let idle_ms = unsafe { GetTickCount() }.wrapping_sub(input.dwTime) as u64;
    // Step 4: ApplicationFrameHost is never a real app. Resolve the
    // hosted Store app (its store id, hosted pid, display name, and
    // exe path for folder rules); on failure keep the host sample,
    // which is flagged `system_ui` and protected so it never gets
    // recorded into Screen Time or blocked.
    let mut path = id.clone();
    let mut name = display_name(&id);
    if is_application_frame_host(&id) {
        if let Some((store_id, hosted_pid, hosted_name)) = hosted_store_app(hwnd, pid) {
            path = image_of_pid(hosted_pid).unwrap_or_default();
            id = store_id;
            pid = hosted_pid;
            name = hosted_name;
        }
    }
    let system_ui = is_system_sample_target(&id, &path) || is_explorer_non_app_window(hwnd, &id);
    let screen_locked = {
        let lower = id.to_ascii_lowercase();
        let leaf = file_name(&lower);
        leaf == "lockapp.exe"
            || leaf == "logonui.exe"
            || leaf == "winlogon.exe"
            || leaf.ends_with(".scr")
    };
    Ok(Sample {
        id,
        name,
        pid,
        idle_ms,
        path,
        title: window_title(hwnd),
        display_asleep: false,
        screen_locked,
        system_ui,
    })
}
pub fn hide(sample: &Sample) -> bool {
    let hwnd = unsafe { GetForegroundWindow() };
    // Step 4: a store sample's id never equals the host exe path, so
    // re-resolve the hosted app and compare its pid instead.
    if crate::focus::is_store_id(&sample.id) {
        if let Some((_, afh_pid)) = identity(hwnd) {
            if let Some((id, pid, _)) = hosted_store_app(hwnd, afh_pid) {
                if id == sample.id && pid == sample.pid {
                    return unsafe { ShowWindowAsync(hwnd, SW_MINIMIZE) != 0 };
                }
            }
        }
        return false;
    }
    if identity(hwnd).is_some_and(|(id, pid)| id == sample.id && pid == sample.pid) {
        unsafe { ShowWindowAsync(hwnd, SW_MINIMIZE) != 0 }
    } else {
        false
    }
}
pub fn camera_permission() -> &'static str {
    CAMERA_STATUS.with(|status| match status.borrow().as_str() {
        "granted"
        | "starting"
        | "person_detected"
        | "person_not_detected"
        | "extended_absence"
        | "camera_interrupted"
        | "camera_stalled" => "granted",
        "denied" => "denied",
        "no_camera" => "unavailable",
        _ => "not_requested",
    })
}
pub fn request_camera() -> Result<(), String> {
    if camera_start() {
        camera_stop();
    }
    Ok(())
}
pub fn camera_start() -> bool {
    if ensure_windows_runtime().is_err() {
        set_camera_status("camera_unavailable");
        return false;
    }
    CAMERA.with(|state| {
        let mut state = state.borrow_mut();
        if state.is_some() {
            return true;
        }
        use windows::Media::{
            Capture::{MediaCapture, MediaCaptureInitializationSettings, StreamingCaptureMode},
            FaceAnalysis::FaceDetector,
        };
        let settings = match MediaCaptureInitializationSettings::new() {
            Ok(settings) => settings,
            Err(_) => {
                set_camera_status("camera_unavailable");
                return false;
            }
        };
        if settings
            .SetStreamingCaptureMode(StreamingCaptureMode::Video)
            .is_err()
        {
            set_camera_status("camera_unavailable");
            return false;
        }
        let capture = match MediaCapture::new().and_then(|capture| {
            capture
                .InitializeWithSettingsAsync(&settings)?
                .join()
                .map(|_| capture)
        }) {
            Ok(capture) => capture,
            Err(error) => {
                set_camera_status(windows_error_status(&error));
                return false;
            }
        };
        let detector = match FaceDetector::CreateAsync().and_then(|operation| operation.join()) {
            Ok(detector) => detector,
            Err(_) => {
                let _ = capture.Close();
                set_camera_status("analysis_error");
                return false;
            }
        };
        if capture
            .StartPreviewAsync()
            .and_then(|operation| operation.join())
            .is_err()
        {
            let _ = capture.Close();
            set_camera_status("camera_unavailable");
            return false;
        }
        *state = Some(Camera { capture, detector });
        set_camera_status("starting");
        true
    })
}
pub fn camera_stop() {
    CAMERA.with(|state| {
        if let Some(camera) = state.borrow_mut().take() {
            let _ = camera
                .capture
                .StopPreviewAsync()
                .and_then(|operation| operation.join());
            let _ = camera.capture.Close();
        }
    });
    set_camera_status("off");
}
pub fn camera_status() -> String {
    CAMERA.with(|state| {
        let state = state.borrow();
        let Some(camera) = state.as_ref() else {
            return CAMERA_STATUS.with(|status| status.borrow().clone());
        };
        let frame = match camera
            .capture
            .GetPreviewFrameAsync()
            .and_then(|operation| operation.join())
        {
            Ok(frame) => frame,
            Err(_) => {
                set_camera_status("camera_interrupted");
                return "camera_interrupted".into();
            }
        };
        let bitmap = match frame.SoftwareBitmap() {
            Ok(bitmap) => bitmap,
            Err(_) => {
                set_camera_status("camera_stalled");
                return "camera_stalled".into();
            }
        };
        let bitmap = match windows::Graphics::Imaging::SoftwareBitmap::Convert(
            &bitmap,
            windows::Graphics::Imaging::BitmapPixelFormat::Bgra8,
        ) {
            Ok(bitmap) => bitmap,
            Err(_) => {
                set_camera_status("analysis_error");
                return "analysis_error".into();
            }
        };
        let faces = match camera
            .detector
            .DetectFacesAsync(&bitmap)
            .and_then(|operation| operation.join())
            .and_then(|faces| faces.Size())
        {
            Ok(count) => count,
            Err(_) => {
                set_camera_status("analysis_error");
                return "analysis_error".into();
            }
        };
        let status = if faces > 0 {
            "person_detected"
        } else {
            "person_not_detected"
        };
        set_camera_status(status);
        status.into()
    })
}
/// Native website identification (no extension): the foreground
/// Chromium window's address bar value, read through UI Automation —
/// the supported accessibility interface for this, with no process
/// memory inspection and no debugging port. Returns `no_url` when the
/// browser is not Chromium, runs at a higher integrity level, or has no
/// address bar in its tree; the caller then keeps browser-level usage.
fn address_bar_value(hwnd: windows::Win32::Foundation::HWND) -> Option<String> {
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationValuePattern, TreeScope_Descendants,
        UIA_ControlTypePropertyId, UIA_EditControlTypeId, UIA_ValuePatternId,
    };
    // The sampler thread is not COM-initialized; each thread initializes COM
    // once on first use. A failure here is harmless (another caller on this
    // thread may have already initialized it).
    thread_local! {
        static COM_READY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    COM_READY.with(|ready| {
        if !ready.get() {
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            ready.set(true);
        }
    });
    unsafe {
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let root = automation.ElementFromHandle(hwnd).ok()?;
        // One condition-filtered lookup instead of walking the subtree:
        // the first edit control in tree order is the address bar.
        let edit = VARIANT::from(UIA_EditControlTypeId.0);
        let condition = automation
            .CreatePropertyCondition(UIA_ControlTypePropertyId, &edit)
            .ok()?;
        let element = root.FindFirst(TreeScope_Descendants, &condition).ok()?;
        let pattern = element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .ok()?;
        // Never treat an address bar with keyboard focus as a committed navigation.
        // When typing in the address bar, autocomplete suggestions and history appear
        // before navigation is committed.
        if element
            .CurrentHasKeyboardFocus()
            .map(|b| b.as_bool())
            .unwrap_or(false)
        {
            return None;
        }
        let value = pattern.CurrentValue().ok()?;
        let text = value.to_string();
        // Only a value that validates as an http(s) page is used, so a
        // page's own text field (or a typed query) is never stored as a
        // website.
        if crate::websites::domain_from_url(&text).is_some() {
            return Some(text);
        }
    }
    None
}
pub fn web_sample() -> super::WebSample {
    let empty = || super::WebSample {
        url: String::new(),
        status: "no_url".into(),
    };
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        return empty();
    }
    // windows-sys reports the handle as a raw pointer while UI Automation
    // takes the windows crate's HWND wrapper: same handle, distinct types.
    let element = windows::Win32::Foundation::HWND(hwnd);
    match address_bar_value(element) {
        Some(url) => super::WebSample {
            url,
            status: "ok".into(),
        },
        None => empty(),
    }
}
pub fn query_os_accessibility() -> Result<bool, String> {
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation};

    thread_local! {
        static COM_READY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    COM_READY.with(|ready| {
        if !ready.get() {
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            ready.set(true);
        }
    });
    unsafe {
        match CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) {
            Ok(_) => Ok(true),
            Err(e) => Err(format!("UI Automation unavailable: {e}")),
        }
    }
}
/// UI Automation needs no separate user grant for same-integrity
/// processes; an elevated browser simply yields `no_url` above.
pub fn request_web_permission() {}
pub fn activate_app() {
    activate_existing_instance();
}
/// Bring an existing GUI window forward using title lookup and a GUI-lock PID
/// fallback. Cold MSIX activation is handled by `request_gui_activation`.
pub fn activate_existing_instance() -> bool {
    let mut activated = false;
    unsafe {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            AllowSetForegroundWindow, BringWindowToTop, EnumWindows, FindWindowW,
            GetWindowThreadProcessId, SetForegroundWindow, ShowWindow, ASFW_ANY, SW_RESTORE,
        };
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let title: Vec<u16> = "Preelock\0".encode_utf16().collect();
        let hwnd = FindWindowW(std::ptr::null(), title.as_ptr());
        if !hwnd.is_null() {
            let mut hwnd_pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut hwnd_pid);
            let belongs_to_preelock = hwnd_pid != 0
                && image_of_pid(hwnd_pid)
                    .is_some_and(|p| file_name(&p).eq_ignore_ascii_case("preelock.exe"));
            if belongs_to_preelock {
                ShowWindow(hwnd, SW_RESTORE);
                BringWindowToTop(hwnd);
                SetForegroundWindow(hwnd);
                return true;
            }
        }

        // Fallback: search for top-level window by GUI lock PID (only if that
        // PID still belongs to preelock.exe, never a reused PID after End task).
        if let Ok(dir) = crate::background::data_dir() {
            let content = std::fs::read_to_string(dir.join("gui.pid"))
                .or_else(|_| std::fs::read_to_string(dir.join("gui.lock")));
            if let Ok(content) = content {
                if let Ok(target_pid) = content.trim().parse::<u32>() {
                    let is_preelock_pid = target_pid != 0
                        && image_of_pid(target_pid)
                            .is_some_and(|p| file_name(&p).eq_ignore_ascii_case("preelock.exe"));
                    if is_preelock_pid {
                        struct EnumContext {
                            target_pid: u32,
                            found_hwnd: HWND,
                        }
                        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
                            let ctx = &mut *(lparam as *mut EnumContext);
                            let mut proc_id = 0u32;
                            GetWindowThreadProcessId(hwnd, &mut proc_id);
                            if proc_id == ctx.target_pid {
                                ctx.found_hwnd = hwnd;
                                0
                            } else {
                                1
                            }
                        }
                        let mut ctx = EnumContext {
                            target_pid,
                            found_hwnd: std::ptr::null_mut(),
                        };
                        EnumWindows(Some(enum_proc), &mut ctx as *mut _ as LPARAM);
                        if !ctx.found_hwnd.is_null() {
                            ShowWindow(ctx.found_hwnd, SW_RESTORE);
                            BringWindowToTop(ctx.found_hwnd);
                            SetForegroundWindow(ctx.found_hwnd);
                            activated = true;
                        }
                    }
                }
            }
        }
    }
    activated
}

/// Activate the running GUI, or use the package activation URI for an MSIX
/// cold launch. Unpackaged cold launches remain owned by their caller.
pub fn request_gui_activation(_source: &str, _correlation: &str) -> super::GuiActivation {
    if activate_existing_instance() {
        return super::GuiActivation::Activated;
    }

    if !crate::platform::packaged() {
        return super::GuiActivation::Failed;
    }

    let Some(package_family_name) = current_package_family_name() else {
        log::error!("Could not resolve the MSIX package family name for GUI activation.");
        return super::GuiActivation::Failed;
    };
    let activation_uri =
        crate::platform::packaging::apps_folder_activation_uri(&package_family_name);
    match std::process::Command::new("explorer.exe")
        .arg(activation_uri)
        .spawn()
    {
        Ok(_) => super::GuiActivation::Launched,
        Err(error) => {
            log::error!("Could not activate the packaged Preelock GUI: {error}");
            super::GuiActivation::Failed
        }
    }
}

pub fn deactivate_and_exit() -> ! {
    std::process::exit(0);
}
pub fn redirect_safari_blocked() {}
/// Windows redirects blocked tabs itself (see `redirect_browser_blocked`),
/// so there is no per-application consent gate to report: always allowed.
pub fn browser_automation_status(_: &str, _: bool) -> i32 {
    0
}
pub fn redirect_browser_blocked(_: &str, _: u32) {
    unsafe {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_KEYBOARD, KEYEVENTF_KEYUP, VK_CONTROL,
        };
        let mut inputs = [
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT_0 {
                    ki: windows_sys::Win32::UI::Input::KeyboardAndMouse::KEYBDINPUT {
                        wVk: VK_CONTROL,
                        wScan: 0,
                        dwFlags: 0,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            },
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT_0 {
                    ki: windows_sys::Win32::UI::Input::KeyboardAndMouse::KEYBDINPUT {
                        wVk: 0x57, // 'W' key
                        wScan: 0,
                        dwFlags: 0,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            },
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT_0 {
                    ki: windows_sys::Win32::UI::Input::KeyboardAndMouse::KEYBDINPUT {
                        wVk: 0x57, // 'W' key up
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            },
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT_0 {
                    ki: windows_sys::Win32::UI::Input::KeyboardAndMouse::KEYBDINPUT {
                        wVk: VK_CONTROL,
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            },
        ];
        SendInput(
            inputs.len() as u32,
            inputs.as_mut_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        );
    }
}
pub fn installed_browsers() -> Vec<super::Application> {
    use winreg::{enums::*, RegKey};
    let mut candidates = Vec::new();
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            if let Ok(root) = RegKey::predef(hive)
                .open_subkey_with_flags(r"SOFTWARE\Clients\StartMenuInternet", KEY_READ | view)
            {
                for name in root.enum_keys().flatten() {
                    if let Ok(command) = root.open_subkey(format!(r"{name}\shell\open\command")) {
                        if let Ok(value) = command.get_value::<String, _>("") {
                            if let Some(path) = super::browser_paths::executable(&value) {
                                candidates.push(path);
                            }
                        }
                    }
                }
            }
        }
    }
    for base in ["LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"] {
        if let Some(root) = std::env::var_os(base) {
            for relative in [
                r"Google\Chrome\Application\chrome.exe",
                r"Microsoft\Edge\Application\msedge.exe",
                r"BraveSoftware\Brave-Browser\Application\brave.exe",
                r"Vivaldi\Application\vivaldi.exe",
                r"Chromium\Application\chrome.exe",
                r"Perplexity\Comet\Application\comet.exe",
                r"Comet\Application\comet.exe",
            ] {
                candidates.push(
                    std::path::PathBuf::from(&root)
                        .join(relative)
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
    }
    fn expand_env_vars(input: &str, vars: &[(String, String)]) -> String {
        let mut out = String::with_capacity(input.len());
        let mut rest = input;
        while let Some(start) = rest.find('%') {
            out.push_str(&rest[..start]);
            let after_start = &rest[start + 1..];
            if let Some(end) = after_start.find('%') {
                let name = &after_start[..end];
                if let Some((_, val)) = vars.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)) {
                    out.push_str(val);
                } else {
                    out.push('%');
                    out.push_str(name);
                    out.push('%');
                }
                rest = &after_start[end + 1..];
            } else {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
        out.push_str(rest);
        out
    }

    let env_vars: Vec<(String, String)> = std::env::vars().collect();
    let mut result: Vec<Application> = Vec::new();
    for raw_id in candidates {
        let id = expand_env_vars(&raw_id, &env_vars);
        if !crate::focus::supported_browser(&id)
            || !std::path::Path::new(&id).is_file()
            || result.iter().any(|a| a.id.eq_ignore_ascii_case(&id))
        {
            continue;
        }
        let name = super::browser_paths::name(&id).to_string();
        result.push(Application { id, name });
    }
    result.sort_by(|a, b| a.name.cmp(&b.name));
    result
}
/// Screen Time row icons on Windows: not implemented. Extracting a real
/// .exe icon to PNG would need GDI rasterization, which this crate's
/// windows-sys features do not enable, so Windows rows fall back to the
/// frontend's letter tile rather than risking the Windows build.
pub fn app_icon(_identity: &str) -> Option<String> {
    None
}

pub fn register_application_restart(args: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Recovery::RegisterApplicationRestart;
    let wide: Vec<u16> = OsStr::new(args).encode_wide().chain(Some(0)).collect();
    unsafe {
        let _ = RegisterApplicationRestart(wide.as_ptr(), 0);
    }
}

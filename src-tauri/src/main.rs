#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // Lifecycle diagnostics for every mode, before dispatch: the trace must
    // include the launch source and correlation id of the process itself.
    preelock_lib::lifecycle_log::init();
    // Step 15 CLI: a known CLI flag runs one command and exits
    // without launching the GUI; anything else launches the GUI
    // exactly as before (see `cli::is_cli_invocation` — unknown
    // flags are treated as launcher arguments, not CLI commands).
    // M7: the mode decision lives in `launch::launch_mode` (one
    // table, unit-tested). Explicit arguments always win over the
    // executable name, so `PreelockBackground.exe --tray` is a tray
    // process, not a second background — the MSIX background copy
    // only runs the background when launched bare, which is exactly
    // what its startupTask does.
    let args: Vec<String> = std::env::args().skip(1).collect();
    let exe_stem = std::env::current_exe()
        .ok()
        .and_then(|path| {
            path.file_stem()
                .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        })
        .unwrap_or_default();
    match preelock_lib::launch::launch_mode(&exe_stem, &args) {
        preelock_lib::launch::LaunchMode::Attention => {
            std::process::exit(preelock_lib::attention_agent::run())
        }
        preelock_lib::launch::LaunchMode::Background => {
            std::process::exit(preelock_lib::background::run())
        }
        // M2: the persistent menu-bar / system-tray process was removed. A
        // second process of this bundle cannot own an NSStatusItem without
        // also creating a second LaunchServices application identity, which
        // is what left duplicate, unquittable Dock icons behind. `--tray` is
        // now an unknown launcher argument and opens the GUI, which owns the
        // tray icon. See `crate::tray`.
        preelock_lib::launch::LaunchMode::Cli => std::process::exit(preelock_lib::cli::run(&args)),
        preelock_lib::launch::LaunchMode::Gui => preelock_lib::run(),
    }
}

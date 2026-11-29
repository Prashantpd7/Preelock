//! Process-mode dispatch for the Preelock executable (M7).
//!
//! One binary runs in four modes: the GUI, `--background`, `--attention`,
//! and the step-15 CLI. Which mode runs is decided by the arguments —
//! except in the MSIX (Store) build, where the background also runs as a
//! second copy of the same binary named `PreelockBackground.exe` (see
//! `platform::packaging` and `windows/msix/AppxManifest.xml.template`): its
//! `startupTask` launches that copy with no arguments, and `main.rs` used to
//! decide the mode from the executable name *before* looking at the
//! arguments. That order sent `PreelockBackground.exe --status` into the
//! background instead of the CLI, and a bare GUI launch of the background
//! copy into the GUI instead of the background.
//!
//! The rule here, applied by `main.rs` and nowhere else, is:
//! explicit arguments always win over the executable name, and only a bare
//! launch of the background copy — exactly what the MSIX `startupTask` does
//! — runs the background.
//! `gui_executable` resolves the GUI copy for the spawns that must open the
//! GUI, so those paths work from either copy.
//!
//! There is no `--tray` mode any more. A second menu-bar process cannot
//! exist without creating a second LaunchServices application identity for
//! this bundle, and that second identity is what produced the duplicate,
//! unquittable Dock icons; see the module documentation in `crate::tray`.

use crate::platform::packaging;
use std::path::{Path, PathBuf};

/// Which mode this process should run in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchMode {
    /// `--attention`: the camera presence agent.
    Attention,
    /// `--background`, or a bare launch of `PreelockBackground.exe`.
    Background,
    /// A step-15 CLI invocation (`--status`, `--start`, ...).
    Cli,
    /// Anything else: the GUI. This is the only mode allowed to own the
    /// bundle's application identity.
    Gui,
}

/// Decide the mode from the executable's file stem (lowercase, no
/// extension) and the arguments after the program name.
///
/// Precedence is deliberate and pinned by the tests below:
/// `--attention` first (the agent must never be mistaken for
/// anything else), then the CLI, then the background (explicit
/// `--background` flag, or a **bare** launch of the dedicated background
/// copy), then the GUI.
///
/// The stem rule only ever applies to a launch with no arguments, which is
/// exactly what the MSIX `startupTask` does. An argument always wins, so a
/// retired or unknown argument can never start a second background engine:
/// `PreelockBackground.exe --tray` used to fall through to
/// `background::run()` and race the live engine for `background.lock`.
pub fn launch_mode(exe_stem: &str, args: &[String]) -> LaunchMode {
    if args.iter().any(|arg| arg == "--attention") {
        return LaunchMode::Attention;
    }
    if crate::cli::is_cli_invocation(args) {
        return LaunchMode::Cli;
    }
    if crate::background::is_invocation(args) {
        return LaunchMode::Background;
    }
    if args.is_empty() && exe_stem.eq_ignore_ascii_case(packaging::BACKGROUND_EXE_STEM) {
        return LaunchMode::Background;
    }
    LaunchMode::Gui
}

/// The executable that opens the GUI, for spawns that must show the
/// GUI (the supervisor's active-session relaunch).
///
/// The MSIX background copy (`PreelockBackground.exe`) sits next to
/// the GUI copy (`Preelock.exe`) in the package; launching it bare
/// runs the background, never the GUI — so from that copy the GUI
/// copy is used when it exists. Everywhere else (macOS, NSIS, dev)
/// the current executable already is the GUI copy and is returned
/// unchanged. A missing sibling falls back to the current executable
/// rather than failing the spawn.
pub fn gui_executable(current_exe: &Path) -> PathBuf {
    let stem = current_exe
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if stem == packaging::BACKGROUND_EXE_STEM {
        let sibling = current_exe.with_file_name(packaging::GUI_EXE_FILE_NAME);
        if sibling.is_file() {
            return sibling;
        }
    }
    current_exe.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn dispatch_matrix() {
        // Plain GUI launch, either copy.
        assert_eq!(launch_mode("preelock", &args(&[])), LaunchMode::Gui);
        // The MSIX background startupTask launches the background
        // copy with no arguments.
        assert_eq!(
            launch_mode("preelockbackground", &args(&[])),
            LaunchMode::Background
        );
        // Explicit flags work from either copy.
        assert_eq!(
            launch_mode("preelock", &args(&["--background"])),
            LaunchMode::Background
        );
        assert_eq!(
            launch_mode("preelockbackground", &args(&["--background"])),
            LaunchMode::Background
        );
        assert_eq!(
            launch_mode("preelock", &args(&["--attention"])),
            LaunchMode::Attention
        );
        assert_eq!(
            launch_mode("preelockbackground", &args(&["--attention"])),
            LaunchMode::Attention
        );
        // CLI from either copy; unknown flags are launcher
        // arguments, not CLI commands, so they open the GUI.
        assert_eq!(
            launch_mode("preelock", &args(&["--status"])),
            LaunchMode::Cli
        );
        assert_eq!(
            launch_mode("preelockbackground", &args(&["--status"])),
            LaunchMode::Cli
        );
        assert_eq!(
            launch_mode("preelock", &args(&["--unknown-flag"])),
            LaunchMode::Gui
        );
        // The stem comparison is case-insensitive: Windows file
        // names are not case-sensitive.
        assert_eq!(
            launch_mode("PreelockBackground", &args(&[])),
            LaunchMode::Background
        );
    }

    /// The removed `--tray` process must never come back as a mode. A second
    /// menu-bar process of this bundle is a second LaunchServices application
    /// identity, which is what produced the duplicate, unquittable Dock icons
    /// and the permanent `-600 procNotFound` on `open -a` after a Force Quit.
    /// Pinning its absence here turns that regression into a test failure
    /// instead of a bug report.
    #[test]
    fn there_is_no_second_tray_process_mode() {
        for stem in ["preelock", "preelockbackground"] {
            // `--tray` is not a recognised argument, so it must never reach
            // the background, the agent or the CLI. The background case was
            // a real defect: `PreelockBackground.exe --tray` fell through to
            // `background::run()` and raced the live engine for its lock.
            let mode = launch_mode(stem, &args(&["--tray"]));
            assert_ne!(mode, LaunchMode::Background, "`--tray` ran the background");
            assert_ne!(mode, LaunchMode::Attention, "`--tray` ran the agent");
            assert_ne!(mode, LaunchMode::Cli, "`--tray` ran the CLI");
            // It is an unknown launcher argument, so it opens the GUI — the
            // one process allowed to own the bundle identity, and `GuiLock`
            // keeps it single even if an old caller still passes `--tray`.
            assert_eq!(mode, LaunchMode::Gui, "`--tray` on `{stem}`");
        }
    }

    /// Only a launch with no arguments at all may be routed to the
    /// background by the executable name. This is what keeps any retired or
    /// mistyped argument from starting a second engine.
    #[test]
    fn the_background_stem_needs_a_bare_launch() {
        assert_eq!(
            launch_mode("preelockbackground", &args(&[])),
            LaunchMode::Background
        );
        assert_eq!(
            launch_mode("preelockbackground", &args(&["--background"])),
            LaunchMode::Background
        );
        for arg in ["--tray", "--unknown-flag", "--open-gui"] {
            assert_ne!(
                launch_mode("preelockbackground", &args(&[arg])),
                LaunchMode::Background,
                "`{arg}` must not start a second background engine"
            );
        }
    }

    #[test]
    fn gui_executable_resolves_the_sibling_for_the_background_copy() {
        let dir = tempfile::tempdir().unwrap();
        let background = dir.path().join("PreelockBackground.exe");
        let gui = dir.path().join("Preelock.exe");
        std::fs::write(&background, b"background").unwrap();
        // No GUI sibling yet: fall back to the current executable.
        assert_eq!(gui_executable(&background), background);
        std::fs::write(&gui, b"gui").unwrap();
        assert_eq!(gui_executable(&background), gui);
        // The GUI copy resolves to itself, sibling or not.
        assert_eq!(gui_executable(&gui), gui);
        // Any other executable is returned unchanged.
        let other = dir.path().join("something-else.exe");
        std::fs::write(&other, b"x").unwrap();
        assert_eq!(gui_executable(&other), other);
    }
}

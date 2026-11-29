# Developer & AI Assistant Instructions (`AGENTS.md`)

This file contains mandatory instructions for Gemini, coding assistants, and human engineers working on the Preelock codebase.

---

## 1. Core Directives

1. **Maintain Working Features:** Never delete or degrade existing working features (Screen Time, App Locks, Website Blocking, Safari integration, Adult Website Blocking, Strict Mode, Focus Sessions, Tasks, Settings).
2. **Never Invent Tests:** Do not report that tests passed without executing them. Run tests through actual terminal commands.
3. **No Unrelated Redesigns:** Do not change UI styling, layouts, or component structures unless directly requested by the user.
4. **Preserve User Data:** Every database schema change must be additive, atomic (`BEGIN IMMEDIATE; ... COMMIT;`), and backward-compatible. Never drop user tables or delete user sessions.
5. **Cross-Platform Awareness:** macOS and Windows are both tier-1 platforms. Always respect conditional compilation (`#[cfg(target_os = "macos")]` / `#[cfg(target_os = "windows")]`).
6. **One Application Identity Per Platform.** Only the GUI process may own the macOS LaunchServices identity for `com.preelock.desktop` and only the GUI process may claim the Windows AppUserModelID. Headless modes (`--background`, `--attention`, CLI) must never call `[NSApplication sharedApplication]`, `TransformProcessType`, or set an activation policy, must never install the notification delegate, and must never call `SetCurrentProcessExplicitAppUserModelID`. There is no `--tray` process mode. Violating this creates duplicate, unquittable Dock/taskbar icons, makes `open -a` fail with `-600` permanently after a Force Quit, breaks Windows toast-click activation, and breaks the Automation (Apple Events) grant for browser tab takeover. See `ARCHITECTURE.md` §2.1a; verified by `npm run native:probe`, `bash scripts/verify-macos-single-identity.sh`, and the pinned tests in `launch.rs`, `background.rs`, and `settings_windows.rs`.

---

## 2. Standard Workflow for Any Code Modification

Follow this exact 11-step sequence for every future modification:

1. **Check Git Status:**
   Run `git status` to inspect current branch, uncommitted files, and working tree before making any change.
2. **Understand the Architecture:**
   Read `ARCHITECTURE.md`, `SECURITY.md`, and relevant source files before touching code.
3. **Identify Side Effects:**
   Determine whether the change impacts `--background`, the GUI, IPC, SQLite, or browser extensions.
4. **Make Minimal, Scoped Edits:**
   Only modify the files strictly required to implement the fix or feature.
5. **Frontend Quality Check:**
   Run:
   ```bash
   npm run check
   npm run format:check
   ```
   (Must pass typecheck, linting with 0 errors/warnings, all Vitest tests, and formatting).
6. **Rust Quality Check:**
   Run:
   ```bash
   npm run rust:check
   npm run rust:test
   ```
   (Must pass rustfmt, clippy with `-D warnings`, and all 395+ unit tests).
7. **Native macOS Probe (on macOS):**
   Run:
   ```bash
   npm run native:probe
   ```
8. **Build Desktop Bundle:**
   Run:
   ```bash
   npm run desktop:build -- --bundles app
   ```
9. **Lifecycle Check (on macOS, required for any change to launch, tray, quit, notification, IPC, or `native/macos.m`):**
   Run, with the app running as a user normally would (GUI + background engine):
   ```bash
   bash scripts/verify-macos-single-identity.sh
   ```
   It reads the live LaunchServices state and fails if a headless process owns an application identity. Then confirm the two behaviours users report:
   - Force Quit with **no** active session: window closes and stays closed.
   - Force Quit with an **active** session: window returns within about a second, and `/usr/bin/open -a /Applications/Preelock.app` keeps succeeding (a `-600` here means the identity invariant broke).
10. **Inspect Git Diff:**
    Run `git diff` to verify that no unrelated code or tests were removed or broken.
11. **Install & Verify Locally:**
    Verify the installed binary in `/Applications/Preelock.app` or Windows executable before declaring completion.

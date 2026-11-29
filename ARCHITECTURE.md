# Preelock Architecture & Component Map

This document describes the complete architecture of Preelock, its components, process supervision model, data storage, and security boundaries.

---

## 1. High-Level Architecture Overview

Preelock is structured as a local-first, dual-process desktop application built with **Tauri 2.x**, a **Rust backend**, a **React 19 / TypeScript frontend**, an **embedded SQLite database**, and an **MV3 Chromium browser extension**.

```mermaid
flowchart TD
    subgraph UI ["Thin GUI Client (Tauri / React 19)"]
        ReactApp["React UI (Dashboard, Screen Time, Sessions)"]
        ZustandStore["Zustand Global State"]
        TauriIPC["Tauri IPC Commands (src-tauri/src/ipc.rs)"]
        ReactApp --> ZustandStore --> TauriIPC
    end

    subgraph Daemon ["Authoritative Background Daemon (--background)"]
        Engine["Engine Loop (1-sec tick, Continuous Monotonic Clock)"]
        IPCServer["Loopback IPC Server (127.0.0.1:0 + Bearer Token)"]
        DB["SQLite Database (preelock.sqlite, WAL Mode)"]
        NativeMac["Native macOS Adapter (macos.m, AppKit, Vision, AX)"]
        NativeWin["Native Windows Adapter (windows.rs, UI Automation)"]
        Bridge["Browser Extension Bridge (127.0.0.1:47832)"]

        IPCServer <--> Engine
        Engine <--> DB
        Engine --> NativeMac
        Engine --> NativeWin
        Engine <--> Bridge
    end

    subgraph OS ["Operating System Supervisors"]
        LaunchAgent["macOS LaunchAgent (com.preelock.background)"]
        WinTask["Windows Task Scheduler (PreelockBackground)"]
    end

    subgraph Browsers ["Browser Integrations"]
        SafariNative["Safari (Direct AppleScript & Accessibility)"]
        ExtChromium["Chromium Browsers (Chrome, Brave, Edge, Comet, Arc via MV3)"]
    end

    TauriIPC <== "Loopback IPC (JSON-RPC)" ==> IPCServer
    LaunchAgent -.-> Daemon
    WinTask -.-> Daemon
    NativeMac --> SafariNative
    Bridge <== "HTTP Loopback" ==> ExtChromium
```

---

## 2. Process Separation & Mutex Model

### 2.1 The Two Processes

1. **Background Engine (`preelock --background`):**
   - Single authoritative owner of `Engine`, SQLite persistence, schedules, app locks, adult website blocking, and continuous timer countdowns.
   - Runs continuously in the background supervised by macOS LaunchAgent (`~/Library/LaunchAgents/com.preelock.background.plist`) or Windows Task Scheduler.
   - Protected by `engine.lock` (flock).
2. **Thin Desktop GUI (`preelock`):**
   - Renders the window, the in-GUI menu-bar tray icon, and modals. This is the only process that owns the macOS application identity (see 2.1a).
   - Protected by `gui.lock` (single GUI instance, acquired before any AppKit initialization). If launched when a GUI is already running, brings the existing window to focus and exits without creating an `NSApplication`.
   - Can be closed (`Cmd+W`, `Cmd+Q`, or minimized to tray) at any time without terminating or interrupting background Focus Sessions or blocking enforcement.

### 2.1a macOS Application Identity (single LaunchServices entry) — INVARIANT

LaunchServices identifies an application by **bundle identifier, not by process**. Every mode of this app executes the same binary (`Preelock.app/Contents/MacOS/preelock`), so all of them share `com.preelock.desktop`. **Exactly one process — the GUI — may own that application identity.**

A process takes an identity by initialising AppKit (`[NSApplication sharedApplication]`) or by calling `TransformProcessType`. Doing that in a headless mode looks harmless and is not:

- a second `NSApplication` produces a second Dock tile, and the tile for a process with no window answers neither a click nor right-click → Quit, so only Force Quit clears it;
- after the GUI is Force Quit, LaunchServices keeps the surviving headless record as the bundle's running instance, and every later `open -a`, `open -b` and Dock click fails with `-600` (`procNotFound`) **permanently**, because there is no window to reopen;
- Automation (Apple Events) and other TCC decisions become ambiguous between two identities with one bundle id, so a grant the user already made stops being recognised. That is what produced the recurring "turn on Automation for Comet in System Settings → Privacy & Security" nag.

Rules that keep one identity:

- `preelock_init_background_daemon()` (`src-tauri/native/macos.m`) is called first by every headless mode and must stay **identity-free**: no `NSApplication`, no `TransformProcessType`, no activation policy. It only sets `vyHeadlessMode`. Native APIs the headless modes need — `NSWorkspace` running-app enumeration, `UNUserNotificationCenter`, AVFoundation, Vision, `AXIsProcessTrusted`, Apple Events — were verified to work without an identity.
- `preelock_headless_identity_violation()` reports a leak, and `preelock.m` warns from every GUI-only AppKit entry point. `npm run native:probe` fails the build if the headless entry point creates an identity, and `background::tests::a_headless_mode_never_creates_an_application_identity` pins it in the Rust suite.
- `bash scripts/verify-macos-single-identity.sh` measures the invariant against the live LaunchServices database, which is the only place the bug was ever visible.
- Headless modes never install the notification delegate or use `NSWorkspace` to locate/activate Preelock. The engine can still _post_ notifications; only the GUI receives click responses. Notification Center activates or cold-launches the GUI, which persists the click context.
- Reopen requests use the **coalescing** path (`/usr/bin/open -a`), never `open -n`: `-n` asks for a _new instance_, which is how extra tiles appeared. `background::tests::the_supervisor_never_forces_a_new_launchservices_instance` forbids it at the source level. The direct-exec fallback is bounded by `gui.lock`, so it still admits one GUI.
- There is **no `--tray` process mode.** A menu-bar-only process needs an `NSApplication`, and that is a second identity. Menu presence lives in the GUI (`src/tray.rs` is presentation only). `launch::tests::there_is_no_second_tray_process_mode` pins the mode's absence.
- `gui.lock` is acquired before Tauri/AppKit initialization. A losing second GUI sends an open request for the bundle and exits without initializing AppKit.
- Notification clicks preserve a correlation id and a non-sensitive `kind` (`reminder`, `warning`, `general`) in `notification-click.json`, consumed exactly once by the GUI. The response callback is always completed.

**Foreground presentation is not something an app can force.** macOS asks `willPresentNotification` only when the app is already frontmost, and on the current system it then files the notification without presenting it — measured with `event=notification_present … active=1` in `lifecycle.log` next to a `Presenting deferred` from `usernoted`, for `.banner` and `.alert` alike. The delegate answers `banner | sound` and never `list` (`list` means "put it in Notification Center", which is how a notification ends up filed instead of popped), but no app-side option changes the outcome. So a message the user can only trigger from inside the window — a refused close, a refused quit — must also be drawn by the window: `show_in_window` emits the `preelock-notice` Tauri event and `src/components/AppNotice.tsx` renders it for six seconds. The OS notification is sent as well, because it does present whenever another app has focus. The event name is asserted from both sides (`lib.rs::notice_event_name_matches_the_window_listener` and `src/tests/appNotice.test.tsx`) so a one-sided rename fails a test.

Two macOS behaviours that look like app bugs and are not: a repeated notification with the same `identifier` can be rate-limited by the system, so re-sending identical text may not re-pop; and a short-lived process must wait for the notification centre's reply, because `usernoted` validates the sender by pid after `addNotificationRequest:` returns.

The same idea applies on Windows, by a different mechanism. There is no LaunchServices, but an unpackaged (NSIS or raw `.exe`) build still has one identity the shell resolves: the **AppUserModelID** `com.preelock.desktop`. Three places must agree, and a mismatch is silent — the toast renders and its click does nothing:

- the `HKCU\Software\Classes\AppUserModelId\<AUMID>` entry (`ensure_aumid_registered`) gives the toast its name and icon;
- the installer's Start-Menu shortcut must carry `System.AppUserModel.ID`, which is what the notification platform uses to find the executable to launch on a click;
- the **GUI process** must claim the AUMID with `SetCurrentProcessExplicitAppUserModelID` before it shows any UI (`settings_windows::advertise_app_user_model_id`, called at the top of `run()`), so the shell has a running process to activate and groups the taskbar button under Preelock.

`should_advertise_aumid` excludes MSIX builds (the package identity owns the AUMID there) and `target/debug` / `target/release` dev builds (no shortcut carries the AUMID, and the plugin deliberately uses the always-registered PowerShell AUMID). **The background engine must not claim it.** `PreelockBackground.exe` posting toasts through `CreateToastNotifierWithId` is enough for delivery; letting a second executable claim the AUMID would route activation and taskbar grouping to a windowless process, which is the Windows mirror of the macOS duplicate-identity defect.

Notifications from a process that exits immediately are a separate trap, found on macOS: `addNotificationRequest:` returns before `usernoted` validates the sender, and validation is by pid — a dead sender is dropped (`SecTaskLoadEntitlements: failed to get cs_flags, error=3`). Short-lived processes (the CLI) therefore use `preelock_notify_ctx_wait`, which keeps the process alive until the notification centre replies, and `--test-notify` reports delivery instead of dispatch.

### 2.1b Lifecycle Diagnostics

Every process start, singleton decision, activation attempt, window presentation, notification click and shutdown writes one `key=value` line (`src/lifecycle_log.rs`) to `~/Library/Logs/Preelock/lifecycle.log` and to stderr. `bash scripts/collect-macos-diagnostics.sh` bundles those logs with the LaunchServices, process, LaunchAgent and signature state needed to diagnose activation problems. Notification text is never logged.

### 2.2 Active-Session Recovery & Re-Launch Supervisor

- During any active session (`has_active()`: Running, Preparing or Paused, any kind), if the GUI is terminated (macOS Force Quit or Windows Task Manager) the background daemon detects it and requests GUI activation after a `RELAUNCH_DELAY_MS` (200 ms) confirmed-missing delay, so the window is back well inside one second. OS scheduling adds launch time. When **no** session is live, `evaluate()` never relaunches: quitting an idle app closes it for good.
- The supervisor treats `gui.lock` state plus the GUI-written heartbeat and the recorded PID as liveness evidence; it does not query AppKit from the headless process, and a stale PID reused by another process cannot suppress recovery.
- `UiRelaunchSupervisor` is the only place that decides a reopen. Its `evaluate(now, active_session, ui_alive, shutting_down)` is pure and tested, including the idle case and a shutdown request. Consecutive relaunches are bounded by `LAUNCH_GRACE_MS` plus a circuit breaker, so a GUI that dies on every launch cannot spawn a storm of tiles.
- Closing the window during an active session keeps enforcement running. When idle, close-to-tray hides the window; quitting the UI leaves the background engine running.

---

## 3. Communication & IPC Architecture

### 3.1 Desktop GUI to Background Engine

- **Protocol:** HTTP POST to `/rpc` on `127.0.0.1:{ephemeral_port}`.
- **Authentication:** 256-bit bearer token written to `bg-ipc.json` with `0600` permissions on startup.
- **Security:**
  - Rejects any request with an `Origin` header (prevents browser script CSRF).
  - Enforces exact `Host` matching (`127.0.0.1:{port}`) to prevent DNS rebinding.
  - Maximum payload bounded to 32 MB.

### 3.2 Browser Extension to Background Engine

- **Bridge Endpoint:** `127.0.0.1:47832` (`src-tauri/src/browser.rs`).
- **Origin Verification:** Verifies Chrome Web Store extension origin (`chrome-extension://...`).
- **Lease Model:** Blocking rules receive leases of 65 seconds refreshed on every heartbeat. If the engine stops, the extension automatically clears rules after lease expiration.

---

## 4. Website & Adult Content Blocking

### 4.1 Safari Direct Integration (macOS)

- Requires no browser extension.
- Uses native macOS Accessibility APIs (`AXUIElementCopyAttributeValue`) to read active URL and AppleScript to navigate blocked domains to `about:blank`.

### 4.2 Chromium Browsers (Chrome, Brave, Edge, Comet, Arc)

- **Primary Layer:** Declarative Net Request (DNR) session rules in MV3 extension.
- **Secondary Native Layer:** Native macOS Accessibility / Windows UI Automation monitors foreground address bars and redirects tabs directly if extension is absent or tampered with.

### 4.3 Adult Website Blocking

- Bundles an embedded list of ~50,000 adult domains compiled directly into the binary (`include_str!("../resources/adult-domains.txt")`), requiring no runtime file lookup or internet connection.
- Operates system-wide across all supported browsers.

---

## 5. Storage & Database Architecture

- **Database Engine:** Embedded SQLite with `rusqlite` bundled.
- **Path:** `com.preelock.desktop/preelock.sqlite`
- **Concurrency:** Write-Ahead Logging (`PRAGMA journal_mode=WAL;`), synchronous disk writes (`PRAGMA synchronous=FULL;`), and 5-second busy timeout.
- **Migrations:** Additive migrations `001_initial.sql` through `012_strict_blocks.sql`.
- **Reliability:** Automated pre-migration backups and `PRAGMA quick_check(1)` integrity checking on database initialization.

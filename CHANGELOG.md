# Preelock Changelog

All notable changes to the Preelock project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [0.5.21] - 2026-11-29

### Fixed

- **Searching was blocked during an allowlist session, in every browser.** A session that blocks all websites except a few (Strict/Focus in Allowlist mode, Auto outside Standard, and Frozen) blocked the search engine itself, so typing "github" in the address bar landed on a blocked page: the tab was replaced or taken over and a "Website Blocked — www.perplexity.ai" / "search.brave.com" notification arrived, with the focus-session countdown in it. Only google.com was ever carved out, and only in the native layers — the browser extension blocked every engine, so search was dead wherever the extension was installed. The carve-out is now one documented set of search engines mirrored in both layers (`focus.rs` and `browser-extension/rules.js`): Google (its regional domains too), Bing, DuckDuckGo including the no-JS endpoints, Brave Search, Startpage, Ecosia, Mojeek, Qwant and Perplexity (Comet's new-tab page and address-bar engine). What stays reachable is the engine's own box and its results routes — never another product of the same vendor (`mail.google.com`, `docs.google.com`) and never the rest of an engine's site (`perplexity.ai/library`). Blocking still wins where it is explicit: offline ("no internet") sessions, the adult overlay, an exhausted allowance, a site lock, a `search:` keyword rule on the results page, and any engine the session blocks by name in blocklist mode. The DNS policy, the extension's `declarativeNetRequest` rules, its tab replacement, the AppleScript tab sweep and the "Website Blocked" notification all apply the same rule, so a search no longer trips one layer while another allows it. Time spent searching counts as relevant work, exactly as Google did before.

- **Removing the browser extension mid-session was a dead end.** A session that blocks all websites except a few also blocked the Chrome Web Store, so the "Connect browser to use YouTube" button opened the very page needed to reinstall the extension on a route the session itself blocked: the listing was replaced by Preelock's block page and a "Website Blocked" notification arrived, and the only way out was to end the session. The store is the app's own control plane, so `chromewebstore.google.com` (any page, not one pinned URL) plus every host an install actually needs — `chrome.google.com`, the CRX download `clients2.google.com` and its blob CDN `clients2.googleusercontent.com`, the store's own API host `chromewebstore.googleapis.com`, Chrome's update ping, `accounts.google.com` (an install needs a signed-in Google account), and the hosts the listing is built from (`www.gstatic.com`, `fonts.gstatic.com`, `fonts.googleapis.com`, `apis.google.com`, `lh3.googleusercontent.com`) — now stay reachable in every allowlist-shaped session. Those CDN hosts were also the reason the page opened but nothing loaded: “Add to Chrome” buffered forever with the store's JS bundle and sign-in cut off. The same hosts carry a Google results page, so searching and reading results works properly in an allowlist session too, while entering a blocked site's own URL still blocks instantly. Each host is there for a reason read off a live load of the Preelock listing plus Google's own enterprise hostname allowlist; analytics and ads (`www.google-analytics.com`, `www.googletagmanager.com`, `play.google.com/log`, `*.clients6.google.com`) are left out because the install completes without them: Allowlist, Auto outside Standard, and Frozen. The host set is one constant in `focus.rs` mirrored in `browser-extension/rules.js`, and a test reads the extension file to fail if the two drift. What an install does not need is left out: analytics, ads and listing imagery (`www.google-analytics.com`, `www.googletagmanager.com`, `play.google.com`, `lh3.googleusercontent.com`), and the rest of Google stays subject to the session, so `mail.google.com` and `docs.google.com` remain blocked. Blocking still wins where it is explicit: a site lock, an exhausted allowance, or the user putting the store in their own blocklist. **Time on the store neither runs nor penalises the timer** — it is not focused work and it is not a lapse, so `browser_relevant` is left unset, the third state a blank tab already uses, and the clock pauses instead of counting the visit as distracted. A no-internet session still blocks everything: it means offline, and opening the store there would change what the mode is.

- **macOS notification click after Command+Q showed "The application 'Preelock' is not open anymore" and left a ghost Dock icon.** The `--background` engine initialized `NSApplication` and set a Prohibited activation policy, which registered a second `com.preelock.desktop` application instance with LaunchServices (`lsappinfo`: `BackgroundOnly`) beside the GUI. Once the GUI quit, macOS resolved "Preelock" to that windowless daemon: notification activation failed, `open -a Preelock.app` promoted the daemon to a frontmost app with no window, and the only way out was Force Quit. Headless modes no longer touch AppKit at all, so the bundle has exactly one application identity — the GUI.
- Every GUI activation request (notification click, second instance, tray timer, supervisor relaunch, new `preelock --open-gui`) now goes through one coordinator that activates a _verified_ live GUI or launches the bundle through LaunchServices. A `gui.lock` PID is no longer trusted on its own: bundle identity, bundled executable and activation policy are validated first.
- Notification responses are handled with a correlation id and a non-sensitive kind (`reminder`, `warning`, `general`) that survives a cold launch through `notification-click.json`, consumed exactly once. Notification identifiers are stable, so one reminder replaces itself instead of stacking. The response completion handler always runs.
- A GUI launch loser now exits without creating an `NSApplication`, so a duplicate launch request can no longer leave a ghost Dock icon.
- **Force Quit during an active session left two or three "Preelock" icons in the Dock, one of them frozen, and the app never reopened.** Three causes, all fixed. (a) The headless modes each owned a second `com.preelock.desktop` LaunchServices identity (see the entry above), so after the GUI was killed every `open -a` / `open -b` / Dock click failed with `-600 procNotFound` _permanently_ — LaunchServices kept answering for the windowless daemon instead. (b) The re-launch supervisor retried with `open -n`, which asks for a **new instance** rather than the existing one; each supervisor pass could add another Dock tile, and a tile for an instance LaunchServices still believed was starting is precisely the unresponsive icon that answers neither a click nor Quit. The supervisor now retries the coalesced `open -a` request and, only if LaunchServices is still wedged, execs the bundle's own GUI binary in a new session (`setsid`) — a path the existing `gui.lock` still limits to one window. (c) A separate `--tray` process existed to keep a menu-bar icon while the GUI was closed; it needed an `NSApplication` and therefore a second identity, and Tauri exits a process with no windows anyway, so it never worked. The `--tray` mode is removed: the tray icon lives in the GUI, and when the GUI is gone the supervisor reopens it. Removal is pinned by tests, a native probe assertion, and `scripts/verify-macos-single-identity.sh`.
- **Quit could hang instead of closing.** The GUI's quit and close paths used the IPC ping that retries across every configured endpoint, so an unresponsive engine could stall a user-initiated Cmd+Q for seconds. Those paths now use a single bounded 600 ms probe (`ping_for_quit`) and proceed, because the background engine owns enforcement and does not need the GUI's permission to keep running.
- **A second background engine could be started by argument.** `PreelockBackground.exe --tray` (and any other unrecognised argument) fell through to `background::run()` because the executable name alone selected the background mode, so it raced the live engine for `background.lock`. A bare launch is now the only argument-free way the executable name chooses the background; an explicit `--background` still works, and any other argument resolves through the normal rules. Pinned by `launch::tests::the_background_stem_needs_a_bare_launch`.
- **Closing Preelock during a session notified you without showing anything.** The sound played and the message was waiting in Notification Center, but nothing ever popped. Two causes, both real. (a) The macOS delegate answered foreground presentation with `banner | list | sound`; `list` means "put it in Notification Center", and with it present the system satisfied the request by filing the notification. It now answers `banner | sound` — the notification still reaches Notification Center, because that is the delivery destination, not a presentation option. (b) The deeper one, measured on this Mac: **macOS does not present a banner for the app that is already frontmost.** With Preelock active, the delegate is consulted (`event=notification_present … active=1`), the system logs `Presenting deferred`, and then shows nothing — for `.banner` and for `.alert` alike. A refused close can only ever happen while you are looking at the window, so an OS banner can never be the channel that reaches you. The message is now also shown inside the window (`AppNotice`, delivered over the `preelock-notice` Tauri event) and dismisses itself after six seconds; the OS notification still goes out, because it does work whenever another app has focus. `lib.rs` and `AppNotice.tsx` each assert the shared event name, so renaming one side fails a test instead of silently losing the message again.
- **GUI-native lifecycle events were invisible.** `vyLifecycleLog` wrote only to stderr, and a GUI started by LaunchServices has no stderr at all, so every native event from the window process — delegate installed, identity guard, notification presentation — vanished. It now also appends to `~/Library/Logs/Preelock/lifecycle.log` with `O_APPEND` (atomic against the engine and CLI, which share the file), which is what made the suppression above measurable rather than guessed.
- **The recurring "Allow Preelock to block tabs — turn on Automation for Comet" notification.** The grant was already in TCC; the notification appeared because two processes shared one bundle id, so the Automation decision could not be resolved for the engine that sends the Apple Events. With one identity the onboarding grant applies. The engine also no longer nags: a missing decision is logged once and the Accessibility fallback keeps taking over blocked tabs, so no session is silently left unenforced while the user is sent to System Settings.
- **Opening Preelock from a notification after it was closed showed "The application 'Preelock' is not open anymore", left a frozen Dock icon, and listed Preelock as "Not responding" in the Force Quit window.** Notification Center addresses a notification to the _bundle_ (`usernoted`: `app:"com.preelock.desktop"`) and activates whatever identity LaunchServices holds for it. The engine's second identity could be picked instead, and a background-only process cannot be activated as a foreground app, so the click hung on a launch that never completed — the tile that answers neither a click nor Quit and reports "Not responding". With the headless modes identity-free, the bundle resolves only to the GUI, which the click activates or cold-launches. Verified end to end: with nothing running, `open -b com.preelock.desktop` three times in a row yields one GUI, one engine, one identity, and no `-600`.
- **`preelock --test-notify` reported success for a notification that never appeared.** `addNotificationRequest:` returns once the request reaches XPC, but `usernoted` validates the _sender_ afterwards, by pid — a process that exits first gets `SecTaskLoadEntitlements: failed to get cs_flags, error=3` (`ESRCH`, "No such process") and the notification is dropped. Long-lived processes were never affected, which is why this only showed up in the command everyone uses to check notifications. Bundled short-lived processes now wait for the notification centre's reply (`preelock_notify_ctx_wait`) and the command prints `delivered` or `failed` with the reason and a non-zero exit status.
- **Windows toast clicks could do nothing on an installed, unpackaged build.** Three things must agree for a Win32 toast: the `AppUserModelId` registry entry (display name and icon), the installer's Start-Menu shortcut carrying `System.AppUserModel.ID` (what the notification platform launches on a click), and the running process advertising that same AUMID. The first two existed; the third never happened, because neither Tauri nor Preelock called `SetCurrentProcessExplicitAppUserModelID`. The GUI now claims it at the start of `run()`, before any window exists, which also fixes taskbar grouping so a reopened Preelock is the same button rather than an unrelated one. It is deliberately skipped for MSIX (the package identity owns the AUMID) and for `target/debug` / `target/release` dev builds, and the background engine never claims it — otherwise a windowless `PreelockBackground.exe` would receive activation, the Windows equivalent of the macOS defect above.

### Added

- Structured lifecycle diagnostics (`src/lifecycle_log.rs`) written to `~/Library/Logs/Preelock/lifecycle.log` and stderr, plus `scripts/collect-macos-diagnostics.sh` for collecting them with LaunchServices, process and signature state.
- `scripts/acceptance-macos-notification.py`: production acceptance harness for the installed signed app, including the invariant that LaunchServices has no entry for the bundle while the GUI is closed.
- `preelock --open-gui`: activate or launch the GUI through the real coordinator and report the outcome.

---

## [0.5.20] - 2026-11-27

### Added

- **Blocked pages are taken over on macOS even without the browser extension.** When the Apple Events sweep cannot replace a tab — no Automation consent, or a browser that refuses scripting — Preelock now closes the one frontmost tab that is still showing the blocked host. A service-worker-cached page such as YouTube's kept running from its cached shell after `/etc/hosts` and the packet filter had already cut its network, so the user only ever saw a stream of "blocked" notifications. The native layer re-verifies everything before acting (Accessibility trust, the browser is frontmost, the focused page really is the blocked host, and the keyboard focus is not in a text field) and posts a single Cmd+W — the same action Windows already takes. Nothing is read, typed, or copied.
- Tab-takeover outcomes are written to the lifecycle log once a minute per app/domain instead of on every one-second tick, and each reason (missing Accessibility, browser no longer frontmost, user typing, unconfirmed address) is named so a block that only notifies can be diagnosed.

### Fixed

- **A denied macOS Automation grant silently disabled blocked-tab replacement**, leaving an already-open blocked page running with only notifications arriving. Preelock now asks for Automation per browser once (the standard system consent prompt), skips the AppleScript sweep only when macOS explicitly refused it (`errAEEventNotPermitted` / `errAEEventWouldRequireUserConsent`), and re-reads a denial every 30 seconds so turning the grant on in System Settings → Privacy & Security → Automation takes effect without relaunching the app. A one-time notification says what to enable.
- Failures from `osascript` are no longer discarded: a browser that refuses the tab redirect, or cannot be scripted at all, is reported in the lifecycle log instead of failing silently.

---

## [0.5.19] - 2026-11-27

### Fixed

- **Windows hosts-file writes sometimes failed with `os error 32` (sharing/lock violation)** even though the Preelock one-time UAC setup had already granted Modify permission. `C:\Windows\System32\drivers\etc\hosts` is a shared system file and the Windows Defender real-time scanner or DNS client can momentarily hold it without sharing write. The hosts file is now opened with `FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`, and `ERROR_SHARING_VIOLATION` / `ERROR_LOCK_VIOLATION` are retried with bounded backoff (~1.1 s total) before the open is reported failed. Only `ERROR_ACCESS_DENIED` is treated as a real "needs UAC" signal.
- **Windows hosts-file writes could silently succeed without the block landing.** After every write the Preelock block markers (`# === PREELOCK BLOCKLIST START ===` / `=== END ===`) are now read back from disk and verified; a block that did not make it into the file is reported as failed instead of reported as applied.
- **Ending or unblocking a Windows session left Preelock firewall rules behind, which could resurface the "Enable System Blocking" UAC loop on the next launch.** Session stop now also clears firewall rules, and unblocking verifies that _both_ the hosts-file markers and the firewall rules are gone before declaring the system unblocked.

### Build / CI

- macOS-only retry constants in the Windows hosts-file helper (`HOSTS_OPEN_ATTEMPTS`, `HOSTS_RETRY_BASE_DELAY`, `HOSTS_RETRY_MAX_DELAY`) are now strictly gated with `cfg(target_os = "windows")` so they no longer appear as dead code during the macOS test compilation. The CI matrix (frontend, macOS Apple Silicon, macOS Intel, Windows MSVC) is now green.

---

## [0.5.5] - 2026-11-14

### Added

- **System-Wide Adult Website Blocking:**
  - Integrated high-performance embedded domain filter containing ~50,000 top adult domains with zero runtime external file dependency.
  - Safari native blocking using AppleScript and macOS Accessibility APIs without requiring any browser extension.
  - Native browser blocking across Chrome, Brave, Comet, Edge, and Arc.
  - Dedicated Toggle control in Screen Time > App lock > Block adult websites.
- **Strict Block Mode with Durable 20-Second Countdown:**
  - Persistent 20-second countdown backed directly by SQLite (`activating_until_ms`).
  - Survives collapsing accordion dropdowns, switching navigation tabs, and quitting the app completely (`Cmd+Q`).
  - Background daemon (`preelock --background`) ticks down and commits strict mode transition to database even if GUI is closed.
  - User can cancel via "Turn back off" button during the 20-second window.
  - Unified Strict Block UI and controls across all three categories: **Block apps**, **Block websites**, and **Block adult websites**.
  - Preset duration chips: `1 day`, `2 days`, `3 days`, `5 days`, `7 days`.
- **Strict Bypass Prevention:**
  - Deletion of active app locks and website locks is rejected by the backend when strict mode is active.
  - Frontend replaces remove `(X)` buttons with `Strictly locked` indicators.
  - Active timed locks are automatically extended to the duration of the strict block.
- **Database Reliability & Corruption Safeguards:**
  - Database schema version 12 with dedicated `strict_blocks` table.
  - Automatic database integrity check (`PRAGMA quick_check(1)`) on startup with automatic forensic preservation of corrupted databases.
  - Automatic pre-migration backup (`preelock.pre_v12_v{version}.bak`) created before upgrading existing databases.
  - Seamless backward compatibility for older session JSON payloads (`#[serde(default, alias = "minutes")]`).
- **Comprehensive Engineering Documentation:**
  - Created `SECURITY.md`, `TESTING.md`, `DATABASE_MIGRATIONS.md`, `COMPATIBILITY.md`, `RELEASE.md`, and `AGENTS.md`.

### Fixed

- Fixed single-instance GUI relaunch behavior using `gui.lock` file mutex.
- Fixed LaunchAgent background supervisor to prevent orphaned or duplicate processes.
- Fixed inactivity attribution and continuous monotonic sampling during system sleep and wake cycles.

---

## [0.5.4] - 2026-11-09

- Enhanced background engine LaunchAgent supervision on macOS and Scheduled Task supervision on Windows.
- Improved browser pairing reliability with Chromium MV3 extensions.

---

## [0.5.0] - 2026-10-22

- Added Screen Time tracking module with local-first persistent SQLite daily buckets.
- Added Application and Website locks (timed locks and daily limit rules).

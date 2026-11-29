# Preelock 0.5.21 — Free public beta

Preelock 0.5.21 makes an allowlist session actually usable on the web, and makes
one application identity own the whole macOS and Windows lifecycle:

- Searching works inside an allowlist session, in every browser. A session that
  blocks everything except a few sites used to block the search engine itself, so
  typing in the address bar landed on a block page with a "Website Blocked"
  notification. One documented set of search engines — Google including its
  regional domains, Bing, DuckDuckGo (no-JS endpoints too), Brave Search,
  Startpage, Ecosia, Mojeek, Qwant and Perplexity — is now carved out by every
  layer at once: the DNS policy, the extension's `declarativeNetRequest` rules,
  tab replacement, the AppleScript sweep and the notification. Only the engine's
  own box and its results routes stay reachable; `mail.google.com`,
  `docs.google.com` and `perplexity.ai/library` remain subject to the session, and
  an explicit block, a site lock, an exhausted allowance or an offline session
  still wins. Time spent searching counts as relevant work, exactly as Google did
  before.
- Reinstalling the browser extension is no longer a dead end. The Chrome Web
  Store is Preelock's own control plane, so the listing plus the hosts an install
  genuinely needs (`chrome.google.com`, the CRX download and its CDN, the store
  API host, Chrome's update ping, Google sign-in and the static hosts the page is
  built from) stay reachable in Allowlist, Auto-outside-Standard and Frozen
  sessions. Previously the "Connect browser to use YouTube" button opened the one
  page the session itself blocked, and the only way out was to end the session.
  Time on the store neither runs nor penalises the focus timer.
- One application identity per platform. The headless modes (`--background`,
  `--attention`, CLI) no longer create an `NSApplication` or claim the Windows
  AppUserModelID, so macOS has exactly one `com.preelock.desktop` registration
  and Windows routes toast clicks to the GUI. This removes the duplicate or frozen
  Dock tiles, the `open -a` `-600` failure that used to persist after a Force Quit
  during an active session, the dead notification clicks, and the nagging "turn on
  Automation" prompt that appeared even when the grant was already in TCC.
- Quit and reopen are dependable. Every activation request (notification click,
  second launch, tray timer, supervisor relaunch, the new `preelock --open-gui`)
  goes through one coordinator that verifies a live GUI before launching the
  bundle; quit and close use a single bounded 600 ms probe instead of a retrying
  IPC ping, so an unresponsive engine can no longer stall Cmd+Q. The supervisor
  retries a coalesced `open -a` rather than `open -n`, which is what used to add a
  new Dock tile per pass. The separate `--tray` process mode is gone — the tray
  icon lives in the GUI and the supervisor reopens it.
- Notifications you can actually see. A refused close now also shows its message
  inside the window, because macOS does not present a banner for the app that is
  already frontmost; the OS notification still goes out for every other app. The
  macOS delegate answers `banner | sound` rather than `list`, notification
  responses carry a correlation id that survives a cold launch, and
  `preelock --test-notify` reports real delivery instead of assuming success.
- Windows app discovery and enforcement hardening. Installed applications are
  resolved through the registry and Start Menu with package display names,
  shell-link resolution and helper/installer filtering; system sample targets and
  non-app Explorer windows are excluded. Ending or unblocking a session clears the
  firewall rules and verifies both the hosts-file markers and the rules are gone,
  and hosts-file writes retry transient sharing violations before reporting a
  failure.
- Diagnosable lifecycle. Structured lifecycle diagnostics land in
  `~/Library/Logs/Preelock/lifecycle.log` from the GUI and the engine alike —
  including a GUI launched by LaunchServices, which has no stderr at all — plus
  `scripts/collect-macos-diagnostics.sh`,
  `scripts/verify-macos-single-identity.sh` and the
  `scripts/acceptance-macos-notification.py` acceptance harness.
- Interface: a new date/time picker, a rebuilt dropdown, an in-window notice
  surface, and clearer app-lock, session, schedule and one-shot confirm dialogs.
- Retains full support for Focus Sessions, tasks, analytics, screen time,
  allowances, schedules, and local-first privacy.

Existing database paths, backup format, browser pairing and Microsoft Store
registration identity are retained. Database migration is additive and
backward-compatible.
The Store package is version 1.5.21.0, with the existing identity and publisher.
It is supplied for owner upload and is not claimed to be Store-certified.

Mac builds are ad-hoc signed, not notarized. Windows direct installers are unsigned.
Windows camera presence monitoring remains unavailable. See the
[installation guide](https://github.com/Prashantpd7/Preelock/blob/main/docs/INSTALLATION.md)
and [compatibility audit](https://github.com/Prashantpd7/Preelock/blob/main/docs/REBRANDING.md).

Release publication requires automated tests, Mac bundle and DMG checks, Windows
NSIS install/start/uninstall checks, MSIX structural checks and uploaded checksums.
Real-device permission, browser pairing, Gatekeeper/SmartScreen and Store upgrade
and certification tests require separate verification. Historical releases remain
available under their original asset names.

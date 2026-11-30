# Preelock 0.5.24

Preelock 0.5.24 improves the in-app updater: the update popup is simpler, the app reopens by itself after updating, and the update never disturbs a focus session or your blocks.

- The update popup is now just a title, a short message, and one button — no release-notes box. The button says "Update and relaunch" everywhere, with no ring around it.
- After the update installs, Preelock opens again by itself. It waits for the old app to close properly, and force-closes it only if it gets stuck.
- If a focus session is running, the update popup waits. It appears the moment the session ends, and no update notification is sent during the session.
- Your app locks and website blocks stay on after the update and relaunch. The update never unblocks anything — a block is removed only when you remove it yourself.
- Note: the new popup and the automatic reopen first appear when updating to the next version. The update to 0.5.24 itself still uses the previous popup, because the popup that runs an update is always the one from the version you have installed.

Existing database paths, backup format, browser pairing and Microsoft Store registration identity are retained. Database migration is additive and backward-compatible.
The Store package is version 1.5.24.0, with the existing identity and publisher.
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

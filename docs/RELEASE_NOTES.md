# Preelock 0.5.23 — Free public beta

Preelock 0.5.23 is a small release that proves the automatic Microsoft Store upload works. The app itself is unchanged from 0.5.22 — same features, same behaviour. The only change is in the release pipeline: the Store upload step now installs the system pieces the Store tool needs on its runner (libsecret and a keyring service), so it can save its login and publish the Store package by itself, with no manual upload.

- This is also the first live test of the in-app updater: installs on 0.5.22 will be offered this update automatically, and it is mandatory for direct installs.
- Retains full support for Focus Sessions, tasks, analytics, screen time, allowances, schedules, and local-first privacy.

Existing database paths, backup format, browser pairing and Microsoft Store registration identity are retained. Database migration is additive and backward-compatible.
The Store package is version 1.5.23.0, with the existing identity and publisher.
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

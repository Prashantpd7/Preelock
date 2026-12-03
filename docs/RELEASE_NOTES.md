# Preelock 0.5.26

This update focuses on Windows reliability and makes everyday use of Preelock
simpler on both macOS and Windows.

## Windows

- **Force quit no longer breaks Preelock.** Ending Preelock in Task Manager used
  to kill the background supervisor too, because it ran as a child of the app.
  The supervisor now starts outside the app's own process tree, survives End
  Task, and reopens Preelock in under a second with the same session still
  running.
- **Restart and shutdown resume the session.** Preelock registers its supervisor
  at sign-in regardless of the "Open at login" preference, so after a Windows
  restart or shutdown Preelock opens automatically and the same session resumes.
  Time spent while Preelock was closed is not counted toward the session.
- **The Microsoft Store link opens the Store page.** The update button now hands
  the Store address to Windows directly instead of through File Explorer, which
  used to open a File Explorer window instead of the Preelock Store listing.
- **Website blocking fails closed correctly.** When a Windows blocklist is
  already enforced by the hosts file, an unpaired browser extension no longer
  blocks the whole browser. Allowlists and unverified blocklists still fail
  closed, as before.
- **Screen Time keeps working when a window reading is unavailable.** A
  temporarily unavailable foreground window (a protected process or an empty
  desktop) now skips that interval instead of failing the tick and disabling
  relaunch supervision.

## Settings

- **Settings save automatically.** The "Save changes" button and the "Unsaved
  changes" message are gone. Every change is written as soon as you make it, and
  an edit made while another save is running is kept rather than lost.
- **New website link in the help section.** Settings → Data & help → Need help?
  now links to **preelock.vercel.app** for documentation and support.

## Screen Time

- **Hide a name from Screen Time.** Click an app or website name to open a small
  menu and choose "Hide name". The name, icon and category are hidden from then
  on and the row shows "Unknown" under Others. The recorded time is kept.
- **Hidden names stay hidden in exports and backups.** Exported CSV and backup
  files show the hidden name as "Unknown" as well.
- **Hiding is per day.** Hiding a name for one date does not hide the same app
  or website on another date.

## Preelock Off

- **When Preelock is Off, everything dims and stops responding** — the sidebar,
  pages, dialogs, the active session banner and the update button — except the
  On/Off button itself. Session timers freeze while Preelock is Off instead of
  counting down.
- Turning Preelock back on restores blocking. If the background engine is
  unresponsive, blocking is now cleared directly instead of leaving blocks in
  place, and a cleanup failure is reported to you.

## Reminders

- **Focus reminders are scheduled by the system on macOS**, so they arrive at
  the set time on the selected days even when Preelock is not running. They are
  removed while Preelock is Off and come back when it is turned on again.

# Preelock 0.5.25

This update improves session reliability, browser controls, and the way you set
up blocking and strict sessions.

## Reliability and protection

- Fixed cases where the blocking engine could stop responding or leave a session
  stuck. Related blocking rules and status synchronization have also been
  corrected.
- Scheduled sessions now start at the scheduled time even if the browser
  extension is disconnected. The session banner offers a way to connect the
  extension when needed.
- Improved recovery after force-quitting Preelock. On macOS, the app is reopened
  only when the engine is healthy; Windows now has force-quit recovery too.
- Hardened the production app with JavaScript obfuscation and integrity checks
  at launch, before sessions start or blocks are applied, and periodically
  while the app is running.

## Browser extension

- Website Controls now follow the extension's main toggle. Hide Shorts no longer
  flickers, and fixes reduce repeated page checks and extension messages while
  keeping popup settings in sync.
- Added Block Custom Websites and reordered the Website Controls for easier
  access.
- Fixed unwanted automatic YouTube tab reloads.

## Sessions and blocking

- Sessions can require apps and browsers to be selected before they start.
- Strict blocks now show a three-second countdown before the Block button can be
  used. Cancel and close remain available immediately.
- Starting a strict session now shows a three-second warning countdown. Cancel
  or close during the countdown stops the session from starting.
- The Apps and Websites blocking area now separates timed blocks from daily
  limits, shows a count for each group, and warns when an item was already added.
- Adult strict blocks now offer 14-day and 21-day durations.
- Updated the Screen Time layout by removing the extra “App lock” heading and
  adding space between the Apps and Websites and App Lock cards.

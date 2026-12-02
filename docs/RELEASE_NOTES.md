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

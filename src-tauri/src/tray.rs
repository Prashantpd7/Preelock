//! The menu-bar / system-tray presentation rules, shared by every caller.
//!
//! ## Why there is no separate `--tray` process
//!
//! M2 used to run a second process (`Preelock --tray`) that owned the tray
//! icon while the GUI was down, and handed it back when the GUI returned.
//! That design was removed, for two measured reasons:
//!
//! 1. **It could not be made invisible.** A tray is a `NSStatusItem`, which
//!    needs an `NSApplication`, which registers the process with
//!    LaunchServices as an application under the bundle's identifier. macOS
//!    identifies an application by bundle id, not by process, so a second
//!    `Preelock --tray` was a second `com.preelock.desktop` instance: another
//!    Dock icon, another Force Quit entry, and — after a Force Quit of the
//!    GUI — the record LaunchServices kept resolving `open -a` against, which
//!    then failed with `-600 procNotFound` forever. `platform::hide_from_dock`
//!    (activation policy `Accessory`) hid the tile but not the identity.
//!    See the header comment of `preelock_init_background_daemon` in
//!    `native/macos.m` for the measurements.
//! 2. **It never ran anyway.** The shared Tauri context creates the `main`
//!    window, the tray setup destroyed every window before the run loop
//!    started, and Tauri exits when it has no windows left — so the process
//!    returned 0 within one second. Every spawn attempt only added a short-
//!    lived LaunchServices identity.
//!
//! The rule that replaces it: **exactly one process may own the
//! `com.preelock.desktop` application identity — the GUI.** The background
//! engine keeps enforcing sessions with no identity at all, and while a
//! session is live the supervisor reopens the GUI itself (which owns the
//! tray icon), rather than substituting a second icon.
//!
//! What remains here is the presentation logic the GUI tray uses. It is
//! deliberately pure so the tray can never disagree with the engine.

use crate::{
    database::Database,
    models::{Session, Snapshot, Status},
};
use std::path::Path;

/// The live session, if any — Running, Paused, or Preparing.
/// Same predicate as the engine's `has_active` and the GUI tray.
/// The wall-clock end of a live session. `deadline_ms` is authoritative;
/// `started_at + duration` is the fallback for a session (including
/// attention sessions before their first focused tick) whose deadline was not
/// persisted, and `Preparing` sessions use `preparing_since_ms + 15 s` so
/// the watchdog can detect a stuck `Preparing` state if the engine dies.
pub fn session_end_ms(session: &Session) -> Option<i64> {
    if session.status == Status::Preparing {
        return session
            .preparing_since_ms
            .or(session.durability.last_checkpoint_at_ms)
            .map(|since| since.saturating_add(15_000));
    }
    session.deadline_ms.or_else(|| {
        session.started_at.map(|start| {
            start.saturating_add(i64::from(session.duration_minutes).saturating_mul(60_000))
        })
    })
}

pub fn live_session(snapshot: &Snapshot) -> Option<&Session> {
    if snapshot.preferences.paused {
        return None;
    }
    snapshot.sessions.iter().find(|s| {
        matches!(
            s.status,
            Status::Running | Status::Paused | Status::Preparing
        )
    })
}

/// Read the live session from the engine's database. Read-only: a fresh
/// `Database` connection + `load`, no writes, no engine. Callers render
/// exactly what the engine last saved, so a countdown is the engine's
/// countdown, never their own. Returns `None` when there is no database yet
/// or no session is live.
pub fn read_live_session(data_dir: &Path) -> Option<Session> {
    let db = Database::open(&data_dir.join("preelock.sqlite")).ok()?;
    let snapshot = db.load().ok()?;
    live_session(&snapshot).cloned()
}

/// The tray timer line for one session, at wall-clock `now_ms`.
/// Step 14: a grace session shows its countdown, not its full
/// productive target — the block has not started enforcing yet.
pub fn timer_text(session: &Session, now_ms: i64) -> String {
    if session.status == Status::Running
        && crate::notifications::grace_active(session.grace_until_ms, now_ms)
    {
        let secs = crate::notifications::grace_remaining_secs(session.grace_until_ms, now_ms);
        return format!("Starting in {secs}s");
    }
    // The menu-bar countdown ticks from the session's deadline on the
    // local clock, never from a freshly polled `remaining_ms`. If the
    // engine is slow or dead, the stored snapshot stops changing — and a
    // countdown frozen at 00:58 was exactly the 2026-11-24 stuck session.
    let secs = if session.status == Status::Running {
        session
            .deadline_ms
            .map(|deadline| (deadline - now_ms).max(0) as u64 / 1000)
            .unwrap_or(session.remaining_ms / 1000)
    } else {
        session.remaining_ms / 1000
    };
    let clock = format!("{:02}:{:02}", secs / 60, secs % 60);
    match session.status {
        Status::Paused => format!("Paused - {clock}"),
        Status::Preparing => "Starting session...".to_string(),
        _ => format!("{clock} left"),
    }
}

/// The tray tooltip text for Windows System Tray parity (and general tooltip representation):
/// During an active session: "Preelock · <timer_text>" (e.g. "Preelock · 25:00 left",
/// "Preelock · Paused - 25:00", "Preelock · Starting in 45s", "Preelock · Starting session...").
/// When idle: "Preelock".
pub fn tooltip_text(live: Option<&Session>, now_ms: i64) -> String {
    match live {
        Some(session) => format!("Preelock · {}", timer_text(session, now_ms)),
        None => "Preelock".to_string(),
    }
}

/// The tray menu: a live session shows only the timer item (no Quit
/// — same rule as the GUI tray); idle shows only "Quit Preelock".
pub fn build_menu(
    app: &tauri::AppHandle,
    live: Option<&Session>,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    match live {
        Some(session) => {
            let timer = tauri::menu::MenuItem::with_id(
                app,
                "timer",
                timer_text(session, crate::clock::now()),
                true,
                None::<&str>,
            )?;
            tauri::menu::Menu::with_items(app, &[&timer])
        }
        None => {
            let quit =
                tauri::menu::MenuItem::with_id(app, "quit", "Quit Preelock", true, None::<&str>)?;
            tauri::menu::Menu::with_items(app, &[&quit])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Session;

    fn test_session(status: Status, remaining_ms: u64) -> Session {
        Session {
            id: "test-session".into(),
            title: "Deep work".into(),
            duration_minutes: 25,
            remaining_ms,
            focused_ms: 0,
            allow_pause: true,
            status,
            started_at: None,
            ended_at: None,
            deadline_ms: None,
            focus: Default::default(),
            report: Default::default(),
            attention: Default::default(),
            force_quit: false,
            schedule_id: None,
            kind: crate::models::SessionKind::Focus,
            pomodoro: Default::default(),
            reward: Default::default(),
            lock: Default::default(),
            lock_state: Default::default(),
            policy_applied: false,
            browser_fail_closed: false,
            grace_until_ms: None,
            grace_notified: false,
            durability: Default::default(),
            start_notified: false,
            complete_notified: false,
            inactivity_notified: false,
            break_notified: false,
            preparing_since_ms: None,
            preparing_error: None,
            preparing_had_connected_browser: false,
            extension_bypassed: false,
            had_connected_extension: false,
        }
    }

    #[test]
    fn timer_text_ticks_down() {
        let now = 1_000_000i64;
        assert_eq!(
            timer_text(&test_session(Status::Running, 90_000), now),
            "01:30 left"
        );
        assert_eq!(
            timer_text(&test_session(Status::Running, 5_000), now),
            "00:05 left"
        );
        assert_eq!(
            timer_text(&test_session(Status::Paused, 90_000), now),
            "Paused - 01:30"
        );
        assert_eq!(
            timer_text(&test_session(Status::Preparing, 90_000), now),
            "Starting session..."
        );
        let mut grace = test_session(Status::Running, 90_000);
        grace.grace_until_ms = Some(now + 42_000);
        assert_eq!(timer_text(&grace, now), "Starting in 42s");
    }

    #[test]
    fn session_end_prefers_deadline_and_falls_back_to_started_at() {
        let mut session = test_session(Status::Running, 90_000);
        session.started_at = Some(1_000_000);
        assert_eq!(
            session_end_ms(&session),
            Some(1_000_000 + 25 * 60_000),
            "a session killed before persisting its deadline still has an end"
        );
        // Attention sessions also get the started_at + duration fallback before
        // their first focused tick persists a deadline_ms.
        session.focus.attention.enabled = true;
        assert_eq!(
            session_end_ms(&session),
            Some(1_000_000 + 25 * 60_000),
            "an attention session before its first focused tick still has an end"
        );
        session.deadline_ms = Some(5_000_000);
        assert_eq!(session_end_ms(&session), Some(5_000_000));
        session.started_at = None;
        session.deadline_ms = None;
        assert_eq!(session_end_ms(&session), None);

        // Preparing sessions track their 15 s extension acknowledgement window.
        let mut prep = test_session(Status::Preparing, 25 * 60_000);
        prep.preparing_since_ms = Some(2_000_000);
        assert_eq!(session_end_ms(&prep), Some(2_000_000 + 15_000));
    }

    #[test]
    fn timer_text_ticks_from_the_deadline_not_the_snapshot() {
        // A frozen snapshot (same object) must still count down as the
        // local clock advances: the menu-bar timer is not engine-driven.
        let now = 1_000_000i64;
        let mut session = test_session(Status::Running, 90_000);
        session.deadline_ms = Some(now + 42_000);
        assert_eq!(timer_text(&session, now), "00:42 left");
        assert_eq!(timer_text(&session, now + 30_000), "00:12 left");
        assert_eq!(timer_text(&session, now + 60_000), "00:00 left");
    }

    #[test]
    fn live_session_ignores_finished_sessions() {
        let empty = Snapshot::default();
        assert!(live_session(&empty).is_none());
        let mut snapshot = Snapshot::default();
        snapshot.sessions.push(test_session(Status::Completed, 0));
        snapshot.sessions.push(test_session(Status::Ready, 90_000));
        assert!(live_session(&snapshot).is_none());
        snapshot
            .sessions
            .push(test_session(Status::Running, 90_000));
        assert_eq!(live_session(&snapshot).unwrap().status, Status::Running);
        snapshot.sessions.push(test_session(Status::Paused, 60_000));
        // First live session wins — the engine never has two live.
        assert_eq!(live_session(&snapshot).unwrap().remaining_ms, 90_000);
    }

    #[test]
    fn read_live_session_reads_the_engine_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("preelock.sqlite");
        let mut db = Database::open(&path).unwrap();
        let mut snapshot = Snapshot::default();
        snapshot
            .sessions
            .push(test_session(Status::Running, 90_000));
        db.save(&snapshot).unwrap();
        let live = read_live_session(dir.path()).unwrap();
        assert_eq!(live.title, "Deep work");
        assert_eq!(live.remaining_ms, 90_000);
        // Session ended in the DB: the tray goes idle.
        let mut ended = Snapshot::default();
        ended.sessions.push(test_session(Status::Ended, 0));
        db.save(&ended).unwrap();
        assert!(read_live_session(dir.path()).is_none());
    }

    #[test]
    fn read_live_session_is_none_without_a_database() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_live_session(dir.path()).is_none());
        assert!(read_live_session(Path::new("/nonexistent-preelock-dir")).is_none());
    }

    #[test]
    fn windows_tooltip_parity_matrix() {
        let now = 1_000_000i64;
        // 1. Idle tooltip
        assert_eq!(tooltip_text(None, now), "Preelock");

        // 2. Running active session countdown
        let running_session = test_session(Status::Running, 90_000);
        assert_eq!(
            tooltip_text(Some(&running_session), now),
            "Preelock · 01:30 left"
        );
        let running_session_countdown = test_session(Status::Running, 89_000);
        assert_eq!(
            tooltip_text(Some(&running_session_countdown), now),
            "Preelock · 01:29 left"
        );

        // 3. Paused session
        let paused_session = test_session(Status::Paused, 90_000);
        assert_eq!(
            tooltip_text(Some(&paused_session), now),
            "Preelock · Paused - 01:30"
        );

        // 4. Preparing session
        let preparing_session = test_session(Status::Preparing, 90_000);
        assert_eq!(
            tooltip_text(Some(&preparing_session), now),
            "Preelock · Starting session..."
        );

        // 5. Grace starting session
        let mut grace_session = test_session(Status::Running, 90_000);
        grace_session.grace_until_ms = Some(now + 30_000);
        assert_eq!(
            tooltip_text(Some(&grace_session), now),
            "Preelock · Starting in 30s"
        );
    }
}

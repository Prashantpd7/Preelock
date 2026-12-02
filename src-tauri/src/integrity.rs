//! Launch and runtime self-integrity verification against build-time SHA-256 manifests.

use crate::models::Action;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Mutex, time::Instant};
use tauri::Manager;

pub mod manifest {
    include!(concat!(env!("OUT_DIR"), "/integrity_manifest.rs"));
}

pub const TAMPER_SUMMARY: &str = "Application integrity check failed — modified or missing application files detected. New focus sessions and blocks are disabled until Preelock is reinstalled.";

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct IntegrityStatus {
    pub valid: bool,
    pub summary: String,
    pub violations: Vec<String>,
    pub checked_at_ms: i64,
}

impl IntegrityStatus {
    pub fn ok(checked_at_ms: i64) -> Self {
        Self {
            valid: true,
            summary: String::new(),
            violations: Vec::new(),
            checked_at_ms,
        }
    }

    pub fn from_violations(violations: Vec<String>, checked_at_ms: i64) -> Self {
        if violations.is_empty() {
            return Self::ok(checked_at_ms);
        }
        Self {
            valid: false,
            summary: TAMPER_SUMMARY.to_string(),
            violations,
            checked_at_ms,
        }
    }
}

pub struct IntegrityState(pub Mutex<IntegrityStatus>);

impl Default for IntegrityState {
    fn default() -> Self {
        Self(Mutex::new(IntegrityStatus::ok(0)))
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

pub fn verify_manifest_entries(
    expected: &[(&str, &str)],
    read_entry: impl Fn(&str) -> Result<Vec<u8>, String>,
) -> Vec<String> {
    let mut violations = Vec::new();
    for (rel_path, expected_hash) in expected {
        match read_entry(rel_path) {
            Ok(bytes) => {
                let actual = sha256_hex(&bytes);
                if actual != *expected_hash {
                    violations.push(format!("modified:{rel_path}"));
                }
            }
            Err(_) => violations.push(format!("missing:{rel_path}")),
        }
    }
    violations
}

pub fn verify_directory_manifest(base_dir: &Path, expected: &[(&str, &str)]) -> Vec<String> {
    verify_manifest_entries(expected, |rel_path| {
        let mut target = base_dir.to_path_buf();
        for segment in rel_path.split('/') {
            target.push(segment);
        }
        std::fs::read(&target).map_err(|e| e.to_string())
    })
}

pub fn verify_index_html_refs(html_bytes: &[u8], required_refs: &[&str]) -> Vec<String> {
    let html = String::from_utf8_lossy(html_bytes);
    let mut violations = Vec::new();
    for required in required_refs {
        if !html.contains(required) {
            violations.push(format!("index_missing_ref:{required}"));
        }
    }
    violations
}

/// Runs on launch and in periodic/pre-action runtime checks.
/// Skipped in debug/dev builds (`vite` dev server) and unit tests (`cargo test`).
pub fn verify_app_integrity(app: &tauri::AppHandle) -> IntegrityStatus {
    let now_ms = crate::clock::now();
    if cfg!(debug_assertions) || cfg!(test) {
        return IntegrityStatus::ok(now_ms);
    }
    let started = Instant::now();

    let mut violations = Vec::new();
    if manifest::FRONTEND_DIST_HASHES.is_empty() || manifest::RESOURCE_EXTENSION_HASHES.is_empty() {
        violations.push("missing:build_integrity_manifest".to_string());
    }

    let resolver = app.asset_resolver();
    violations.extend(verify_manifest_entries(
        manifest::FRONTEND_DIST_HASHES,
        |rel_path| {
            resolver
                .get(rel_path.to_string())
                .map(|asset| asset.bytes)
                .ok_or_else(|| "asset_not_found".to_string())
        },
    ));

    match resolver.get("index.html".to_string()) {
        Some(asset) => {
            violations.extend(verify_index_html_refs(
                &asset.bytes,
                manifest::INDEX_HTML_REQUIRED_REFS,
            ));
        }
        None => violations.push("missing:index.html".to_string()),
    }

    match app.path().resource_dir() {
        Ok(res_dir) => {
            violations.extend(verify_directory_manifest(
                &res_dir,
                manifest::RESOURCE_EXTENSION_HASHES,
            ));
        }
        Err(_) => violations.push("missing:resource_dir".to_string()),
    }

    let status = IntegrityStatus::from_violations(violations, now_ms);
    let elapsed_us = started.elapsed().as_micros();
    if !status.valid {
        log::error!(
            "[INTEGRITY] Tamper check failed in {elapsed_us}us ({} violation(s)): {:?}",
            status.violations.len(),
            status.violations
        );
    } else {
        log::debug!(
            "[INTEGRITY] Verified {} dist + {} extension files in {elapsed_us}us",
            manifest::FRONTEND_DIST_HASHES.len(),
            manifest::RESOURCE_EXTENSION_HASHES.len()
        );
    }
    status
}

/// Fast read of the last verified `IntegrityStatus` from managed state.
pub fn current_integrity(app: &tauri::AppHandle) -> IntegrityStatus {
    app.try_state::<IntegrityState>()
        .and_then(|state| state.0.lock().ok().map(|s| s.clone()))
        .unwrap_or_else(|| IntegrityStatus::ok(crate::clock::now()))
}

/// Re-runs integrity verification, updates `IntegrityState`, and returns the fresh status.
pub fn refresh_app_integrity(app: &tauri::AppHandle) -> IntegrityStatus {
    let status = verify_app_integrity(app);
    if let Some(state) = app.try_state::<IntegrityState>() {
        if let Ok(mut guard) = state.0.lock() {
            if guard.valid != status.valid {
                if status.valid {
                    log::info!("[INTEGRITY] Application files verified clean again.");
                } else {
                    log::error!(
                        "[INTEGRITY] Runtime integrity status changed to tampered: {:?}",
                        status.violations
                    );
                }
            }
            *guard = status.clone();
        }
    }
    status
}

/// Actions that start/create sessions or create/enable/apply blocks trigger a fresh
/// integrity check before running; escape/disable actions skip re-verification so
/// emergency exits stay fast and unblockable.
pub fn action_requires_fresh_integrity_check(action: &Action) -> bool {
    match action {
        Action::CreateSession { .. }
        | Action::StartSession { .. }
        | Action::RestartSession { .. }
        | Action::ResumeSession { .. }
        | Action::CreateSchedule { .. }
        | Action::CreateOneShot { .. }
        | Action::CreateAllowance { .. }
        | Action::CreateAppLock { .. }
        | Action::SetAppLockStrict { .. }
        | Action::StartStrictBlock { .. }
        | Action::TogglePower => true,
        Action::UpdateSchedule { enabled, .. } => *enabled,
        Action::UpdateAllowance { allowance } => allowance.enabled,
        Action::SetAdultBlock { enabled, .. } => *enabled,
        Action::SetPower { enabled } => *enabled,
        _ => false,
    }
}

/// Approved tampered behavior: block creating/starting sessions and creating/enabling
/// blocks while keeping escape paths (`EndSession`, `PauseSession`, `DeleteSession`,
/// `EmergencyExit`, `CancelLockDelay`, `CancelScheduleLockDelay`, `CancelStrictBlock`,
/// disabling blocks/power-off) functional.
pub fn action_blocked_for_tamper(action: &Action, is_currently_paused: bool) -> bool {
    match action {
        Action::CreateSession { .. }
        | Action::StartSession { .. }
        | Action::RestartSession { .. }
        | Action::ResumeSession { .. }
        | Action::CreateSchedule { .. }
        | Action::CreateOneShot { .. }
        | Action::CreateAllowance { .. }
        | Action::CreateAppLock { .. }
        | Action::SetAppLockStrict { .. }
        | Action::StartStrictBlock { .. } => true,
        Action::UpdateSchedule { enabled, .. } => *enabled,
        Action::UpdateAllowance { allowance } => allowance.enabled,
        Action::SetAdultBlock { enabled, .. } => *enabled,
        Action::SetPower { enabled } => *enabled,
        Action::TogglePower => is_currently_paused,
        Action::ContinueWithoutExtension { .. }
        | Action::PauseSession { .. }
        | Action::EndSession { .. }
        | Action::DeleteSession { .. }
        | Action::RequestLockDelay { .. }
        | Action::CancelLockDelay { .. }
        | Action::TakeRewardBreak { .. }
        | Action::CancelDelayedBreak { .. }
        | Action::EmergencyExit { .. }
        | Action::CorrectInterval { .. }
        | Action::DisableCamera { .. }
        | Action::EnableCamera { .. }
        | Action::DeleteSchedule { .. }
        | Action::RequestScheduleLockDelay { .. }
        | Action::CancelScheduleLockDelay { .. }
        | Action::DeleteOneShot { .. }
        | Action::DeleteAllowance { .. }
        | Action::DeleteAppLock { .. }
        | Action::CancelStrictBlock { .. }
        | Action::CreateTask { .. }
        | Action::UpdateTask { .. }
        | Action::DeleteTask { .. }
        | Action::UpdatePreferences { .. }
        | Action::SetPreferences { .. } => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_directory_manifest_detects_modified_and_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let ext_dir = dir.path().join("browser-extension");
        std::fs::create_dir_all(&ext_dir).unwrap();
        let file_a = ext_dir.join("manifest.json");
        let file_b = ext_dir.join("worker.js");
        std::fs::write(&file_a, b"{\"manifest_version\":3}").unwrap();
        std::fs::write(&file_b, b"console.log('clean');").unwrap();

        let expected_a = sha256_hex(b"{\"manifest_version\":3}");
        let expected_b = sha256_hex(b"console.log('clean');");
        let expected = [
            ("browser-extension/manifest.json", expected_a.as_str()),
            ("browser-extension/worker.js", expected_b.as_str()),
        ];

        assert!(verify_directory_manifest(dir.path(), &expected).is_empty());

        std::fs::write(&file_b, b"console.log('tampered');").unwrap();
        assert_eq!(
            verify_directory_manifest(dir.path(), &expected),
            vec!["modified:browser-extension/worker.js".to_string()]
        );

        std::fs::remove_file(&file_a).unwrap();
        assert_eq!(
            verify_directory_manifest(dir.path(), &expected),
            vec![
                "missing:browser-extension/manifest.json".to_string(),
                "modified:browser-extension/worker.js".to_string(),
            ]
        );
    }

    #[test]
    fn tamper_blocks_new_sessions_and_blocks_while_keeping_escape_paths() {
        assert!(action_blocked_for_tamper(
            &Action::CreateSession {
                title: "Work".into(),
                minutes: 25,
                allow_pause: true,
                focus: Default::default(),
                lock: Default::default(),
                lock_password: None,
            },
            false
        ));
        assert!(action_blocked_for_tamper(
            &Action::StartSession { id: "s1".into() },
            false
        ));
        assert!(action_blocked_for_tamper(
            &Action::CreateAppLock {
                title: "Ex".into(),
                kind: crate::allowances::TargetKind::Site,
                target: "example.com".into(),
                rule: crate::applocks::AppLockRuleInput::Timed { minutes: 10 },
            },
            false
        ));
        assert!(action_blocked_for_tamper(
            &Action::SetAdultBlock {
                enabled: true,
                strict: false,
                minutes: None,
            },
            false
        ));
        assert!(action_blocked_for_tamper(&Action::TogglePower, true));

        // Escape paths & turning blocks/power OFF remain allowed
        assert!(!action_blocked_for_tamper(
            &Action::EndSession {
                id: "s1".into(),
                password: None,
                challenge_answer: None,
            },
            false
        ));
        assert!(!action_blocked_for_tamper(
            &Action::PauseSession {
                id: "s1".into(),
                password: None,
                challenge_answer: None,
            },
            false
        ));
        assert!(!action_blocked_for_tamper(
            &Action::SetPower { enabled: false },
            false
        ));
        assert!(!action_blocked_for_tamper(&Action::TogglePower, false));
        assert!(!action_blocked_for_tamper(
            &Action::DeleteAppLock { id: "l1".into() },
            false
        ));
        assert!(!action_blocked_for_tamper(
            &Action::SetAdultBlock {
                enabled: false,
                strict: false,
                minutes: None,
            },
            false
        ));

        assert!(action_requires_fresh_integrity_check(
            &Action::StartSession { id: "s1".into() }
        ));
        assert!(action_requires_fresh_integrity_check(
            &Action::CreateAppLock {
                title: "Ex".into(),
                kind: crate::allowances::TargetKind::Site,
                target: "example.com".into(),
                rule: crate::applocks::AppLockRuleInput::Timed { minutes: 10 },
            }
        ));
        assert!(!action_requires_fresh_integrity_check(
            &Action::EndSession {
                id: "s1".into(),
                password: None,
                challenge_answer: None,
            }
        ));
        assert!(!action_requires_fresh_integrity_check(&Action::SetPower {
            enabled: false
        }));
    }
}

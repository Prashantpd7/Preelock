import type { AppLock, ScreenTimeBucket } from '../types';

// App locks: independent timed and daily-limit blocks for one site or
// app, enforced whether or not a session runs. These helpers mirror
// the Rust backend in src-tauri/src/applocks.rs, so the status text
// shown here matches what the engine enforces — the backend is always
// authoritative, this is display only.

/** Whole-minute preset durations offered as chips. */
export interface AppLockPreset {
  minutes: number;
  label: string;
}

export const TIMED_PRESETS: AppLockPreset[] = [
  { minutes: 60, label: '1 hour' },
  { minutes: 300, label: '5 hours' },
  { minutes: 600, label: '10 hours' },
  { minutes: 1440, label: '24 hours' },
];

export const LIMIT_PRESETS: AppLockPreset[] = [
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 180, label: '3 hours' },
];

/** Backend range limits, in whole minutes. */
export const TIMED_MAX_MINUTES = 10080;
export const LIMIT_MAX_MINUTES = 1440;

/** Normalize a website target the way the form promises: strip the
 *  scheme, cut any path/query/fragment, trim whitespace, lowercase.
 *  `www.` is kept as typed (it is part of the host); the backend
 *  still validates strictly and rejects anything it cannot use. */
export function normalizeAppLockDomain(raw: string): string {
  let s = raw.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#]/, 1)[0];
  return s.trim();
}

/** Client-side form validation, mirroring the backend rules in
 *  src-tauri/src/applocks.rs (the messages match the backend's, so a
 *  rejection reads the same either way). Empty string means valid. */
export function validateAppLockForm(input: {
  title: string;
  kind: 'site' | 'app';
  target: string;
  mode: 'timed' | 'daily';
  minutes: number;
}): string {
  const target = input.target.trim();
  if (!target) {
    return input.kind === 'site'
      ? 'Enter a website domain to block.'
      : 'Pick an app to block.';
  }
  if (input.kind === 'site') {
    if (target.toLowerCase().startsWith('search:'))
      return 'An app lock needs a domain, not a search: keyword — keywords have no host to watch.';
    if (target.includes('/'))
      return 'An app lock needs a plain or wildcard domain, not a domain with a path.';
  } else if (
    target.length > 1024 ||
    [...target].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  ) {
    return 'Use an app id up to 1024 characters.';
  }
  const title = input.title.trim();
  if (!title || title.length > 160)
    return 'Use a title between 1 and 160 characters.';
  if (input.mode === 'timed') {
    if (
      !Number.isInteger(input.minutes) ||
      input.minutes < 1 ||
      input.minutes > TIMED_MAX_MINUTES
    )
      return `Choose a timed lock duration from 1 to ${TIMED_MAX_MINUTES} minutes (7 days).`;
  } else if (
    !Number.isInteger(input.minutes) ||
    input.minutes < 1 ||
    input.minutes > LIMIT_MAX_MINUTES
  ) {
    return `Choose a daily limit from 1 to ${LIMIT_MAX_MINUTES} minutes.`;
  }
  return '';
}

/** Non-user OS overlays, lock/login screens, search hosts, notification
 *  centers, and helper processes that must never appear in Screen Time. */
const NOISE_SCREEN_TIME_IDS = new Set([
  'com.apple.loginwindow',
  'com.apple.spotlight',
  'com.apple.notificationcenterui',
  'com.apple.usernotificationcenter',
  'com.apple.unmountassistantagent',
  'com.apple.securityagent',
  'com.apple.localauthentication.uiagent',
  'com.apple.coreservices.uiagent',
  'com.apple.controlcenter',
  'com.apple.systemuiserver',
  'com.apple.dock',
  'com.apple.windowmanager',
  'com.apple.siri',
  'com.apple.siri.launcher',
  'com.apple.screensaver.engine',
  'com.apple.airplayuiagent',
  'com.apple.wifi.wifiagent',
  'com.apple.textinputmenuagent',
  'com.apple.textinputswitcher',
  'com.apple.accessibilityuiserver',
  'com.apple.wallpaper.agent',
  'com.apple.corelocationagent',
  'com.apple.softwareupdatenotificationmanager',
  'com.apple.keychain-circle-notification',
  'com.apple.storeuid',
  'com.apple.powerchime',
  'com.apple.apps.launcher',
  'com.apple.exposelauncher',
]);

const NOISE_WINDOWS_EXES = new Set([
  'logonui.exe',
  'lockapp.exe',
  'winlogon.exe',
  'consent.exe',
  'credentialuibroker.exe',
  'useroobebroker.exe',
  'applicationframehost.exe',
  'textinputhost.exe',
  'windowsinternal.composableshell.experiences.textinput.inputapp.exe',
  'shellexperiencehost.exe',
  'shellhost.exe',
  'startmenuexperiencehost.exe',
  'searchhost.exe',
  'searchapp.exe',
  'searchui.exe',
  'searchindexer.exe',
  'minisearchhost.exe',
  'runtimebroker.exe',
  'sihost.exe',
  'ctfmon.exe',
  'dwm.exe',
  'csrss.exe',
  'conhost.exe',
  'dllhost.exe',
  'backgroundtaskhost.exe',
  'pickerhost.exe',
  'peopleexperiencehost.exe',
  'screenclippinghost.exe',
  'smartscreen.exe',
  'wwahost.exe',
  'widgets.exe',
  'widgetservice.exe',
  'webexperiencehost.exe',
  'securityhealthsystray.exe',
  'msedgewebview2.exe',
]);

const PROTECTED_APP_IDS = new Set([
  'com.preelock.desktop',
  'com.vystriq.desktop',
  'com.apple.finder',
  'com.apple.systempreferences',
  'com.apple.activitymonitor',
  'com.apple.terminal',
  'com.googlecode.iterm2',
  'dev.warp.warp-stable',
  'com.apple.console',
]);

const PROTECTED_WINDOWS_EXES = new Set([
  'preelock',
  'preelock.exe',
  'explorer.exe',
  'taskmgr.exe',
  'systemsettings.exe',
]);

const NOISE_STORE_PREFIXES = [
  'store:microsoft.windows.shellexperiencehost_',
  'store:microsoft.windows.startmenuexperiencehost_',
  'store:microsoft.windows.search_',
  'store:microsoft.lockapp_',
  'store:microsoftwindows.client.',
  'store:microsoft.windows.cloudexperiencehost_',
  'store:microsoft.windows.contentdeliverymanager_',
  'store:microsoft.windows.apprep.chxapp_',
  'store:microsoft.windows.assignedaccesslockapp_',
  'store:microsoft.windows.capturepicker_',
  'store:microsoft.windows.oobenetwork',
  'store:microsoft.windows.parentalcontrols_',
  'store:microsoft.windows.peopleexperiencehost_',
  'store:microsoft.windows.pinningconfirmationdialog_',
  'store:microsoft.windows.sechealthui_',
  'store:microsoft.windows.xgpuejectdialog_',
  'store:microsoft.windows.callingshellapp_',
  'store:microsoft.bioenrollment_',
  'store:microsoft.creddialoghost_',
  'store:microsoft.aad.brokerplugin_',
  'store:microsoft.accountscontrol_',
  'store:microsoft.asynctextservice_',
  'store:microsoft.ecapp_',
  'store:microsoft.win32webviewhost_',
  'store:microsoft.xboxgamecallableui_',
  'store:windows.immersivecontrolpanel_',
  'store:windows.cbspreview_',
  'store:ncsiuwpapp_',
];

/** True when a Screen Time app target is an OS overlay, lock/login screen,
 *  search UI, notification center, or helper process rather than a real app. */
export function isNoiseScreenTimeApp(target: string): boolean {
  const lower = target.trim().toLowerCase();
  if (!lower) return true;
  if (NOISE_SCREEN_TIME_IDS.has(lower)) return true;
  const norm = lower.replace(/\//g, '\\');
  if (
    norm.endsWith('.xpc') ||
    norm.endsWith('.appex') ||
    norm.includes('\\contents\\helpers\\') ||
    norm.includes('\\contents\\frameworks\\') ||
    norm.includes('\\contents\\plugins\\') ||
    norm.includes('\\contents\\xpcservices\\') ||
    norm.includes('\\windows\\systemapps\\') ||
    norm.includes('\\windows\\immersivecontrolpanel\\')
  ) {
    return true;
  }
  if (
    norm.startsWith('\\system\\library\\') &&
    lower !== 'com.apple.finder' &&
    !norm.endsWith('\\finder.app')
  ) {
    return true;
  }
  if (NOISE_STORE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  const leaf = norm.split('\\').pop() ?? norm;
  return leaf.endsWith('.scr') || NOISE_WINDOWS_EXES.has(leaf);
}

/** True when an app cannot or should not appear in the App lock picker
 *  (OS overlays plus protected system/recovery apps like Finder/Preelock). */
export function isBlockableAppExcluded(target: string): boolean {
  const lower = target.trim().toLowerCase();
  if (!lower || isNoiseScreenTimeApp(lower)) return true;
  if (PROTECTED_APP_IDS.has(lower)) return true;
  const norm = lower.replace(/\//g, '\\');
  const leaf = norm.split('\\').pop() ?? norm;
  return PROTECTED_WINDOWS_EXES.has(leaf);
}

/** One recently-used app for the picker. */
export interface RecentApp {
  target: string;
  name: string;
  ms: number;
}

/** Recently-used apps from the Screen Time buckets: kind:'app'
 *  buckets grouped by target, usage summed, sorted by usage desc. */
export function recentApps(buckets: ScreenTimeBucket[]): RecentApp[] {
  const grouped = new Map<string, RecentApp>();
  for (const bucket of buckets) {
    if (bucket.kind !== 'app') continue;
    const previous = grouped.get(bucket.target);
    if (previous) previous.ms += bucket.ms;
    else
      grouped.set(bucket.target, {
        target: bucket.target,
        name: bucket.name || bucket.target,
        ms: bucket.ms,
      });
  }
  return [...grouped.values()].sort((a, b) => b.ms - a.ms);
}

/** All blockable apps for the App lock dropdown: installed laptop apps
 *  merged with any recently-used apps (e.g. portable binaries), excluding
 *  protected and OS-overlay targets, deduplicated, and sorted alphabetically. */
export function blockableApps(
  installed: { id: string; name: string }[],
  buckets: ScreenTimeBucket[],
): RecentApp[] {
  const byKey = new Map<string, RecentApp>();
  const keyOf = (id: string) =>
    id
      .trim()
      .replace(/^\\\\\?\\/, '')
      .replace(/\//g, '\\')
      .toLowerCase();

  for (const app of installed) {
    if (isBlockableAppExcluded(app.id)) continue;
    const key = keyOf(app.id);
    if (!byKey.has(key)) {
      byKey.set(key, {
        target: app.id,
        name: app.name || app.id,
        ms: 0,
      });
    }
  }
  for (const app of recentApps(buckets)) {
    if (isBlockableAppExcluded(app.target)) continue;
    const key = keyOf(app.target);
    const existing = byKey.get(key);
    if (existing) {
      existing.ms += app.ms;
    } else {
      byKey.set(key, app);
    }
  }
  return [...byKey.values()].sort((a, b) => {
    const byName = a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
    });
    return byName !== 0
      ? byName
      : a.target.localeCompare(b.target, undefined, { sensitivity: 'base' });
  });
}

/** Whether a site bucket's host counts toward a lock target: a plain
 *  domain matches itself and subdomains, a `*.` rule matches
 *  subdomains only. Mirrors the engine's host matching for display. */
function siteTargetMatches(lockTarget: string, bucketTarget: string): boolean {
  const lock = lockTarget.toLowerCase();
  const bucket = bucketTarget.toLowerCase();
  if (lock.startsWith('*.')) {
    const domain = lock.slice(2);
    return domain.length > 0 && bucket.endsWith(`.${domain}`);
  }
  return bucket === lock || bucket.endsWith(`.${lock}`);
}

/** Today's usage of one lock target from the Screen Time buckets
 *  (display only; mirrors applocks::today_usage_ms). */
export function appLockTodayUsageMs(
  buckets: ScreenTimeBucket[],
  dayMs: number,
  kind: 'site' | 'app',
  target: string,
): number {
  let total = 0;
  for (const bucket of buckets) {
    if (bucket.day_ms !== dayMs || bucket.kind !== kind) continue;
    const matches =
      kind === 'site'
        ? siteTargetMatches(target, bucket.target)
        : bucket.target.toLowerCase() === target.toLowerCase();
    if (matches) total += bucket.ms;
  }
  return total;
}

/** Whole minutes, floored: "45m", "2h", "2h 13m". */
export function formatAppLockMinutes(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export interface AppLockStatus {
  /** Whether the lock blocks its target right now. */
  enforced: boolean;
  /** One-line live status for the Active blocks row. */
  text: string;
}

/** Live status for one lock, computed from the snapshot (display
 *  only; the backend enforces). `nowMs` comes from the component's
 *  ticking clock — never Date.now() during render. */
export function appLockStatus(
  lock: AppLock,
  buckets: ScreenTimeBucket[],
  todayMs: number,
  nowMs: number,
): AppLockStatus {
  if (lock.rule.type === 'timed') {
    const remainingMs = lock.rule.ends_at_ms - nowMs;
    if (remainingMs <= 0) return { enforced: false, text: 'Expired' };
    return {
      enforced: lock.enabled,
      text: `${formatAppLockMinutes(remainingMs)} left`,
    };
  }
  const usedMs = appLockTodayUsageMs(buckets, todayMs, lock.kind, lock.target);
  const limitMs = lock.rule.limit_ms;
  if (lock.enabled && usedMs >= limitMs)
    return { enforced: true, text: 'Limit reached — blocking until midnight' };
  return {
    enforced: false,
    text: `${formatAppLockMinutes(usedMs)} of ${formatAppLockMinutes(limitMs)} used today`,
  };
}

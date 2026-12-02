import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  Clock,
  Globe,
  LayoutGrid,
  Plus,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useAppStore } from '../state/store';
import { api } from '../services/api';
import { Dropdown } from './Dropdown';
import { NumberInput } from './NumberInput';
import { RowIcon } from './AppIcon';
import { Modal, Toggle } from './SettingsControls';
import { localDayStart } from '../services/screenTimeWeek';
import {
  LIMIT_MAX_MINUTES,
  LIMIT_PRESETS,
  TIMED_MAX_MINUTES,
  TIMED_PRESETS,
  appLockStatus,
  blockableApps,
  formatAppLockMinutes,
  normalizeAppLockDomain,
  validateAppLockForm,
} from '../services/appLocks';
import type {
  Action,
  AdultBlock,
  AppLock,
  ScreenTimeBucket,
  StrictBlockState,
} from '../types';

type PanelKind = 'apps' | 'sites' | 'adult';
type LockMode = 'timed' | 'daily';

type Execute = (action: Action) => Promise<boolean>;

/** Locks of one card ("Block apps" or "Block websites"). */
function panelLocksFor(kind: 'app' | 'site', locks: AppLock[]): AppLock[] {
  return locks.filter((lock) => lock.kind === kind);
}

/** One entry per app or website: the same target never appears twice in
 *  a card, whichever group it was added under. */
function sameAppLockTarget(
  kind: 'app' | 'site',
  a: string,
  b: string,
): boolean {
  return kind === 'site'
    ? normalizeAppLockDomain(a) === normalizeAppLockDomain(b)
    : a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** App lock section of the Screen Time page: expandable "Block apps" /
 *  "Block websites" / "Block adult websites" panels, each with
 *  independent background enforcement. */
export function AppLockPanel() {
  const { data, execute, busy } = useAppStore();
  const locks = data.app_locks ?? [];
  const adultBlock = data.adult_block;
  const buckets = data.screen_time_usage ?? [];
  // Accordion: opening one panel closes the other, keeping the page
  // short while a form is open.
  const [openPanel, setOpenPanel] = useState<PanelKind | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const todayMs = localDayStart(new Date());

  function toggle(panel: PanelKind) {
    setOpenPanel((current) => (current === panel ? null : panel));
  }

  const body = (kind: 'app' | 'site') => (
    <AppLockPanelBody
      key={kind}
      kind={kind}
      locks={locks}
      strictState={kind === 'app' ? data.strict_apps : data.strict_sites}
      buckets={buckets}
      todayMs={todayMs}
      nowMs={nowMs}
      busy={busy}
      execute={execute}
    />
  );

  return (
    <section className="panel screen-time-lock">
      <div className="screen-time-lock-options">
        <button
          type="button"
          className="screen-time-lock-option"
          aria-expanded={openPanel === 'apps'}
          onClick={() => toggle('apps')}
        >
          <LayoutGrid size={20} aria-hidden="true" />
          <span>Block apps</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        {openPanel === 'apps' && body('app')}
        <button
          type="button"
          className="screen-time-lock-option"
          aria-expanded={openPanel === 'sites'}
          onClick={() => toggle('sites')}
        >
          <Globe size={20} aria-hidden="true" />
          <span>Block websites</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        {openPanel === 'sites' && body('site')}
        <button
          type="button"
          className="screen-time-lock-option"
          aria-expanded={openPanel === 'adult'}
          onClick={() => toggle('adult')}
        >
          <ShieldAlert size={20} aria-hidden="true" />
          <span>Block adult websites</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        {openPanel === 'adult' && (
          <AdultBlockPanelBody
            adultBlock={adultBlock}
            nowMs={nowMs}
            busy={busy}
            execute={execute}
          />
        )}
      </div>
    </section>
  );
}

function AppLockPanelBody({
  kind,
  locks,
  strictState,
  buckets,
  todayMs,
  nowMs,
  busy,
  execute,
}: {
  kind: 'app' | 'site';
  locks: AppLock[];
  strictState?: StrictBlockState;
  buckets: ScreenTimeBucket[];
  todayMs: number;
  nowMs: number;
  busy: boolean;
  execute: Execute;
}) {
  // Which block type's active blocks are shown, and which type's add form
  // is open. Only one of the two is visible at a time.
  const [selected, setSelected] = useState<LockMode | null>(null);
  const [adding, setAdding] = useState<LockMode | null>(null);
  const [installedApps, setInstalledApps] = useState<
    { id: string; name: string }[]
  >([]);

  // Counts shown on the two block-type buttons.
  const panelLocks = panelLocksFor(kind, locks);
  const timedCount = panelLocks.filter(
    (lock) => lock.rule.type === 'timed',
  ).length;
  const dailyCount = panelLocks.filter(
    (lock) => lock.rule.type === 'daily_limit',
  ).length;

  useEffect(() => {
    if (kind !== 'app') return;
    let active = true;
    const load = api.installedApplications?.();
    if (!load) return;
    load
      .then((list) => {
        if (active && Array.isArray(list)) setInstalledApps(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [kind, adding]);

  return (
    <div className="screen-time-lock-panel">
      <div
        className="screen-time-lock-modes"
        role="group"
        aria-label={kind === 'app' ? 'App block type' : 'Website block type'}
      >
        <button
          type="button"
          className="screen-time-lock-mode"
          aria-pressed={selected === 'timed'}
          onClick={() => {
            setAdding(null);
            setSelected((current) => (current === 'timed' ? null : 'timed'));
          }}
        >
          <span className="screen-time-lock-mode-icon" aria-hidden="true">
            <Clock size={18} />
          </span>
          <span className="screen-time-lock-mode-label">Blocked</span>
          <span className="screen-time-lock-mode-count" aria-hidden="true">
            {timedCount}
          </span>
        </button>
        <button
          type="button"
          className="screen-time-lock-mode"
          aria-pressed={selected === 'daily'}
          onClick={() => {
            setAdding(null);
            setSelected((current) => (current === 'daily' ? null : 'daily'));
          }}
        >
          <span className="screen-time-lock-mode-icon" aria-hidden="true">
            <CalendarClock size={18} />
          </span>
          <span className="screen-time-lock-mode-label">Daily limit</span>
          <span className="screen-time-lock-mode-count" aria-hidden="true">
            {dailyCount}
          </span>
        </button>
      </div>
      {adding ? (
        <AppLockForm
          key={adding}
          kind={kind}
          mode={adding}
          locks={locks}
          installedApps={installedApps}
          buckets={buckets}
          busy={busy}
          execute={execute}
          onDone={() => setAdding(null)}
        />
      ) : selected ? (
        <>
          <button
            type="button"
            className="screen-time-lock-add"
            aria-label={kind === 'app' ? 'Add app block' : 'Add website block'}
            onClick={() => setAdding(selected)}
          >
            <span className="screen-time-lock-add-icon" aria-hidden="true">
              <Plus size={18} />
            </span>
            <span className="screen-time-lock-add-meta">
              <strong>
                {kind === 'app' ? 'Add app block' : 'Add website block'}
              </strong>
              <span className="screen-time-lock-add-sub">
                <span className="muted small">
                  {selected === 'daily'
                    ? 'Block after the daily limit'
                    : 'Block for a chosen duration'}
                </span>
              </span>
            </span>
            <span className="screen-time-lock-add-action" aria-hidden="true">
              <Plus size={16} />
            </span>
          </button>
          <AppLockList
            kind={kind}
            mode={selected}
            locks={locks}
            strictState={strictState}
            buckets={buckets}
            todayMs={todayMs}
            nowMs={nowMs}
            busy={busy}
            execute={execute}
          />
        </>
      ) : null}
    </div>
  );
}

function AppLockForm({
  kind,
  mode,
  locks,
  installedApps,
  buckets,
  busy,
  execute,
  onDone,
}: {
  kind: 'app' | 'site';
  mode: LockMode;
  locks: AppLock[];
  installedApps: { id: string; name: string }[];
  buckets: ScreenTimeBucket[];
  busy: boolean;
  execute: Execute;
  onDone: () => void;
}) {
  const apps = blockableApps(installedApps, buckets);
  const [appTarget, setAppTarget] = useState('');
  const [siteInput, setSiteInput] = useState('');
  // Text state (not a number) so typed leading zeros can be stripped
  // before they stick in the field; parsed to a number on submit.
  const [minutesText, setMinutesText] = useState(
    mode === 'timed' ? '60' : '30',
  );
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState<{ text: string; id: number } | null>(
    null,
  );
  const noticeSeq = useRef(0);

  // The "already added" warning clears itself after 5 seconds.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // The picker defaults to the first app alphabetically until the user picks one.
  const effectiveAppTarget = appTarget || apps[0]?.target || '';
  const selectedApp = apps.find((app) => app.target === effectiveAppTarget);
  const presets = mode === 'timed' ? TIMED_PRESETS : LIMIT_PRESETS;
  const maxMinutes = mode === 'timed' ? TIMED_MAX_MINUTES : LIMIT_MAX_MINUTES;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setProblem('');
    const target =
      kind === 'site' ? normalizeAppLockDomain(siteInput) : effectiveAppTarget;
    const title =
      kind === 'site' ? target : (selectedApp?.name ?? effectiveAppTarget);
    const minutes = Number(minutesText);
    const validation = validateAppLockForm({
      title,
      kind,
      target,
      mode,
      minutes,
    });
    if (validation) {
      setProblem(validation);
      setNotice(null);
      return;
    }
    if (
      locks.some(
        (lock) =>
          lock.kind === kind && sameAppLockTarget(kind, lock.target, target),
      )
    ) {
      setProblem('');
      setNotice({
        text: `${title.trim()} is already added`,
        id: ++noticeSeq.current,
      });
      return;
    }
    const ok = await execute({
      type: 'create_app_lock',
      title: title.trim(),
      kind,
      target,
      rule:
        mode === 'timed'
          ? { kind: 'timed', minutes }
          : { kind: 'daily_limit', limit_minutes: minutes },
    });
    if (ok) onDone();
    else
      setProblem(useAppStore.getState().error || 'Could not save the block.');
  }

  return (
    <form className="screen-time-lock-form" onSubmit={submit}>
      <div className="screen-time-lock-form-head">
        <strong>
          {kind === 'app' ? 'Add app block' : 'Add website block'}
        </strong>
        <span className="screen-time-lock-tag">
          {mode === 'timed' ? 'Set time' : 'Daily limit'}
        </span>
      </div>
      {kind === 'app' ? (
        apps.length ? (
          <div className="screen-time-lock-field">
            <span className="screen-time-lock-label">App</span>
            <span className="screen-time-lock-picker">
              {selectedApp && (
                <RowIcon
                  kind="app"
                  target={selectedApp.target}
                  name={selectedApp.name}
                />
              )}
              <Dropdown
                value={effectiveAppTarget}
                searchable
                searchPlaceholder="Search apps..."
                onChange={(value) => {
                  setAppTarget(value);
                  setProblem('');
                  setNotice(null);
                }}
                options={apps.map((app) => ({
                  value: app.target,
                  label: app.name,
                }))}
              />
            </span>
          </div>
        ) : (
          <p className="muted small">No installed apps detected yet.</p>
        )
      ) : (
        <>
          <label>
            Website
            <input
              value={siteInput}
              onChange={(e) => {
                setSiteInput(e.target.value);
                setProblem('');
                setNotice(null);
              }}
              placeholder="e.g. youtube.com"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="muted small">
            Domain only — no paths or search: keywords.
          </p>
        </>
      )}
      <span className="screen-time-lock-label">Duration</span>
      <div
        className="screen-time-lock-chips"
        role="group"
        aria-label="Duration presets"
      >
        {presets.map((preset) => (
          <button
            key={preset.minutes}
            type="button"
            className="secondary"
            aria-pressed={minutesText === String(preset.minutes)}
            onClick={() => setMinutesText(String(preset.minutes))}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <label>
        Custom (minutes)
        <NumberInput
          required
          min={1}
          max={maxMinutes}
          value={minutesText}
          onValueChange={setMinutesText}
        />
      </label>
      {notice ? (
        <p className="screen-time-lock-notice" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          {notice.text}
        </p>
      ) : (
        problem && (
          <p className="error small" role="alert">
            {problem}
          </p>
        )
      )}
      <div className="screen-time-lock-actions">
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
        <button disabled={busy || (kind === 'app' && !apps.length)}>
          {mode === 'timed' ? 'Start block' : 'Set limit'}
        </button>
      </div>
    </form>
  );
}

function AppLockList({
  kind,
  mode,
  locks,
  strictState,
  buckets,
  todayMs,
  nowMs,
  busy,
  execute,
}: {
  kind: 'app' | 'site';
  mode: LockMode;
  locks: AppLock[];
  strictState?: StrictBlockState;
  buckets: ScreenTimeBucket[];
  todayMs: number;
  nowMs: number;
  busy: boolean;
  execute: Execute;
}) {
  // Newest first, limited to the block type selected above.
  const wantsTimed = mode === 'timed';
  const panelLocks = locks
    .filter(
      (lock) =>
        lock.kind === kind &&
        (wantsTimed
          ? lock.rule.type === 'timed'
          : lock.rule.type === 'daily_limit'),
    )
    .sort((a, b) => b.created_at - a.created_at);

  // Daily-limit strict first asks for a duration (7/14/21/28 days),
  // then the existing confirmation. The toggle only opens the popup;
  // Strict turns on when the confirmation's "Block" is pressed.
  const [durationLock, setDurationLock] = useState<AppLock | null>(null);
  const [confirmLock, setConfirmLock] = useState<AppLock | null>(null);
  const [confirmDays, setConfirmDays] = useState<number | undefined>();
  const [confirmProblem, setConfirmProblem] = useState('');

  const guards = useAppStore((s) => s.securityGuards);
  const isStrictLocked = Boolean(
    guards
      ? kind === 'app'
        ? guards.strict_apps_locked
        : guards.strict_sites_locked
      : strictState?.strict &&
          strictState?.ends_at_ms &&
          nowMs < strictState.ends_at_ms,
  );

  return (
    <div className="screen-time-lock-active">
      <h3 className="screen-time-lock-subhead">Active blocks</h3>
      {panelLocks.length ? (
        <ul className="screen-time-lock-list">
          {panelLocks.map((lock) => {
            const status = appLockStatus(lock, buckets, todayMs, nowMs);
            const lockStrictActive = Boolean(
              lock.strict &&
              (!lock.strict_until_ms || nowMs < lock.strict_until_ms),
            );
            const isStrict = guards
              ? (guards.strict_lock_ids.includes(lock.id) &&
                  lockStrictActive) ||
                isStrictLocked
              : lockStrictActive || isStrictLocked;
            return (
              <li key={lock.id} className="screen-time-lock-row">
                <RowIcon
                  kind={lock.kind}
                  target={lock.target}
                  name={lock.title}
                />
                <span className="screen-time-lock-row-meta">
                  <strong>{lock.title}</strong>
                  <span className="screen-time-lock-status muted small">
                    <span className="screen-time-lock-tag">
                      {lock.rule.type === 'timed' ? 'Timed' : 'Daily limit'}
                    </span>
                    {status.text}
                  </span>
                </span>
                <div className="screen-time-lock-row-actions">
                  <span className="screen-time-lock-strict-label">
                    Strict block
                  </span>
                  <Toggle
                    label={`Strict block for ${lock.title}`}
                    checked={isStrict}
                    disabled={busy || isStrict}
                    onChange={(turnOn) => {
                      if (!turnOn) return;
                      setConfirmProblem('');
                      if (lock.rule.type === 'daily_limit') {
                        setDurationLock(lock);
                      } else {
                        setConfirmDays(undefined);
                        setConfirmLock(lock);
                      }
                    }}
                  />
                  {!isStrict && (
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={`Remove block: ${lock.title}`}
                      disabled={busy}
                      onClick={async () => {
                        await execute({ type: 'delete_app_lock', id: lock.id });
                      }}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small">
          {kind === 'app'
            ? 'No active app blocks.'
            : 'No active website blocks.'}
        </p>
      )}
      {durationLock && (
        <StrictDurationDialog
          key={durationLock.id}
          lock={durationLock}
          onCancel={() => setDurationLock(null)}
          onContinue={(days) => {
            setConfirmDays(days);
            setConfirmLock(durationLock);
            setDurationLock(null);
          }}
        />
      )}
      {confirmLock && (
        <StrictBlockConfirmDialog
          key={`${confirmLock.id}-${confirmDays ?? 'none'}`}
          lock={confirmLock}
          days={confirmDays}
          buckets={buckets}
          todayMs={todayMs}
          nowMs={nowMs}
          busy={busy}
          problem={confirmProblem}
          onCancel={() => {
            setConfirmLock(null);
            setConfirmDays(undefined);
            setConfirmProblem('');
          }}
          onConfirm={async () => {
            const id = confirmLock.id;
            const ok = await execute(
              confirmDays
                ? { type: 'set_app_lock_strict', id, days: confirmDays }
                : { type: 'set_app_lock_strict', id },
            );
            if (ok) {
              setConfirmLock(null);
              setConfirmDays(undefined);
              setConfirmProblem('');
            } else {
              setConfirmProblem(
                useAppStore.getState().error ||
                  'Could not turn on Strict block.',
              );
            }
          }}
        />
      )}
    </div>
  );
}

const STRICT_DAILY_PRESETS = [7, 14, 21, 28];

/** Daily-limit strict blocks run for a chosen number of days. The
 *  four presets keep the choice simple; after the chosen period the
 *  daily-limit block keeps running and Strict block can be set again. */
function StrictDurationDialog({
  lock,
  onCancel,
  onContinue,
}: {
  lock: AppLock;
  onCancel: () => void;
  onContinue: (days: number) => void;
}) {
  const [days, setDays] = useState(7);
  return (
    <Modal title="Strict block duration" onClose={onCancel}>
      <div className="dialog-stack">
        <p>How long should {lock.title} stay strictly blocked?</p>
        <div
          className="strict-duration-grid"
          role="group"
          aria-label="Strict block duration"
        >
          {STRICT_DAILY_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="strict-duration-option"
              aria-pressed={days === preset}
              onClick={() => setDays(preset)}
            >
              {preset} days
            </button>
          ))}
        </div>
        <div className="row controls" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" onClick={() => onContinue(days)}>
            Block
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Confirm before a lock goes strict: strict cannot be undone, so the
 *  toggle opens this small popup first. The sentence names the exact
 *  time the lock will stay strict — the chosen date for a daily-limit
 *  duration, the remaining time for a timed lock, until midnight for a
 *  daily-limit lock already blocking, or the rest of today once the
 *  daily limit is reached. Cancel changes nothing. */
function StrictBlockConfirmDialog({
  lock,
  days,
  buckets,
  todayMs,
  nowMs,
  busy,
  problem,
  onCancel,
  onConfirm,
}: {
  lock: AppLock;
  days?: number;
  buckets: ScreenTimeBucket[];
  todayMs: number;
  nowMs: number;
  busy: boolean;
  problem: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(5);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const status = appLockStatus(lock, buckets, todayMs, nowMs);
  const strictEndMs = days ? nowMs + days * 86_400_000 : null;
  const duration =
    lock.rule.type === 'timed'
      ? `for the next ${formatAppLockMinutes(lock.rule.ends_at_ms - nowMs)}`
      : strictEndMs
        ? status.enforced
          ? `until ${formatStrictDateTime(strictEndMs)}`
          : `until ${formatStrictDateTime(strictEndMs)}, starting when its daily limit is reached`
        : status.enforced
          ? 'until midnight'
          : 'for the rest of today once the daily limit is reached';
  return (
    <Modal title="Strict block" onClose={onCancel}>
      <div className="dialog-stack">
        <p>
          {lock.title} will be strictly blocked {duration}. This cannot be
          undone.
        </p>
        {problem && (
          <p className="error small" role="alert">
            {problem}
          </p>
        )}
        <div className="row controls" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="secondary"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || secondsLeft > 0}
          >
            {secondsLeft > 0 ? String(secondsLeft) : 'Block'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const STRICT_DAY_PRESETS = [1, 2, 3, 5, 7, 14, 21];

function formatStrictRemaining(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remainingMins = mins % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h left` : `${days}d left`;
  if (hours > 0)
    return remainingMins > 0
      ? `${hours}h ${remainingMins}m left`
      : `${hours}h left`;
  return `${remainingMins}m left`;
}

function formatStrictDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function AdultBlockPanelBody({
  adultBlock,
  nowMs,
  busy,
  execute,
}: {
  adultBlock?: AdultBlock;
  nowMs: number;
  busy: boolean;
  execute: Execute;
}) {
  const [selectedDays, setSelectedDays] = useState(1);

  const guards = useAppStore((s) => s.securityGuards);
  const isEnabled = Boolean(adultBlock?.enabled);
  const isStrict = guards
    ? guards.strict_adult_locked
    : Boolean(adultBlock?.strict);
  const endsAt = adultBlock?.ends_at_ms ?? null;
  const isExpired = endsAt != null && endsAt <= nowMs;
  const isStrictActive = isEnabled && isStrict && !isExpired;

  const activatingUntil = adultBlock?.activating_until_ms ?? null;
  const isActivating = activatingUntil != null && nowMs < activatingUntil;
  const countdownSec = isActivating
    ? Math.max(1, Math.ceil((activatingUntil - nowMs) / 1000))
    : 0;

  const isNormalActive = isEnabled && !isStrict && !isExpired && !isActivating;

  const displayDays =
    endsAt && activatingUntil
      ? Math.max(1, Math.round((endsAt - activatingUntil) / 86_400_000))
      : selectedDays;

  async function handleToggleMain(turnOn: boolean) {
    if (isActivating) {
      await execute({ type: 'cancel_strict_block', target: 'adult' });
    }
    if (turnOn) {
      await execute({
        type: 'set_adult_block',
        enabled: true,
        strict: false,
      });
    } else {
      await execute({
        type: 'set_adult_block',
        enabled: false,
        strict: false,
      });
    }
  }

  return (
    <div className="screen-time-lock-panel">
      {/* 1. Turn on / Turn off Toggle row */}
      <div className="adult-block-toggle-row">
        <div className="adult-block-toggle-meta">
          <strong>Block adult websites</strong>
          <p className="muted small">
            {isStrictActive
              ? 'Strict block is active system-wide across all browsers.'
              : isActivating
                ? 'Strict block is activating system-wide...'
                : isNormalActive
                  ? 'Adult websites blocked system-wide across all browsers.'
                  : 'Turn on to block adult websites across Safari, Chrome, Brave, Comet, Edge, and Arc.'}
          </p>
        </div>
        <Toggle
          label="Block adult websites"
          checked={isStrictActive || isNormalActive || isActivating}
          disabled={busy || isStrictActive}
          onChange={handleToggleMain}
        />
      </div>

      {/* 2. When Strict block is locked and active */}
      {isStrictActive && endsAt && (
        <div className="adult-block-locked-card">
          <div className="screen-time-lock-row">
            <ShieldAlert size={20} aria-hidden="true" />
            <div className="screen-time-lock-row-meta">
              <strong>Adult websites blocked system-wide</strong>
              <span className="screen-time-lock-status muted small">
                <span
                  className="screen-time-lock-tag"
                  style={{
                    borderColor: 'var(--amber, #f59e0b)',
                    color: 'var(--amber, #f59e0b)',
                  }}
                >
                  Strict block
                </span>
                {formatStrictRemaining(endsAt - nowMs)}
              </span>
            </div>
          </div>
          <p className="adult-block-strict-note">
            Strict block is active until{' '}
            <strong>{formatStrictDateTime(endsAt)}</strong> (
            {formatStrictRemaining(endsAt - nowMs)}). It cannot be canceled or
            disabled until expired.
          </p>
        </div>
      )}

      {/* 3. When filtering is turned on (Normal mode or countdown running) */}
      {(isNormalActive || isActivating) && !isStrictActive && (
        <>
          {isActivating ? (
            <div className="adult-block-countdown-card">
              <div className="adult-block-countdown-info">
                <div className="adult-block-countdown-header">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Strict block activating in {countdownSec}s...</span>
                </div>
                <p
                  className="muted small"
                  style={{ fontSize: '11px', margin: '2px 0 0' }}
                >
                  Filters adult websites strictly for {displayDays}{' '}
                  {displayDays === 1 ? 'day' : 'days'}. Turn back off now to
                  cancel.
                </p>
              </div>
              <button
                type="button"
                className="secondary"
                style={{
                  padding: '6px 12px',
                  fontSize: '12px',
                  whiteSpace: 'nowrap',
                }}
                disabled={busy}
                onClick={async () => {
                  await execute({
                    type: 'cancel_strict_block',
                    target: 'adult',
                  });
                }}
              >
                Turn back off
              </button>
            </div>
          ) : (
            <div className="adult-block-strict-section">
              <div className="adult-block-strict-row">
                <div className="adult-block-strict-meta">
                  <span className="screen-time-lock-label">Strict block</span>
                  <p
                    className="muted small"
                    style={{ margin: '2px 0 0', fontSize: '12px' }}
                  >
                    Cannot be undone until the time is over.
                  </p>
                </div>
                <div className="adult-block-strict-controls">
                  <div
                    className="adult-block-compact-chips"
                    role="group"
                    aria-label="Strict duration days"
                  >
                    {STRICT_DAY_PRESETS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={selectedDays === d}
                        onClick={() => setSelectedDays(d)}
                      >
                        {d} {d === 1 ? 'day' : 'days'}
                      </button>
                    ))}
                  </div>
                  <Toggle
                    label="Strict block"
                    checked={false}
                    disabled={busy}
                    onChange={async (checked) => {
                      if (checked) {
                        await execute({
                          type: 'start_strict_block',
                          target: 'adult',
                          days: selectedDays,
                        });
                      }
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

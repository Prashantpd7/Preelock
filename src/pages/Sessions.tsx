import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Clock,
  Hourglass,
  Plus,
  Timer,
} from 'lucide-react';
import { useAppStore } from '../state/store';
import { api, desktop } from '../services/api';
import { setupProblem, splitDomains } from '../services/focusSetup';
import { PageHeading } from '../components/ui';
import {
  defaultActivitySection,
  type ActivitySection,
} from '../services/activitySection';
import { Dropdown } from '../components/Dropdown';
import { NumberInput } from '../components/NumberInput';
import {
  BrowserSetup,
  isBrowserConnected,
  getBrowserDisplayName,
  getCanonicalBrowserKey,
  isSupportedBrowser,
} from '../components/BrowserSetup';
import { Modal } from '../components/SettingsControls';
import { isSafariId } from '../services/browserSupport';
import { SessionConfirmDialog } from '../components/SessionConfirmDialog';
import { StrictSessionStartDialog } from '../components/StrictSessionStartDialog';
import { InstallHelperModal } from '../components/InstallHelperModal';
import { ScheduleConfirmDialog } from '../components/ScheduleConfirmDialog';
import type { ScheduleCreateFields } from '../components/ScheduleConfirmDialog';
import { OneShotConfirmDialog } from '../components/OneShotConfirmDialog';
import { AllowanceForm } from '../components/AllowanceForm';
import { Activity } from './Activity';
import {
  cleanAllowedDomain,
  cleanDomain,
  cleanYouTubeChannel,
  domainInputError,
  normalizeDomainInput,
  normalizeYouTubeChannelInput,
  youTubeChannelInputError,
} from '../services/domains';
import { useFocusSetup } from '../hooks/useFocusSetup';
import {
  defaultFocus,
  sameBrowser,
  type Allowance,
  type AttentionPolicy,
  type FocusConfig,
  type SavedSetup,
} from '../types';
const CAMERA_GUIDE =
  'Choose Allow in the macOS prompt, then click Check camera.';
// Website blocking and YouTube blocking are enforced inside the browser,
// so both need a browser ticked in the session's app list first.
const NO_BROWSER_WARN = 'Select a browser above to use these options.';
const MAX_FOCUS_MINUTES = 240;
export function Sessions() {
  const { data, execute, busy } = useAppStore();
  const [step, setStep] = useState(0),
    [title, setTitle] = useState(''),
    [minutes, setMinutes] = useState(data.preferences.default_minutes);
  const [minutesOverMax, setMinutesOverMax] = useState(false);
  const [minutesWarnKey, setMinutesWarnKey] = useState(0);
  const [focus, setFocus] = useState<FocusConfig>(
    structuredClone(defaultFocus),
  );
  const [workApps, setWorkApps] = useState<string[]>([]),
    [blockSites, setBlockSites] = useState('');
  const [blockSitesError, setBlockSitesError] = useState('');
  const [ytBlocked, setYtBlocked] = useState('');
  const [ytBlockedError, setYtBlockedError] = useState('');
  const [websiteEnabled, setWebsiteEnabled] = useState(false);
  const [websiteSubMode, setWebsiteSubMode] = useState<
    'blocklist' | 'allowlist' | null
  >(null);
  const [ytEnabled, setYtEnabled] = useState(false);
  const [ytBlockChannels, setYtBlockChannels] = useState(false);
  const [ytBlockEntertainment, setYtBlockEntertainment] = useState(false);
  const [ytWatchLater, setYtWatchLater] = useState(false);
  const [ytConnectModalOpen, setYtConnectModalOpen] = useState(false);
  const [connectReturnTarget, setConnectReturnTarget] = useState<
    'session' | 'schedule' | 'oneshot' | null
  >(null);
  const [problem, setProblem] = useState('');
  // Confirmation popup: "Start session" creates the session and starts
  // it immediately; "Cancel" discards the wizard state — nothing is
  // saved, and old sessions can no longer be reused from this page.
  // The wizard can also run in schedule or one-shot mode (opened from
  // the planning cards): same steps, but the final popup collects the
  // timing and creates a schedule / one-shot instead of a session.
  const [wizardMode, setWizardMode] = useState<
    'start' | 'schedule' | 'oneshot'
  >('start');
  const [scheduleConfirmOpen, setScheduleConfirmOpen] = useState(false);
  const [oneShotConfirmOpen, setOneShotConfirmOpen] = useState(false);
  // Activity dropdown selection, owned here so the cards and the
  // dropdown stay in sync. The smart default is applied exactly once,
  // when the snapshot first loads; after that the user's own choice
  // sticks across re-renders and data changes.
  const storeLoading = useAppStore((s) => s.loading);
  const [section, setSection] = useState<ActivitySection | null>(null);
  const [allowanceOpen, setAllowanceOpen] = useState(false);
  const [editingAllowance, setEditingAllowance] = useState<Allowance | null>(
    null,
  );
  const defaultSectionApplied = useRef(false);
  useEffect(() => {
    if (defaultSectionApplied.current || storeLoading) return;
    defaultSectionApplied.current = true;
    setSection(defaultActivitySection(data));
  }, [storeLoading, data]);
  function startNewAllowance() {
    setCreating(false);
    setEditingAllowance(null);
    setAllowanceOpen(true);
  }
  function startEditAllowance(allowance: Allowance) {
    setCreating(false);
    setEditingAllowance(allowance);
    setAllowanceOpen(true);
  }
  function closeAllowanceForm() {
    setAllowanceOpen(false);
    setEditingAllowance(null);
  }
  function startWizard(mode: 'start' | 'schedule' | 'oneshot') {
    closeAllowanceForm();
    setProblem('');
    const initialMinutes = data.preferences.default_minutes;
    const overMax = initialMinutes > MAX_FOCUS_MINUTES;
    setMinutes(initialMinutes);
    setMinutesOverMax(overMax);
    setMinutesWarnKey(overMax ? 1 : 0);
    setWebsiteEnabled(false);
    setWebsiteSubMode(null);
    setBlockSites('');
    setBlockSitesError('');
    setYtEnabled(false);
    setYtBlockChannels(false);
    setYtBlockEntertainment(false);
    setYtBlocked('');
    setYtBlockedError('');
    setYtWatchLater(false);
    setStep(0);
    setMaxStep(0);
    setWizardMode(mode);
    setCreating(true);
  }
  function resetWizard() {
    setTitle('');
    setMinutesOverMax(false);
    setMinutesWarnKey(0);
    setStep(0);
    setMaxStep(0);
    setCreating(false);
    setConfirmOpen(false);
    setStrictConfirmPending(null);
    setYtConnectModalOpen(false);
    setPreSessionConnectModalOpen(false);
    setConnectReturnTarget(null);
    setScheduleConfirmOpen(false);
    setOneShotConfirmOpen(false);
    setWizardMode('start');
    setSafariYtWarn('');
    setProblem('');
  }
  async function confirmStartSession() {
    if (desktop && typeof api.isPrivilegedHelperInstalled === 'function') {
      try {
        const helperInstalled = await api.isPrivilegedHelperInstalled();
        if (!helperInstalled) {
          setConfirmOpen(false);
          setInstallHelperModalOpen(true);
          return;
        }
      } catch (e) {
        console.warn('Helper check failed in confirmStartSession:', e);
      }
    }
    // Show the banner instantly: set the optimistic "starting" session
    // before the backend calls, so the user sees "Active session"
    // the moment they click Start instead of 2–5s later while the
    // backend starts the DNS proxy. Cleared below on success (the
    // backend snapshot then reports the real session) and on failure.
    useAppStore.getState().setStartingSession({ title, minutes });
    const before = new Set(data.sessions.map((s) => s.id));
    const ok = await execute({
      type: 'create_session',
      title,
      minutes,
      allow_pause: !strict,
      focus: selected,
    });
    if (!ok) {
      useAppStore.getState().setStartingSession(null);
      setConfirmOpen(false);
      return;
    }
    const created = useAppStore
      .getState()
      .data.sessions.find((s) => !before.has(s.id));
    resetWizard();
    if (created) {
      const started = await execute({ type: 'start_session', id: created.id });
      if (!started) useAppStore.getState().setStartingSession(null);
    } else {
      useAppStore.getState().setStartingSession(null);
    }
  }

  function openPreSessionConnect(target: 'session' | 'schedule' | 'oneshot') {
    setConnectReturnTarget(target);
    if (target === 'session') setConfirmOpen(false);
    setPreSessionConnectModalOpen(true);
  }
  function closePreSessionConnect() {
    setPreSessionConnectModalOpen(false);
    if (connectReturnTarget === 'session') setConfirmOpen(true);
    setConnectReturnTarget(null);
  }

  async function handleAttemptStart() {
    if (desktop && typeof api.isPrivilegedHelperInstalled === 'function') {
      try {
        const helperInstalled = await api.isPrivilegedHelperInstalled();
        if (!helperInstalled) {
          setConfirmOpen(false);
          setInstallHelperModalOpen(true);
          return;
        }
      } catch (e) {
        console.warn('Helper check failed:', e);
      }
    }
    // Show the review popup directly without interrupting with an automatic
    // browser-connect modal; the user can still connect optionally from the review.
    setConfirmOpen(true);
  }
  // Schedule / one-shot mode: the wizard's FocusConfig is the snapshot,
  // exactly as creating from a template session would copy it.
  async function confirmCreateSchedule(fields: ScheduleCreateFields) {
    const ok = await execute({
      type: 'create_schedule',
      title: fields.title,
      days: fields.days,
      start_time: fields.start_time,
      end_time: fields.end_time,
      focus: selected,
      enabled: fields.enabled,
      lock_changes: fields.lock_changes,
    });
    if (ok) resetWizard();
  }
  async function confirmCreateOneShot(fields: {
    title: string;
    fire_at_ms: number;
  }) {
    const ok = await execute({
      type: 'create_one_shot',
      title: fields.title,
      minutes,
      allow_pause: !strict,
      focus: selected,
      fire_at_ms: fields.fire_at_ms,
    });
    if (ok) resetWizard();
  }
  // One browser per session: shown when the user tries to pick a second.
  const [browserWarn, setBrowserWarn] = useState('');
  // Warnings are transient: each one clears itself about 5 seconds
  // after it appears. A new or different warning restarts the timer.
  useEffect(() => {
    if (!browserWarn) return;
    const timer = setTimeout(() => setBrowserWarn(''), 5000);
    return () => clearTimeout(timer);
  }, [browserWarn]);
  useEffect(() => {
    if (!problem) return;
    const timer = setTimeout(() => setProblem(''), 5000);
    return () => clearTimeout(timer);
  }, [problem]);
  const [safariYtWarn, setSafariYtWarn] = useState('');
  // Shown when Website/YouTube blocking is clicked with no browser picked
  // in the app list above (both options need a browser to work).
  const [noBrowserWarn, setNoBrowserWarn] = useState('');
  useEffect(() => {
    if (!noBrowserWarn) return;
    const timer = setTimeout(() => setNoBrowserWarn(''), 5500);
    return () => clearTimeout(timer);
  }, [noBrowserWarn]);
  useEffect(() => {
    if (!safariYtWarn) return;
    const timer = setTimeout(() => setSafariYtWarn(''), 5500);
    return () => clearTimeout(timer);
  }, [safariYtWarn]);
  useEffect(() => {
    if (!minutesWarnKey) return;
    const timer = setTimeout(() => setMinutesWarnKey(0), 5000);
    return () => clearTimeout(timer);
  }, [minutesWarnKey]);
  const [maxStep, setMaxStep] = useState(0);
  const [creating, setCreating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [strictConfirmPending, setStrictConfirmPending] = useState<
    | { kind: 'start' }
    | { kind: 'schedule'; fields: ScheduleCreateFields }
    | { kind: 'oneshot'; fields: { title: string; fire_at_ms: number } }
    | null
  >(null);
  const [installHelperModalOpen, setInstallHelperModalOpen] = useState(false);
  const [preSessionConnectModalOpen, setPreSessionConnectModalOpen] =
    useState(false);
  function applySavedSetup(preset: SavedSetup) {
    const f = structuredClone(preset.focus);
    // Saved before Manual check-ins was removed: use Apps only instead.
    if (
      f.attention &&
      (f.attention.verification as string) === 'manual_checkpoints'
    )
      f.attention.verification = 'activity_only';
    f.camera = false;
    // Other apps are always blocked now: the wizard no longer offers
    // the choice, and `selected` forces activity_consent on too, so a
    // saved setup can never carry a false value into a session.
    f.activity_consent = true;
    // Same for the distraction grace: the wizard no longer offers the
    // choice, so a saved setup can never carry a different value in.
    if (f.attention) f.attention.grace_seconds = 10;
    setTitle(preset.name);
    setMinutes(preset.minutes);
    const overMax = preset.minutes > MAX_FOCUS_MINUTES;
    setMinutesOverMax(overMax);
    setMinutesWarnKey((k) => (overMax ? k + 1 : 0));
    setFocus(f);
    setWorkApps(f.mode === 'strict' ? f.apps : (f.attention?.work_apps ?? []));
    const savedDomains = f.domains ?? [];
    setBlockSites(savedDomains.join('\n'));
    setBlockSitesError('');
    setYtBlocked((f.youtube_blocked_channels ?? []).join('\n'));
    setYtBlockedError('');
    const hasBlockedChannels = (f.youtube_blocked_channels?.length ?? 0) > 0;
    const hasEntertainment = !!f.youtube_block_entertainment;
    const hasWatchLater = !!f.youtube_allow_watch_later;
    setYtBlockChannels(hasBlockedChannels);
    setYtBlockEntertainment(hasEntertainment);
    setYtWatchLater(hasWatchLater);
    setYtEnabled(hasBlockedChannels || hasEntertainment || hasWatchLater);
    const wb = f.website_blocking ?? 'auto';
    if (wb === 'blocklist' || wb === 'allowlist') {
      setWebsiteEnabled(true);
      setWebsiteSubMode(wb);
    } else if (wb === 'auto' && savedDomains.length > 0) {
      setWebsiteEnabled(true);
      setWebsiteSubMode(f.mode === 'strict' ? 'allowlist' : 'blocklist');
    } else {
      setWebsiteEnabled(false);
      setWebsiteSubMode(null);
    }
    setStep(0);
    setMaxStep(0);
    setProblem('');
    // Saved setups always start a session now, never a schedule.
    setWizardMode('start');
    setCreating(true);
  }
  const attention = focus.attention!;
  // Pomodoro config for the wizard: a session saved before step 7 has
  // none, so fall back to the defaults until the user touches it.
  const pomodoro = focus.pomodoro ?? defaultFocus.pomodoro!;
  const update = (patch: Partial<FocusConfig>) =>
    setFocus((c) => ({ ...c, ...patch }));
  const updatePomodoro = (patch: Partial<typeof pomodoro>) =>
    update({ pomodoro: { ...pomodoro, ...patch } });
  const updateAttention = (patch: Partial<AttentionPolicy>) =>
    setFocus((c) => ({ ...c, attention: { ...c.attention!, ...patch } }));
  const strict = focus.mode === 'strict';
  const chooseWebsiteSubMode = (mode: 'blocklist' | 'allowlist') =>
    setWebsiteSubMode(websiteSubMode === mode ? null : mode);
  const { setup, error, loading, refresh } = useFocusSetup(
    focus.browser_app || undefined,
  );
  const browsers = setup?.browsers ?? [];
  const connectedBrowser = setup?.connected_browsers?.[0];
  const preferredBrowserId =
    connectedBrowser &&
    browsers.some((b) => sameBrowser(b.id, connectedBrowser))
      ? (browsers.find((b) => sameBrowser(b.id, connectedBrowser))?.id ??
        connectedBrowser)
      : browsers[0]?.id || '';
  const targetBrowser = (() => {
    const selected = browsers.find(
      (b) =>
        workApps.some(
          (id) =>
            sameBrowser(b.id, id) ||
            getCanonicalBrowserKey(b.id) === getCanonicalBrowserKey(id),
        ) ||
        (focus.browser_app &&
          (sameBrowser(b.id, focus.browser_app) ||
            getCanonicalBrowserKey(b.id) ===
              getCanonicalBrowserKey(focus.browser_app))),
    );
    if (selected) return selected;
    const workBrowserId = workApps.find(
      (id) =>
        isSupportedBrowser(id) ||
        getCanonicalBrowserKey(id) !== id.toLowerCase(),
    );
    if (workBrowserId) {
      return {
        id: workBrowserId,
        name: getBrowserDisplayName({ id: workBrowserId }),
      };
    }
    if (preferredBrowserId) {
      const pref = browsers.find(
        (b) =>
          sameBrowser(b.id, preferredBrowserId) ||
          getCanonicalBrowserKey(b.id) ===
            getCanonicalBrowserKey(preferredBrowserId),
      );
      if (pref) return pref;
    }
    return browsers[0] ?? null;
  })();
  const targetBrowserId = targetBrowser?.id ?? '';
  const targetBrowserName = targetBrowser
    ? getBrowserDisplayName(targetBrowser)
    : 'browser';
  const isSafariSelected =
    isSafariId(targetBrowserId) ||
    (workApps.some(isSafariId) &&
      !workApps.some((id) => isSupportedBrowser(id) && !isSafariId(id)));
  // A browser counts as chosen only when the user ticked one in the app
  // list above (the browsers are listed there alongside the work apps).
  const selectedWorkBrowser = browsers.some((b) =>
    workApps.some(
      (id) =>
        sameBrowser(b.id, id) ||
        getCanonicalBrowserKey(b.id) === getCanonicalBrowserKey(id),
    ),
  );
  // An applied saved setup keeps its browser in `browser_app` before the
  // app list has been touched, so it counts too: restoring a saved setup
  // must not silently drop the blocking rules it was saved with.
  const savedBrowserChosen =
    !!focus.browser_app &&
    browsers.some(
      (b) =>
        sameBrowser(b.id, focus.browser_app) ||
        getCanonicalBrowserKey(b.id) ===
          getCanonicalBrowserKey(focus.browser_app),
    );
  const browserChosen =
    selectedWorkBrowser ||
    // A ticked app that is a known browser counts even when the reported
    // browser list has not caught up (Safari is a browser everywhere, but
    // is only ever a plain app in the extension-based lists).
    workApps.some((id) => isSupportedBrowser(id)) ||
    savedBrowserChosen;
  // Website blocking and YouTube blocking both need a browser to work,
  // and YouTube blocking is still unavailable on Safari.
  const ytOptionDisabled = !browserChosen || isSafariSelected;
  // While no browser is picked, both options read as off: the rules they
  // would submit are dropped and their sub-options stay hidden, but the
  // user's tick and the typed lists are kept, so picking a browser again
  // brings them back exactly as they were.
  const effectiveWebsiteEnabled = browserChosen ? websiteEnabled : false;
  // Website blocking is unchecked by default; checking it reveals the two
  // mutually-exclusive sub-options ('blocklist' / 'allowlist').
  const blockMode: 'none' | 'blocklist' | 'allowlist' = effectiveWebsiteEnabled
    ? (websiteSubMode ?? 'none')
    : 'none';
  const effectiveYtEnabled = ytOptionDisabled ? false : ytEnabled;
  const isTargetConnected = targetBrowserId
    ? isBrowserConnected(targetBrowserId, setup)
    : false;
  const ytReady = effectiveYtEnabled && isTargetConnected;
  const activeYtBlockChannels = ytReady && ytBlockChannels;
  const activeYtEntertainment = ytReady && ytBlockEntertainment;
  const activeYtWatchLater = ytReady && ytWatchLater;
  const needsBrowser =
    effectiveWebsiteEnabled || ytReady || !focus.general_internet;
  const browserId =
    focus.browser_app ||
    (needsBrowser ? targetBrowserId || preferredBrowserId : '');
  const displayBrowserId =
    browserId || (selectedWorkBrowser ? targetBrowserId : '');
  // "Connected" counts only when the paired extension reports that it
  // lives in the browser picked above. Safari has no extension.
  const isChosenBrowserConnected = (id: string) =>
    !isSafariId(id) &&
    ((setup?.connected_browsers?.some((c) => !id || sameBrowser(id, c)) ??
      false) ||
      (!!setup?.browser.connected &&
        !!setup?.browser.client_browser &&
        (!id || sameBrowser(id, setup.browser.client_browser))));
  const browserConnected = isChosenBrowserConnected(browserId);
  const displayBrowserConnected = isChosenBrowserConnected(displayBrowserId);
  const canOfferBrowserConnect =
    (needsBrowser || selectedWorkBrowser) &&
    !!targetBrowserId &&
    !isSafariId(targetBrowserId) &&
    !isTargetConnected;
  const effectiveBlockMode =
    activeYtWatchLater && blockMode === 'none' ? 'blocklist' : blockMode;
  const computedDomains = (() => {
    const list =
      blockMode !== 'none'
        ? splitDomains(blockSites).flatMap((entry) => {
            const cleaned =
              blockMode === 'allowlist'
                ? cleanAllowedDomain(entry)
                : cleanDomain(entry);
            return cleaned ? [cleaned] : [];
          })
        : [];
    if (activeYtWatchLater) {
      if (effectiveBlockMode === 'blocklist' && !list.includes('youtube.com')) {
        list.push('youtube.com');
      }
    }
    return list;
  })();
  const selected: FocusConfig = {
    ...focus,
    pomodoro,
    // Rewards and Frozen are no longer offered in the wizard: force
    // both off (a saved setup could still carry them enabled).
    reward: { ...defaultFocus.reward!, enabled: false },
    frozen: { ...defaultFocus.frozen!, enabled: false },
    // The "Block all other apps" choice is gone from the wizard: other
    // apps are always blocked, so force consent on (a saved setup
    // could still carry it off).
    activity_consent: true,
    apps: strict ? workApps : focus.apps,
    blocked_folders: [],
    blocked_titles: [],
    browser_app: browserId,
    general_internet: focus.general_internet,
    // Submit the cleaned rules, not the raw text: a pasted URL's port or
    // query is stripped by cleanDomain, and the submit guard above has
    // already rejected entries that clean to nothing.
    domains: computedDomains,
    // YouTube channel and entertainment rules are controlled by the
    // independent YouTube blocking section; Watch Later is controlled by
    // whether Website blocking currently blocks YouTube.
    youtube_blocked_channels: activeYtBlockChannels
      ? splitDomains(ytBlocked).flatMap((entry) => {
          const cleaned = cleanYouTubeChannel(entry);
          return cleaned ? [cleaned] : [];
        })
      : [],
    youtube_allowed_channels: [],
    youtube_study_mode: false,
    youtube_block_entertainment: activeYtEntertainment,
    youtube_allow_watch_later: activeYtWatchLater,
    website_blocking: effectiveBlockMode,
    camera:
      setup?.platform !== 'windows' &&
      attention.verification === 'camera_and_activity',
    attention: {
      ...attention,
      // The "Wait before labeling a distraction" choice is gone from
      // the wizard: always use the old default of 10 seconds (a saved
      // setup could still carry a different value).
      grace_seconds: 10,
      verification:
        setup?.platform === 'windows'
          ? 'activity_only'
          : attention.verification,
      work_apps: workApps,
      work_domains: [],
    },
  };
  const apps =
    setup?.applications.filter(
      (a) =>
        !/(preelock|finder|activitymonitor|systempreferences|explorer\.exe|taskmgr\.exe|systemsettings\.exe)/i.test(
          a.id,
        ),
    ) ?? [];
  // A selected application must always be visible so it can be unchecked,
  // even when application discovery has not listed it yet (a browser that
  // was just opened, or one this machine reports as installed only).
  const knownNames = new Map<string, string>(
    [...(setup?.applications ?? []), ...(setup?.browsers ?? [])].map(
      (a) => [a.id, a.name] as [string, string],
    ),
  );
  const appChoices = [
    ...apps,
    ...workApps
      .filter((id) => !apps.some((a) => a.id === id))
      .map((id) => ({ id, name: knownNames.get(id) ?? id })),
  ];
  async function cameraPermission() {
    try {
      await api.requestCamera();
      const s = await refresh();
      setProblem(s?.camera_permission === 'granted' ? '' : CAMERA_GUIDE);
    } catch (e) {
      setProblem(String(e));
    }
  }
  // Stale problems clear themselves once the underlying issue is fixed.
  let visibleProblem = problem;
  if (problem === CAMERA_GUIDE && setup?.camera_permission === 'granted')
    visibleProblem = '';
  if (problem.includes('extension') && browserConnected) visibleProblem = '';
  // The "pick at least one app" error is stale once the wizard now has
  // a work app or website selected.
  const hasWorkSelection =
    (strict ? selected.apps : (selected.attention?.work_apps ?? [])).length >
      0 ||
    (selected.attention?.work_domains.length ?? 0) > 0 ||
    (strict && selected.domains.length > 0);
  if (
    problem === 'Choose at least one work app or website.' &&
    hasWorkSelection
  )
    visibleProblem = '';
  // Step 3 is only reachable once the app list has a selection: Continue
  // stays disabled on the apps step until then, and the setupProblem
  // guard above still backstops keyboard submits with its own notice.
  const needsWorkApp = step === 1 && !hasWorkSelection;
  return (
    <>
      <PageHeading
        eyebrow=""
        title="Focus Sessions"
        description="Choose a task. Pick your work apps. Start focusing."
      />
      {!creating &&
        !allowanceOpen &&
        !!data.preferences.saved_setups?.length && (
          <div className="saved-setup-picker">
            <h2>Saved setups</h2>
            <div className="row controls">
              {data.preferences.saved_setups.map((p) => (
                <button
                  className="secondary"
                  key={p.id}
                  onClick={() => applySavedSetup(p)}
                >
                  {p.name}
                  <span className="small muted">{p.minutes} min</span>
                </button>
              ))}
            </div>
          </div>
        )}
      {creating ? (
        <>
          <div className="page-back">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setProblem('');
                if (step === 1 && ytEnabled && !isTargetConnected) {
                  setYtEnabled(false);
                }
                if (step === 0) {
                  setCreating(false);
                  setMaxStep(0);
                } else setStep(step - 1);
              }}
            >
              <ArrowLeft size={16} />
              Back
            </button>
          </div>
          <form
            className="panel form-panel simple-session"
            onSubmit={async (e) => {
              e.preventDefault();
              setProblem('');
              if (step === 0) {
                if (minutes > MAX_FOCUS_MINUTES) {
                  setMinutesOverMax(true);
                  setMinutesWarnKey((k) => k + 1);
                  return;
                }
                setStep(1);
                setMaxStep(1);
                return;
              }
              if (effectiveWebsiteEnabled && !websiteSubMode) {
                setProblem(
                  'Choose a website blocking option below, or uncheck Website blocking.',
                );
                return;
              }
              if (
                selected.general_internet &&
                blockMode !== 'none' &&
                !blockSites.trim()
              ) {
                setProblem(
                  'Add at least one website below, or turn off website blocking.',
                );
                return;
              }
              // Guard on the entries actually submitted (split on lines
              // and commas), not just the per-line error: a comma list
              // that the line checker flags is still valid input.
              const badEntry =
                blockMode !== 'none'
                  ? splitDomains(blockSites).find(
                      (entry) => cleanDomain(entry) === null,
                    )
                  : undefined;
              if (badEntry) {
                setProblem(`Invalid website: ${badEntry}`);
                return;
              }
              if (effectiveYtEnabled && !isTargetConnected) {
                setYtEnabled(false);
              } else if (
                ytReady &&
                !ytBlockChannels &&
                !ytBlockEntertainment &&
                !ytWatchLater
              ) {
                setProblem(
                  'Choose a YouTube blocking option below, or uncheck YouTube blocking.',
                );
                return;
              }
              if (activeYtBlockChannels && !ytBlocked.trim()) {
                setProblem(
                  'Add at least one YouTube channel below, or uncheck Block these channels.',
                );
                return;
              }
              // Guards on the channel lists actually submitted.
              const badBlocked = activeYtBlockChannels
                ? splitDomains(ytBlocked).find(
                    (entry) => cleanYouTubeChannel(entry) === null,
                  )
                : undefined;
              if (badBlocked) {
                setProblem(`Invalid YouTube channel: ${badBlocked}`);
                return;
              }
              const issue = setupProblem(selected, setup, step === 2);
              if (issue) {
                setProblem(issue);
                return;
              }
              if (step === 1) {
                setStep(2);
                setMaxStep(2);
                return;
              }
              if (minutes > MAX_FOCUS_MINUTES) {
                setStep(0);
                setMinutesOverMax(true);
                setMinutesWarnKey((k) => k + 1);
                return;
              }
              // The final popup depends on how the wizard was opened:
              // start the session now, or set the timing for a
              // schedule / one-shot built from this setup.
              if (wizardMode === 'schedule') {
                setScheduleConfirmOpen(true);
              } else if (wizardMode === 'oneshot') {
                setOneShotConfirmOpen(true);
              } else {
                // Run the pre-start checks first (browser connect,
                // native blocking). The review popup opens once, at
                // the end, from handleAttemptStart.
                void handleAttemptStart();
              }
            }}
          >
            <div className="wizard-steps" aria-label="Setup progress">
              {['Task', 'Apps & websites', 'Ready'].map((label, i) => (
                <button
                  key={label}
                  type="button"
                  className={step === i ? 'current' : ''}
                  disabled={i > maxStep}
                  onClick={() => {
                    if (step === 0 && i > 0 && minutes > MAX_FOCUS_MINUTES) {
                      setMinutesOverMax(true);
                      setMinutesWarnKey((k) => k + 1);
                      return;
                    }
                    setProblem('');
                    if (
                      step === 1 &&
                      i !== 1 &&
                      ytEnabled &&
                      !isTargetConnected
                    ) {
                      setYtEnabled(false);
                    }
                    setStep(i);
                  }}
                  aria-current={step === i ? 'step' : undefined}
                >
                  {i + 1}. {label}
                </button>
              ))}
            </div>
            {step === 0 && (
              <>
                <h2>What will you work on?</h2>
                <div className="simple-grid">
                  <label className="grow">
                    Task name
                    <input
                      required
                      maxLength={160}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Finish my coding assignment"
                    />
                  </label>
                  <label className="focus-time-field">
                    {minutesWarnKey > 0 && (
                      <span className="focus-time-warn" role="alert">
                        Can&rsquo;t be more than 4 hours (240 min)
                      </span>
                    )}
                    Focus time (minutes)
                    <NumberInput
                      required
                      min={1}
                      value={minutes}
                      aria-invalid={minutesOverMax || undefined}
                      className={
                        minutesOverMax ? 'focus-time-input-error' : undefined
                      }
                      onValueChange={(value) => {
                        if (value === '') {
                          setMinutesOverMax(false);
                          setMinutesWarnKey(0);
                          return;
                        }
                        const next = Number(value);
                        setMinutes(next);
                        if (next > MAX_FOCUS_MINUTES) {
                          setMinutesOverMax(true);
                          setMinutesWarnKey((k) => k + 1);
                        } else {
                          setMinutesOverMax(false);
                          setMinutesWarnKey(0);
                        }
                      }}
                    />
                  </label>
                </div>
                <label>
                  Type of work
                  <Dropdown
                    value={attention.task}
                    onChange={(value) => updateAttention({ task: value })}
                    options={[
                      { value: 'other', label: 'General work' },
                      { value: 'coding', label: 'Coding' },
                      { value: 'reading', label: 'Reading / study' },
                      { value: 'lecture', label: 'Watching a lesson' },
                      { value: 'writing', label: 'Writing' },
                    ]}
                  />
                </label>
                <fieldset>
                  <legend>How should we check your focus?</legend>
                  <div className="choice-grid two">
                    {[
                      [
                        'activity_only',
                        'Apps only',
                        'Count time in your chosen apps and websites.',
                      ],
                      [
                        'camera_and_activity',
                        'Apps + camera',
                        'Also check that you are at your desk.',
                      ],
                    ].map(([value, label, help]) => (
                      <label
                        className={`choice-card ${attention.verification === value ? 'selected' : ''}`}
                        key={value}
                      >
                        <input
                          type="radio"
                          name="verification"
                          value={value}
                          disabled={
                            value === 'camera_and_activity' &&
                            setup?.platform === 'windows'
                          }
                          checked={
                            (setup?.platform === 'windows'
                              ? 'activity_only'
                              : attention.verification) === value
                          }
                          onChange={() =>
                            updateAttention({
                              verification:
                                value as AttentionPolicy['verification'],
                            })
                          }
                        />
                        <span>
                          <strong>{label}</strong>
                          <small>
                            {value === 'camera_and_activity' &&
                            setup?.platform === 'windows'
                              ? 'Not available on Windows.'
                              : help}
                          </small>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset>
                  <legend>How strict should the session be?</legend>
                  <div className="choice-grid two">
                    {[
                      [
                        'standard',
                        'Flexible',
                        'Pause or stop whenever you need.',
                      ],
                      [
                        'strict',
                        'Strict',
                        'Only chosen apps. Finish your target to stop.',
                      ],
                    ].map(([value, label, help]) => (
                      <label
                        key={value}
                        className={`choice-card ${focus.mode === value ? 'selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="mode"
                          checked={focus.mode === value}
                          onChange={() =>
                            update({
                              mode: value as FocusConfig['mode'],
                              apps: [],
                            })
                          }
                        />
                        <span>
                          <strong>{label}</strong>
                          <small>{help}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {strict && (
                  <p className="small muted">
                    Strict sessions cannot be paused or ended early in the app.
                    App blocking hides windows; it is not a device lock.
                  </p>
                )}
              </>
            )}
            {step === 1 && (
              <>
                <div className="section-heading">
                  <h2>Which apps will you use?</h2>
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading}
                    onClick={() => void refresh()}
                  >
                    Refresh apps
                  </button>
                </div>
                <p className="small muted">
                  {strict || focus.activity_consent
                    ? 'Other apps will be hidden.'
                    : 'Time counts in the apps you choose.'}{' '}
                  If an app you want to use is missing, open it on your laptop,
                  then click “Refresh apps.”
                </p>
                <div className="application-picker">
                  {appChoices.map((app) => (
                    <label className="check-label" key={app.id}>
                      <input
                        type="checkbox"
                        checked={workApps.includes(app.id)}
                        onChange={(e) => {
                          const isBrowser = browsers.some(
                            (b) => b.id === app.id,
                          );
                          if (e.target.checked && isBrowser) {
                            // One browser per session: refuse a second one
                            // with a warning instead of silently adding it.
                            const other = workApps.find(
                              (id) =>
                                id !== app.id &&
                                browsers.some((b) => b.id === id),
                            );
                            if (other) {
                              const otherName =
                                browsers.find((b) => b.id === other)?.name ??
                                'another browser';
                              setBrowserWarn(
                                `Only one browser per session. Uncheck ${otherName} to use ${app.name} instead.`,
                              );
                              return;
                            }
                            setBrowserWarn('');
                          }
                          if (!e.target.checked && isBrowser) {
                            setBrowserWarn('');
                          }
                          if (e.target.checked && isSafariId(app.id)) {
                            setYtEnabled(false);
                          }
                          setWorkApps(
                            e.target.checked
                              ? [...workApps, app.id]
                              : workApps.filter((id) => id !== app.id),
                          );
                          if (e.target.checked) {
                            update({
                              apps: focus.apps.filter((id) => id !== app.id),
                            });
                          }
                          if (e.target.checked && isBrowser) {
                            update({ browser_app: app.id });
                          } else if (
                            !e.target.checked &&
                            isBrowser &&
                            focus.browser_app === app.id
                          ) {
                            update({ browser_app: '' });
                          }
                        }}
                      />
                      {app.name}
                    </label>
                  ))}
                  {!appChoices.length && (
                    <p className="muted small">
                      No apps found. Open a work app and refresh.
                    </p>
                  )}
                </div>
                <div className="setup-guide">
                  {browserWarn && (
                    <p role="alert" className="camera-warn">
                      {browserWarn}
                    </p>
                  )}
                  {noBrowserWarn && (
                    <p role="alert" className="camera-warn">
                      {noBrowserWarn}
                    </p>
                  )}

                  <div className="blocking-section">
                    <label
                      className={`blocking-option${
                        browserChosen ? '' : ' disabled-option'
                      }`}
                      style={
                        browserChosen
                          ? undefined
                          : { opacity: 0.5, cursor: 'not-allowed' }
                      }
                      onClick={(e) => {
                        if (browserChosen) return;
                        e.preventDefault();
                        setNoBrowserWarn(NO_BROWSER_WARN);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={effectiveWebsiteEnabled}
                        disabled={!browserChosen}
                        style={
                          browserChosen ? undefined : { pointerEvents: 'none' }
                        }
                        onChange={(e) => setWebsiteEnabled(e.target.checked)}
                      />
                      <strong>Website blocking</strong>
                    </label>
                    {effectiveWebsiteEnabled && (
                      <div className="blocking-suboptions">
                        <label className="blocking-option">
                          <input
                            type="checkbox"
                            checked={websiteSubMode === 'blocklist'}
                            onChange={() => chooseWebsiteSubMode('blocklist')}
                          />
                          <strong>Block distracting websites</strong>
                        </label>
                        {websiteSubMode === 'blocklist' && (
                          <>
                            <textarea
                              rows={3}
                              className="blocking-sites"
                              aria-label="Websites to block"
                              value={blockSites}
                              onChange={(e) => {
                                setBlockSites(e.target.value);
                                setBlockSitesError(
                                  domainInputError(e.target.value),
                                );
                              }}
                              onBlur={() => {
                                const next = normalizeDomainInput(
                                  blockSites,
                                  blockMode === 'allowlist',
                                );
                                setBlockSites(next.text);
                                setBlockSitesError(domainInputError(next.text));
                              }}
                              placeholder={
                                'youtube.com\ninstagram.com\nfacebook.com'
                              }
                            />
                            <p className="small muted">
                              One per line. These websites will be blocked
                              during the session.
                            </p>
                            {blockSitesError && (
                              <p className="error small" role="alert">
                                {blockSitesError}
                              </p>
                            )}
                          </>
                        )}
                        <label className="blocking-option">
                          <input
                            type="checkbox"
                            checked={websiteSubMode === 'allowlist'}
                            onChange={() => chooseWebsiteSubMode('allowlist')}
                          />
                          <strong>Block all websites except these</strong>
                        </label>
                        {websiteSubMode === 'allowlist' && (
                          <>
                            <textarea
                              rows={3}
                              className="blocking-sites"
                              aria-label="Websites to keep open"
                              value={blockSites}
                              onChange={(e) => {
                                setBlockSites(e.target.value);
                                setBlockSitesError(
                                  domainInputError(e.target.value),
                                );
                              }}
                              onBlur={() => {
                                const next = normalizeDomainInput(
                                  blockSites,
                                  blockMode === 'allowlist',
                                );
                                setBlockSites(next.text);
                                setBlockSitesError(domainInputError(next.text));
                              }}
                              placeholder={
                                'github.com\nstackoverflow.com\ndocs.python.org'
                              }
                            />
                            <p className="small muted">
                              One per line. Only these websites stay open — URL
                              paths are ignored.
                            </p>
                            {blockSitesError && (
                              <p className="error small" role="alert">
                                {blockSitesError}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="blocking-section">
                    <div className="yt-blocking-header">
                      <label
                        className={`blocking-option${
                          ytOptionDisabled ? ' disabled-option' : ''
                        }`}
                        style={
                          ytOptionDisabled
                            ? { opacity: 0.5, cursor: 'not-allowed' }
                            : undefined
                        }
                        onClick={(e) => {
                          if (!browserChosen) {
                            e.preventDefault();
                            setNoBrowserWarn(NO_BROWSER_WARN);
                          } else if (isSafariSelected) {
                            e.preventDefault();
                            setSafariYtWarn(
                              'YouTube blocking is not available on Safari yet.',
                            );
                          }
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={effectiveYtEnabled}
                          disabled={ytOptionDisabled}
                          style={
                            ytOptionDisabled
                              ? { pointerEvents: 'none' }
                              : undefined
                          }
                          onChange={(e) => {
                            if (ytOptionDisabled) {
                              return;
                            }
                            setYtEnabled(e.target.checked);
                          }}
                        />
                        <strong>YouTube blocking</strong>
                      </label>
                      {effectiveYtEnabled && !isTargetConnected && (
                        <div className="yt-connect-inline">
                          <span className="small muted">
                            Connect browser to use YouTube blocking feature.
                          </span>
                          <button
                            type="button"
                            className="yt-connect-btn"
                            onClick={() => setYtConnectModalOpen(true)}
                          >
                            Connect
                          </button>
                        </div>
                      )}
                    </div>
                    {safariYtWarn && (
                      <p
                        className="small"
                        role="status"
                        style={{
                          marginTop: '0.35rem',
                          color: '#e0b45c',
                        }}
                      >
                        {safariYtWarn}
                      </p>
                    )}
                    {ytReady && (
                      <div className="blocking-suboptions">
                        <label className="blocking-option">
                          <input
                            type="checkbox"
                            checked={ytBlockChannels}
                            onChange={(e) =>
                              setYtBlockChannels(e.target.checked)
                            }
                          />
                          <strong>Block these channels</strong>
                        </label>
                        {ytBlockChannels && (
                          <>
                            <textarea
                              rows={3}
                              className="blocking-sites"
                              aria-label="Channels to block"
                              value={ytBlocked}
                              onChange={(e) => {
                                setYtBlocked(e.target.value);
                                setYtBlockedError(
                                  youTubeChannelInputError(e.target.value),
                                );
                              }}
                              onBlur={() => {
                                const next =
                                  normalizeYouTubeChannelInput(ytBlocked);
                                setYtBlocked(next.text);
                                setYtBlockedError(
                                  youTubeChannelInputError(next.text),
                                );
                              }}
                              placeholder={'@mkbhd\n@veritasium'}
                            />
                            <p className="small muted">
                              One per line. Videos from these channels will not
                              play.
                            </p>
                            {ytBlockedError && (
                              <p className="error small" role="alert">
                                {ytBlockedError}
                              </p>
                            )}
                          </>
                        )}
                        <label className="blocking-option">
                          <input
                            type="checkbox"
                            checked={ytBlockEntertainment}
                            onChange={(e) =>
                              setYtBlockEntertainment(e.target.checked)
                            }
                          />
                          <strong>Block all entertainment content</strong>
                        </label>
                        {ytBlockEntertainment && (
                          <p className="small muted">
                            Blocks comedy, pranks, vlogs, funny clips, animal
                            vlogs, gaming, music, and Shorts on YouTube.
                          </p>
                        )}
                        <label className="blocking-option">
                          <input
                            type="checkbox"
                            checked={ytWatchLater}
                            onChange={(e) => setYtWatchLater(e.target.checked)}
                          />
                          <strong>Allow Watch Later playlist only</strong>
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
            {step === 2 && (
              <>
                <h2>Ready to focus?</h2>
                <p className="session-summary">
                  {title} · {minutes} min · {strict ? 'Strict' : 'Flexible'}
                </p>
                {setup?.platform !== 'windows' &&
                  attention.verification === 'camera_and_activity' && (
                    <div className="setup-guide camera-status">
                      <div className="setting-row">
                        <strong>Camera</strong>
                        {setup?.camera_permission === 'granted' ? (
                          <span className="status-pill">Ready</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void (async () => {
                                if (setup?.camera_permission === 'denied') {
                                  try {
                                    await api.openSetup('camera_settings');
                                    setProblem(
                                      'Turn on Preelock in System Settings → Privacy & Security → Camera, then come back here.',
                                    );
                                  } catch (e) {
                                    setProblem(String(e));
                                  }
                                } else {
                                  await cameraPermission();
                                }
                              })()
                            }
                          >
                            Allow camera
                          </button>
                        )}
                      </div>
                    </div>
                  )}
              </>
            )}
            {step === 2 && (
              <div className="setup-guide">
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={pomodoro.enabled}
                    onChange={(e) =>
                      updatePomodoro({ enabled: e.target.checked })
                    }
                  />
                  Use Pomodoro focus/break cycles
                </label>
                {pomodoro.enabled && (
                  <>
                    <p className="muted">
                      Focus in timed phases with real breaks in between.
                      Blocking relaxes during breaks, and break time never
                      counts toward your session target.
                    </p>
                    <div className="simple-grid">
                      <label>
                        Focus (minutes)
                        <NumberInput
                          required
                          min={1}
                          max={180}
                          value={pomodoro.focus_minutes}
                          onValueChange={(value) => {
                            if (value !== '') {
                              updatePomodoro({ focus_minutes: Number(value) });
                            }
                          }}
                        />
                      </label>
                      <label>
                        Short break (minutes)
                        <NumberInput
                          required
                          min={1}
                          max={60}
                          value={pomodoro.short_break_minutes}
                          onValueChange={(value) => {
                            if (value !== '') {
                              updatePomodoro({
                                short_break_minutes: Number(value),
                              });
                            }
                          }}
                        />
                      </label>
                      <label>
                        Long break (minutes)
                        <NumberInput
                          required
                          min={1}
                          max={90}
                          value={pomodoro.long_break_minutes}
                          onValueChange={(value) => {
                            if (value !== '') {
                              updatePomodoro({
                                long_break_minutes: Number(value),
                              });
                            }
                          }}
                        />
                      </label>
                      <label>
                        Focus cycles before a long break
                        <NumberInput
                          required
                          min={2}
                          max={8}
                          value={pomodoro.cycles_before_long_break}
                          onValueChange={(value) => {
                            if (value !== '') {
                              updatePomodoro({
                                cycles_before_long_break: Number(value),
                              });
                            }
                          }}
                        />
                      </label>
                    </div>
                  </>
                )}
              </div>
            )}

            {(visibleProblem || error) && (
              <p className="error notice" role="alert">
                {visibleProblem || error}
              </p>
            )}
            {needsWorkApp && (
              <p className="small muted" role="status">
                Select at least one app above to continue.
              </p>
            )}
            <div
              className="row controls"
              style={{ justifyContent: 'flex-end' }}
            >
              <button disabled={busy || !desktop || needsWorkApp}>
                {step === 2 && wizardMode === 'start'
                  ? 'Create session'
                  : 'Continue'}
              </button>
            </div>
          </form>
        </>
      ) : allowanceOpen ? (
        <>
          <div className="page-back">
            <button
              type="button"
              className="secondary"
              onClick={closeAllowanceForm}
            >
              <ArrowLeft size={16} />
              Back
            </button>
          </div>
          <AllowanceForm
            key={editingAllowance?.id ?? 'new'}
            editing={editingAllowance}
            onSaved={() => {
              closeAllowanceForm();
              setSection('allowances');
            }}
            onCancel={closeAllowanceForm}
          />
        </>
      ) : (
        <div className="focus-planning-grid">
          <div className="panel focus-planning-card">
            <span className="planning-card-icon" aria-hidden="true">
              <Timer size={20} />
            </span>
            <div className="section-heading section-start">
              <h2>Start instant focus session</h2>
            </div>
            <p className="small muted section-desc">
              Choose what matters, set your time, and give it your full
              attention.
            </p>
            <div className="row controls">
              <button type="button" onClick={() => startWizard('start')}>
                <Plus size={16} />
                New session
              </button>
            </div>
          </div>
          <div className="panel focus-planning-card">
            <span className="planning-card-icon" aria-hidden="true">
              <CalendarDays size={20} />
            </span>
            <div className="section-heading section-start">
              <h2>Schedules</h2>
            </div>
            <p className="small muted section-desc">
              Automatic blocks on your weekly schedule. Needs open at login to
              run.
            </p>
            <div className="row controls">
              <button type="button" onClick={() => startWizard('schedule')}>
                <Plus size={16} />
                New schedule
              </button>
            </div>
          </div>
          <div className="panel focus-planning-card">
            <span className="planning-card-icon" aria-hidden="true">
              <Clock size={20} />
            </span>
            <div className="section-heading section-start">
              <h2>Start once at</h2>
            </div>
            <p className="small muted section-desc">
              One block at a chosen time.
            </p>
            <div className="row controls">
              <button type="button" onClick={() => startWizard('oneshot')}>
                <Plus size={16} />
                New one-shot
              </button>
            </div>
          </div>
          <div className="panel focus-planning-card">
            <span className="planning-card-icon" aria-hidden="true">
              <Hourglass size={20} />
            </span>
            <div className="section-heading section-start">
              <h2>Allowances</h2>
            </div>
            <p className="small muted section-desc">
              Daily or weekly time allowances. Blocks always lift on reset.
            </p>
            <div className="row controls">
              <button type="button" onClick={startNewAllowance}>
                <Plus size={16} />
                New allowance
              </button>
            </div>
          </div>
        </div>
      )}
      <Activity
        section={section ?? 'sessions'}
        onSectionChange={setSection}
        onNewSchedule={() => startWizard('schedule')}
        onNewOneShot={() => startWizard('oneshot')}
        onNewAllowance={startNewAllowance}
        onEditAllowance={startEditAllowance}
      />
      {confirmOpen && (
        <SessionConfirmDialog
          title={title}
          minutes={minutes}
          strict={strict}
          busy={busy}
          focus={selected}
          appNames={Object.fromEntries(knownNames)}
          browserName={
            browsers.find((b) => sameBrowser(b.id, displayBrowserId))?.name ??
            ''
          }
          browserConnected={displayBrowserConnected}
          cameraPermission={setup?.camera_permission}
          platform={setup?.platform}
          safariWarning={false}
          onConnectBrowser={
            canOfferBrowserConnect
              ? () => openPreSessionConnect('session')
              : undefined
          }
          onStart={() => {
            if (strict) {
              setConfirmOpen(false);
              setStrictConfirmPending({ kind: 'start' });
              return;
            }
            void confirmStartSession();
          }}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
      {strictConfirmPending && (
        <StrictSessionStartDialog
          actionLabel={
            strictConfirmPending.kind === 'start'
              ? 'Start session'
              : 'Schedule session'
          }
          busy={busy}
          onConfirm={() => {
            const pending = strictConfirmPending;
            setStrictConfirmPending(null);
            if (pending.kind === 'start') {
              void confirmStartSession();
            } else if (pending.kind === 'schedule') {
              void confirmCreateSchedule(pending.fields);
            } else {
              void confirmCreateOneShot(pending.fields);
            }
          }}
          onCancel={() => setStrictConfirmPending(null)}
        />
      )}
      {ytConnectModalOpen && (
        <Modal
          title={`Connect ${targetBrowserName} to use YouTube blocking`}
          onClose={() => {
            if (!isTargetConnected) setYtEnabled(false);
            setYtConnectModalOpen(false);
          }}
        >
          <div className="dialog-stack">
            <p className="muted small" style={{ marginBottom: '0.75rem' }}>
              YouTube blocking requires the Preelock extension in{' '}
              {targetBrowserName}. Connect it below to enable YouTube channel
              and entertainment blocking.
            </p>
            <BrowserSetup
              setup={setup}
              refresh={async () => {
                await refresh();
              }}
              browserId={targetBrowserId}
              singleBrowserId={targetBrowserId}
            />
            <div style={{ marginTop: '1rem', textAlign: 'right' }}>
              {isTargetConnected ? (
                <button
                  type="button"
                  onClick={() => {
                    setYtEnabled(true);
                    setYtConnectModalOpen(false);
                  }}
                >
                  Done
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setYtEnabled(false);
                    setYtConnectModalOpen(false);
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
      {scheduleConfirmOpen && (
        <ScheduleConfirmDialog
          title={title}
          minutes={minutes}
          strict={strict}
          busy={busy}
          focus={selected}
          appNames={Object.fromEntries(knownNames)}
          browserName={
            browsers.find((b) => sameBrowser(b.id, displayBrowserId))?.name ??
            ''
          }
          browserConnected={displayBrowserConnected}
          cameraPermission={setup?.camera_permission}
          platform={setup?.platform}
          safariWarning={false}
          onConnectBrowser={
            canOfferBrowserConnect
              ? () => openPreSessionConnect('schedule')
              : undefined
          }
          onCreate={(fields) => {
            if (strict) {
              setScheduleConfirmOpen(false);
              setStrictConfirmPending({ kind: 'schedule', fields });
              return;
            }
            void confirmCreateSchedule(fields);
          }}
          onCancel={() => setScheduleConfirmOpen(false)}
        />
      )}
      {oneShotConfirmOpen && (
        <OneShotConfirmDialog
          title={title}
          minutes={minutes}
          strict={strict}
          busy={busy}
          focus={selected}
          appNames={Object.fromEntries(knownNames)}
          browserName={
            browsers.find((b) => sameBrowser(b.id, displayBrowserId))?.name ??
            ''
          }
          browserConnected={displayBrowserConnected}
          cameraPermission={setup?.camera_permission}
          platform={setup?.platform}
          safariWarning={false}
          onConnectBrowser={
            canOfferBrowserConnect
              ? () => openPreSessionConnect('oneshot')
              : undefined
          }
          onCreate={(fields) => {
            if (strict) {
              setOneShotConfirmOpen(false);
              setStrictConfirmPending({ kind: 'oneshot', fields });
              return;
            }
            void confirmCreateOneShot(fields);
          }}
          onCancel={() => setOneShotConfirmOpen(false)}
        />
      )}
      {preSessionConnectModalOpen && (
        <Modal
          title={`Connect ${targetBrowserName} for a better experience`}
          onClose={closePreSessionConnect}
        >
          <div className="dialog-stack">
            <BrowserSetup
              setup={setup}
              refresh={async () => {
                await refresh();
              }}
              browserId={targetBrowserId}
              singleBrowserId={targetBrowserId}
            />
            <div style={{ marginTop: '1rem', textAlign: 'right' }}>
              {isTargetConnected ? (
                <button type="button" onClick={closePreSessionConnect}>
                  Done
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary"
                  onClick={closePreSessionConnect}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
      <InstallHelperModal
        isOpen={installHelperModalOpen}
        platform={setup?.platform}
        onClose={() => {
          // Top-right cross (X) button closes the modal and keeps the user
          // on the same last page (wizard step) without redirecting or starting.
          setInstallHelperModalOpen(false);
        }}
        onCancel={() => {
          // Cancel Session button cancels starting the session.
          setInstallHelperModalOpen(false);
        }}
        onInstalled={() => {
          // Helper successfully installed: continue to session review/start.
          setInstallHelperModalOpen(false);
          setConfirmOpen(true);
        }}
      />
    </>
  );
}

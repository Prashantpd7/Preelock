import { useEffect, useState, type SyntheticEvent } from 'react';
import { FirstRunPermissions } from '../components/PermissionsGuide';
import { HelperReminderPrompt } from '../components/HelperReminderPrompt';
import { AppNotice } from '../components/AppNotice';
import { ActiveSessionBanner } from '../components/ActiveSessionBanner';
import { BreakBar } from '../components/BreakBar';
import { PreSessionWarning } from '../components/PreSessionWarning';
import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Timer,
  ListTodo,
  ChartNoAxesColumn,
  Clock3,
  Settings,
  X,
  Power,
  ArrowUpCircle,
} from 'lucide-react';
import { useAppStore } from '../state/store';
import { desktop } from '../services/api';
import { useApplication } from '../hooks/useApplication';
import { useUpdater } from '../hooks/useUpdater';
import { liveSession } from '../services/activeSession';
import { UpdatePrompt } from '../components/UpdatePrompt';
import { Dashboard } from '../pages/Dashboard';
import { Sessions } from '../pages/Sessions';
import { Tasks } from '../pages/Tasks';
import { Analytics } from '../pages/Analytics';
import { ScreenTime } from '../pages/ScreenTime';
import { Settings as SettingsPage } from '../pages/Settings';
import logo from '../assets/preelock-logo.png';
const navigation = [
  ['/', 'Dashboard', LayoutDashboard],
  ['/sessions', 'Focus Sessions', Timer],
  ['/tasks', 'Tasks', ListTodo],
  ['/analytics', 'Analytics', ChartNoAxesColumn],
  ['/screen-time', 'Screen Time', Clock3],
  ['/settings', 'Settings', Settings],
] as const;
const pagePaths = [
  '/',
  '/sessions',
  '/tasks',
  '/analytics',
  '/screen-time',
  '/settings',
];
export function AppLayout() {
  useApplication();
  const { pathname, search, key } = useLocation();
  const activePath = pagePaths.includes(pathname) ? pathname : '/';
  const error = useAppStore((s) => s.error);
  const integrityStatus = useAppStore((s) => s.integrityStatus);
  const isEngineDown = useAppStore((s) => s.isEngineDown);
  const restartEngine = useAppStore((s) => s.restartEngine);
  const clearSessionBlocks = useAppStore((s) => s.clearSessionBlocks);
  const cancelStuckSession = useAppStore((s) => s.cancelStuckSession);
  const [restartingEngine, setRestartingEngine] = useState(false);
  const [clearingBlocks, setClearingBlocks] = useState(false);
  const [cancellingSession, setCancellingSession] = useState(false);
  const loading = useAppStore((s) => s.loading);
  const isPaused = useAppStore((s) => Boolean(s.data?.preferences?.paused));
  const preventPoweredOffInteraction = (event: SyntheticEvent) => {
    if (!isPaused) return;
    const target = event.target;
    if (target instanceof Element && target.closest('.power-button')) return;
    // Native inert and pointer-event guards do not stop every accessibility
    // action from dispatching an event to React handlers.
    event.preventDefault();
    event.stopPropagation();
  };
  const sessions = useAppStore((s) => s.data.sessions);
  const hasActiveSession = !isPaused && Boolean(liveSession(sessions));
  const updater = useUpdater(hasActiveSession, !loading);

  const handleRestartEngine = async () => {
    setRestartingEngine(true);
    try {
      await restartEngine();
    } finally {
      setRestartingEngine(false);
    }
  };

  // Engine-free escapes for the trap: the engine-down banner is the only
  // UI guaranteed to be visible while the engine is down, so both buttons
  // live here. They must work with no engine at all (GUI-process
  // operations, no IPC), and clear ONLY the session owner so timed app
  // locks and adult blocking survive.
  const handleClearSessionBlocks = async () => {
    setClearingBlocks(true);
    try {
      await clearSessionBlocks();
    } finally {
      setClearingBlocks(false);
    }
  };

  const handleCancelStuckSession = async () => {
    setCancellingSession(true);
    try {
      await cancelStuckSession();
    } finally {
      setCancellingSession(false);
    }
  };

  const handleTogglePower = () => {
    void useAppStore.getState().togglePower();
  };

  // Pages stay mounted in hidden divs, so the window scroll position
  // otherwise persists across navigation and a newly opened page can
  // land mid-scroll with a heading half-cut at the viewport top.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [activePath]);
  return (
    <div
      className={`app-shell ${isPaused ? 'preelock-powered-off' : ''}`}
      onClickCapture={preventPoweredOffInteraction}
      onContextMenuCapture={preventPoweredOffInteraction}
      onChangeCapture={preventPoweredOffInteraction}
      onDoubleClickCapture={preventPoweredOffInteraction}
      onInputCapture={preventPoweredOffInteraction}
      onKeyDownCapture={preventPoweredOffInteraction}
      onMouseDownCapture={preventPoweredOffInteraction}
      onPointerDownCapture={preventPoweredOffInteraction}
      onPointerUpCapture={preventPoweredOffInteraction}
      onSubmitCapture={preventPoweredOffInteraction}
    >
      <aside
        className="sidebar"
        inert={updater.isAppBlocked && !isPaused ? true : undefined}
      >
        <div className="sidebar-top">
          <NavLink
            to="/"
            className={`brand ${isPaused ? 'is-powered-off-dim' : ''}`}
            inert={isPaused ? true : undefined}
          >
            <img className="brand-icon" src={logo} alt="" />
            Preelock
          </NavLink>
          <nav aria-label="Main navigation">
            {navigation.map(([to, label, Icon]) => {
              const dimItem = isPaused;
              return (
                <NavLink
                  key={to}
                  to={to}
                  end={to === '/'}
                  className={dimItem ? 'is-powered-off-dim' : undefined}
                  inert={dimItem ? true : undefined}
                >
                  <Icon size={18} />
                  <span>{label}</span>
                </NavLink>
              );
            })}
          </nav>
        </div>
        <div className="sidebar-footer">
          {updater.showSidebarButton && updater.pendingUpdate && (
            <button
              type="button"
              className={`sidebar-update-button${isPaused ? ' is-powered-off-dim' : ''}`}
              inert={isPaused ? true : undefined}
              onClick={updater.openFromButton}
            >
              <ArrowUpCircle size={16} aria-hidden="true" />
              <span>Update Preelock v{updater.version}</span>
            </button>
          )}
          <button
            type="button"
            className={`power-button ${isPaused ? 'is-off' : 'is-on'}`}
            onClick={handleTogglePower}
            aria-label={isPaused ? 'Turn Preelock On' : 'Turn Preelock Off'}
            aria-pressed={!isPaused}
          >
            <Power size={18} />
            <span>{isPaused ? 'Preelock Off' : 'Preelock On'}</span>
          </button>
        </div>
      </aside>
      <div
        className={`main-shell${isPaused ? ' is-powered-off-dim' : ''}`}
        inert={updater.isAppBlocked || isPaused ? true : undefined}
      >
        <main>
          <AppNotice />
          {integrityStatus && !integrityStatus.valid && (
            <div
              className="error integrity-warning-banner"
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 16px',
                marginBottom: '16px',
              }}
            >
              <span>{integrityStatus.summary}</span>
            </div>
          )}
          {updater.warningMessage && (
            <div className="notice update-warning-banner" role="status">
              <span>{updater.warningMessage}</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Dismiss update warning"
                onClick={updater.dismissWarning}
              >
                <X size={16} />
              </button>
            </div>
          )}
          <ActiveSessionBanner />
          <BreakBar />
          <PreSessionWarning />
          {!desktop && (
            <div className="notice">
              Browser preview · Launch with <code>npm run desktop</code> to use
              SQLite-backed sessions and tasks.
            </div>
          )}
          {isEngineDown && (
            <div
              className="error background-engine-banner"
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 16px',
                marginBottom: '16px',
              }}
            >
              <span>Background engine unavailable — restart the app</span>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <button
                  type="button"
                  className="secondary"
                  disabled={restartingEngine}
                  onClick={handleRestartEngine}
                >
                  {restartingEngine
                    ? 'Restarting…'
                    : 'Restart background engine'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={cancellingSession || clearingBlocks}
                  onClick={handleCancelStuckSession}
                >
                  {cancellingSession ? 'Cancelling…' : 'Cancel stuck session'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={cancellingSession || clearingBlocks}
                  onClick={handleClearSessionBlocks}
                >
                  {clearingBlocks ? 'Clearing…' : 'Clear session blocks'}
                </button>
              </span>
            </div>
          )}
          {error && !isEngineDown && (
            <div className="error" role="alert">
              <span>{error}</span>
              <button
                className="icon-button"
                aria-label="Dismiss error"
                onClick={() => useAppStore.getState().clearError()}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {loading ? (
            <p role="status">Opening your workspace…</p>
          ) : (
            <>
              <div
                className={isPaused ? 'main-pages-powered-off' : undefined}
                inert={isPaused ? true : undefined}
              >
                <FirstRunPermissions />
                <HelperReminderPrompt />
                <div hidden={activePath !== '/'}>
                  <Dashboard />
                </div>
                <div hidden={activePath !== '/sessions'}>
                  <Sessions />
                </div>
                <div hidden={activePath !== '/tasks'}>
                  <Tasks />
                </div>
                <div hidden={activePath !== '/analytics'}>
                  <Analytics />
                </div>
                <div hidden={activePath !== '/screen-time'}>
                  <ScreenTime />
                </div>
              </div>
              {activePath === '/settings' && (
                <SettingsPage locationSearch={search} navigationKey={key} />
              )}
            </>
          )}
        </main>
      </div>
      <UpdatePrompt
        update={updater.pendingUpdate}
        open={updater.popupOpen}
        mandatory={updater.mandatory}
        hasActiveSession={hasActiveSession}
        confirmActiveSession={updater.confirmActiveSession}
        installing={updater.installing}
        progress={updater.progress}
        installError={updater.installError}
        onDismiss={updater.dismissPopup}
        onFailOpen={updater.failOpenAfterDownloadError}
        onCancelConfirm={updater.cancelActiveConfirm}
        onAction={(active) => void updater.triggerUpdate(active)}
      />
    </div>
  );
}

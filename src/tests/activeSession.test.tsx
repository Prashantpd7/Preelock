import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ActiveSessionBanner } from '../components/ActiveSessionBanner';
import { AppLayout } from '../layouts/AppLayout';
import { useAppStore } from '../state/store';
import { api } from '../services/api';
import {
  browserEnforcement,
  effectiveWebsiteBlocking,
  elapsedMs,
  formatHMS,
  liveSession,
  liveTimeStats,
  pomodoroBreak,
  scheduledEndMs,
  sessionTypeLabel,
  typeOfWorkLabel,
  youtubePolicy,
} from '../services/activeSession';
import {
  defaultFocus,
  type FocusConfig,
  type FocusSetup,
  type Session,
  type Snapshot,
} from '../types';

vi.mock('../services/api', () => ({
  desktop: true,
  emptySnapshot: {
    sessions: [],
    tasks: [],
    schedules: [],
    one_shots: [],
    allowances: [],
    preferences: { theme: 'dark', default_minutes: 25 },
  },
  api: {
    focusSetup: vi.fn(),
    resetPairing: vi.fn(),
    snapshot: vi.fn(),
    execute: vi.fn(),
    cancelErroredSession: vi.fn(),
    openSetup: vi.fn(),
    requestCamera: vi.fn(),
    blockAttempts: vi.fn(),
    appIcon: vi.fn(),
    exportStatistics: vi.fn(),
    deleteStatistics: vi.fn(),
    capabilities: vi.fn(),
    dismissBlockedAppPage: vi.fn(),
  },
}));

const baseSetup: FocusSetup = {
  platform: 'macos',
  native_available: true,
  applications: [{ id: 'com.example.focus-app', name: 'Focus App' }],
  camera_permission: 'granted',
  pairing_token: '',
  browser: {
    available: true,
    connected: false,
    applied_id: '',
    error: '',
    blocks: 0,
    cleanup_pending: false,
    extension_stale: false,
  },
  connected_browsers: [],
  browsers: [{ id: 'com.google.chrome', name: 'Chrome' }],
};

function connectedSetup(): FocusSetup {
  return {
    ...structuredClone(baseSetup),
    browser: {
      ...baseSetup.browser,
      connected: true,
      client_browser: 'com.google.chrome',
    },
    connected_browsers: ['com.google.chrome'],
  };
}

let seq = 0;
function makeSession(
  over: Partial<Session> = {},
  focusOver: Partial<FocusConfig> = {},
): Session {
  seq += 1;
  return {
    id: `s${seq}`,
    title: `Session ${seq}`,
    duration_minutes: 25,
    remaining_ms: 120_000,
    focused_ms: 0,
    allow_pause: true,
    status: 'running',
    started_at: Date.now() - 60_000,
    ended_at: null,
    deadline_ms: null,
    focus: {
      ...structuredClone(defaultFocus),
      ...focusOver,
    },
    ...over,
  };
}

function setData(data: Partial<Snapshot>) {
  useAppStore.setState({
    data: {
      sessions: [],
      tasks: [],
      schedules: [],
      one_shots: [],
      allowances: [],
      preferences: { theme: 'dark', default_minutes: 25 },
      ...data,
    },
    loading: false,
    error: null,
    isEngineDown: false,
    busy: false,
  });
}

beforeEach(() => {
  seq = 0;
  vi.mocked(api.focusSetup).mockResolvedValue(structuredClone(baseSetup));
  vi.mocked(api.blockAttempts).mockResolvedValue([]);
  vi.mocked(api.capabilities).mockResolvedValue([]);
  vi.mocked(api.appIcon).mockResolvedValue(null);
  // AppLayout refreshes from the backend every second; answer
  // with the seeded store data so the seed survives the tick.
  vi.mocked(api.snapshot).mockImplementation(() =>
    Promise.resolve(useAppStore.getState().data),
  );
  setData({});
});

/** The banner contains router Links, so it renders inside a router. */
function renderBanner() {
  return render(
    <MemoryRouter>
      <ActiveSessionBanner />
    </MemoryRouter>,
  );
}

describe('activeSession helpers', () => {
  it('finds the live session and ignores finished ones', () => {
    const running = makeSession({ status: 'running' });
    const done = makeSession({ status: 'completed' });
    expect(liveSession([done, running])?.id).toBe(running.id);
    expect(liveSession([done])).toBeUndefined();
    expect(liveSession([])).toBeUndefined();
  });

  it('labels scheduled sessions and plain Focus Sessions', () => {
    expect(sessionTypeLabel(makeSession({ schedule_id: 'sched-1' }))).toBe(
      'Scheduled session',
    );
    expect(sessionTypeLabel(makeSession({}))).toBe('Focus session');
  });

  it('labels the recorded kind: one-shot, scheduled, and focus', () => {
    expect(sessionTypeLabel(makeSession({ kind: 'one_shot' }))).toBe(
      'One-shot session',
    );
    expect(sessionTypeLabel(makeSession({ kind: 'scheduled' }))).toBe(
      'Scheduled session',
    );
    expect(sessionTypeLabel(makeSession({ kind: 'focus' }))).toBe(
      'Focus session',
    );
    // The kind wins over a stale schedule id (a restarted schedule
    // session becomes a manual session).
    expect(
      sessionTypeLabel(makeSession({ kind: 'focus', schedule_id: 'sched-1' })),
    ).toBe('Focus session');
    // Sessions saved before the kind was recorded fall back to the
    // schedule id; an old one-shot has no marker and stays a focus
    // session.
    expect(sessionTypeLabel(makeSession({ schedule_id: 'sched-1' }))).toBe(
      'Scheduled session',
    );
  });

  it('reads live focus totals from the session and its attention buckets', () => {
    expect(
      liveTimeStats(
        makeSession({
          focused_ms: 300_000,
          attention: {
            state: 'FOCUSED',
            reason: '',
            elapsed_ms: 390_000,
            distracted_ms: 60_000,
            absent_ms: 30_000,
            unknown_ms: 0,
            corrected_ms: 0,
            intervals: [],
          },
        }),
      ),
    ).toEqual({
      focusedMs: 300_000,
      distractedMs: 60_000,
      awayMs: 30_000,
      totalMs: 390_000,
    });
    expect(liveTimeStats(makeSession({ focused_ms: 0 }))).toEqual({
      focusedMs: 0,
      distractedMs: 0,
      awayMs: 0,
      totalMs: 0,
    });
  });

  it('resolves website blocking: auto follows the mode', () => {
    expect(effectiveWebsiteBlocking({ ...defaultFocus, mode: 'strict' })).toBe(
      'allowlist',
    );
    expect(
      effectiveWebsiteBlocking({ ...defaultFocus, mode: 'standard' }),
    ).toBe('blocklist');
    expect(
      effectiveWebsiteBlocking({
        ...defaultFocus,
        website_blocking: 'none',
      }),
    ).toBe('none');
    expect(
      effectiveWebsiteBlocking({
        ...defaultFocus,
        website_blocking: 'allowlist',
      }),
    ).toBe('allowlist');
  });

  it('reads the YouTube policy: study, block, or none', () => {
    expect(
      youtubePolicy({
        ...defaultFocus,
        youtube_study_mode: true,
        youtube_allowed_channels: ['@khanacademy'],
        youtube_allow_watch_later: true,
      }),
    ).toEqual({
      mode: 'study',
      blocked: [],
      allowed: ['@khanacademy'],
      watchLater: true,
    });
    expect(
      youtubePolicy({
        ...defaultFocus,
        youtube_blocked_channels: ['@mkbhd'],
      }),
    ).toMatchObject({ mode: 'block', blocked: ['@mkbhd'] });
    expect(
      youtubePolicy({
        ...defaultFocus,
        youtube_block_entertainment: true,
      }),
    ).toEqual({
      mode: 'none',
      blocked: [],
      allowed: [],
      watchLater: false,
      entertainment: true,
    });
    expect(youtubePolicy(defaultFocus).mode).toBe('none');
  });

  it('reports browser enforcement only when the policy is applied', () => {
    const session = makeSession({ id: 'live-1' });
    const browser = {
      available: true,
      connected: true,
      applied_id: 'live-1',
      error: '',
      blocks: 0,
      cleanup_pending: false,
      extension_stale: false,
    };
    expect(
      browserEnforcement(
        {
          ...session,
          focus: {
            ...session.focus!,
            domains: ['youtube.com'],
          },
        },
        browser,
      ).state,
    ).toBe('enforced');
    expect(
      browserEnforcement(
        {
          ...session,
          focus: {
            ...session.focus!,
            domains: ['youtube.com'],
          },
        },
        { ...browser, applied_id: 'other' },
      ).state,
    ).toBe('connected-not-applied');
    expect(
      browserEnforcement(
        {
          ...session,
          focus: {
            ...session.focus!,
            domains: ['youtube.com'],
          },
        },
        { ...browser, connected: false, applied_id: '' },
      ).state,
    ).toBe('disconnected');
    // A session with no browser need never reports enforcement.
    expect(
      browserEnforcement(
        { ...session, focus: { ...session.focus!, domains: [] } },
        { ...browser, connected: false, applied_id: '' },
      ).state,
    ).toBe('not-needed');
  });

  it('formats HH:MM:SS and derives start/end/elapsed', () => {
    expect(formatHMS(0)).toBe('00:00:00');
    expect(formatHMS(3_661_000)).toBe('01:01:01');
    const session = makeSession({
      duration_minutes: 25,
      started_at: 1_000_000,
    });
    expect(scheduledEndMs(session)).toBe(1_000_000 + 25 * 60_000);
    expect(elapsedMs(session, 1_060_000)).toBe(60_000);
    expect(elapsedMs(makeSession({ started_at: null }), 1_060_000)).toBeNull();
  });

  it('labels the type of work', () => {
    expect(typeOfWorkLabel('coding')).toBe('Coding');
    expect(typeOfWorkLabel('lecture')).toBe('Watching a lesson');
    expect(typeOfWorkLabel('other')).toBe('General work');
  });

  it('reports the live remaining time of a Pomodoro break', () => {
    const shortBreak = makeSession({
      pomodoro: {
        phase: 'short_break',
        phase_remaining_ms: 300_000,
        completed_focus_cycles: 1,
      },
    });
    expect(pomodoroBreak(shortBreak)).toEqual({ remainingMs: 300_000 });
    const longBreak = makeSession({
      pomodoro: {
        phase: 'long_break',
        phase_remaining_ms: 900_000,
        completed_focus_cycles: 4,
      },
    });
    expect(pomodoroBreak(longBreak)).toEqual({ remainingMs: 900_000 });
  });

  it('has no Pomodoro break state during focus or without Pomodoro state', () => {
    const focus = makeSession({
      pomodoro: {
        phase: 'focus',
        phase_remaining_ms: 1_500_000,
        completed_focus_cycles: 0,
      },
    });
    expect(pomodoroBreak(focus)).toBeNull();
    expect(pomodoroBreak(makeSession({}))).toBeNull();
  });
});

describe('ActiveSessionBanner', () => {
  it('shows nothing when no session is live', () => {
    setData({ sessions: [makeSession({ status: 'completed' })] });
    renderBanner();
    expect(
      screen.queryByRole('button', { name: /Active session/ }),
    ).not.toBeInTheDocument();
  });

  it('shows the live session with its timer and description', () => {
    setData({ sessions: [makeSession({ title: 'Deep work' })] });
    renderBanner();
    expect(
      screen.getByRole('button', { name: /Active session: Deep work/ }),
    ).toBeInTheDocument();
    expect(document.querySelector('.active-session-banner')).toHaveClass(
      'clickable',
    );
    expect(screen.getByText('02:00')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Distracting apps and websites stay blocked until this session ends.',
      ),
    ).toBeInTheDocument();
  });

  it('freezes the session timer while Preelock is off and resumes from that value', () => {
    setData({
      sessions: [
        makeSession({
          remaining_ms: 120_000,
          deadline_ms: Date.now() + 60_000,
        }),
      ],
      preferences: { theme: 'dark', default_minutes: 25, paused: true },
    });
    renderBanner();
    // While off, the stored remaining time is shown instead of the deadline
    // projection, so the timer does not keep counting down.
    expect(screen.getByText('02:00')).toBeInTheDocument();
    expect(screen.queryByText('01:00')).not.toBeInTheDocument();
    // Turning Preelock back on re-arms the deadline from the paused value, so
    // the timer resumes where it stopped rather than from the old projection.
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          preferences: { ...s.data.preferences, paused: false },
          sessions: [
            {
              ...s.data.sessions[0],
              deadline_ms: Date.now() + 120_000,
            },
          ],
        },
      }));
    });
    // The clock may tick a moment between setting the deadline and rendering,
    // so accept the paused value's minute rather than the exact second.
    expect(screen.getByText(/^02:0\d$/)).toBeInTheDocument();
  });

  it('dims the banner and makes it non-clickable while Preelock is off', () => {
    setData({
      sessions: [makeSession({ title: 'Deep work' })],
      preferences: { theme: 'dark', default_minutes: 25, paused: true },
    });
    const { container } = renderBanner();
    const banner = container.querySelector('.active-session-banner');
    expect(banner).toHaveClass('is-powered-off-dim');
    expect(banner).not.toHaveClass('clickable');
    expect(banner).toHaveAttribute('inert');
  });

  it('updates the timer when the store refreshes', () => {
    const session = makeSession({ remaining_ms: 120_000 });
    setData({ sessions: [session] });
    renderBanner();
    expect(screen.getByText('02:00')).toBeInTheDocument();
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          sessions: [{ ...session, remaining_ms: 60_000 }],
        },
      }));
    });
    expect(screen.getByText('01:00')).toBeInTheDocument();
    expect(screen.queryByText('02:00')).not.toBeInTheDocument();
  });

  it('reflects paused and preparing states', () => {
    setData({ sessions: [makeSession({ status: 'paused' })] });
    const { unmount } = renderBanner();
    expect(screen.getByText(/· paused/)).toBeInTheDocument();
    unmount();
    setData({ sessions: [makeSession({ status: 'preparing' })] });
    renderBanner();
    expect(screen.getByText(/· waiting for browser/)).toBeInTheDocument();
    expect(
      screen.getByText('Waiting for the browser extension to connect…'),
    ).toBeInTheDocument();
  });

  it('shows the grace countdown for an auto-started session', () => {
    setData({
      sessions: [makeSession({ grace_until_ms: Date.now() + 120_000 })],
    });
    renderBanner();
    expect(screen.getByText(/Starts in \d+s/)).toBeInTheDocument();
    expect(screen.getByText(/· starting soon/)).toBeInTheDocument();
  });

  it('shows a live break timer on the card during a Pomodoro break', () => {
    setData({
      sessions: [
        makeSession({
          pomodoro: {
            phase: 'short_break',
            phase_remaining_ms: 300_000,
            completed_focus_cycles: 1,
          },
        }),
      ],
    });
    renderBanner();
    expect(screen.getByText(/· on break/)).toBeInTheDocument();
    expect(screen.getByText('BREAK TIMER')).toBeInTheDocument();
    expect(screen.getByText('05:00')).toBeInTheDocument();
    // The old long sentence is gone, and the blocked line must not
    // show while everything is unblocked.
    expect(
      screen.queryByText(/everything unblocked until the break ends/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        'Distracting apps and websites stay blocked until this session ends.',
      ),
    ).not.toBeInTheDocument();
  });

  it('counts the break down live as the remaining time shrinks', () => {
    const session = makeSession({
      pomodoro: {
        phase: 'short_break',
        phase_remaining_ms: 300_000,
        completed_focus_cycles: 1,
      },
    });
    setData({ sessions: [session] });
    renderBanner();
    expect(screen.getByText('05:00')).toBeInTheDocument();
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          sessions: [
            {
              ...session,
              pomodoro: {
                phase: 'short_break',
                phase_remaining_ms: 299_000,
                completed_focus_cycles: 1,
              },
            },
          ],
        },
      }));
    });
    expect(screen.getByText('04:59')).toBeInTheDocument();
  });

  it('shows the long break timer, and hides it when focus resumes', () => {
    const session = makeSession(
      {
        pomodoro: {
          phase: 'long_break',
          phase_remaining_ms: 900_000,
          completed_focus_cycles: 4,
        },
      },
      {
        pomodoro: {
          ...defaultFocus.pomodoro!,
          enabled: true,
          long_break_minutes: 15,
        },
      },
    );
    setData({ sessions: [session] });
    renderBanner();
    expect(screen.getByText('BREAK TIMER')).toBeInTheDocument();
    expect(screen.getByText('15:00')).toBeInTheDocument();
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          sessions: [
            {
              ...session,
              pomodoro: {
                phase: 'focus',
                phase_remaining_ms: 1_500_000,
                completed_focus_cycles: 4,
              },
            },
          ],
        },
      }));
    });
    expect(screen.queryByText('BREAK TIMER')).not.toBeInTheDocument();
    expect(screen.queryByText('15:00')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Distracting apps and websites stay blocked until this session ends.',
      ),
    ).toBeInTheDocument();
  });

  it('disappears when the session completes', () => {
    const session = makeSession({});
    setData({ sessions: [session] });
    renderBanner();
    expect(
      screen.getByRole('button', { name: /Active session/ }),
    ).toBeInTheDocument();
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          sessions: [{ ...session, status: 'completed' }],
        },
      }));
    });
    expect(
      screen.queryByRole('button', { name: /Active session/ }),
    ).not.toBeInTheDocument();
  });

  it('never shows a reconnect hint when the browser is disconnected without YouTube blocking', () => {
    setData({
      sessions: [
        makeSession(
          {},
          { domains: ['youtube.com'], browser_app: 'com.google.chrome' },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();
    // Once a session has started, the banner never nags the user to
    // connect the browser for general website blocking.
    expect(
      screen.queryByText(
        'Browser disconnected — apps stay blocked. Reconnect to resume website blocking.',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Connect browser/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Connect browser to use YouTube' }),
    ).not.toBeInTheDocument();
  });

  it('shows Connect browser to use YouTube button on the banner when YouTube blocking is active and browser is disconnected', () => {
    setData({
      sessions: [
        makeSession(
          {},
          {
            domains: ['instagram.com'],
            youtube_allow_watch_later: true,
            browser_app: 'com.google.chrome',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();

    const connectBtn = screen.getByRole('button', {
      name: 'Connect browser to use YouTube',
    });
    expect(connectBtn).toBeInTheDocument();
  });

  it('hides Connect browser to use YouTube button when the browser is connected', () => {
    setData({
      sessions: [
        makeSession(
          {},
          {
            domains: ['instagram.com'],
            youtube_block_entertainment: true,
            browser_app: 'com.google.chrome',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: true },
    });
    renderBanner();

    expect(
      screen.queryByRole('button', {
        name: 'Connect browser to use YouTube',
      }),
    ).not.toBeInTheDocument();
  });

  it('opens connect modal when Connect browser to use YouTube is clicked, and auto-closes on reconnection', async () => {
    const user = userEvent.setup();
    const session = makeSession(
      {},
      {
        domains: ['instagram.com'],
        youtube_blocked_channels: ['@distracting'],
        browser_app: 'com.google.chrome',
      },
    );
    setData({
      sessions: [session],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();

    const connectBtn = screen.getByRole('button', {
      name: 'Connect browser to use YouTube',
    });
    await user.click(connectBtn);

    // Modal opens with title
    expect(
      screen.getByRole('heading', {
        name: 'Connect browser to use YouTube',
      }),
    ).toBeInTheDocument();

    // Browser connects in background
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          browser: { ...baseSetup.browser, connected: true },
        },
      }));
    });

    // Modal closes automatically, connect button is gone
    expect(
      screen.queryByRole('heading', {
        name: 'Connect browser to use YouTube',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Connect browser to use YouTube',
      }),
    ).not.toBeInTheDocument();
  });

  it('shows only Connect extension button (and no error) for scheduled/one-shot Case B when extension disconnected before start', async () => {
    const user = userEvent.setup();
    setData({
      sessions: [
        makeSession(
          {
            kind: 'scheduled',
            schedule_id: 'sched-1',
            allow_pause: false,
            had_connected_extension: true,
          },
          {
            mode: 'strict',
            domains: ['instagram.com'],
            browser_app: 'com.google.chrome',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();

    const connectExtBtn = screen.getByRole('button', {
      name: 'Connect extension',
    });
    expect(connectExtBtn).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Connect browser to use YouTube' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancel session' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Extension acknowledgement not received/),
    ).not.toBeInTheDocument();

    // Clicking Connect extension opens the modal and auto-closes on reconnect
    await user.click(connectExtBtn);
    expect(
      screen.getByRole('heading', { name: 'Connect extension' }),
    ).toBeInTheDocument();

    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          browser: { ...baseSetup.browser, connected: true },
        },
      }));
    });

    expect(
      screen.queryByRole('heading', { name: 'Connect extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Connect extension' }),
    ).not.toBeInTheDocument();
  });

  it('shows Connect extension for one-shot Case B and hides it when extension was not connected at creation', () => {
    setData({
      sessions: [
        makeSession(
          {
            kind: 'one_shot',
            had_connected_extension: true,
          },
          {
            mode: 'strict',
            domains: ['instagram.com'],
            browser_app: 'com.google.chrome',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    const { unmount } = renderBanner();
    expect(
      screen.getByRole('button', { name: 'Connect extension' }),
    ).toBeInTheDocument();
    unmount();

    setData({
      sessions: [
        makeSession(
          {
            kind: 'one_shot',
            had_connected_extension: false,
          },
          {
            mode: 'strict',
            domains: ['instagram.com'],
            browser_app: 'com.google.chrome',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Connect extension' }),
    ).not.toBeInTheDocument();
  });

  it('shows only Connect browser to use YouTube (no error or escape buttons) for one-shot Case A when extension disconnected', () => {
    setData({
      sessions: [
        makeSession(
          {
            kind: 'one_shot',
            had_connected_extension: true,
          },
          {
            mode: 'strict',
            domains: ['instagram.com'],
            youtube_block_entertainment: true,
            browser_app: 'com.google.chrome',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();
    expect(
      screen.getByRole('button', { name: 'Connect browser to use YouTube' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Connect extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancel session' }),
    ).not.toBeInTheDocument();
  });
});

describe('ActiveSessionBanner pause/stop controls', () => {
  /** The store's execute applies the mocked api result, so make the
   *  mock apply pause/resume/end to the seeded store data. */
  function mockExecuteApplies() {
    vi.mocked(api.execute).mockImplementation(async (action) => {
      const data = useAppStore.getState().data;
      if (action.type === 'pause_session') {
        return {
          ...data,
          sessions: data.sessions.map((s) =>
            s.id === action.id ? { ...s, status: 'paused' } : s,
          ),
        };
      }
      if (action.type === 'resume_session') {
        return {
          ...data,
          sessions: data.sessions.map((s) =>
            s.id === action.id ? { ...s, status: 'running' } : s,
          ),
        };
      }
      if (action.type === 'end_session') {
        return {
          ...data,
          sessions: data.sessions.filter((s) => s.id !== action.id),
        };
      }
      return data;
    });
  }

  it('shows Pause and Stop for a flexible running session, and both work', async () => {
    mockExecuteApplies();
    const user = userEvent.setup();
    const session = makeSession({ title: 'Flex work' });
    setData({ sessions: [session] });
    renderBanner();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Resume' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(api.execute).toHaveBeenCalledWith({
      type: 'pause_session',
      id: session.id,
    });
    // Pausing shows the paused state on the banner (and never opens
    // the read-only details popup).
    expect(screen.getByText(/· paused/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pause' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(api.execute).toHaveBeenCalledWith({
      type: 'resume_session',
      id: session.id,
    });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(api.execute).toHaveBeenCalledWith({
      type: 'end_session',
      id: session.id,
    });
    // Stopping ends the session and the banner disappears.
    expect(
      screen.queryByRole('button', { name: /Active session/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows no Pause or Stop for a strict running session', () => {
    setData({
      sessions: [makeSession({ title: 'Strict work' }, { mode: 'strict' })],
    });
    renderBanner();
    expect(
      screen.getByRole('button', { name: /Active session: Strict work/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pause' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Stop' }),
    ).not.toBeInTheDocument();
  });

  it('shows no Pause or Stop for a frozen session', () => {
    setData({
      sessions: [
        makeSession(
          { title: 'Frozen work' },
          {
            frozen: {
              enabled: true,
              allowed_apps: [],
              allowed_websites: [],
            },
          },
        ),
      ],
    });
    renderBanner();
    expect(
      screen.getByRole('button', { name: /Active session: Frozen work/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pause' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Stop' }),
    ).not.toBeInTheDocument();
  });

  it('shows Resume, not Pause, for a paused flexible session', () => {
    setData({
      sessions: [makeSession({ title: 'Paused work', status: 'paused' })],
    });
    renderBanner();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pause' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });

  it('shows no Pause when the session disallows pausing, but still offers Stop', () => {
    setData({
      sessions: [makeSession({ title: 'No-pause work', allow_pause: false })],
    });
    renderBanner();
    expect(
      screen.getByRole('button', { name: /Active session: No-pause work/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pause' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });
});

describe('ActiveSessionDetailsModal', () => {
  async function openModal(session: Session) {
    const user = userEvent.setup();
    setData({ sessions: [session] });
    renderBanner();
    await user.click(screen.getByRole('button', { name: /Active session/ }));
    const dialog = await screen.findByRole('dialog');
    return { user, dialog };
  }

  it('shows the overview: status, times and type — and nothing unselected', async () => {
    const session = makeSession(
      {
        title: 'Deep work',
        duration_minutes: 25,
        remaining_ms: 600_000,
        started_at: 1_700_000_000_000,
      },
      { attention: { ...defaultFocus.attention!, task: 'coding' } },
    );
    await openModal(session);
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('00:10:00')).toBeInTheDocument();
    expect(screen.getByText('Focus session')).toBeInTheDocument();
    expect(screen.getByText('25 minutes')).toBeInTheDocument();
    // Type of work and the live attention state are not shown.
    expect(screen.queryByText('Type of work')).not.toBeInTheDocument();
    expect(screen.queryByText('Coding')).not.toBeInTheDocument();
    expect(screen.queryByText('Right now')).not.toBeInTheDocument();
  });

  it('shows a scheduled session as scheduled', async () => {
    await openModal(makeSession({ schedule_id: 'sched-1' }));
    expect(screen.getByText('Scheduled session')).toBeInTheDocument();
  });

  it('shows a one-shot session as a one-shot session', async () => {
    await openModal(makeSession({ kind: 'one_shot' }));
    expect(screen.getByText('One-shot session')).toBeInTheDocument();
  });

  it('shows a scheduled session by its recorded kind', async () => {
    await openModal(makeSession({ kind: 'scheduled' }));
    expect(screen.getByText('Scheduled session')).toBeInTheDocument();
  });

  it('shows live focus totals while the session runs', async () => {
    const session = makeSession({
      focused_ms: 120_000,
      attention: {
        state: 'FOCUSED',
        reason: '',
        elapsed_ms: 210_000,
        distracted_ms: 60_000,
        absent_ms: 30_000,
        unknown_ms: 0,
        corrected_ms: 0,
        intervals: [],
      },
    });
    await openModal(session);
    expect(screen.getByText('Time so far')).toBeInTheDocument();
    expect(screen.getByText('Focused 02:00')).toBeInTheDocument();
    expect(screen.getByText('Distracted 01:00')).toBeInTheDocument();
    expect(screen.getByText('Away 00:30')).toBeInTheDocument();
    expect(screen.getByText('Total 03:30')).toBeInTheDocument();
    // The popup re-reads the session from the store, so the totals
    // move as the session runs.
    setData({
      sessions: [
        {
          ...session,
          focused_ms: 300_000,
          attention: { ...session.attention!, distracted_ms: 120_000 },
        },
      ],
    });
    expect(await screen.findByText('Focused 05:00')).toBeInTheDocument();
    expect(screen.getByText('Distracted 02:00')).toBeInTheDocument();
    expect(screen.getByText('Total 07:30')).toBeInTheDocument();
  });

  it('omits the live totals when focus checks are off', async () => {
    await openModal(
      makeSession(
        {},
        { attention: { ...defaultFocus.attention!, enabled: false } },
      ),
    );
    expect(screen.queryByText('Time so far')).not.toBeInTheDocument();
    expect(screen.queryByText('Focused')).not.toBeInTheDocument();
  });

  it('lists allowed work apps and blocked folders', async () => {
    vi.mocked(api.focusSetup).mockResolvedValue(connectedSetup());
    await openModal(
      makeSession(
        {},
        {
          apps: ['com.example.focus-app'],
          blocked_folders: ['/Applications/Games'],
          blocked_titles: ['YouTube'],
        },
      ),
    );
    expect(await screen.findByText('Focus App')).toBeInTheDocument();
    expect(screen.getByText('Allowed')).toBeInTheDocument();
    expect(screen.getByText('/Applications/Games')).toBeInTheDocument();
    expect(screen.getByText('YouTube')).toBeInTheDocument();
  });

  it('shows blocklist websites and exceptions', async () => {
    await openModal(
      makeSession(
        {},
        {
          domains: ['youtube.com', 'instagram.com'],
          exceptions: ['github.com'],
        },
      ),
    );
    expect(screen.getByText('Block distracting websites')).toBeInTheDocument();
    expect(screen.getByText('youtube.com')).toBeInTheDocument();
    expect(screen.getByText('instagram.com')).toBeInTheDocument();
    expect(screen.getByText('github.com')).toBeInTheDocument();
  });

  it('shows allowlist websites and the everything-else-blocked note', async () => {
    await openModal(
      makeSession(
        {},
        { website_blocking: 'allowlist', domains: ['github.com'] },
      ),
    );
    expect(
      screen.getByText('Block all websites except these'),
    ).toBeInTheDocument();
    expect(screen.getByText('github.com')).toBeInTheDocument();
    expect(
      screen.getByText('Every other website is blocked.'),
    ).toBeInTheDocument();
  });

  it('omits the website section when website blocking is off', async () => {
    await openModal(makeSession({}, { website_blocking: 'none', domains: [] }));
    expect(screen.queryByText('Website restrictions')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Website blocking is off for this session.'),
    ).not.toBeInTheDocument();
  });

  it('shows YouTube channel blocklist and Watch Later', async () => {
    await openModal(
      makeSession(
        {},
        {
          youtube_blocked_channels: ['@mkbhd'],
          youtube_allow_watch_later: true,
        },
      ),
    );
    expect(
      screen.getByText('These channels and their videos are blocked.'),
    ).toBeInTheDocument();
    expect(screen.getByText('@mkbhd')).toBeInTheDocument();
    expect(
      screen.getByText('Watch Later exception is enabled.'),
    ).toBeInTheDocument();
  });

  it('shows YouTube study mode allowlist', async () => {
    await openModal(
      makeSession(
        {},
        {
          youtube_study_mode: true,
          youtube_allowed_channels: ['@khanacademy'],
          youtube_allow_watch_later: false,
        },
      ),
    );
    expect(
      screen.getByText('Only the listed channels are allowed.'),
    ).toBeInTheDocument();
    expect(screen.getByText('@khanacademy')).toBeInTheDocument();
    // Watch Later is off, so no Watch Later line appears at all.
    expect(
      screen.queryByText('Watch Later exception is enabled.'),
    ).not.toBeInTheDocument();
  });

  it('omits the YouTube section when nothing is configured', async () => {
    await openModal(makeSession({}, {}));
    expect(screen.queryByText('YouTube restrictions')).not.toBeInTheDocument();
    expect(
      screen.queryByText('No YouTube channel restrictions configured.'),
    ).not.toBeInTheDocument();
  });

  it('never shows the browser extension section, even when disconnected', async () => {
    await openModal(
      makeSession(
        {},
        { domains: ['youtube.com'], browser_app: 'com.google.chrome' },
      ),
    );
    expect(screen.queryByText('Browser extension')).not.toBeInTheDocument();
    expect(screen.queryByText('Not connected')).not.toBeInTheDocument();
    expect(screen.queryByText('Not enforced')).not.toBeInTheDocument();
  });

  it('never shows the browser extension section, even when enforced', async () => {
    vi.mocked(api.focusSetup).mockResolvedValue(connectedSetup());
    const session = makeSession(
      { id: 'live-1' },
      { domains: ['youtube.com'], browser_app: 'com.google.chrome' },
    );
    const user = userEvent.setup();
    setData({
      sessions: [session],
      browser: {
        ...baseSetup.browser,
        connected: true,
        applied_id: 'live-1',
        client_browser: 'com.google.chrome',
      },
    });
    renderBanner();
    await user.click(screen.getByRole('button', { name: /Active session/ }));
    await screen.findByRole('dialog');
    expect(screen.queryByText('Browser extension')).not.toBeInTheDocument();
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.queryByText('Enforced')).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        'The extension has applied this session’s website rules in the browser.',
      ),
    ).not.toBeInTheDocument();
  });

  it('shows only what is configured: no optional sections for a bare session', async () => {
    await openModal(
      makeSession(
        {},
        {
          website_blocking: 'none',
          activity_consent: false,
          attention: { ...defaultFocus.attention!, enabled: false },
        },
      ),
    );
    // Overview and apps are always there; everything optional is gone.
    expect(screen.getByText('Session overview')).toBeInTheDocument();
    expect(screen.getByText('Selected apps')).toBeInTheDocument();
    expect(screen.queryByText('Website restrictions')).not.toBeInTheDocument();
    expect(screen.queryByText('YouTube restrictions')).not.toBeInTheDocument();
    expect(screen.queryByText('Other restrictions')).not.toBeInTheDocument();
    expect(screen.queryByText('Browser extension')).not.toBeInTheDocument();
    for (const label of [
      'Focus checks',
      'Camera',
      'Pomodoro',
      'Reward breaks',
      'Frozen',
      'Locks',
    ]) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('Block other apps: On')).not.toBeInTheDocument();
  });

  it('shows Other restrictions rows only for enabled features', async () => {
    await openModal(
      makeSession(
        { lock: { password_hash: 'deadbeef' } },
        {
          camera: true,
          pomodoro: { ...defaultFocus.pomodoro!, enabled: true },
          reward: { ...defaultFocus.reward!, enabled: true },
          frozen: { ...defaultFocus.frozen!, enabled: true },
        },
      ),
    );
    expect(screen.getByText('Other restrictions')).toBeInTheDocument();
    expect(screen.getByText('Focus checks')).toBeInTheDocument();
    expect(screen.getByText('Camera')).toBeInTheDocument();
    expect(screen.getByText('Pomodoro')).toBeInTheDocument();
    expect(screen.getByText('Reward breaks')).toBeInTheDocument();
    expect(screen.getByText('Frozen')).toBeInTheDocument();
    expect(screen.getByText('Locks')).toBeInTheDocument();
    expect(screen.getByText('password')).toBeInTheDocument();
  });

  it('closes with the X button and leaves the session untouched', async () => {
    const session = makeSession({ status: 'running', remaining_ms: 90_000 });
    const { user } = await openModal(session);
    const before = useAppStore.getState().data.sessions[0];
    await user.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const after = useAppStore.getState().data.sessions[0];
    expect(after).toEqual(before);
    expect(after.status).toBe('running');
    expect(after.remaining_ms).toBe(90_000);
    // The banner is still there: closing the popup changed nothing.
    expect(
      screen.getByRole('button', { name: /Active session/ }),
    ).toBeInTheDocument();
  });

  it('closes with Escape and leaves the session untouched', async () => {
    const session = makeSession({ status: 'running' });
    await openModal(session);
    const dialog = screen.getByRole('dialog');
    // jsdom does not turn an Escape keypress into a dialog `cancel`
    // event, so dispatch the event a real browser fires on Escape.
    // The Modal wires it to onClose, exactly like every other modal.
    fireEvent(dialog, new Event('cancel', { bubbles: false }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(useAppStore.getState().data.sessions[0].status).toBe('running');
  });

  it('updates live when the session is paused', async () => {
    const session = makeSession({ status: 'running' });
    await openModal(session);
    expect(screen.getByText('Running')).toBeInTheDocument();
    act(() => {
      useAppStore.setState((s) => ({
        data: {
          ...s.data,
          sessions: [{ ...session, status: 'paused' }],
        },
      }));
    });
    expect(await screen.findByText('Paused')).toBeInTheDocument();
  });
});

describe('AppLayout global banner', () => {
  it('shows the banner on Analytics, not just the Dashboard', () => {
    setData({ sessions: [makeSession({ title: 'Deep work' })] });
    const { unmount } = render(
      <MemoryRouter initialEntries={['/analytics']}>
        <AppLayout />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('button', { name: /Active session: Deep work/ }),
    ).toBeInTheDocument();
    unmount();
  });

  it('shows the banner on Settings too', () => {
    setData({ sessions: [makeSession({ title: 'Deep work' })] });
    const { unmount } = render(
      <MemoryRouter initialEntries={['/settings']}>
        <AppLayout />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('button', { name: /Active session: Deep work/ }),
    ).toBeInTheDocument();
    unmount();
  });

  it('shows no banner anywhere when nothing is live', () => {
    setData({ sessions: [] });
    const { unmount } = render(
      <MemoryRouter initialEntries={['/tasks']}>
        <AppLayout />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole('button', { name: /Active session/ }),
    ).not.toBeInTheDocument();
    unmount();
  });
});

describe('stuck preparing escape buttons', () => {
  const stuckPreparingSession = (
    overrides: Partial<Session> = {},
    focusOverrides: Partial<FocusConfig> = {},
  ) =>
    makeSession(
      {
        status: 'preparing',
        started_at: null,
        deadline_ms: null,
        duration_minutes: 25,
        remaining_ms: 25 * 60_000,
        focused_ms: 0,
        preparing_had_connected_browser: true,
        preparing_error:
          'Extension acknowledgement not received: browser extension disconnected.',
        ...overrides,
      },
      {
        mode: 'strict',
        domains: ['github.com'],
        youtube_block_entertainment: true,
        browser_app: 'com.google.chrome',
        ...focusOverrides,
      },
    );

  it('shows both buttons in preparing with zero elapsed and extension-only error, and keeps them visible continuously', () => {
    vi.useFakeTimers();
    try {
      setData({
        sessions: [stuckPreparingSession()],
        browser: { ...baseSetup.browser, connected: false },
      });
      renderBanner();

      expect(
        screen.getByRole('button', { name: 'Continue without extension' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cancel session' }),
      ).toBeInTheDocument();

      // Stays visible continuously while still stuck at full duration.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(
        screen.getByRole('button', { name: 'Continue without extension' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cancel session' }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows Continue without extension ONLY when extension features exist, extension was connected at start, and problem is extension-only', () => {
    // 1. Not connected when session started -> Cancel only
    setData({
      sessions: [
        stuckPreparingSession({ preparing_had_connected_browser: false }),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    const { unmount } = renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancel session' }),
    ).toBeInTheDocument();
    unmount();

    // 2. Helper / website / browser detection problem -> Cancel only
    setData({
      sessions: [
        stuckPreparingSession({
          preparing_error: 'Helper service unavailable to apply rules.',
        }),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    const r2 = renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancel session' }),
    ).toBeInTheDocument();
    r2.unmount();

    // 3. No extension-dependent features -> Cancel only
    setData({
      sessions: [
        stuckPreparingSession(
          {},
          {
            mode: 'standard',
            domains: [],
            general_internet: true,
            youtube_block_entertainment: false,
            browser_app: '',
          },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancel session' }),
    ).toBeInTheDocument();
  });

  it('never shows escape buttons for clean starts, normal focus waiting, or mid-session extension disconnect', () => {
    // 1. Clean start (running, timer ticking)
    setData({
      sessions: [
        makeSession(
          {
            status: 'running',
            started_at: Date.now(),
            deadline_ms: Date.now() + 60_000,
          },
          { domains: ['github.com'], youtube_block_entertainment: true },
        ),
      ],
      browser: { ...baseSetup.browser, connected: true },
    });
    const r1 = renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancel session' }),
    ).not.toBeInTheDocument();
    r1.unmount();

    // 2. Normal "waiting for focus" (running, attention UNKNOWN, no error)
    setData({
      sessions: [
        makeSession({
          status: 'running',
          started_at: Date.now() - 5000,
          attention: {
            state: 'UNKNOWN',
            reason: 'Open one of your work websites to start the timer.',
            elapsed_ms: 0,
            distracted_ms: 0,
            absent_ms: 0,
            unknown_ms: 5000,
            corrected_ms: 0,
            intervals: [],
          },
        }),
      ],
    });
    const r2 = renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancel session' }),
    ).not.toBeInTheDocument();
    r2.unmount();

    // 3. Mid-session extension disconnect: keeps existing YouTube reconnect flow, no escape buttons
    setData({
      sessions: [
        makeSession(
          { status: 'running', started_at: Date.now() - 10_000 },
          { domains: ['github.com'], youtube_block_entertainment: true },
        ),
      ],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();
    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancel session' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Connect browser to use YouTube' }),
    ).toBeInTheDocument();
  });

  it('disappears within 3-5 seconds once automatic recovery starts the timer', () => {
    vi.useFakeTimers();
    try {
      const stuck = stuckPreparingSession();
      setData({
        sessions: [stuck],
        browser: { ...baseSetup.browser, connected: false },
      });
      renderBanner();
      expect(
        screen.getByRole('button', { name: 'Continue without extension' }),
      ).toBeInTheDocument();

      act(() => {
        useAppStore.setState((s) => ({
          data: {
            ...s.data,
            browser: {
              ...baseSetup.browser,
              connected: true,
              applied_id: stuck.id,
            },
            sessions: [
              {
                ...stuck,
                status: 'running',
                started_at: Date.now(),
                deadline_ms: Date.now() + 25 * 60_000,
                preparing_error: null,
                preparing_since_ms: null,
              },
            ],
          },
        }));
      });
      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(
        screen.queryByRole('button', { name: 'Continue without extension' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Cancel session' }),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('executes continue_without_extension and end_session when clicked', async () => {
    const user = userEvent.setup();
    const stuck = stuckPreparingSession();
    const execute = vi.fn().mockResolvedValue(true);
    setData({
      sessions: [stuck],
      browser: { ...baseSetup.browser, connected: false },
    });
    useAppStore.setState({ execute });
    renderBanner();

    await user.click(
      screen.getByRole('button', { name: 'Continue without extension' }),
    );
    expect(execute).toHaveBeenCalledWith({
      type: 'continue_without_extension',
      id: stuck.id,
    });

    await user.click(screen.getByRole('button', { name: 'Cancel session' }));
    expect(execute).toHaveBeenCalledWith({
      type: 'end_session',
      id: stuck.id,
    });
  });

  it('shows ONLY Cancel session after start when background engine is down and calls cancelErroredSession', async () => {
    const user = userEvent.setup();
    const runningStrict = makeSession(
      {
        status: 'running',
        started_at: Date.now() - 10_000,
        deadline_ms: Date.now() + 20 * 60_000,
      },
      {
        mode: 'strict',
        domains: ['instagram.com'],
        youtube_block_entertainment: true,
        browser_app: 'com.google.chrome',
      },
    );
    const cancelErroredSession = vi.fn().mockResolvedValue(true);
    setData({
      sessions: [runningStrict],
      browser: { ...baseSetup.browser, connected: true },
    });
    useAppStore.setState({ isEngineDown: true, cancelErroredSession });
    renderBanner();

    expect(
      screen.queryByRole('button', { name: 'Continue without extension' }),
    ).not.toBeInTheDocument();
    const cancelBtn = screen.getByRole('button', { name: 'Cancel session' });
    expect(cancelBtn).toBeInTheDocument();

    await user.click(cancelBtn);
    expect(cancelErroredSession).toHaveBeenCalledWith(runningStrict.id);
  });

  it('shows Cancel session when Preparing exceeds 15 seconds even if preparing_error is null', () => {
    const timedOut = stuckPreparingSession({
      preparing_error: null,
      preparing_since_ms: Date.now() - 16_000,
    });
    setData({
      sessions: [timedOut],
      browser: { ...baseSetup.browser, connected: false },
    });
    renderBanner();
    expect(
      screen.getByRole('button', { name: 'Cancel session' }),
    ).toBeInTheDocument();
  });
});

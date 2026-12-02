import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { api, emptySnapshot } from '../services/api';
import { useAppStore } from '../state/store';
import { defaultFocus, type Session } from '../types';

vi.mock('../services/settings', () => ({
  settingsAction: vi.fn().mockResolvedValue({}),
  preferenceDefaults: {
    theme: 'dark',
    default_minutes: 25,
    saved_setups: [],
    reminder_days: [],
  },
}));

vi.mock('../services/api', () => ({
  desktop: true,
  emptySnapshot: {
    sessions: [],
    tasks: [],
    schedules: [],
    preferences: { theme: 'dark', default_minutes: 25 },
  },
  api: {
    snapshot: vi.fn(),
    execute: vi.fn(),
    focusSetup: vi.fn(),
    capabilities: vi.fn(),
    blockAttempts: vi.fn().mockResolvedValue([]),
    isPrivilegedHelperInstalled: vi.fn().mockResolvedValue(true),
  },
}));

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  localStorage.setItem('preelock-permissions-v2', 'seen');
  window.location.hash = '#/sessions';
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  useAppStore.setState({
    data: structuredClone(emptySnapshot),
    loading: false,
    error: null,
    busy: false,
  });
  vi.mocked(api.snapshot).mockResolvedValue(structuredClone(emptySnapshot));
  vi.mocked(api.capabilities).mockResolvedValue([]);
  vi.mocked(api.isPrivilegedHelperInstalled).mockResolvedValue(true);
  vi.mocked(api.focusSetup).mockResolvedValue({
    platform: 'macos',
    native_available: true,
    applications: [{ id: 'com.microsoft.VSCode', name: 'VS Code' }],
    camera_permission: 'not_requested',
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
  });
});

async function reachReview(
  user: ReturnType<typeof userEvent.setup>,
  mode: 'strict' | 'flexible',
  entry: 'New session' | 'New schedule' = 'New session',
) {
  render(<App />);
  await screen.findByRole('heading', { name: 'Focus Sessions' });
  await user.click(screen.getByRole('button', { name: entry }));
  await user.type(screen.getByLabelText('Task name'), 'Deep focus');
  if (mode === 'strict') {
    await user.click(screen.getByRole('radio', { name: /Strict/i }));
  } else {
    await user.click(screen.getByRole('radio', { name: /Flexible/i }));
  }
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.click(screen.getByRole('checkbox', { name: 'VS Code' }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.click(
    screen.getByRole('button', {
      name: entry === 'New schedule' ? 'Continue' : 'Create session',
    }),
  );
  return screen.findByRole('dialog', {
    name: entry === 'New schedule' ? 'Schedule session' : 'Review your session',
  });
}

it('starts a flexible session immediately with no strict warning popup', async () => {
  const user = userEvent.setup();
  const createdSession: Session = {
    id: 'flex-1',
    title: 'Deep focus',
    duration_minutes: 25,
    remaining_ms: 0,
    focused_ms: 0,
    allow_pause: true,
    status: 'ready',
    started_at: null,
    ended_at: null,
    deadline_ms: null,
    focus: defaultFocus,
  };
  vi.mocked(api.execute).mockImplementation(async (action) =>
    action.type === 'create_session'
      ? { ...emptySnapshot, sessions: [createdSession] }
      : emptySnapshot,
  );

  const review = await reachReview(user, 'flexible');
  await user.click(
    within(review).getByRole('button', { name: 'Start session' }),
  );

  expect(
    screen.queryByRole('dialog', { name: 'Strict session' }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(api.execute).toHaveBeenCalledWith({
      type: 'start_session',
      id: 'flex-1',
    }),
  );
});

it('counts down 5-4-3-2-1 on the Start session button, does not auto-start, does not focus X, and starts when clicked', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const user = userEvent.setup();
  const createdSession: Session = {
    id: 'strict-1',
    title: 'Deep focus',
    duration_minutes: 25,
    remaining_ms: 0,
    focused_ms: 0,
    allow_pause: false,
    status: 'ready',
    started_at: null,
    ended_at: null,
    deadline_ms: null,
    focus: { ...defaultFocus, mode: 'strict' },
  };
  vi.mocked(api.execute).mockImplementation(async (action) =>
    action.type === 'create_session'
      ? { ...emptySnapshot, sessions: [createdSession] }
      : emptySnapshot,
  );

  const review = await reachReview(user, 'strict');
  await user.click(
    within(review).getByRole('button', { name: 'Start session' }),
  );

  const warning = await screen.findByRole('dialog', { name: 'Strict session' });
  expect(warning).toHaveTextContent(
    'This is a strict session. You cannot stop it or use the blocked apps and websites until the time is over. This cannot be undone.',
  );

  // Close (X) must NOT be focused on open, and Space must NOT close the dialog.
  const closeBtn = within(warning).getByRole('button', {
    name: 'Close dialog',
  });
  expect(closeBtn).not.toHaveFocus();
  await user.keyboard(' ');
  expect(
    screen.getByRole('dialog', { name: 'Strict session' }),
  ).toBeInTheDocument();

  expect(within(warning).getByRole('button', { name: '5' })).toBeDisabled();
  expect(within(warning).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  for (const label of ['4', '3', '2', '1']) {
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(within(warning).getByRole('button', { name: label })).toBeDisabled();
    expect(api.execute).not.toHaveBeenCalled();
  }

  // After 5 seconds, button becomes enabled as "Start session" and does NOT auto-start.
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const startBtn = within(warning).getByRole('button', {
    name: 'Start session',
  });
  expect(startBtn).toBeEnabled();
  expect(api.execute).not.toHaveBeenCalled();

  await user.click(startBtn);
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: 'Strict session' }),
    ).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(api.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'create_session',
        allow_pause: false,
      }),
    ),
  );
  await waitFor(() =>
    expect(api.execute).toHaveBeenCalledWith({
      type: 'start_session',
      id: 'strict-1',
    }),
  );
});

it('shows Schedule session button with 5-second countdown for a strict schedule', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const user = userEvent.setup();
  vi.mocked(api.execute).mockResolvedValue(emptySnapshot);

  const scheduleModal = await reachReview(user, 'strict', 'New schedule');
  await user.click(
    within(scheduleModal).getByRole('button', { name: 'Create schedule' }),
  );

  const warning = await screen.findByRole('dialog', { name: 'Strict session' });
  expect(within(warning).getByRole('button', { name: '5' })).toBeDisabled();
  for (const label of ['4', '3', '2', '1']) {
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(within(warning).getByRole('button', { name: label })).toBeDisabled();
  }
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const scheduleBtn = within(warning).getByRole('button', {
    name: 'Schedule session',
  });
  expect(scheduleBtn).toBeEnabled();
  expect(api.execute).not.toHaveBeenCalled();

  await user.click(scheduleBtn);
  await waitFor(() =>
    expect(api.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'create_schedule',
        title: 'Deep focus',
      }),
    ),
  );
});

it('cancelling via Cancel or X stops the countdown and restarts from 5 on reopen', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const user = userEvent.setup();
  const review = await reachReview(user, 'strict');
  await user.click(
    within(review).getByRole('button', { name: 'Start session' }),
  );

  const firstWarning = await screen.findByRole('dialog', {
    name: 'Strict session',
  });
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(
    within(firstWarning).getByRole('button', { name: '3' }),
  ).toBeDisabled();

  await user.click(
    within(firstWarning).getByRole('button', { name: 'Cancel' }),
  );
  expect(
    screen.queryByRole('dialog', { name: 'Strict session' }),
  ).not.toBeInTheDocument();
  expect(api.execute).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Create session' }));
  const secondReview = await screen.findByRole('dialog', {
    name: 'Review your session',
  });
  await user.click(
    within(secondReview).getByRole('button', { name: 'Start session' }),
  );
  const secondWarning = await screen.findByRole('dialog', {
    name: 'Strict session',
  });
  expect(
    within(secondWarning).getByRole('button', { name: '5' }),
  ).toBeDisabled();
});

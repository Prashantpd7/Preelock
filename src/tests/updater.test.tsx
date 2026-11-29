import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppLayout } from '../layouts/AppLayout';
import { useAppStore } from '../state/store';
import { api, emptySnapshot } from '../services/api';
import { defaultFocus } from '../types';
import { UPDATE_CHECK_INTERVAL_MS } from '../hooks/useUpdater';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    desktop: true,
    api: {
      ...actual.api,
      snapshot: vi.fn().mockResolvedValue(actual.emptySnapshot),
      capabilities: vi.fn().mockResolvedValue([]),
      checkForUpdate: vi.fn(),
      notifyUpdateAvailable: vi.fn().mockResolvedValue(undefined),
      openStoreUpdate: vi.fn().mockResolvedValue(undefined),
      installAndRelaunchUpdate: vi.fn().mockResolvedValue(undefined),
    },
  };
});

const mocked = vi.mocked(api);

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.snapshot.mockResolvedValue(structuredClone(emptySnapshot));
  mocked.capabilities.mockResolvedValue([]);
  mocked.notifyUpdateAvailable.mockResolvedValue(undefined);
  mocked.openStoreUpdate.mockResolvedValue(undefined);
  mocked.installAndRelaunchUpdate.mockResolvedValue(undefined);
  useAppStore.setState({
    data: structuredClone(emptySnapshot),
    loading: false,
    error: null,
    busy: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('In-app auto-update', () => {
  it('shows nothing when already up to date', async () => {
    mocked.checkForUpdate.mockResolvedValue({
      available: false,
      version: '',
      notes: '',
      pub_date: '',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    expect(
      screen.queryByText(/Update Preelock — version/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Update Preelock v/ }),
    ).not.toBeInTheDocument();
    expect(mocked.notifyUpdateAvailable).not.toHaveBeenCalled();
  });

  it('fails silently with no popup, button, or error when update endpoint is unreachable', async () => {
    mocked.checkForUpdate.mockRejectedValue(new Error('Network offline'));

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    expect(
      screen.queryByText(/Update Preelock — version/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Update Preelock v/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Network offline/)).not.toBeInTheDocument();
    expect(mocked.notifyUpdateAvailable).not.toHaveBeenCalled();
  });

  it('shows popup once per launch, permanent bottom-left button after Later, and notifies at most once per 6h cycle', async () => {
    vi.useFakeTimers();
    mocked.checkForUpdate.mockResolvedValue({
      available: true,
      version: '0.5.22',
      notes: 'Bug fixes and performance improvements.',
      pub_date: '2026-11-29T12:00:00Z',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getByText('Update Preelock — version 0.5.22 is available'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Update and relaunch' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Later' })).toBeInTheDocument();
    expect(mocked.notifyUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(mocked.notifyUpdateAvailable).toHaveBeenCalledWith('0.5.22');

    // Dismissing shows the permanent bottom-left button.
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(
      screen.queryByText('Update Preelock — version 0.5.22 is available'),
    ).not.toBeInTheDocument();
    const sidebarBtn = screen.getByRole('button', {
      name: 'Update Preelock v0.5.22',
    });
    expect(sidebarBtn).toBeInTheDocument();

    // Advancing 6 hours runs a second check: popup stays dismissed, notification fires once for the new cycle.
    await act(async () => {
      vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocked.checkForUpdate).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText('Update Preelock — version 0.5.22 is available'),
    ).not.toBeInTheDocument();
    expect(mocked.notifyUpdateAvailable).toHaveBeenCalledTimes(2);

    // Clicking the sidebar button reopens the popup and clicking Update installs.
    fireEvent.click(sidebarBtn);
    expect(
      screen.getByText('Update Preelock — version 0.5.22 is available'),
    ).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Update and relaunch' }),
      );
    });
    expect(mocked.installAndRelaunchUpdate).toHaveBeenCalledTimes(1);
  });

  it('warns before restarting when a focus session is active', async () => {
    const activeSnapshot = {
      ...structuredClone(emptySnapshot),
      sessions: [
        {
          id: 'active-1',
          title: 'Deep work',
          duration_minutes: 25,
          remaining_ms: 1_200_000,
          focused_ms: 300_000,
          allow_pause: false,
          status: 'running' as const,
          started_at: Date.now() - 300_000,
          ended_at: null,
          deadline_ms: null,
          focus: defaultFocus,
        },
      ],
    };
    mocked.snapshot.mockResolvedValue(activeSnapshot);
    useAppStore.setState({ data: activeSnapshot });
    mocked.checkForUpdate.mockResolvedValue({
      available: true,
      version: '0.5.22',
      notes: '',
      pub_date: '',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    fireEvent.click(
      screen.getByRole('button', { name: 'Update and relaunch' }),
    );
    expect(
      screen.getByText(
        'You have an active session. Updating will restart Preelock — your session and blocks will resume after restart.',
      ),
    ).toBeInTheDocument();
    expect(mocked.installAndRelaunchUpdate).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Update and relaunch' }),
      );
    });
    expect(mocked.installAndRelaunchUpdate).toHaveBeenCalledTimes(1);
  });

  it('never self-updates on Microsoft Store builds and opens the Store listing instead', async () => {
    mocked.checkForUpdate.mockResolvedValue({
      available: true,
      version: '0.5.22',
      notes: '',
      pub_date: '',
      channel: 'microsoft_store',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    const storeBtn = screen.getByRole('button', {
      name: 'Update in Microsoft Store',
    });
    expect(storeBtn).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(storeBtn);
    });
    expect(mocked.openStoreUpdate).toHaveBeenCalledTimes(1);
    expect(mocked.installAndRelaunchUpdate).not.toHaveBeenCalled();
  });
});

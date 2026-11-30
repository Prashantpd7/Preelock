import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
      required: false,
      check_failed: false,
      version: '',
      notes: '',
      pub_date: '',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    expect(
      screen.queryByText(/Update Preelock — version/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Update required — Preelock version/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Update Preelock v/ }),
    ).not.toBeInTheDocument();
    expect(container.querySelector('.main-shell')).not.toHaveAttribute('inert');
    expect(mocked.notifyUpdateAvailable).not.toHaveBeenCalled();
  });

  it('fails open with a warning when updates.json is unreachable', async () => {
    mocked.checkForUpdate.mockResolvedValue({
      available: false,
      required: false,
      check_failed: true,
      version: '',
      notes: '',
      pub_date: '',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    expect(
      screen.queryByText(/Update required — Preelock version/),
    ).not.toBeInTheDocument();
    expect(container.querySelector('.main-shell')).not.toHaveAttribute('inert');
    expect(container.querySelector('.sidebar')).not.toHaveAttribute('inert');
    expect(
      screen.getByText(
        /Could not check for updates — update server is unreachable/,
      ),
    ).toBeInTheDocument();
    expect(mocked.notifyUpdateAvailable).not.toHaveBeenCalled();
  });

  it('fails open with a warning when checkForUpdate rejects', async () => {
    mocked.checkForUpdate.mockRejectedValue(new Error('Network offline'));

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    expect(container.querySelector('.main-shell')).not.toHaveAttribute('inert');
    expect(
      screen.getByText(
        /Could not check for updates — update server is unreachable/,
      ),
    ).toBeInTheDocument();
  });

  it('enforces mandatory blocking update for direct installs with no Later or close button', async () => {
    mocked.checkForUpdate.mockResolvedValue({
      available: true,
      required: false,
      check_failed: false,
      version: '0.5.22',
      notes: 'Bug fixes and performance improvements.',
      pub_date: '2026-11-29T12:00:00Z',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    const dialog = container.querySelector<HTMLDialogElement>(
      'dialog.update-dialog',
    )!;
    expect(dialog).not.toBeNull();
    expect(
      screen.getByText(
        'Update required — Preelock version 0.5.22 must be installed to continue',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: 'Update' }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Later' }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Close dialog' }),
    ).not.toBeInTheDocument();
    expect(container.querySelector('.main-shell')).toHaveAttribute('inert');
    expect(container.querySelector('.sidebar')).toHaveAttribute('inert');

    // Escape cannot dismiss the mandatory dialog.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(
      screen.getByText(
        'Update required — Preelock version 0.5.22 must be installed to continue',
      ),
    ).toBeInTheDocument();

    expect(mocked.notifyUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(mocked.notifyUpdateAvailable).toHaveBeenCalledWith('0.5.22');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    });
    expect(mocked.installAndRelaunchUpdate).toHaveBeenCalledTimes(1);
  });

  it('fails open with warning if direct update download fails', async () => {
    mocked.checkForUpdate.mockResolvedValue({
      available: true,
      required: true,
      check_failed: false,
      version: '0.5.22',
      notes: '',
      pub_date: '2026-11-29T12:00:00Z',
      channel: 'direct',
      store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
    });
    mocked.installAndRelaunchUpdate.mockRejectedValue(
      new Error('Download timed out'),
    );

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    await flushMicrotasks();

    expect(
      screen.queryByRole('button', { name: 'Continue for now' }),
    ).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    });

    expect(screen.getByText('Download timed out')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Retry update' }),
    ).toBeInTheDocument();
    const continueBtn = screen.getByRole('button', {
      name: 'Continue for now',
    });
    fireEvent.click(continueBtn);

    expect(container.querySelector('.main-shell')).not.toHaveAttribute('inert');
    expect(
      screen.getByText(/Update v0\.5\.22 failed to download/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Update Preelock v0.5.22' }),
    ).toBeInTheDocument();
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
      required: true,
      check_failed: false,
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

    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(
      screen.getByText(
        'You have an active session. Updating will restart Preelock — your session and blocks will resume after restart.',
      ),
    ).toBeInTheDocument();
    expect(mocked.installAndRelaunchUpdate).not.toHaveBeenCalled();

    // Cancelling confirmation returns to the mandatory dialog without dismissing it.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('button', { name: 'Later' }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Update and relaunch' }),
      );
    });
    expect(mocked.installAndRelaunchUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps optional Store update non-blocking when required is false and enforces mandatory Store update once required flips to true', async () => {
    vi.useFakeTimers();
    mocked.checkForUpdate
      .mockResolvedValueOnce({
        available: true,
        required: false,
        check_failed: false,
        version: '0.5.22',
        notes: '',
        pub_date: '2026-11-29T12:00:00Z',
        channel: 'microsoft_store',
        store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
      })
      .mockResolvedValueOnce({
        available: true,
        required: true,
        check_failed: false,
        version: '0.5.22',
        notes: '',
        pub_date: '2026-11-29T12:00:00Z',
        channel: 'microsoft_store',
        store_url: 'ms-windows-store://pdp/?ProductId=9MSZQ1BG05P6',
      });

    const { container } = render(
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

    // Optional while required=false: Later is available and main app is not blocked.
    expect(
      screen.getByText('Update Preelock — version 0.5.22 is available'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Later' })).toBeInTheDocument();
    expect(container.querySelector('.main-shell')).not.toHaveAttribute('inert');

    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(
      screen.getByRole('button', { name: 'Update Preelock v0.5.22' }),
    ).toBeInTheDocument();

    // After 6h check returns required=true, mandatory block engages immediately.
    await act(async () => {
      vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      screen.getByText(
        'Update required — Preelock version 0.5.22 must be installed to continue',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Later' }),
    ).not.toBeInTheDocument();
    expect(container.querySelector('.main-shell')).toHaveAttribute('inert');

    const storeBtn = screen.getByRole('button', {
      name: 'Update in Microsoft Store',
    });
    await act(async () => {
      fireEvent.click(storeBtn);
    });
    expect(mocked.openStoreUpdate).toHaveBeenCalledTimes(1);
    expect(mocked.installAndRelaunchUpdate).not.toHaveBeenCalled();
  });
});

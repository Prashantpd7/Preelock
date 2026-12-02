import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppLayout } from '../layouts/AppLayout';
import { useAppStore } from '../state/store';
import { api, emptySnapshot } from '../services/api';

beforeEach(() => {
  useAppStore.setState({
    data: structuredClone(emptySnapshot),
    loading: false,
    error: null,
    busy: false,
  });
});

describe('AppLayout navigation', () => {
  it('has no Activity nav item', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(nav).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Activity' }),
    ).not.toBeInTheDocument();
    // The remaining items are untouched.
    for (const label of [
      'Dashboard',
      'Focus Sessions',
      'Tasks',
      'Analytics',
      'Screen Time',
      'Settings',
    ]) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
    unmount();
  });

  it('renders the power button in the sidebar and toggles power on click', async () => {
    const togglePower = vi.fn().mockResolvedValue(true);
    useAppStore.setState({ togglePower });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );

    const button = screen.getByRole('button', { name: 'Turn Preelock Off' });
    expect(button).toBeInTheDocument();
    expect(button).toHaveClass('is-on');
    expect(screen.getByText('Preelock On')).toBeInTheDocument();

    button.click();
    await waitFor(() => {
      expect(togglePower).toHaveBeenCalledTimes(1);
    });
    unmount();
  });

  it('applies dimmed and inert state to non-Settings views while keeping Settings and escape banners accessible when powered off', () => {
    useAppStore.setState({
      isEngineDown: true,
      data: {
        ...structuredClone(emptySnapshot),
        preferences: {
          theme: 'dark',
          default_minutes: 25,
          paused: true,
        },
      },
    });

    const { container, unmount } = render(
      <MemoryRouter initialEntries={['/settings']}>
        <AppLayout />
      </MemoryRouter>,
    );

    const shell = container.querySelector('.app-shell');
    expect(shell).toHaveClass('preelock-powered-off');

    const button = screen.getByRole('button', { name: 'Turn Preelock On' });
    expect(button).toBeInTheDocument();
    expect(button).toHaveClass('is-off');
    expect(screen.getByText('Preelock Off')).toBeInTheDocument();

    const dashboardLink = screen.getByRole('link', { name: 'Dashboard' });
    const settingsLink = screen.getByRole('link', { name: 'Settings' });
    const mainPages = container.querySelector('.main-pages-powered-off');
    const mainShell = container.querySelector('.main-shell');
    const engineBanner = container.querySelector('.background-engine-banner');

    expect(dashboardLink).toHaveAttribute('inert');
    expect(settingsLink).not.toHaveAttribute('inert');
    expect(mainPages).toHaveAttribute('inert');
    expect(mainShell).not.toHaveAttribute('inert');
    expect(engineBanner).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancel stuck session' }),
    ).not.toBeDisabled();

    unmount();
  });

  it('offers engine-free session-only escapes on the engine-down banner', async () => {
    const clearSessionBlocks = vi.fn().mockResolvedValue(true);
    const cancelStuckSession = vi.fn().mockResolvedValue(true);
    // While the engine is down, every snapshot poll fails with a timeout:
    // reproduce that so the banner stays up for the duration of the test
    // (a success would clear isEngineDown mid-run, which is real behaviour
    // the other test in engineDown.test.ts already covers).
    vi.spyOn(api, 'snapshot').mockRejectedValue(
      new Error('Snapshot timed out after 10s'),
    );
    useAppStore.setState({
      isEngineDown: true,
      clearSessionBlocks,
      cancelStuckSession,
    });
    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    const clearButton = screen.getByRole('button', {
      name: 'Clear session blocks',
    });
    const cancelButton = screen.getByRole('button', {
      name: 'Cancel stuck session',
    });
    expect(clearButton).toBeInTheDocument();
    expect(cancelButton).toBeInTheDocument();
    // The two escapes disable each other while one is in flight, so drive
    // them one at a time.
    fireEvent.click(cancelButton);
    await waitFor(() => {
      expect(cancelStuckSession).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(clearButton);
    await waitFor(() => {
      expect(clearSessionBlocks).toHaveBeenCalledTimes(1);
    });
    unmount();
  });
});

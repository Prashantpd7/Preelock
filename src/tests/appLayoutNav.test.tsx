import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppLayout } from '../layouts/AppLayout';
import { Modal } from '../components/SettingsControls';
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
  it('closes and disables open dialogs while powered off', async () => {
    const snapshot = structuredClone(emptySnapshot);
    useAppStore.setState({ data: snapshot });
    const { container, unmount } = render(
      <Modal title="Update available">Update details</Modal>,
    );
    const dialog = container.querySelector('dialog');
    await waitFor(() => expect(dialog).toHaveAttribute('open'));

    useAppStore.setState({
      data: {
        ...snapshot,
        preferences: { ...snapshot.preferences, paused: true },
      },
    });

    await waitFor(() => {
      expect(dialog).not.toHaveAttribute('open');
      expect(dialog).toHaveAttribute('inert');
    });
    unmount();
  });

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

  it('enables every nav item including Settings when powered on', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppLayout />
      </MemoryRouter>,
    );
    for (const label of [
      'Dashboard',
      'Focus Sessions',
      'Tasks',
      'Analytics',
      'Screen Time',
      'Settings',
    ]) {
      const link = screen.getByRole('link', { name: label });
      expect(link).not.toHaveAttribute('inert');
      expect(link).not.toHaveClass('is-powered-off-dim');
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

  it('dims and disables every nav item including Settings while keeping the power button and escape banners accessible when powered off', () => {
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
    for (const label of [
      'Focus Sessions',
      'Tasks',
      'Analytics',
      'Screen Time',
    ]) {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute(
        'inert',
      );
    }
    // Settings is powered off like every other destination, and is dimmed
    // and non-clickable exactly the way the rest of the sidebar is.
    expect(settingsLink).toHaveAttribute('inert');
    expect(settingsLink).toHaveClass('is-powered-off-dim');
    // The power button is the only sidebar control that stays live.
    expect(button).not.toHaveAttribute('inert');
    expect(mainPages).toHaveAttribute('inert');
    expect(mainShell).toHaveAttribute('inert');
    expect(mainShell).toHaveClass('is-powered-off-dim');
    expect(mainShell?.querySelectorAll('button').length).toBeGreaterThan(0);
    expect(engineBanner).toBeInTheDocument();

    unmount();
  });

  it('blocks Settings tabs, page links, and controls while powered off but allows the power button', () => {
    const togglePower = vi.fn().mockResolvedValue(true);
    useAppStore.setState({
      togglePower,
      data: {
        ...structuredClone(emptySnapshot),
        preferences: {
          theme: 'dark',
          default_minutes: 25,
          paused: true,
        },
      },
    });

    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AppLayout />
      </MemoryRouter>,
    );

    for (const tab of [
      'General',
      'Focus',
      'Alerts',
      'Connections',
      'Data & help',
    ]) {
      fireEvent.click(screen.getByRole('button', { name: tab }));
      expect(
        screen.getByRole('heading', { name: 'General' }),
      ).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(
      screen.getByRole('heading', { name: 'General' }),
    ).toBeInTheDocument();
    expect(useAppStore.getState().data.preferences.theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: 'Turn Preelock On' }));
    expect(togglePower).toHaveBeenCalledTimes(1);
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

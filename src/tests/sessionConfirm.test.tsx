import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionConfirmDialog } from '../components/SessionConfirmDialog';
import { defaultFocus } from '../types';

const reviewFocus = {
  ...defaultFocus,
  apps: ['com.example.focus-app'],
  domains: ['youtube.com'],
  website_blocking: 'blocklist' as const,
  youtube_blocked_channels: ['@mkbhd'],
  browser_app: 'com.google.Chrome',
};

function renderDialog(
  over: Partial<Parameters<typeof SessionConfirmDialog>[0]> = {},
) {
  const onStart = vi.fn();
  const onCancel = vi.fn();
  render(
    <SessionConfirmDialog
      title="Deep work"
      minutes={25}
      strict={false}
      busy={false}
      focus={reviewFocus}
      appNames={{ 'com.example.focus-app': 'Focus App' }}
      browserName="Chrome"
      browserConnected
      cameraPermission="granted"
      platform="darwin"
      onStart={onStart}
      onCancel={onCancel}
      {...over}
    />,
  );
  return { onStart, onCancel };
}

describe('SessionConfirmDialog', () => {
  it('renders the session review with Start and Cancel buttons', () => {
    renderDialog();
    expect(screen.getByText('Deep work')).toBeInTheDocument();
    expect(screen.getByText('25 minutes')).toBeInTheDocument();
    expect(screen.getByText('Standard')).toBeInTheDocument();
    expect(screen.getByText('Immediately')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Start session' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('shows the exact config being submitted in the review', () => {
    renderDialog();
    expect(screen.getByText('Focus App')).toBeInTheDocument();
    expect(screen.getByText('youtube.com')).toBeInTheDocument();
    expect(screen.getByText('@mkbhd')).toBeInTheDocument();
    expect(screen.getByText('Chrome')).toBeInTheDocument();
    expect(screen.getByText('Ready for this session.')).toBeInTheDocument();
  });

  it('falls back to the compact summary when no config is passed', () => {
    renderDialog({ focus: undefined });
    expect(screen.getByText('Deep work')).toBeInTheDocument();
    expect(screen.getByText('25 min · Standard mode')).toBeInTheDocument();
    expect(screen.queryByText('Session overview')).not.toBeInTheDocument();
  });

  it('shows the strict warning only for strict sessions', () => {
    const { unmount } = render(
      <SessionConfirmDialog
        title="Deep work"
        minutes={60}
        strict
        busy={false}
        onStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('60 min · Strict mode')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Strict mode will block everything except your work apps/,
      ),
    ).toBeInTheDocument();
    unmount();
    renderDialog({ strict: false });
    expect(
      screen.queryByText(
        /Strict mode will block everything except your work apps/,
      ),
    ).not.toBeInTheDocument();
  });

  it('starts the session when Start is clicked', async () => {
    const user = userEvent.setup();
    const { onStart, onCancel } = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('discards without starting when Cancel is clicked', async () => {
    const user = userEvent.setup();
    const { onStart, onCancel } = renderDialog({ strict: true });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('disables both buttons while busy', () => {
    renderDialog({ busy: true });
    expect(
      screen.getByRole('button', { name: 'Start session' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('starts the session directly even when the extension is not connected', async () => {
    const user = userEvent.setup();
    const { onStart } = renderDialog({
      browserConnected: false,
    });
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText('Connect browser before starting?'),
    ).not.toBeInTheDocument();
  });

  it('shows the optional connect callout when unconnected and triggers onConnectBrowser on click', async () => {
    const user = userEvent.setup();
    const onConnectBrowser = vi.fn();
    renderDialog({
      browserConnected: false,
      onConnectBrowser,
    });
    expect(
      screen.getByText(
        'Connect browser with extension for a better experience.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(onConnectBrowser).toHaveBeenCalledTimes(1);
  });

  it('hides the optional connect callout once the browser is connected', () => {
    renderDialog({
      browserConnected: true,
      onConnectBrowser: vi.fn(),
    });
    expect(
      screen.queryByText(
        'Connect browser with extension for a better experience.',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Connect' }),
    ).not.toBeInTheDocument();
  });
});

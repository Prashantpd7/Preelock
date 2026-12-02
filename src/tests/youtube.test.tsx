import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { api, emptySnapshot } from '../services/api';
import { useAppStore } from '../state/store';
import { defaultFocus, type Snapshot } from '../types';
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
    preferences: { theme: 'dark', default_minutes: 25 },
  },
  api: {
    snapshot: vi.fn(),
    execute: vi.fn(),
    focusSetup: vi.fn(),
    capabilities: vi.fn(),
    blockAttempts: vi.fn().mockResolvedValue([]),
  },
}));
const connectedSetup = {
  platform: 'macos',
  native_available: true,
  applications: [
    { id: 'com.microsoft.VSCode', name: 'VS Code' },
    // A running browser is listed in the app picker alongside the work
    // apps, exactly like on a real machine.
    { id: 'ai.perplexity.comet', name: 'Comet' },
  ],
  browsers: [{ id: 'ai.perplexity.comet', name: 'Comet' }],
  camera_permission: 'not_requested',
  pairing_token: 'x'.repeat(64),
  browser: {
    available: true,
    connected: true,
    client_browser: 'ai.perplexity.comet',
    applied_id: '',
    error: '',
    blocks: 0,
    cleanup_pending: false,
    extension_stale: false,
  },
};
beforeEach(() => {
  localStorage.setItem('preelock-permissions-v2', 'seen');
  window.location.hash = '#/sessions';
  vi.clearAllMocks();
  useAppStore.setState({
    data: structuredClone(emptySnapshot),
    loading: false,
    error: null,
    busy: false,
  });
  vi.mocked(api.snapshot).mockResolvedValue(structuredClone(emptySnapshot));
  vi.mocked(api.capabilities).mockResolvedValue([]);
  vi.mocked(api.focusSetup).mockResolvedValue(connectedSetup);
});
async function openAppsStep(
  user: ReturnType<typeof userEvent.setup>,
  strict = false,
) {
  render(<App />);
  await screen.findByRole('heading', { name: 'Focus Sessions' });
  await user.click(screen.getByRole('button', { name: 'New session' }));
  await user.type(screen.getByLabelText('Task name'), 'Study physics');
  if (strict) {
    await user.click(screen.getByRole('radio', { name: /Strict/i }));
  }
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.click(screen.getByRole('checkbox', { name: 'VS Code' }));
  // Website and YouTube blocking need a browser picked in the app list.
  await user.click(screen.getByRole('checkbox', { name: 'Comet' }));
}

it('disables Website blocking and YouTube blocking until a browser is picked', async () => {
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { name: 'Focus Sessions' });
  await user.click(screen.getByRole('button', { name: 'New session' }));
  await user.type(screen.getByLabelText('Task name'), 'Study physics');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.click(screen.getByRole('checkbox', { name: 'VS Code' }));
  const website = screen.getByRole('checkbox', { name: 'Website blocking' });
  const youtube = screen.getByRole('checkbox', { name: 'YouTube blocking' });
  expect(website).toBeDisabled();
  expect(youtube).toBeDisabled();
  // Clicking the dimmed option warns instead of checking it.
  await user.click(
    screen.getByText('Website blocking', { selector: 'strong' }),
  );
  expect(website).not.toBeChecked();
  expect(
    screen.getByText('Select a browser above to use these options.'),
  ).toBeInTheDocument();
  await user.click(
    screen.getByText('YouTube blocking', { selector: 'strong' }),
  );
  expect(youtube).not.toBeChecked();
  expect(
    screen.queryByRole('checkbox', { name: 'Block distracting websites' }),
  ).not.toBeInTheDocument();
  // Picking a browser in the app list unlocks both options.
  await user.click(screen.getByRole('checkbox', { name: 'Comet' }));
  expect(website).toBeEnabled();
  expect(youtube).toBeEnabled();
  await user.click(website);
  expect(website).toBeChecked();
  await user.click(youtube);
  expect(youtube).toBeChecked();
  // Dropping the browser locks them again and both read as off, so no
  // browser-less blocking rule can reach the session.
  await user.click(screen.getByRole('checkbox', { name: 'Comet' }));
  expect(website).toBeDisabled();
  expect(youtube).toBeDisabled();
  expect(website).not.toBeChecked();
  expect(youtube).not.toBeChecked();
  expect(
    screen.queryByRole('checkbox', { name: 'Block distracting websites' }),
  ).not.toBeInTheDocument();
  // Re-picking the browser brings the user's own tick back.
  await user.click(screen.getByRole('checkbox', { name: 'Comet' }));
  expect(website).toBeChecked();
  expect(youtube).toBeChecked();
});

// The same apps step builds a schedule and a one-shot too, so the browser
// and app rules must hold there as well.
for (const entry of ['New schedule', 'New one-shot']) {
  it(`gates blocking options and Continue the same way for ${entry}`, async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { name: 'Focus Sessions' });
    await user.click(screen.getByRole('button', { name: entry }));
    await user.type(screen.getByLabelText('Task name'), 'Study physics');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('heading', {
      name: 'Which apps will you use?',
    });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    const website = screen.getByRole('checkbox', {
      name: 'Website blocking',
    });
    const youtube = screen.getByRole('checkbox', {
      name: 'YouTube blocking',
    });
    expect(website).toBeDisabled();
    expect(youtube).toBeDisabled();
    await user.click(
      screen.getByText('Website blocking', { selector: 'strong' }),
    );
    expect(website).not.toBeChecked();
    expect(
      screen.getByText('Select a browser above to use these options.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'VS Code' }));
    await user.click(screen.getByRole('checkbox', { name: 'Comet' }));
    expect(website).toBeEnabled();
    expect(youtube).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });
}

it('keeps Continue on the apps step until at least one app is picked', async () => {
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { name: 'Focus Sessions' });
  await user.click(screen.getByRole('button', { name: 'New session' }));
  await user.type(screen.getByLabelText('Task name'), 'Study physics');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('heading', { name: 'Which apps will you use?' });
  const cont = screen.getByRole('button', { name: 'Continue' });
  expect(cont).toBeDisabled();
  expect(
    screen.getByText('Select at least one app above to continue.'),
  ).toBeInTheDocument();
  await user.click(cont);
  expect(
    screen.queryByRole('heading', { name: 'Ready to focus?' }),
  ).not.toBeInTheDocument();
  expect(api.execute).not.toHaveBeenCalled();
  await user.click(screen.getByRole('checkbox', { name: 'VS Code' }));
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(
    screen.getByRole('heading', { name: 'Ready to focus?' }),
  ).toBeInTheDocument();
});

it('keeps Website blocking and YouTube blocking unchecked by default in Standard and Strict modes', async () => {
  const user = userEvent.setup();
  await openAppsStep(user, false);
  expect(
    screen.getByRole('checkbox', { name: 'Website blocking' }),
  ).not.toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'YouTube blocking' }),
  ).not.toBeChecked();
  expect(
    screen.queryByRole('checkbox', { name: 'Block distracting websites' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', { name: 'Block all websites except these' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', { name: 'Block these channels' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', { name: 'Block all except these' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', { name: 'Block all entertainment content' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', {
      name: /Allow Watch Later playlist/i,
    }),
  ).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('radio', { name: /Strict/i }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(
    screen.getByRole('checkbox', { name: 'Website blocking' }),
  ).not.toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'YouTube blocking' }),
  ).not.toBeChecked();
});

it('shows Block these channels and Block all entertainment content under YouTube blocking independently of Website blocking', async () => {
  const user = userEvent.setup();
  await openAppsStep(user);
  await user.click(screen.getByRole('checkbox', { name: 'YouTube blocking' }));
  expect(
    screen.getByRole('checkbox', { name: 'Block these channels' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('checkbox', { name: 'Block all entertainment content' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('checkbox', { name: 'Allow Watch Later playlist only' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', { name: 'Block all except these' }),
  ).not.toBeInTheDocument();

  await user.click(
    screen.getByRole('checkbox', { name: 'Block these channels' }),
  );
  await user.type(screen.getByLabelText('Channels to block'), '@distracting');
  await user.click(
    screen.getByRole('checkbox', { name: 'Block all entertainment content' }),
  );
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  vi.mocked(api.execute).mockResolvedValue(emptySnapshot);
  await user.click(screen.getByRole('button', { name: 'Create session' }));
  await user.click(screen.getByRole('button', { name: 'Start session' }));
  expect(api.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'create_session',
      focus: expect.objectContaining({
        website_blocking: 'none',
        youtube_blocked_channels: ['@distracting'],
        youtube_allowed_channels: [],
        youtube_study_mode: false,
        youtube_block_entertainment: true,
        youtube_allow_watch_later: false,
      }),
    }),
  );
});

it('shows Allow Watch Later playlist only under YouTube blocking and not under Website blocking', async () => {
  const user = userEvent.setup();
  await openAppsStep(user);
  await user.click(screen.getByRole('checkbox', { name: 'Website blocking' }));
  expect(
    screen.getByRole('checkbox', { name: 'Block distracting websites' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('checkbox', { name: 'Block all websites except these' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('checkbox', {
      name: /Allow Watch Later playlist/i,
    }),
  ).not.toBeInTheDocument();

  // Blocklist: Watch Later is NOT under Website blocking even if user types youtube.com
  await user.click(
    screen.getByRole('checkbox', { name: 'Block distracting websites' }),
  );
  const blockInput = screen.getByLabelText('Websites to block');
  await user.type(blockInput, 'youtube.com');
  expect(
    screen.queryByRole('checkbox', {
      name: /Allow Watch Later playlist/i,
    }),
  ).not.toBeInTheDocument();

  // Enable YouTube blocking: it has the three options
  await user.click(screen.getByRole('checkbox', { name: 'YouTube blocking' }));
  expect(
    screen.getByRole('checkbox', { name: 'Block these channels' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('checkbox', { name: 'Block all entertainment content' }),
  ).toBeInTheDocument();
  const watchLater = screen.getByRole('checkbox', {
    name: 'Allow Watch Later playlist only',
  });
  expect(watchLater).toBeInTheDocument();
  await user.click(watchLater);
  expect(watchLater).toBeChecked();

  await user.click(screen.getByRole('button', { name: 'Continue' }));
  vi.mocked(api.execute).mockResolvedValue(emptySnapshot);
  await user.click(screen.getByRole('button', { name: 'Create session' }));
  await user.click(screen.getByRole('button', { name: 'Start session' }));
  expect(api.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'create_session',
      focus: expect.objectContaining({
        website_blocking: 'blocklist',
        domains: ['youtube.com'],
        youtube_allow_watch_later: true,
      }),
    }),
  );
});

it('rejects bad channels under Block these channels', async () => {
  const user = userEvent.setup();
  await openAppsStep(user);
  await user.click(screen.getByRole('checkbox', { name: 'YouTube blocking' }));
  await user.click(
    screen.getByRole('checkbox', { name: 'Block these channels' }),
  );
  await user.type(screen.getByLabelText('Channels to block'), 'not a channel');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(
    await screen.findByText('Invalid YouTube channel: not a channel'),
  ).toBeInTheDocument();
  expect(api.execute).not.toHaveBeenCalled();
});

it('restores saved YouTube and Website blocking rules when a saved setup is applied', async () => {
  const savedData: Snapshot = {
    ...structuredClone(emptySnapshot),
    preferences: {
      theme: 'dark',
      default_minutes: 25,
      saved_setups: [
        {
          id: 'p1',
          name: 'Study',
          minutes: 25,
          focus: {
            ...defaultFocus,
            browser_app: 'ai.perplexity.comet',
            website_blocking: 'blocklist',
            domains: ['youtube.com'],
            youtube_blocked_channels: ['@distracting'],
            youtube_block_entertainment: true,
            youtube_allow_watch_later: true,
          },
        },
      ],
    },
  };
  vi.mocked(api.snapshot).mockResolvedValue(structuredClone(savedData));
  useAppStore.setState({ data: structuredClone(savedData) });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { name: 'Focus Sessions' });
  await user.click(screen.getByRole('button', { name: /Study/ }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(
    screen.getByRole('checkbox', { name: 'Website blocking' }),
  ).toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'Block distracting websites' }),
  ).toBeChecked();
  expect(screen.getByLabelText('Websites to block')).toHaveValue('youtube.com');
  expect(
    screen.getByRole('checkbox', { name: 'YouTube blocking' }),
  ).toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'Block these channels' }),
  ).toBeChecked();
  expect(screen.getByLabelText('Channels to block')).toHaveValue(
    '@distracting',
  );
  expect(
    screen.getByRole('checkbox', { name: 'Block all entertainment content' }),
  ).toBeChecked();
  expect(
    screen.getByRole('checkbox', {
      name: 'Allow Watch Later playlist only',
    }),
  ).toBeChecked();
});

it('ignores inactive channel input and hidden YouTube/Website controls when turned off', async () => {
  const user = userEvent.setup();
  await openAppsStep(user);
  await user.click(screen.getByRole('checkbox', { name: 'Website blocking' }));
  await user.click(
    screen.getByRole('checkbox', { name: 'Block distracting websites' }),
  );
  await user.type(screen.getByLabelText('Websites to block'), 'youtube.com');
  await user.click(screen.getByRole('checkbox', { name: 'YouTube blocking' }));
  await user.click(
    screen.getByRole('checkbox', { name: 'Block these channels' }),
  );
  await user.type(
    screen.getByLabelText('Channels to block'),
    'invalid entry!!',
  );
  await user.click(
    screen.getByRole('checkbox', { name: 'Block all entertainment content' }),
  );
  await user.click(
    screen.getByRole('checkbox', {
      name: 'Allow Watch Later playlist only',
    }),
  );

  // Untick both Website blocking and YouTube blocking -> hidden invalid
  // channel input must not block Continue and hidden rules must not submit.
  await user.click(screen.getByRole('checkbox', { name: 'Website blocking' }));
  await user.click(screen.getByRole('checkbox', { name: 'YouTube blocking' }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(
    screen.getByRole('heading', { name: 'Ready to focus?' }),
  ).toBeInTheDocument();

  vi.mocked(api.execute).mockResolvedValue(emptySnapshot);
  await user.click(screen.getByRole('button', { name: 'Create session' }));
  await user.click(screen.getByRole('button', { name: 'Start session' }));
  expect(api.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'create_session',
      focus: expect.objectContaining({
        website_blocking: 'none',
        domains: [],
        youtube_blocked_channels: [],
        youtube_allowed_channels: [],
        youtube_study_mode: false,
        youtube_block_entertainment: false,
        youtube_allow_watch_later: false,
      }),
    }),
  );
});

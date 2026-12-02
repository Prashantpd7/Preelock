// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The popup must not offer any way to disconnect the extension:
// no button, no label, and no disconnect message to the worker.
const here = import.meta.url.startsWith('file:')
  ? path.dirname(fileURLToPath(import.meta.url))
  : path.join(process.cwd(), 'browser-extension');
const html = readFileSync(path.join(here, 'popup.html'), 'utf8');
const js = readFileSync(path.join(here, 'popup.js'), 'utf8');
const css = readFileSync(path.join(here, 'popup.css'), 'utf8');

it('popup has no Disconnect button or disconnect action', () => {
  expect(html).not.toMatch(/disconnect/i);
  expect(js).not.toMatch(/disconnect/i);
});

it('popup header has compact connection badge without verbose desktop/browser status lines or active-count headers', () => {
  expect(html).toContain('id="connection-status"');
  expect(html).toContain('id="pair-view"');
  expect(html).toContain('id="controls-section"');
  expect(html).toContain('id="controls-list"');
  expect(html).not.toContain('id="website-controls"');
  expect(html).not.toContain('id="youtube-controls"');
  expect(html).not.toContain('id="ws-active-count"');
  expect(html).not.toContain('id="yt-active-count"');
  expect(html).not.toContain('id="browser-line"');
  expect(html).not.toContain('id="health"');
  expect(html).not.toContain('id="connected-view"');
  expect(js).not.toContain('Working — blocking sites');
  expect(js).not.toContain('Browser: ');
});

// The connection screen is compact: heading, instruction, code, Connect,
// error status. Browser identity is still detected silently in storage.
it('popup has no manual browser selection and preserves silent identity detection', () => {
  expect(html).not.toMatch(/Which browser is this/i);
  expect(html).not.toMatch(/browser-choices/i);
  expect(html).not.toMatch(/name="browser/i);
  expect(html).not.toMatch(/<fieldset/i);
  expect(html).not.toMatch(/type="radio"/i);
  expect(html).not.toContain('id="identify-view"');
  expect(html).toContain('id="token"');
  expect(html).toContain('Connect to Preelock');
  expect(html).toContain(
    'Paste your connection code from the Preelock desktop app.',
  );
  expect(js).toContain('detectBrowser');
  expect(js).toContain('browser_identity');
});

describe('Popup header, Website Controls, and YouTube Controls UI', () => {
  const controlsSource = readFileSync(
    path.join(here, 'youtube-controls.js'),
    'utf8',
  );
  let localStore;
  let sessionStore;
  let changeListeners;
  let sendMessageMock;
  let incognitoAllowed;

  function loadControlsApi() {
    const sandbox = { URL };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(controlsSource, sandbox);
    return sandbox.__preelockYoutubeControls;
  }

  function pick(obj, keys) {
    if (keys == null) return { ...obj };
    const list = Array.isArray(keys) ? keys : [keys];
    const out = {};
    for (const k of list) {
      if (Object.hasOwn(obj, k)) out[k] = obj[k];
    }
    return out;
  }

  async function mountPopup() {
    vi.resetModules();
    document.documentElement.innerHTML = html;
    globalThis.__preelockYoutubeControls = loadControlsApi();
    vi.spyOn(globalThis, 'setInterval').mockReturnValue(0);

    Object.defineProperty(globalThis.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });
    Object.defineProperty(globalThis.navigator, 'brave', {
      configurable: true,
      value: { isBrave: async () => true },
    });

    globalThis.chrome = {
      runtime: {
        id: 'test-extension-id',
        lastError: null,
        sendMessage: sendMessageMock,
      },
      extension: {
        isAllowedIncognitoAccess: vi.fn(async () => incognitoAllowed),
      },
      tabs: {
        create: vi.fn(async () => ({})),
      },
      storage: {
        local: {
          get: vi.fn(async (keys) => pick(localStore, keys)),
          set: vi.fn(async (items) => {
            const changes = {};
            for (const [k, v] of Object.entries(items)) {
              changes[k] = { oldValue: localStore[k], newValue: v };
              localStore[k] = v;
            }
            for (const fn of changeListeners) fn(changes, 'local');
          }),
          remove: vi.fn(async (keys) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete localStore[k];
          }),
        },
        session: {
          get: vi.fn(async (keys) => pick(sessionStore, keys)),
        },
        onChanged: {
          addListener: vi.fn((fn) => {
            changeListeners.push(fn);
          }),
        },
      },
    };

    await import('./popup.js');
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    await Promise.resolve();
  }

  beforeEach(() => {
    localStore = {
      token: 'a'.repeat(64),
      client: 'client-123',
      disabled: false,
    };
    sessionStore = {
      policy: {
        id: 'session-1',
        mode: 'blocklist',
        domains: [],
        expires_at: Date.now() + 60000,
      },
      last_sync: Date.now(),
    };
    changeListeners = [];
    incognitoAllowed = true;
    sendMessageMock = vi.fn(async () => ({ ok: true }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete globalThis.chrome;
    delete globalThis.__preelockYoutubeControls;
  });

  it('renders single-row Connected header above unified Controls list without section headers or active tags', async () => {
    await mountPopup();

    const header = document.querySelector('.popup-header');
    const badge = document.getElementById('connection-status');
    const statusText = document.getElementById('connection-status-text');
    const pairView = document.getElementById('pair-view');
    const controlsSection = document.getElementById('controls-section');
    const controlsList = document.getElementById('controls-list');

    expect(header.contains(badge)).toBe(true);
    expect(statusText.textContent.trim()).toBe('Connected');
    expect(badge.classList.contains('is-connected')).toBe(true);
    expect(pairView.hidden).toBe(true);
    expect(document.body.textContent).not.toContain('Working — blocking sites');
    expect(document.body.textContent).not.toMatch(/\bBrowser:\s/);
    expect(document.getElementById('incognito-warning').hidden).toBe(true);
    expect(localStore.browser_identity).toBe('com.brave.browser');

    expect(controlsSection.contains(controlsList)).toBe(true);
    const cardLabels = [
      ...controlsList.querySelectorAll(
        ':scope > .control-card .control-card-label',
      ),
    ].map((el) => el.textContent.trim());
    expect(cardLabels).toEqual([
      'YouTube Control',
      'Block Distracting Websites',
      'Block Custom Websites',
      'Block Adult Websites',
    ]);

    // All expandable cards start collapsed and share identical accordion header structure.
    const ytCard = document.querySelector('.yt-custom-card');
    expect(ytCard).not.toBeNull();
    const ytMainToggle = document.querySelector('#yt-ctrl-enabled');
    expect(ytMainToggle).not.toBeNull();
    expect(ytMainToggle.checked).toBe(false);
    const ytToggleBtn = document.querySelector('.yt-custom-toggle');
    expect(ytToggleBtn).not.toBeNull();
    expect(ytToggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(
      document.querySelector('.ws-custom-toggle').getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      document
        .querySelector('.ws-distracting-toggle')
        .getAttribute('aria-expanded'),
    ).toBe('false');

    // Block Distracting Websites and Block Adult Websites have no subtext.
    const distractingCard = document
      .querySelector('input[data-website-control="blockDistractingWebsites"]')
      .closest('.control-card');
    expect(distractingCard.querySelector('.ws-item-desc')).toBeNull();
    const adultCard = document
      .querySelector('input[data-website-control="blockAdultWebsites"]')
      .closest('.control-card');
    expect(adultCard.querySelector('.ws-item-desc')).toBeNull();
  });

  it('shows Allow in Incognito card above YouTube Control when disallowed (even disconnected) and opens extension details on click', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {};
    incognitoAllowed = false;
    await mountPopup();

    const warn = document.getElementById('incognito-warning');
    const controlsList = document.getElementById('controls-list');
    const enableBtn = document.getElementById('incognito-enable-btn');

    expect(warn.hidden).toBe(false);
    expect(warn.textContent).toContain('Allow in Incognito');
    expect(warn.querySelector('.incognito-card-desc')).toBeNull();
    expect(
      Boolean(
        warn.compareDocumentPosition(controlsList) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    enableBtn.click();
    await Promise.resolve();
    expect(globalThis.chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome://extensions/?id=test-extension-id',
    });
  });

  it('persists Website Controls independently when connected and disconnected and notifies worker', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {};
    await mountPopup();

    expect(
      document.getElementById('connection-status-text').textContent.trim(),
    ).toBe('Not connected');
    // The connect box stays hidden until the pill is clicked.
    expect(document.getElementById('pair-view').hidden).toBe(true);
    document.getElementById('connection-status').click();
    expect(document.getElementById('pair-view').hidden).toBe(false);

    const adultInput = document.querySelector(
      'input[data-website-control="blockAdultWebsites"]',
    );
    const distractInput = document.querySelector(
      'input[data-website-control="blockDistractingWebsites"]',
    );
    expect(adultInput.checked).toBe(false);
    expect(distractInput.checked).toBe(false);

    adultInput.checked = true;
    adultInput.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(localStore.websiteControls).toEqual({
      blockCustomWebsites: false,
      customWebsites: [],
      blockAdultWebsites: true,
      blockDistractingWebsites: false,
      distractingWebsites: ['facebook.com', 'instagram.com', 'netflix.com'],
    });
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'reconcile_website_controls',
    });
    expect(document.body.textContent).not.toMatch(/\b\d+\s+active\b/i);

    // Rapid synchronous toggling of multiple switches must not lose state.
    adultInput.checked = false;
    adultInput.dispatchEvent(new Event('change', { bubbles: true }));
    adultInput.checked = true;
    adultInput.dispatchEvent(new Event('change', { bubbles: true }));
    distractInput.checked = true;
    distractInput.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(localStore.websiteControls).toEqual({
      blockCustomWebsites: false,
      customWebsites: [],
      blockAdultWebsites: true,
      blockDistractingWebsites: true,
      distractingWebsites: ['facebook.com', 'instagram.com', 'netflix.com'],
    });
    expect(document.body.textContent).not.toMatch(/\b\d+\s+active\b/i);
    adultInput.checked = true;
    distractInput.checked = false;
    distractInput.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));

    // Reopen while connected: state persists untouched.
    localStore.token = 'a'.repeat(64);
    await mountPopup();
    expect(
      document.querySelector('input[data-website-control="blockAdultWebsites"]')
        .checked,
    ).toBe(true);
    expect(
      document.querySelector(
        'input[data-website-control="blockDistractingWebsites"]',
      ).checked,
    ).toBe(false);
  });

  it('handles connection form validation, loading state, duplicate-submit guard, and connects cleanly', async () => {
    localStore = {};
    sessionStore = {};
    let resolveSync;
    sendMessageMock = vi.fn((msg) => {
      if (msg.type === 'sync') {
        return new Promise((r) => {
          resolveSync = r;
        });
      }
      return Promise.resolve({ ok: true });
    });

    await mountPopup();
    // The box only appears after the pill is clicked.
    expect(document.getElementById('pair-view').hidden).toBe(true);
    document.getElementById('connection-status').click();
    expect(document.getElementById('pair-view').hidden).toBe(false);
    const form = document.getElementById('pair');
    const tokenInput = document.getElementById('token');
    const connectBtn = document.getElementById('connect-btn');
    const pairStatus = document.getElementById('pair-status');

    // Invalid short code shows concise error without locking button.
    tokenInput.value = 'short';
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    expect(pairStatus.hidden).toBe(false);
    expect(pairStatus.textContent).toContain('64-character');
    expect(connectBtn.disabled).toBe(false);

    // Valid code enters loading state and guards duplicate submissions.
    tokenInput.value = 'b'.repeat(64);
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await new Promise((r) => setTimeout(r, 0));
    await Promise.resolve();
    expect(connectBtn.disabled).toBe(true);
    expect(connectBtn.textContent).toBe('Connecting…');

    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    expect(
      sendMessageMock.mock.calls.filter(([m]) => m.type === 'sync').length,
    ).toBe(1);

    resolveSync({ ok: true });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(localStore.token).toBe('b'.repeat(64));
    expect(localStore.browser_identity).toBe('com.brave.browser');
    expect(connectBtn.disabled).toBe(false);
    expect(
      document.getElementById('connection-status-text').textContent.trim(),
    ).toBe('Connected');
    expect(document.getElementById('pair-view').hidden).toBe(true);
  });

  it('persists independent YouTube toggles, keeps synced toggles in sync, enforces Redirect/Hide Subscriptions mutual exclusion, restores on reload, and resets cleanly', async () => {
    await mountPopup();

    // Turn on the main YouTube Controls toggle
    const ytMainToggle = document.querySelector('#yt-ctrl-enabled');
    expect(ytMainToggle).not.toBeNull();
    ytMainToggle.checked = true;
    ytMainToggle.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(localStore.youtubeControls.enabled).toBe(true);

    // Open the dropdown to access individual controls
    const ytToggleBtn = document.querySelector('.yt-custom-toggle');
    ytToggleBtn.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    const checkControl = async (path, checked) => {
      const input = document.querySelector(
        `input[data-control-path="${path}"]`,
      );
      expect(input).not.toBeNull();
      input.checked = checked;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    };

    await checkControl('recommendations.hideRecommended', true);
    expect(localStore.youtubeControls.recommendations.hideVideoSidebar).toBe(
      false,
    );
    expect(localStore.youtubeControls.recommendations.hideRecommended).toBe(
      true,
    );

    const notifInputs = [
      ...document.querySelectorAll(
        'input[data-control-path="social.hideNotifications"]',
      ),
    ];
    expect(notifInputs.length).toBe(2);
    notifInputs[0].checked = true;
    notifInputs[0].dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(notifInputs[1].checked).toBe(true);

    const chatInputs = [
      ...document.querySelectorAll(
        'input[data-control-path="recommendations.hideLiveChat"]',
      ),
    ];
    expect(chatInputs.length).toBe(2);
    chatInputs[1].checked = true;
    chatInputs[1].dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(chatInputs[0].checked).toBe(true);

    // Redirect to Subscriptions and Hide Subscriptions are mutually
    // exclusive: enabling one turns the other off, and no warning
    // element ever renders.
    expect(document.querySelector('.yt-conflict-note')).toBeNull();
    const redirectInput = () =>
      document.querySelector(
        'input[data-control-path="home.redirectToSubscriptions"]',
      );
    const hideSubsInput = () =>
      document.querySelector(
        'input[data-control-path="navigation.hideSubscriptions"]',
      );
    await checkControl('home.redirectToSubscriptions', true);
    expect(redirectInput().checked).toBe(true);
    expect(hideSubsInput().checked).toBe(false);
    expect(localStore.youtubeControls.home.redirectToSubscriptions).toBe(true);
    expect(localStore.youtubeControls.navigation.hideSubscriptions).toBe(false);
    await checkControl('navigation.hideSubscriptions', true);
    expect(hideSubsInput().checked).toBe(true);
    expect(redirectInput().checked).toBe(false);
    expect(localStore.youtubeControls.home.redirectToSubscriptions).toBe(false);
    expect(localStore.youtubeControls.navigation.hideSubscriptions).toBe(true);
    expect(document.querySelector('.yt-conflict-note')).toBeNull();

    expect(
      document
        .querySelector('[data-website-group="youtubeControls"] .yt-group-badge')
        .textContent.trim(),
    ).toBe('4');
    expect(document.body.textContent).not.toMatch(/\b\d+\s+active\b/i);
    expect(document.getElementById('yt-reset').hidden).toBe(false);

    // Toggling an option inside an expanded subgroup keeps that subgroup open.
    const recToggle = document.querySelector(
      '[data-group-id="recommendations"] .yt-group-toggle',
    );
    const recBody = document.querySelector(
      '[data-group-id="recommendations"] .yt-group-body',
    );
    recToggle.click();
    expect(recToggle.getAttribute('aria-expanded')).toBe('true');
    expect(recBody.hidden).toBe(false);
    await checkControl('recommendations.hideShorts', true);
    expect(recToggle.getAttribute('aria-expanded')).toBe('true');
    expect(recBody.hidden).toBe(false);
    expect(
      document
        .querySelector('[data-website-group="youtubeControls"] .yt-group-badge')
        .textContent.trim(),
    ).toBe('5');

    expect(localStore.token).toBe('a'.repeat(64));
    expect(localStore.client).toBe('client-123');

    await mountPopup();
    // Main toggle should still be on
    const reopenedMainToggle = document.querySelector('#yt-ctrl-enabled');
    expect(reopenedMainToggle.checked).toBe(true);
    // Dropdown should start closed
    const reopenedToggleBtn = document.querySelector('.yt-custom-toggle');
    expect(reopenedToggleBtn.getAttribute('aria-expanded')).toBe('false');
    // Open dropdown to check controls
    reopenedToggleBtn.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    document.getElementById('yt-reset').click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(localStore.youtubeControls.home.redirectToSubscriptions).toBe(false);
    expect(localStore.youtubeControls.recommendations.hideRecommended).toBe(
      false,
    );
    expect(localStore.token).toBe('a'.repeat(64));
    expect(localStore.client).toBe('client-123');
    expect(document.getElementById('yt-reset').hidden).toBe(true);
    expect(
      document.querySelector(
        '[data-website-group="youtubeControls"] .yt-group-badge',
      ).hidden,
    ).toBe(true);

    await chrome.storage.local.set({
      youtubeControls: {
        enabled: true,
        home: { hideHomeFeed: true },
        player: { disableAutoplay: true },
      },
    });
    // Open dropdown to see updated controls
    const toggleBtn2 = document.querySelector('.yt-custom-toggle');
    toggleBtn2.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(
      document.querySelector('input[data-control-path="home.hideHomeFeed"]')
        .checked,
    ).toBe(true);
    expect(
      document.querySelector(
        'input[data-control-path="player.disableAutoplay"]',
      ).checked,
    ).toBe(true);
    expect(
      document
        .querySelector('[data-website-group="youtubeControls"] .yt-group-badge')
        .textContent.trim(),
    ).toBe('2');
  });

  it('never renders the redirect/hidden warning and keeps group layout unclipped with working scroll', async () => {
    expect(css).toContain('[hidden]');
    expect(css).toMatch(/\.controls-section\s*\{[^}]*overflow-y:\s*auto/);
    expect(css).toMatch(/\.yt-groups\s*\{[^}]*overflow-y:\s*auto/);
    expect(css).not.toContain('overscroll-behavior: contain');
    expect(css).not.toContain('scrollbar-gutter: stable');
    expect(css).not.toContain('max-height: 330px');
    expect(css).toMatch(/\.yt-group\s*\{[^}]*flex:\s*0\s+0\s+auto/);
    expect(css).not.toMatch(/\.yt-group\s*\{[^}]*overflow:\s*hidden/);
    // The warning is gone entirely: no element, no CSS, no logic.
    expect(css).not.toContain('.yt-conflict-note');
    expect(js).not.toContain('subscriptionsConflictNote');
    expect(js).not.toContain('yt-conflict-note');

    await mountPopup();
    expect(document.querySelector('.yt-conflict-note')).toBeNull();
  });

  it('normalizes legacy stored state so Redirect and Hide Subscriptions are never both on', async () => {
    // Stored by an older version with both flags on.
    localStore.youtubeControls = {
      version: 1,
      enabled: true,
      home: { hideHomeFeed: false, redirectToSubscriptions: true },
      navigation: { hideExploreAndTrending: false, hideSubscriptions: true },
    };
    await mountPopup();

    // API-level: normalization keeps Redirect, drops Hide.
    const api = globalThis.__preelockYoutubeControls;
    const normalized = api.normalizeYoutubeControls({
      enabled: true,
      home: { redirectToSubscriptions: true },
      navigation: { hideSubscriptions: true },
    });
    expect(normalized.home.redirectToSubscriptions).toBe(true);
    expect(normalized.navigation.hideSubscriptions).toBe(false);

    // UI-level: main toggle should be on, dropdown closed
    const ytMainToggle = document.querySelector('#yt-ctrl-enabled');
    expect(ytMainToggle.checked).toBe(true);
    const ytToggleBtn = document.querySelector('.yt-custom-toggle');
    expect(ytToggleBtn.getAttribute('aria-expanded')).toBe('false');

    // Open dropdown to check controls
    ytToggleBtn.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    // Only Redirect shows as on; no warning element.
    expect(
      document.querySelector(
        'input[data-control-path="home.redirectToSubscriptions"]',
      ).checked,
    ).toBe(true);
    expect(
      document.querySelector(
        'input[data-control-path="navigation.hideSubscriptions"]',
      ).checked,
    ).toBe(false);
    expect(document.querySelector('.yt-conflict-note')).toBeNull();
    expect(
      document
        .querySelector('[data-website-group="youtubeControls"] .yt-group-badge')
        .textContent.trim(),
    ).toBe('1');
  });

  it('keeps the connect box hidden until the Not connected pill is clicked, closes it with the X, and does nothing when Connected', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {};
    await mountPopup();

    const badge = document.getElementById('connection-status');
    const pairView = document.getElementById('pair-view');
    expect(badge.tagName).toBe('BUTTON');
    expect(
      document.getElementById('connection-status-text').textContent.trim(),
    ).toBe('Not connected');
    expect(pairView.hidden).toBe(true);
    expect(document.getElementById('pair-close')).not.toBeNull();

    // Pill click reveals the box; X closes it; pill reopens it.
    badge.click();
    await Promise.resolve();
    expect(pairView.hidden).toBe(false);
    document.getElementById('pair-close').click();
    expect(pairView.hidden).toBe(true);
    badge.click();
    expect(pairView.hidden).toBe(false);

    // Reopen while connected: the box stays hidden and the Connected
    // pill does nothing.
    localStore.token = 'a'.repeat(64);
    await mountPopup();
    expect(
      document.getElementById('connection-status-text').textContent.trim(),
    ).toBe('Connected');
    expect(document.getElementById('pair-view').hidden).toBe(true);
    document.getElementById('connection-status').click();
    expect(document.getElementById('pair-view').hidden).toBe(true);
  });

  it('shows the stored connection error inside the connect box once opened', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {
      error: 'Connection code rejected. Copy it again from Preelock Settings.',
    };
    await mountPopup();

    // Box is hidden until the pill is clicked; the error is not
    // visible yet.
    expect(document.getElementById('pair-view').hidden).toBe(true);
    document.getElementById('connection-status').click();
    expect(document.getElementById('pair-view').hidden).toBe(false);
    const pairStatus = document.getElementById('pair-status');
    expect(pairStatus.hidden).toBe(false);
    expect(pairStatus.textContent).toContain('Connection code rejected');
  });

  it('starts every group and nested sub-control dropdown closed on open and reopen even with active settings', async () => {
    localStore.youtubeControls = {
      version: 1,
      home: { hideHomeFeed: false, redirectToSubscriptions: true },
      navigation: { hideExploreAndTrending: false, hideSubscriptions: false },
      recommendations: {
        hideVideoSidebar: false,
        hideRecommended: true,
        hideLiveChat: false,
        hidePlaylist: false,
        hideFundraiser: false,
        hideEndScreenFeed: false,
        hideEndScreenCards: false,
        hideShorts: false,
        hideMixes: false,
      },
      player: { hideDescription: true },
      social: { hideNotifications: true },
    };

    await mountPopup();

    const groupToggles = [
      ...document.querySelectorAll('.yt-groups .yt-group-toggle'),
    ];
    const groupBodies = [
      ...document.querySelectorAll('.yt-groups .yt-group-body'),
    ];
    const subToggles = [...document.querySelectorAll('.yt-sub-toggle')];
    const subPanels = [...document.querySelectorAll('.yt-subcontrols')];

    expect(groupToggles.length).toBe(5);
    expect(
      document.querySelectorAll('[data-distracting-group] .yt-group-toggle')
        .length,
    ).toBe(2);
    expect(
      groupToggles.every(
        (btn) => btn.getAttribute('aria-expanded') === 'false',
      ),
    ).toBe(true);
    expect(groupBodies.every((body) => body.hidden === true)).toBe(true);
    expect(subToggles.length).toBeGreaterThan(0);
    expect(
      subToggles.every((btn) => btn.getAttribute('aria-expanded') === 'false'),
    ).toBe(true);
    expect(subPanels.every((panel) => panel.hidden === true)).toBe(true);

    // Active badges still show which groups contain enabled controls (muted when YouTube Control is off).
    const ytTopBadge = document.querySelector(
      '[data-website-group="youtubeControls"] .yt-group-badge',
    );
    expect(ytTopBadge.hidden).toBe(false);
    expect(ytTopBadge.textContent.trim()).toBe('4');
    expect(ytTopBadge.classList.contains('is-muted')).toBe(true);
    expect(
      document
        .querySelector('[data-group-id="home"] .yt-group-badge')
        .textContent.trim(),
    ).toBe('1');
    expect(
      document
        .querySelector('[data-group-id="home"] .yt-group-badge')
        .classList.contains('is-muted'),
    ).toBe(true);
    expect(
      document
        .querySelector('[data-group-id="recommendations"] .yt-group-badge')
        .textContent.trim(),
    ).toBe('1');

    // Turning ON YouTube Control switches all those count badges from muted to active.
    const ytMainSwitch = document.querySelector('#yt-ctrl-enabled');
    ytMainSwitch.checked = true;
    ytMainSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(ytTopBadge.classList.contains('is-muted')).toBe(false);
    expect(
      document
        .querySelector('[data-group-id="home"] .yt-group-badge')
        .classList.contains('is-muted'),
    ).toBe(false);

    // User can open dropdowns and see saved controls, then closing/reopening closes them again.
    groupToggles[1].click();
    subToggles[0].click();
    expect(groupToggles[1].getAttribute('aria-expanded')).toBe('true');
    expect(groupBodies[1].hidden).toBe(false);
    expect(subToggles[0].getAttribute('aria-expanded')).toBe('true');
    expect(subPanels[0].hidden).toBe(false);
    expect(
      document.querySelector(
        'input[data-control-path="recommendations.hideRecommended"]',
      ).checked,
    ).toBe(true);

    await mountPopup();
    expect(
      [...document.querySelectorAll('.yt-group-toggle')].every(
        (btn) => btn.getAttribute('aria-expanded') === 'false',
      ),
    ).toBe(true);
    expect(
      [...document.querySelectorAll('.yt-group-body')].every(
        (body) => body.hidden === true,
      ),
    ).toBe(true);
    expect(
      [...document.querySelectorAll('.yt-sub-toggle')].every(
        (btn) => btn.getAttribute('aria-expanded') === 'false',
      ),
    ).toBe(true);
    expect(
      [...document.querySelectorAll('.yt-subcontrols')].every(
        (panel) => panel.hidden === true,
      ),
    ).toBe(true);
  });

  it('requests a live worker sync on open when paired and flips to Not connected if the bridge rejects or is down', async () => {
    localStore = {
      token: 'a'.repeat(64),
      client: '11111111-1111-1111-1111-111111111111',
      disabled: false,
    };
    sessionStore = {};
    sendMessageMock = vi.fn(async (msg) => {
      if (msg.type === 'sync') {
        sessionStore.error =
          'Cannot reach Preelock. Open the desktop app, then reconnect.';
        return { ok: true };
      }
      return { ok: true };
    });

    await mountPopup();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(sendMessageMock).toHaveBeenCalledWith({ type: 'sync' });
    expect(
      document.getElementById('connection-status-text').textContent.trim(),
    ).toBe('Not connected');
  });

  it('supports Block Custom Websites dropdown, URL normalization, tick add, minus remove, and collapsed-on-reopen state', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {};
    await mountPopup();

    const customSwitch = document.querySelector(
      'input[data-website-control="blockCustomWebsites"]',
    );
    const customToggleBtn = document.querySelector('.ws-custom-toggle');
    const customBody = document.querySelector('.ws-custom-body');
    const customInput = document.getElementById('ws-custom-input');
    const customTick = document.getElementById('ws-custom-tick');

    expect(customSwitch.checked).toBe(false);
    expect(customToggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(customBody.hidden).toBe(true);
    expect(customInput.placeholder).toContain('Paste');

    // Turning ON the switch does NOT open the dropdown.
    customSwitch.checked = true;
    customSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(customSwitch.checked).toBe(true);
    expect(customToggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(customBody.hidden).toBe(true);

    // Clicking the dropdown header opens it.
    customToggleBtn.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(customToggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(customBody.hidden).toBe(false);

    // Pasting a page URL and clicking the tick button adds the whole domain.
    customInput.value = 'https://www.reddit.com/r/videos/comments/123';
    customInput.dispatchEvent(new Event('input', { bubbles: true }));
    customTick.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(customInput.value).toBe('');
    expect(localStore.websiteControls.customWebsites).toEqual(['reddit.com']);

    // Adding a second URL with minor typos detects & normalizes to the whole website.
    customInput.value = 'htps://www.instagarm.com/reels/abc';
    customInput.dispatchEvent(new Event('input', { bubbles: true }));
    customTick.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(customInput.value).toBe('');
    expect(localStore.websiteControls.customWebsites).toEqual([
      'reddit.com',
      'instagram.com',
    ]);
    expect(
      document
        .querySelector(
          '[data-website-group="blockCustomWebsites"] .yt-group-badge',
        )
        .textContent.trim(),
    ).toBe('2');
    expect(
      [...document.querySelectorAll('.ws-custom-site-domain')].map((el) =>
        el.textContent.trim(),
      ),
    ).toEqual(['reddit.com', 'instagram.com']);

    // Reopening popup keeps the toggle ON and websites saved, but dropdown starts CLOSED.
    await mountPopup();
    const reopenedSwitch = document.querySelector(
      'input[data-website-control="blockCustomWebsites"]',
    );
    const reopenedToggleBtn = document.querySelector('.ws-custom-toggle');
    const reopenedBody = document.querySelector('.ws-custom-body');
    expect(reopenedSwitch.checked).toBe(true);
    expect(reopenedToggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(reopenedBody.hidden).toBe(true);
    expect(
      document
        .querySelector(
          '[data-website-group="blockCustomWebsites"] .yt-group-badge',
        )
        .textContent.trim(),
    ).toBe('2');

    // Clicking the dropdown opens it and shows saved sites + minus buttons + empty input box.
    reopenedToggleBtn.click();
    expect(reopenedToggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(reopenedBody.hidden).toBe(false);
    expect(document.getElementById('ws-custom-input').value).toBe('');

    const removeButtons = [...document.querySelectorAll('.ws-custom-remove')];
    expect(removeButtons).toHaveLength(2);
    removeButtons[0].click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(localStore.websiteControls.customWebsites).toEqual([
      'instagram.com',
    ]);
    expect(
      [...document.querySelectorAll('.ws-custom-site-domain')].map((el) =>
        el.textContent.trim(),
      ),
    ).toEqual(['instagram.com']);

    // Turning OFF Block Custom Websites keeps the count badge visible in muted style.
    reopenedSwitch.checked = false;
    reopenedSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    const customBadgeAfterOff = document.querySelector(
      '[data-website-group="blockCustomWebsites"] .yt-group-badge',
    );
    expect(customBadgeAfterOff.hidden).toBe(false);
    expect(customBadgeAfterOff.textContent.trim()).toBe('1');
    expect(customBadgeAfterOff.classList.contains('is-muted')).toBe(true);
  });

  it('closes any already-open sibling dropdown automatically when opening another dropdown at top level or inside YouTube Control', async () => {
    await mountPopup();

    const ytToggle = document.querySelector('.yt-custom-toggle');
    const ytBody = document.querySelector('.yt-custom-body');
    const customToggle = document.querySelector('.ws-custom-toggle');
    const customBody = document.querySelector('.ws-custom-body');

    const groupToggles = [...document.querySelectorAll('.yt-group-toggle')];
    const groupBodies = [...document.querySelectorAll('.yt-group-body')];

    // 1. Open YouTube Control, then open group 0, then open group 1 -> group 0 closes automatically.
    ytToggle.click();
    expect(ytToggle.getAttribute('aria-expanded')).toBe('true');
    expect(ytBody.hidden).toBe(false);

    groupToggles[0].click();
    expect(groupToggles[0].getAttribute('aria-expanded')).toBe('true');
    expect(groupBodies[0].hidden).toBe(false);

    groupToggles[1].click();
    expect(groupToggles[1].getAttribute('aria-expanded')).toBe('true');
    expect(groupBodies[1].hidden).toBe(false);
    expect(groupToggles[0].getAttribute('aria-expanded')).toBe('false');
    expect(groupBodies[0].hidden).toBe(true);
    // Parent YouTube Control stays open while switching inner groups.
    expect(ytToggle.getAttribute('aria-expanded')).toBe('true');
    expect(ytBody.hidden).toBe(false);

    // 2. Open Block Custom Websites -> YouTube Control (and its open inner group) closes automatically.
    customToggle.click();
    expect(customToggle.getAttribute('aria-expanded')).toBe('true');
    expect(customBody.hidden).toBe(false);
    expect(ytToggle.getAttribute('aria-expanded')).toBe('false');
    expect(ytBody.hidden).toBe(true);
    expect(groupToggles[1].getAttribute('aria-expanded')).toBe('false');
    expect(groupBodies[1].hidden).toBe(true);

    // 3. Open Block Distracting Websites -> Block Custom Websites closes automatically.
    const distToggle = document.querySelector('.ws-distracting-toggle');
    const distBody = document
      .querySelector('[data-website-group="blockDistractingWebsites"]')
      .querySelector('.control-accordion-body');
    distToggle.click();
    expect(distToggle.getAttribute('aria-expanded')).toBe('true');
    expect(distBody.hidden).toBe(false);
    expect(customToggle.getAttribute('aria-expanded')).toBe('false');
    expect(customBody.hidden).toBe(true);

    // 4. Open YouTube Control again -> Block Distracting Websites closes automatically.
    ytToggle.click();
    expect(ytToggle.getAttribute('aria-expanded')).toBe('true');
    expect(ytBody.hidden).toBe(false);
    expect(distToggle.getAttribute('aria-expanded')).toBe('false');
    expect(distBody.hidden).toBe(true);
  });

  it('allows selecting distracting & social media sites in dropdown and preserves selections when toggling master switch', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {};
    await mountPopup();

    const distToggle = document.querySelector('.ws-distracting-toggle');
    const distSwitch = document.querySelector(
      'input[data-website-control="blockDistractingWebsites"]',
    );
    const distBadge = document.querySelector(
      '[data-website-group="blockDistractingWebsites"] .yt-group-badge',
    );

    expect(distSwitch.checked).toBe(false);
    expect(distToggle.getAttribute('aria-expanded')).toBe('false');
    // Badge stays visible in muted gray while master switch is OFF.
    expect(distBadge.hidden).toBe(false);
    expect(distBadge.textContent.trim()).toBe('3');
    expect(distBadge.classList.contains('is-muted')).toBe(true);
    expect(
      document
        .querySelector(
          '[data-distracting-group="social-media"] .yt-group-badge',
        )
        .classList.contains('is-muted'),
    ).toBe(true);

    // Open dropdown: defaults (Instagram, Facebook, Netflix) are checked; TikTok, Reddit, X are unchecked.
    distToggle.click();
    expect(distToggle.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.querySelector('input[data-distracting-site="instagram"]')
        .checked,
    ).toBe(true);
    expect(
      document.querySelector('input[data-distracting-site="facebook"]').checked,
    ).toBe(true);
    expect(
      document.querySelector('input[data-distracting-site="netflix"]').checked,
    ).toBe(true);
    expect(
      document.querySelector('input[data-distracting-site="tiktok"]').checked,
    ).toBe(false);
    expect(
      document.querySelector('input[data-distracting-site="youtube"]'),
    ).toBeNull();
    expect(
      document.querySelector('input[data-distracting-site="whatsapp"]'),
    ).toBeNull();

    // Select TikTok and X (Twitter), deselect Facebook while master switch is still OFF.
    const tiktokInput = document.querySelector(
      'input[data-distracting-site="tiktok"]',
    );
    const xInput = document.querySelector('input[data-distracting-site="x"]');
    const fbInput = document.querySelector(
      'input[data-distracting-site="facebook"]',
    );
    tiktokInput.checked = true;
    tiktokInput.dispatchEvent(new Event('change', { bubbles: true }));
    xInput.checked = true;
    xInput.dispatchEvent(new Event('change', { bubbles: true }));
    fbInput.checked = false;
    fbInput.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));

    expect(distSwitch.checked).toBe(false);
    expect(distToggle.getAttribute('aria-expanded')).toBe('true');
    expect(localStore.websiteControls.distractingWebsites).toEqual([
      'instagram.com',
      'netflix.com',
      'tiktok.com',
      'x.com',
      'twitter.com',
    ]);
    // Badge updates to 4 and stays muted while master switch is OFF.
    expect(distBadge.hidden).toBe(false);
    expect(distBadge.textContent.trim()).toBe('4');
    expect(distBadge.classList.contains('is-muted')).toBe(true);

    // Turn ON master switch -> badge glows (not muted) with 4 selected options.
    distSwitch.checked = true;
    distSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(distBadge.hidden).toBe(false);
    expect(distBadge.textContent.trim()).toBe('4');
    expect(distBadge.classList.contains('is-muted')).toBe(false);
    expect(
      document
        .querySelector(
          '[data-distracting-group="social-media"] .yt-group-badge',
        )
        .classList.contains('is-muted'),
    ).toBe(false);
    expect(localStore.websiteControls.distractingWebsites).toEqual([
      'instagram.com',
      'netflix.com',
      'tiktok.com',
      'x.com',
      'twitter.com',
    ]);

    // Turn OFF master switch -> selections stay intact and badges turn muted.
    distSwitch.checked = false;
    distSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(distBadge.hidden).toBe(false);
    expect(distBadge.textContent.trim()).toBe('4');
    expect(distBadge.classList.contains('is-muted')).toBe(true);
    expect(localStore.websiteControls.distractingWebsites).toEqual([
      'instagram.com',
      'netflix.com',
      'tiktok.com',
      'x.com',
      'twitter.com',
    ]);
    expect(tiktokInput.checked).toBe(true);
    expect(xInput.checked).toBe(true);
    expect(fbInput.checked).toBe(false);

    // Reopening popup starts dropdown closed while preserving selections.
    await mountPopup();
    expect(
      document
        .querySelector('.ws-distracting-toggle')
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      document
        .querySelector('[data-distracting-group-toggle="social-media"]')
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      document
        .querySelector('[data-distracting-group-toggle="streaming"]')
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      document.querySelector('input[data-distracting-site="tiktok"]').checked,
    ).toBe(true);
    expect(
      document.querySelector('input[data-distracting-site="facebook"]').checked,
    ).toBe(false);
  });

  it('supports Social Media and Streaming subgroup dropdowns with exclusive collapse and ALL toggles', async () => {
    localStore = { client: 'client-123' };
    sessionStore = {};
    await mountPopup();

    const distToggle = document.querySelector('.ws-distracting-toggle');
    const distSwitch = document.querySelector(
      'input[data-website-control="blockDistractingWebsites"]',
    );
    const socialToggle = document.querySelector(
      '[data-distracting-group-toggle="social-media"]',
    );
    const socialBody = document.querySelector(
      '[data-distracting-group="social-media"] .yt-group-body',
    );
    const socialAllBtn = document.querySelector(
      '[data-distracting-group-all="social-media"]',
    );
    const streamingToggle = document.querySelector(
      '[data-distracting-group-toggle="streaming"]',
    );
    const streamingBody = document.querySelector(
      '[data-distracting-group="streaming"] .yt-group-body',
    );
    const streamingAllBtn = document.querySelector(
      '[data-distracting-group-all="streaming"]',
    );

    distToggle.click();
    expect(css).not.toMatch(
      /\.ws-dist-group-toggle\[aria-expanded='true'\]\s*\{[^}]*padding-right/,
    );
    expect(socialToggle.getAttribute('aria-expanded')).toBe('false');
    expect(streamingToggle.getAttribute('aria-expanded')).toBe('false');
    expect(socialAllBtn.hidden).toBe(true);
    expect(streamingAllBtn.hidden).toBe(true);

    // Open Social Media -> its ALL button appears before its arrow; Streaming and its ALL stay closed.
    socialToggle.click();
    expect(socialToggle.getAttribute('aria-expanded')).toBe('true');
    expect(socialBody.hidden).toBe(false);
    expect(socialAllBtn.hidden).toBe(false);
    expect(streamingToggle.getAttribute('aria-expanded')).toBe('false');
    expect(streamingBody.hidden).toBe(true);
    expect(streamingAllBtn.hidden).toBe(true);

    // Open Streaming -> Social Media (and its ALL button) auto-close, while Streaming ALL appears.
    streamingToggle.click();
    expect(streamingToggle.getAttribute('aria-expanded')).toBe('true');
    expect(streamingBody.hidden).toBe(false);
    expect(streamingAllBtn.hidden).toBe(false);
    expect(socialToggle.getAttribute('aria-expanded')).toBe('false');
    expect(socialBody.hidden).toBe(true);
    expect(socialAllBtn.hidden).toBe(true);

    // Reopen Social Media and click ALL -> selects every Social Media site without touching Streaming.
    socialToggle.click();
    expect(socialAllBtn.hidden).toBe(false);
    expect(streamingAllBtn.hidden).toBe(true);
    expect(socialAllBtn.getAttribute('aria-pressed')).toBe('false');
    socialAllBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(socialAllBtn.getAttribute('aria-pressed')).toBe('true');
    expect(streamingAllBtn.getAttribute('aria-pressed')).toBe('false');
    const socialCheckboxes = [
      ...socialBody.querySelectorAll('input[type="checkbox"]'),
    ];
    expect(socialCheckboxes.length).toBeGreaterThan(5);
    expect(socialCheckboxes.every((cb) => cb.checked)).toBe(true);
    expect(localStore.websiteControls.distractingWebsites).toContain(
      'tiktok.com',
    );
    expect(localStore.websiteControls.distractingWebsites).toContain(
      'discord.com',
    );
    // Turning on master switch preserves ALL selection and shows total count.
    distSwitch.checked = true;
    distSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(
      document
        .querySelector(
          '[data-website-group="blockDistractingWebsites"] .yt-group-badge',
        )
        .textContent.trim(),
    ).toBe(String(socialCheckboxes.length + 1));

    // Clicking ALL again deselects all Social Media sites while leaving Streaming (Netflix) intact.
    socialAllBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(socialAllBtn.getAttribute('aria-pressed')).toBe('false');
    expect(socialCheckboxes.every((cb) => !cb.checked)).toBe(true);
    expect(localStore.websiteControls.distractingWebsites).toEqual([
      'netflix.com',
    ]);

    // Closing Social Media hides its ALL button again.
    socialToggle.click();
    expect(socialAllBtn.hidden).toBe(true);
  });

  it('shows a Preelock desktop download bar below Block Adult Websites and opens the download page', async () => {
    await mountPopup();

    const controlsList = document.getElementById('controls-list');
    const downloadBar = document.querySelector('.desktop-download');
    const downloadBtn = document.getElementById('desktop-download-btn');
    const downloadText = document.querySelector('.desktop-download-text');

    expect(downloadBar).not.toBeNull();
    expect(
      Boolean(
        controlsList.compareDocumentPosition(downloadBar) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(downloadText.textContent).toContain('Preelock');
    expect(downloadText.textContent).not.toMatch(/prelog/i);
    expect(downloadBtn.getAttribute('href')).toBe(
      'https://preelock.vercel.app/#/download',
    );

    downloadBtn.click();
    await Promise.resolve();
    expect(globalThis.chrome.tabs.create).toHaveBeenCalledWith({
      url: 'https://preelock.vercel.app/#/download',
    });
  });
});

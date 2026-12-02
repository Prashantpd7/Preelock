import { detectBrowser, isSupportedBrowser } from './identity.js';
import {
  DISTRACTING_SITE_OPTIONS,
  WEBSITE_CONTROLS_KEY,
  WEBSITE_CONTROL_DEFINITIONS,
  countSelectedDistractingOptions,
  normalizeWebsiteControls,
  parseCustomWebsiteInput,
} from './website-controls.js';

const connectionStatusBadge = document.getElementById('connection-status');
const connectionStatusText = document.getElementById('connection-status-text');
const incognitoWarning = document.getElementById('incognito-warning');
const incognitoEnableBtn = document.getElementById('incognito-enable-btn');
const pairView = document.getElementById('pair-view');
const pairCloseBtn = document.getElementById('pair-close');
const pairForm = document.getElementById('pair');
const connectBtn = document.getElementById('connect-btn');
const pairStatus = document.getElementById('pair-status');

const controlsListRoot = document.getElementById('controls-list');
const desktopDownloadBtn = document.getElementById('desktop-download-btn');
const ytControlsApi = globalThis.__preelockYoutubeControls;
const PREELOCK_DOWNLOAD_URL = 'https://preelock.vercel.app/#/download';

let pairingInFlight = false;
// Whether the user opened the connect box via the "Not connected" pill.
// The box stays hidden while unpaired until the pill is clicked;
// show() re-runs every 2s and must never override this choice.
let pairViewOpen = false;
// Last known connection state, so the pill only opens the box while
// unpaired (when connected it does nothing).
let isConnected = false;

// The popup is the only extension context where the Brave probe is
// available, so detection happens here and the worker reuses the
// stored result. Nothing is ever chosen by the user.
async function rememberIdentity() {
  const detected = await detectBrowser();
  if (detected) await chrome.storage.local.set({ browser_identity: detected });
  return detected;
}

function setPairError(message) {
  if (!pairStatus) return;
  const text = String(message || '').trim();
  pairStatus.textContent = text;
  pairStatus.hidden = !text;
}

async function show() {
  const [data, localData] = await Promise.all([
    chrome.storage.session.get(['error']),
    chrome.storage.local.get(['token', 'disabled']),
  ]);
  const { token, disabled } = localData || {};
  const connected = Boolean(token) && !disabled && !data?.error;
  isConnected = connected;

  if (connectionStatusBadge && connectionStatusText) {
    connectionStatusBadge.classList.toggle('is-connected', connected);
    connectionStatusBadge.classList.toggle('is-unpaired', !connected);
    connectionStatusBadge.classList.toggle('is-clickable', !connected);
    connectionStatusBadge.setAttribute(
      'aria-disabled',
      connected ? 'true' : 'false',
    );
    connectionStatusText.textContent = connected
      ? 'Connected'
      : 'Not connected';
  }
  if (pairView) {
    // A successful connect closes the box automatically (connected
    // hides it); while unpaired it only shows once the user opens
    // it via the pill.
    if (connected) pairViewOpen = false;
    pairView.hidden = connected || !pairViewOpen;
  }

  const detected = await rememberIdentity();

  // Warn if the extension cannot run in Incognito windows, regardless of
  // desktop pairing state, since local extension controls also apply there.
  if (incognitoWarning) {
    let allowed = true;
    try {
      allowed = await chrome.extension.isAllowedIncognitoAccess();
    } catch {
      allowed = true;
    }
    incognitoWarning.hidden = Boolean(allowed);
  }

  if (!connected) {
    if (!pairingInFlight) {
      if (!detected) {
        setPairError(
          "Couldn't identify this browser. Use a supported browser.",
        );
      } else if (data?.error) {
        setPairError(data.error);
      } else {
        setPairError('');
      }
    }
    return;
  }

  setPairError('');
}

if (connectionStatusBadge) {
  connectionStatusBadge.addEventListener('click', () => {
    // Connected pill does nothing; unpaired pill reveals the box.
    if (isConnected) return;
    pairViewOpen = true;
    if (pairView) {
      pairView.hidden = false;
      const field = document.getElementById('token');
      if (field) field.focus();
    }
  });
}

if (pairCloseBtn) {
  pairCloseBtn.addEventListener('click', () => {
    pairViewOpen = false;
    if (pairView) pairView.hidden = true;
  });
}

if (pairForm) {
  pairForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pairingInFlight) return;
    const field = document.getElementById('token');
    const token = field ? field.value.trim() : '';
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      setPairError('Copy the full 64-character code from Preelock Settings.');
      return;
    }
    pairingInFlight = true;
    if (connectBtn) {
      connectBtn.disabled = true;
      connectBtn.textContent = 'Connecting…';
    }
    setPairError('');
    try {
      // Identity comes from the browser itself. Without a positive
      // identification no connection is attempted: the desktop app would
      // otherwise have to guess which browser this is.
      const detected = await detectBrowser();
      if (!isSupportedBrowser(detected)) {
        setPairError(
          "Couldn't identify this browser. Use a supported browser.",
        );
        return;
      }
      const { client = crypto.randomUUID() } =
        await chrome.storage.local.get('client');
      await chrome.storage.local.set({
        token,
        client,
        disabled: false,
        browser_identity: detected,
      });
      // The legacy manual pick is no longer used; drop it so an old value
      // can never override what the browser reported.
      await chrome.storage.local.remove('browser_choice');
      if (field) field.value = '';
      await chrome.runtime.sendMessage({ type: 'sync', force: true });
      await show();
    } catch {
      setPairError('Cannot reach Preelock. Open the desktop app, then retry.');
    } finally {
      pairingInFlight = false;
      if (connectBtn) {
        connectBtn.disabled = false;
        connectBtn.textContent = 'Connect';
      }
    }
  });
}

// ---- Shared SVG icons ----
function createChevron() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('yt-chevron');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4.2 2.4L8 6L4.2 9.6');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function createCheckIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M2.8 7.3L5.6 10.1L11.2 4.1');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.9');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function createMinusIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '11');
  svg.setAttribute('height', '11');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M2.5 6H9.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  svg.appendChild(path);
  return svg;
}

// ---- Shared Control Card Helpers ----
const topLevelDropdowns = [];
const distractingGroupDropdowns = [];
const ytGroupDropdowns = [];

function updateBadge(badge, count, enabled) {
  if (!badge) return;
  badge.textContent = count ? String(count) : '';
  badge.hidden = count === 0;
  badge.classList.toggle('is-muted', count > 0 && !enabled);
}

function collapseDropdown(entry) {
  if (!entry) return;
  entry.toggleBtn.setAttribute('aria-expanded', 'false');
  entry.body.hidden = true;
  if (entry.allBtn) entry.allBtn.hidden = true;
}

function collapseInnerDropdowns(container) {
  if (!container) return;
  for (const btn of container.querySelectorAll(
    '.yt-group-toggle[aria-expanded="true"], .yt-sub-toggle[aria-expanded="true"]',
  )) {
    btn.setAttribute('aria-expanded', 'false');
  }
  for (const panel of container.querySelectorAll(
    '.yt-group-body, .yt-subcontrols',
  )) {
    panel.hidden = true;
  }
  for (const allBtn of container.querySelectorAll('.ws-dist-all-btn')) {
    allBtn.hidden = true;
  }
}

function setDropdownExpanded(
  card,
  toggleBtn,
  body,
  expanded,
  siblingList = null,
  allBtn = null,
) {
  const next = Boolean(expanded);
  if (next && Array.isArray(siblingList)) {
    for (const sibling of siblingList) {
      if (sibling.toggleBtn !== toggleBtn) {
        collapseDropdown(sibling);
        collapseInnerDropdowns(sibling.body);
      }
    }
  }
  toggleBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
  body.hidden = !next;
  if (allBtn) {
    allBtn.hidden = !next;
  }
  if (!next) {
    collapseInnerDropdowns(body);
  } else if (typeof card.scrollIntoView === 'function') {
    card.scrollIntoView({ block: 'nearest' });
  }
}

function createAccordionCard({
  groupKey,
  title,
  toggleClass,
  labelClass = 'control-card-label',
  switchId,
  switchDataKey,
  switchChecked,
  switchAriaLabel,
  onToggleSwitch,
}) {
  const card = document.createElement('div');
  card.className = 'control-card';
  card.dataset.websiteGroup = groupKey;

  const header = document.createElement('div');
  header.className = 'control-accordion-header';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = `control-accordion-toggle ${toggleClass}`;
  // Dropdowns always start collapsed whenever the popup opens.
  toggleBtn.setAttribute('aria-expanded', 'false');

  const titleWrap = document.createElement('span');
  titleWrap.className = 'control-accordion-title-wrap';
  const titleText = document.createElement('span');
  titleText.className = labelClass;
  titleText.textContent = title;
  const badge = document.createElement('span');
  badge.className = 'yt-group-badge';
  badge.hidden = true;
  titleWrap.appendChild(titleText);
  titleWrap.appendChild(badge);

  toggleBtn.appendChild(titleWrap);
  toggleBtn.appendChild(createChevron());

  const sw = createSwitch(
    switchId,
    switchDataKey,
    switchChecked,
    onToggleSwitch,
  );
  sw.classList.add('control-accordion-switch');
  sw.setAttribute('aria-label', switchAriaLabel);

  header.appendChild(toggleBtn);
  header.appendChild(sw);

  const body = document.createElement('div');
  body.className = 'control-accordion-body';
  body.hidden = true;

  toggleBtn.addEventListener('click', () => {
    const nextExpanded = toggleBtn.getAttribute('aria-expanded') !== 'true';
    setDropdownExpanded(card, toggleBtn, body, nextExpanded, topLevelDropdowns);
  });

  topLevelDropdowns.push({ card, toggleBtn, body });

  card.appendChild(header);
  card.appendChild(body);
  return {
    card,
    toggleBtn,
    body,
    badge,
    switchInput: sw.querySelector('input'),
  };
}

// ---- Website Controls UI ----
let currentWebsiteControls = normalizeWebsiteControls(null);
const websiteControlInputs = new Map();
const distractingSiteInputs = new Map();
const distractingGroupRefs = new Map();
let wsWriteQueue = Promise.resolve();
let customRefs = null;
let distractingRefs = null;

function setCustomFeedback(message = '', isInfo = false) {
  if (!customRefs?.feedback) return;
  const text = String(message || '').trim();
  customRefs.feedback.textContent = text;
  customRefs.feedback.classList.toggle('is-info', Boolean(isInfo && text));
  customRefs.feedback.hidden = !text;
}

function updateCustomTickReady() {
  if (!customRefs?.input || !customRefs?.tickBtn) return;
  const hasText = customRefs.input.value.trim().length > 0;
  customRefs.tickBtn.classList.toggle('is-ready', hasText);
}

function persistWebsiteControls(nextControls) {
  currentWebsiteControls = normalizeWebsiteControls(nextControls);
  syncWebsiteControlsUi(currentWebsiteControls);
  const snapshot = {
    ...currentWebsiteControls,
    customWebsites: [...currentWebsiteControls.customWebsites],
    distractingWebsites: [...currentWebsiteControls.distractingWebsites],
  };
  wsWriteQueue = wsWriteQueue.then(async () => {
    await chrome.storage.local.set({ [WEBSITE_CONTROLS_KEY]: snapshot });
    try {
      await chrome.runtime.sendMessage({ type: 'reconcile_website_controls' });
    } catch {
      // storage.onChanged in worker also reconciles if SW wakes up later.
    }
  });
  return wsWriteQueue;
}

function renderCustomSitesList(sites, active) {
  if (!customRefs) return;
  const { sitesList, badge } = customRefs;
  sitesList.textContent = '';
  sitesList.hidden = sites.length === 0;

  for (const domain of sites) {
    const row = document.createElement('div');
    row.className = 'ws-custom-site-row';
    row.dataset.customDomain = domain;

    const domainEl = document.createElement('span');
    domainEl.className = 'ws-custom-site-domain';
    domainEl.textContent = domain;
    domainEl.title = domain;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ws-custom-remove';
    removeBtn.setAttribute('aria-label', `Remove ${domain}`);
    removeBtn.title = `Remove ${domain}`;
    removeBtn.appendChild(createMinusIcon());
    removeBtn.addEventListener('click', () => {
      setCustomFeedback('');
      void persistWebsiteControls({
        ...currentWebsiteControls,
        customWebsites: currentWebsiteControls.customWebsites.filter(
          (d) => d !== domain,
        ),
      });
    });

    row.appendChild(domainEl);
    row.appendChild(removeBtn);
    sitesList.appendChild(row);
  }

  updateBadge(badge, sites.length, active);
}

function handleAddCustomWebsite() {
  if (!customRefs?.input) return;
  const parsed = parseCustomWebsiteInput(customRefs.input.value);
  if (!parsed.domain) {
    setCustomFeedback(parsed.error);
    customRefs.input.focus();
    return;
  }

  const existing = currentWebsiteControls.customWebsites;
  if (existing.includes(parsed.domain)) {
    customRefs.input.value = '';
    updateCustomTickReady();
    setCustomFeedback(`${parsed.domain} is already blocked.`, true);
    customRefs.input.focus();
    return;
  }

  customRefs.input.value = '';
  updateCustomTickReady();
  if (parsed.correctedFrom) {
    setCustomFeedback(
      `Added ${parsed.domain} (fixed from ${parsed.correctedFrom})`,
      true,
    );
  } else {
    setCustomFeedback('');
  }

  void persistWebsiteControls({
    ...currentWebsiteControls,
    customWebsites: [...existing, parsed.domain],
  });
  customRefs.input.focus();
}

function syncWebsiteControlsUi(rawControls) {
  currentWebsiteControls = normalizeWebsiteControls(rawControls);
  for (const [key, input] of websiteControlInputs.entries()) {
    const val = Boolean(currentWebsiteControls[key]);
    if (input.checked !== val) input.checked = val;
  }
  const selectedSet = new Set(currentWebsiteControls.distractingWebsites);
  for (const { input, domains } of distractingSiteInputs.values()) {
    const checked = domains.some((d) => selectedSet.has(d));
    if (input.checked !== checked) input.checked = checked;
  }
  for (const { options, badge, allBtn } of distractingGroupRefs.values()) {
    const selectedCount = options.filter((opt) =>
      opt.domains.some((d) => selectedSet.has(d)),
    ).length;
    const allSelected = options.length > 0 && selectedCount === options.length;
    updateBadge(
      badge,
      selectedCount,
      currentWebsiteControls.blockDistractingWebsites,
    );
    allBtn.setAttribute('aria-pressed', allSelected ? 'true' : 'false');
  }
  if (distractingRefs?.badge) {
    const count = countSelectedDistractingOptions(currentWebsiteControls);
    updateBadge(
      distractingRefs.badge,
      count,
      currentWebsiteControls.blockDistractingWebsites,
    );
  }
  renderCustomSitesList(
    currentWebsiteControls.customWebsites,
    currentWebsiteControls.blockCustomWebsites,
  );
}

function updateWebsiteControl(key, checked) {
  return persistWebsiteControls({
    ...currentWebsiteControls,
    [key]: Boolean(checked),
  });
}

function createSwitch(inputId, dataKey, checked, onChange) {
  const sw = document.createElement('label');
  sw.className = 'yt-switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = inputId;
  if (dataKey) input.dataset.websiteControl = dataKey;
  input.checked = Boolean(checked);
  input.addEventListener('change', () => onChange(input.checked));
  if (dataKey && dataKey !== 'youtubeEnabled') {
    websiteControlInputs.set(dataKey, input);
  }

  const track = document.createElement('span');
  track.className = 'yt-switch-track';
  track.setAttribute('aria-hidden', 'true');
  sw.appendChild(input);
  sw.appendChild(track);
  return sw;
}

function buildCustomWebsiteCard(item, normalized) {
  const { card, body, badge } = createAccordionCard({
    groupKey: item.key,
    title: item.label,
    toggleClass: 'ws-custom-toggle',
    labelClass: 'control-card-label ws-item-label',
    switchId: `ws-ctrl-${item.key}`,
    switchDataKey: item.key,
    switchChecked: normalized[item.key],
    switchAriaLabel: item.label,
    onToggleSwitch: (checked) => {
      void updateWebsiteControl(item.key, checked);
      if (checked && customRefs?.input && !body.hidden) {
        customRefs.input.focus();
      }
    },
  });
  body.classList.add('ws-custom-body');

  const sitesList = document.createElement('div');
  sitesList.className = 'ws-custom-sites';
  sitesList.hidden = true;

  const addRow = document.createElement('div');
  addRow.className = 'ws-custom-add-row';

  const input = document.createElement('input');
  input.id = 'ws-custom-input';
  input.type = 'text';
  input.className = 'ws-custom-input';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = 'Paste website URL (e.g. reddit.com)';
  input.setAttribute('aria-label', 'Website URL to block');
  input.addEventListener('input', () => {
    setCustomFeedback('');
    updateCustomTickReady();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleAddCustomWebsite();
    }
  });

  const tickBtn = document.createElement('button');
  tickBtn.id = 'ws-custom-tick';
  tickBtn.type = 'button';
  tickBtn.className = 'ws-custom-tick';
  tickBtn.setAttribute('aria-label', 'Add website');
  tickBtn.title = 'Add website';
  tickBtn.appendChild(createCheckIcon());
  tickBtn.addEventListener('click', () => {
    handleAddCustomWebsite();
  });

  addRow.appendChild(input);
  addRow.appendChild(tickBtn);

  const feedback = document.createElement('p');
  feedback.id = 'ws-custom-feedback';
  feedback.className = 'ws-custom-feedback';
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;

  body.appendChild(addRow);
  body.appendChild(sitesList);
  body.appendChild(feedback);

  customRefs = {
    card,
    body,
    badge,
    sitesList,
    input,
    tickBtn,
    feedback,
  };
  return card;
}

function toggleDistractingSiteOption(domains, checked) {
  const domainSet = new Set(currentWebsiteControls.distractingWebsites);
  for (const domain of domains) {
    if (checked) domainSet.add(domain);
    else domainSet.delete(domain);
  }
  return persistWebsiteControls({
    ...currentWebsiteControls,
    distractingWebsites: [...domainSet],
  });
}

function toggleDistractingCategoryAll(options) {
  const domainSet = new Set(currentWebsiteControls.distractingWebsites);
  const allSelected =
    options.length > 0 &&
    options.every((opt) => opt.domains.some((d) => domainSet.has(d)));
  for (const opt of options) {
    for (const domain of opt.domains) {
      if (allSelected) domainSet.delete(domain);
      else domainSet.add(domain);
    }
  }
  return persistWebsiteControls({
    ...currentWebsiteControls,
    distractingWebsites: [...domainSet],
  });
}

function buildDistractingWebsiteCard(item, normalized) {
  const { card, body, badge } = createAccordionCard({
    groupKey: item.key,
    title: item.label,
    toggleClass: 'ws-distracting-toggle',
    labelClass: 'control-card-label ws-item-label',
    switchId: `ws-ctrl-${item.key}`,
    switchDataKey: item.key,
    switchChecked: normalized[item.key],
    switchAriaLabel: item.label,
    onToggleSwitch: (checked) => {
      void updateWebsiteControl(item.key, checked);
    },
  });

  const list = document.createElement('div');
  list.className = 'ws-distracting-list';
  distractingGroupDropdowns.length = 0;

  const selectedSet = new Set(normalized.distractingWebsites);
  const categories = [
    ...new Set(DISTRACTING_SITE_OPTIONS.map((o) => o.category)),
  ];

  for (const category of categories) {
    const options = DISTRACTING_SITE_OPTIONS.filter(
      (opt) => opt.category === category,
    );
    const groupId = category.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    const groupCard = document.createElement('div');
    groupCard.className = 'yt-group';
    groupCard.dataset.distractingGroup = groupId;

    const groupHeader = document.createElement('div');
    groupHeader.className = 'ws-dist-group-header';

    const headerBtn = document.createElement('button');
    headerBtn.type = 'button';
    headerBtn.className = 'yt-group-toggle ws-dist-group-toggle';
    headerBtn.dataset.distractingGroupToggle = groupId;
    headerBtn.setAttribute('aria-expanded', 'false');

    const titleWrap = document.createElement('span');
    titleWrap.className = 'yt-group-title';
    const titleText = document.createElement('span');
    titleText.textContent = category;
    const groupBadge = document.createElement('span');
    groupBadge.className = 'yt-group-badge';
    const selectedCount = options.filter((opt) =>
      opt.domains.some((d) => selectedSet.has(d)),
    ).length;
    groupBadge.hidden = selectedCount === 0;
    groupBadge.textContent = selectedCount ? String(selectedCount) : '';
    titleWrap.appendChild(titleText);
    titleWrap.appendChild(groupBadge);

    headerBtn.appendChild(titleWrap);
    headerBtn.appendChild(createChevron());

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'ws-dist-all-btn';
    allBtn.dataset.distractingGroupAll = groupId;
    allBtn.textContent = 'ALL';
    allBtn.hidden = true;
    const allSelected = options.length > 0 && selectedCount === options.length;
    allBtn.setAttribute('aria-pressed', allSelected ? 'true' : 'false');
    allBtn.setAttribute('aria-label', `Select all ${category}`);
    allBtn.addEventListener('click', () => {
      void toggleDistractingCategoryAll(options);
    });

    groupHeader.appendChild(headerBtn);
    groupHeader.appendChild(allBtn);

    const groupBody = document.createElement('div');
    groupBody.className = 'yt-group-body ws-dist-group-body';
    groupBody.hidden = true;

    headerBtn.addEventListener('click', () => {
      const nextExpanded = headerBtn.getAttribute('aria-expanded') !== 'true';
      setDropdownExpanded(
        groupCard,
        headerBtn,
        groupBody,
        nextExpanded,
        distractingGroupDropdowns,
        allBtn,
      );
    });
    distractingGroupDropdowns.push({
      card: groupCard,
      toggleBtn: headerBtn,
      body: groupBody,
      allBtn,
    });

    for (const opt of options) {
      const row = document.createElement('div');
      row.className = 'yt-row';

      const labelWrap = document.createElement('div');
      labelWrap.className = 'yt-row-label-wrap';

      const inputId = `ws-dist-${opt.id}`;
      const label = document.createElement('label');
      label.className = 'yt-row-label';
      label.htmlFor = inputId;
      label.textContent = opt.label;
      labelWrap.appendChild(label);

      const sw = createSwitch(
        inputId,
        null,
        opt.domains.some((d) => selectedSet.has(d)),
        (checked) => {
          void toggleDistractingSiteOption(opt.domains, checked);
        },
      );
      const input = sw.querySelector('input');
      input.dataset.distractingSite = opt.id;
      distractingSiteInputs.set(opt.id, { input, domains: opt.domains });

      row.appendChild(labelWrap);
      row.appendChild(sw);
      groupBody.appendChild(row);
    }

    groupCard.appendChild(groupHeader);
    groupCard.appendChild(groupBody);
    list.appendChild(groupCard);
    distractingGroupRefs.set(groupId, {
      options,
      badge: groupBadge,
      allBtn,
    });
  }

  body.appendChild(list);
  distractingRefs = { card, body, badge };
  return card;
}

function appendWebsiteControlCards(initialControls) {
  if (!controlsListRoot) return;
  websiteControlInputs.clear();
  distractingSiteInputs.clear();
  distractingGroupRefs.clear();
  customRefs = null;
  distractingRefs = null;
  const normalized = normalizeWebsiteControls(initialControls);

  for (const item of WEBSITE_CONTROL_DEFINITIONS) {
    if (item.isCustom) {
      controlsListRoot.appendChild(buildCustomWebsiteCard(item, normalized));
      continue;
    }
    if (item.isDistracting) {
      controlsListRoot.appendChild(
        buildDistractingWebsiteCard(item, normalized),
      );
      continue;
    }

    const row = document.createElement('div');
    row.className = 'control-card ws-item';

    const copy = document.createElement('div');
    copy.className = 'ws-item-copy';

    const inputId = `ws-ctrl-${item.key}`;
    const label = document.createElement('label');
    label.className = 'control-card-label ws-item-label';
    label.htmlFor = inputId;
    label.textContent = item.label;

    copy.appendChild(label);
    if (item.description) {
      const desc = document.createElement('p');
      desc.className = 'ws-item-desc';
      desc.textContent = item.description;
      copy.appendChild(desc);
    }

    const sw = createSwitch(
      inputId,
      item.key,
      normalized[item.key],
      (checked) => {
        void updateWebsiteControl(item.key, checked);
      },
    );

    row.appendChild(copy);
    row.appendChild(sw);
    controlsListRoot.appendChild(row);
  }

  syncWebsiteControlsUi(normalized);
}

// ---- YouTube Controls UI ----
let currentYtControls = ytControlsApi
  ? ytControlsApi.normalizeYoutubeControls(null)
  : null;
const ytGroupInputs = new Map();
const ytGroupRefs = new Map();
let ytRefs = null;
let ytWriteQueue = Promise.resolve();

function persistYoutubeControls(nextControls) {
  currentYtControls = ytControlsApi.normalizeYoutubeControls(nextControls);
  syncYoutubeControlsUi(currentYtControls);
  const snapshot = ytControlsApi.normalizeYoutubeControls(currentYtControls);
  ytWriteQueue = ytWriteQueue.then(async () => {
    await chrome.storage.local.set({ [ytControlsApi.STORAGE_KEY]: snapshot });
  });
  return ytWriteQueue;
}

function updateYoutubeControl(path, checked) {
  if (!ytControlsApi) return Promise.resolve();
  currentYtControls = ytControlsApi.setControlValue(
    currentYtControls,
    path,
    checked,
  );
  syncYoutubeControlsUi(currentYtControls);
  const snapshot = ytControlsApi.normalizeYoutubeControls(currentYtControls);
  ytWriteQueue = ytWriteQueue.then(async () => {
    await chrome.storage.local.set({ [ytControlsApi.STORAGE_KEY]: snapshot });
  });
  return ytWriteQueue;
}

function updateYoutubeEnabled(checked) {
  return persistYoutubeControls({
    ...currentYtControls,
    enabled: Boolean(checked),
  });
}

function resetYoutubeControls() {
  if (!ytControlsApi) return Promise.resolve();
  const clean = ytControlsApi.normalizeYoutubeControls(null);
  syncYoutubeControlsUi(clean);
  ytWriteQueue = ytWriteQueue.then(async () => {
    await chrome.storage.local.set({ [ytControlsApi.STORAGE_KEY]: clean });
  });
  return ytWriteQueue;
}

function registerYtControlInput(path, input) {
  if (!ytGroupInputs.has(path)) ytGroupInputs.set(path, []);
  ytGroupInputs.get(path).push(input);
}

function createYtControlRow(item, controls, subBox, subDropdowns = null) {
  const row = document.createElement('div');
  row.className = 'yt-row';

  const labelWrap = document.createElement('div');
  labelWrap.className = 'yt-row-label-wrap';

  const inputId = `yt-ctrl-${item.path.replace(/\./g, '-')}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;

  if (item.children && item.children.length && subBox) {
    const subBtn = document.createElement('button');
    subBtn.type = 'button';
    subBtn.className = 'yt-sub-toggle';
    subBtn.setAttribute('aria-label', `Toggle ${item.label} options`);
    subBtn.setAttribute('aria-expanded', 'false');
    subBox.hidden = true;
    subBtn.appendChild(createChevron());
    subBtn.addEventListener('click', () => {
      const nextExpanded = subBtn.getAttribute('aria-expanded') !== 'true';
      setDropdownExpanded(subBox, subBtn, subBox, nextExpanded, subDropdowns);
    });
    if (Array.isArray(subDropdowns)) {
      subDropdowns.push({ toggleBtn: subBtn, body: subBox });
    }
    labelWrap.appendChild(subBtn);
  }

  const label = document.createElement('label');
  label.className = 'yt-row-label';
  label.htmlFor = inputId;
  label.textContent = item.label;
  labelWrap.appendChild(label);

  const sw = document.createElement('label');
  sw.className = 'yt-switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = inputId;
  input.dataset.controlPath = item.path;
  input.checked = ytControlsApi.getControlValue(controls, item.path);
  input.addEventListener('change', () => {
    void updateYoutubeControl(item.path, input.checked);
  });
  registerYtControlInput(item.path, input);

  const track = document.createElement('span');
  track.className = 'yt-switch-track';
  track.setAttribute('aria-hidden', 'true');
  sw.appendChild(input);
  sw.appendChild(track);

  row.appendChild(labelWrap);
  row.appendChild(sw);
  return row;
}

function countGroupActive(group, controls) {
  const seen = new Set();
  for (const item of group.controls) {
    if (ytControlsApi.getControlValue(controls, item.path)) seen.add(item.path);
    for (const child of item.children || []) {
      if (ytControlsApi.getControlValue(controls, child.path))
        seen.add(child.path);
    }
  }
  return seen.size;
}

function buildYoutubeGroupsList(groupsList, controls) {
  groupsList.textContent = '';
  ytGroupRefs.clear();
  ytGroupDropdowns.length = 0;

  for (const group of ytControlsApi.YOUTUBE_CONTROL_GROUPS) {
    const groupCard = document.createElement('div');
    groupCard.className = 'yt-group';
    groupCard.dataset.groupId = group.id;

    const headerBtn = document.createElement('button');
    headerBtn.type = 'button';
    headerBtn.className = 'yt-group-toggle';

    const groupActive = countGroupActive(group, controls);
    headerBtn.setAttribute('aria-expanded', 'false');

    const titleWrap = document.createElement('span');
    titleWrap.className = 'yt-group-title';
    const titleText = document.createElement('span');
    titleText.textContent = group.title;
    const badge = document.createElement('span');
    badge.className = 'yt-group-badge';
    badge.hidden = groupActive === 0;
    badge.textContent = groupActive ? String(groupActive) : '';
    titleWrap.appendChild(titleText);
    titleWrap.appendChild(badge);

    headerBtn.appendChild(titleWrap);
    headerBtn.appendChild(createChevron());

    const body = document.createElement('div');
    body.className = 'yt-group-body';
    body.hidden = true;

    headerBtn.addEventListener('click', () => {
      const nextExpanded = headerBtn.getAttribute('aria-expanded') !== 'true';
      setDropdownExpanded(
        groupCard,
        headerBtn,
        body,
        nextExpanded,
        ytGroupDropdowns,
      );
    });
    ytGroupDropdowns.push({ card: groupCard, toggleBtn: headerBtn, body });

    const subDropdowns = [];
    for (const item of group.controls) {
      let subBox = null;
      if (item.children && item.children.length) {
        subBox = document.createElement('div');
        subBox.className = 'yt-subcontrols';
        for (const child of item.children) {
          subBox.appendChild(createYtControlRow(child, controls, null));
        }
      }
      body.appendChild(
        createYtControlRow(item, controls, subBox, subDropdowns),
      );
      if (subBox) body.appendChild(subBox);
    }

    groupCard.appendChild(headerBtn);
    groupCard.appendChild(body);
    groupsList.appendChild(groupCard);
    ytGroupRefs.set(group.id, { badge });
  }
}

function syncYoutubeControlsUi(rawControls) {
  if (!ytControlsApi) return;
  currentYtControls = ytControlsApi.normalizeYoutubeControls(rawControls);

  if (ytRefs?.mainSwitch) {
    ytRefs.mainSwitch.checked = Boolean(currentYtControls.enabled);
  }

  for (const [path, inputs] of ytGroupInputs.entries()) {
    const val = ytControlsApi.getControlValue(currentYtControls, path);
    for (const input of inputs) {
      if (input.checked !== val) input.checked = val;
    }
  }

  for (const group of ytControlsApi.YOUTUBE_CONTROL_GROUPS) {
    const ref = ytGroupRefs.get(group.id);
    if (!ref) continue;
    const count = countGroupActive(group, currentYtControls);
    updateBadge(ref.badge, count, currentYtControls.enabled);
  }

  const total = ytControlsApi.countActiveControls(currentYtControls);
  updateBadge(ytRefs?.badge, total, currentYtControls.enabled);
  if (ytRefs?.resetFooter && ytRefs?.resetBtn) {
    ytRefs.resetFooter.hidden = total === 0;
    ytRefs.resetBtn.hidden = total === 0;
  }
}

function appendYoutubeControlCard(initialControls) {
  if (!ytControlsApi || !controlsListRoot) return;
  ytGroupInputs.clear();
  ytGroupRefs.clear();
  ytRefs = null;

  const normalized = ytControlsApi.normalizeYoutubeControls(initialControls);
  const { card, body, badge, switchInput } = createAccordionCard({
    groupKey: 'youtubeControls',
    title: 'YouTube Control',
    toggleClass: 'yt-custom-toggle',
    switchId: 'yt-ctrl-enabled',
    switchDataKey: 'youtubeEnabled',
    switchChecked: normalized.enabled,
    switchAriaLabel: 'YouTube Control',
    onToggleSwitch: (checked) => {
      void updateYoutubeEnabled(checked);
    },
  });
  card.classList.add('yt-custom-card');
  body.classList.add('yt-custom-body');

  const groupsList = document.createElement('div');
  groupsList.className = 'yt-groups';
  buildYoutubeGroupsList(groupsList, normalized);

  const resetFooter = document.createElement('div');
  resetFooter.className = 'yt-custom-footer';
  resetFooter.hidden = true;

  const resetBtn = document.createElement('button');
  resetBtn.id = 'yt-reset';
  resetBtn.type = 'button';
  resetBtn.className = 'yt-reset';
  resetBtn.textContent = 'Reset';
  resetBtn.hidden = true;
  resetBtn.addEventListener('click', () => {
    void resetYoutubeControls();
  });
  resetFooter.appendChild(resetBtn);

  body.appendChild(groupsList);
  body.appendChild(resetFooter);

  ytRefs = {
    card,
    body,
    badge,
    groupsList,
    mainSwitch: switchInput,
    resetFooter,
    resetBtn,
  };

  controlsListRoot.appendChild(card);
  syncYoutubeControlsUi(normalized);
}

async function initControls() {
  if (!controlsListRoot) return;
  topLevelDropdowns.length = 0;
  distractingGroupDropdowns.length = 0;
  ytGroupDropdowns.length = 0;
  const keys = [WEBSITE_CONTROLS_KEY];
  if (ytControlsApi) keys.push(ytControlsApi.STORAGE_KEY);
  const data = await chrome.storage.local.get(keys);
  controlsListRoot.textContent = '';
  if (ytControlsApi) {
    appendYoutubeControlCard(data?.[ytControlsApi.STORAGE_KEY]);
  }
  appendWebsiteControlCards(data?.[WEBSITE_CONTROLS_KEY]);
}

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (ytControlsApi && changes[ytControlsApi.STORAGE_KEY]) {
      syncYoutubeControlsUi(changes[ytControlsApi.STORAGE_KEY].newValue);
    }
    if (changes[WEBSITE_CONTROLS_KEY]) {
      syncWebsiteControlsUi(changes[WEBSITE_CONTROLS_KEY].newValue);
    }
  });
}

if (incognitoEnableBtn) {
  incognitoEnableBtn.addEventListener('click', () => {
    const extId =
      typeof chrome !== 'undefined' && chrome.runtime?.id
        ? chrome.runtime.id
        : '';
    const url = extId
      ? `chrome://extensions/?id=${extId}`
      : 'chrome://extensions/';
    if (
      typeof chrome !== 'undefined' &&
      typeof chrome.tabs?.create === 'function'
    ) {
      void chrome.tabs.create({ url }).catch(() => {});
    }
  });
}

if (desktopDownloadBtn) {
  desktopDownloadBtn.addEventListener('click', (event) => {
    event.preventDefault();
    if (
      typeof chrome !== 'undefined' &&
      typeof chrome.tabs?.create === 'function'
    ) {
      void chrome.tabs.create({ url: PREELOCK_DOWNLOAD_URL }).catch(() => {
        window.open(PREELOCK_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
      });
      return;
    }
    window.open(PREELOCK_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
  });
}

void initControls();
void show();
void chrome.storage.local
  .get(['token', 'disabled'])
  .then((stored) => {
    const token = typeof stored?.token === 'string' ? stored.token.trim() : '';
    if (!token || stored?.disabled) return;
    return chrome.runtime.sendMessage({ type: 'sync' }).then(() => show());
  })
  .catch(() => {});
// Keep the indicator live while the popup is open.
setInterval(() => {
  void show();
}, 2000);

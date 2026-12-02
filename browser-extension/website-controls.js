// Extension-local Website Controls (custom, distracting & adult site
// categories enforced independently of Preelock desktop session state).
export const WEBSITE_CONTROLS_KEY = 'websiteControls';

export const WEBSITE_CONTROL_DEFINITIONS = [
  {
    key: 'blockDistractingWebsites',
    label: 'Block Distracting Websites',
    description: '',
    isDistracting: true,
  },
  {
    key: 'blockCustomWebsites',
    label: 'Block Custom Websites',
    description: '',
    isCustom: true,
  },
  {
    key: 'blockAdultWebsites',
    label: 'Block Adult Websites',
    description: '',
  },
];

// Initial distracting platforms (sorted canonically for DNR comparison).
// Explicitly excludes YouTube and WhatsApp.
export const DISTRACTING_DOMAINS = Object.freeze([
  'facebook.com',
  'instagram.com',
  'netflix.com',
]);

// Curated selectable distracting & social media options shown inside the
// Block Distracting Websites dropdown (never includes YouTube or WhatsApp).
export const DISTRACTING_SITE_OPTIONS = Object.freeze([
  {
    id: 'instagram',
    label: 'Instagram',
    category: 'Social Media',
    domains: ['instagram.com'],
  },
  {
    id: 'facebook',
    label: 'Facebook',
    category: 'Social Media',
    domains: ['facebook.com'],
  },
  {
    id: 'x',
    label: 'X (Twitter)',
    category: 'Social Media',
    domains: ['x.com', 'twitter.com'],
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    category: 'Social Media',
    domains: ['tiktok.com'],
  },
  {
    id: 'reddit',
    label: 'Reddit',
    category: 'Social Media',
    domains: ['reddit.com'],
  },
  {
    id: 'snapchat',
    label: 'Snapchat',
    category: 'Social Media',
    domains: ['snapchat.com'],
  },
  {
    id: 'threads',
    label: 'Threads',
    category: 'Social Media',
    domains: ['threads.net'],
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    category: 'Social Media',
    domains: ['linkedin.com'],
  },
  {
    id: 'pinterest',
    label: 'Pinterest',
    category: 'Social Media',
    domains: ['pinterest.com'],
  },
  {
    id: 'discord',
    label: 'Discord',
    category: 'Social Media',
    domains: ['discord.com'],
  },
  {
    id: 'telegram',
    label: 'Telegram',
    category: 'Social Media',
    domains: ['telegram.org'],
  },
  {
    id: 'tumblr',
    label: 'Tumblr',
    category: 'Social Media',
    domains: ['tumblr.com'],
  },
  {
    id: 'quora',
    label: 'Quora',
    category: 'Social Media',
    domains: ['quora.com'],
  },
  {
    id: 'bsky',
    label: 'Bluesky',
    category: 'Social Media',
    domains: ['bsky.app'],
  },
  {
    id: 'netflix',
    label: 'Netflix',
    category: 'Streaming',
    domains: ['netflix.com'],
  },
  {
    id: 'twitch',
    label: 'Twitch',
    category: 'Streaming',
    domains: ['twitch.tv'],
  },
  {
    id: 'kick',
    label: 'Kick',
    category: 'Streaming',
    domains: ['kick.com'],
  },
  {
    id: 'primevideo',
    label: 'Prime Video',
    category: 'Streaming',
    domains: ['primevideo.com'],
  },
  {
    id: 'disneyplus',
    label: 'Disney+',
    category: 'Streaming',
    domains: ['disneyplus.com'],
  },
  {
    id: 'hotstar',
    label: 'Hotstar',
    category: 'Streaming',
    domains: ['hotstar.com'],
  },
  {
    id: 'hulu',
    label: 'Hulu',
    category: 'Streaming',
    domains: ['hulu.com'],
  },
  {
    id: 'crunchyroll',
    label: 'Crunchyroll',
    category: 'Streaming',
    domains: ['crunchyroll.com'],
  },
  {
    id: 'spotify',
    label: 'Spotify',
    category: 'Streaming',
    domains: ['spotify.com'],
  },
  {
    id: '9gag',
    label: '9GAG',
    category: 'Streaming',
    domains: ['9gag.com'],
  },
  {
    id: 'roblox',
    label: 'Roblox',
    category: 'Streaming',
    domains: ['roblox.com'],
  },
]);

export const DEFAULT_WEBSITE_CONTROLS = Object.freeze({
  blockCustomWebsites: false,
  customWebsites: [],
  blockDistractingWebsites: false,
  distractingWebsites: [...DISTRACTING_DOMAINS],
  blockAdultWebsites: false,
});

// General-purpose communication and study platforms that automatic Website
// Controls category lists (Adult & Distracting) must never block.
export const WEBSITE_CONTROLS_EXCLUDED_DOMAINS = Object.freeze([
  'youtube.com',
  'youtu.be',
  'whatsapp.com',
]);

export const DISTRACTING_DOMAIN_SET = new Set(DISTRACTING_DOMAINS);

// Dedicated DNR dynamic rule ID ranges, completely disjoint from session rules
// (1..N) so session start/end/reconnect never remove Website Controls rules.
export const DISTRACTING_RULE_ID = 100001;
export const CUSTOM_RULE_ID = 100002;
export const ADULT_RULE_ID_BASE = 101000;
export const ADULT_RULE_ID_MAX = 101999;
export const ADULT_RULE_CHUNK_SIZE = 5000;

// Priority above all session allow/exception rules (2, 5) so enabled local
// category restrictions always enforce additive blocking.
export const WEBSITE_CONTROL_RULE_PRIORITY = 6;

export const WEBSITE_CONTROL_RESOURCE_TYPES = Object.freeze([
  'main_frame',
  'sub_frame',
  'xmlhttprequest',
  'media',
  'websocket',
]);

const VALID_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const SINGLE_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const SECOND_LEVEL_TLDS = new Set([
  'co.uk',
  'org.uk',
  'me.uk',
  'ac.uk',
  'gov.uk',
  'net.uk',
  'co.in',
  'org.in',
  'net.in',
  'gov.in',
  'ac.in',
  'edu.in',
  'firm.in',
  'gen.in',
  'ind.in',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'go.jp',
  'com.br',
  'org.br',
  'net.br',
  'com.mx',
  'org.mx',
  'com.tr',
  'org.tr',
  'com.sg',
  'com.my',
  'co.za',
  'co.nz',
  'co.kr',
  'com.cn',
  'com.tw',
  'com.hk',
  'co.id',
  'com.ar',
  'com.pk',
  'com.bd',
  'com.ng',
  'co.ke',
  'com.eg',
  'com.sa',
  'co.il',
  'com.ua',
  'com.vn',
  'co.th',
  'com.ph',
  'com.pl',
  'com.co',
  'com.pe',
  'com.ve',
  'com.ec',
  'com.uy',
  'com.py',
  'com.bo',
  'com.gt',
  'com.sv',
  'com.hn',
  'com.ni',
  'com.cr',
  'com.pa',
  'com.do',
  'com.pr',
]);

// Multi-tenant / hosting platforms where a subdomain identifies a distinct
// service or site rather than a generic prefix of the root domain.
const SUBDOMAIN_SIGNIFICANT_ROOTS = new Set([
  'google.com',
  'github.io',
  'gitlab.io',
  'netlify.app',
  'vercel.app',
  'pages.dev',
  'herokuapp.com',
  'fly.dev',
  'onrender.com',
  'railway.app',
  'blogspot.com',
  'wordpress.com',
  'substack.com',
  'tumblr.com',
  'notion.site',
  'wixsite.com',
  'webflow.io',
  'firebaseapp.com',
  'web.app',
  'azurewebsites.net',
  'cloudfront.net',
  's3.amazonaws.com',
]);

const STRIP_HOST_PREFIXES = new Set([
  'www',
  'www2',
  'www3',
  'ww',
  'wwww',
  'wwwww',
  'w',
  'wwe',
  'wws',
  'm',
  'mobile',
]);

// Unambiguous invalid TLD typos mapped to canonical TLDs (never real ccTLDs).
const TLD_TYPO_MAP = new Map([
  ['con', 'com'],
  ['cmo', 'com'],
  ['ocm', 'com'],
  ['coom', 'com'],
  ['comm', 'com'],
  ['vom', 'com'],
  ['xom', 'com'],
  ['cim', 'com'],
  ['coim', 'com'],
  ['comn', 'com'],
  ['cpm', 'com'],
  ['clm', 'com'],
  ['ckm', 'com'],
  ['copm', 'com'],
  ['coml', 'com'],
  ['ocmm', 'com'],
  ['ogr', 'org'],
  ['orgg', 'org'],
  ['rog', 'org'],
  ['ogg', 'org'],
  ['orgn', 'org'],
  ['nte', 'net'],
  ['nett', 'net'],
  ['ner', 'net'],
  ['eudu', 'edu'],
  ['eddu', 'edu'],
  ['eduu', 'edu'],
  ['gvo', 'gov'],
  ['govv', 'gov'],
  ['tvv', 'tv'],
  ['ioo', 'io'],
  ['appp', 'app'],
]);

const MULTI_TLD_TYPO_MAP = new Map([
  ['co.ul', 'co.uk'],
  ['co.uj', 'co.uk'],
  ['co.ik', 'co.uk'],
  ['com.auu', 'com.au'],
  ['com.aau', 'com.au'],
  ['co.inn', 'co.in'],
  ['co.iin', 'co.in'],
]);

const KNOWN_POPULAR_DOMAINS = [
  'instagram.com',
  'facebook.com',
  'reddit.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'netflix.com',
  'twitch.tv',
  'discord.com',
  'pinterest.com',
  'linkedin.com',
  'snapchat.com',
  'threads.net',
  'tumblr.com',
  'quora.com',
  '9gag.com',
  'buzzfeed.com',
  'dailymotion.com',
  'vimeo.com',
  'soundcloud.com',
  'spotify.com',
  'hulu.com',
  'disneyplus.com',
  'primevideo.com',
  'crunchyroll.com',
  'roblox.com',
  'steampowered.com',
  'epicgames.com',
  'chess.com',
  'lichess.org',
  'fandom.com',
  'wikipedia.org',
  'medium.com',
  'substack.com',
  'amazon.com',
  'ebay.com',
  'aliexpress.com',
  'flipkart.com',
  'hotstar.com',
  'jiocinema.com',
  'sonyliv.com',
  'zee5.com',
  'espn.com',
  'cricbuzz.com',
  'espncricinfo.com',
  'imdb.com',
  'rottentomatoes.com',
  'letterboxd.com',
  'goodreads.com',
  'kick.com',
  'rumble.com',
  'odysee.com',
  'bsky.app',
  'mastodon.social',
  'telegram.org',
  'chatgpt.com',
  'character.ai',
  'claude.ai',
  'perplexity.ai',
  'pornhub.com',
  'xvideos.com',
  'xhamster.com',
  'xnxx.com',
  'onlyfans.com',
  'chaturbate.com',
  'stripchat.com',
  'youtube.com',
  'whatsapp.com',
  'google.com',
  'github.com',
  'stackoverflow.com',
  'yahoo.com',
  'bing.com',
  'duckduckgo.com',
  'archive.org',
  'craigslist.org',
  'itch.io',
];

const KNOWN_POPULAR_DOMAIN_SET = new Set(KNOWN_POPULAR_DOMAINS);

const SINGLE_WORD_SITE_MAP = new Map([
  ['twitch', 'twitch.tv'],
  ['wikipedia', 'wikipedia.org'],
  ['telegram', 'telegram.org'],
  ['threads', 'threads.net'],
  ['lichess', 'lichess.org'],
  ['bsky', 'bsky.app'],
  ['bluesky', 'bsky.app'],
  ['archive', 'archive.org'],
  ['craigslist', 'craigslist.org'],
  ['itch', 'itch.io'],
  ['claude', 'claude.ai'],
  ['perplexity', 'perplexity.ai'],
  ['character', 'character.ai'],
]);

function splitDomainParts(domain) {
  const labels = domain.split('.');
  if (labels.length >= 3) {
    const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
    if (SECOND_LEVEL_TLDS.has(lastTwo)) {
      return {
        base: labels[labels.length - 3],
        tld: lastTwo,
        prefix: labels.slice(0, labels.length - 3),
      };
    }
  }
  return {
    base: labels[labels.length - 2],
    tld: labels[labels.length - 1],
    prefix: labels.slice(0, labels.length - 2),
  };
}

const KNOWN_DOMAIN_PARTS = KNOWN_POPULAR_DOMAINS.map((domain) => ({
  domain,
  ...splitDomainParts(domain),
}));

function damerauLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function isSingleAdjacentTransposition(a, b) {
  if (a.length !== b.length) return false;
  const diffs = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diffs.push(i);
    if (diffs.length > 2) return false;
  }
  return (
    diffs.length === 2 &&
    diffs[1] === diffs[0] + 1 &&
    a[diffs[0]] === b[diffs[1]] &&
    a[diffs[1]] === b[diffs[0]]
  );
}

function matchKnownDomainTypo(base, tld) {
  let bestDist = Infinity;
  let bestMatches = [];

  for (const entry of KNOWN_DOMAIN_PARTS) {
    if (tld && entry.tld !== tld) continue;
    const target = entry.base;
    if (Math.abs(base.length - target.length) > 2) continue;
    const dist = damerauLevenshtein(base, target);
    if (dist === 0) return entry.domain;

    const sameLen = base.length === target.length;
    const isInsOrDel =
      Math.abs(base.length - target.length) === 1 && dist === 1;
    const isTrans =
      sameLen && dist === 1 && isSingleAdjacentTransposition(base, target);

    let acceptable = false;
    if (base.length >= 5 && (isInsOrDel || isTrans)) {
      acceptable = true;
    } else if (base.length >= 7 && dist === 1) {
      acceptable = true;
    } else if (
      target.length >= 8 &&
      dist === 2 &&
      Math.abs(base.length - target.length) <= 2
    ) {
      acceptable = true;
    }

    if (!acceptable) continue;

    if (dist < bestDist) {
      bestDist = dist;
      bestMatches = [entry.domain];
    } else if (dist === bestDist) {
      bestMatches.push(entry.domain);
    }
  }

  return bestMatches.length === 1 ? bestMatches[0] : null;
}

function reduceToWholeSite(host) {
  const labels = host.split('.');
  if (labels.length < 2) return host;

  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (SECOND_LEVEL_TLDS.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  if (SUBDOMAIN_SIGNIFICANT_ROOTS.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return labels.slice(-2).join('.');
}

// Clean, normalize, and auto-correct minor manual mistakes in a user-entered
// website URL or domain, reducing page URLs to the whole website domain.
export function parseCustomWebsiteInput(raw) {
  if (typeof raw !== 'string') {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Enter a website URL or domain.',
    };
  }

  // Strip invisible characters, outer quotes/brackets, and normalize slashes.
  let s = raw
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .trim()
    .replace(/^[`'"<(\[]+|[`'">)\]]+$/g, '')
    .trim()
    .replace(/\\/g, '/');

  if (!s) {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Enter a website URL or domain.',
    };
  }

  // Reject non-web schemes explicitly.
  if (
    /^(?:javascript|data|vbscript|file|about|chrome|chrome-extension|edge|brave|mailto):/i.test(
      s,
    )
  ) {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Enter a valid website URL (e.g. reddit.com).',
    };
  }

  // Strip repeated or slightly mistyped http/https/ws/ftp scheme prefixes.
  let prev;
  do {
    prev = s;
    s = s
      .replace(
        /^(?:https?|wss?|ftp|ht+p+s?|h+t+ps?|t+tps?|hpt+s?|https?)[;:.,/]*:\/\/+/i,
        '',
      )
      .replace(/^(?:https?|htps|htp)\s*[:;]\s*\/+/i, '')
      .replace(/^(?:https?|htps|htp)\/\//i, '')
      .replace(/^(?:https?|htps|htp):(?=[a-z0-9])/i, '');
  } while (s !== prev);

  // Drop path, query, and fragment so any page URL blocks the whole website.
  const sepMatch = s.search(/[/?#]/);
  let hostPart = sepMatch === -1 ? s : s.slice(0, sepMatch);

  // Strip optional userinfo (user@host).
  const atIdx = hostPart.lastIndexOf('@');
  if (atIdx !== -1) {
    hostPart = hostPart.slice(atIdx + 1);
  }

  // Fix common punctuation/whitespace typos in the host portion.
  hostPart = hostPart
    .trim()
    .replace(/^www\s+/i, 'www.')
    .replace(/\s*\.\s*/g, '.')
    .replace(/[,;:!?]+$/g, '')
    .replace(/:\d+$/, '')
    .replace(/,/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/^\*\./, '')
    .replace(/^\.+|\.+$/g, '')
    .toLowerCase();

  if (!hostPart || /\s/.test(hostPart) || /[^a-z0-9.-]/.test(hostPart)) {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Enter a valid website URL (e.g. reddit.com).',
    };
  }

  if (
    hostPart === 'localhost' ||
    hostPart.endsWith('.localhost') ||
    hostPart.endsWith('.local') ||
    /^(\d+\.)+\d+$/.test(hostPart)
  ) {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Local addresses cannot be blocked.',
    };
  }

  // Single-label input (e.g. "reddit", "twitch", "redditcom", "instagarm").
  if (!hostPart.includes('.')) {
    if (
      !SINGLE_LABEL_RE.test(hostPart) ||
      /^\d+$/.test(hostPart) ||
      hostPart.length < 2
    ) {
      return {
        domain: null,
        correctedFrom: null,
        error: 'Enter a valid website URL (e.g. reddit.com).',
      };
    }
    const strippedWww = hostPart.startsWith('www')
      ? hostPart.slice(3)
      : hostPart;
    for (const entry of KNOWN_DOMAIN_PARTS) {
      const compact = `${entry.base}${entry.tld.replace(/\./g, '')}`;
      if (hostPart === compact || strippedWww === compact) {
        return {
          domain: entry.domain,
          correctedFrom: hostPart,
          error: null,
        };
      }
    }
    if (SINGLE_WORD_SITE_MAP.has(hostPart)) {
      return {
        domain: SINGLE_WORD_SITE_MAP.get(hostPart),
        correctedFrom: null,
        error: null,
      };
    }
    const fuzzySingle = matchKnownDomainTypo(hostPart, null);
    if (fuzzySingle) {
      return {
        domain: fuzzySingle,
        correctedFrom: hostPart,
        error: null,
      };
    }
    hostPart = `${hostPart}.com`;
  }

  // Missing dot after www (e.g. "wwwreddit.com" -> "reddit.com").
  if (hostPart.startsWith('www') && !hostPart.startsWith('www.')) {
    const withoutWww = hostPart.slice(3);
    if (KNOWN_POPULAR_DOMAIN_SET.has(withoutWww)) {
      return {
        domain: withoutWww,
        correctedFrom: hostPart,
        error: null,
      };
    }
  }

  // Strip common www / mobile prefixes when at least 2 labels remain.
  const firstDot = hostPart.indexOf('.');
  if (firstDot > 0) {
    const firstLabel = hostPart.slice(0, firstDot);
    const rest = hostPart.slice(firstDot + 1);
    if (STRIP_HOST_PREFIXES.has(firstLabel) && rest.includes('.')) {
      hostPart = rest;
    }
  }

  // Fix unambiguous invalid TLD typos before reducing subdomains.
  const labels = hostPart.split('.');
  let tldCorrectedFrom = null;
  if (labels.length >= 3) {
    const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
    const fixedMulti = MULTI_TLD_TYPO_MAP.get(lastTwo);
    if (fixedMulti) {
      tldCorrectedFrom = labels.slice(-3).join('.');
      const replacement = fixedMulti.split('.');
      labels.splice(labels.length - 2, 2, ...replacement);
      hostPart = labels.join('.');
    }
  }
  if (!tldCorrectedFrom && labels.length >= 2) {
    const lastLabel = labels[labels.length - 1];
    const fixedTld = TLD_TYPO_MAP.get(lastLabel);
    if (fixedTld) {
      tldCorrectedFrom = reduceToWholeSite(hostPart);
      labels[labels.length - 1] = fixedTld;
      hostPart = labels.join('.');
    }
  }

  // Reduce subdomains (e.g. old.reddit.com, en.wikipedia.org) to the whole site.
  let wholeSite = reduceToWholeSite(hostPart);

  // Re-check local/IP rules after normalization.
  if (
    wholeSite === 'localhost' ||
    wholeSite.endsWith('.localhost') ||
    wholeSite.endsWith('.local') ||
    /^(\d+\.)+\d+$/.test(wholeSite) ||
    wholeSite.length > 253 ||
    !VALID_HOSTNAME_RE.test(wholeSite)
  ) {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Enter a valid website URL (e.g. reddit.com).',
    };
  }

  const finalLabels = wholeSite.split('.');
  const finalTld = finalLabels[finalLabels.length - 1];
  if (finalTld.length < 2 || /^\d+$/.test(finalTld)) {
    return {
      domain: null,
      correctedFrom: null,
      error: 'Enter a valid website URL (e.g. reddit.com).',
    };
  }

  // Check for high-confidence spelling typos in the site name.
  let correctedFrom = tldCorrectedFrom;
  if (!KNOWN_POPULAR_DOMAIN_SET.has(wholeSite)) {
    const { base, tld, prefix } = splitDomainParts(wholeSite);
    if (prefix.length === 0) {
      const fuzzy = matchKnownDomainTypo(base, tld);
      if (fuzzy && fuzzy !== wholeSite) {
        correctedFrom = correctedFrom || wholeSite;
        wholeSite = fuzzy;
      }
    }
  }

  return {
    domain: wholeSite,
    correctedFrom:
      correctedFrom && correctedFrom !== wholeSite ? correctedFrom : null,
    error: null,
  };
}

export function normalizeCustomWebsiteList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase().replace(/\.$/, '');
    if (
      !clean ||
      clean.length > 253 ||
      !VALID_HOSTNAME_RE.test(clean) ||
      clean === 'localhost' ||
      clean.endsWith('.localhost') ||
      clean.endsWith('.local') ||
      /^(\d+\.)+\d+$/.test(clean)
    ) {
      continue;
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function normalizeWebsiteControls(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const distractingWebsites = Array.isArray(input.distractingWebsites)
    ? normalizeCustomWebsiteList(input.distractingWebsites).filter(
        (d) => !isExcludedWebsiteControlsHost(d),
      )
    : [...DISTRACTING_DOMAINS];
  return {
    blockCustomWebsites: Boolean(input.blockCustomWebsites),
    customWebsites: normalizeCustomWebsiteList(input.customWebsites),
    blockDistractingWebsites: Boolean(input.blockDistractingWebsites),
    distractingWebsites,
    blockAdultWebsites: Boolean(input.blockAdultWebsites),
  };
}

export function countSelectedDistractingOptions(controls) {
  const normalized = normalizeWebsiteControls(controls);
  const selectedSet = new Set(normalized.distractingWebsites);
  return DISTRACTING_SITE_OPTIONS.filter((opt) =>
    opt.domains.some((d) => selectedSet.has(d)),
  ).length;
}

export function hasActiveWebsiteControls(controls) {
  const normalized = normalizeWebsiteControls(controls);
  return (
    normalized.blockAdultWebsites ||
    (normalized.blockDistractingWebsites &&
      normalized.distractingWebsites.length > 0) ||
    (normalized.blockCustomWebsites && normalized.customWebsites.length > 0)
  );
}

export function countActiveWebsiteControls(controls) {
  const normalized = normalizeWebsiteControls(controls);
  return (
    (normalized.blockCustomWebsites ? 1 : 0) +
    (normalized.blockDistractingWebsites ? 1 : 0) +
    (normalized.blockAdultWebsites ? 1 : 0)
  );
}

export function isWebsiteControlRuleId(id) {
  return (
    id === DISTRACTING_RULE_ID ||
    id === CUSTOM_RULE_ID ||
    (id >= ADULT_RULE_ID_BASE && id <= ADULT_RULE_ID_MAX)
  );
}

export function isExcludedWebsiteControlsHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/\.$/, '');
  if (!host) return false;
  return WEBSITE_CONTROLS_EXCLUDED_DOMAINS.some(
    (excluded) => host === excluded || host.endsWith('.' + excluded),
  );
}

export function hostMatchesDomainSet(hostname, domainSet) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/\.$/, '');
  if (!host || !domainSet || domainSet.size === 0) return false;
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join('.');
    if (domainSet.has(candidate)) return true;
  }
  return false;
}

// Determine which local Website Controls category blocks `urlString`, or null.
export function websiteControlBlockCategory(
  urlString,
  controls,
  adultDomainSet = null,
) {
  const normalized = normalizeWebsiteControls(controls);
  const hasCustom =
    normalized.blockCustomWebsites && normalized.customWebsites.length > 0;
  const hasDistracting =
    normalized.blockDistractingWebsites &&
    normalized.distractingWebsites.length > 0;
  if (!normalized.blockAdultWebsites && !hasDistracting && !hasCustom) {
    return null;
  }
  let url;
  try {
    url = new URL(urlString || '');
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    return null;
  }
  if (hasCustom) {
    const customSet = new Set(normalized.customWebsites);
    if (hostMatchesDomainSet(hostname, customSet)) {
      return 'website_custom';
    }
  }
  if (isExcludedWebsiteControlsHost(hostname)) {
    return null;
  }
  if (
    normalized.blockAdultWebsites &&
    adultDomainSet &&
    hostMatchesDomainSet(hostname, adultDomainSet)
  ) {
    return 'website_adult';
  }
  if (hasDistracting) {
    const distractingSet = new Set(normalized.distractingWebsites);
    if (hostMatchesDomainSet(hostname, distractingSet)) {
      return 'website_distracting';
    }
  }
  return null;
}

// Compile desired Chromium declarativeNetRequest dynamic rules for active local
// Website Controls. Uses chunked requestDomains rules (10 rules for ~47k domains)
// with excluded platform domains omitted by list construction and safelisting.
export function compileWebsiteControlRules(controls, adultDomains = []) {
  const normalized = normalizeWebsiteControls(controls);
  const rules = [];
  const resourceTypes = [...WEBSITE_CONTROL_RESOURCE_TYPES];

  if (normalized.blockCustomWebsites && normalized.customWebsites.length > 0) {
    rules.push({
      id: CUSTOM_RULE_ID,
      priority: WEBSITE_CONTROL_RULE_PRIORITY,
      action: { type: 'block' },
      condition: {
        requestDomains: [...normalized.customWebsites].sort(),
        resourceTypes,
      },
    });
  }

  if (normalized.blockAdultWebsites && adultDomains.length > 0) {
    for (let i = 0; i < adultDomains.length; i += ADULT_RULE_CHUNK_SIZE) {
      const chunkIndex = Math.floor(i / ADULT_RULE_CHUNK_SIZE);
      const id = ADULT_RULE_ID_BASE + chunkIndex;
      if (id > ADULT_RULE_ID_MAX) break;
      const chunk = adultDomains.slice(i, i + ADULT_RULE_CHUNK_SIZE);
      if (!chunk.length) continue;
      rules.push({
        id,
        priority: WEBSITE_CONTROL_RULE_PRIORITY,
        action: { type: 'block' },
        condition: {
          requestDomains: chunk,
          resourceTypes,
        },
      });
    }
  }

  if (
    normalized.blockDistractingWebsites &&
    normalized.distractingWebsites.length > 0
  ) {
    rules.push({
      id: DISTRACTING_RULE_ID,
      priority: WEBSITE_CONTROL_RULE_PRIORITY,
      action: { type: 'block' },
      condition: {
        requestDomains: [...normalized.distractingWebsites].sort(),
        resourceTypes,
      },
    });
  }

  return rules;
}

import { describe, expect, it } from 'vitest';
import {
  ADULT_DOMAINS_DATA,
  ADULT_DOMAIN_LIST_METADATA,
} from './adult-domains.js';
import {
  ADULT_RULE_ID_BASE,
  CUSTOM_RULE_ID,
  DISTRACTING_DOMAINS,
  DISTRACTING_RULE_ID,
  DISTRACTING_SITE_OPTIONS,
  WEBSITE_CONTROL_DEFINITIONS,
  WEBSITE_CONTROL_RULE_PRIORITY,
  compileWebsiteControlRules,
  countActiveWebsiteControls,
  countSelectedDistractingOptions,
  isExcludedWebsiteControlsHost,
  isWebsiteControlRuleId,
  normalizeWebsiteControls,
  parseCustomWebsiteInput,
  websiteControlBlockCategory,
} from './website-controls.js';

describe('Website Controls configuration, domain lists, and DNR compilation', () => {
  const adultDomains = ADULT_DOMAINS_DATA.split(' ').filter(Boolean);
  const adultSet = new Set(adultDomains);

  it('ships an offline MIT-licensed adult domain blocklist covering known adult sites without platform false positives', () => {
    expect(ADULT_DOMAIN_LIST_METADATA.license).toBe('MIT');
    expect(adultDomains.length).toBe(ADULT_DOMAIN_LIST_METADATA.count);
    expect(adultDomains.length).toBeGreaterThan(40000);

    // Core desktop adult domains must all be covered.
    for (const host of [
      'pornhub.com',
      'xvideos.com',
      'xnxx.com',
      'xhamster.com',
      'redtube.com',
      'youporn.com',
      'brazzers.com',
      'chaturbate.com',
      'stripchat.com',
      'livejasmin.com',
      'cam4.com',
      'onlyfans.com',
    ]) {
      expect(adultSet.has(host)).toBe(true);
    }

    // YouTube, WhatsApp, distracting apps, and mainstream dev/study tools stay excluded.
    for (const safe of [
      'youtube.com',
      'youtu.be',
      'whatsapp.com',
      'instagram.com',
      'facebook.com',
      'netflix.com',
      'google.com',
      'github.com',
      'wikipedia.org',
      'reddit.com',
      'x.com',
      'twitter.com',
    ]) {
      expect(adultSet.has(safe)).toBe(false);
    }
  });

  it('defines Distracting Websites strictly around initial list and excludes YouTube and WhatsApp', () => {
    expect(DISTRACTING_DOMAINS).toEqual([
      'facebook.com',
      'instagram.com',
      'netflix.com',
    ]);
    expect(isExcludedWebsiteControlsHost('youtube.com')).toBe(true);
    expect(isExcludedWebsiteControlsHost('www.youtube.com')).toBe(true);
    expect(isExcludedWebsiteControlsHost('m.youtube.com')).toBe(true);
    expect(isExcludedWebsiteControlsHost('youtu.be')).toBe(true);
    expect(isExcludedWebsiteControlsHost('whatsapp.com')).toBe(true);
    expect(isExcludedWebsiteControlsHost('web.whatsapp.com')).toBe(true);
    expect(isExcludedWebsiteControlsHost('instagram.com')).toBe(false);
  });

  it('matches domains and subdomains cleanly by enabled category', () => {
    const adultOnly = {
      blockAdultWebsites: true,
      blockDistractingWebsites: false,
    };
    expect(
      websiteControlBlockCategory(
        'https://pornhub.com/view',
        adultOnly,
        adultSet,
      ),
    ).toBe('website_adult');
    expect(
      websiteControlBlockCategory(
        'https://www.xvideos.com/',
        adultOnly,
        adultSet,
      ),
    ).toBe('website_adult');
    expect(
      websiteControlBlockCategory(
        'https://www.instagram.com/',
        adultOnly,
        adultSet,
      ),
    ).toBe(null);
    expect(
      websiteControlBlockCategory(
        'https://www.youtube.com/',
        adultOnly,
        adultSet,
      ),
    ).toBe(null);
    expect(
      websiteControlBlockCategory(
        'https://web.whatsapp.com/',
        adultOnly,
        adultSet,
      ),
    ).toBe(null);

    const distractingOnly = {
      blockAdultWebsites: false,
      blockDistractingWebsites: true,
    };
    expect(
      websiteControlBlockCategory(
        'https://www.instagram.com/reels/',
        distractingOnly,
        adultSet,
      ),
    ).toBe('website_distracting');
    expect(
      websiteControlBlockCategory(
        'https://m.facebook.com/',
        distractingOnly,
        adultSet,
      ),
    ).toBe('website_distracting');
    expect(
      websiteControlBlockCategory(
        'https://www.netflix.com/browse',
        distractingOnly,
        adultSet,
      ),
    ).toBe('website_distracting');
    expect(
      websiteControlBlockCategory(
        'https://www.youtube.com/watch?v=x',
        distractingOnly,
        adultSet,
      ),
    ).toBe(null);
    expect(
      websiteControlBlockCategory(
        'https://web.whatsapp.com/',
        distractingOnly,
        adultSet,
      ),
    ).toBe(null);
    expect(
      websiteControlBlockCategory(
        'https://www.pornhub.com/',
        distractingOnly,
        adultSet,
      ),
    ).toBe(null);
    expect(
      websiteControlBlockCategory(
        'http://127.0.0.1:47832/sync',
        {
          blockAdultWebsites: true,
          blockDistractingWebsites: true,
        },
        adultSet,
      ),
    ).toBe(null);
  });

  it('compiles disjoint, quota-safe DNR rules with additive priority above session allows', () => {
    expect(
      compileWebsiteControlRules(normalizeWebsiteControls(null), adultDomains),
    ).toEqual([]);
    expect(countActiveWebsiteControls({ blockAdultWebsites: true })).toBe(1);

    const both = compileWebsiteControlRules(
      { blockAdultWebsites: true, blockDistractingWebsites: true },
      adultDomains,
    );
    expect(both.length).toBeLessThan(20); // well within MV3 dynamic rule limits
    expect(both.every((r) => isWebsiteControlRuleId(r.id))).toBe(true);
    expect(
      both.every((r) => r.priority === WEBSITE_CONTROL_RULE_PRIORITY),
    ).toBe(true);
    expect(both.every((r) => r.action.type === 'block')).toBe(true);

    const distractingRule = both.find((r) => r.id === DISTRACTING_RULE_ID);
    expect(distractingRule).toBeDefined();
    expect(distractingRule.condition.requestDomains).toEqual([
      'facebook.com',
      'instagram.com',
      'netflix.com',
    ]);

    const adultRules = both.filter((r) => r.id >= ADULT_RULE_ID_BASE);
    expect(adultRules.length).toBe(Math.ceil(adultDomains.length / 5000));
    const flatDomains = adultRules.flatMap((r) => r.condition.requestDomains);
    expect(flatDomains.length).toBe(adultDomains.length);
  });

  it('orders Website Controls as Distracting, Custom, then Adult', () => {
    expect(WEBSITE_CONTROL_DEFINITIONS.map((d) => d.key)).toEqual([
      'blockDistractingWebsites',
      'blockCustomWebsites',
      'blockAdultWebsites',
    ]);
  });

  it('parses full page URLs to whole websites and repairs unambiguous manual URL typos', () => {
    // Page URLs collapse to whole site domain
    expect(
      parseCustomWebsiteInput(
        'https://www.reddit.com/r/videos/comments/12345/?utm_source=share#top',
      ),
    ).toEqual({ domain: 'reddit.com', correctedFrom: null, error: null });
    expect(
      parseCustomWebsiteInput('https://old.reddit.com/r/programming'),
    ).toEqual({ domain: 'reddit.com', correctedFrom: null, error: null });
    expect(
      parseCustomWebsiteInput('https://en.wikipedia.org/wiki/TypeScript'),
    ).toEqual({ domain: 'wikipedia.org', correctedFrom: null, error: null });
    expect(parseCustomWebsiteInput('https://www.bbc.co.uk/news/world')).toEqual(
      { domain: 'bbc.co.uk', correctedFrom: null, error: null },
    );
    expect(
      parseCustomWebsiteInput('https://docs.google.com/document/d/abc'),
    ).toEqual({
      domain: 'docs.google.com',
      correctedFrom: null,
      error: null,
    });

    // Scheme & punctuation mistakes
    expect(parseCustomWebsiteInput('htps://www.reddit.com/r/all')).toEqual({
      domain: 'reddit.com',
      correctedFrom: null,
      error: null,
    });
    expect(parseCustomWebsiteInput('https//x.com/home')).toEqual({
      domain: 'x.com',
      correctedFrom: null,
      error: null,
    });
    expect(parseCustomWebsiteInput('www,netflix,com/browse')).toEqual({
      domain: 'netflix.com',
      correctedFrom: null,
      error: null,
    });
    expect(
      parseCustomWebsiteInput('  "https:\\\\www.twitch.tv\\directory" '),
    ).toEqual({
      domain: 'twitch.tv',
      correctedFrom: null,
      error: null,
    });

    // TLD & spelling typos on known sites
    expect(parseCustomWebsiteInput('reddit.con')).toEqual({
      domain: 'reddit.com',
      correctedFrom: 'reddit.con',
      error: null,
    });
    expect(
      parseCustomWebsiteInput('https://www.instagarm.com/reels/123'),
    ).toEqual({
      domain: 'instagram.com',
      correctedFrom: 'instagarm.com',
      error: null,
    });
    expect(parseCustomWebsiteInput('facebok.com')).toEqual({
      domain: 'facebook.com',
      correctedFrom: 'facebok.com',
      error: null,
    });
    expect(parseCustomWebsiteInput('redditt.com')).toEqual({
      domain: 'reddit.com',
      correctedFrom: 'redditt.com',
      error: null,
    });
    expect(parseCustomWebsiteInput('twich')).toEqual({
      domain: 'twitch.tv',
      correctedFrom: 'twich',
      error: null,
    });
    expect(parseCustomWebsiteInput('www.bbc.co.ul/sport')).toEqual({
      domain: 'bbc.co.uk',
      correctedFrom: 'bbc.co.ul',
      error: null,
    });

    // Distinct valid short or real websites must NOT be rewritten
    expect(parseCustomWebsiteInput('kick.com')).toEqual({
      domain: 'kick.com',
      correctedFrom: null,
      error: null,
    });
    expect(parseCustomWebsiteInput('reddot.com')).toEqual({
      domain: 'reddot.com',
      correctedFrom: null,
      error: null,
    });

    // Invalid / local addresses rejected cleanly
    expect(parseCustomWebsiteInput('').domain).toBeNull();
    expect(parseCustomWebsiteInput('not a valid url').domain).toBeNull();
    expect(parseCustomWebsiteInput('http://localhost:3000').domain).toBeNull();
    expect(parseCustomWebsiteInput('http://127.0.0.1:47832').domain).toBeNull();
  });

  it('compiles and evaluates custom website blocking independently of adult and distracting rules', () => {
    const customControls = normalizeWebsiteControls({
      blockCustomWebsites: true,
      customWebsites: ['reddit.com', 'twitch.tv'],
    });

    expect(
      websiteControlBlockCategory(
        'https://old.reddit.com/r/all',
        customControls,
      ),
    ).toBe('website_custom');
    expect(
      websiteControlBlockCategory(
        'https://www.twitch.tv/streamer',
        customControls,
      ),
    ).toBe('website_custom');
    expect(
      websiteControlBlockCategory(
        'https://github.com/preelock',
        customControls,
      ),
    ).toBeNull();

    const rules = compileWebsiteControlRules(customControls, adultDomains);
    expect(rules).toHaveLength(1);
    expect(rules[0].id).toBe(CUSTOM_RULE_ID);
    expect(isWebsiteControlRuleId(CUSTOM_RULE_ID)).toBe(true);
    expect(rules[0].condition.requestDomains).toEqual([
      'reddit.com',
      'twitch.tv',
    ]);

    // Turning off custom toggle stops enforcement without losing saved sites
    const disabledControls = normalizeWebsiteControls({
      ...customControls,
      blockCustomWebsites: false,
    });
    expect(disabledControls.customWebsites).toEqual([
      'reddit.com',
      'twitch.tv',
    ]);
    expect(
      websiteControlBlockCategory('https://reddit.com/', disabledControls),
    ).toBeNull();
    expect(compileWebsiteControlRules(disabledControls, adultDomains)).toEqual(
      [],
    );
  });

  it('supports customizable distracting websites selection while keeping YouTube and WhatsApp excluded', () => {
    for (const opt of DISTRACTING_SITE_OPTIONS) {
      for (const domain of opt.domains) {
        expect(isExcludedWebsiteControlsHost(domain)).toBe(false);
      }
    }

    const customDistracting = normalizeWebsiteControls({
      blockDistractingWebsites: true,
      distractingWebsites: [
        'tiktok.com',
        'x.com',
        'twitter.com',
        'youtube.com',
      ],
    });
    expect(customDistracting.distractingWebsites).toEqual([
      'tiktok.com',
      'x.com',
      'twitter.com',
    ]);
    expect(countSelectedDistractingOptions(customDistracting)).toBe(2);

    expect(
      websiteControlBlockCategory(
        'https://www.tiktok.com/@creator',
        customDistracting,
      ),
    ).toBe('website_distracting');
    expect(
      websiteControlBlockCategory('https://x.com/home', customDistracting),
    ).toBe('website_distracting');
    expect(
      websiteControlBlockCategory(
        'https://www.instagram.com/',
        customDistracting,
      ),
    ).toBeNull();

    const rules = compileWebsiteControlRules(customDistracting, adultDomains);
    expect(rules).toHaveLength(1);
    expect(rules[0].id).toBe(DISTRACTING_RULE_ID);
    expect(rules[0].condition.requestDomains).toEqual([
      'tiktok.com',
      'twitter.com',
      'x.com',
    ]);

    // Turning off master switch keeps selections intact and clears DNR rule.
    const toggledOff = normalizeWebsiteControls({
      ...customDistracting,
      blockDistractingWebsites: false,
    });
    expect(toggledOff.distractingWebsites).toEqual([
      'tiktok.com',
      'x.com',
      'twitter.com',
    ]);
    expect(compileWebsiteControlRules(toggledOff, adultDomains)).toEqual([]);
  });
});

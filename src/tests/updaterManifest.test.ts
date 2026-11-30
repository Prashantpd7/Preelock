import { describe, expect, it } from 'vitest';
import {
  buildUpdaterManifest,
  evaluateRequiredFlip,
  FLIP_DELAY_MS,
  WEBSITE_DOWNLOADS_BASE,
} from '../../scripts/updater-manifest.mjs';

describe('updater-manifest release and 48h flip helpers', () => {
  it('builds updates.json pointing to the public website with required=false', () => {
    const manifest = buildUpdaterManifest({
      version: '0.5.22',
      notes: '  Release notes body  ',
      pubDate: '2026-11-30T00:00:00.000Z',
      signatures: {
        'darwin-aarch64': 'arm-sig',
        'darwin-x86_64': 'intel-sig',
        'windows-x86_64': 'win-sig',
      },
    });

    expect(manifest.version).toBe('0.5.22');
    expect(manifest.required).toBe(false);
    expect(manifest.notes).toBe('Release notes body');
    expect(manifest.platforms['darwin-aarch64']).toEqual({
      signature: 'arm-sig',
      url: `${WEBSITE_DOWNLOADS_BASE}/Preelock-macOS-Apple-Silicon.app.tar.gz`,
    });
    expect(manifest.platforms['darwin-x86_64']).toEqual({
      signature: 'intel-sig',
      url: `${WEBSITE_DOWNLOADS_BASE}/Preelock-macOS-Intel.app.tar.gz`,
    });
    expect(manifest.platforms['windows-x86_64']).toEqual({
      signature: 'win-sig',
      url: `${WEBSITE_DOWNLOADS_BASE}/Preelock-Windows-Setup.exe`,
    });
  });

  it('throws loudly if any platform signature is missing', () => {
    expect(() =>
      buildUpdaterManifest({
        version: '0.5.22',
        notes: 'Notes',
        signatures: {
          'darwin-aarch64': 'arm-sig',
          'darwin-x86_64': 'intel-sig',
          'windows-x86_64': '   ',
        },
      }),
    ).toThrow(/windows-x86_64/);
  });

  it('keeps required=false before 48 hours and flips to true at 48 hours for matching latest version', () => {
    const pubDate = '2026-11-30T00:00:00.000Z';
    const pubMs = Date.parse(pubDate);
    const manifest = buildUpdaterManifest({
      version: '0.5.22',
      notes: 'Notes',
      pubDate,
      signatures: {
        'darwin-aarch64': 'a',
        'darwin-x86_64': 'b',
        'windows-x86_64': 'c',
      },
    });

    const tooEarly = evaluateRequiredFlip({
      manifest,
      latestReleaseVersion: 'v0.5.22',
      nowMs: pubMs + FLIP_DELAY_MS - 1_000,
    });
    expect(tooEarly.shouldFlip).toBe(false);
    expect(tooEarly.manifest.required).toBe(false);

    const due = evaluateRequiredFlip({
      manifest,
      latestReleaseVersion: 'v0.5.22',
      nowMs: pubMs + FLIP_DELAY_MS,
    });
    expect(due.shouldFlip).toBe(true);
    expect(due.manifest.required).toBe(true);

    const alreadyFlipped = evaluateRequiredFlip({
      manifest: due.manifest,
      latestReleaseVersion: '0.5.22',
      nowMs: pubMs + FLIP_DELAY_MS + 3_600_000,
    });
    expect(alreadyFlipped.shouldFlip).toBe(false);
  });

  it('refuses to flip if updates.json version does not match latest release', () => {
    const pubDate = '2026-11-20T00:00:00.000Z';
    const manifest = buildUpdaterManifest({
      version: '0.5.22',
      notes: 'Notes',
      pubDate,
      signatures: {
        'darwin-aarch64': 'a',
        'darwin-x86_64': 'b',
        'windows-x86_64': 'c',
      },
    });

    expect(() =>
      evaluateRequiredFlip({
        manifest,
        latestReleaseVersion: 'v0.5.23',
        nowMs: Date.parse(pubDate) + FLIP_DELAY_MS + 1_000,
      }),
    ).toThrow(/does not match latest GitHub release/);
  });
});

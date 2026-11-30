export const WEBSITE_DOWNLOADS_BASE: string;
export const FLIP_DELAY_MS: number;

export interface PlatformEntry {
  signature: string;
  url: string;
}

export interface UpdaterManifest {
  version: string;
  notes: string;
  pub_date: string;
  required: boolean;
  platforms: Record<string, PlatformEntry>;
}

export function normalizeVersion(raw: string): string;
export function buildUpdaterManifest(opts: {
  version: string;
  notes: string;
  pubDate?: string;
  baseUrl?: string;
  required?: boolean;
  signatures: Record<string, string>;
}): UpdaterManifest;

export function evaluateRequiredFlip(opts: {
  manifest: UpdaterManifest;
  latestReleaseVersion: string;
  nowMs?: number;
  delayMs?: number;
}): {
  shouldFlip: boolean;
  reason: string;
  manifest: UpdaterManifest;
};

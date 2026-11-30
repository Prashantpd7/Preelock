import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const WEBSITE_DOWNLOADS_BASE = 'https://preelock.vercel.app/downloads';
export const FLIP_DELAY_MS = 48 * 60 * 60 * 1000;

export function normalizeVersion(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^v/i, '');
}

export function buildUpdaterManifest({
  version,
  notes,
  pubDate = new Date().toISOString(),
  baseUrl = WEBSITE_DOWNLOADS_BASE,
  required = false,
  signatures,
}) {
  const cleanVersion = normalizeVersion(version);
  if (!/^\d+\.\d+\.\d+$/.test(cleanVersion)) {
    throw new Error(`Invalid release version "${version}" for updates.json`);
  }
  const cleanBase = String(baseUrl).replace(/\/+$/, '');
  if (!cleanBase.startsWith('https://')) {
    throw new Error(`Updater download base URL must use HTTPS: ${cleanBase}`);
  }
  const targets = [
    ['darwin-aarch64', 'Preelock-macOS-Apple-Silicon.app.tar.gz'],
    ['darwin-x86_64', 'Preelock-macOS-Intel.app.tar.gz'],
    ['windows-x86_64', 'Preelock-Windows-Setup.exe'],
  ];
  const platforms = {};
  for (const [target, file] of targets) {
    const sig = String(signatures?.[target] ?? '').trim();
    if (!sig) {
      throw new Error(`Missing updater signature for platform ${target}`);
    }
    platforms[target] = {
      signature: sig,
      url: `${cleanBase}/${file}`,
    };
  }
  return {
    version: cleanVersion,
    notes: String(notes ?? '').trim(),
    pub_date: pubDate,
    required: Boolean(required),
    platforms,
  };
}

export function evaluateRequiredFlip({
  manifest,
  latestReleaseVersion,
  nowMs = Date.now(),
  delayMs = FLIP_DELAY_MS,
}) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Invalid updates.json manifest object.');
  }
  const manifestVersion = normalizeVersion(manifest.version);
  const latestVersion = normalizeVersion(latestReleaseVersion);
  if (!manifestVersion) {
    throw new Error('updates.json is missing a valid version field.');
  }
  if (!latestVersion) {
    throw new Error('Latest GitHub release version is empty.');
  }
  if (manifestVersion !== latestVersion) {
    throw new Error(
      `updates.json version (${manifestVersion}) does not match latest GitHub release (${latestVersion}); refusing to flip required.`,
    );
  }
  if (manifest.required === true) {
    return {
      shouldFlip: false,
      reason: `Version ${manifestVersion} is already marked required=true.`,
      manifest,
    };
  }
  const pubMs = Date.parse(String(manifest.pub_date ?? ''));
  if (!Number.isFinite(pubMs)) {
    throw new Error(`Invalid pub_date in updates.json: "${manifest.pub_date}"`);
  }
  const elapsedMs = nowMs - pubMs;
  if (elapsedMs < delayMs) {
    const remainingHours = ((delayMs - elapsedMs) / (60 * 60 * 1000)).toFixed(
      2,
    );
    return {
      shouldFlip: false,
      reason: `Version ${manifestVersion} is ${remainingHours}h away from the 48h mandatory flip.`,
      manifest,
    };
  }
  return {
    shouldFlip: true,
    reason: `48h elapsed since ${manifest.pub_date}; flipping required=true for ${manifestVersion}.`,
    manifest: {
      ...manifest,
      required: true,
    },
  };
}

function readArg(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1 || index + 1 >= process.argv.length) return '';
  return process.argv[index + 1];
}

function runCli() {
  const command = process.argv[2];
  if (command === 'generate') {
    const version = readArg('--version') || process.env.VERSION || '';
    const notesPath = readArg('--notes-file');
    const outPath = readArg('--out') || 'updates.json';
    const armSigPath = readArg('--arm-sig');
    const intelSigPath = readArg('--intel-sig');
    const winSigPath = readArg('--win-sig');
    const baseUrl = readArg('--base-url') || WEBSITE_DOWNLOADS_BASE;
    const notes = notesPath ? fs.readFileSync(notesPath, 'utf8') : '';
    const signatures = {
      'darwin-aarch64': fs.readFileSync(armSigPath, 'utf8'),
      'darwin-x86_64': fs.readFileSync(intelSigPath, 'utf8'),
      'windows-x86_64': fs.readFileSync(winSigPath, 'utf8'),
    };
    const manifest = buildUpdaterManifest({
      version,
      notes,
      baseUrl,
      required: false,
      signatures,
    });
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
    process.stdout.write(`Generated ${outPath} for v${manifest.version}\n`);
    return;
  }

  if (command === 'flip') {
    const manifestPath = readArg('--manifest');
    const latestVersion = readArg('--latest-version');
    const githubOutput = process.env.GITHUB_OUTPUT;
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    const result = evaluateRequiredFlip({
      manifest,
      latestReleaseVersion: latestVersion,
    });
    process.stdout.write(`${result.reason}\n`);
    if (result.shouldFlip) {
      fs.writeFileSync(
        manifestPath,
        `${JSON.stringify(result.manifest, null, 2)}\n`,
      );
    }
    if (githubOutput) {
      fs.appendFileSync(
        githubOutput,
        `flipped=${result.shouldFlip}\nversion=${normalizeVersion(result.manifest.version)}\n`,
      );
    }
    return;
  }

  throw new Error('Usage: updater-manifest.mjs <generate|flip> [options]');
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli();
}

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const hasConfigOverride = args.some(
  (arg) => arg === '--config' || arg === '-c' || arg.startsWith('--config='),
);
// Without a signing key, updater artifacts must be disabled. Pass the
// override as a config FILE, not an inline JSON string: on Windows the build
// runs through cmd.exe (shell: true), which strips the double quotes out of
// the JSON, so Tauri receives {bundle:{createUpdaterArtifacts:false}} and
// fails to parse it. A file path has no quotes to strip, on any platform.
let finalArgs = args;
if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !hasConfigOverride) {
  const configDir = mkdtempSync(join(tmpdir(), 'preelock-tauri-config-'));
  const configPath = join(configDir, 'tauri.config.json');
  writeFileSync(
    configPath,
    JSON.stringify({ bundle: { createUpdaterArtifacts: false } }),
  );
  finalArgs = ['--config', configPath, ...args];
}
const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const env = { ...process.env };
if (
  env.TAURI_SIGNING_PRIVATE_KEY &&
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined
) {
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '';
}
const res = spawnSync(command, ['tauri', 'build', ...finalArgs], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env,
});

if (res.error) {
  process.stderr.write(`Desktop build error: ${res.error.message}\n`);
  process.exit(1);
}

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

if (process.platform === 'darwin') {
  const signRes = spawnSync('bash', ['scripts/sign-stable-dr.sh'], {
    stdio: 'inherit',
  });
  if (signRes.status !== 0) {
    process.exit(signRes.status ?? 1);
  }
}

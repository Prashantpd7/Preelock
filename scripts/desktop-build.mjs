import { spawnSync } from 'node:child_process';
import process from 'node:process';

const args = process.argv.slice(2);
const hasConfigOverride = args.some(
  (arg) => arg === '--config' || arg === '-c' || arg.startsWith('--config='),
);
const finalArgs =
  !process.env.TAURI_SIGNING_PRIVATE_KEY && !hasConfigOverride
    ? [
        '--config',
        JSON.stringify({ bundle: { createUpdaterArtifacts: false } }),
        ...args,
      ]
    : args;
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

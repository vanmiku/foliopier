import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bundledCodex } from './codex-native-queue.mjs';
import { codexDesktopDaemon } from './codex-daemon.mjs';
import { HOME } from './store.mjs';
import { nodePath } from './sys.mjs';

export function isDesktopAppServer(args) {
  return args.includes('app-server') && args.includes('--analytics-default-enabled')
    && !args.includes('--print-startup-config')
    && !args.some(a => a === '--listen' || a.startsWith('--listen='));
}

const quote = s => "'" + s.replaceAll("'", "'\"'\"'") + "'";
const launcherName = 'foliopier-codex-launcher';
const bridgeScript = fileURLToPath(new URL('../bin/codex-desktop-bridge.mjs', import.meta.url));

function writeLauncher(binary) {
  const folder = path.join(HOME, 'bin');
  const file = path.join(folder, launcherName);
  fs.mkdirSync(folder, { recursive: true });
  const prior = fs.lstatSync(file, { throwIfNoEntry: false });
  if (prior && (!prior.isFile() || prior.uid !== process.getuid()
    || !fs.readFileSync(file, 'utf8').includes('/bin/codex-desktop-bridge.mjs')))
    throw Error('launcher-path-taken');
  const content = '#!/bin/sh\nexport FOLIOPIER_CODEX_BINARY=' + quote(binary)
    + '\nexec ' + quote(nodePath()) + ' ' + quote(bridgeScript) + ' "$@"\n';
  const staging = fs.mkdtempSync(path.join(folder, '.codex-live-'));
  try {
    const temp = path.join(staging, launcherName);
    fs.writeFileSync(temp, content, { mode: 0o700 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return file;
}

export async function launchCodexLive() {
  if (process.platform !== 'darwin') return 'mac-only';
  const binary = bundledCodex();
  if (!binary) return 'not-installed';
  const app = binary.split('/Contents/Resources/codex-cli/')[0];
  const processes = spawnSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 5000 });
  if (processes.status !== 0) return 'launch-failed';
  if (processes.stdout.split('\n').some(line => line.trim().startsWith(app + '/Contents/MacOS/'))) {
    try {
      await codexDesktopDaemon.connect();
      return 'already-connected';
    } catch {
      return 'app-running';
    } finally {
      codexDesktopDaemon.close();
    }
  }
  let launcher;
  try {
    launcher = writeLauncher(binary);
  } catch (e) {
    return e.message === 'launcher-path-taken' ? e.message : 'launch-failed';
  }
  const result = spawnSync('/usr/bin/open', ['--env', 'CODEX_CLI_PATH=' + launcher, '-a', app],
    { stdio: 'ignore', timeout: 10000 });
  return result.status === 0 ? 'launched' : 'launch-failed';
}

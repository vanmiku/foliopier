// An agent's sandbox can block FolioPier AI: writing to its own folders (~/.mydash: data, state, config) or connecting to 127.0.0.1.
// macOS sandboxes (Seatbelt, used by Codex, Antigravity, WorkBuddy and DeepSeek Harness) report EPERM; others EACCES or EROFS.
// Each agent's own allow rule is written by `foliopier integrate` (lib/agent-adapters); this only makes a block recognisable.
// A refusal anywhere else (a file the user asked to publish, say) is an ordinary permission error and is reported as one.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, DATA_DIR } from './store.mjs';
import { t } from './i18n.mjs';

const BLOCKED = new Set(['EPERM', 'EACCES', 'EROFS']);
// a connection refused by the sandbox: a fetch error (its code is on its cause), or the code string serverAlive() returns for one
export const loopbackBlocked = e => BLOCKED.has(String((typeof e === 'string' ? e : e?.cause?.code) || ''));
let roots = null;
const ourRoots = () => (roots ||= [...new Set([HOME, DATA_DIR].flatMap(r => { try { return [r, fs.realpathSync(r)]; } catch { return [r]; } }))]);
const inside = (p, root) => { const rel = path.relative(root, path.resolve(p)); return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
// a file operation refused inside FolioPier AI's own folders
export const storageBlocked = e => BLOCKED.has(String(e?.code || '')) && [e.path, e.dest].some(p => typeof p === 'string' && p && ourRoots().some(r => inside(p, r)));
export const sandboxBlocked = e => loopbackBlocked(e) || storageBlocked(e);
export const sandboxHint = () => t('An agent sandbox is probably blocking FolioPier AI (its data folder or 127.0.0.1). Run this foliopier command again outside the sandbox, using your tool’s way to run a command unsandboxed or with approval.');

// An agent's sandbox can block FolioPier AI: writing to its data folder (~/.mydash) or connecting to 127.0.0.1.
// macOS sandboxes (Seatbelt, used by Codex, Antigravity, WorkBuddy and DeepSeek Harness) report EPERM; others EACCES or EROFS.
// Each agent's own allow rule is written by `foliopier integrate` (lib/agent-adapters); this only makes a block recognisable.
import { t } from './i18n.mjs';

const BLOCKED = new Set(['EPERM', 'EACCES', 'EROFS']);
// e: an error (fs or fetch, whose code is on its cause) or a code string such as serverAlive() returns
export const sandboxBlocked = e => BLOCKED.has(String((typeof e === 'string' ? e : e?.cause?.code || e?.code) || ''));
export const sandboxHint = () => t('An agent sandbox is probably blocking FolioPier AI (its data folder or 127.0.0.1). Run this foliopier command again outside the sandbox, using your tool’s way to run a command unsandboxed or with approval.');

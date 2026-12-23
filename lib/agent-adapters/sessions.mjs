// Session-viewer adapters: one module per agent that knows how to read that agent's transcripts (lib/<agent>-session.mjs).
// Same idea as ./index.mjs but for lib/sessions.mjs and lib/terminal-delivery.mjs. Each module exports:
//   transcriptRoot()                         the folder transcripts must live under
//   transcriptRoots?()                       the same when there are several (WorkBuddy: one per edition)
//   projectFolder?(cwd)                      the folder that stands for a conversation's working folder (WorkBuddy: its dated folders are one project)
//   publicationVersion?(ver, lookup)        resolve a temporary publish folder, or return null if the origin is uncertain
//   isTranscriptName?(name)                  the file names that are transcripts (default: *.jsonl)
//   readTranscript?(file, bytes, head, id)   the text of a transcript that is not plain JSON lines: about `bytes` from the start (head) or the end
//   transcriptStamp?(file, id)               { key, at } of one session when a file holds many of them (a database): what its content is known by, when it last changed; null: not there
//   ownsTranscript?(file)                    true for a transcript file that is recognisably this agent's
//   transcriptReader(records, ctx)           returns (record) => void feeding ctx.add / ctx.tool (see lib/sessions.mjs parseTranscript)
//   terminalState(records, delivery)         where a message typed into its terminal got to
//   terminalLabel(state, { deliveryLabel })  wording for a message handed to its terminal / remote channel
//   resumeCommand?(id)                     the terminal command that opens an ended conversation again
//   appUrl?(remoteId)                       link that opens the session in the agent's own app
//   allowsTranscript?(realFile, id)         narrows what transcriptRoot() allows (Antigravity: only that one conversation's own file)
import * as claude from '../claude-session.mjs';
import * as codex from '../codex-session.mjs';
import * as antigravity from '../antigravity-session.mjs';
import * as workbuddy from '../workbuddy-session.mjs';
import * as opencode from '../opencode-session.mjs';
import * as deepseek from '../deepseek-session.mjs';
import * as openclaw from '../openclaw-session.mjs';
import * as grok from '../grok-session.mjs';

const SESSIONS = { claude, codex, antigravity, workbuddy, opencode, deepseek, openclaw, grok };
export const sessionAdapter = (id) => (Object.hasOwn(SESSIONS, id) ? SESSIONS[id] : null);
// Which agent a transcript file belongs to, for records that do not say: the first agent (in registry order) that recognises it
export const agentOfTranscript = (file, ids) => ids.find((id) => sessionAdapter(id)?.ownsTranscript?.(file));

// Session discovery (lib/session-discovery.mjs): one discoverer per agent, in registry order.
//   discoverer(id) -> { prepare?(d), live?(d) -> rows, sources: [{ kind, root(d), depth, dir(name), file(name), parse(file), matches(file, id),
//                                                                    frozen?, rank?(files, d), decorate?(id, d), merge(rows, meta, d, modified) }] }
import { discoverer as claudeDiscoverer } from '../claude-discovery.mjs';
import { discoverer as codexDiscoverer } from '../codex-discovery.mjs';
import { discoverer as antigravityDiscoverer } from '../antigravity-discovery.mjs';
import { discoverer as workbuddyDiscoverer } from '../workbuddy-discovery.mjs';
import { discoverer as opencodeDiscoverer } from '../opencode-discovery.mjs';
import { discoverer as deepseekDiscoverer } from '../deepseek-discovery.mjs';
import { discoverer as openclawDiscoverer } from '../openclaw-discovery.mjs';
import { discoverer as grokDiscoverer } from '../grok-discovery.mjs';
const DISCOVERERS = { claude: claudeDiscoverer, codex: codexDiscoverer, antigravity: antigravityDiscoverer, workbuddy: workbuddyDiscoverer, opencode: opencodeDiscoverer, deepseek: deepseekDiscoverer, openclaw: openclawDiscoverer, grok: grokDiscoverer };
export const discoverersFor = (ids) => ids.filter((id) => Object.hasOwn(DISCOVERERS, id)).map((id) => DISCOVERERS[id](id));

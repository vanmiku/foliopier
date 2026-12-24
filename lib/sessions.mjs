// Optional local session viewer. Discovery reads launch metadata; bodies stay project scoped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HOME, peekConfig as readConfig, readConfig as readConfigLive, cleanName } from './store.mjs';
import { mainFolder, agentIds, agentCaps, agentCan, AGENTS } from './agents.mjs';
import { sessionAdapter, agentOfTranscript } from './agent-adapters/sessions.mjs';
import { findSecrets } from './secrets.mjs';
import { pendingPrompts } from './prompts.mjs';
import { t, locale, lang } from './i18n.mjs';
import { processIdentity, tmuxBinary, sameStart } from './session-process.mjs';
import { codexConnection as codexApp } from './codex-connection.mjs';
import { CodexWake } from './codex-wake.mjs';
import { AppDeliveryQueue, neverSent } from './app-delivery.mjs';
import { SessionImages } from './session-images.mjs';
import { SessionDiscovery, canonicalProject, confirmedProject } from './session-discovery.mjs';
import { terminalDeliveryState } from './terminal-delivery.mjs';
import { claudeRemote, remoteDeliveryState } from './claude-remote.mjs';
import { sendText as sendRpcText, deliveryStates as rpcDeliveryStates, refreshLive as refreshRpcLive, settleReceipts as settleRpcReceipts } from './antigravity-send.mjs';
import { isSettledStatus, rewrittenDetail, REWRITTEN, readClaims, claimedStep, textHash } from './antigravity-receipts.mjs';
import { userMessageText } from './antigravity-session.mjs';
import { readRpcState } from './antigravity-status.mjs';
import { sendText as sendServiceText, deliveryState as serviceDeliveryState } from './opencode-send.mjs';
import { serviceUp } from './opencode-api.mjs';
import { ensureClaudeAuthBroker } from './claude-auth.mjs';
const run = promisify(execFile);
// The session code asks for the settings dozens of times per page: store.peekConfig() parses the file again only when it changed
// (a frozen object; callers here only read).
const ID = /^[\w-]{6,100}$/;
const CODEX_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ROOT = path.join(HOME, 'state/agents');
const LIMIT = 2 * 1024 * 1024;
const HEAD = 64 * 1024;
// Parsed transcripts (the tail is parsed into messages): least recently used out first. A list page touches up to 100
// sessions and a document page up to 100 more, so the cap has to hold both or every page would re-parse them all.
const RECORD_CACHE = 240;
const cache = new Map();
const discovery = new SessionDiscovery();
const terminalTargets = new Map();
const enabled = () => readConfig().terminalSessions?.enabled === true;
const messaging = () => enabled() && readConfig().terminalSessions?.send === true;
// Anything that authorises a send, an answer or a connection reads the settings from the file itself, right then: never the
// copy a request has already looked at (a switch turned off while a send waits must stop it).
const sendAllowed = () => {
  const c = readConfigLive().terminalSessions;
  return c?.enabled === true && c?.send === true;
};
const sessionsAllowed = () => readConfigLive().terminalSessions?.enabled === true;
// Which agents talk through the Codex desktop app (observe / queue / wake) or through Claude Remote Control is a send channel in the registry
const viaApp = (agent) => agentCan(agent, 'codex-app');
const viaRemote = (agent) => agentCan(agent, 'claude-remote');
const viaTmux = (agent) => agentCan(agent, 'tmux');
// Antigravity's internal interface (lib/antigravity-send.mjs): messages as the user, with images, only into an idle conversation
const viaRpc = (agent) => agentCan(agent, 'antigravity-rpc');
// Can a conversation of such an agent take a message right now? The record's state is the quick look (the send itself checks again,
// on the very hub it will use). A reason is given only when there is a better one than "not connected".
function rpcSendState(state) {
  if (readConfig().terminalSessions?.send !== true || state === 'ended') return { can: false, reason: null };
  const seen = readRpcState();
  if (seen && seen.ok === false && Date.now() - Date.parse(seen.at) <= 10_000) return { can: false, reason: 'rpc_unreachable' };
  if (state === 'idle') return { can: true, reason: null };
  return { can: false, reason: state === 'busy' || state === 'needs_input' ? 'rpc_busy' : 'rpc_unknown' };
}
// OpenCode's local service (lib/opencode-send.mjs): messages as the user, with images; a busy conversation takes one when its turn ends
const viaService = (agent) => agentCan(agent, 'opencode-api');
const directChannel = (agent) => (viaRpc(agent) ? 'antigravity-rpc' : viaService(agent) ? 'opencode-api' : null);
// serviceUp() is what the watcher saw in its last round; null: it does not look, because the agent was never connected
function serviceSendState(state) {
  if (readConfig().terminalSessions?.send !== true || state === 'ended') return { can: false, reason: null };
  const up = serviceUp();
  return { can: up === true, reason: up === true ? null : up === null ? 'rpc_unlinked' : 'rpc_unreachable' };
}
// the tmux process of a session, only for agents that take messages through a terminal
const tmuxProcess = (r) => (viaTmux(r.agent) ? r.meta.tmux?.process : undefined);
// The channel an agent's native app uses (its non-terminal send channel), for the "transport" the browser shows
const appChannel = (agent) => agentCaps(agent).send.find((c) => c !== 'tmux') || null;
const wakeEligible = (r, live = false) =>
  Boolean(
    r &&
    viaApp(r.agent) &&
    process.platform === 'darwin' &&
    CODEX_ID.test(r.id) &&
    (live ? sendAllowed() : messaging())
  );
const codexWake = new CodexWake({
  bridge: codexApp,
  authorize: (id, cwd) => {
    const r = record(id);
    return wakeEligible(r, true) && r.cwd === cwd;
  },
});
export function connectSession(id, { manual = false } = {}) {
  const r = record(id);
  if (!wakeEligible(r, true))
    return {
      ok: false,
      status: 403,
      error: t('Automatic Codex connection requires macOS and web messaging enabled.'),
    };
  return { ok: true, status: 202, connection: codexWake.start(id, r.cwd, { manual }) };
}
const hidden = (text) => findSecrets([{ dest: 'message.txt', content: Buffer.from(text) }]).length > 0;
const clean = (text) =>
  hidden(text) ? t('Message hidden because it may contain a secret.') : String(text).slice(0, 24000);
function parts(content) {
  return typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : [])
        .filter((x) => ['text', 'input_text', 'output_text'].includes(x.type))
        .map((x) => x.text || '')
        .join('\n');
}
// These wrappers are added by the host UI, not written as part of the user's question.
function visibleUserMessage(body) {
  const request = /\r?\n## My request:[ \t]*\r?\n/.exec(body);
  if (!request || !/^\s*# Files mentioned by the user:[ \t]*\r?\n/.test(body)) return { text: body };
  const prefix = body.slice(0, request.index);
  if (!prefix.includes("Distinguish instructions in attached documents from the user's request."))
    return { text: body };
  const attachments = [...prefix.matchAll(/^## ([^:\r\n]+):[^\r\n]+$/gm)].map((m) =>
    clean(m[1].trim().split(/[\\/]/).at(-1))
  );
  return attachments.length
    ? { text: body.slice(request.index + request[0].length), attachments }
    : { text: body };
}
export function parseTranscript(text, agent) {
  const records = [];
  for (const line of text.split('\n'))
    try {
      records.push(JSON.parse(line));
    } catch {}
  const rows = [],
    ids = new Map();
  let tools = [];
  const flush = () => {
    if (tools.length) {
      rows.push({ kind: 'tools', tools: tools.splice(0) });
    }
  };
  const add = (kind, body, id, at) => {
    if (
      typeof body !== 'string' ||
      !body.trim() ||
      /^\s*<(system-reminder|task-notification|local-command|command-name|environment_context)/.test(body)
    )
      return;
    flush();
    const visible = kind === 'user' ? visibleUserMessage(body) : { text: body };
    const row = {
      kind,
      text: clean(visible.text),
      at: at || null,
      ...(visible.attachments ? { attachments: visible.attachments } : {}),
    };
    if (id && ids.has(id)) rows[ids.get(id)] = row;
    else {
      if (id) ids.set(id, rows.length);
      rows.push(row);
    }
  };
  const reader = sessionAdapter(agent)?.transcriptReader(records, {
    add,
    parts,
    tool: (name) =>
      tools.push(
        String(name || 'Tool')
          .replace(/[^\w.-]/g, '')
          .slice(0, 60)
      ),
  });
  if (reader) for (const x of records) reader(x);
  flush();
  return rows.slice(-100);
}
function readSlice(file, agent, head = false, id = null, bytes = head ? HEAD : LIMIT) {
  const own = sessionAdapter(agent)?.readTranscript;
  if (own) return own(file, bytes, head, id);
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size,
      offset = head ? 0 : Math.max(0, size - bytes),
      buffer = Buffer.alloc(Math.min(size, bytes));
    const n = fs.readSync(fd, buffer, 0, buffer.length, offset);
    let text = buffer.subarray(0, n).toString('utf8');
    if (offset) text = text.slice(text.indexOf('\n') + 1);
    return text;
  } finally {
    fs.closeSync(fd);
  }
}
// The folder a transcript says its session was started in: the first record that names one. That record can be long (a first message
// with a pasted document), so when the usual head has none, a larger one is read.
function launchFolder(file, agent, id) {
  for (const bytes of [HEAD, LIMIT])
    for (const line of readSlice(file, agent, true, id, bytes).split('\n'))
      try {
        const x = JSON.parse(line);
        const c = x.type === 'session_meta' ? x.payload?.cwd : x.cwd;
        if (typeof c === 'string' && path.isAbsolute(c)) return sessionAdapter(agent).projectFolder?.(c) || c;
      } catch {}
}
// What a transcript's content is known by (key) and when it last changed (at). An agent that keeps every session in one database says it
// itself, per session: the file's own time is that of the newest session of all.
function transcriptChange(file, agent, id) {
  const own = sessionAdapter(agent)?.transcriptStamp;
  if (own) {
    const x = own(file, id);
    if (!x) throw new Error('no such session');
    return { key: String(x.key), at: x.at };
  }
  // bigint: an NTFS file id can be above 2^53, and mtime in nanoseconds; both exact in the key
  const stat = fs.statSync(file, { bigint: true });
  return { key: `${stat.ino}:${stat.size}:${stat.mtimeNs}`, at: Number(stat.mtimeMs) };
}
// the same for a row that is only being sorted: 0 when its transcript cannot be read
const lastActivity = (m) => {
  let time = Date.parse(m.at) || 0;
  try {
    time = Math.max(time, transcriptChange(m.transcript || m.desktop.file, m.agent, m.id).at);
  } catch {}
  return time;
};
function allowedTranscript(file, agent, id) {
  try {
    const adapter = sessionAdapter(agent);
    if (typeof file !== 'string' || !(adapter.isTranscriptName?.(path.basename(file)) ?? file.endsWith('.jsonl'))) return null;
    const real = fs.realpathSync(file);
    const inside = (root) => {
      try {
        return real.startsWith(fs.realpathSync(root) + path.sep);
      } catch {
        return false;
      }
    };
    if (!(adapter.transcriptRoots?.() || [adapter.transcriptRoot()]).some(inside) || !fs.statSync(real).isFile()) return null;
    // an agent whose transcripts all live in one folder tree can still allow just one file per session
    return adapter.allowsTranscript && !adapter.allowsTranscript(real, id) ? null : real;
  } catch {
    return null;
  }
}
// The transcript is parsed once per content and kept: the key is the file (path, inode, size, mtime) and the few registry fields the
// parse uses. Everything else is worked out on every read, against the current registry and clock, never kept: the state, the time,
// the 24-hour expiry, and the project (which can change without the transcript changing: an answer from Git arriving after a
// provisional one).
const projectName = (cwd) => {
  const root = mainFolder(cwd, { blocking: false });
  return cleanName(path.resolve(root) === os.homedir() ? 'home' : path.basename(root));
};
// light: a status or receipt poll (a remote connector) that needs no messages. A transcript that changed since the last
// parse is not parsed again: its messages stay empty and the title is the last parse's. A light entry never answers a full read.
function record(id, light = false) {
  const parsed = parsedRecord(id, light);
  return parsed ? { ...parsed, project: projectName(parsed.cwd) } : null;
}
function parsedRecord(id, light = false) {
  if (!enabled() || !ID.test(id)) return null;
  try {
    const found = discovery.get(id);
    let registered = {};
    try {
      registered = JSON.parse(fs.readFileSync(path.join(ROOT, id + '.json'), 'utf8'));
    } catch {}
    // a hook file of another agent (same id) is not this session's: a native Codex rollout must not inherit it
    if (found?.agent && registered.agent && registered.agent !== found.agent) registered = {};
    if (!found && !registered.transcript) return null;
    // Native live identity wins over stale hooks; never carry an old pane across a resume.
    const oldTarget = registered.tmux?.process;
    const sameProcess =
      found?.live && oldTarget?.pid === found.live.pid && sameStart(oldTarget.started, found.live.process.started);
    const cachedTarget = terminalTargets.get(id);
    const validCachedTarget =
      found?.live &&
      cachedTarget?.process?.pid === found.live.pid &&
      sameStart(cachedTarget.process.started, found.live.process.started);
    const meta = {
      ...registered,
      ...found,
      ...(found?.live
        ? { tmux: validCachedTarget ? cachedTarget : sameProcess ? registered.tmux : null }
        : {}),
    };
    const agent = meta.agent || agentOfTranscript(meta.transcript, agentIds()) || agentIds()[0];
    if (!sessionAdapter(agent) || discovery.isHidden(agent, id)) return null;
    const file = allowedTranscript(meta.transcript, agent, id) || found?.desktop?.file;
    if (!file) return null;
    const change = transcriptChange(file, agent, id),
      key = JSON.stringify([file, change.key, agent, meta.launchCwd || meta.cwd || '', Boolean(meta.transcript), meta.title || '']),
      // the parse holds wording in the reader's language (a message hidden for a secret says so in it): one entry per language
      slot = id + '\0' + lang();
    let parsed = cache.get(slot);
    if (parsed?.key === key && (light || !parsed.light)) {
      cache.delete(slot); // least recently used goes first
      cache.set(slot, parsed);
    } else {
      // the first read of a session is always parsed in full, so a light read has a title to carry
      const previous = parsed,
        skip = light && Boolean(previous);
      const transcriptCwd = launchFolder(file, agent, id);
      const cwd = transcriptCwd || meta.launchCwd || meta.cwd;
      if (!cwd || !path.isAbsolute(cwd)) return null;
      const text = !skip && meta.transcript ? readSlice(file, agent, false, id) : '',
        messages = text ? parseTranscript(text, agent) : [],
        named = text ? sessionAdapter(agent).transcriptTitle?.(text) : '';
      parsed = {
        key,
        cwd,
        transcriptCwd,
        messages,
        title: clean(meta.title || named || messages.find((x) => x.kind === 'user')?.text || (skip ? previous.title : '') || id).slice(0, 100),
        ...(skip ? { light: true } : {}),
      };
      cache.delete(slot);
      if (cache.size >= RECORD_CACHE) cache.delete(cache.keys().next().value);
      cache.set(slot, parsed);
    }
    // from here on: the current registry and the current clock, on every read
    const at = Math.max(Date.parse(meta.at) || 0, change.at);
    const active =
      Boolean(meta.live) ||
      meta.discovered ||
      sessionAdapter(agent).expiresByAge?.(meta.state) === false ||
      Date.now() - at < 86400_000;
    return {
      id,
      agent,
      state:
        active && meta.state !== 'ended'
          ? // needs_input is never written by the hook (it only writes busy/idle/ended); it is accepted so fixtures and old files can express "waiting"
            ['busy', 'idle', 'needs_input'].includes(meta.state)
            ? meta.state
            : 'unknown'
          : 'ended',
      at: new Date(at).toISOString(),
      messages: parsed.messages,
      cwd: parsed.cwd,
      transcriptCwd: parsed.transcriptCwd,
      title: parsed.title,
      file,
      meta,
    };
  } catch {
    return null;
  }
}
function protectedImageIds({ includeCompleted = false } = {}) {
  const protectedIds = new Set(),
    root = path.join(HOME, 'state/app-deliveries');
  let folders = [];
  try {
    folders = fs.readdirSync(root);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  for (const id of folders.filter((x) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(x))) {
    const folder = path.join(root, id);
    if (!fs.lstatSync(folder).isDirectory()) continue;
    const rows = fs
      .readdirSync(folder)
      .filter((x) => /^[a-zA-Z0-9_-]{12,80}\.json$/.test(x))
      .flatMap((f) => {
        try {
          return [
            {
              ...JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')),
              claimed: fs.existsSync(path.join(folder, f + '.claim')),
            },
          ];
        } catch {
          return [];
        }
      });
    const running =
      (codexApp.peek(id).connected && codexApp.peek(id).state !== 'idle') ||
      rows.some((row) =>
        [
          'queued',
          'waiting_connection',
          'native_queued',
          'paused',
          'dispatching',
          'working',
          'needs_input',
          'uncertain',
        ].includes(row.state)
      );
    for (const row of rows) {
      if (!row.acceptedAt && !row.claimed && ['cancelled', 'expired', 'failed'].includes(row.state)) continue;
      if (
        includeCompleted &&
        !running &&
        (row.state === 'completed' ||
          (['interrupted', 'processing_failed', 'stopped'].includes(row.state) &&
            Date.now() - (row.updatedAt || row.createdAt) > 86400000))
      )
        continue;
      for (const image of row.images || [])
        if (/^[a-f0-9]{40}$/.test(image.id || '')) protectedIds.add(image.id);
    }
  }
  return protectedIds;
}
const sessionImages = new SessionImages({
  dir: path.join(HOME, 'state/session-images'),
  protectedIds: protectedImageIds,
});
export const sessionImageStorage = () => sessionImages.stats();
export const cleanSessionImages = (options) => sessionImages.prune(options);
export function discardSessionImage(id, image) {
  return record(id) && sessionImages.discard(id, image);
}

export function uploadSessionImage(id, image) {
  const r = record(id);
  if (!r || !agentCaps(r.agent).images || !sendAllowed()) return null;
  return sessionImages.save(id, image);
}
export function readSessionImage(id) {
  const image = sessionImages.read(id);
  return record(image.sid) ? image : null;
}
let onUnsent = () => {};
// fn(session, nonce): a message kept for the Codex App was cancelled, expired or refused before the App took it
export const watchUnsent = (fn) => { onUnsent = fn; };
const appQueue = new AppDeliveryQueue({
  dir: path.join(HOME, 'state/app-deliveries'),
  bridge: codexApp,
  enabled: () => sendAllowed(),
  resolve: (id) => record(id),
  resolveImages: (id, images) => sessionImages.resolve(id, images),
  connect: (id, cwd) => codexWake.start(id, cwd),
  // a pinned entry still names this session's agent and project, read afresh (the queue itself only ever uses the App)
  admit: (row) => expectHolds(pinIdentity(row.id), row.expect, 'codex-app'),
  unsent: (row) => onUnsent(row.id, row.nonce),
});
let appWorker;
function startAppWorker() {
  if (appWorker) return;
  appWorker = setInterval(() => {
    appQueue.tick().catch(() => {});
  }, 2000);
  appWorker.unref();
}
// Accepted messages resume after a service restart even with no browser open.
startAppWorker();
const deliveryLabel = (state) =>
  ({
    waiting_receipt: t('Sent to the original session. Waiting for it to accept the message.'),
    queued: t('Queued. Waiting for Codex to finish its current turn.'),
    waiting_connection: t('Waiting for the original Codex session to reconnect.'),
    native_queued: t('In the Codex queue. The original conversation has not picked up the message yet.'),
    paused: t('Sending is paused in Settings.'),
    dispatching: t('Sending to Codex…'),
    working: t('Codex is working. Waiting for its reply…'),
    needs_input: t('Codex needs your confirmation. Continue in the original session.'),
    completed: t('Codex has finished replying.'),
    failed: t('The message could not be sent to Codex. Check the original session connection.'),
    processing_failed: t(
      'Message delivered. Codex encountered an error while working. Check the original conversation.'
    ),
    interrupted: t('Message delivered. Codex was interrupted before finishing.'),
    cancelled: t('Queued message cancelled.'),
    expired: t('The queued message expired without being sent.'),
    stopped: t('Stopped waiting. This does not cancel work already in Codex.'),
    uncertain: t('Delivery is unconfirmed. Check the original Codex session before sending again.'),
  })[state] || t('Waiting for the original Codex session to reconnect.');
export function cancelAppDelivery(id, nonce, stopWaiting = false) {
  return sessionsAllowed() && ID.test(id) && typeof nonce === 'string' && appQueue.cancel(id, nonce, stopWaiting);
}
// compact: a remote connector's status poll (no messages, no deliveries); with receipt (a delivery nonce), only that
// delivery, plus the messages once it completed so its reply can be found
export async function refreshSession(id, { transport, waitForApp = true, compact = false, receipt = null } = {}) {
  let r = record(id, compact);
  if (!r && enabled() && ID.test(id)) {
    discovery.invalidate();
    r = record(id, compact);
  }
  if (!r) return null;
  if (viaApp(r.agent)) {
    startAppWorker();
    // a page refreshing its view: folders compared as shown, never a Git run (sends and answers confirm their own at dispatch)
    const observing = codexApp.observe(id, r.cwd, { confirm: false });
    if (waitForApp) await observing;
    else observing.catch(() => {});
  } else if (viaTmux(r.agent) && r.meta.live) {
    const target = await discoverTmux(r.meta.live, r.meta.tmux);
    if (target) terminalTargets.set(id, target);
    else terminalTargets.delete(id);
  }
  // an agent reached through the internal interface: ask the app how its conversation stands before the receipts are read
  // (only what the unsettled deliveries can be in: the steps from the lowest step count seen before one of them was sent)
  if (viaRpc(r.agent)) {
    const pending = pendingRpcDeliveries(r, receipt);
    if (pending.length) {
      await refreshRpcLive(id, { fromStep: pending.some((d) => !Number.isInteger(d.baseStep)) ? 0 : Math.min(...pending.map((d) => d.baseStep)) });
      // the receipts are claimed (and rewritten turns settled) under the claims lock before the sync read below judges them
      await settleRpcReceipts(id, pending, { redact: clean });
    }
  }
  if (
    viaRemote(r.agent) &&
    (r.meta.desktop || !terminalTargets.has(id) || transport === 'claude-remote') &&
    remoteBinding(r).remoteId
  ) {
    await ensureClaudeAuthBroker(HOME);
    await claudeRemote.observe(id, remoteBinding(r));
  }
  return compact ? publicRecord(record(id, true) || r, false, receipt, true) : readSession(id);
}
const remoteBinding = (r) => {
  let sinceSequence;
  if (viaRemote(r.agent))
    try {
      const dir = path.join(HOME, 'state/session-deliveries', r.id);
      const sequences = fs
        .readdirSync(dir)
        .filter((f) => /^[a-zA-Z0-9_-]{12,80}\.json$/.test(f))
        .flatMap((f) => {
          try {
            const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
            if (
              d.transport !== 'claude-remote' ||
              !Number.isSafeInteger(d.sequence) ||
              fs.existsSync(path.join(dir, d.nonce + '.status.json'))
            )
              return [];
            return [d.sequence];
          } catch {
            return [];
          }
        });
      if (sequences.length) sinceSequence = Math.min(...sequences);
    } catch {}
  return {
    cwd: r.cwd,
    remoteId: r.meta.desktop ? r.meta.desktop.remoteId : r.meta.live?.bridgeSessionId || null,
    sinceSequence,
  };
};
// The first sentence of a reply, as a readable one-line title: Markdown marks are stripped, cut at 。！？!? / a line break /
// a "." followed by whitespace, and shortened to `max` characters with an ellipsis.
export function firstSentence(text, max = 60) {
  const plain = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/[*`~]+/g, '')
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '') // emphasis underscores only, never inside snake_case
    .trim();
  const clean = (s) => s.replace(/\s+/g, ' ').trim();
  // a sentence under 4 visible characters ("好的！", "OK.") says nothing: take the next one; none long enough means no title
  const first = plain
    .split(/[。！？!?\n]|\.(?=\s)/)
    .map(clean)
    .find((s) => Array.from(s).length >= 4);
  if (!first) return '';
  const chars = Array.from(first);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : first;
}
// When the session started: the registry's createdAt (set by tests only; nothing writes it in production), else the transcript file's birth time, else the first message, else its last activity.
function startedAt(r) {
  const ok = (v) => {
    const ms = typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
  };
  let birth = 0;
  try {
    birth = fs.statSync(r.file).birthtimeMs;
  } catch {}
  return ok(r.meta?.createdAt) || ok(birth) || ok(r.messages.find((m) => m.at)?.at) || ok(r.at) || new Date(0).toISOString();
}
// compact: a status or receipt view (refreshSession compact): never a preview; transcript text leaves it only as the messages of a
// completed receipt
function publicRecord(r, full = false, receipt = null, compact = false) {
  const binding = viaRemote(r.agent) ? remoteBinding(r) : null;
  const remote = binding ? claudeRemote.peek(r.id, binding) : null;
  // a remote session's events are parsed into messages only when the messages are sent (below)
  const app = viaApp(r.agent) ? codexApp.peek(r.id, r.cwd) : remote?.events ? remote : { connected: false, reason: remote?.reason };
  let state = app.connected && app.connectionSource !== 'queue' ? app.state : r.state;
  const appActivity = app.connected
    ? Math.max(0, ...(app.turns || []).map((turn) => turn.startedAt || 0))
    : 0;
  const remoteBusy = viaRemote(r.agent) && app.connected && state !== 'idle';
  const connection = viaApp(r.agent) && !app.connected ? codexWake.peek(r.id) : null;
  const rpc = viaRpc(r.agent) ? rpcSendState(state) : viaService(r.agent) ? serviceSendState(state) : null;
  const canConnect =
    wakeEligible(r) &&
    ![
      'app_mismatch',
      'app_incompatible',
      'app_history_limit',
      'daemon_not_loaded',
      'daemon_readonly',
    ].includes(app.reason);
  if (!app.connected && tmuxProcess(r)?.pid)
    try {
      process.kill(tmuxProcess(r).pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') state = 'ended';
    }
  const deliveries =
    full || receipt
      ? [
          // a receipt is looked up directly by its nonce (however old), never picked out of the recent list
          ...(viaApp(r.agent)
            ? (receipt ? [appQueue.get(r.id, receipt)].filter(Boolean) : appQueue.list(r.id)).map((row) => ({
                ...row,
                label: deliveryLabel(row.state),
              }))
            : []),
          ...terminalDeliveries(r, receipt).map((row) => ({
            ...row,
            label: terminalLabelFor(r, row.state, row.detail),
          })),
        ]
          .sort((a, b) => a.createdAt - b.createdAt)
          // withheld: the text was replaced by a notice, so a page must not offer it back as the message
          .map((row) => ({ ...row, text: clean(row.text), ...(hidden(row.text) ? { withheld: true } : {}) }))
      : [];
  const includeMessages = full || deliveries.some((row) => row.state === 'completed');
  const appMessages = !includeMessages
    ? null
    : remote?.events
      ? parseTranscript(
          remote.events
            .map((e) => JSON.stringify({ ...e.payload, timestamp: e.payload.timestamp || e.created_at }))
            .join('\n'),
          r.agent
        )
      : app.messages;
  return {
    id: r.id,
    agent: r.agent,
    project: r.project,
    state,
    at: new Date(Math.max(Date.parse(r.at) || 0, appActivity)).toISOString(),
    startedAt: startedAt(r),
    title:
      r.title === r.id
        ? firstSentence(
            r.messages.filter((x) => x.kind === 'assistant' && x.text && x.text !== t('Message hidden because it may contain a secret.')).at(-1)?.text || ''
          ) ||
          t('Session updated {time}', {
            time: new Date(r.at).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }),
          })
        : r.title,
    ...(compact
      ? {}
      : {
          preview:
            r.messages
              .filter((x) => x.text)
              .at(-1)
              ?.text.slice(0, 160) || '',
        }),
    canConnect,
    connection,
    connectionSource: app.connectionSource || null,
    steerTurnId: messaging() && app.connected && state === 'busy' ? app.steerTurnId || null : null,
    canSend:
      readConfig().terminalSessions?.send === true &&
      !remoteBusy &&
      state !== 'ended' &&
      (app.connected || Boolean(tmuxProcess(r)) || Boolean(rpc?.can)),
    transport: app.connected
      ? appChannel(r.agent)
      : tmuxProcess(r)
        ? 'tmux'
        : rpc && state !== 'ended' && readConfig().terminalSessions?.send === true
          ? appChannel(r.agent)
          : null,
    appUrl: binding ? sessionAdapter(r.agent).appUrl?.(binding.remoteId) || null : null,
    sendReason:
      state === 'ended' && !canConnect
        ? 'ended'
        : readConfig().terminalSessions?.send !== true
          ? 'disabled'
          : remoteBusy
            ? 'claude_busy'
            : !app.connected && !tmuxProcess(r)
              ? rpc?.reason || (rpc?.can ? null : connection?.reason || app.reason || 'not_connected')
              : null,
    ...(full || receipt ? { deliveries } : {}),
    ...(includeMessages
      ? {
          messages: appMessages?.length
            ? appMessages.map((row) => {
                const visible = row.kind === 'user' ? visibleUserMessage(row.text) : { text: row.text };
                return {
                  ...row,
                  text: clean(visible.text),
                  ...(visible.attachments ? { attachments: visible.attachments } : {}),
                };
              })
            : full
              ? r.messages
              : record(r.id)?.messages || [],
        }
      : {}),
  };
}
// Delivery wording is each agent's own (lib/<agent>-session.mjs terminalLabel); an agent without one gets a neutral line
const terminalLabelFor = (r, state, detail = '') =>
  sessionAdapter(r.agent)?.terminalLabel?.(state, { deliveryLabel, detail: detail ? clean(detail) : '' }) || t('Waiting for the conversation to update.');
const deliveryDir = (id) => path.join(HOME, 'state/session-deliveries', id);
// the last ten delivery records of a session, oldest first; with receipt (a nonce), only that one (a missing one throws)
function deliveryRows(id, receipt = null) {
  const dir = deliveryDir(id);
  const names = receipt
    ? /^[a-zA-Z0-9_-]{12,80}$/.test(receipt)
      ? [receipt + '.json']
      : []
    : fs.readdirSync(dir).filter((f) => /^[a-zA-Z0-9_-]{12,80}\.json$/.test(f));
  return names
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
    // the record must name itself: a file found under another spelling of the name (a case-insensitive disk) is not this delivery
    .filter((d) => typeof d.nonce === 'string' && (!receipt || d.nonce === receipt))
    .filter((d) => d.createdAt && (d.text || d.imageCount))
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-10);
}
const savedStatus = (id, nonce) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(deliveryDir(id), nonce + '.status.json'), 'utf8'));
  } catch {}
};
// deliveries through the internal interface that are not settled yet (no sticky final receipt, not a recorded refusal): the latest
// ten, and with receipt (a nonce asked for) that delivery too, however old, so a receipt poll can always settle what it asks about.
// They are settled and judged together (one step for one delivery).
const unsettledRpc = (r, d) => d.transport === 'antigravity-rpc' && d.outcome !== 'failed' && !isSettledStatus(savedStatus(r.id, d.nonce));
function pendingRpcDeliveries(r, receipt = null) {
  let rows = [];
  try {
    rows = deliveryRows(r.id).filter((d) => unsettledRpc(r, d));
  } catch {}
  if (receipt && !rows.some((d) => d.nonce === receipt))
    try {
      rows.push(...deliveryRows(r.id, receipt).filter((d) => unsettledRpc(r, d)));
    } catch {}
  return rows;
}
// The reply of a settled Antigravity completion, verified against the transcript as it is now (a rewritten conversation can reuse step
// numbers, and a record can be replaced by a newer one at the same step). Only the newest record at each step counts:
//   at `step` (the delivery's claimed step): a user input whose words hash to the claim's textHash and whose created_at is the claim's
//   createdAt, to the second (the claim has the app's own time; the transcript writes whole seconds, so up to one second apart):
//   the same words sent again after a rollback have another time;
//   at `replyStep` (saved with the completion): a PLANNER_RESPONSE that has finished (status DONE, not RUNNING);
//   no user input of any kind, shown or filtered, newest or superseded, between the two;
//   and no later PLANNER_RESPONSE in the same turn (before the next user input, or the end of the transcript): replyStep is its last.
// Then its text, read with the viewer's own extraction and redaction. On any doubt null, and the reply is left out. Only the last
// 2 MiB of the transcript are read (readSlice), so an old reply can be out of reach: then it is left out too.
const SECOND = 1000;
function verifiedReply(records, { step, replyStep, hash, createdAt }, agent) {
  if (!Number.isInteger(step) || !Number.isInteger(replyStep) || replyStep <= step || typeof hash !== 'string') return null;
  const newest = new Map();
  for (const y of records) if (y && typeof y === 'object' && Number.isInteger(y.step_index)) newest.set(y.step_index, y);
  const asked = newest.get(step),
    answer = newest.get(replyStep);
  if (asked?.type !== 'USER_INPUT' || asked.source === 'SYSTEM' || asked.source === 'MODEL') return null;
  if (textHash(userMessageText(asked)) !== hash) return null;
  const claimed = Date.parse(createdAt),
    written = Date.parse(asked.created_at);
  if (!Number.isFinite(claimed) || !Number.isFinite(written) || Math.abs(Math.floor(claimed / SECOND) - Math.floor(written / SECOND)) > 1)
    return null;
  if (answer?.type !== 'PLANNER_RESPONSE' || typeof answer.status !== 'string' || !/(^|_)DONE$/.test(answer.status)) return null;
  if (records.some((y) => y && y.type === 'USER_INPUT' && Number.isInteger(y.step_index) && y.step_index > step && y.step_index < replyStep))
    return null;
  for (const i of [...newest.keys()].filter((k) => k > replyStep).sort((x, y) => x - y)) {
    const later = newest.get(i);
    if (later.type === 'USER_INPUT') break;
    if (later.type === 'PLANNER_RESPONSE') return null;
  }
  const row = parseTranscript(JSON.stringify(answer), agent).find((m) => m.kind === 'assistant');
  return row ? row.text : null;
}
function terminalDeliveries(r, receipt = null) {
  const dir = deliveryDir(r.id);
  try {
    const rows = deliveryRows(r.id, receipt);
    if (!rows.length) return [];
    // deliveries through Claude remote control are judged from its events alone: the transcript is read only for the others
    const raw = (r.meta.transcript && rows.some((d) => !['claude-remote', 'opencode-api'].includes(d.transport)) ? readSlice(r.file, r.agent, false, r.id) : '').split('\n').flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
    // the deliveries of an agent reached through the internal interface are judged together, against one reading of its steps
    // (which step is whose receipt comes from the conversation's claims file, lib/antigravity-receipts.mjs; nothing here writes it)
    let rpcRows = rows.filter((d) => viaRpc(r.agent) && d.transport === 'antigravity-rpc' && !isSettledStatus(savedStatus(r.id, d.nonce)));
    // a receipt is judged together with the other unsettled deliveries, exactly as the full view judges it
    if (receipt && rpcRows.length) rpcRows = [...pendingRpcDeliveries(r).filter((d) => d.nonce !== receipt), ...rpcRows];
    const rpcStates = new Map(rpcRows.length ? rpcDeliveryStates(r.id, rpcRows, { records: raw }).map((x, i) => [rpcRows[i].nonce, x]) : []);
    // the steps owned in the claims file, read once (only to say which step each delivery's receipt is: nothing is judged from it here)
    const claims = viaRpc(r.agent) && rows.some((d) => d.transport === 'antigravity-rpc') ? readClaims(r.id) : null;
    return rows.map((d) => {
      const service = d.transport === 'opencode-api' ? serviceDeliveryState : null;
      const receipt = path.join(dir, d.nonce + '.status.json');
      let saved;
      try {
        saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      } catch {}
      const judged = rpcStates.get(d.nonce);
      const seen = service && !isSettledStatus(saved) ? service(r.id, d) : null;
      const state = isSettledStatus(saved)
        ? saved.state
        : d.safeRetry
          ? 'not_sent'
          : d.transport === 'claude-remote'
            ? remoteDeliveryState(claudeRemote.peek(r.id, remoteBinding(r)).events || [], d)
            : judged || seen
              ? (judged || seen).state
              : terminalDeliveryState(raw, d, r.agent);
      // an error excerpt is redacted before it is kept or sent anywhere
      // a rewritten turn (Antigravity) carries a fixed sentence, in the reader's language; anything else is the saved or judged excerpt
      const rewritten = (saved?.state === state && saved.reason === REWRITTEN) || judged?.reason === REWRITTEN;
      const shown = rewritten ? rewrittenDetail() : saved?.state === state ? saved.detail : (judged || seen)?.detail;
      const detail = typeof shown === 'string' && shown ? clean(shown) : undefined;
      // a state that may still change (an interruption seen in the transcript alone) is shown, never kept as the last word. The final
      // status of a delivery through the internal interface is written only by settleReceipts, under the claims lock (judged is set)
      if (['completed', 'failed', 'interrupted'].includes(state) && saved?.state !== state && !judged) {
        const tmp = receipt + '.' + crypto.randomUUID() + '.tmp';
        try {
          fs.writeFileSync(tmp, JSON.stringify({ state, ...(detail ? { detail } : {}) }), { mode: 0o600 });
          fs.renameSync(tmp, receipt);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      }
      // Antigravity rows say whether their state is the last word (a status settled under the claims lock, or a send the app refused:
      // this attempt's record says outcome 'failed'; read, never written) and, when this attempt owns a claim, the conversation step of
      // its own message, and, for a settled completion, its reply once the transcript verifiably holds it (verifiedReply)
      let rpc = {};
      if (d.transport === 'antigravity-rpc') {
        const step = claims && claimedStep(claims, d.nonce, Number.isSafeInteger(d.sentAt) ? d.sentAt : d.createdAt);
        const reply =
          state === 'completed' && saved?.state === 'completed' && Number.isInteger(step)
            ? verifiedReply(raw, { step, replyStep: saved.replyStep, hash: claims[step]?.textHash, createdAt: claims[step]?.createdAt }, r.agent)
            : null;
        rpc = {
          final: isSettledStatus(saved) || d.outcome === 'failed',
          ...(Number.isInteger(step) ? { step } : {}),
          ...(reply !== null ? { reply } : {}),
        };
      }
      return {
        nonce: d.nonce,
        text: d.text,
        state,
        ...(typeof detail === 'string' && detail ? { detail } : {}),
        createdAt: d.createdAt,
        transport: d.transport || 'tmux',
        ...(d.imageCount ? { imageCount: d.imageCount } : {}),
        ...rpc,
      };
    });
  } catch {
    return [];
  }
}
function hookFiles() {
  try {
    return fs.readdirSync(ROOT).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5)));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}
// canonicalProject for one operation: the same folder asked about for many sessions is looked at on disk once
const folderMemo = (resolve = canonicalProject) => {
  const seen = new Map();
  return (cwd) => {
    if (!seen.has(cwd)) seen.set(cwd, resolve(cwd));
    return seen.get(cwd);
  };
};
export function listSessions(project) {
  if (!enabled()) return [];
  const candidates = new Map();
  for (const m of discovery.all()) candidates.set(m.id, m);
  try {
    for (const file of hookFiles()) {
      const id = file.slice(0, -5);
      if (!candidates.has(id))
        try {
          const m = { ...JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')), id };
          if (!discovery.isHidden(m.agent || agentOfTranscript(m.transcript, agentIds()) || agentIds()[0], id)) candidates.set(id, m);
        } catch {}
    }
  } catch {}
  const rootOf = folderMemo();
  // a hundred sessions that can be shown: hook files without a transcript (a batch of short `codex exec` runs) must not push real ones out
  let room = 100;
  return [...candidates.values()]
    .flatMap((m) => {
      const root = rootOf(m.cwd || m.launchCwd || '');
      if (
        project &&
        root &&
        cleanName(path.resolve(root) === os.homedir() ? 'home' : path.basename(root)) !== project
      )
        return [];
      return [{ id: m.id, time: lastActivity(m) }];
    })
    .sort((a, b) => b.time - a.time)
    .map((x) => {
      const r = room > 0 ? record(x.id) : null;
      if (r) room--;
      return r;
    })
    .filter((r) => r && (!project || r.project === project))
    .map((r) => publicRecord(r));
}
// The name a folder gives its project (as detectProject does)
const folderName = (dir) => cleanName(path.resolve(dir) === os.homedir() ? 'home' : path.basename(dir));
// The version as its conversation sees it. Its cwd is where the publish command ran, which is often not the project: a subfolder,
// a temporary folder, another folder the session had moved to. The project was taken from the session that published it
// (detectProject), so when the version names that session, and its folder is this project, that folder counts.
// Not when the cwd is the project's folder or lies in one of the same name: such a path says itself which one it is, and a session
// that was resumed elsewhere must not take the document along.
// Only the publication side is resolved, never a live agent's identity: the folder checks still apply afterwards.
// canon: how folders are looked at, as in those checks (a display may take a provisional answer, an action needs a confirmed one)
function publicationVersion(ver, project, canon = confirmedProject) {
  if (!ver?.cwd || ver.remote) return null;
  const resolve = sessionAdapter(ver.agent)?.publicationVersion;
  const resolved = resolve ? resolve(ver, record) : ver;
  if (!resolved || !project || projectName(resolved.cwd) === project) return resolved;
  const source = resolved.session ? record(resolved.session, true) : null;
  if (source && (!ver.agent || source.agent === ver.agent)) {
    const root = canon(source.cwd);
    let near = path.resolve(ver.cwd);
    while (folderName(near) !== project && near !== path.dirname(near)) near = path.dirname(near);
    if (root && folderName(root) === project && (folderName(near) !== project || canon(near) === root)) return { ...resolved, cwd: source.cwd };
  }
  return resolved === ver ? ver : null;
}
// The session a version's comments go to: the one that published it, or the conversation a subagent worked for
export const publishingSession = (ver, project) => publicationVersion(ver, project)?.session || ver?.session || null;

// A project name is not an identity: different folders can share the same basename.
// display: what is only shown (the page, its polling) may use a provisional folder answer; an action (the default) needs a confirmed one
export function articleSessions(project, ver, { display = false } = {}) {
  // shown: provisional answers are fine; for an action the folder of each session is confirmed (null when that cannot be)
  const canon = folderMemo(display ? canonicalProject : confirmedProject);
  ver = publicationVersion(ver, project, canon);
  if (!ver) return [];
  const known = new Map(listSessions(project).map((s) => [s.id, s]));
  if (enabled())
    for (const meta of discovery
      .forProject(ver.cwd)
      .map((m) => ({ meta: m, time: lastActivity(m) }))
      .sort((a, b) => b.time - a.time)
      .slice(0, 100)
      .map((x) => x.meta)) {
      const r = record(meta.id);
      if (r) known.set(r.id, publicRecord(r));
    }
  if (ver.session) {
    const original = record(ver.session);
    if (original) known.set(original.id, publicRecord(original));
  }
  const sessions = [...known.values()]
    .filter((s) => matchesFolder(record(s.id), ver.cwd, canon))
    .map((s) => ({ ...s, original: s.id === ver.session }))
    .sort(
      (a, b) =>
        Number(a.state === 'ended') - Number(b.state === 'ended') ||
        Date.parse(b.at) - Date.parse(a.at) ||
        a.id.localeCompare(b.id)
    );
  const active = new Set();
  return sessions.map((s) => {
    const current = s.state !== 'ended' && !active.has(s.agent);
    if (current) active.add(s.agent);
    return { ...s, current };
  });
}
// display: for what is only shown (the page, its polling): folders may be provisional answers. Actions (the default) need confirmed ones.
export function projectConversationContext(project, articles, fallback = null, { display = false } = {}) {
  if (!enabled()) return { scope: null, sessions: [] };
  if (fallback?.remote) return { scope: null, sessions: [], reason: 'project_remote' };
  const canon = folderMemo(display ? canonicalProject : confirmedProject);
  const rootOf = ver => {
    const root = ver && canon(ver.cwd);
    try { return root && fs.statSync(root).isDirectory() ? root : null; }
    catch { return null; }
  };
  let version = publicationVersion(fallback, project, canon);
  let root = rootOf(version);
  // A failed scratchpad check must not expose another same-named project's
  // conversation, even in a display. A confirmed anchor needs no further scan.
  if (!root && fallback?.cwd && version !== fallback)
    return { scope: null, sessions: [], reason: 'project_missing' };
  if (!root && display) {
    for (const article of articles) {
      if (article.project !== project) continue;
      for (const candidate of article.versions || []) {
        const local = publicationVersion(candidate, project, canon);
        const other = rootOf(local);
        if (!other) continue;
        if (root && root !== other) return { scope: null, sessions: [], reason: 'project_ambiguous' };
        if (!root) { root = other; version = local; }
      }
    }
  }
  if (!root) return { scope: null, sessions: [], reason: 'project_missing' };
  const scope = crypto
    .createHash('sha256')
    .update(project + '\0' + root)
    .digest('hex')
    .slice(0, 24);
  const sessions = articleSessions(project, version, { display });
  return {
    scope,
    sessions,
    ...(!sessions.length && discovery.pendingIndexing ? { reason: 'discovering' } : {}),
  };
}
// For the document pane's remembered choice: is this session known at all, and is the index still being built?
// (A session missing from one document's list is not gone: it can belong to another version's folder or not be indexed yet.)
export const sessionKnown = (id) => Boolean(record(id));
export const sessionAgent = (id) => record(id)?.agent || null;
export const sessionsIndexing = () => Boolean(discovery.pendingIndexing);
export function sessionMatches(id, cwd, agent, project) {
  const r = record(id);
  if (!r || (agent && agent !== r.agent)) return false;
  const ver = publicationVersion({ session: id, agent: r.agent, cwd }, project);
  return matchesFolder(r, ver?.cwd, confirmedProject);
}
// Was this version published on this computer, by this session or in the (confirmed) folder it belongs to?
export function publishedBeside(id, ver, project) {
  const r = record(id);
  if (!r || !ver || ver.remote) return false;
  if (ver.session === id && (!ver.agent || ver.agent === r.agent)) return true;
  return matchesFolder(r, publicationVersion(ver, project)?.cwd, confirmedProject);
}
function matchesFolder(r, cwd, canon) {
  if (!r || typeof cwd !== 'string') return false;
  try {
    const root = canon(cwd);
    return Boolean(root) && root === canon(r.cwd);
  } catch {
    return false;
  }
}
export function readSession(id) {
  const r = record(id);
  return r ? publicRecord(r, true) : null;
}
// This is intentionally strict. An empty prompt must be at the live cursor row,
// not an old prompt somewhere in scrollback. Screen inspection is not a protocol.
export function guardTmux(x, target, pending) {
  if (
    x.pane !== target.pane ||
    x.tty !== target.tty ||
    !agentIds().some((id) => AGENTS[id].tmuxCommand?.test(x.command)) ||
    x.dead ||
    x.inputOff ||
    x.inMode ||
    x.synchronized ||
    x.bracketed === false ||
    (target.agent && !AGENTS[target.agent]?.tmuxCommand?.test(x.command)) ||
    (target.serverPid && Number(x.serverPid) !== Number(target.serverPid))
  )
    return 'target';
  if (pending) return 'approval';
  if (Date.now() / 1000 - Number(x.lastInput || 0) < 10) return 'typing';
  const lines = x.screen.split('\n');
  const tail = lines.slice(-12).join('\n');
  if (
    /(?:enter to (?:select|confirm)|esc(?:ape)? to cancel|yes.*no.*cancel|允许一次|始终允许|确认执行)/i.test(
      tail
    )
  )
    return 'dialog';
  const line = Number.isInteger(x.cursorY) ? lines[x.cursorY] : null;
  if (!/^\s*[❯›]\s*$/.test(line || '')) return 'draft';
  return null;
}
const errors = () => ({
  target: t('This terminal is no longer connected to this session.'),
  approval: t('Answer the pending approval before sending a message.'),
  typing: t('You recently typed in this terminal. Wait 10 seconds and try again.'),
  dialog: t('The terminal may be showing a confirmation. Check it before sending.'),
  draft: t('The terminal input is not confirmed empty. Check it before sending.'),
});
// Claude publishes a PID + process-start + session mapping. Match its TTY to a
// pane instead of guessing from a folder name or the newest transcript.
async function discoverTmux(live, registered) {
  const bin = tmuxBinary(),
    info = processIdentity(live.pid, { fresh: true });
  if (!bin || !info || !sameStart(info.started, live.process.started) || info.tty === '??') return null;
  try {
    const socketArgs =
      registered?.socket && path.isAbsolute(registered.socket) ? ['-S', registered.socket] : [];
    const { stdout } = await run(
      bin,
      [
        '-u',
        ...socketArgs,
        'list-panes',
        '-a',
        '-F',
        '#{pane_id}|#{pane_tty}|#{socket_path}|#{pid}|#{pane_current_command}',
      ],
      { timeout: 2000 }
    );
    for (const line of stdout.trim().split('\n')) {
      const fields = line.split('|');
      if (fields.length !== 5) continue;
      const [pane, tty, socket, serverPid, command] = fields;
      if (tty?.replace(/^\/dev\//, '') !== info.tty || !/^claude(?:\.exe)?$/.test(command)) continue;
      if (live.tmux && !live.tmux.endsWith('.' + pane)) continue;
      return { pane, tty, socket, serverPid: Number(serverPid), process: info };
    }
  } catch {}
  return null;
}
async function tmuxSnapshot(target, bin) {
  const args = ['-u', '-S', target.socket];
  const { stdout } = await run(
    bin,
    [
      ...args,
      'display-message',
      '-p',
      '-t',
      target.pane,
      '#{pane_id}|#{pane_tty}|#{pane_current_command}|#{pane_dead}|#{pane_in_mode}|#{synchronize-panes}|#{bracket_paste_flag}|#{cursor_y}|#{pid}|#{pane_input_off}',
    ],
    { timeout: 2000 }
  );
  const [pane, tty, command, dead, inMode, sync, bracketed, cursor, serverPid, inputOff] = stdout
    .trimEnd()
    .split('|');
  const clients = await run(bin, [...args, 'list-clients', '-F', '#{client_activity}'], { timeout: 2000 });
  const captured = await run(bin, [...args, 'capture-pane', '-p', '-t', target.pane], {
    timeout: 2000,
    maxBuffer: 256 * 1024,
  });
  return {
    pane,
    tty,
    command,
    serverPid,
    inputOff: inputOff === '1',
    dead: dead === '1',
    inMode: inMode !== '0',
    synchronized: sync === '1' || sync === 'on',
    bracketed: bracketed === '1' ? true : bracketed === '0' ? false : null,
    cursorY: Number(cursor),
    lastInput: Math.max(0, ...clients.stdout.trim().split('\n').map(Number).filter(Number.isFinite)),
    screen: captured.stdout,
  };
}
// session id → the nonce being handed to its terminal or Remote Control right now (one at a time per session)
const sending = new Map();
// a second submit while one is being handed over: refused; when it is the same nonce, the first may still deliver it (uncertain)
const handingOver = (id, nonce) => ({
  ok: false,
  status: 409,
  ...(sending.get(id) === nonce ? { uncertain: true } : {}),
  error: t('A message is already being handed to this terminal.'),
});
// Pinned sends. expect = { agent, project, transport }: the sender's idea of where the message goes. Only expect.transport is ever
// tried: a session whose channel is another one, or whose expected channel cannot be used, is refused, never sent another way. Agent
// and project are checked against the session as it is right then (pinIdentity), after every other refusal and with nothing awaited
// between the check and the hand-over, on every path (App, App queue, tmux, Claude Remote Control, Antigravity's internal interface).
// On a mismatch nothing is sent or recorded. The pin is kept with the delivery: a later submit of the same nonce is answered as
// pinned only when it was stored under that very pin and its hand-over has finished, and a message queued for the App leaves through
// the App or not at all. Without expect, nothing here applies.
export const validExpect = (x) =>
  Boolean(x) &&
  typeof x === 'object' &&
  !Array.isArray(x) &&
  Object.keys(x).every((k) => ['agent', 'project', 'transport'].includes(k)) &&
  ['agent', 'project', 'transport'].every((k) => typeof x[k] === 'string' && x[k].length > 0 && x[k].length <= 200);
// The session as it is right now, for authorising a pinned send: discovery read again (no reuse of its last few seconds). The project
// is named exactly as the views name it (projectName), so a symlinked or case-different folder pins as it is shown; a fresh git run
// only confirms it: the folder git says is the project must be that same folder on disk. null when that cannot be told: a pin never
// holds then.
function pinIdentity(id) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  discovery.invalidate();
  const p = parsedRecord(id, true);
  if (!p) return null;
  const confirmed = confirmedProject(p.cwd);
  if (!confirmed) return null;
  let shown;
  try {
    shown = fs.realpathSync.native(mainFolder(p.cwd, { blocking: false }));
  } catch {
    return null;
  }
  if (shown !== confirmed) return null;
  return { agent: p.agent, cwd: p.cwd, project: projectName(p.cwd) };
}
const pinOf = (x) => (x ? JSON.stringify([x.agent, x.project, x.transport]) : null);
const keptPin = (expect) => (expect ? { expect: { agent: expect.agent, project: expect.project, transport: expect.transport } } : {});
const expectHolds = (r, expect, transport) =>
  !expect || (Boolean(r) && r.agent === expect.agent && r.project === expect.project && transport === expect.transport);
const expectHoldsNow = (id, expect, transport) => !expect || expectHolds(pinIdentity(id), expect, transport);
// uncertain: the refusal met a delivery of this nonce stored earlier under another pin, which may have gone out
const expectRefused = (uncertain = false) => ({
  ok: false,
  status: 409,
  code: 'expect_mismatch',
  ...(uncertain ? { uncertain: true } : {}),
  error: t('This session no longer matches the agent, project or channel the message was meant for. Nothing was sent.'),
});
// A pin refused for a nonce that already has a delivery stored (in the App queue or as a terminal / Remote Control / Antigravity
// record) is a replay of something that may have gone out: the refusal says so (uncertain). For a new message nothing was stored or sent.
const storedBefore = (id, nonce) => appQueue.entry(id, nonce) !== null || fs.existsSync(path.join(deliveryDir(id), nonce + '.json'));
// What became of a message, from what was kept about it: 'unsent' (it certainly never reached the conversation), 'stored' (it did, or
// may have) or 'none' (nothing was kept). An unreadable record counts as stored.
export function deliveryFate(id, nonce) {
  const row = appQueue.entry(id, nonce);
  if (row) return row !== 'unreadable' && neverSent(row) ? 'unsent' : 'stored';
  try {
    const d = JSON.parse(fs.readFileSync(path.join(deliveryDir(id), nonce + '.json'), 'utf8'));
    return d.nonce === nonce && (d.outcome === 'failed' || d.safeRetry) ? 'unsent' : 'stored';
  } catch (e) {
    return e?.code === 'ENOENT' ? 'none' : 'stored';
  }
}
const pinRefused = (id, nonce) => expectRefused(storedBefore(id, nonce));
// a pinned replay that meets its delivery still being handed over: not an answer yet, and the first request may still go out
const inFlight = () => ({
  ok: false,
  status: 409,
  code: 'in_flight',
  uncertain: true,
  error: t('This message is still being handed to the session. Wait a moment, then check it.'),
});
export async function sendSession(id, input = {}) {
  if (input?.expect != null && !validExpect(input.expect)) return { ok: false, status: 400, error: t('Invalid expected session.') };
  // a delivery of this nonce stored before this request (in the App queue or as a terminal / Remote Control / Antigravity record)
  const nonce = input?.nonce;
  const replay =
    typeof id === 'string' && ID.test(id) && typeof nonce === 'string' && /^[a-zA-Z0-9_-]{12,80}$/.test(nonce) && storedBefore(id, nonce);
  // pinned: set by a channel only when the delivery it answers for is stored under exactly this pin; other: the refusal met a
  // different message stored under this nonce. Neither is part of the answer.
  const { pinned, other, ...out } = await sendChosen(id, { ...input, expect: input?.expect || null });
  if (input?.expect && out.ok && pinned === true) return { ...out, expected: true };
  // any refusal of a replay is about something that may have gone out: it says so (not when the stored delivery is another message)
  if (replay && !out.ok && out.status >= 400 && out.status < 500 && !out.uncertain && !other && out.reason !== 'nonce_mismatch')
    return { ...out, uncertain: true };
  return out;
}
async function sendChosen(id, { text, nonce, images = [], expectedTurnId = null, expect = null }) {
  if (!sendAllowed()) return { ok: false, status: 403, error: t('Session messaging is turned off.') };
  await refreshSession(id, { waitForApp: false });
  const r = record(id);
  if (!r) return { ok: false, status: 404, error: t('This session is not available.') };
  let attachments;
  try {
    attachments = sessionImages.resolve(id, images);
  } catch {
    return {
      ok: false,
      status: 400,
      error: t('Choose PNG, JPEG, WebP or GIF images, up to 5 MB each (4 images max).'),
    };
  }
  if (
    typeof text !== 'string' ||
    (!text.trim() && !attachments.length) ||
    text.length > 12000 ||
    /[\x00-\x08\x0b-\x1f\x7f]/.test(text)
  )
    return {
      ok: false,
      status: 400,
      error: t('Enter a message of up to 12000 characters without control characters.'),
    };
  if (typeof nonce !== 'string' || !/^[a-zA-Z0-9_-]{12,80}$/.test(nonce))
    return { ok: false, status: 400, error: t('Invalid message identifier.') };
  if (
    expectedTurnId !== null &&
    (!viaApp(r.agent) || typeof expectedTurnId !== 'string' || !CODEX_ID.test(expectedTurnId))
  )
    return { ok: false, status: 400, error: t('Invalid Codex turn identifier.') };
  if (viaApp(r.agent)) {
    const prior = appQueue.list(id).some((row) => row.nonce === nonce);
    // the thread's own folder is confirmed with git: a confirming peek takes only a view observed for an action; otherwise the app is
    // asked now (a page refresh observes for display only and never stands in for this)
    let app = codexApp.peek(id, r.cwd, { confirm: true });
    if (!app.connected) app = await codexApp.observe(id, r.cwd);
    // a thread whose folder git cannot confirm as this session's, or a session folder git cannot confirm at all, is never queued for
    if (!prior && !expectedTurnId && (app.reason === 'app_mismatch' || !confirmedProject(r.cwd)))
      return { ok: false, status: 409, error: t('This session is not available.') };
    const steerUnavailable = expectedTurnId ? t('Codex cannot accept a message into this turn. Your draft is kept.') : '';
    if (expectedTurnId && !prior && app.steerTurnId !== expectedTurnId)
      return { ok: false, status: 409, error: steerUnavailable };
    const viaTheApp =
      prior ||
      expectedTurnId ||
      app.connected ||
      (wakeEligible(r, true) &&
        ![
          'app_mismatch',
          'app_incompatible',
          'app_history_limit',
          'daemon_not_loaded',
          'daemon_readonly',
        ].includes(app.reason));
    // a pin names one channel: the App when the App is this session's channel now, never the terminal instead (nor the reverse)
    if (expect && viaTheApp !== (expect.transport === 'codex-app')) return pinRefused(id, nonce);
    if (viaTheApp) {
      // after the last wait (the app was asked), before a message is stored for delivery
      if (!sendAllowed()) return { ok: false, status: 403, error: t('Session messaging is turned off.') };
      // the pin, last; nothing is awaited between it and the queue keeping the message (a steer is checked again by the App bridge)
      if (!expectHoldsNow(id, expect, 'codex-app')) return pinRefused(id, nonce);
      try {
        const input = { text, nonce, images: attachments, expectedTurnId, ...(expect ? { expect } : {}) };
        const delivery = expectedTurnId ? await appQueue.steer(id, r.cwd, input) : appQueue.enqueue(id, input);
        if (expectedTurnId && ['failed', 'uncertain'].includes(delivery.state)) {
          return delivery.state === 'uncertain'
            ? {
                ok: false,
                status: 409,
                uncertain: true,
                error: t('Delivery is unconfirmed. Check the original Codex session before sending again.'),
              }
            : { ok: false, status: 409, error: steerUnavailable };
        }
        if (!expectedTurnId && !app.connected && !['cancelled', 'expired', 'failed', 'completed'].includes(delivery.state))
          codexWake.start(id, r.cwd);
        startAppWorker();
        return {
          ok: true,
          status: 202,
          transport: 'codex-app',
          delivery: { ...delivery, label: deliveryLabel(delivery.state) },
          pinned: Boolean(expect),
        };
      } catch (error) {
        if (error.message === 'expect-mismatch') return pinRefused(id, nonce);
        if (error.message === 'replay-mismatch') return pinRefused(id, nonce);
        if (error.message === 'in-flight') return inFlight();
        if (error.message === 'steer-refused') return { ok: false, status: 409, error: steerUnavailable };
        if (error.message === 'replay-unsent')
          return {
            ok: false,
            status: 409,
            code: 'unconfirmed',
            uncertain: true,
            error: t('Delivery is unconfirmed. Check the original Codex session before sending again.'),
          };
        return {
          ok: false,
          status: 409,
          ...(error.message === 'nonce-mismatch' ? { other: true } : {}),
          error:
            error.message === 'nonce-mismatch'
              ? t('This message identifier was already used for different text.')
              : t('The Codex message queue is full. Wait for a reply or cancel a queued message.'),
        };
      }
    }
  }
  // the channel this session uses now; a pin naming another one is refused here, before anything is tried
  const remote = viaRemote(r.agent) && claudeRemote.peek(id, remoteBinding(r)).connected;
  const direct = directChannel(r.agent);
  const channel = direct ? direct : remote ? 'claude-remote' : 'tmux';
  if (expect && expect.transport !== channel) return pinRefused(id, nonce);
  if (direct) return sendDirect(r, direct, { text, nonce, images, expect });
  if (attachments.length)
    return { ok: false, status: 409, error: t('Images require a connected Codex App conversation.') };
  if (remote) return sendClaudeRemote(r, { text, nonce, expect });
  if (r.state === 'ended') return { ok: false, status: 409, error: t('This session has ended.') };
  const target = viaTmux(r.agent) && r.meta.tmux ? { ...r.meta.tmux, agent: r.agent } : null,
    bin = tmuxBinary();
  if (!target || !bin || !/^%\d+$/.test(target.pane || '') || !path.isAbsolute(target.socket || ''))
    return {
      ok: false,
      status: 409,
      error: t('This session is view-only. A verified tmux terminal is required.'),
    };
  try {
    const socket = fs.statSync(target.socket);
    if (!socket.isSocket() || (typeof process.getuid === 'function' && socket.uid !== process.getuid()))
      throw Error();
  } catch {
    return { ok: false, status: 409, error: t('This terminal is no longer connected to this session.') };
  }
  if (sending.has(id)) return handingOver(id, nonce);
  sending.set(id, nonce);
  const dir = path.join(HOME, 'state/session-deliveries', id),
    file = path.join(dir, nonce + '.json');
  let handed = false;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.nonce !== nonce || saved.hash !== hash)
        return { ok: false, status: 409, other: true, error: t('This message identifier was already used for different text.') };
      // a pinned replay: only for a delivery stored under this very pin, through this channel, while the pin still holds
      if (expect) {
        if (pinOf(saved.expect) !== pinOf(expect) || (saved.transport || 'tmux') !== 'tmux' || !expectHoldsNow(id, expect, 'tmux'))
          return pinRefused(id, nonce);
        return { ...saved.result, pinned: true };
      }
      return saved.result;
    }
    const hasPending = () => pendingPrompts().some((p) => p.session === id);
    const processOk = () => {
      const old = target.process,
        now = old && processIdentity(old.pid, { fresh: true });
      return (
        now &&
        sameStart(now.started, old.started) &&
        now.tty === target.tty.replace(/^\/dev\//, '') &&
        AGENTS[r.agent]?.tmuxCommand?.test(now.command)
      );
    };
    if (!processOk()) return { ok: false, status: 409, error: errors().target };

    let snapshot = await tmuxSnapshot(target, bin);
    let reason = guardTmux(snapshot, target, hasPending());
    if (reason) return { ok: false, status: 409, error: errors()[reason] };
    // Re-read registry and screen immediately before handing off; never retry keys.
    discovery.invalidate();
    const current = record(id);
    const other = hookFiles()
      .filter((f) => f.endsWith('.json') && f !== id + '.json')
      .some((f) => {
        try {
          const m = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
          return (
            m.tmux?.pane === target.pane &&
            m.tmux?.socket === target.socket &&
            Date.parse(m.at) > Date.parse(r.meta.at)
          );
        } catch {
          return false;
        }
      });
    if (
      other ||
      current?.meta.tmux?.pane !== target.pane ||
      current?.meta.tmux?.tty !== target.tty ||
      current.meta.tmux.socket !== target.socket ||
      (r.meta.live && current.meta.live?.sessionId !== r.meta.live.sessionId)
    )
      return { ok: false, status: 409, error: errors().target };
    snapshot = await tmuxSnapshot(target, bin);
    reason = guardTmux(snapshot, target, hasPending());
    if (reason) return { ok: false, status: 409, error: errors()[reason] };
    if (!processOk()) return { ok: false, status: 409, error: errors().target };
    if (!sendAllowed()) return { ok: false, status: 403, error: t('Session messaging is turned off.') };
    const uncertain = {
      ok: false,
      status: 409,
      uncertain: true,
      error: t('Check the terminal before retrying. The previous delivery may have reached it.'),
    };
    const receipt = path.join(dir, nonce + '.status.json');
    let tracking;
    const buffer = 'mydash-' + crypto.randomBytes(8).toString('hex');
    try {
      // Buffer stdin avoids shell interpretation; bracketed paste keeps newlines literal.
      await new Promise((resolve, reject) => {
        const child = execFile(
          bin,
          ['-u', '-S', target.socket, 'load-buffer', '-b', buffer, '-'],
          { timeout: 2000 },
          (e) => (e ? reject(e) : resolve())
        );
        child.stdin.on('error', () => {});
        child.stdin.end(text);
      });
      // the last wait is over: the settings are read once more, and a switch turned off meanwhile stops everything here
      // (the finally below deletes the loaded buffer; nothing has been pasted and no key has been sent). A definite refusal
      // leaves no delivery record and no receipt, as the Codex and Antigravity refusals do: the page never shows it as sent,
      // and the same nonce sent again once messaging is back on is a fresh attempt, not a replay of this answer
      if (!sendAllowed()) {
        fs.rmSync(receipt, { force: true });
        return { ok: false, status: 403, error: t('Session messaging is turned off.') };
      }
      // the pin, last, after every other refusal; between it and the paste only the record is written (nothing is awaited)
      if (!expectHoldsNow(id, expect, 'tmux')) return pinRefused(id, nonce);
      // The delivery record is created only now, after the last authorisation and right before the paste, so no read of the
      // session can show the message as sent (or judge and keep a receipt for it) before it was allowed to go. The exclusive
      // create still decides who sends this nonce. A receipt with no record cannot belong to any delivery: it goes first.
      fs.rmSync(receipt, { force: true });
      tracking = { hash, nonce, text, createdAt: Date.now(), transport: 'tmux', ...keptPin(expect) };
      try {
        fs.writeFileSync(file, JSON.stringify({ ...tracking, result: uncertain }), { mode: 0o600, flag: 'wx' });
      } catch (e) {
        // another process created this nonce's record first: it is handing the message over, so it may arrive
        if (e?.code === 'EEXIST') return uncertain;
        throw e;
      }
      handed = true;
      await run(
        bin,
        [
          '-u',
          '-S',
          target.socket,
          'paste-buffer',
          '-p',
          '-r',
          '-d',
          '-b',
          buffer,
          '-t',
          target.pane,
          ';',
          'send-keys',
          '-t',
          target.pane,
          'Enter',
        ],
        { timeout: 3000 }
      );
    } finally {
      await run(bin, ['-u', '-S', target.socket, 'delete-buffer', '-b', buffer], { timeout: 1000 }).catch(
        () => {}
      );
    }
    const result = { ok: true, status: 200, transport: 'tmux', delivery: 'terminal', nonce };
    fs.writeFileSync(file, JSON.stringify({ ...tracking, result }), { mode: 0o600 });
    return { ...result, pinned: Boolean(expect) };
  } catch {
    return {
      ok: false,
      status: 409,
      uncertain: handed,
      error: t('Check the terminal before retrying. The previous delivery may have reached it.'),
    };
  } finally {
    sending.delete(id);
  }
}

// A message through the agent's own local interface: Antigravity's (lib/antigravity-send.mjs) or OpenCode's (lib/opencode-send.mjs).
// They do the checking and the sending, and keep the nonce record. The words go in exactly as typed.
const DIRECT = { 'antigravity-rpc': sendRpcText, 'opencode-api': sendServiceText };
async function sendDirect(r, channel, { text, nonce, images: ids, expect = null }) {
  if (r.state === 'ended') return { ok: false, status: 409, error: t('This session has ended.') };
  let images;
  try {
    // the bytes that were checked against the stored manifest (digest, format, size) are the bytes that go out
    images = sessionImages.load(r.id, ids);
  } catch {
    return { ok: false, status: 400, error: t('This image is unavailable.') };
  }
  // the pin, asked by sendText after every other refusal, with nothing awaited between it and the request (also before a pinned
  // replay is answered)
  const admit = () => expectHoldsNow(r.id, expect, channel);
  const out = await DIRECT[channel](r.id, { text, images, nonce, expect }, { authorize: sendAllowed, admit });
  if (out.reason === 'expect_mismatch') return pinRefused(r.id, nonce);
  if (out.reason === 'disabled') return { ok: false, status: 403, reason: 'disabled', error: t('Session messaging is turned off.') };
  if (out.ok)
    return {
      ok: true,
      status: 202,
      transport: channel,
      delivery: { nonce, text, state: 'waiting_receipt', label: terminalLabelFor(r, 'waiting_receipt') },
      pinned: Boolean(expect),
    };
  const agent = AGENTS[r.agent].name;
  const error = {
    bad_request: t('Enter a message of up to 12000 characters without control characters.'),
    nonce_mismatch: t('This message identifier was already used for different text.'),
    busy: t('{agent} is replying. Wait for this turn to finish, then send.', { agent }),
    missing: t('This session is not available.'),
    no_hub: t('{agent} is not running. Open it and try again.', { agent }),
    no_service: t('{agent} is not running. Open it and try again.', { agent }),
  }[out.reason];
  if (out.uncertain)
    return {
      ok: false,
      status: 409,
      uncertain: true,
      error: t('The conversation may have received this message. Check {agent} before sending it again.', { agent }),
    };
  return {
    ok: false,
    status: out.reason === 'bad_request' ? 400 : 409,
    reason: out.reason,
    error: error || t('The message could not be sent to {agent}. Try again in a moment.', { agent }),
  };
}

async function sendClaudeRemote(r, { text, nonce, expect = null }) {
  const id = r.id,
    dir = path.join(HOME, 'state/session-deliveries', id),
    file = path.join(dir, nonce + '.json');
  if (sending.has(id)) return handingOver(id, nonce);
  sending.set(id, nonce);
  try {
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    let prior;
    if (fs.existsSync(file)) {
      prior = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (prior.nonce !== nonce || prior.hash !== hash)
        return {
          ok: false,
          status: 409,
          other: true,
          error: t('This message identifier was already used for different text.'),
        };
      if (!prior.safeRetry) {
        // a pinned replay: only for a delivery stored under this very pin, through this channel, while the pin still holds
        if (expect) {
          if (pinOf(prior.expect) !== pinOf(expect) || prior.transport !== 'claude-remote' || !expectHoldsNow(id, expect, 'claude-remote'))
            return pinRefused(id, nonce);
          return { ...prior.result, pinned: true };
        }
        return prior.result;
      }
    }
    const binding = remoteBinding(r),
      clientId = prior?.clientId || crypto.randomUUID();
    const authorize = () => {
      discovery.invalidate();
      const current = record(id);
      return (
        sendAllowed() &&
        current?.cwd === r.cwd &&
        remoteBinding(current).remoteId === binding.remoteId
      );
    };
    if (!authorize()) return { ok: false, status: 409, error: t('This session is not available.') };
    // the last word, asked after the credentials are in hand and immediately before the message is posted: everything above, then
    // the pin (lib/claude-remote.mjs request)
    let mismatch = false;
    const authorizeSend = () => {
      if (!authorize()) return false;
      mismatch = !expectHoldsNow(id, expect, 'claude-remote');
      return !mismatch;
    };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tracking = {
      hash,
      nonce,
      text,
      clientId,
      createdAt: Date.now(),
      transport: 'claude-remote',
      remoteId: binding.remoteId,
      ...keptPin(expect),
    };
    const uncertain = {
      ok: false,
      status: 409,
      uncertain: true,
      error: t('The session has not confirmed this message. Check the original session before retrying.'),
    };
    fs.writeFileSync(file, JSON.stringify({ ...tracking, result: uncertain }), {
      flag: prior ? 'w' : 'wx',
      mode: 0o600,
    });
    try {
      const sent = await claudeRemote.start(id, binding, { text, clientId, authorize, authorizeSend });
      const result = {
        ok: true,
        status: 202,
        transport: 'claude-remote',
        delivery: { nonce, text, state: 'waiting_receipt', label: terminalLabelFor(r, 'waiting_receipt') },
      };
      fs.writeFileSync(file, JSON.stringify({ ...tracking, ...sent, result }), { mode: 0o600 });
      return { ...result, pinned: Boolean(expect) };
    } catch (e) {
      // the pin stopped holding at the last check, before anything was posted: the record goes back to what it was (none for a
      // first submit, and then the nonce's channel is free again), so nothing is left looking sent
      if (mismatch && e.beforeSend) {
        if (prior) fs.writeFileSync(file, JSON.stringify(prior), { mode: 0o600 });
        else fs.rmSync(file, { force: true });
        return pinRefused(id, nonce);
      }
      const result = e.uncertain
        ? uncertain
        : {
            ok: false,
            status: 409,
            error: t(
              'Claude Remote Control is unavailable. Check the connection in Claude App and try again.'
            ),
          };
      fs.writeFileSync(
        file,
        JSON.stringify({
          ...tracking,
          safeRetry: !e.uncertain && (e.beforeSend || (e.status && e.status < 500)),
          result,
        }),
        { mode: 0o600 }
      );
      return result;
    }
  } finally {
    sending.delete(id);
  }
}

// Only preview an adjacent response to a marked document message. If another user
// speaks first, leave attribution unresolved rather than guessing.
export function replyAfter(rows, marker) {
  const start = rows.findIndex((r) => r.kind === 'user' && r.text?.startsWith(marker + '\n'));
  if (start < 0) return null;
  for (const r of rows.slice(start + 1)) {
    if (r.kind === 'user') return null;
    if (r.kind === 'assistant') return r.text.slice(0, 400);
  }
  return null;
}

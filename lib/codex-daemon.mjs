// Connect only to the user's existing shared Codex daemon. Never start an executor.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { sameProjectShown, sameProjectConfirmed } from './session-discovery.mjs';
import { appView } from './codex-app.mjs';
import { readQuestionItems } from './codex-question-history.mjs';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const same = sameProjectConfirmed;
const error = (reason, uncertain = false) => Object.assign(Error(reason), { reason, uncertain });
export class CodexDaemonBridge extends EventEmitter {
  constructor({
    codexHome = process.env.MYDASH_CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    timeoutMs = 5000,
    desktop = false,
  } = {}) {
    super();
    Object.assign(this, { codexHome, timeoutMs });
    this.socketPath = path.join(codexHome, desktop ? 'foliopier-bridge/desktop.sock' : 'app-server-control/app-server-control.sock');
    this.pending = new Map();
    this.views = new Map();
    this.observing = new Map();
    this.approvals = new Map();
    this.questionRequests = new Map();
    this.questionSubscriptions = new Map();
    this.questionReplies = new Map();
    this.ws = null;
    this.connecting = null;
  }
  secure() {
    try {
      const uid = process.getuid?.(),
        dir = fs.lstatSync(path.dirname(this.socketPath)),
        entry = fs.lstatSync(this.socketPath);
      // Codex 0.166 publishes an owned symlink from its private control directory
      // to a 0600 socket in a separate 0700 daemon directory. Validate both ends.
      const target = fs.realpathSync(this.socketPath),
        parent = fs.lstatSync(path.dirname(target)),
        socket = fs.lstatSync(target);
      return (
        uid != null &&
        dir.isDirectory() &&
        dir.uid === uid &&
        !(dir.mode & 0o077) &&
        (entry.isSocket() || entry.isSymbolicLink()) &&
        entry.uid === uid &&
        parent.isDirectory() &&
        parent.uid === uid &&
        !(parent.mode & 0o077) &&
        socket.isSocket() &&
        socket.uid === uid &&
        !(socket.mode & 0o077)
      );
    } catch {
      return false;
    }
  }
  close(reason = 'daemon_unavailable') {
    const ws = this.ws;
    this.ws = null;
    ws?.terminate();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error(reason, p.mutation));
    }
    this.pending.clear();
    this.views.clear();
    this.approvals.clear();
    this.questionRequests.clear();
    this.questionSubscriptions.clear();
    for (const reply of this.questionReplies.values()) {
      clearTimeout(reply.timer);
      reply.reject(error('question_receipt_unconfirmed', true));
    }
    this.questionReplies.clear();
  }
  async connect() {
    if (!this.secure()) throw error('daemon_unavailable');
    if (this.connecting) return this.connecting;
    if (this.ws?.readyState === WebSocket.OPEN) return;
    this.connecting = (async () => {
      const ws = new WebSocket('ws://localhost/', {
        createConnection: () => net.createConnection(this.socketPath),
        perMessageDeflate: false,
        maxPayload: 64 * 1024 * 1024,
        handshakeTimeout: this.timeoutMs,
        followRedirects: false,
      });
      this.ws = ws;
      ws.on('error', () => {});
      ws.on('close', () => {
        if (this.ws === ws) this.close();
      });
      ws.on('message', (data, binary) => {
        try {
          if (binary) throw error('app_incompatible');
          const m = JSON.parse(data.toString());
          if (Object.hasOwn(m, 'id') && !m.method) {
            const p = this.pending.get(m.id);
            if (!p) return;
            clearTimeout(p.timer);
            this.pending.delete(m.id);
            if (m.error)
              p.reject(
                error(
                  [-32600, -32601, -32602].includes(m.error.code) ? 'app_incompatible' : 'daemon_unavailable',
                  p.mutation && ![-32600, -32601, -32602].includes(m.error.code)
                )
              );
            else p.resolve(m.result);
          } else {
            const id = m.params?.threadId;
            if (typeof id !== 'string') return;
            if (m.method?.endsWith('/requestApproval') || m.method === 'item/tool/requestUserInput')
              this.approvals.set(m.id, id);
            if (m.method === 'item/tool/requestUserInput' && this.questionSubscriptions.has(id))
              this.questionRequests.set(m.id, m);
            if (m.method === 'serverRequest/resolved') {
              const requestId = m.params.requestId;
              this.approvals.delete(requestId);
              if (this.questionRequests.get(requestId)?.params.threadId === id)
                this.questionRequests.delete(requestId);
              const reply = this.questionReplies.get(requestId);
              if (reply?.threadId === id) {
                clearTimeout(reply.timer);
                this.questionReplies.delete(requestId);
                reply.resolve();
              }
            }
            const view = this.views.get(id);
            if (view) view.at = 0;
            this.emit('change');
          }
        } catch (e) {
          this.close(e.reason || 'app_incompatible');
        }
      });
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      const init = await this.request('initialize', {
        clientInfo: { name: 'mydash', title: 'mydash', version: '0.2.5' },
        capabilities: {
          experimentalApi: true,
          // Snapshot polling needs lifecycle events, not every token/tool chunk.
          optOutNotificationMethods: [
            'item/agentMessage/delta',
            'item/commandExecution/outputDelta',
            'item/fileChange/outputDelta',
            'item/reasoning/textDelta',
            'item/reasoning/summaryTextDelta',
            'item/reasoning/summaryPartAdded',
          ],
        },
      });
      if (!init?.codexHome || fs.realpathSync(init.codexHome) !== fs.realpathSync(this.codexHome))
        throw error('app_incompatible');
      ws.send(JSON.stringify({ method: 'initialized', params: {} }));
      ws._socket?.unref();
    })();
    try {
      await this.connecting;
    } catch (e) {
      this.close();
      throw e;
    } finally {
      this.connecting = null;
    }
  }
  request(method, params, mutation = false) {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(error('daemon_unavailable'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(error('daemon_unavailable', mutation));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, mutation });
      this.ws.send(JSON.stringify({ id, method, params }), (e) => {
        if (e && this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error('daemon_unavailable', mutation));
        }
      });
    });
  }
  // confirm: an action. Only a view observed for an action counts, and the thread's own folder (what Codex said) is confirmed
  // against `cwd` with git right now. A display compares the stored folders as shown.
  peek(id, cwd, { confirm = false } = {}) {
    const row = this.views.get(id);
    if (!this.secure() || this.ws?.readyState !== WebSocket.OPEN || !row)
      return { connected: false, reason: 'daemon_unavailable', connectionSource: 'daemon' };
    if (confirm) {
      if (!row.view.connected) return row.view;
      if (!row.confirmed) return { connected: false, reason: 'daemon_unavailable', connectionSource: 'daemon' };
      if (cwd && !same(row.threadCwd, cwd)) return { connected: false, reason: 'app_mismatch', connectionSource: 'daemon' };
      return row.view;
    }
    if (cwd && !sameProjectShown(row.cwd, cwd)) return { connected: false, reason: 'app_mismatch', connectionSource: 'daemon' };
    return row.view;
  }
  // confirm: false for a display (a page refreshing its view): folders are compared as shown, no Git run. An action (the default)
  // confirms them, and never reuses a view or an observation that was only checked for a display.
  async observe(id, cwd, { force = false, confirm = true } = {}) {
    const cmp = confirm ? same : sameProjectShown;
    const fail = (reason) => {
      const view = { connected: false, reason, connectionSource: 'daemon' };
      if (this.views.size >= 50 && !this.views.has(id)) this.views.delete(this.views.keys().next().value);
      this.views.set(id, { cwd, view, at: Date.now(), confirmed: confirm });
      return view;
    };
    if (!UUID.test(id) || !this.secure()) return fail('daemon_unavailable');
    const running = this.observing.get(id);
    if (running && (running.confirm || !confirm)) return running.task;
    const cached = this.views.get(id);
    if (
      !force &&
      cached &&
      (cached.confirmed || !confirm) &&
      Date.now() - cached.at < 750 &&
      cmp(cached.cwd, cwd) &&
      this.ws?.readyState === WebSocket.OPEN
    )
      return cached.view;
    const task = (async () => {
      try {
        await this.connect();
        const { thread } = await this.request('thread/read', { threadId: id, includeTurns: false });
        if (!thread || thread.id !== id || !cmp(thread.cwd, cwd)) return fail('app_mismatch');
        if (thread.canAcceptDirectInput === false || thread.parentThreadId || thread.agentRole || thread.agentNickname)
          return fail('daemon_readonly');
        let loaded = false,
          cursor;
        for (let page = 0; page < 10; page++) {
          const list = await this.request('thread/loaded/list', {
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          if (!Array.isArray(list.data)) return fail('app_incompatible');
          if (list.data.includes(id)) {
            loaded = true;
            break;
          }
          cursor = list.nextCursor;
          if (!cursor) break;
        }
        if (!loaded) return fail('daemon_not_loaded');
        if (thread.canAcceptDirectInput !== true) return fail('daemon_readonly');
        const history = await this.request('thread/turns/list', {
          threadId: id,
          limit: 30,
          itemsView: 'summary',
          sortDirection: 'desc',
        });
        if (!Array.isArray(history.data)) return fail('app_incompatible');
        const ms = (v) => (Number.isFinite(v) ? (v < 1e12 ? v * 1000 : v) : 0);
        const turns = history.data.map((t) => ({
          ...t,
          turnId: t.id,
          turnStartedAtMs: ms(t.startedAt),
          items: t.items || [],
        }));
        const flags = thread.status?.activeFlags || [];
        const needsInput =
          flags.includes('waitingOnApproval') ||
          flags.includes('waitingOnUserInput') ||
          [...this.approvals.values()].includes(id);
        const transcript = appView({
          cwd: thread.cwd,
          turns,
          threadRuntimeStatus: thread.status,
          requests: needsInput ? [{}] : [],
        });
        const current = transcript.turns.at(-1);
        const view = {
          ...transcript,
          connected: true,
          connectionSource: 'daemon',
          steerTurnId: !needsInput && thread.status?.type === 'active' &&
            current?.status === 'inProgress' && UUID.test(current.id) ? current.id : null,
          state: needsInput
            ? 'needs_input'
            : thread.status?.type === 'active' || transcript.state === 'busy'
              ? 'busy'
              : thread.status?.type === 'idle'
                ? 'idle'
                : 'unknown',
        };
        if (this.views.size >= 50) this.views.delete(this.views.keys().next().value);
        this.views.set(id, { cwd, threadCwd: thread.cwd, view, at: Date.now(), confirmed: confirm });
        return view;
      } catch (e) {
        return fail(e.reason || 'daemon_unavailable');
      }
    })();
    const row = { task, confirm };
    this.observing.set(id, row);
    try {
      return await task;
    } finally {
      if (this.observing.get(id) === row) this.observing.delete(id);
    }
  }
  async questionHistory(id, callId, turnId) {
    if (!UUID.test(id) || !UUID.test(turnId) || !this.secure()) return null;
    return readQuestionItems((method, params) => this.request(method, params), id, callId, turnId);
  }
  async start(id, cwd, { text, images = [], clientId, expectedTurnId, authorize = () => true }) {
    if (
      !UUID.test(id) ||
      !UUID.test(clientId) ||
      typeof text !== 'string' ||
      text.length > 12000 ||
      (!text.trim() && !images.length) ||
      images.length > 4 ||
      images.some((x) => !path.isAbsolute(x.path || ''))
    )
      throw error('invalid-input');
    const view = await this.observe(id, cwd, { force: true });
    const ready = expectedTurnId ? view.steerTurnId === expectedTurnId : view.state === 'idle';
    if (!view.connected || !same(view.cwd, cwd) || !ready || !authorize()) throw error('daemon_not_ready');
    const result = await this.request(
      expectedTurnId ? 'turn/steer' : 'turn/start',
      {
        threadId: id,
        clientUserMessageId: clientId,
        ...(expectedTurnId ? { expectedTurnId } : {}),
        input: [
          ...(text.trim() ? [{ type: 'text', text }] : []),
          ...images.map((x) => ({ type: 'localImage', path: x.path })),
        ],
      },
      true
    );
    const turnId = expectedTurnId ? result?.turnId : result?.turn?.id;
    if (!turnId || (expectedTurnId && turnId !== expectedTurnId)) throw error('daemon_unavailable', true);
    const cached = this.views.get(id);
    if (cached) cached.at = 0;
    return { turnId };
  }
  async watchQuestions(id, cwd) {
    if (!this.secure()) throw error('daemon_unavailable');
    let sub = this.questionSubscriptions.get(id);
    if (sub && !same(sub.cwd, cwd)) throw error('app_mismatch');
    if (!sub) {
      sub = { cwd };
      this.questionSubscriptions.set(id, sub);
      sub.ready = (async () => {
        const view = await this.observe(id, cwd, { force: true });
        if (!view.connected) throw error(view.reason);
        if (!['busy', 'needs_input'].includes(view.state)) throw error('question_not_ready');
        // Attaching to the already loaded thread replays its pending server requests.
        const { thread } = await this.request('thread/resume', { threadId: id, excludeTurns: true });
        if (thread?.id !== id || !same(thread.cwd, cwd)) throw error('app_mismatch');
      })();
    }
    try {
      await sub.ready;
      if (this.questionSubscriptions.get(id) !== sub) throw error('daemon_unavailable');
    } catch (e) {
      if (this.questionSubscriptions.get(id) === sub) await this.unwatchQuestions(id);
      throw e;
    }
    return [...this.questionRequests.values()].filter(request => request.params.threadId === id);
  }
  async unwatchQuestions(id) {
    if (!this.questionSubscriptions.delete(id)) return;
    for (const [key, request] of this.questionRequests) {
      if (request.params.threadId === id) this.questionRequests.delete(key);
    }
    if (this.ws?.readyState === WebSocket.OPEN)
      await this.request('thread/unsubscribe', { threadId: id }).catch(() => {});
  }
  async submitQuestion(request, result) {
    const { id, params } = request;
    if (!this.secure() || this.ws?.readyState !== WebSocket.OPEN) throw error('daemon_unavailable');
    if (this.questionRequests.get(id) !== request || this.questionReplies.has(id)) throw error('question_not_ready');
    await new Promise((resolve, reject) => {
      const uncertain = () => {
        clearTimeout(timer);
        this.questionReplies.delete(id);
        reject(error('question_receipt_unconfirmed', true));
      };
      const timer = setTimeout(uncertain, this.timeoutMs);
      this.questionReplies.set(id, { threadId: params.threadId, timer, resolve, reject });
      this.ws.send(JSON.stringify({ id, result }), err => {
        if (err && this.questionReplies.has(id)) uncertain();
      });
    });
  }
}
export const codexDaemon = new CodexDaemonBridge();
export const codexDesktopDaemon = new CodexDaemonBridge({ desktop: true });

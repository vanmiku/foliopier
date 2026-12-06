// Responses only to existing, exactly matched native questions. Never approvals,
// model settings, a new conversation, or an unbound user message.
import crypto from 'node:crypto';
import { codexApp } from './codex-app.mjs';
import { codexDaemon, codexDesktopDaemon } from './codex-daemon.mjs';
import { codexNativeQueue } from './codex-native-queue.mjs';
import { readAsyncQuestionResult, readCliQuestionResult } from './codex-question-result.mjs';
import { CodexWake, openCodexThread } from './codex-wake.mjs';
import { SessionDiscovery, canonicalProject } from './session-discovery.mjs';
const QUEUE_FALLBACK = new Set(['app_ipc_offline', 'app_closed']);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (reason, uncertain = false) => Object.assign(Error(reason), { reason, uncertain });
const same = (a, b) => Boolean(canonicalProject(a)) && canonicalProject(a) === canonicalProject(b);
const labels = (q) =>
  (Array.isArray(q?.options) ? q.options : []).map((x) => (typeof x === 'string' ? x : x?.label));
const questionText = (q) => q.question || q.title || '';
function matches(native, questions) {
  return (
    Array.isArray(native) &&
    native.length === questions.length &&
    native.every(
      (q, i) =>
        q &&
        !q.isSecret &&
        questionText(q) === questions[i].question &&
        JSON.stringify(labels(q)) === JSON.stringify(labels(questions[i]))
    )
  );
}
function items(state) {
  const source = state.turnHistory?.history?.entitiesByKey;
  const turns = (source ? Object.values(source) : state.turns || [])
    .slice()
    .sort((a, b) => (a.turnStartedAtMs || 0) - (b.turnStartedAtMs || 0));
  return turns.flatMap((t) => t.items || []);
}
function replies(state) {
  const result = new Map();
  for (const item of items(state)) {
    if (
      item.type !== 'userMessage' &&
      !(item.type === 'steeringUserMessage' && (!item.status || item.status === 'accepted'))
    )
      continue;
    const parts = item.content || item.input || [],
      text = parts
        .filter((x) => x.type === 'text')
        .map((x) => x.text || '')
        .join('\n')
        .trim();
    const match =
      /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(text);
    if (!match) continue;
    try {
      const parsed = JSON.parse(match[1]);
      for (const r of Array.isArray(parsed) ? parsed : [parsed])
        if (
          typeof r.questionItemId === 'string' &&
          typeof r.answer === 'string' &&
          !result.has(r.questionItemId)
        )
          result.set(r.questionItemId, item.clientId ? { ...r, clientId: item.clientId } : r);
    } catch {}
  }
  return result;
}
export function nativeQuestion(state, binding, questions) {
  if (!state || !binding?.callId || !Array.isArray(questions) || !questions.length) return null;
  if (binding.tool === 'request_user_input') {
    const r = (state.requests || []).find(
      (r) => r.method === 'item/tool/requestUserInput' && r.params?.itemId === binding.callId
    );
    if (!r || !matches(r.params.questions || [], questions)) return null;
    return { kind: 'sync', requestId: r.id, questions: r.params.questions };
  }
  if (binding.tool !== 'request_user_input_async') return null;
  const item = items(state).find(
    (x) => x.type === 'agentMessage' && x.id === binding.callId && matches(x.questions || [], questions)
  );
  if (!item) return null;
  const ids = questions.map((_, i) => JSON.stringify(['request_user_input_async', binding.callId, i]));
  const answered = replies(state),
    existing = ids.map((id) => answered.get(id));
  if (existing.some(Boolean))
    return {
      kind: 'async',
      ids,
      resolved: existing.every(Boolean),
      partial: !existing.every(Boolean),
      replies: existing,
    };
  return { kind: 'async', ids, questions: item.questions };
}
function equalAnswers(a, b) {
  const norm = (x) => (Array.isArray(x) ? x : x?.answers || [x]);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}
function answerStrings(p, answers) {
  return p.questions.map((x) => {
    const a = answers?.[x.question];
    if (typeof a !== 'string' && !Array.isArray(a)) throw fail('question_invalid_answer');
    const value = Array.isArray(a) ? a.join('\n') : a;
    if (!value.trim() || value.length > 2000) throw fail('question_invalid_answer');
    return value;
  });
}
function answerInput(p, q, strings) {
  const response = p.questions.map((x, i) => ({
    questionItemId: q.ids[i], question: x.question, answer: strings[i],
  }));
  const text = '<send_user_message_question_reply>\n' + JSON.stringify(response) + '\n</send_user_message_question_reply>';
  if (text.length > 12000) throw fail('question_too_long');
  return text;
}

export class CodexQuestions {
  constructor({
    bridge = codexApp,
    daemon = codexDaemon,
    desktopDaemon = codexDesktopDaemon,
    queue = codexNativeQueue,
    resolve,
    receiptMs = 2000,
    platform = process.platform,
    open = openCodexThread,
    wakeOptions = {},
  } = {}) {
    this.bridge = bridge;
    this.daemon = daemon;
    this.desktopDaemon = desktopDaemon;
    this.queue = queue;
    const discovery = new SessionDiscovery();
    this.resolve = resolve || ((id) => discovery.get(id));
    this.receiptMs = receiptMs;
    this.platform = platform;
    this.wakeGrants = new Map();
    this.wake = new CodexWake({
      ...wakeOptions,
      bridge,
      open,
      authorize: (id, cwd) => {
        const grant = this.wakeGrants.get(id);
        return Boolean(grant && same(grant.cwd, cwd) && grant.authorize());
      },
    });
  }
  state(id, cwd) {
    const view = this.bridge.peek(id, cwd),
      state = this.bridge.snapshots.get(id)?.state;
    return view.connected && state?.id === id && same(state.cwd, cwd) ? state : null;
  }
  async question(p, { refresh = false } = {}) {
    try {
      return await this.questionOnce(p, { refresh });
    } catch (e) {
      // Owner processes can change after an App wake. Only repeat read-side
      // discovery; no mutation is retried or moved to another transport.
      if (e.reason !== 'question_owner_changed' || e.uncertain) throw e;
      return this.questionOnce(p, { refresh: true });
    }
  }
  async questionOnce(p, { refresh = false } = {}) {
    if (
      p.tool !== 'codex' ||
      p.kind !== 'question' ||
      !UUID.test(p.session || '') ||
      !['request_user_input', 'request_user_input_async'].includes(p.native?.tool)
    )
      throw fail('question_unavailable');
    const record = this.resolve(p.session);
    if (!record || !same(record.cwd, p.cwd)) throw fail('question_project_mismatch');
    const view = refresh
      ? await this.bridge.refresh(p.session, record.cwd)
      : await this.bridge.observe(p.session, record.cwd);
    if (!view.connected)
      throw Object.assign(fail(view.reason || 'question_unavailable'), { step: 'observe' });
    let q = nativeQuestion(this.state(p.session, record.cwd), p.native, p.questions);
    if (q?.resolved) return { q, record, view };
    if (q?.partial) throw fail('question_partial');
    if (!q) throw fail('question_not_ready');
    let owner;
    try {
      owner = await this.bridge.request(
        'thread-owner-discovery',
        { hostId: 'local', conversationId: p.session },
        1,
        view.owner
      );
    } catch (e) {
      e.step = 'owner';
      if (['no-client-found', 'connection-closed', 'request-timeout'].includes(e.message))
        e.reason = 'question_owner_changed';
      throw e;
    }
    if (owner.handledByClientId !== view.owner)
      throw Object.assign(fail('question_owner_changed'), { step: 'owner' });
    if (owner.result?.supportsUntrustedAppInput !== true || !this.bridge.secure())
      throw Object.assign(fail('app_incompatible'), { step: 'owner' });
    q = nativeQuestion(this.state(p.session, record.cwd), p.native, p.questions);
    if (q?.resolved) return { q, record, view };
    if (q?.partial) throw fail('question_partial');
    if (!q) throw fail('question_not_ready');
    return { q, record, view };
  }
  asyncQuestionRecord(p) {
    if (!p.both || p.tool !== 'codex' || p.kind !== 'question' || p.native?.tool !== 'request_user_input_async' || !UUID.test(p.session)) return null;
    const record = this.resolve(p.session);
    return record && same(record.cwd, p.cwd) ? record : null;
  }

  async rejectedAsync(p) {
    const record = this.asyncQuestionRecord(p);
    return Boolean(record && (await readAsyncQuestionResult(record.transcript, p.native.callId))?.accepted === false);
  }

  async queuedQuestion(p) {
    const record = this.asyncQuestionRecord(p);
    if (!record) return null;
    const items = await this.queue.questionHistory(p.session, record.cwd, p.native.callId);
    const q = items && nativeQuestion({ turns: [{ items }] }, p.native, p.questions);
    return q ? { q, record } : null;
  }

  async daemonQuestion(p) {
    const record = this.asyncQuestionRecord(p);
    if (!record) return null;
    for (const daemon of [this.desktopDaemon, this.daemon]) {
      const view = await daemon.observe(p.session, record.cwd, { force: true }).catch(() => null);
      if (!view?.connected || !view.steerTurnId) continue;
      const turnId = view.steerTurnId;
      const read = async () => {
        const rows = await daemon.questionHistory(p.session, p.native.callId, turnId);
        return rows && nativeQuestion({ turns: [{ items: rows }] }, p.native, p.questions);
      };
      const q = await read().catch(() => null);
      if (q) return { q, read, record, turnId, daemon };
    }
    return null;
  }

  async steerAnswer(p, binding, answers, { clientId, authorize }) {
    const { q, read, record, turnId, daemon } = binding;
    if (q.resolved) return { source: 'native' };
    if (q.partial || !authorize()) throw fail('question_not_ready');
    const text = answerInput(p, q, answerStrings(p, answers));
    try {
      await daemon.start(p.session, record.cwd, { text, clientId, expectedTurnId: turnId, authorize });
    } catch (e) {
      // Only this preflight failure proves that no input was sent.
      if (e.reason === 'daemon_not_ready') return null;
      if (e.uncertain) throw fail('question_receipt_unconfirmed', true);
      throw e;
    }
    const until = Date.now() + this.receiptMs;
    do {
      const receipt = await read().catch(() => null);
      if (receipt?.resolved) {
        return { source: receipt.replies.every(reply => reply.clientId === clientId) ? 'web' : 'native' };
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    } while (Date.now() < until);
    throw fail('question_receipt_unconfirmed', true);
  }

  async queueAnswer(p, answers, { clientId, authorize, prepare }, original) {
    const binding = await this.queuedQuestion(p).catch(() => null);
    if (!binding) throw original;
    if (binding.q.resolved) return { source: 'native' };
    if (binding.q.partial || !authorize()) throw fail('question_not_ready');
    const text = answerInput(p, binding.q, answerStrings(p, answers));
    prepare();
    try {
      await this.queue.start(p.session, binding.record.cwd, { text, clientId, authorize });
      return { source: 'queue' };
    } catch (error) {
      throw fail(error.uncertain ? 'question_receipt_unconfirmed' : 'app_ipc_offline', Boolean(error.uncertain));
    }
  }

  async cancelQueuedAnswer(p) {
    const record = this.resolve(p.session);
    return Boolean(record && same(record.cwd, p.cwd)
      && await this.queue.cancelQuestionAnswer(p.session, record.cwd, p.nativeDelivery.clientId));
  }

  async queuedOutcome(p) {
    const delivery = p.nativeDelivery;
    const binding = await this.queuedQuestion(p);
    if (!binding) return null;
    const { q, record } = binding;
    if (q.resolved) {
      if (q.replies.every(reply => reply.clientId === delivery.clientId)) return 'web';
      // A native answer can win while the web answer is still queued.
      if (await this.queue.cancelQuestionAnswer(p.session, record.cwd, delivery.clientId)) return 'native';
    }
    return null;
  }

  async check(p, { refresh = false, recover = false, authorize = () => true } = {}) {
    if (p.nativeDelivery) throw fail('question_receipt_unconfirmed', true);
    if (!authorize()) throw fail('question_unavailable');
    if (p.cliFirst) {
      const result = await this.cliStatus(p);
      if (!authorize()) throw fail('question_unavailable');
      return result;
    }
    let result;
    try {
      result = await this.question(p, { refresh });
    } catch (e) {
      if (QUEUE_FALLBACK.has(e.reason)) {
        const live = await this.daemonQuestion(p).catch(() => null);
        if (live && authorize() && !live.q.partial) return { state: live.q.resolved ? 'answered' : 'ready' };
        const binding = await this.queuedQuestion(p).catch(() => null);
        if (binding && authorize()) {
          if (binding.q.resolved) return { state: 'answered' };
          if (!binding.q.partial) return { state: 'queue-ready' };
        }
      }
      // Only an explicit reconnect may load the existing original App thread.
      // Never wake on mismatched projects, unsupported protocols or unknown delivery.
      if (
        !recover ||
        this.platform !== 'darwin' ||
        !['app_not_open', 'app_closed', 'app_unavailable', 'app_ipc_offline'].includes(e.reason)
      )
        throw e;
      const record = this.resolve(p.session);
      if (!record || !same(record.cwd, p.cwd) || !authorize()) throw fail('question_project_mismatch');
      const grant = { cwd: record.cwd, authorize };
      this.wakeGrants.set(p.session, grant);
      try {
        const wake = await this.wake.ensure(p.session, record.cwd, { manual: true });
        if (wake.state !== 'connected') throw fail(wake.reason || 'app_wake_failed');
        if (!authorize()) throw fail('question_unavailable');
        result = await this.question(p);
      } finally {
        if (this.wakeGrants.get(p.session) === grant) this.wakeGrants.delete(p.session);
      }
    }
    if (!authorize()) throw fail('question_unavailable');
    return { state: result.q.resolved ? 'answered' : 'ready' };
  }
  async answer(p, { answers }, { clientId = crypto.randomUUID(), authorize = () => true, prepare = () => {} } = {}) {
    if (!UUID.test(clientId)) throw fail('question_unavailable');
    if (p.cliFirst) {
      const receipt = await this.answerCli(p, answers, authorize);
      if (receipt) return receipt;
    }
    let direct;
    try { direct = await this.question(p); }
    catch (error) {
      if (!QUEUE_FALLBACK.has(error.reason)) throw error;
      const live = await this.daemonQuestion(p).catch(() => null);
      if (live) {
        const receipt = await this.steerAnswer(p, live, answers, { clientId, authorize });
        if (receipt) return receipt;
      }
      return this.queueAnswer(p, answers, { clientId, authorize, prepare }, error);
    }
    const { q, record, view } = direct;
    if (q.resolved) return { source: 'native' };
    if (!authorize()) throw fail('question_not_ready');
    const strings = answerStrings(p, answers);
    let method, params;
    if (q.kind === 'sync') {
      method = 'thread-follower-submit-user-input';
      params = {
        conversationId: p.session,
        requestId: q.requestId,
        response: {
          answers: Object.fromEntries(q.questions.map((x, i) => [x.id, { answers: [strings[i]] }])),
        },
      };
    } else {
      const text = answerInput(p, q, strings);
      const input = [{ type: 'text', text, text_elements: [] }];
      if (this.bridge.peek(p.session, record.cwd).state === 'busy') {
        method = 'thread-follower-steer-turn';
        // The desktop's steer handler dereferences this draft before dispatch.
        // Mirror the native question composer's restore data; inherit the
        // original thread's model, collaboration mode and permissions.
        const restoreMessage = {
          id: clientId,
          text,
          cwd: record.cwd,
          createdAt: Date.now(),
          context: {
            prompt: text,
            turnTrigger: 'send_user_message_async_question',
            addedFiles: [],
            fileAttachments: [],
            ideContext: null,
            imageAttachments: [],
          },
        };
        params = { conversationId: p.session, input, clientUserMessageId: clientId, restoreMessage };
      } else {
        method = 'thread-follower-start-turn';
        params = {
          conversationId: p.session,
          turnStart: {
            request: { threadId: p.session, input, clientUserMessageId: clientId },
            context: { inheritThreadSettings: true },
          },
        };
      }
    }
    let r;
    try {
      // These are local-host envelopes. Only start-turn uses v2; steer and
      // submit-user-input use v1. A target client does not change the version.
      const version = method === 'thread-follower-start-turn' ? 2 : 1;
      r = await this.bridge.request(method, params, version, view.owner, true);
    } catch (e) {
      e.step = 'dispatch';
      if (e.message === 'no-client-found') e.reason = 'question_owner_changed';
      throw e;
    }
    if (r.handledByClientId !== view.owner) throw fail('question_owner_changed', true);
    try {
      const until = Date.now() + this.receiptMs;
      do {
        const state = this.state(p.session, record.cwd);
        if (!state) throw fail('question_receipt_unconfirmed', true);
        if (q.kind === 'async') {
          const receipt = nativeQuestion(state, p.native, p.questions);
          if (receipt?.resolved)
            return { source: receipt.replies.every((x, i) => x.answer === strings[i]) ? 'web' : 'native' };
        } else {
          const receipt = items(state).find(
            (x) => x.type === 'userInputResponse' && String(x.requestId) === String(q.requestId)
          );
          if (receipt)
            return {
              source: q.questions.every((x, i) => equalAnswers(receipt.answers?.[x.id], [strings[i]]))
                ? 'web'
                : 'native',
            };
        }
        await new Promise((r) => setTimeout(r, 20));
      } while (Date.now() < until);
      throw fail('question_receipt_unconfirmed', true);
    } catch (e) {
      e.uncertain = true;
      e.step = 'receipt';
      throw e;
    }
  }
  cliRecord(p) {
    if (!p.cliFirst || p.tool !== 'codex' || p.kind !== 'question' || !UUID.test(p.session)
      || p.native?.tool !== 'request_user_input' || !p.native.turnId)
      throw fail('question_unavailable');
    const record = this.resolve(p.session);
    if (!record || !same(record.cwd, p.cwd)) throw fail('question_project_mismatch');
    return record;
  }
  async cliRequest(p, record) {
    const requests = await this.daemon.watchQuestions(p.session, record.cwd);
    const request = requests.find(r => r.params.threadId === p.session
      && r.params.turnId === p.native.turnId && r.params.itemId === p.native.callId);
    if (!request || !matches(request.params.questions, p.questions)
      || !request.params.questions.every((q, i) => q.id === p.native.questionIds[i]))
      throw fail('question_not_ready');
    return request;
  }
  cliOutcome(p, record, expected = null) {
    const result = readCliQuestionResult(record.transcript, p.native.callId, p.native.turnId);
    if (!result) return null;
    const ids = p.native.questionIds;
    if (!ids.every(id => Array.isArray(result.answers?.[id]?.answers)
      && result.answers[id].answers.some(value => typeof value === 'string' && value.trim())))
      return { state: 'cancelled' };
    const sameAnswer = expected && ids.every((id, i) => equalAnswers(result.answers[id], [expected[i]]));
    return { state: 'answered', source: sameAnswer ? 'web' : 'native' };
  }
  async cliStatus(p) {
    const record = this.cliRecord(p);
    try {
      await this.cliRequest(p, record);
      return { state: 'ready' };
    } catch (e) {
      const expected = p.nativeDelivery?.candidate ? answerStrings(p, p.nativeDelivery.candidate.answers) : null;
      const outcome = this.cliOutcome(p, record, expected);
      if (outcome) return outcome;
      if (p.cliFirst.delayMs === 0) {
        // Older desktop clients can also issue a synchronous question.
        const desktop = await this.question(p).catch(() => null);
        if (desktop) return { state: desktop.q.resolved ? 'answered' : 'ready' };
      }
      throw e;
    }
  }
  async answerCli(p, answers, authorize) {
    const record = this.cliRecord(p);
    const strings = answerStrings(p, answers);
    let request;
    try {
      request = await this.cliRequest(p, record);
    } catch (e) {
      const outcome = this.cliOutcome(p, record);
      if (outcome?.state === 'answered') return outcome;
      if (outcome?.state === 'cancelled') throw fail('question_cancelled');
      if (p.cliFirst.delayMs === 0) return null;
      throw e;
    }
    if (!authorize()) throw fail('question_not_ready');
    await this.daemon.submitQuestion(request, {
      answers: Object.fromEntries(p.native.questionIds.map((id, i) => [id, { answers: [strings[i]] }])),
    });
    const until = Date.now() + this.receiptMs;
    do {
      const outcome = this.cliOutcome(p, record, strings);
      if (outcome?.state === 'answered') return outcome;
      if (outcome?.state === 'cancelled') throw fail('question_cancelled');
      await new Promise(r => setTimeout(r, 25));
    } while (Date.now() < until);
    throw fail('question_receipt_unconfirmed', true);
  }
}

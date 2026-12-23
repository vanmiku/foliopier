// A web answer to an Antigravity question or command-permission prompt, delivered to that exact native step only
// (cascadeId + trajectoryId + stepIndex, recorded when the copy was made; see lib/antigravity-watch.mjs), and only while that step
// still asks exactly what the copy showed (sameRequest: full command and tool, or question texts, option labels and ids). The same role as
// lib/codex-questions.mjs for Codex. The caller (server.mjs) has already claimed the prompt, synchronously, in the prompt store
// (nativeDelivery 'dispatching', checked and set with no await in between), so two web answers can never both get here.
//
// First answer wins. deliver():
//   1. reads overview() fresh (the one await before the send);
//   2. checks, synchronously, that the claim still holds and that the exact step is still waiting. If it is gone it was answered
//      in the app: { source: 'native' }, nothing is sent and the caller closes the copy as answered in Antigravity. If it no
//      longer asks exactly what the copy showed: { source: 'changed' }, nothing is sent, the copy closes ("answer in Antigravity");
//   3. builds the answer synchronously and sends it: answerQuestion() / approve() write the request inside the same synchronous
//      run (the hub file is read and the request is written to the socket before their first await), so nothing of ours runs
//      between the check and the send. The send is pinned to the hub instance (pid + port) that answered the check.
// The residual race: the user can answer in the app after the app replied to (1) and before our request arrives, a window of
// roughly one local HTTP round trip (milliseconds). After an answer the app marks the step DONE/ERROR within the same second
// (probe E), but whether it then refuses or applies a second answer to a DONE step is not verified. That window is accepted.
//
// Failures. Before the send (the interface is down, the claim was dropped, the step changed): nothing was sent → { sent: false },
// the user may try again. During the send (any RpcError, any other error): we cannot know whether it arrived → { sent: true },
// the caller says it is unclear whether it counted, to look in the app, and never sends it again, automatically or otherwise.
// Errors carry only a reason and an RpcError code: never an answer, a command, a question or the token.
import { overviewPinned, answerQuestion, approve, RpcError } from './antigravity-rpc.mjs';

const fail = (reason, { sent = false, code = '' } = {}) => Object.assign(new Error(reason), { reason, sent, code });
const codeOf = e => (e instanceof RpcError ? e.code : 'unknown');
export const sameWaiting = (w, n) => Boolean(w && n && w.trajectoryId === n.trajectoryId && w.stepIndex === n.stepIndex);

// Is the fresh step w still exactly what the copy p showed? Questions: same texts, same multi-select, same option labels and
// the same option ids, in order. Permissions: same tool and the same full command (the copy keeps it uncut; see createPrompt).
export function sameRequest(p, w) {
  if (!w || w.kind !== p?.kind) return false;
  if (p.kind === 'permission') return typeof w.command === 'string' && w.command === p.input && typeof w.tool === 'string' && w.tool === p.toolName;
  const qs = w.questions, ids = p.native?.optionIds;
  return Array.isArray(qs) && Array.isArray(p.questions) && Array.isArray(ids) && qs.length === p.questions.length && ids.length === qs.length
    && qs.every((q, i) => {
      const mine = p.questions[i];
      return q.question === mine.question && Boolean(q.multi) === Boolean(mine.multiSelect) && Array.isArray(ids[i])
        && q.options.length === mine.options.length && ids[i].length === q.options.length
        && q.options.every((o, j) => o.label === mine.options[j].label && o.id === ids[i][j]);
    });
}

// The web answer (validatePromptAnswer's { answers: { question: label | [labels] } }) as Antigravity answers, against the fresh
// step w (already checked with sameRequest): picks that are all known labels become option ids, anything else (the form's
// "Other") is the written-in text.
export function nativeAnswers(p, w, answer) {
  return w.questions.map((q, i) => {
    const picks = [].concat(answer?.answers?.[p.questions[i].question] ?? []).map(String).filter(x => x.trim());
    if (!picks.length) throw fail('bad_answer');
    const ids = picks.map(x => q.options.find(o => o.label === x)?.id);
    if (ids.every(Boolean) && (q.multi || ids.length === 1)) return { optionIds: [...new Set(ids)] };
    return { text: picks.join(', ') };
  });
}

// p: a pending mirrored prompt (prompts.mirroredNative); answer: validatePromptAnswer(p, body).answer.
// authorize(): is our claim still the one on the prompt?
// → { source: 'web' } sent · { source: 'native' } the step is gone (answered in the app) · { source: 'changed' } the step is no
//   longer what the copy showed · { source: 'missing' } the conversation is not listed; in the last three nothing was sent. Or throws { reason, sent, code }.
// The check and the send go to the same hub instance: the send is pinned to the one that answered the check, and fails
// ('hub_changed', counted as sent: never retried) if another one took over in between.
export async function deliver(p, answer, { authorize = () => true, rpc = { overviewPinned, answerQuestion, approve } } = {}) {
  const n = p?.native;
  if (!n) throw fail('native_changed');
  let all, hub;
  try { ({ all, hub } = await rpc.overviewPinned()); }
  catch (e) { throw fail('native_unreachable', { code: codeOf(e) }); }
  // ---- no await from here until the send ----
  if (!authorize()) throw fail('claim_lost');
  const conv = all.get(n.cascadeId);
  if (!conv) return { source: 'missing' }; // the conversation is not in the list: no proof it was answered or deleted (P28)
  const w = conv.waiting?.find(x => sameWaiting(x, n));
  if (!w) return { source: 'native' };
  if (!sameRequest(p, w)) return { source: 'changed' };
  const pin = { pin: hub };
  let send;
  if (p.kind === 'question') send = rpc.answerQuestion(n.cascadeId, w, nativeAnswers(p, w, answer), pin);
  else if (answer?.decision === 'allow' || answer?.decision === 'deny')
    // allow: this once only (the client sends PERMISSION_SCOPE_ONCE); deny: the user's words, if any, as the alternative instruction
    send = rpc.approve(n.cascadeId, w, { allow: answer.decision === 'allow', reason: answer.decision === 'deny' ? String(answer.message || '') : '' }, pin);
  else throw fail('bad_answer');
  try { await send; }
  catch (e) { throw fail('not_delivered', { sent: true, code: codeOf(e) }); }
  return { source: 'web' };
}

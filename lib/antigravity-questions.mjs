// A web answer to an Antigravity question or command-permission prompt, delivered to that exact native step only
// (cascadeId + trajectoryId + stepIndex, recorded when the copy was made; see lib/antigravity-watch.mjs). The same role as
// lib/codex-questions.mjs for Codex. The caller (server.mjs) has already claimed the prompt, synchronously, in the prompt store
// (nativeDelivery 'dispatching', checked and set with no await in between), so two web answers can never both get here.
//
// First answer wins. deliver():
//   1. reads overview() fresh (the one await before the send);
//   2. checks, synchronously, that the claim still holds and that the exact step is still waiting. If it is gone it was answered
//      in the app: { source: 'native' }, nothing is sent and the caller closes the copy as answered in Antigravity;
//   3. builds the answer synchronously and sends it: answerQuestion() / approve() write the request inside the same synchronous
//      run (the hub file is read and the request is written to the socket before their first await), so nothing of ours runs
//      between the check and the send.
// The residual race: the user can answer in the app after the app replied to (1) and before our request arrives, a window of
// roughly one local HTTP round trip (milliseconds). After an answer the app marks the step DONE/ERROR within the same second
// (probe E), but whether it then refuses or applies a second answer to a DONE step is not verified. That window is accepted.
//
// Failures. Before the send (the interface is down, the claim was dropped, the step changed): nothing was sent → { sent: false },
// the user may try again. During the send (any RpcError, any other error): we cannot know whether it arrived → { sent: true },
// the caller marks it "did not reach Antigravity, answer it in the app" and never sends it again, automatically or otherwise.
// Errors carry only a reason and an RpcError code: never an answer, a command, a question or the token.
import { overview, answerQuestion, approve, RpcError } from './antigravity-rpc.mjs';

const fail = (reason, { sent = false, code = '' } = {}) => Object.assign(new Error(reason), { reason, sent, code });
const codeOf = e => (e instanceof RpcError ? e.code : 'unknown');
export const sameWaiting = (w, n) => Boolean(w && n && w.trajectoryId === n.trajectoryId && w.stepIndex === n.stepIndex);

// The web answer (validatePromptAnswer's { answers: { question: label | [labels] } }) as Antigravity answers, against the fresh
// step w. The copy here was made from the same step, so questions and option labels must still match one for one; picks that
// are all known labels become option ids, anything else (the form's "Other") is the written-in text.
export function nativeAnswers(p, w, answer) {
  const qs = w?.questions;
  if (w?.kind !== 'question' || !Array.isArray(qs) || !Array.isArray(p.questions) || qs.length !== p.questions.length) throw fail('native_changed');
  return qs.map((q, i) => {
    const mine = p.questions[i];
    if (q.question !== mine.question || Boolean(q.multi) !== Boolean(mine.multiSelect) || q.options.length !== mine.options.length
      || q.options.some((o, j) => o.label !== mine.options[j].label)) throw fail('native_changed');
    const picks = [].concat(answer?.answers?.[mine.question] ?? []).map(String).filter(s => s.trim());
    if (!picks.length) throw fail('bad_answer');
    const ids = picks.map(x => q.options.find(o => o.label === x)?.id);
    if (ids.every(Boolean) && (q.multi || ids.length === 1)) return { optionIds: [...new Set(ids)] };
    return { text: picks.join(', ') };
  });
}

// p: a pending mirrored prompt (prompts.mirroredNative); answer: validatePromptAnswer(p, body).answer.
// authorize(): is our claim still the one on the prompt? → { source: 'web' | 'native' }, or throws { reason, sent, code }.
export async function deliver(p, answer, { authorize = () => true, rpc = { overview, answerQuestion, approve } } = {}) {
  const n = p?.native;
  if (!n) throw fail('native_changed');
  let all;
  try { all = await rpc.overview(); }
  catch (e) { throw fail('native_unreachable', { code: codeOf(e) }); }
  // ---- no await from here until the send ----
  if (!authorize()) throw fail('claim_lost');
  const w = all.get(n.cascadeId)?.waiting?.find(x => sameWaiting(x, n));
  if (!w) return { source: 'native' };
  let send;
  if (p.kind === 'question') {
    const answers = nativeAnswers(p, w, answer);
    send = rpc.answerQuestion(n.cascadeId, w, answers);
  } else if (p.kind === 'permission' && w.kind === 'permission' && (answer?.decision === 'allow' || answer?.decision === 'deny')) {
    // allow: this once only (the client sends PERMISSION_SCOPE_ONCE); deny: the user's words, if any, as the alternative instruction
    send = rpc.approve(n.cascadeId, w, { allow: answer.decision === 'allow', reason: answer.decision === 'deny' ? String(answer.message || '') : '' });
  } else throw fail('native_changed');
  try { await send; }
  catch (e) { throw fail('not_delivered', { sent: true, code: codeOf(e) }); }
  return { source: 'web' };
}

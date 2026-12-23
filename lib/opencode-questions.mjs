// What an OpenCode session waits for, as FolioPier shows it, and a web answer to exactly that request.
//   a question      a "form" of the session made by its question tool: fields q0, q1…, options whose value is their label, free text allowed
//   an approval     a "permission" request: { action, resources, source: { messageID, id } }; what it is about stands in that tool call
// Both have an id of their own, never reused, and OpenCode takes one answer only: a second one is refused (409 / 404). So whichever side
// answers first wins, and a web answer can never overwrite one given in the app.
import { answerableQuestions, LIMITS } from './antigravity-status.mjs';
import { connected } from './opencode-status.mjs';
import { hidesText } from './hidden-text.mjs';
import { ApiError, getForm, getMessage, listForms, listPermissions, replyForm, replyPermission, services } from './opencode-api.mjs';

const text = v => (typeof v === 'string' ? v : '');
const REQUEST = /^[\w-]{4,100}$/;

// → { kind: 'question', requestId, questions: [{ key, question, header, multi, options }], answerable }
export function questionOf(form) {
  if (!form || !REQUEST.test(form.id) || !Array.isArray(form.fields) || !form.fields.length) return null;
  const questions = form.fields.filter(f => f?.hidden !== true).map(f => ({
    key: text(f.key), question: (text(f.description) || text(f.title) || text(form.title)).trim(), header: text(f.description) ? text(f.title) : '',
    multi: f.type === 'multiselect', options: (Array.isArray(f.options) ? f.options : []).map(o => ({ label: text(o?.label), description: text(o?.description) })),
  }));
  if (!questions.length || questions.some(q => !q.question)) return null;
  // Only the question tool's own shape is answered from here. Anything else (a form of an outside service: numbers, switches, conditions) is a reminder.
  const plain = form.metadata?.kind === 'question' && form.fields.every(f => ['string', 'multiselect'].includes(f?.type) && f.key && f.custom === true && !f.hidden && !(f.when?.length)
    && !['format', 'pattern', 'minLength', 'maxLength', 'minItems', 'maxItems'].some(k => f[k] !== undefined) && (f.options || []).every(o => o?.value === o?.label));
  // shown whole, and each answer has a field of its own to go to
  const whole = new Set(questions.map(q => q.key)).size === questions.length && questions.every(q => q.key.length <= 64 && q.header.length <= 60 && q.options.every(o => o.description.length <= 600));
  return { kind: 'question', requestId: form.id, questions, answerable: plain && whole && answerableQuestions(questions) };
}

const TOOL = { read: 'Read', webfetch: 'WebFetch', websearch: 'WebSearch', glob: 'Glob', grep: 'Grep' };
const FIELD = { read: 'file_path', webfetch: 'url', websearch: 'query', glob: 'pattern', grep: 'pattern' };
const show = x => JSON.stringify(x, null, 2);
// call: the tool call it comes from ({ name, input }), null when there is none
// → { kind: 'permission', requestId, tool, command, description, answerable }. answerable only for the kinds known here, and only when
// all of what the request and its tool call say is in what is shown: nothing cut, nothing invisible, nothing left out unmentioned.
export function permissionOf(p, call) {
  if (!p || !REQUEST.test(p.id) || !text(p.action)) return null;
  const input = call?.input && typeof call.input === 'object' && !Array.isArray(call.input) ? call.input : null;
  const resources = Array.isArray(p.resources) ? p.resources : [], one = resources.length === 1 ? text(resources[0]) : '';
  const known = Boolean(input && call.name) && resources.length > 0 && resources.every(x => text(x));
  const out = (tool, command, { answerable = true, notes = [] } = {}) => {
    const description = [text(p.message), ...notes].filter(Boolean).join('\n');
    return { kind: 'permission', requestId: p.id, tool, command, description, answerable: known && answerable && command.length <= LIMITS.command && tool.length <= LIMITS.tool && description.length <= 2000 && ![tool, command, description].some(hidesText) };
  };
  const meta = p.metadata && typeof p.metadata === 'object' && Object.keys(p.metadata).length ? { metadata: p.metadata } : {};
  if (p.action === 'shell') {
    // the request itself only names patterns; what would run is the command of the call, with every setting that changes how
    const command = text(input?.command), rest = Object.entries(input || {}).filter(([k]) => k !== 'command');
    if (call?.name !== 'shell' || !command) return out('shell', resources.map(String).join('\n'), { answerable: false });
    return out('shell', command, { notes: [...rest, ...Object.entries(meta.metadata || {})].map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`) });
  }
  if (p.action === 'external_directory') return out(p.action, show({ paths: resources, for: call?.name, input, ...meta }));
  if (p.action === 'edit') {
    const files = Array.isArray(p.metadata?.files) ? p.metadata.files : [];
    const changes = files.flatMap(f => text(f?.patch).split('\n')), whole = files.length > 0 && files.every(f => text(f?.patch).trim());
    return out(one ? 'Edit' : p.action, show({ ...(one ? { file_path: one } : { files: resources }), ...(whole ? { changes } : { input, ...meta }) }), { answerable: whole });
  }
  if (Object.hasOwn(TOOL, p.action) && one) return out(TOOL[p.action], show({ [FIELD[p.action]]: one, input }), { answerable: call?.name === p.action });
  // a tool that asks under its own name (an outside service's tool): the call says all of it. Anything else is not known here
  return out(p.action, show({ resources, input, ...meta }), { answerable: call?.name === p.action });
}

async function callOf(s, sessionId, source) {
  if (source?.type !== 'tool' || !text(source.messageID) || !text(source.id)) return null;
  const message = await getMessage(s, sessionId, source.messageID);
  const part = (Array.isArray(message.content) ? message.content : []).find(x => x?.type === 'tool' && x.id === source.id);
  return part ? { name: text(part.name), input: part.state?.input } : null;
}
// Everything a session waits for right now. A session that is gone waits for nothing.
export async function waitingIn(s, sessionId) {
  try {
    const [forms, permissions] = await Promise.all([listForms(s, sessionId), listPermissions(s, sessionId)]);
    const asked = await Promise.all(permissions.map(async p => permissionOf(p, await callOf(s, sessionId, p.source))));
    return [...forms.map(questionOf), ...asked].filter(Boolean);
  } catch (e) { if (e instanceof ApiError && e.code === 'http_404') return []; throw e; }
}
// How a question that no longer waits ended: 'terminal' (answered in the app), 'cancelled', or null when OpenCode no longer knows
export async function questionEnd(s, sessionId, requestId) {
  try { const { status } = (await getForm(s, sessionId, requestId)).state || {}; return status === 'answered' ? 'terminal' : status === 'cancelled' ? 'cancelled' : null; } catch { return null; }
}

// Does the request still ask exactly what the copy p shows?
export function sameRequest(p, w) {
  if (!w || w.kind !== p.kind || !w.answerable) return false;
  if (p.kind === 'permission') return w.command === p.input && w.tool === p.toolName && w.description === p.description;
  const keys = p.native.fieldKeys;
  return w.questions.length === p.questions.length && w.questions.every((q, i) => {
    const mine = p.questions[i];
    return q.key === keys?.[i] && q.question === mine.question && q.header === mine.header && q.multi === Boolean(mine.multiSelect) && q.options.length === mine.options.length
      && q.options.every((o, j) => o.label === mine.options[j].label && o.description === mine.options[j].description);
  });
}
const fail = (reason, { sent = false, code = '' } = {}) => Object.assign(new Error(reason), { reason, sent, code });

// p: a pending mirrored prompt; answer: validatePromptAnswer(p, body).answer. authorize(): is our claim still the one on the prompt?
// → { source: 'web' } sent · { source: 'native', ended? } it no longer waits (answered or cancelled there) · { source: 'changed' }.
// Throws { reason, sent, code }: sent: true means OpenCode may have it; the caller never sends it again.
export async function deliver(p, answer, { authorize = () => true } = {}) {
  const n = p.native;
  let s, w;
  if (!connected()) throw fail('native_unreachable', { code: 'not_connected' });
  try {
    s = (await services()).find(x => x.name === n.service);
    if (!s) throw new ApiError('no_service');
    w = (await waitingIn(s, n.sessionId)).find(x => x.requestId === n.requestId);
  } catch (e) { throw fail('native_unreachable', { code: e.code || 'unknown' }); }
  const gone = async () => ({ source: 'native', ended: p.kind === 'question' ? await questionEnd(s, n.sessionId, n.requestId) : null });
  if (!w) return gone();
  if (!sameRequest(p, w)) return { source: 'changed' };
  // ---- no await from here until the request is written ----
  if (!connected() || !authorize()) throw fail('claim_lost');
  let send;
  if (p.kind === 'question') {
    const out = {};
    for (const q of w.questions) {
      const picks = [].concat(answer?.answers?.[q.question] ?? []).map(String).filter(x => x.trim());
      if (!picks.length) throw fail('bad_answer');
      out[q.key] = q.multi ? [...new Set(picks)] : picks.join(', ');
    }
    send = replyForm(s, n.sessionId, n.requestId, out);
  } else if (answer?.decision === 'allow') send = replyPermission(s, n.sessionId, n.requestId, { decision: 'once' });
  else if (answer?.decision === 'deny') send = replyPermission(s, n.sessionId, n.requestId, { decision: 'reject', ...(answer.message ? { message: String(answer.message) } : {}) });
  else throw fail('bad_answer');
  try { await send; } catch (e) {
    if (e.code === 'http_404' || e.code === 'http_409') return gone(); // answered there in between
    if (e.code === 'refused' && !e.sent) throw fail('native_unreachable', { code: e.code });
    throw fail('not_delivered', { sent: e.sent !== false, code: e.code || 'unknown' });
  }
  return { source: 'web' };
}

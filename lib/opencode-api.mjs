// OpenCode's local service, the one its own window and terminal client talk to. The app writes where it listens and the password into
//   <state>/service.json   (other release channels: service-<channel>.json)   { version, url, pid, password }
// The password never leaves this file: not in an error, a log line or a return value. Written against 2.6.7.
//
// A service counts as reachable only when it is on this computer, its process is alive, the file is this user's, the system says that
// very process listens on that address (asked before the password goes anywhere, lib/port-owner.mjs), and /api/info answers with that
// pid and version. The listener is asked for again after any failure, and every half minute.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { t } from './i18n.mjs';
import { isServiceName, stateHome } from './opencode-store.mjs';
import { listensOn } from './port-owner.mjs';

const MAX = 32 * 1024 * 1024;
// code: no_service · refused · timeout · bad_reply · http_<status>. sent: the request may have been acted on
export class ApiError extends Error {
  constructor(code, { sent = false, tag = '' } = {}) { super(code); this.code = code; this.sent = sent; this.tag = tag; }
}

const secrets = new WeakMap(); // service object → password
function readService(name) {
  const file = path.join(stateHome(), name);
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 65536 || (typeof process.getuid === 'function' && st.uid !== process.getuid())) return null;
    const j = JSON.parse(fs.readFileSync(file, 'utf8')), url = new URL(j.url);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !Number(url.port)) return null;
    if (!Number.isSafeInteger(j.pid) || j.pid < 2 || typeof j.password !== 'string' || !j.password || typeof j.version !== 'string') return null;
    try { process.kill(j.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    const s = { name, host: url.hostname === '[::1]' ? '::1' : '127.0.0.1', port: Number(url.port), pid: j.pid, version: j.version, instance: `${j.pid}:${url.port}` };
    secrets.set(s, j.password);
    return s;
  } catch { return null; }
}

const VERIFIED = 30_000, verified = new Map(); // instance → when the system last said the registered process holds the address
async function trusted(s) {
  if (Date.now() - (verified.get(s.instance) ?? -Infinity) < VERIFIED) return true;
  if (!(await listensOn(s.pid, s.host, s.port))) return false;
  verified.clear(); verified.set(s.instance, Date.now());
  return true;
}

function request(s, method, target, { body, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    let connected = false, done = false;
    const finish = (fn, x) => { if (done) return; done = true; clearTimeout(timer); fn(x); };
    // until the connection stands nothing can have arrived; after that only an answer tells (a read changes nothing either way)
    const fail = code => { verified.delete(s.instance); finish(reject, new ApiError(code, { sent: connected && method !== 'GET' })); };
    const req = http.request({
      host: s.host, port: s.port, method, path: target, agent: false,
      headers: { authorization: 'Basic ' + Buffer.from(`opencode:${secrets.get(s)}`).toString('base64'), accept: 'application/json', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
    }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { if ((size += c.length) > MAX) { fail('bad_reply'); req.destroy(); } else chunks.push(c); });
      res.on('error', () => fail('refused'));
      res.on('aborted', () => fail('refused'));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; if (text) { try { json = JSON.parse(text); } catch {} }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (text && json === null) return fail('bad_reply');
          return finish(resolve, json);
        }
        // 4xx: refused, nothing was done. Anything else: unknown
        finish(reject, new ApiError(`http_${res.statusCode}`, { sent: method !== 'GET' && !(res.statusCode >= 400 && res.statusCode < 500), tag: typeof json?._tag === 'string' ? json._tag.slice(0, 60) : '' }));
      });
    });
    const timer = setTimeout(() => { fail('timeout'); req.destroy(); }, timeoutMs);
    req.on('socket', socket => { if (socket.connecting) socket.once('connect', () => { connected = true; }); else connected = true; });
    req.on('error', () => fail('refused'));
    req.end(data);
  });
}

// The services that answer right now, checked. []: OpenCode is not running (or none of them passed)
export async function services() {
  let names = []; try { names = fs.readdirSync(stateHome()).filter(isServiceName).sort(); } catch { return []; }
  const checked = await Promise.all(names.map(async name => {
    const s = readService(name); if (!s) return null;
    try {
      if (!(await trusted(s))) return null;
      const info = await request(s, 'GET', '/api/info', { timeoutMs: 2500 });
      if (info?.pid === s.pid && info?.version === s.version) return s;
      verified.delete(s.instance); return null;
    } catch { return null; }
  }));
  return checked.filter(Boolean);
}

const at = (id, ...rest) => ['/api/session', ...[id, ...rest].map(encodeURIComponent)].join('/');
const list = x => { const v = Array.isArray(x) ? x : x?.data; if (!Array.isArray(v)) throw new ApiError('bad_reply'); return v; };
const one = x => { const v = x?.data ?? x; if (!v || typeof v !== 'object') throw new ApiError('bad_reply'); return v; };
// ids of the sessions with a turn running (one that waits for the user counts as running)
export async function activeSessions(s) {
  const v = one(await request(s, 'GET', '/api/session/active'));
  return Object.keys(v);
}
export const getSession = async (s, id) => one(await request(s, 'GET', at(id)));
export const getMessage = async (s, id, message) => one(await request(s, 'GET', at(id, 'message', message)));
export const listForms = async (s, id) => list(await request(s, 'GET', at(id, 'form')));
export const getForm = async (s, id, form) => one(await request(s, 'GET', at(id, 'form', form)));
export const listPermissions = async (s, id) => list(await request(s, 'GET', at(id, 'permission')));
export const replyForm = (s, id, form, answer) => request(s, 'POST', at(id, 'form', form, 'reply'), { body: { answer }, timeoutMs: 8000 });
export const replyPermission = (s, id, permission, body) => request(s, 'POST', at(id, 'permission', permission, 'reply'), { body, timeoutMs: 8000 });
export const postPrompt = async (s, id, body) => one(await request(s, 'POST', at(id, 'prompt'), { body, timeoutMs: 20_000 }));

// What the watcher (lib/opencode-watch.mjs) saw in its last good round, for the session list and the send button, both in the same process.
const FRESH = 20_000;
let live = { at: 0, ok: null, reason: '', states: new Map() };
export const setLive = ({ ok, reason = '', states = new Map() }) => { live = { at: Date.now(), ok, reason, states }; };
export const liveState = id => (live.ok === true && Date.now() - live.at < FRESH ? live.states.get(id) || null : null);
// true: answered lately; false: it did not; null: nobody looked (not connected, or another process)
export const serviceUp = () => (live.ok !== null && Date.now() - live.at < FRESH ? live.ok : null);

// The doctor line, only while OpenCode is running (it answers questions and takes messages only then). Never the password or the port
export async function doctorCheck() {
  let there = false; try { there = fs.readdirSync(stateHome()).filter(isServiceName).some(readService); } catch {}
  if (!there) return null;
  const [s] = await services();
  return s
    ? { id: 'opencode-api', ok: true, level: 'optional', detail: t('OpenCode local service: connected (version {v})', { v: s.version }) }
    : { id: 'opencode-api', ok: false, level: 'optional', detail: t('OpenCode local service: no answer, questions and approvals stay in OpenCode'), fix: t('Restart OpenCode') };
}

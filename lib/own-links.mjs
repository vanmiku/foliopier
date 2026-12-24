// Links to this workbench that carry its full address. `foliopier publish` prints one, agents write it into documents and messages,
// and it only works where that name can be reached: opened through a relay it leaves the relay, and after a rename it leads nowhere.
// ownPath() gives the path of such a link, which works wherever the page itself was opened. Only addresses known to be this
// workbench's count, port included: other services run on the same machine.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, automaticBaseUrl, cleanName, peekConfig, readMeta } from './store.mjs';

// What FolioPier AI called its own device in a tailnet by default; other names it had are kept in config.formerNames (rememberNames)
const DEFAULT_NAMES = ['mydash', 'foliopier'];
const PAGE = /^\/(?:$|(?:p|f|prompts|workflow)\/|(?:sessions|settings|search|needs|today)(?:\/|$))/;
const lower = list => (list || []).map(x => String(x).toLowerCase());
const ownPort = c => Number(process.env.MYDASH_PORT || c.port || 4870);
const webPorts = c => new Set([80, 443, Number(c.publicPort || 80), Number(c.httpsPort || 443)]);
const portOf = u => Number(u.port || (u.protocol === 'https:' ? 443 : 80));
const named = (host, names, suffix) => names.some(n => host === n || (suffix && host === `${n}.${String(suffix).toLowerCase()}`));
const formerNames = c => [...lower(c.formerNames), ...DEFAULT_NAMES].filter(n => !lower(c.tailnetNames).includes(n));

// Changes when the answers may: part of the key under which rendered files are kept
export const ownKey = (c = peekConfig()) => JSON.stringify([automaticBaseUrl(c), c.httpsUrl, c.tailnetNames, c.tailnetSuffix, c.allowedHosts, c.formerNames, ownPort(c), c.publicPort, c.httpsPort]);
// The configuration with names that are no longer used added to the ones to recognise
export const rememberNames = (c, names) => names.length ? { ...c, formerNames: [...new Set([...lower(c.formerNames), ...lower(names)])].slice(-20) } : c;
// A name this workbench had before. Shares leave out links to it, as they do for its present address
export const formerHost = (host, c = peekConfig()) => named(String(host).toLowerCase(), formerNames(c), c.tailnetSuffix);

function current(u, c) {
  const port = portOf(u);
  if (['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return port === ownPort(c);
  if (named(u.hostname, lower(c.tailnetNames), c.tailnetSuffix)) return webPorts(c).has(port);
  for (const a of [automaticBaseUrl(c), c.httpsUrl]) try { const own = new URL(a); if (own.hostname === u.hostname && portOf(own) === port) return true; } catch {}
  return lower(c.allowedHosts).some(h => h === u.host || (h === u.hostname && webPorts(c).has(port)));
}
// A former name can belong to another machine by now: the document itself has to be here
function hasDocument(pathname) {
  const m = pathname.match(/^\/[pf]\/([^/]+)(?:\/([^/]+))?/);
  if (!m) return false;
  let project, slug; try { project = decodeURIComponent(m[1]); slug = m[2] && decodeURIComponent(m[2]); } catch { return false; }
  if ([project, slug].some(x => x && cleanName(x) !== x)) return false;
  return slug ? Boolean(readMeta(project, slug)) : fs.existsSync(path.join(DATA_DIR, project));
}
export function ownPath(value, c = peekConfig()) {
  if (!/^https?:\/\//i.test(value)) return null;
  let u; try { u = new URL(value); } catch { return null; }
  if (u.username || u.password || !PAGE.test(u.pathname)) return null;
  if (!current(u, c) && !(formerHost(u.hostname, c) && webPorts(c).has(portOf(u)) && hasDocument(u.pathname))) return null;
  return u.pathname + u.search + u.hash;
}
// The agent's answers under an item are linked in the browser, which cannot know these addresses: each answer brings its own
export const withOwnLinks = asks => (asks || []).map(a => {
  const links = Object.fromEntries((String(a.reply?.text || '').match(/https?:\/\/[^\s<]+/g) || []).map(x => [x, ownPath(x)]).filter(x => x[1]));
  return Object.keys(links).length ? { ...a, reply: { ...a.reply, links } } : a;
});

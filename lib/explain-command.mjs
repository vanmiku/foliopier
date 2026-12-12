// Plain-language reading of a permission request, for the permission page, the push text and the "needs you" list.
// Rules only: no model, no network, no new dependency. The command is never run, only read.
//   explainPermission({ toolName, input, description, suggestions, cwd })
//     → { summary, steps, files: [{ path, outside }], risks: [{ level: 'high' | 'note', text }], why }
// Anything unclear is described plainly ("Run foo") and never guessed at. Any error falls back to a generic sentence.
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n.mjs';

const MAX_INPUT = 8000, MAX_SEGMENTS = 60, MAX_STEPS = 6, MAX_FILES = 8, MAX_DEPTH = 3;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g; // NUL and friends never reach the page or a push

// ---------------------------------------------------------------- reading the shell text
// Cuts a command line into segments (split by && || ; | & and newlines) of words and redirects.
// Understands single and double quotes, backslash escapes, $(...) and `...` (kept inside the word), comments and heredocs.
function parse(src) {
  const s = String(src ?? '').slice(0, MAX_INPUT).replace(CONTROL, ''), n = s.length;
  const segs = [];
  const fresh = () => ({ words: [], redirects: [], heredoc: false, sep: '', subs: [] });
  let cur = fresh();
  let word = null, redir = null, i = 0;
  const heredocs = [];
  const flush = () => {
    if (word === null) return;
    if (redir === 'skip') redir = null;
    else if (redir) { cur.redirects.push({ op: redir, target: word }); redir = null; }
    else cur.words.push(word);
    word = null;
  };
  const end = sep => {
    flush(); redir = null;
    if (cur.words.length || cur.redirects.length || cur.heredoc) { cur.sep = sep; segs.push(cur); }
    cur = fresh();
  };
  const sub = text => { if (cur.subs.length < 20 && text.trim()) cur.subs.push(text); }; // the text inside $(...), `...` and <(...) is a command too
  const matching = (from, open, close) => { // the index after the bracket that closes the one at `from`
    let depth = 0;
    for (let j = from; j < n; j++) {
      const c = s[j];
      if (c === '\\') j++;
      else if (c === "'") { const e = s.indexOf("'", j + 1); if (e < 0) return n; j = e; }
      else if (c === open) depth++;
      else if (c === close && --depth === 0) return j + 1;
    }
    return n;
  };
  while (i < n && segs.length < MAX_SEGMENTS + 1) {
    const c = s[i];
    if (c === '\n') {
      end('\n'); i++;
      while (heredocs.length) { // the heredoc body runs to a line that is only the delimiter
        const h = heredocs.shift();
        while (i < n) {
          let e = s.indexOf('\n', i); if (e < 0) e = n;
          const line = s.slice(i, e); i = Math.min(n, e + 1);
          if ((h.strip ? line.trim() : line) === h.delim) break;
        }
      }
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { flush(); i++; continue; }
    if (c === '#' && word === null) { while (i < n && s[i] !== '\n') i++; continue; }
    if (c === '\\') {
      if (s[i + 1] === '\n') { i += 2; continue; }
      word = (word ?? '') + (s[i + 1] ?? ''); i += 2; continue;
    }
    if (c === "'") {
      const e = s.indexOf("'", i + 1), stop = e < 0 ? n : e;
      word = (word ?? '') + s.slice(i + 1, stop); i = stop + 1; continue;
    }
    if (c === '"') {
      let j = i + 1, buf = '';
      while (j < n && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < n) { if (s[j + 1] !== '\n') buf += '"\\$`'.includes(s[j + 1]) ? s[j + 1] : s[j] + s[j + 1]; j += 2; }
        else if (s[j] === '$' && s[j + 1] === '(') { const e = matching(j + 1, '(', ')'); sub(s.slice(j + 2, s[e - 1] === ')' ? e - 1 : e)); buf += s.slice(j, e); j = e; }
        else buf += s[j++];
      }
      word = (word ?? '') + buf; i = j + 1; continue;
    }
    if (c === '$' && s[i + 1] === '(') { const e = matching(i + 1, '(', ')'); sub(s.slice(i + 2, s[e - 1] === ')' ? e - 1 : e)); word = (word ?? '') + s.slice(i, e); i = e; continue; }
    if (c === '`') { const e = s.indexOf('`', i + 1), stop = e < 0 ? n : e + 1; sub(s.slice(i + 1, e < 0 ? n : e)); word = (word ?? '') + s.slice(i, stop); i = stop; continue; }
    if (c === '&' && s[i + 1] === '&') { end('&&'); i += 2; continue; }
    if (c === '|' && s[i + 1] === '|') { end('||'); i += 2; continue; }
    if (c === '|' && s[i + 1] === '&') { end('|'); i += 2; continue; }
    if (c === '|') { end('|'); i++; continue; }
    if (c === ';') { end(';'); i++; continue; }
    if (c === '(' || c === ')') { end(';'); i++; continue; }
    if (c === '&' && s[i + 1] === '>') { flush(); i += 2; redir = '>'; if (s[i] === '>') { redir = '>>'; i++; } continue; }
    if (c === '&') { end('&'); i++; continue; }
    if ((c === '<' || c === '>') && s[i + 1] === '(') { const e = matching(i + 1, '(', ')'); sub(s.slice(i + 2, s[e - 1] === ')' ? e - 1 : e)); word = (word ?? '') + s.slice(i, e); i = e; continue; } // <(cmd)
    if (c === '<' || c === '>') {
      if (word !== null && /^\d$/.test(word)) word = null; // 2> and friends: the digit is the file descriptor
      flush();
      if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') { // heredoc
        let j = i + 2, strip = false;
        if (s[j] === '-') { strip = true; j++; }
        while (s[j] === ' ' || s[j] === '\t') j++;
        let delim = '';
        for (; j < n && !/[\s;&|<>()]/.test(s[j]); j++) {
          if (s[j] === "'" || s[j] === '"') { const e = s.indexOf(s[j], j + 1), stop = e < 0 ? n : e; delim += s.slice(j + 1, stop); j = stop; }
          else if (s[j] === '\\') { delim += s[j + 1] ?? ''; j++; }
          else delim += s[j];
        }
        cur.heredoc = true; heredocs.push({ delim, strip }); i = j; continue;
      }
      let op = c, j = i + 1;
      if (c === '<' && s[j] === '<') j = i + 3; // here-string
      else if (c === '>' && s[j] === '>') { op = '>>'; j++; }
      else if (c === '>' && s[j] === '|') j++;
      else if (c === '>' && s[j] === '&') { j++; redir = 'skip'; i = j; continue; } // 2>&1
      redir = op; i = j; continue;
    }
    word = (word ?? '') + c; i++;
  }
  end('');
  return segs;
}

const base = w => { const b = path.basename(String(w ?? '')); return b || String(w ?? ''); };
const SECRET_WORD = /^-{0,2}[A-Za-z0-9_-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*=\S/i;
const SECRET_BEARER = /\bBearer\s+\S{8,}/;
const USERINFO = /[\w.+-]+:[^\s/@:]+@[\w.-]+/; // user:pass@host, with or without a scheme
const URL_SECRET = /[?&][\w-]*(?:key|token|secret|passw(?:or)?d|pwd|auth|sig(?:nature)?)[\w-]*=[^&\s#]/i; // ?api_key=… in a URL
const DB_CLIENTS = new Set(['mysql', 'mysqldump', 'mysqladmin', 'mariadb']); // -pSECRET glued together

// Masks anything that looks like a secret in text that is going on a page or into a push. Runs over every string the explainer returns.
const SECRET_PREFIX = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[a-z]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,})/g;
export function redact(text) {
  return String(text ?? '').replace(CONTROL, '')
    .replace(/[\w.+-]+:[^\s/@:]+@(?=[\w.-])/g, '***@')
    .replace(/\bBearer\s+[^\s"')]+/gi, 'Bearer ***')
    .replace(/\b(Authorization\s*[:=]\s*)(?!Bearer\s)[^\s"')]+/gi, '$1***')
    .replace(/\b(mysql|mysqldump|mysqladmin|mariadb)\b([^|;&\n]*?\s)-p\S+/gi, '$1$2-p***')
    .replace(/([^\w-]|^)(-{0,2}[\w-]*(?:key|token|secret|passw(?:or)?d|pwd|auth|sig(?:nature)?)[\w-]*)=([^&\s#"')]*)/gi, '$1$2=***')
    .replace(SECRET_PREFIX, '***');
}
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const XARGS_VALUE_FLAGS = ['-n', '-I', '-P', '-d', '-L', '-s', '-E', '-a', '-l'];
const SSH_VALUE_FLAGS = ['-i', '-p', '-o', '-l', '-J', '-F', '-L', '-R', '-D', '-E', '-b', '-c', '-e', '-m', '-S', '-W', '-w'];
function sshParts(args) {
  const { pos } = split(args, SSH_VALUE_FLAGS);
  return { host: (pos[0] || '').replace(/^.*@/, ''), text: pos.slice(1).join(' ') };
}

// Takes the wrappers off the front: FOO=bar, sudo, timeout N, nohup, env, time, nice …
function unwrap(words) {
  const w = words.slice(); const out = { words: w, sudo: false, secret: false };
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) { if (SECRET_WORD.test(w[0])) out.secret = true; w.shift(); }
  for (let guard = 0; guard < 8 && w.length; guard++) {
    const c = base(w[0]);
    if (c === 'sudo' || c === 'doas') {
      out.sudo = true; w.shift();
      while (w.length && w[0].startsWith('-')) { const f = w.shift(); if (['-u', '-g', '-C', '-h', '-p', '-U', '-r', '-t'].includes(f)) w.shift(); }
    } else if (c === 'timeout') {
      w.shift(); while (w.length && w[0].startsWith('-')) { const f = w.shift(); if (['-s', '-k'].includes(f)) w.shift(); }
      if (w.length && /^[\d.]+[smhd]?$/.test(w[0])) w.shift();
    } else if (c === 'watch') {
      w.shift(); while (w.length && w[0].startsWith('-')) { const f = w.shift(); if (['-n', '-d'].includes(f) && w.length && /^[\d.]+$/.test(w[0])) w.shift(); }
    } else if (c === 'nohup' || c === 'time' || c === 'builtin' || c === 'exec' || c === 'stdbuf') {
      w.shift();
    } else if (c === 'nice') {
      w.shift(); if (w[0] === '-n') w.splice(0, 2); else if (/^-\d+$/.test(w[0] || '')) w.shift();
    } else if (c === 'command' && !/^-[vV]/.test(w[1] || '')) {
      w.shift();
    } else if (c === 'env') {
      w.shift();
      while (w.length && (w[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) { if (SECRET_WORD.test(w[0])) out.secret = true; w.shift(); }
    } else break;
  }
  const dbClient = DB_CLIENTS.has(base(w[0]));
  if (w.some(x => SECRET_WORD.test(x) || SECRET_BEARER.test(x) || USERINFO.test(x) || URL_SECRET.test(x) || (dbClient && /^-p\S/.test(x)))) out.secret = true;
  return out;
}

// ---------------------------------------------------------------- small helpers
// Words that do not start with "-" are positional; `valueFlags` swallow the word after them. "-" alone is stdin.
function split(args, valueFlags = []) {
  const flags = [], pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { pos.push(...args.slice(i + 1)); break; }
    if (a.startsWith('-') && a.length >= 1) { flags.push(a); if (valueFlags.includes(a)) i++; } else pos.push(a);
  }
  return { flags, pos: pos.filter(x => x !== '') };
}
const short = (flags, ch) => flags.some(f => /^-[A-Za-z]+$/.test(f) && f.includes(ch));
const long = (flags, name) => flags.some(f => f === name || f.startsWith(name + '='));
const clip = (x, n = 40) => (x.length > n ? x.slice(0, n - 1) + '…' : x);
const nm = list => (list.length ? list.slice(0, 3).map(x => clip(x)).join(', ') + (list.length > 3 ? ` +${list.length - 3}` : '') : '');
const pathLike = x => !!x && x.length < 300 && !/\s/.test(x) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(x) && !/^[$`(]/.test(x.replace(/^\$\{?HOME\}?/, '')) &&
  (/^(\/|~|\.{1,2}\/)/.test(x) || x.includes('/') || /^[\w.@+-]+\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(x));
const hostOf = x => { try { return new URL(x).host; } catch { return ''; } };
const urlsIn = args => args.filter(a => /^[a-z][a-z0-9+.-]*:\/\//i.test(a));
const home = () => os.homedir();
const expand = p => String(p).replace(/^~(?=\/|$)/, home()).replace(/^\$\{?HOME\}?(?=\/|$)/, home());
function resolveIn(p, dir) {
  const e = expand(p);
  if (/[$`]/.test(e)) return null;
  return path.resolve(dir || '/', e);
}
const within = (r, dir) => r === dir || r.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
function protectedPlace(r) {
  if (!r) return false;
  const h = home();
  return ['.ssh', '.zshrc', '.bashrc', '.zprofile', '.bash_profile', '.claude', '.codex'].some(x => within(r, path.join(h, x)))
    || ['/etc', '/usr', '/Library', '/System', '/bin', '/sbin', '/private/etc'].some(d => within(r, d));
}
const risk = (level, text) => ({ level, text });

// ---------------------------------------------------------------- one command, in words
const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'tac']);
const FILE_LOOKERS = {
  ls: () => t('List files'), stat: () => t('Check file details'), du: () => t('Check disk usage'), df: () => t('Check free disk space'),
  file: () => t('Check file types'), wc: () => t('Count lines or words'), diff: () => t('Compare files'), sort: () => t('Sort text'),
  uniq: () => t('Sort text'), cut: () => t('Process text'), tr: () => t('Process text'), realpath: () => t('Check file details'),
};
const PLAIN = {
  echo: () => t('Print text'), printf: () => t('Print text'), pwd: () => t('Show the current folder'), date: () => t('Check the date or time'),
  whoami: () => t('Check which user this is'), uname: () => t('Check system details'), sleep: () => t('Wait a moment'), ps: () => t('List running processes'),
  which: () => t('Check where a program is'), whereis: () => t('Check where a program is'), type: () => t('Check where a program is'),
  test: () => t('Check a condition'), '[': () => t('Check a condition'), true: () => t('Check a condition'), false: () => t('Check a condition'),
  basename: () => t('Work with file names'), dirname: () => t('Work with file names'), printenv: () => t('Look at environment variables'),
  export: () => t('Set shell variables'), source: () => t('Load a shell script into this shell'), '.': () => t('Load a shell script into this shell'),
  set: () => t('Set shell variables'), unset: () => t('Set shell variables'), alias: () => t('Set shell variables'),
  tar: () => t('Pack or unpack an archive'), zip: () => t('Pack or unpack an archive'), unzip: () => t('Pack or unpack an archive'), gzip: () => t('Pack or unpack an archive'),
  top: () => t('List running processes'), lsof: () => t('List open files and ports'),
};

function gitRule(a) {
  let i = 0;
  while (i < a.length && a[i].startsWith('-')) { if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(a[i])) i++; i++; }
  const sub = a[i] || '', rest = a.slice(i + 1);
  const { flags, pos } = split(rest, ['-m', '--message', '-F', '-C', '--author', '-b', '-B', '--format', '--pretty', '-n']);
  const has = (...names) => names.some(x => flags.includes(x));
  switch (sub) {
    case 'status': return { what: t('Check the git status') };
    case 'log': case 'reflog': case 'shortlog': return { what: t('Read the git history') };
    case 'diff': return { what: t('Compare git changes') };
    case 'show': return { what: t('Show a git commit') };
    case 'blame': case 'ls-files': case 'rev-parse': case 'describe': case 'grep': case 'ls-remote': return { what: t('Look at the git repository') };
    case 'add': return { what: t('Stage changes for a git commit'), files: pos, tag: 'git-add' };
    case 'commit': return { what: t('Save a git commit'), tag: 'git-commit' };
    case 'push': {
      const deleting = flags.includes('--delete') || flags.includes('-d') || pos.some(x => x.startsWith(':'));
      if (deleting) return { what: t('Delete a branch on the remote'), risks: [risk('high', t('Deletes a branch on the remote repository; others lose it too.')), risk('note', t('Anything pushed becomes visible to others on the remote.'))] };
      const forced = flags.some(f => f === '--force' || f === '-f' || f.startsWith('--force-with-lease') || f === '--mirror') || rest.some(x => /^\+\S/.test(x));
      return { what: t('Push commits to the remote'), risks: [...(forced ? [risk('high', t('A forced push can overwrite other peoples work on the remote.'))] : []), risk('note', t('Anything pushed becomes visible to others on the remote.'))] };
    }
    case 'pull': return { what: t('Pull changes from the remote'), risks: [risk('note', t('Connects to the remote repository.'))] };
    case 'fetch': return { what: t('Fetch changes from the remote'), risks: [risk('note', t('Connects to the remote repository.'))] };
    case 'clone': return { what: t('Clone a git repository'), risks: [risk('note', t('Connects to the remote repository.'))] };
    case 'merge': return { what: t('Merge a branch') };
    case 'rebase': return { what: t('Move your commits on top of another branch'), risks: [risk('note', t('Rewrites the commit history of this branch.'))] };
    case 'reset': return has('--hard')
      ? { what: t('Reset the git state'), risks: [risk('high', t('Throws away uncommitted changes for good.'))] }
      : { what: t('Reset the git state') };
    case 'clean': return short(flags, 'f') || has('--force')
      ? { what: t('Delete untracked files'), risks: [risk('high', t('Deletes untracked files for good; they cannot be brought back.'))] }
      : { what: t('Delete untracked files') };
    case 'branch': return short(flags, 'D')
      ? { what: t('Delete a git branch'), risks: [risk('high', t('Deletes a branch even if it was never merged.'))] }
      : short(flags, 'd') ? { what: t('Delete a git branch') } : { what: t('List or create git branches') };
    case 'checkout': case 'switch': case 'restore': {
      const all = (sub === 'restore' || rest.includes('--')) && rest.includes('.'); // checkout -- . / restore . drop every uncommitted change
      const discards = sub === 'restore' || rest.includes('--') || rest.includes('.');
      return { what: sub === 'restore' ? t('Restore files from git') : t('Switch git branch or restore files'), risks: all ? [risk('high', t('Throws away uncommitted changes for good.'))] : discards ? [risk('note', t('Can discard changes you have not committed.'))] : [] };
    }
    case 'tag': return { what: t('Create or list git tags') };
    case 'worktree': return { what: t('Manage git worktrees') };
    case 'stash': return { what: t('Set changes aside, or bring them back') };
    case 'rm': return { what: t('Remove files from git'), files: pos, writes: true };
    case 'mv': return { what: t('Move files in git'), files: pos, writes: true };
    case 'config': return { what: t('Read or change git settings') };
    case '': return { what: t('Run git') };
    default: return { what: t('Run git {sub}', { sub: clip(sub, 30) }) };
  }
}

function pm(name) {
  return a => {
    const { flags, pos } = split(a);
    let sub = pos[0] || (name === 'yarn' ? 'install' : '');
    const global = flags.includes('-g') || long(flags, '--global');
    const down = risk('note', t('Downloads packages from the internet.'));
    if (['install', 'i', 'ci', 'add', 'update', 'up', 'upgrade'].includes(sub)) return { what: t('Install dependencies'), risks: [down, ...(global ? [risk('note', t('Installs for the whole machine, not just this project.'))] : [])] };
    if (['uninstall', 'remove', 'rm', 'un'].includes(sub)) return { what: t('Remove dependencies') };
    if (['test', 't', 'tst'].includes(sub)) return { what: t('Run the tests') };
    if (sub === 'start') return { what: t('Start the project') };
    if (sub === 'publish') return { what: t('Publish to the npm registry'), risks: [risk('high', t('Publishes the package publicly for everyone.'))] };
    if (['run', 'run-script', 'exec'].includes(sub)) return { what: t('Run the {script} script', { script: clip(pos[1] || '', 30) || 'package.json' }) };
    if (name !== 'npm' && sub) return { what: t('Run the {script} script', { script: clip(sub, 30) }) };
    return { what: t('Run {prog}', { prog: sub ? `${name} ${clip(sub, 30)}` : name }) };
  };
}

function curlRule(args, prog) {
  const { flags, pos } = split(args, ['-o', '-O', '-H', '-d', '-X', '-u', '-A', '-e', '-F', '-T', '--output', '--header', '--data', '--request', '--user', '--upload-file', '-m', '--max-time', '-w']);
  const urls = urlsIn(args), host = hostOf(urls[0] || '') || clip(String(pos[0] || '').split(/[/?#]/)[0], 40); // never the query: it may carry a key
  const uploads = flags.some(f => ['-d', '--data', '-F', '-T', '--upload-file', '--data-raw', '--data-binary', '--json'].includes(f))
    || args.some((x, i) => ['-X', '--request'].includes(args[i - 1]) && /^(POST|PUT|PATCH|DELETE)$/i.test(x));
  const out = args.findIndex(x => x === '-o' || x === '--output');
  const files = out >= 0 && args[out + 1] ? [args[out + 1]] : [];
  return {
    what: prog === 'wget' ? t('Download from {host}', { host }) : uploads ? t('Send data to {host}', { host }) : t('Fetch from {host}', { host }),
    risks: [risk('note', t('Connects to {host} over the internet.', { host }))], files, writes: files.length > 0, cmd: prog, host,
  };
}

const RULES = {
  git: gitRule,
  rm: a => {
    const { flags, pos } = split(a);
    const rec = short(flags, 'r') || short(flags, 'R') || long(flags, '--recursive'), force = short(flags, 'f') || long(flags, '--force');
    const glob = pos.some(x => /[*?]/.test(x));
    const rs = rec ? [risk('high', t('Deletes folders and everything inside them. This cannot be undone.'))]
      : force || glob ? [risk('high', t('Deletes them straight away; this cannot be undone.'))]
      : [risk('note', t('Deleted files skip the Trash.'))];
    return { what: t('Delete {files}', { files: nm(pos) || t('files') }), files: pos, writes: true, risks: rs };
  },
  mv: a => { const { pos } = split(a, ['-t']); return { what: t('Move or rename {files}', { files: nm(pos) || t('files') }), files: pos, writes: true }; },
  cp: a => { const { pos } = split(a, ['-t']); return { what: t('Copy {files}', { files: nm(pos) || t('files') }), files: pos, writes: true }; },
  mkdir: a => { const { pos } = split(a, ['-m']); return { what: t('Create the folder {files}', { files: nm(pos) || '…' }), files: pos, writes: true }; },
  touch: a => { const { pos } = split(a, ['-t', '-d', '-r']); return { what: t('Create the empty file {files}', { files: nm(pos) || '…' }), files: pos, writes: true }; },
  ln: a => { const { pos } = split(a); return { what: t('Create a link {files}', { files: nm(pos) || '…' }), files: pos, writes: true }; },
  chmod: a => {
    const { flags, pos } = split(a);
    const mode = pos[0] || '', rs = [];
    if (/^0?[0-7]{2}[2367]$/.test(mode) || /^[ugo]*[ao][ugoa]*[+=][rwxXst]*w/.test(mode)) rs.push(risk('high', t('Lets every user on this machine change them.')));
    if (short(flags, 'R')) rs.push(risk('note', t('Applies to everything inside folders too.')));
    return { what: t('Change permissions of {files}', { files: nm(pos.slice(1)) || '…' }), files: pos.slice(1), writes: true, risks: rs };
  },
  chown: a => {
    const { flags, pos } = split(a);
    return { what: t('Change the owner of {files}', { files: nm(pos.slice(1)) || '…' }), files: pos.slice(1), writes: true, risks: short(flags, 'R') ? [risk('note', t('Applies to everything inside folders too.'))] : [] };
  },
  grep: a => {
    const { flags, pos } = split(a, ['-A', '-B', '-C', '-m', '-e', '-f', '-g', '-t', '--include', '--exclude', '--glob', '--type']);
    return { what: t('Search file contents'), files: flags.includes('-e') ? pos : pos.slice(1) };
  },
  find: a => {
    const stop = a.findIndex(x => x.startsWith('-') || x === '(' || x === '!');
    const paths = stop < 0 ? a : a.slice(0, stop), expr = stop < 0 ? [] : a.slice(stop);
    const exec = expr.findIndex(x => x === '-exec' || x === '-execdir' || x === '-ok');
    const execCmd = exec >= 0 ? base(expr[exec + 1] || '') : '';
    const del = expr.includes('-delete') || ['rm', 'unlink', 'shred', 'rmdir'].includes(execCmd);
    return {
      what: t('Look for files'), files: paths,
      risks: del ? [risk('high', t('Deletes everything the search finds, with no undo.'))] : exec >= 0 ? [risk('note', t('Runs another command on every file it finds.'))] : [],
      writes: del,
    };
  },
  sed: a => {
    const { flags, pos } = split(a, ['-e', '-f', '-l']);
    const inplace = flags.some(f => /^-[A-Za-z]*i/.test(f) && !f.startsWith('--') || f.startsWith('--in-place'));
    const files = flags.includes('-e') || flags.includes('-f') ? pos : pos.slice(1);
    return inplace ? { what: t('Edit {files} in place', { files: nm(files) || t('files') }), files, writes: true }
      : { what: short(flags, 'n') ? t('Read part of a file') : t('Transform text'), files };
  },
  perl: a => {
    const { flags, pos } = split(a, ['-e', '-I']);
    if (flags.some(f => /^-[A-Za-z]*i/.test(f))) { const files = flags.includes('-e') || flags.some(f => /e$/.test(f)) ? pos : pos.slice(1); return { what: t('Edit {files} in place', { files: nm(files) || t('files') }), files, writes: true }; }
    return flags.includes('-e') ? { what: t('Run an inline {lang} script', { lang: 'Perl' }) } : { what: t('Run {lang} script {file}', { lang: 'Perl', file: clip(pos[0] || '', 40) }), files: pos.slice(0, 1) };
  },
  awk: a => { const { pos } = split(a, ['-F', '-v', '-f']); return { what: t('Process text'), files: pos.slice(1) }; },
  jq: a => { const { pos } = split(a, ['--arg', '--argjson']); return { what: t('Read JSON data'), files: pos.slice(1) }; },
  tee: a => { const { pos } = split(a); return { what: t('Write output to {files}', { files: nm(pos) || '…' }), files: pos, writes: true }; },
  xargs: () => ({ what: t('Run a command on each input line'), risks: [risk('note', t('Runs another command on every input line.'))] }),
  node: a => scriptRunner('Node', a, ['-e', '--eval', '-p', '--print', '-r', '--require']),
  nodejs: a => scriptRunner('Node', a, ['-e', '--eval', '-p', '--print']),
  python: a => scriptRunner('Python', a, ['-c', '-m']),
  ruby: a => scriptRunner('Ruby', a, ['-e']),
  deno: a => { const { pos } = split(a); return { what: t('Run {prog}', { prog: `deno ${clip(pos[0] || '', 30)}`.trim() }) }; },
  bash: a => shellRule(a), sh: a => shellRule(a), zsh: a => shellRule(a), dash: a => shellRule(a),
  npm: pm('npm'), pnpm: pm('pnpm'), yarn: pm('yarn'), bun: pm('bun'),
  npx: a => { const { pos } = split(a); return { what: t('Run {prog} through npx', { prog: clip(pos[0] || '', 40) || 'npx' }), risks: [risk('note', t('Downloads packages from the internet.'))] }; },
  make: a => { const { pos } = split(a, ['-C', '-f', '-j']); return { what: pos[0] ? t('Run make {target}', { target: clip(pos[0], 30) }) : t('Run make') }; },
  brew: a => {
    const { pos } = split(a);
    return ['install', 'reinstall', 'upgrade'].includes(pos[0])
      ? { what: t('Install {pkg} with Homebrew', { pkg: nm(pos.slice(1)) || t('packages') }), risks: [risk('note', t('Downloads packages from the internet.'))] }
      : { what: t('Run Homebrew {sub}', { sub: clip(pos[0] || '', 30) }).trim() };
  },
  docker: a => {
    const { flags, pos } = split(a);
    const sub = pos[0] || '', sub2 = pos[1] || '';
    const rs = [];
    if ((sub === 'system' || sub === 'volume' || sub === 'image' || sub === 'container') && sub2 === 'prune' || (sub === 'volume' && sub2 === 'rm')) rs.push(risk('high', t('Removes Docker containers, images or volumes, and the data in them.')));
    else if (['rm', 'rmi', 'stop', 'kill'].includes(sub)) rs.push(risk('note', t('Stops or removes Docker containers or images.')));
    if (flags.includes('--privileged')) rs.push(risk('high', t('Gives the container full access to this machine.')));
    return { what: t('Run Docker {sub}', { sub: clip([sub, sub2].filter(Boolean).join(' '), 40) }).trim(), risks: rs };
  },
  uv: a => {
    const { pos } = split(a);
    if (['pip', 'add', 'sync'].includes(pos[0])) return { what: t('Install Python packages'), risks: [risk('note', t('Downloads packages from the internet.'))] };
    return pos[0] === 'run' ? { what: t('Run {prog} with uv', { prog: clip(pos[1] || '', 40) || 'uv' }) } : { what: t('Run {prog}', { prog: `uv ${clip(pos[0] || '', 30)}`.trim() }) };
  },
  pip: a => { const { pos } = split(a); return pos[0] === 'uninstall' ? { what: t('Remove Python packages') } : pos[0] === 'install' ? { what: t('Install Python packages'), risks: [risk('note', t('Downloads packages from the internet.'))] } : { what: t('Run {prog}', { prog: `pip ${clip(pos[0] || '', 30)}`.trim() }) }; },
  curl: a => curlRule(a, 'curl'),
  wget: a => curlRule(a, 'wget'),
  ssh: a => {
    const { pos } = split(a, SSH_VALUE_FLAGS);
    const host = (pos[0] || '').replace(/^.*@/, '') || '…';
    return { what: pos.length > 1 ? t('Run a command on {host}', { host }) : t('Open a shell on {host}', { host }), risks: [risk('note', t('Connects to {host} over the network.', { host }))] };
  },
  scp: a => remoteCopy(a, 'scp'),
  rsync: a => remoteCopy(a, 'rsync'),
  gh: a => {
    const { pos } = split(a);
    const [x, y] = pos, vis = risk('note', t('What it posts is visible to others on github.com.')), net = risk('note', t('Connects to {host} over the internet.', { host: 'github.com' }));
    if (x === 'pr' && y === 'create') return { what: t('Open a pull request on GitHub'), risks: [vis, net] };
    if (x === 'pr' && ['merge', 'comment', 'review', 'close', 'edit'].includes(y)) return { what: t('Change a pull request on GitHub'), risks: [vis, net] };
    if (x === 'release') return { what: t('Create or change a GitHub release'), risks: [vis, net] };
    if (x === 'issue' && ['comment', 'create', 'close', 'edit'].includes(y)) return { what: t('Post on a GitHub issue'), risks: [vis, net] };
    if (x === 'repo' && y === 'delete') return { what: t('Delete a GitHub repository'), risks: [risk('high', t('Deletes the whole repository on GitHub.')), net] };
    if (x === 'repo' && y === 'create') return { what: t('Create a GitHub repository'), risks: [vis, net] };
    if (x === 'api') return { what: t('Call the GitHub API'), risks: [net] };
    return { what: t('Run gh {sub}', { sub: clip(pos.slice(0, 2).join(' '), 40) }).trim(), risks: [net] };
  },
  kill: a => { const { flags, pos } = split(a); return { what: t('Stop the process {pid}', { pid: nm(pos) || '…' }), risks: flags.some(f => /^-(9|KILL|SIGKILL)$/i.test(f)) ? [risk('note', t('Force-stops it without letting it clean up.'))] : [] }; },
  pkill: a => { const { pos } = split(a); return { what: t('Stop every process named like {name}', { name: clip(pos[0] || '', 40) }), risks: [risk('high', t('Stops every process that matches the name, including ones you did not start from here.'))] }; },
  killall: a => { const { pos } = split(a); return { what: t('Stop every process named like {name}', { name: clip(pos[0] || '', 40) }), risks: [risk('high', t('Stops every process that matches the name, including ones you did not start from here.'))] }; },
  launchctl: a => { const { pos } = split(a); return { what: t('Change a background service with launchctl {sub}', { sub: clip(pos[0] || '', 30) }).trim(), risks: [risk('note', t('Changes services that start with your Mac.'))] }; },
  defaults: a => { const { pos } = split(a); return /^(write|delete|import)$/.test(pos[0] || '') ? { what: t('Change macOS settings'), risks: [risk('note', t('Changes how a Mac app or macOS behaves.'))] } : { what: t('Read macOS settings') }; },
  osascript: () => ({ what: t('Run an AppleScript to control Mac apps'), risks: [risk('note', t('Can control Mac apps, and click or type for you.'))] }),
  open: a => { const { pos } = split(a, ['-a', '-b']); const u = urlsIn(pos)[0]; return u ? { what: t('Open the web page {host}', { host: hostOf(u) }), risks: [risk('note', t('Connects to {host} over the internet.', { host: hostOf(u) }))] } : { what: t('Open {files} with its default app', { files: nm(pos) || '…' }), files: pos }; },
  crontab: a => { const { flags } = split(a); return flags.includes('-l') ? { what: t('Show scheduled jobs') } : { what: t('Change scheduled jobs'), risks: [risk('note', t('Changes jobs that run on a schedule.'))] }; },
  security: () => ({ what: t('Use the macOS keychain'), risks: [risk('high', t('Reads or changes the macOS keychain, which holds your passwords.'))] }),
  mydash: a => publishRule('mydash', a),
  foliopier: a => publishRule('foliopier', a),
  cd: a => ({ cd: split(a).pos[0] || '~' }), pushd: a => ({ cd: split(a).pos[0] || '~' }),
  for: () => ({ what: t('Repeat commands in a loop') }), select: () => ({ what: t('Repeat commands in a loop') }),
  case: () => ({ what: t('Choose between commands') }),
};
for (const c of READERS) RULES[c] ??= a => {
  const { pos } = split(a, ['-n', '-c']);
  return pos.length ? { what: t('Read {files}', { files: nm(pos) }), files: pos } : { what: t('Read the text passed in') };
};
for (const [c, f] of Object.entries(FILE_LOOKERS)) RULES[c] ??= a => ({ what: f(), files: split(a).pos });
for (const [c, f] of Object.entries(PLAIN)) RULES[c] ??= () => ({ what: f() });
RULES.rg = RULES.ag = RULES.ack = RULES.grep;
RULES.egrep = RULES.fgrep = RULES.grep;
RULES.rmdir = RULES.rm;
RULES.python3 = RULES.python;
RULES.zsh = RULES.bash;

function scriptRunner(lang, a, valueFlags) {
  const { flags, pos } = split(a, valueFlags);
  const inline = flags.some(f => ['-e', '--eval', '-c', '-p', '--print'].includes(f));
  const mod = flags.includes('-m') ? a[a.indexOf('-m') + 1] : '';
  if (mod) return { what: t('Run the {lang} module {mod}', { lang, mod: clip(mod, 40) }), interp: false };
  if (inline || (!pos.length && !flags.length) || (!pos.length && flags.includes('-'))) return { what: t('Run an inline {lang} script', { lang }), interp: !inline };
  if (!pos.length) return { what: t('Run an inline {lang} script', { lang }), interp: true };
  return { what: t('Run {lang} script {file}', { lang, file: clip(pos[0], 40) }), files: pos.slice(0, 1) };
}
function shellRule(a) {
  const { flags, pos } = split(a);
  if (flags.some(f => /^-[A-Za-z]*c$/.test(f))) return { what: t('Run an inline {lang} script', { lang: t('shell') }) };
  if (!pos.length) return { what: t('Run an inline {lang} script', { lang: t('shell') }), interp: true };
  return { what: t('Run {lang} script {file}', { lang: t('shell'), file: clip(pos[0], 40) }), files: pos.slice(0, 1) };
}
function remoteCopy(a, prog) {
  const { flags, pos } = split(a, ['-i', '-P', '-p', '-o', '-e', '-F', '-J', '--rsh', '--exclude', '--include']);
  const remote = pos.find(x => /^(?:[^/\s@]+@)?[^/\s:@]+:/.test(x) && !/^[A-Za-z]:[\\/]/.test(x));
  const host = remote ? remote.replace(/^.*@/, '').split(':')[0] : '';
  const rs = [];
  if (host) rs.push(risk('note', t('Connects to {host} over the network.', { host })));
  if (flags.some(f => f === '--delete' || f.startsWith('--delete-'))) rs.push(risk('high', t('Deletes files at the destination that are not at the source.')));
  return { what: host ? t('Copy files to or from {host}', { host }) : prog === 'rsync' ? t('Sync files') : t('Copy {files}', { files: nm(pos) || t('files') }), files: pos.filter(x => x !== remote), risks: rs, writes: !host };
}
function publishRule(name, a) {
  const { pos } = split(a, ['--title', '--slug', '--note', '--project', '--main', '--type']);
  if (pos[0] === 'publish') return { what: t('Publish to the FolioPier workbench'), files: pos.slice(1) };
  return { what: t('Run {prog}', { prog: `${name} ${clip(pos[0] || '', 30)}`.trim() }) };
}

// Redirects (> and >>) turn a command into a file write.
function describeSegment(seg, u) {
  const words = u.words;
  const cmd = base(words[0] || '');
  let info;
  const truncates = (cmd === '' || cmd === ':' || (cmd === 'true' && words.length === 1)) && seg.redirects.some(r => r.op === '>' && r.target && r.target !== '/dev/null' && !/^&/.test(r.target));
  const rule = Object.hasOwn(RULES, cmd) ? RULES[cmd] : /^python\d(\.\d+)?$/.test(cmd) ? RULES.python : null;
  if (rule) info = rule(words.slice(1), seg) || {};
  else info = { what: t('Run {prog}', { prog: clip(words[0] || '', 60) || '…' }), files: pathLike(words[0] || '') && /\//.test(words[0]) ? [words[0]] : [] };
  info.cmd = cmd;
  if (truncates) { // `: > file` and `> file` empty the file
    const target = seg.redirects.find(r => r.op === '>').target;
    info = { what: t('Empty the file {file}', { file: clip(target) }), risks: [risk('note', t('Erases everything that is in the file now.'))], files: [target], writes: true, cmd };
  }
  info.risks = [...(info.risks || [])];
  info.files = [...(info.files || [])];
  for (const r of seg.redirects) {
    if ((r.op !== '>' && r.op !== '>>') || !r.target || r.target === '/dev/null' || /^&/.test(r.target) || truncates) continue;
    const append = r.op === '>>';
    info.files.push(r.target); info.writes = true;
    if (['echo', 'printf', 'cat', 'tee'].includes(cmd)) info.what = append ? t('Append text to {file}', { file: clip(r.target) }) : t('Write text to {file}', { file: clip(r.target) });
    else info.risks.push(risk('note', t('Saves its output to {file}.', { file: clip(r.target) })));
  }
  if (u.sudo) info.risks.unshift(risk('high', t('Runs with administrator rights.')));
  if (u.secret) info.secret = true;
  return info;
}

// ---------------------------------------------------------------- the whole request
const CONTROL_LEAD = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time']);
const CONTROL_END = new Set(['done', 'fi', 'esac', '}', 'in', 'function', ';;']);
const lowerFirst = x => (/^[A-Z][a-z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x);
function chain(whats) {
  if (whats.length === 1) return whats[0];
  if (whats.length <= 3) return whats.reduce((a, b) => t('{a}, then {b}', { a, b: lowerFirst(b) }));
  return t('{a}, then {n} more steps', { a: whats[0], n: whats.length - 1 });
}

function bashRequest(command, cwd) {
  const work = []; let overflow = false;
  // ctx: what the wrapper around this text passes down (sudo, a secret in the wrapper, the host an ssh command runs on, extra risks for the first inner step)
  const add = (list, depth, ctx = {}) => {
    for (const seg of list) {
      if (work.length >= MAX_SEGMENTS) { overflow = true; return; }
      while (seg.words.length && CONTROL_LEAD.has(seg.words[0])) seg.words.shift();
      if (!seg.words.length && !seg.redirects.length && !seg.subs?.length) continue;
      if (seg.words.length === 1 && CONTROL_END.has(seg.words[0])) continue;
      const u = unwrap(seg.words), cmd = base(u.words[0] || '');
      if (ctx.sudo) u.sudo = true;
      if (ctx.secret) u.secret = true;
      const host = seg.host || ctx.host || '';
      const inherit = { sudo: u.sudo, secret: u.secret, host };
      // $(...), `...` and <(...) run before the command they sit in: read them as commands too
      if (depth < MAX_DEPTH) for (const text of seg.subs || []) add(parse(text), depth + 1, inherit);
      let inner = null, extra = [], via = host;
      if (depth < MAX_DEPTH) {
        if (SHELLS.has(cmd)) { // bash -c "…"
          const k = u.words.findIndex((x, i) => i > 0 && /^-[A-Za-z]*c$/.test(x));
          if (k > 0 && typeof u.words[k + 1] === 'string') inner = parse(u.words[k + 1]);
        } else if (cmd === 'eval' && u.words.length > 1) inner = parse(u.words.slice(1).join(' '));
        else if (cmd === 'xargs') {
          let k = 1; while (k < u.words.length && u.words[k].startsWith('-')) k += XARGS_VALUE_FLAGS.includes(u.words[k]) ? 2 : 1;
          if (k < u.words.length) { inner = [{ words: u.words.slice(k), redirects: [], heredoc: false, sep: '', subs: [] }]; extra = [risk('note', t('Runs another command on every input line.'))]; }
        } else if (cmd === 'ssh') { // ssh host 'cmd': the command runs over there
          const r = sshParts(u.words.slice(1));
          if (r.text) { inner = parse(r.text); via = r.host || host; extra = [risk('note', t('Connects to {host} over the network.', { host: via }))]; }
        }
      }
      if (inner?.length) {
        for (const s of inner) { if (via) s.host = via; }
        if (extra.length) inner[0].extraRisks = [...(inner[0].extraRisks || []), ...extra];
        const last = inner[inner.length - 1];
        last.sep = seg.sep;
        if (cmd !== 'ssh') last.redirects.push(...seg.redirects);
        add(inner, depth + 1, { sudo: u.sudo, secret: u.secret, host: via });
        continue;
      }
      seg.u = u; seg.host = host; work.push(seg);
    }
  };
  add(parse(command), 0);

  const cwdR = cwd ? path.resolve(cwd) : '';
  let dir = cwdR, leadDir = '', moved = '';
  const items = [], risks = [], files = [], seen = new Set();
  let secret = false;
  const place = (p, writes) => {
    if (!p || p === '-' || seen.has(p) || files.length >= MAX_FILES + 40) return;
    const r = resolveIn(p, dir);
    const outside = cwdR ? (r === null ? true : !within(r, cwdR)) : false;
    if (writes && protectedPlace(r)) risks.push(risk('high', t('Changes a protected place: {path}', { path: clip(p, 60) })));
    seen.add(p); files.push({ path: p, outside });
  };
  for (const seg of work) {
    const info = describeSegment(seg, seg.u);
    if (info.cd !== undefined && seg.host) continue; // a cd over ssh does not move this machine
    if (info.cd !== undefined) {
      moved = info.cd;
      if (!items.length && !leadDir && work.length > 1) leadDir = info.cd;
      const r = resolveIn(info.cd, dir); if (r) dir = r;
      continue;
    }
    if (info.secret) secret = true;
    if (seg.host) { // it runs on another machine: say so, and do not treat its paths as ours
      const host = clip(seg.host, 40);
      info.what = t('{what} on {host}', { what: info.what, host });
      info.risks = info.risks.map(r => risk(r.level, t('On {host}: {text}', { host, text: r.text })));
      info.files = []; info.writes = false;
    }
    if (seg.extraRisks) info.risks.push(...seg.extraRisks);
    const generic = !Object.hasOwn(RULES, info.cmd) && !/^python\d/.test(info.cmd);
    for (const f of info.files) if (!generic || pathLike(f)) place(f, info.writes === true);
    risks.push(...info.risks);
    items.push({ seg, info });
  }
  items.forEach((it, k) => { // curl … | sh
    const next = items[k + 1];
    if (it.seg.sep === '|' && next?.info.interp) {
      risks.push(['curl', 'wget'].includes(it.info.cmd)
        ? risk('high', t('Runs whatever it downloads, without letting you read it first.'))
        : risk('note', t('Runs the piped text as commands.')));
    }
  });
  if (secret) risks.push(risk('note', t('The command carries a secret key or token.')));
  if (overflow) risks.push(risk('note', t('This command is long, so only the first {n} steps were checked.', { n: MAX_SEGMENTS })));
  const whats = items.map(x => x.info.what).filter(Boolean);
  // The one-sentence summary reads better when "git add" + "git commit" and "curl | sh" are each told as one thing; the step list stays literal.
  const told = [];
  for (let k = 0; k < items.length; k++) {
    const it = items[k], next = items[k + 1];
    if (!it.info.what) continue;
    if (it.info.tag === 'git-add' && next?.info.tag === 'git-commit' && it.seg.sep !== '|') { told.push(t('Commit git changes')); k++; }
    else if (['curl', 'wget'].includes(it.info.cmd) && it.seg.sep === '|' && next?.info.interp) { told.push(t('Download a script from {host} and run it', { host: it.info.host || '…' })); k++; }
    else told.push(it.info.what);
  }
  if (!whats.length && moved) whats.push(t('Go to the folder {dir}', { dir: clip(moved, 60) }));
  if (!whats.length) return null;
  let summary = chain(told.length ? told : whats);
  if (leadDir && items.length) summary = t('{what} in {dir}', { what: summary, dir: clip(path.basename(expand(leadDir)) || leadDir, 40) });
  const steps = whats.length > 1 ? whats.slice(0, MAX_STEPS) : [];
  if (whats.length > MAX_STEPS) steps.push(t('And {n} more step|And {n} more steps', { n: whats.length - MAX_STEPS }));
  return { summary, steps, files, risks };
}

function toolFields(input) {
  if (input && typeof input === 'object') return input;
  const s = String(input ?? '').slice(0, MAX_INPUT);
  try { const o = JSON.parse(s); if (o && typeof o === 'object') return o; } catch {}
  const o = {};
  for (const k of ['file_path', 'notebook_path', 'url', 'pattern', 'query', 'command', 'path']) {
    const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(s);
    if (m) { try { o[k] = JSON.parse(`"${m[1]}"`); } catch { o[k] = m[1]; } }
  }
  return o;
}

function toolRequest(toolName, input, cwd) {
  const o = toolFields(input), cwdR = cwd ? path.resolve(cwd) : '';
  const risks = [], files = [];
  const file = (p, writes) => {
    if (!p) return;
    const r = resolveIn(p, cwdR);
    files.push({ path: p, outside: cwdR ? (r === null ? true : !within(r, cwdR)) : false });
    if (writes && protectedPlace(r)) risks.push(risk('high', t('Changes a protected place: {path}', { path: clip(p, 60) })));
  };
  const p = clip(String(o.file_path || o.notebook_path || o.path || ''), 80);
  let summary;
  if (['Edit', 'MultiEdit', 'NotebookEdit'].includes(toolName)) { summary = t('Edit the file {file}', { file: p || '…' }); file(String(o.file_path || o.notebook_path || o.path || ''), true); }
  else if (toolName === 'Write') { summary = t('Create or overwrite the file {file}', { file: p || '…' }); file(String(o.file_path || o.path || ''), true); }
  else if (toolName === 'Read') { summary = t('Read {files}', { files: p || '…' }); file(String(o.file_path || o.path || ''), false); }
  else if (toolName === 'Glob') summary = t('Look for files like {pattern}', { pattern: clip(String(o.pattern || ''), 60) || '…' });
  else if (toolName === 'Grep') { summary = t('Search for {pattern} in files', { pattern: clip(String(o.pattern || ''), 60) || '…' }); if (o.path) file(String(o.path), false); }
  else if (toolName === 'WebFetch') {
    const host = hostOf(String(o.url || '')) || clip(String(o.url || '').split(/[/?#]/)[0], 60) || '…';
    summary = t('Open the web page {host}', { host });
    risks.push(risk('note', t('Connects to {host} over the internet.', { host })));
  } else if (toolName === 'WebSearch') {
    summary = t('Search the web for {query}', { query: clip(String(o.query || ''), 80) || '…' });
    risks.push(risk('note', t('Sends your search words to a search service.')));
  } else if (/^mcp__/.test(toolName)) {
    const parts = toolName.split('__'), service = parts[1] || '…', name = parts.slice(2).join('__') || '…';
    summary = t('Call {tool} from {service}', { tool: clip(name, 60), service: clip(service, 40) });
    risks.push(risk('note', t('This tool belongs to an outside service and may change things there.')));
  } else summary = t('Use the tool {tool}', { tool: clip(toolName, 60) || '…' });
  return { summary, steps: [], files, risks };
}

function whyText(suggestions) {
  const rules = [];
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    if (s?.type !== 'addRules' || !Array.isArray(s.rules)) continue;
    for (const r of s.rules) if (r && typeof r.toolName === 'string') rules.push(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName);
  }
  const base = t('Claude Code only auto-approves things you have allowed before. This one is not on the allow list.');
  return rules.length ? `${base} ${t('“Always allow this” adds this rule to the allow list: {rule}', { rule: clip(rules.slice(0, 3).join('; '), 240) })}` : base;
}

export function explainPermission(req) {
  const { toolName = '', input = '', suggestions = [], cwd = '' } = req && typeof req === 'object' ? req : {};
  const name = String(toolName || '');
  let out = null;
  try {
    if (/^(bash|shell|sh|exec_command|local_shell|run_command)$/i.test(name)) {
      let cmd = input;
      if (typeof cmd === 'object' && cmd) cmd = cmd.command;
      else if (typeof cmd === 'string' && cmd.trimStart().startsWith('{')) { const o = toolFields(cmd); if (typeof o.command === 'string') cmd = o.command; }
      out = bashRequest(typeof cmd === 'string' ? cmd : String(cmd ?? ''), String(cwd || ''));
    } else out = toolRequest(name, input, String(cwd || ''));
  } catch { out = null; }
  if (!out) out = { summary: t('Use the tool {tool}', { tool: clip(name, 60) || '…' }), steps: [], files: [], risks: [] };
  const seen = new Set();
  const risks = out.risks.filter(r => r && !seen.has(r.text) && seen.add(r.text)).sort((a, b) => (a.level === b.level ? 0 : a.level === 'high' ? -1 : 1));
  // One pass over everything that leaves here: no secret-looking text and no control characters in a summary, a step, a file, a risk or the why.
  return {
    summary: redact(out.summary), steps: out.steps.map(redact), files: out.files.slice(0, MAX_FILES).map(f => ({ path: redact(f.path), outside: f.outside })),
    risks: risks.map(r => ({ level: r.level, text: redact(r.text) })), why: redact(whyText(suggestions)),
  };
}

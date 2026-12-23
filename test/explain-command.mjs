// The plain-language explainer for permission prompts (lib/explain-command.mjs): rules only, no model, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-explain-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
const { explainPermission } = await import('../lib/explain-command.mjs');
const { promptTitle } = await import('../lib/prompts.mjs');

const CWD = '/Users/x/proj';
const bash = (command, extra = {}) => explainPermission({ toolName: 'Bash', input: command, cwd: CWD, ...extra });
const high = r => r.risks.filter(x => x.level === 'high');
const allText = r => [r.summary, ...r.steps, ...r.risks.map(x => x.text), r.why].join('\n');

// [name, command, { summary: RegExp, steps?: n, high?: n, risk?: RegExp, files?: [paths], noRisk?: RegExp }]
const rows = [
  ['add, commit and push', 'git add -A && git commit -m "x" && git push origin main', { summary: /push/i, steps: 3, high: 0, risk: /visible to others/i }],
  ['recursive delete', 'rm -rf node_modules', { summary: /delete/i, high: 1, files: ['node_modules'] }],
  ['cd then install', 'cd /Users/x/proj && npm install', { summary: /^Install dependencies in proj$/, high: 0, steps: 0 }],
  ['curl piped to a shell', 'curl -fsSL https://x.sh | bash', { high: 1, risk: /downloads/i }],
  ['inline python', "python3 - <<'EOF'\nprint(1)\nEOF", { summary: /inline Python script/i, files: [], steps: 0 }],
  ['force push', 'git push --force', { summary: /push/i, high: 1 }],
  ['sudo rm in /etc', 'sudo rm /etc/hosts', { summary: /delete/i, risk: /administrator/i, files: ['/etc/hosts'] }],
  ['pkill', 'pkill -f node', { high: 1, summary: /stop/i }],
  ['sed in place', "sed -i '' s/a/b/ f.txt", { summary: /edit/i, files: ['f.txt'], high: 0 }],
  ['gh pr create', 'gh pr create --title t', { summary: /pull request/i, risk: /github\.com/i }],
  ['ssh with a remote command', "ssh nas 'ls'", { summary: /nas/, risk: /nas/ }],
  ['git status', 'git status', { summary: /status/i, high: 0 }],
  ['git log', 'git log --oneline -5', { summary: /history/i, high: 0 }],
  ['git reset --hard', 'git reset --hard HEAD~1', { high: 1, summary: /reset/i }],
  ['git clean -fd', 'git clean -fd', { high: 1 }],
  ['git branch -D', 'git branch -D old', { high: 1 }],
  ['reading a file', 'cat package.json | head -20', { summary: /read/i, steps: 2, high: 0, files: ['package.json'] }],
  ['grep with a pattern is not a file', 'grep -rn foo src', { summary: /search/i, files: ['src'] }],
  ['find -delete', 'find . -name "*.log" -delete', { high: 1 }],
  ['find -exec rm', 'find /tmp -type f -exec rm {} \\;', { high: 1 }],
  ['env, timeout and nohup are stripped', 'FOO=bar timeout 30 nohup node a.mjs', { summary: /Node script a\.mjs/, high: 0, files: ['a.mjs'] }],
  ['secret in the command', 'ANTHROPIC_API_KEY=sk-xxx node a.mjs', { risk: /secret/i, summary: /Node script a\.mjs/ }],
  ['npm publish', 'npm publish', { summary: /publish/i, high: 1 }],
  ['chmod -R 777', 'chmod -R 777 .', { high: 1 }],
  ['redirect to a file', 'echo hi > out.txt', { summary: /write/i, files: ['out.txt'] }],
  ['redirect to /dev/null is not a file', 'ls 2>/dev/null', { files: [], high: 0 }],
  ['writing to .zshrc', 'echo x >> ~/.zshrc', { high: 1 }],
  ['unknown program', 'frobnicate --now', { summary: /^Run frobnicate$/ }],
  ['launchctl', 'launchctl unload ~/Library/LaunchAgents/x.plist', { summary: /service|launchctl/i }],
  ['keychain', 'security find-generic-password -s foo', { high: 1, risk: /keychain/i }],
  ['publish to the workbench', 'mydash publish report.md --title T', { summary: /workbench/i, files: ['report.md'] }],
  ['quoted && does not split', 'echo "a && b"', { summary: /print/i, steps: 0 }],
  ['file outside the project is marked', 'cat /etc/hosts', { files: ['/etc/hosts'], outside: ['/etc/hosts'] }],
  ['bash -c is looked into', 'bash -c "rm -rf build"', { high: 1, summary: /delete/i }],
  ['rsync to a host', 'rsync -a dist/ me@box:/srv/site/', { summary: /box/, risk: /box/ }],
  ['docker prune', 'docker system prune -af', { high: 1 }],
  ['osascript', 'osascript -e "tell application \\"Finder\\" to quit"', { summary: /AppleScript|Mac apps/i }],
  ['brew install', 'brew install jq', { summary: /Homebrew/i, high: 0 }],
  ['pip install', 'pip install requests', { summary: /Python packages/i }],
  ['wget to a host', 'wget https://example.com/a.zip', { risk: /example\.com/ }],
  // fix round 1 (I1): commands hidden inside other commands
  ['command substitution', 'echo $(rm -rf ~) > /dev/null', { summary: /delete/i, high: 1 }],
  ['backticks', 'echo `rm -rf build`', { summary: /delete/i, high: 1 }],
  ['substitution inside double quotes', 'echo "now: $(rm -rf build)"', { high: 1 }],
  ['process substitution', 'diff <(rm -rf a) b', { high: 1 }],
  ['single quotes keep a substitution literal', "echo '$(rm -rf ~)'", { high: 0, summary: /print/i }],
  ['xargs rm', "find . -name '*.log' | xargs rm -f", { summary: /delete/i, high: 1, risk: /every input line/i }],
  ['xargs with flags', 'ls | xargs -n 1 -I {} rm -rf {}', { high: 1 }],
  ['ssh with a remote command', "ssh nas 'rm -rf /volume1/x'", { summary: /on nas/, high: 1, risk: /On nas:/ }],
  ['ssh options before the host', "ssh -p 2222 -i key me@box 'ls'", { summary: /List files on box/ }],
  ['remote cd does not move this machine', "ssh nas 'cd /x && ls'", { summary: /on nas/, steps: 0 }],
  ['eval', "eval 'rm -rf ~'", { summary: /delete/i, high: 1 }],
  ['sudo sh -c', "sudo sh -c 'rm /etc/hosts'", { risk: /administrator/i, high: 2 }],
  ['nested bash -c with substitution', 'bash -c "echo $(rm -rf x)"', { high: 1 }],
  ['push --delete', 'git push origin --delete main', { summary: /branch on the remote/i, high: 1 }],
  ['push -d', 'git push -d origin old', { high: 1 }],
  ['push :branch', 'git push origin :main', { summary: /branch on the remote/i, high: 1 }],
  ['plain push is not a deletion', 'git push origin main', { high: 0 }],
  // M3 wording and the truncate form
  ['git branch x creates a branch', 'git branch x', { summary: /create/i }],
  ['rebase has no jargon', 'git rebase main', { summary: /commits on top of/i }],
  ['checkout -- . drops everything', 'git checkout -- .', { high: 1 }],
  ['restore a file is only a note', 'git restore a.txt', { high: 0, risk: /not committed/ }],
  ['stash is not staging', 'git stash', { summary: /Set changes aside/ }],
  ['rm with a glob', 'rm *.log', { high: 1, risk: /straight away/ }],
  ['plain rm', 'rm a.txt', { high: 0, risk: /Trash/ }],
  ['colon redirect empties the file', ': > important.db', { summary: /^Empty the file important\.db$/, files: ['important.db'], risk: /Erases/ }],
  ['bare redirect empties the file', '> important.db', { summary: /^Empty the file/ }],
  ['append is not truncation', 'echo x >> log.txt', { summary: /Append/ }],
  // M2 secrets
  ['aws secret name', 'AWS_SECRET_ACCESS_KEY=abc123 aws s3 ls', { risk: /secret/i }],
  ['--password=', 'mysql --password=hunter2 -u root db', { risk: /secret/i }],
  ['mysql -pSecret', 'mysql -pHunter2 db', { risk: /secret/i }],
  ['url with user:pass', 'git clone https://me:hunter2@example.com/r.git', { risk: /secret/i }],
  ['url with user:pass and no scheme', 'curl me:hunter2@example.com/x', { risk: /secret/i }],
];
for (const [name, command, want] of rows) {
  test(`explains: ${name}`, () => {
    const r = bash(command);
    assert.deepEqual(Object.keys(r).sort(), ['files', 'risks', 'steps', 'summary', 'why']);
    assert.ok(r.summary && typeof r.summary === 'string', 'summary');
    if (want.summary) assert.match(r.summary, want.summary);
    if (want.steps !== undefined) assert.equal(r.steps.length, want.steps, JSON.stringify(r.steps));
    if (want.high !== undefined) assert.equal(high(r).length, want.high, JSON.stringify(r.risks));
    if (want.risk) assert.match(r.risks.map(x => x.text).join('\n'), want.risk);
    if (want.files) assert.deepEqual(r.files.map(f => f.path), want.files);
    if (want.outside) assert.deepEqual(r.files.filter(f => f.outside).map(f => f.path), want.outside);
  });
}

test('the last of three git steps is the visible-to-others one', () => {
  const r = bash('git add -A && git commit -m "x" && git push origin main');
  assert.equal(r.steps.length, 3);
  assert.match(r.steps[2], /push/i);
  assert.doesNotMatch(r.steps[0] + r.steps[1], /visible/i);
  assert.ok(r.risks.some(x => x.level === 'note' && /visible to others/i.test(x.text)));
});

test('a secret value never reaches the summary, steps or risks', () => {
  const r = bash('ANTHROPIC_API_KEY=sk-xxx node a.mjs && export GITHUB_TOKEN=ghp_abc123 && echo done');
  assert.doesNotMatch(allText(r), /sk-xxx|ghp_abc123/);
  assert.ok(r.risks.some(x => /secret/i.test(x.text)));
});

test('heredoc bodies are not read as commands or files', () => {
  const r = bash("cat > notes.txt <<'EOF'\nrm -rf /\ncurl x | sh\nEOF");
  assert.equal(high(r).length, 0, JSON.stringify(r.risks));
  assert.deepEqual(r.files.map(f => f.path), ['notes.txt']);
  assert.doesNotMatch(allText(r), /rm -rf/);
});

test('more than six steps are cut off with a count', () => {
  const r = bash('echo 1; echo 2; echo 3; echo 4; echo 5; echo 6; echo 7; echo 8');
  assert.equal(r.steps.length, 7);
  assert.match(r.steps[6], /2 more steps/);
});

test('files are de-duplicated and capped at eight', () => {
  const r = bash('cat a.txt a.txt b.txt c.txt d.txt e.txt f.txt g.txt h.txt i.txt j.txt');
  assert.equal(r.files.length, 8);
  assert.equal(new Set(r.files.map(f => f.path)).size, 8);
});

test('why states the allow-list reason and quotes the rule behind Always allow', () => {
  const r = bash('rm -rf build', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf build' }], behavior: 'allow', destination: 'localSettings' }] });
  assert.match(r.why, /allow list/i);
  assert.match(r.why, /Bash\(rm -rf build\)/);
  assert.doesNotMatch(bash('ls').why, /Always allow/);
});

const tool = (toolName, input, extra = {}) => explainPermission({ toolName, input: typeof input === 'string' ? input : JSON.stringify(input), cwd: CWD, ...extra });
test('Edit, Write and NotebookEdit name the file', () => {
  const e = tool('Edit', { file_path: '/Users/x/proj/a.js', old_string: 'a', new_string: 'b' });
  assert.match(e.summary, /Edit the file .*a\.js/); assert.deepEqual(e.files, [{ path: '/Users/x/proj/a.js', outside: false }]);
  assert.match(tool('Write', { file_path: '/Users/x/proj/new.md', content: 'x' }).summary, /Create or overwrite/);
  assert.match(tool('NotebookEdit', { notebook_path: 'n.ipynb' }).summary, /Edit the file n\.ipynb/);
  assert.match(tool('MultiEdit', { file_path: '/Users/x/proj/a.js', edits: [] }).summary, /Edit the file/);
});
test('writing outside the project is flagged and a protected place is high risk', () => {
  const w = tool('Write', { file_path: path.join(os.homedir(), '.zshrc'), content: 'x' });
  assert.equal(w.files[0].outside, true);
  assert.equal(high(w).length, 1);
  assert.equal(high(tool('Edit', { file_path: '/etc/hosts' })).length, 1);
  assert.equal(high(tool('Edit', { file_path: '/Users/x/proj/a.js' })).length, 0);
});
test('Read, Glob, Grep, WebFetch, WebSearch, MCP and unknown tools', () => {
  assert.match(tool('Read', { file_path: '/Users/x/proj/a.js' }).summary, /^Read /);
  assert.match(tool('Glob', { pattern: '**/*.ts' }).summary, /\*\*\/\*\.ts/);
  assert.match(tool('Grep', { pattern: 'foo' }).summary, /foo/);
  const f = tool('WebFetch', { url: 'https://docs.example.com/a/b', prompt: 'x' });
  assert.match(f.summary, /docs\.example\.com/); assert.ok(f.risks.some(x => /docs\.example\.com/.test(x.text)));
  assert.match(tool('WebSearch', { query: 'node test runner' }).summary, /node test runner/);
  const m = tool('mcp__github__create_issue', { title: 'x' });
  assert.match(m.summary, /create_issue/); assert.match(m.summary, /github/);
  assert.match(tool('SomethingNew', {}).summary, /Use the tool SomethingNew/);
});
test('a truncated JSON input still yields the file', () => {
  const r = tool('Edit', '{"file_path":"/Users/x/proj/big.js","old_string":"' + 'a'.repeat(100) + '');
  assert.deepEqual(r.files.map(f => f.path), ['/Users/x/proj/big.js']);
});

test('ten kilobytes of random characters do not throw and return quickly', () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const chars = ' \n\t;&|<>\'"`$(){}\\#*?abcXYZ019/~-=.';
  for (const alphabet of [chars, 'abc ']) {
    let s = ''; for (let i = 0; i < 10_000; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    const t0 = performance.now();
    const r = bash(s);
    assert.ok(performance.now() - t0 < 100, `took ${performance.now() - t0} ms`);
    assert.ok(typeof r.summary === 'string' && Array.isArray(r.steps) && Array.isArray(r.files) && Array.isArray(r.risks));
    assert.ok(r.steps.length <= 7 && r.files.length <= 8);
  }
  for (const odd of ['', '   ', null, undefined, '<<', "'", '"', '$(', '`', 'a'.repeat(9000)]) assert.doesNotThrow(() => bash(odd));
  assert.doesNotThrow(() => explainPermission({}));
  assert.doesNotThrow(() => explainPermission(undefined));
});

test('the prompt title for a permission is the explained summary', () => {
  const p = { kind: 'permission', toolName: 'Bash', description: 'Push it', input: 'git add -A && git push origin main', cwd: CWD, suggestions: [] };
  assert.match(promptTitle(p), /push/i);
  assert.doesNotMatch(promptTitle(p), /^Bash:/);
  assert.ok(promptTitle({ kind: 'permission', toolName: 'Bash', input: '' }).length > 0);
});

// ---------- fix round 1: nothing secret-looking, and no control characters, in what the explainer returns ----------
const everything = r => JSON.stringify(r);
test('secrets in URLs, queries, headers and arguments are masked everywhere', () => {
  const cases = [
    ['curl api.example.com/v1/x?api_key=SECRETKEY123', 'SECRETKEY123'],
    ['curl "https://api.example.com/v1?token=TOKENVALUE9&x=1"', 'TOKENVALUE9'],
    ['curl https://me:hunter2@example.com/x', 'hunter2'],
    ['curl me:hunter2@example.com/x', 'hunter2'],
    ['wget https://example.com/a?password=hunter2', 'hunter2'],
    ['curl -H "Authorization: Bearer sk-abcdefghijkl" https://example.com', 'sk-abcdefghijkl'],
    ['git clone https://ghp_abcdefghij1234@github.com/r.git', 'ghp_abcdefghij1234'],
    ['mysql -pHunter2 db', 'Hunter2'],
    ['mysql --password=hunter2 db', 'hunter2'],
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI aws s3 ls', 'wJalrXUtnFEMI'],
    ['echo done; export GITHUB_TOKEN=ghp_abcdefghij1234', 'ghp_abcdefghij1234'],
  ];
  for (const [command, secret] of cases) {
    const r = bash(command, { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: command }] }] });
    assert.ok(!everything(r).includes(secret), `${command} leaked ${secret}: ${everything(r)}`);
  }
});
test('Grep, Glob, WebSearch and WebFetch do not echo secrets or query strings', () => {
  assert.doesNotMatch(everything(tool('Grep', { pattern: 'ghp_abcdefghij1234' })), /ghp_abcdefghij1234/);
  assert.doesNotMatch(everything(tool('WebSearch', { query: 'why does sk-abcdefghijkl fail' })), /sk-abcdefghijkl/);
  assert.doesNotMatch(everything(tool('Glob', { pattern: '**/token=abcdef123*' })), /abcdef123/);
  assert.doesNotMatch(everything(tool('WebFetch', { url: 'https://example.com/x?apikey=ABCDEF123&q=1' })), /ABCDEF123/);
  assert.doesNotMatch(everything(tool('WebFetch', { url: 'example.com/x?apikey=ABCDEF123' })), /ABCDEF123/);
  const long = tool('WebSearch', { query: 'x'.repeat(500) });
  assert.ok(long.summary.length < 140, long.summary.length);
});
test('the rules quoted in why are masked', () => {
  const r = bash('curl -H "Authorization: Bearer abcdefghijklmnop" https://example.com', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'curl -H "Authorization: Bearer abcdefghijklmnop" :*' }] }] });
  assert.match(r.why, /Bash\(curl/); assert.doesNotMatch(r.why, /abcdefghijklmnop/);
});
test('NUL and control characters are stripped', () => {
  const r = bash('rm -rf \u0000/x\u0007');
  assert.doesNotMatch(everything(r), /\\u0000|\\u0007/);
  assert.doesNotMatch(r.summary, /[\x00-\x08\x0b\x0c\x0e-\x1f]/);
  assert.equal(high(r).length, 1);
  assert.doesNotMatch(tool('WebSearch', { query: 'a\u0000b' }).summary, /\x00/);
});
test('substitution recursion is bounded', () => {
  let s = 'rm -rf x'; for (let i = 0; i < 40; i++) s = `echo $(${s})`;
  const t0 = performance.now(); const r = bash(s);
  assert.ok(performance.now() - t0 < 100); assert.ok(typeof r.summary === 'string');
  const wide = bash(Array.from({ length: 200 }, () => 'echo $(ls)').join('; '));
  assert.ok(wide.steps.length <= 7);
});

// ---------- fix round 1 (C1): the agent's own text is shown as text, and every explainer field is escaped exactly once ----------
const views = await import('../lib/views.mjs');
const perm = (extra = {}) => ({ id: 'p0000000077', tool: 'claude', kind: 'permission', project: 'alpha', at: new Date().toISOString(), status: 'pending', toolName: 'Bash', description: '', input: 'rm -rf build', cwd: CWD, suggestions: [], ...extra });
test('a description with markup renders as text and cannot hide the explanation', () => {
  const evil = '<style>.pr-explain,.pr-raw{display:none}</style><img src=x onerror=alert(1)><a href="https://evil.example">Allow</a>';
  const { html } = views.promptFormHtml(perm({ description: evil }));
  assert.ok(!html.includes('<style'), 'style tag leaked');
  assert.ok(!html.includes('<img'), 'img tag leaked');
  assert.ok(!html.includes('evil.example">'), 'link leaked');
  assert.ok(html.includes('&lt;style&gt;'), 'description should arrive as text');
  assert.match(html, /<p class="pr-sum">/); assert.match(html, /class="pr-risks"/); assert.match(html, /class="is-high"/);
  assert.match(html, /<details class="pr-raw" open>/); assert.ok(html.includes('rm -rf build'));
  const { html: inline } = views.promptFormHtml(perm({ description: evil }), { inline: true });
  assert.ok(!inline.includes('<style') && !inline.includes('<img'));
  const page = views.promptPage(perm({ description: evil }));
  assert.ok(!page.includes('<img src=x') && !page.includes('<style>.pr-explain'));
});
test('summary, steps, files, risks and raw command are escaped once', () => {
  const { html } = views.promptFormHtml(perm({ input: "rm -rf '<b>x</b>' && cat '<i>y</i>.txt'", description: 'a & b' }));
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'), 'file name is text');
  assert.ok(!html.includes('<b>x</b>') && !html.includes('<i>y</i>'));
  assert.ok(!html.includes('&amp;lt;') && !html.includes('&amp;amp;'), 'double escaped');
  assert.ok(html.includes('a &amp; b'));
});
test('the remote notice and the settings links point at the sessions section and carry only a validated id', () => {
  const { html } = views.promptFormHtml(perm({ appOnly: true, remote: 'session_01ABCDEFGH' }));
  assert.ok(html.includes('href="https://claude.ai/code/session_01ABCDEFGH"'));
  const page = views.promptPage(perm({ appOnly: true, remote: 'session_01ABCDEFGH' }));
  assert.ok(page.includes('href="/settings?section=sessions#s-premote"'));
  assert.ok(!page.includes('href="/settings#s-premote"'));
  const bad = views.promptPage(perm({ appOnly: true, remote: 'session_"><script>' }));
  assert.ok(!bad.includes('claude.ai/code'));
});

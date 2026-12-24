// What a process lookup may be trusted for. A remembered answer is for lists; typing into a terminal asks fresh, and a fresh
// lookup that fails is "unknown", never the old answer. ps is replaced by a fake here (probes), so every case is deterministic.
import baseTest, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { processIdentity, prefetchProcesses, probes, parsePs, sameStart } from '../lib/session-process.mjs';
import { execFileSync } from 'node:child_process';

// there are no process lookups on Windows (processIdentity answers null for every pid there)
const test = (name, fn) => baseTest(name, { skip: process.platform === 'win32' && 'process lookups are not available on Windows' }, fn);
const real = { ...probes };
const row = (pid, started = 'Sat Dec 12 07:45:17 2026', tty = 'ttys004', command = '/usr/local/bin/claude') =>
  `${String(pid).padStart(6)} ${tty}   ${started}  ${command}\n`;
const timeout = () => Object.assign(new Error('spawnSync ps ETIMEDOUT'), { code: 'ETIMEDOUT' });
const noneFound = (stdout = '') => Object.assign(new Error('ps: exit 1'), { status: 1, stdout });
let calls, later;
beforeEach(async () => {
  await settled(); // nothing of the previous test is still being asked
  Object.assign(probes, real);
  calls = [];
  later = [];
});
const fake = (fn) => {
  probes.run = (pids) => {
    calls.push([...pids]);
    return fn(pids);
  };
  probes.alive = () => true;
  probes.later = async (pids) => {
    later.push([...pids]);
    return fn(pids);
  };
};
const settled = () => new Promise((r) => setTimeout(r, 20)); // a background answer has been taken in
const laterThan = (t, ms) => {
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + ms);
};
let next = 910_000; // each test uses its own pids: nothing carries over between them

test('a fresh lookup that times out is unknown, and drops the entry it would otherwise have trusted', () => {
  const pid = next++;
  fake(() => row(pid));
  assert.equal(processIdentity(pid).command, 'claude'); // remembered
  fake(() => {
    throw timeout();
  });
  assert.equal(processIdentity(pid, { fresh: true }), null);
  // the old answer is gone, not waiting to be used by the next plain lookup
  assert.equal(processIdentity(pid), null);
  fake(() => row(pid));
  assert.equal(processIdentity(pid, { fresh: true }).pid, pid); // and a good lookup works again
});

test('a fresh lookup of a process that has exited is null, not the remembered identity', () => {
  const pid = next++;
  fake(() => row(pid));
  assert.ok(processIdentity(pid));
  fake(() => {
    throw noneFound('');
  });
  assert.equal(processIdentity(pid, { fresh: true }), null);
  assert.equal(processIdentity(pid), null);
});

test('a reused pid gives the new start time, so the old one no longer matches', () => {
  const pid = next++;
  fake(() => row(pid, 'Sat Dec 12 07:45:17 2026'));
  const old = processIdentity(pid);
  fake(() => row(pid, 'Sun Dec 13 09:12:44 2026', 'ttys009', '/bin/zsh'));
  const now = processIdentity(pid, { fresh: true });
  assert.notEqual(now.started, old.started);
  assert.equal(now.command, 'zsh');
  // what the delivery code compares: started and tty of the registered process against the fresh ones
  assert.ok(!(now.started === old.started && now.tty === old.tty));
});

test('a fresh lookup never reads or fills the cache of another pid', () => {
  const [a, b] = [next++, next++];
  fake((pids) => pids.map((p) => row(p)).join(''));
  prefetchProcesses([a, b]);
  calls = [];
  processIdentity(a, { fresh: true });
  assert.deepEqual(calls, [[a]]);
});

test('ps exiting 1 still prints the processes that exist: they are not lost with the missing ones', () => {
  const [a, b] = [next++, next++];
  fake(() => {
    throw noneFound(row(a));
  });
  prefetchProcesses([a, b]);
  assert.equal(processIdentity(a).pid, a);
  assert.equal(processIdentity(b), null);
  assert.equal(calls.length, 1); // both answered from the one lookup
});

test('replacing a few of 500 warmed pids asks ps once, for those pids only', () => {
  const first = Array.from({ length: 500 }, () => next++);
  fake((pids) => pids.map((p) => row(p)).join(''));
  prefetchProcesses(first);
  assert.equal(calls.length, 1);
  for (const pid of first) processIdentity(pid);
  assert.equal(calls.length, 1, 'plain lookups of warmed pids start no ps');
  const fresh13 = Array.from({ length: 13 }, () => next++);
  const scan = [...first.slice(13), ...fresh13];
  calls = [];
  prefetchProcesses(scan);
  for (const pid of scan) processIdentity(pid);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], fresh13);
});

test('the table is bounded and makes room by dropping old entries, not by forgetting all of them', () => {
  const pids = Array.from({ length: 1100 }, () => next++);
  fake((ps) => ps.map((p) => row(p)).join(''));
  for (let i = 0; i < pids.length; i += 100) prefetchProcesses(pids.slice(i, i + 100));
  calls = [];
  for (const pid of pids.slice(-100)) processIdentity(pid);
  assert.equal(calls.length, 0, 'the newest are still remembered');
});

baseTest('ps output with spaces in the command and locale-ordered dates is read as before', () => {
  const rows = parsePs(row(4242, 'Sat 12 Dec 07:45:17 2026', 'ttys004', '/Applications/My App/claude code'));
  assert.deepEqual(rows.get(4242), { pid: 4242, command: 'claude code', started: 'Sat 12 Dec 07:45:17 2026', tty: 'ttys004' });
});

test('after filling the table through successive 500-pid scans, replacing 13 pids still asks ps once, for those 13', () => {
  fake((pids) => pids.map((p) => row(p)).join(''));
  const scanA = Array.from({ length: 500 }, () => next++);
  const scanB = Array.from({ length: 500 }, () => next++);
  const scanC = Array.from({ length: 500 }, () => next++);
  for (const scan of [scanA, scanB, scanC, scanA, scanB, scanC]) prefetchProcesses(scan);
  // the table (1024) holds the last two scans' worth; C is current, warmed and complete
  calls = [];
  const fresh13 = Array.from({ length: 13 }, () => next++);
  const scan = [...scanC.slice(13), ...fresh13];
  prefetchProcesses(scan);
  for (const pid of scan) processIdentity(pid);
  assert.equal(calls.length, 1, 'ps calls: ' + calls.length);
  assert.deepEqual(calls[0], fresh13);
  // and the next identical scan costs nothing
  calls = [];
  prefetchProcesses(scan);
  assert.equal(calls.length, 0);
});

// On a computer that is very busy `ps` itself takes more than a second. The pages must not wait for it once per session.
test('when ps does not answer, a scan waits for it once and not once per session', () => {
  const scan = Array.from({ length: 30 }, () => next++);
  fake(() => {
    throw timeout();
  });
  prefetchProcesses(scan);
  for (const pid of scan) assert.equal(processIdentity(pid), null);
  assert.equal(calls.length, 1);
  prefetchProcesses(scan); // nor does the next scan wait
  assert.equal(calls.length, 1);
});

test('what ps did not answer in time is asked again in the background, for all of them together, and used once it is there', async () => {
  const scan = [next++, next++, next++];
  fake((pids) => pids.map((p) => row(p)).join(''));
  probes.run = (pids) => {
    calls.push([...pids]);
    throw timeout();
  };
  prefetchProcesses(scan);
  assert.deepEqual(scan.map((p) => processIdentity(p)), [null, null, null]);
  await settled();
  assert.deepEqual(scan.map((p) => processIdentity(p)?.pid), scan);
  assert.equal(calls.length, 1);
  assert.deepEqual(later, [scan]);
});

test('a session known from before is answered at once while ps looks again in the background', async (t) => {
  const pid = next++;
  fake(() => row(pid));
  prefetchProcesses([pid]);
  laterThan(t, 25_000);
  fake(() => row(pid, 'Sun Dec 13 09:12:44 2026', 'ttys009', '/bin/zsh'));
  calls = [];
  prefetchProcesses([pid]);
  assert.equal(processIdentity(pid).command, 'claude');
  assert.equal(calls.length, 0);
  await settled();
  assert.equal(processIdentity(pid).command, 'zsh');
});

test('a session known from before stays listed while ps does not answer, until its process ends', async (t) => {
  const pid = next++;
  fake(() => row(pid));
  prefetchProcesses([pid]);
  laterThan(t, 25_000);
  fake(() => {
    throw timeout();
  });
  prefetchProcesses([pid]);
  await settled();
  assert.equal(processIdentity(pid).command, 'claude');
  assert.equal(processIdentity(pid, { fresh: true }), null); // typing into its terminal still needs an answer given now
  probes.alive = () => false;
  assert.equal(processIdentity(pid), null);
});

test('a background answer never replaces what was learned after it was asked', async (t) => {
  const pid = next++;
  fake(() => row(pid));
  prefetchProcesses([pid]);
  laterThan(t, 25_000);
  let answer;
  fake(() => row(pid, 'Sun Dec 13 09:12:44 2026', 'ttys009', '/bin/zsh'));
  probes.later = () => new Promise((r) => (answer = r));
  prefetchProcesses([pid]);
  assert.equal(processIdentity(pid, { fresh: true }).command, 'zsh');
  answer(row(pid)); // the older look at the process
  await settled();
  assert.equal(processIdentity(pid).command, 'zsh');
});

test('once a process was seen to have ended, a new one with its pid is looked up and not taken for it', () => {
  const pid = next++;
  fake(() => row(pid));
  assert.equal(processIdentity(pid).command, 'claude');
  probes.alive = () => false;
  assert.equal(processIdentity(pid), null);
  fake(() => row(pid, 'Sun Dec 13 09:12:44 2026', 'ttys009', '/bin/zsh'));
  assert.equal(processIdentity(pid).command, 'zsh');
});

test('a process that does not exist needs no ps', () => {
  const pid = next++;
  fake(() => row(pid));
  probes.alive = () => false;
  prefetchProcesses([pid]);
  assert.equal(processIdentity(pid), null);
  assert.equal(calls.length + later.length, 0);
});

test('ps reports the same start time whatever language the caller runs in', () => {
  const read = (env) => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { processIdentity } from ${JSON.stringify(new URL('../lib/session-process.mjs', import.meta.url).href)}; process.stdout.write(processIdentity(${process.pid}, { fresh: true })?.started || '')`],
    { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } }).toString();
  const c = read({ LANG: 'C' });
  assert.match(c, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d\d:\d\d:\d\d \d{4}$/);
  for (const LANG of ['en_GB.UTF-8', 'en_US.UTF-8', 'de_DE.UTF-8', 'zh_CN.UTF-8']) assert.equal(read({ LANG, LC_ALL: LANG }), c, LANG);
});

test('a start time recorded day-before-month still names the same process', () => {
  assert.ok(sameStart('Sat 19 Dec 18:34:14 2026', 'Sat Dec 19 18:34:14 2026'));
  assert.ok(sameStart('Sat  5 Dec 08:04:14 2026', 'Sat Dec  5 08:04:14 2026'));
  assert.ok(sameStart('Sat Dec 19 18:34:14 2026', 'Sat Dec 19 18:34:14 2026'));
  assert.equal(sameStart('Sat 19 Dec 18:34:14 2026', 'Sat Dec 19 18:34:15 2026'), false);
  assert.equal(sameStart('Sat 19 Dec 18:34:14 2026', 'Sun Dec 20 18:34:14 2026'), false);
  assert.equal(sameStart('', ''), false);
  assert.equal(sameStart(undefined, 'Sat Dec 19 18:34:14 2026'), false);
});

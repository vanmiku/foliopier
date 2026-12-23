"""Shared base for the browser regressions of the unified redesign and of round 2 (test/ui-redesign.py, test/ui-round2.py).
Isolated installs and servers; needs Python Playwright + Chromium. Never touches an existing installation: two temp installs
(one populated, one empty). Synthetic data only, because the repository is public.
"""
import calendar
import html
import http.client
import json
import os
import random
import re
import shutil
import socket
import subprocess
import threading
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
LONG_PROJECT = 'foliopier-personal-cloud-pilot'
LONG_TITLE = 'Reading Club 读书会｜春季书单整理与线上活动安排'
SEARCH_REPORT = '''# Search report

This review only read the code and ran the offline unit tests. Nothing was changed, committed or pushed.

## Conclusion

- **The main line is healthy.** CI is green on all three systems and the interface strings have no gaps.
- **Three confirmed security issues need fixing first.** See the last section.

## Versions and where the code lives

这次只读代码、跑了离线单元测试，没有改文件、提交或推送，也没碰正在运行的服务和 Codex 正在用的工作树。主线是健康的。

| Version | Date | Main change |
|---|---|---|
| 0.3.2 | 11-23 | Sharing from the dialog |
| 0.3.5 | 12-02 | Version comparison |

## Security issues

1. The share token is compared with a plain equality check (`===`).
2. The LAN code endpoint does not rate-limit.

sea-stone
'''
FALLBACK_CHROMIUM = os.path.expanduser('~/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell')


def free_ports():
    while True:
        port = random.randrange(20000, 40000)
        with socket.socket() as a, socket.socket() as b:
            try:
                a.bind(('127.0.0.1', port)); b.bind(('127.0.0.1', port + 1))
                return port
            except OSError:
                continue


def launch(pw):
    try:
        return pw.chromium.launch(headless=True)
    except Exception:
        if os.path.exists(FALLBACK_CHROMIUM):
            return pw.chromium.launch(headless=True, executable_path=FALLBACK_CHROMIUM)
        raise




class RedesignBase(unittest.TestCase):
    @classmethod
    def make_install(cls, name):
        """Create an isolated install dir; returns dict(tmp, home, env, base, port)."""
        tmp = Path(tempfile.mkdtemp(prefix='mydash-redesign-' + name + '-'))
        home = tmp / 'home'; home.mkdir()
        port = free_ports()
        base = 'http://127.0.0.1:' + str(port)
        env = {**os.environ, 'MYDASH_HOME': str(home), 'MYDASH_LANG': 'en',
               'MYDASH_CODEX_HOME': str(tmp / 'codex'), 'MYDASH_CLAUDE_HOME': str(tmp / 'claude'),
               'MYDASH_ANTIGRAVITY_HOME': str(tmp / 'antigravity-config'), 'MYDASH_AGENT_HOMES': str(tmp / 'agent-homes'), 'MYDASH_WORKBUDDY_HOME': str(tmp / 'workbuddy'), 'MYDASH_WORKBUDDY_AI_HOME': str(tmp / 'workbuddy-ai'), 'MYDASH_ANTIGRAVITY_DATA': str(tmp / 'antigravity-data')}
        for key in ['MYDASH_DATA', 'MYDASH_PORT', 'MYDASH_CONTENT_PORT', 'MYDASH_BASE_URL', 'MYDASH_REMOTE',
                    'MYDASH_TOKEN', 'MYDASH_PROMPT_MODE', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'MYDASH_PROJECT']:
            env.pop(key, None)
        (home / 'config.json').write_text(json.dumps({'port': port, 'contentPort': port + 1,
            'baseUrl': base, 'lang': 'en', 'access': 'local', 'update': {'mode': 'off'},
            'prompts': {'pushDelay': -1}, 'terminalSessions': {'enabled': True, 'send': True}}))
        return {'tmp': tmp, 'home': home, 'env': env, 'base': base, 'port': port}

    @classmethod
    def start_server(cls, inst):
        inst['log'] = open(inst['tmp'] / 'server.log', 'w')
        inst['server'] = subprocess.Popen(['node', str(ROOT / 'server.mjs')], env=inst['env'], stdout=inst['log'], stderr=inst['log'])
        for _ in range(100):
            try:
                urllib.request.urlopen(inst['base'] + '/healthz', timeout=.3).close()
                return
            except OSError:
                time.sleep(.1)
        raise RuntimeError((inst['tmp'] / 'server.log').read_text())

    @classmethod
    def stop_install(cls, inst):
        server = inst.get('server')
        if server:
            server.terminate()
            try: server.wait(timeout=10)
            except subprocess.TimeoutExpired: server.kill(); server.wait(timeout=5)
        if inst.get('log'): inst['log'].close()
        shutil.rmtree(inst['tmp'], ignore_errors=True)

    @classmethod
    def setUpClass(cls):
        main = cls.make_install('main')
        empty = cls.make_install('empty')
        cls.tmp, cls.home, cls.env, cls.base = main['tmp'], main['home'], main['env'], main['base']
        cls.base_empty = empty['base']
        cls._installs = [main, empty]
        cls.addClassCleanup(cls.cleanup)
        # Fixtures published through the CLI before the server starts, like test/ui-review.py.
        cls.publish('alpha-report', '# Alpha report\n\n' + 'Opening context. ' * 40, 'report', 'alpha')
        cls.publish('alpha-plan', '# Alpha plan\n\n' + 'Opening context. ' * 40, 'plan', 'alpha', agent='claude')
        cls.publish('beta-report', '# Beta report\n\n' + 'Opening context. ' * 40, 'report', 'beta')
        cls.publish('pinned-item', '# Pinned item\n\nKept near the top.', 'report', 'alpha')
        cls.publish('long-title-item', '# ' + LONG_TITLE + '\n\n' + 'Context. ' * 60, 'plan', LONG_PROJECT)
        questions = [{'id': 'go', 'label': 'Publish?', 'type': 'choice', 'options': ['Yes', 'No'], 'required': True},
                     {'id': 'notes', 'label': 'Anything to add?', 'type': 'text', 'required': False}]
        cls.publish('approval-item', '# Approval\n\n```approval\n' + json.dumps({'questions': questions}) + '\n```', 'approval', 'test')
        cls.publish('todo-one', '# First to-do\n\n- [ ] One thing\n- [ ] Another thing', 'todo', 'test')
        cls.publish('todo-two', '# Second to-do\n\n- [ ] Only thing', 'todo', 'beta')
        cls.publish('todo-finished', '# Finished to-do\n\n- [x] Done thing\n- [x] Another done thing', 'todo', 'test')
        cls.publish('alpha-todo', '# Alpha to-do\n\n- [ ] Alpha thing\n- [ ] Another alpha thing', 'todo', 'alpha')
        cls.publish_many('twenty-files', 20)
        for v in (1, 2):
            cls.publish('two-versions', '# Two versions\n\nRevision ' + str(v) + '\n\n' + 'Line.\n' * v, 'report', 'test')
        cls.publish_versions_two_files('two-files')
        cls.publish('search-report', SEARCH_REPORT, 'report', 'alpha')
        cls.start_server(main)
        cls.start_server(empty)
        cls.post('/api/pin', {'kind': 'item', 'id': 'alpha/pinned-item', 'pinned': True})
        cls.question_id = cls.add_prompt('test', 'question')
        cls.plan_id = cls.add_prompt('test', 'plan')
        cls.keep_waiting(cls.question_id, main['base']); cls.keep_waiting(cls.plan_id, main['base'])
        # the version comparison of two-versions: v2 against v1, read from the version popover's "Compare with current" on v1 (Task 6)
        with urllib.request.urlopen(main['base'] + '/p/test/two-versions', timeout=5) as r:
            page = r.read().decode()
        link = re.search(r'<li data-v="1"[^>]*>.*?data-ver-compare href="([^"]+)"', page, re.S)
        cls.compare_href = html.unescape(link.group(1)) if link else None
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def cleanup(cls):
        if hasattr(cls, 'browser'): cls.browser.close()
        if hasattr(cls, 'pw'): cls.pw.stop()
        for inst in cls._installs: cls.stop_install(inst)

    @classmethod
    def cli(cls, *args, env=None):
        r = subprocess.run(['node', str(ROOT / 'bin/mydash.mjs'), *args], env=env or cls.env, cwd=ROOT,
                           capture_output=True, text=True, timeout=30)
        if r.returncode: raise RuntimeError(r.stdout + r.stderr)
        return json.loads(r.stdout.strip().splitlines()[-1]) if '--json' in args else r.stdout

    @classmethod
    def publish(cls, slug, text, kind='report', project='test', agent='codex'):
        source = cls.tmp / (slug + '.md'); source.write_text(text)
        return cls.cli('publish', str(source), '--force-project', project, '--slug', slug, '--type', kind, '--json', env={**cls.env, 'MYDASH_AGENT': agent})

    @classmethod
    def publish_many(cls, slug, count, project='test'):
        files = []
        for i in range(count):
            f = cls.tmp / ('many-' + str(i).zfill(2) + '.csv'); f.write_text('name,value\nExample,' + str(i) + '\n'); files.append(str(f))
        return cls.cli('publish', *files, '--force-project', project, '--slug', slug, '--type', 'report', '--json', env={**cls.env, 'MYDASH_AGENT': 'codex'})

    @classmethod
    def publish_versions_two_files(cls, slug, project='test'):
        """v1 has main.md and notes.md; v2 changes only notes.md (the version popover and the comparison pick it as the changed file)."""
        folder = cls.tmp / slug; folder.mkdir()
        (folder / 'main.md').write_text('# Two files\n\nThe same main text in both versions.\n')
        for v in (1, 2):
            (folder / 'notes.md').write_text('# Notes\n\nNotes, revision %d.\n' % v + 'Extra line.\n' * v)
            cls.cli('publish', str(folder), '--main', 'main.md', '--force-project', project, '--slug', slug, '--type', 'report', '--json', env={**cls.env, 'MYDASH_AGENT': 'codex'})

    @classmethod
    def post(cls, path, data):
        req = urllib.request.Request(cls.base + path, data=json.dumps(data).encode(),
            headers={'Content-Type': 'application/json', 'X-Mydash': '1'})
        return json.load(urllib.request.urlopen(req, timeout=5))

    @staticmethod
    def approval(label='Publish?', qid='go', kind='choice'):
        q = {'id': qid, 'label': label, 'type': kind, 'required': True}
        if kind == 'choice': q['options'] = ['Yes', 'No']
        return '```approval\n' + json.dumps({'questions': [q]}) + '\n```'

    @classmethod
    def add_prompt(cls, project, kind='question', native=False):
        body = {'tool': 'codex' if native else 'cli', 'kind': kind, 'project': project}
        if kind == 'plan':
            body['payload'] = {'plan': '# Plan\n\n1. First step\n2. Second step'}
        elif kind == 'permission':
            body['payload'] = {'toolName': 'Bash', 'description': 'List the files', 'input': 'ls -la'}
        else:
            body['payload'] = {'questions': [{'question': 'Which route?', 'options': ['A', 'B']}]}
        if native:
            body.update({'cwd': '/isolated/native-question', 'session': '44444444-4444-4444-8444-444444444444', 'both': True,
                         'native': {'tool': 'request_user_input_async', 'callId': 'redesign-' + str(random.randrange(10**6))}})
        return cls.post('/api/prompts', body)['id']

    @classmethod
    def keep_waiting(cls, pid, base):
        """Wait on a prompt the way the agent's own process does (a long poll every 25 s). The server cancels a pending prompt nobody has
        polled for 45 s, and without this the two class-level prompts would turn into "Cancelled" records 45 to 55 s into the run: moving the
        needs, Done and sidebar numbers, and sending live-refresh events, under whichever test happens to be running then."""
        stop = threading.Event(); cls.addClassCleanup(stop.set)
        def poll():
            while not stop.is_set():
                try:
                    with urllib.request.urlopen(base + '/api/prompts/' + pid + '/wait', timeout=40) as r:
                        if json.load(r).get('status') != 'pending': return
                except (OSError, ValueError):
                    if stop.wait(1): return
        threading.Thread(target=poll, daemon=True).start()

    @classmethod
    def prompt_status(cls, pid):
        items = json.loads((cls.home / 'state/prompts.json').read_text()).get('items', [])
        return next((p['status'] for p in items if p['id'] == pid), None)

    def needs_count(self):
        """Number from <meta name="fp-needs"> on the home page (exists after Task 3); None if absent."""
        with urllib.request.urlopen(self.base + '/', timeout=5) as r:
            html = r.read().decode()
        m = re.search(r'<meta[^>]+name="fp-needs"[^>]+content="(\d+)"', html) or re.search(r'<meta[^>]+content="(\d+)"[^>]+name="fp-needs"', html)
        return int(m.group(1)) if m else None

    def sessions(self, on):
        self.post('/api/settings', {'terminalSessions': {'enabled': on, 'send': on}})
        self.addCleanup(lambda: self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}}))

    DOC = '/p/alpha/search-report'

    def session_fixture(self, ident='ui-session-111', agent='claude', at=None, state='idle', created=None,
                        user='Why this design?', reply='A clear explanation.', project='test'):
        """A registered terminal session whose transcript lives under the project folder tmp/<project>.
        Every transcript row carries a timestamp, and when `at` is given the file's mtime is set to it too. Without `at` the rows and the
        registry use a fixed past stamp and the mtime stays "now", so the session counts as live (a session whose stamp and mtime are both
        older than 24 hours is listed as ended). `user=None` writes no user message (placeholder title)."""
        stamped = at is not None
        at = at or '2026-11-03T12:00:00Z'
        project_dir = self.tmp / project; project_dir.mkdir(exist_ok=True)
        if agent == 'claude':
            folder = self.tmp / 'claude/projects/fixture'
            rows = []
            if user is not None:
                rows.append({'type': 'user', 'timestamp': at, 'cwd': str(project_dir), 'message': {'content': user}})
            rows.append({'type': 'assistant', 'timestamp': at, 'message': {'content': [{'type': 'text', 'text': reply}]}})
        elif agent == 'antigravity':
            # ident must be a conversation UUID; the transcript is brain/<id>/.system_generated/logs/transcript_full.jsonl, and the
            # app counts as running (a hub file with a live pid: this test process) so the conversation is not "ended"
            folder = self.tmp / 'antigravity-data/brain' / ident / '.system_generated/logs'
            rows = []
            if user is not None:
                rows.append({'step_index': 0, 'source': 'USER_EXPLICIT', 'type': 'USER_INPUT', 'status': 'DONE', 'created_at': at,
                             'content': '<USER_REQUEST>\n%s\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: %s\n</ADDITIONAL_METADATA>' % (user, at)})
            rows.append({'step_index': 1, 'source': 'MODEL', 'type': 'PLANNER_RESPONSE', 'status': 'DONE', 'created_at': at, 'content': reply})
            hub = self.tmp / 'antigravity-data/daemon'
            if state == 'ended':
                # an Antigravity conversation is ended exactly when the app is not running (lib/antigravity-discovery.mjs), and the app is
                # running while a hub file names a live pid: so an ended one means no hub file. Leaving the live hub here made the row
                # "unknown" whenever the server's 5 s session cache had expired, and "ended" only by luck of the cache phase.
                shutil.rmtree(hub, ignore_errors=True)
            else:
                hub.mkdir(parents=True, exist_ok=True)
                (hub / 'hub_1.json').write_text(json.dumps({'pid': os.getpid(), 'httpPort': 1, 'csrfToken': 'fixture-token'}))
        else:
            folder = self.tmp / 'codex/sessions/2026/11/03'
            rows = [{'type': 'session_meta', 'timestamp': at, 'payload': {'cwd': str(project_dir)}}]
            if user is not None:
                rows.append({'type': 'event_msg', 'timestamp': at, 'payload': {'type': 'user_message', 'message': user}})
            rows.append({'type': 'event_msg', 'timestamp': at, 'payload': {'type': 'agent_message', 'message': reply}})
        folder.mkdir(parents=True, exist_ok=True)
        transcript = folder / ('transcript_full.jsonl' if agent == 'antigravity' else ident + '.jsonl'); transcript.write_text(''.join(json.dumps(x) + '\n' for x in rows))
        if stamped:
            stamp = calendar.timegm(time.strptime(at, '%Y-%m-%dT%H:%M:%SZ'))
            os.utime(transcript, (stamp, stamp))
        registry = self.home / 'state/agents'; registry.mkdir(parents=True, exist_ok=True)
        (registry / (ident + '.json')).write_text(json.dumps({'agent': agent, 'state': state, 'at': at, 'createdAt': created or at,
                                                                 'cwd': str(project_dir), 'transcript': str(transcript),
                                                                 **({'workspace': str(project_dir)} if agent == 'antigravity' else {})}))
        return ident

    def publisher_doc(self, slug, session_id, project='test', text=None, remote=False, folder=None, agent=None):
        """Publish a document, then rewrite the last version's `session` and `cwd` as if `session_id` published it from the
        project folder (remote=True: `remote: true` and no cwd, like a document sent from another machine). `folder` is the
        folder name under tmp the version was published from (default: the project name). Called again for the same slug it
        publishes the next version (v2, ...) with its own session. Returns the route."""
        project_dir = self.tmp / (folder or project); project_dir.mkdir(exist_ok=True)
        meta_file = self.home / 'data' / project / slug / 'meta.json'
        body = text or '# ' + slug + '\n\nRead it here.\n\n## Part one\n\nMore text.'
        if meta_file.exists() and text is None:
            body += '\n\nRevision %d.\n' % (len(json.loads(meta_file.read_text())['versions']) + 1)
        self.publish(slug, body, 'report', project)
        meta = json.loads(meta_file.read_text()); ver = meta['versions'][-1]
        ver['session'] = session_id
        if agent == '': ver.pop('agent', None)                       # the agent recorded for the version: default codex (the fixture's publisher); '' = unknown
        elif agent: ver['agent'] = agent
        if remote:
            ver['remote'] = True; ver.pop('cwd', None)
        else:
            ver['cwd'] = str(project_dir)
        meta_file.write_text(json.dumps(meta))
        return '/p/%s/%s' % (project, slug)

    def publish_and_route(self, slug, project='test'):
        """A document published by hand from a terminal: no session is recorded. Returns the route."""
        self.publish(slug, '# ' + slug + '\n\nRead it here.\n\n## Part one\n\nMore text.', 'report', project)
        return '/p/%s/%s' % (project, slug)

    def get(self, path, follow=True):
        """(status, headers, text) of a plain GET against the main install; follow=False leaves a 302 alone."""
        class Stay(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs): return None
        opener = urllib.request.build_opener() if follow else urllib.request.build_opener(Stay)
        try:
            with opener.open(self.base + path, timeout=10) as r:
                return r.status, dict(r.headers), r.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            with e:
                return e.code, dict(e.headers), e.read().decode('utf-8', 'replace')

    def no_js_page(self, width=1440, height=900):
        context = self.browser.new_context(viewport={'width': width, 'height': height}, is_mobile=width < 600, has_touch=width < 600,
                                           reduced_motion='reduce', locale='en-US', java_script_enabled=False)
        context.add_cookies([{'name': 'mydash_lang', 'value': 'en', 'url': base} for base in (self.base, self.base_empty)])
        self.addCleanup(context.close)
        return context.new_page()

    @staticmethod
    def overflow_x(p):
        return p.evaluate('document.documentElement.scrollWidth - innerWidth')

    def comment_review(self, project='zeta', slug='review-doc'):
        """A comment review waiting for the user: v1 with a commented quote, v2, then `feedback request-review`.
        Returns {'review': id, 'href': review page path, 'route': document route}. Uses its own project name so the pending
        review does not change counts in other tests; it is confirmed again at cleanup so it stops counting as "needs you"."""
        item = project + '/' + slug
        self.publish(slug, '# Review doc\n\nSample denominator.\n', 'report', project)
        comment = self.post('/api/comment', {'id': item, 'v': 1, 'file': slug + '.md', 'text': 'Explain the denominator.', 'quote': 'Sample denominator.'})['comments'][0]
        self.publish(slug, '# Review doc\n\nDenominator is active accounts.\n', 'report', project)
        out = self.cli('feedback', 'request-review', item, '--version', '2', comment['id'], '--json')
        review = out['reviews'][0]['id']
        self.addCleanup(lambda: self.post('/api/workflow/comment-review', {'project': project, 'slug': slug, 'review': review, 'decision': 'confirmed'}))
        u = urllib.parse.urlsplit(out['url'])
        return {'review': review, 'href': u.path + '?' + u.query, 'route': '/p/%s/%s' % (project, slug)}

    def page(self, width, height, theme='light', lang='en', motion='reduce', onboarding=False):
        context = self.browser.new_context(viewport={'width': width, 'height': height}, is_mobile=width < 600, has_touch=width < 600,
                                           reduced_motion=motion, locale='zh-CN' if lang == 'zh' else 'en-US')
        script = "localStorage.setItem('mydash.theme', %s);localStorage.setItem('mydash.feature.agent-conversations.v1','seen')" % json.dumps(theme)
        # The first-run "Finish setup" strip would crowd the top of home and move every position check; tests of it pass onboarding=True.
        if not onboarding:
            script += ";localStorage.setItem('mydash.onboarding.dismissed','1')"
            # The page copies that old flag to the server; here the server's real setting must stay as it is, so the shared server keeps showing the strip to onboarding=True tests.
            context.route('**/api/onboarding', lambda r: r.fulfill(json={'ok': True}) if r.request.method == 'POST' else r.fallback())
        context.add_init_script(script)
        # The per-device language is the mydash_lang cookie (server.mjs reqLang); the install itself is pinned to en.
        context.add_cookies([{'name': 'mydash_lang', 'value': lang, 'url': base} for base in (self.base, self.base_empty)])
        self.addCleanup(context.close)
        return context.new_page()

    def conversation_doc(self, slug='doc-conversation', session=None):
        """A document published from session_fixture's project folder, so its right pane lists that folder's sessions.
        `session` names the session that published it: the pane connects to that one (without it the pane says it cannot find it)."""
        project_dir = self.tmp / 'test'; project_dir.mkdir(exist_ok=True)
        self.publish(slug, '# Conversation document\n\nRead it here.\n\n## Part one\n\nMore text.', 'report', 'test')
        meta_file = self.home / 'data/test' / slug / 'meta.json'
        meta = json.loads(meta_file.read_text()); meta['versions'][-1]['cwd'] = str(project_dir)
        if session: meta['versions'][-1]['session'] = session
        meta_file.write_text(json.dumps(meta))
        return '/p/test/' + slug

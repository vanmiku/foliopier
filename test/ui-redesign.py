"""Unified-redesign browser regressions: isolated installs and servers; needs Python Playwright + Chromium.
Run: python test/ui-redesign.py
Never touches an existing installation; two temp installs (one populated, one empty).
"""
import json
import os
import random
import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
LONG_PROJECT = 'foliopier-personal-cloud-pilot'
LONG_TITLE = '社区图书馆借阅助手｜四项功能改进与实施计划'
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

1. The share token is compared with a plain equality check.
2. The LAN code endpoint does not rate-limit.

sea-stone
'''
FALLBACK_CHROMIUM =os.path.expanduser('~/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell')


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


class RedesignUI(unittest.TestCase):
    @classmethod
    def make_install(cls, name):
        """Create an isolated install dir; returns dict(tmp, home, env, base, port)."""
        tmp = Path(tempfile.mkdtemp(prefix='mydash-redesign-' + name + '-'))
        home = tmp / 'home'; home.mkdir()
        port = free_ports()
        base = 'http://127.0.0.1:' + str(port)
        env = {**os.environ, 'MYDASH_HOME': str(home), 'MYDASH_LANG': 'en',
               'MYDASH_CODEX_HOME': str(tmp / 'codex'), 'MYDASH_CLAUDE_HOME': str(tmp / 'claude')}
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
        cls.publish('approval-item', '# Approval\n\n' + cls.approval(), 'approval', 'test')
        cls.publish('todo-one', '# First to-do\n\n- [ ] One thing\n- [ ] Another thing', 'todo', 'test')
        cls.publish('todo-two', '# Second to-do\n\n- [ ] Only thing', 'todo', 'beta')
        cls.publish('alpha-todo', '# Alpha to-do\n\n- [ ] Alpha thing\n- [ ] Another alpha thing', 'todo', 'alpha')
        cls.publish_many('twenty-files', 20)
        for v in (1, 2):
            cls.publish('two-versions', '# Two versions\n\nRevision ' + str(v) + '\n\n' + 'Line.\n' * v, 'report', 'test')
        cls.publish('search-report', SEARCH_REPORT, 'report', 'alpha')
        cls.start_server(main)
        cls.start_server(empty)
        cls.post('/api/pin', {'kind': 'item', 'id': 'alpha/pinned-item', 'pinned': True})
        cls.question_id = cls.add_prompt('test', 'question')
        cls.plan_id = cls.add_prompt('test', 'plan')
        with urllib.request.urlopen(cls.base + '/p/test/two-versions', timeout=5) as r:
            html = r.read().decode()
        m = re.search(r'class="vd" href="([^"]+)"', html)
        cls.compare_href = m.group(1).replace('&amp;', '&') if m else None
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
    def prompt_status(cls, pid):
        items = json.loads((cls.home / 'state/prompts.json').read_text()).get('items', [])
        return next((p['status'] for p in items if p['id'] == pid), None)

    def session_fixture(self, ident='ui-session-111', agent='claude'):
        project_dir = self.tmp / 'test'; project_dir.mkdir(exist_ok=True)
        if agent == 'claude':
            folder = self.tmp / 'claude/projects/fixture'
            rows = [{'type': 'user', 'cwd': str(project_dir), 'message': {'content': 'Why this design?'}},
                    {'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'A clear explanation.'}]}}]
        else:
            folder = self.tmp / 'codex/sessions/2026/11/03'
            rows = [{'type': 'session_meta', 'payload': {'cwd': str(project_dir)}},
                    {'type': 'event_msg', 'payload': {'type': 'user_message', 'message': 'Explain this version'}},
                    {'type': 'event_msg', 'payload': {'type': 'agent_message', 'message': 'Codex desktop can be viewed here.'}}]
        folder.mkdir(parents=True, exist_ok=True)
        transcript = folder / (ident + '.jsonl'); transcript.write_text(''.join(json.dumps(x) + '\n' for x in rows))
        registry = self.home / 'state/agents'; registry.mkdir(parents=True, exist_ok=True)
        (registry / (ident + '.json')).write_text(json.dumps({'agent': agent, 'state': 'idle', 'at': '2026-11-03T12:00:00Z', 'cwd': str(project_dir), 'transcript': str(transcript)}))
        return ident

    def needs_count(self):
        """Number from <meta name="fp-needs"> on the home page (exists after Task 3); None if absent."""
        with urllib.request.urlopen(self.base + '/', timeout=5) as r:
            html = r.read().decode()
        m = re.search(r'<meta[^>]+name="fp-needs"[^>]+content="(\d+)"', html) or re.search(r'<meta[^>]+content="(\d+)"[^>]+name="fp-needs"', html)
        return int(m.group(1)) if m else None

    def sessions(self, on):
        self.post('/api/settings', {'terminalSessions': {'enabled': on, 'send': on}})
        self.addCleanup(lambda: self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}}))

    def page(self, width, height, theme='light', lang='en'):
        context = self.browser.new_context(viewport={'width': width, 'height': height}, is_mobile=width < 600, has_touch=width < 600,
                                           reduced_motion='reduce', locale='zh-CN' if lang == 'zh' else 'en-US')
        context.add_init_script("localStorage.setItem('mydash.theme', %s);localStorage.setItem('mydash.feature.agent-conversations.v1','seen')" % json.dumps(theme))
        # The per-device language is the mydash_lang cookie (server.mjs reqLang); the install itself is pinned to en.
        context.add_cookies([{'name': 'mydash_lang', 'value': lang, 'url': base} for base in (self.base, self.base_empty)])
        self.addCleanup(context.close)
        return context.new_page()

    def test_fixture_serves_home(self):
        page = self.page(1440, 900)
        response = page.goto(self.base + '/', wait_until='domcontentloaded')
        self.assertEqual(response.status, 200)

    def test_page_lang_zh_renders_chinese(self):
        page = self.page(1440, 900, lang='zh')
        page.goto(self.base + '/', wait_until='domcontentloaded')
        self.assertTrue(page.evaluate('document.documentElement.lang').startswith('zh'))
        en = self.page(1440, 900, lang='en')
        en.goto(self.base + '/', wait_until='domcontentloaded')
        self.assertTrue(en.evaluate('document.documentElement.lang').startswith('en'))

    def test_phone_touch_targets_are_at_least_40px(self):
        """ds.css controls keep a 40px hit area on a 390px touch phone (global constraint: 触控目标不小于 40px)."""
        page = self.page(390, 844)
        page.goto(self.base + '/', wait_until='domcontentloaded')
        result = page.evaluate("""() => {
          const box = document.createElement('div');
          box.style.cssText = 'position:fixed;inset:0;z-index:99999;padding:24px;overflow:auto;background:var(--fp-ground)';
          const add = (html) => { const d = document.createElement('div'); d.style.margin = '0 0 24px'; d.innerHTML = html; box.appendChild(d); return d; };
          add('<button class="fp-btn">Secondary</button> <button class="fp-btn fp-btn--primary">Primary</button> <button class="fp-btn fp-btn--ghost">Ghost</button> <button class="fp-btn fp-btn--text">Text</button> <button class="fp-btn fp-btn--icon" aria-label="Pin">P</button>');
          add('<div class="fp-seg"><button aria-pressed="true">All</button><button aria-pressed="false">Unread</button></div>');
          add('<div class="fp-seg"><input type="radio" name="t" id="tl" checked><label for="tl">Light</label><input type="radio" name="t" id="td"><label for="td">Dark</label></div>');
          add('<input class="fp-input" placeholder="Filter"> <select class="fp-input"><option>One</option></select>');
          add('<div class="fp-toast is-open" style="position:static;transform:none">Sent <button>Undo</button> <a href="#">Open</a></div>');
          const badgeRow = add('<a class="fp-badge" href="#needs" style="margin:40px">3</a>');
          document.body.appendChild(box);
          const size = el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; };
          const out = [];
          for (const el of box.querySelectorAll('.fp-btn, .fp-seg > button, .fp-seg > label, .fp-input, .fp-toast button, .fp-toast a'))
            out.push({ name: (el.className || el.tagName) + ' ' + el.textContent.trim(), ...size(el), wide: !el.matches('.fp-btn--icon') });
          const badge = badgeRow.querySelector('.fp-badge'), r = badge.getBoundingClientRect();
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          const hits = [[cx, cy - 19.5], [cx, cy + 19.5], [cx - 19.5, cy], [cx + 19.5, cy]].map(([x, y]) => document.elementFromPoint(x, y) === badge);
          return { controls: out, badge: { visual: size(badge), hits } };
        }""")
        for c in result['controls']:
            self.assertGreaterEqual(round(c['h']), 40, c)
            if not c['wide']: self.assertGreaterEqual(round(c['w']), 40, c)
        self.assertLessEqual(result['badge']['visual']['h'], 20, 'the badge stays a small visual mark')
        self.assertEqual(result['badge']['hits'], [True] * 4, 'a tappable badge needs a 40px hit area')

    def test_phone_comment_and_session_actions_are_40px(self):
        # the comment actions under a document and the session Send button are tapped on phones: 40px targets
        self.add_comment('Three confirmed security issues need fixing first.', 'Fix these before the next release.')
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        p.locator('.cm-item').first.wait_for()
        for sel in ('.cm-add', '.cm-item .cm-meta .act', '.cm-item .cm-meta a:not(.act)', '.cm-item .cm-del'):
            for box in p.locator(sel).evaluate_all('es => es.filter(e => e.offsetParent).map(e => e.getBoundingClientRect().height)'):
                self.assertGreaterEqual(round(box), 40, sel)
        # the 问 Agent sheet on the document page: open-the-composer, add images, copy, send
        p.locator('.fp-doc-bar [data-sheet=agent]').click()
        p.wait_for_function("() => document.getElementById('article-rail').classList.contains('is-open')")
        visible_heights = "es => es.filter(e => e.offsetParent).map(e => e.getBoundingClientRect().height)"
        if p.locator('.article-compose').is_hidden():
            toggle = p.locator('[data-article-compose-toggle]')
            self.assertGreaterEqual(round(toggle.bounding_box()['height']), 40, 'compose toggle')
            toggle.click()
        # add images, send and steer show only in some connection states: measure all of them
        p.locator('.article-compose-actions .act').evaluate_all('es => es.forEach(e => { e.hidden = false; })')
        heights = p.locator('.article-compose-actions .act').evaluate_all(visible_heights)
        self.assertEqual(len(heights), 4)
        for h in heights + p.locator('[data-article-compose-toggle]').evaluate_all(visible_heights):
            self.assertGreaterEqual(round(h), 40, 'agent sheet message buttons')
        sid = self.session_fixture('ui-send-size-111')
        p.goto(self.base + '/sessions/' + sid)
        for h in p.locator('#session-send .act').evaluate_all('es => es.filter(e => e.offsetParent).map(e => e.getBoundingClientRect().height)'):
            self.assertGreaterEqual(round(h), 40)

    # ---------- Task 4: shell (icon rail, project column, top band with berths, phone tab bar) ----------
    def test_rail_has_five_destinations_with_sessions_on(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        # Labels only: the "Needs you" link also carries its count badge.
        self.assertEqual(p.locator('.fp-rail a[data-nav] .fp-rail-label').all_inner_texts(), ['Arrivals', 'Needs you', 'Sessions', 'Projects', 'Settings'])
        self.assertEqual(p.locator('.fp-rail [data-nav=needs] .fp-badge').inner_text(), str(self.needs_count()))

    def test_shell_without_sessions_feature(self):
        self.sessions(False)
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-rail [data-nav=sessions]').count(), 0)
        self.assertEqual(p.locator('.fp-berths').count(), 0)
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-tabbar a').count(), 3)

    def test_berth_strip_overflow_shows_more(self):
        for n in range(12): self.session_fixture(f'ui-berth-{n:03d}', 'claude' if n % 2 else 'codex')
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-berth').count(), 6)
        self.assertEqual(p.locator('.fp-berth-more').inner_text(), '+6')
        self.assertEqual(p.locator('.fp-berths').get_attribute('data-more'), '6', 'the server counts the overflow, not only the client')

    # ---------- Task 7: sessions list and conversation ----------
    def busy_fixture(self, ident):
        self.session_fixture(ident, 'codex')
        f = self.home / 'state/agents' / (ident + '.json'); d = json.loads(f.read_text()); d['state'] = 'busy'; d['at'] = '2026-11-01T08:00:00Z'; f.write_text(json.dumps(d))

    def test_sessions_list_shows_state_and_last_line(self):
        self.session_fixture('ui-list-111')
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        row = p.locator('.fp-session-row').first
        self.assertEqual(row.locator('.fp-dot').count(), 1)
        self.assertTrue(row.locator('.fp-session-last').inner_text())

    def test_session_messages_have_no_bordered_bubbles(self):
        sid = self.session_fixture('ui-bubble-111')
        p = self.page(1440, 900); p.goto(self.base + f'/sessions/{sid}')
        m = p.locator('#session-messages .session-message')
        self.assertGreaterEqual(m.count(), 2)
        for i in range(m.count()):
            self.assertEqual(m.nth(i).evaluate('e => getComputedStyle(e).borderTopWidth'), '0px')
        bg = lambda sel: p.locator(sel).first.evaluate('e => getComputedStyle(e).backgroundColor')
        self.assertEqual(bg('#session-messages .session-message.assistant'), 'rgba(0, 0, 0, 0)')
        self.assertNotEqual(bg('#session-messages .session-message.user'), 'rgba(0, 0, 0, 0)')
        # no small label above the title (spec 4.3): the project link is in the meta line under it; the column keeps a measure
        self.assertEqual(p.locator('.page-head h1').evaluate('e => e.previousElementSibling'), None)
        self.assertEqual(p.locator('.page-head .page-sub a').first.inner_text(), 'test')
        self.assertLessEqual(p.locator('#session-chat').bounding_box()['width'], 800)

    def test_sessions_is_its_own_page(self):
        self.session_fixture('ui-own-idle', 'claude'); self.busy_fixture('ui-own-busy')
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        self.assertEqual(p.locator('h1.page-title').inner_text(), 'Sessions')
        self.assertEqual(p.locator('[data-section=needs]').count(), 0)
        self.assertEqual(p.locator('[data-section=arrivals]').count(), 0)
        self.assertEqual(p.locator('[data-section=pinned]').count(), 0)
        states = p.locator('.fp-session-row').evaluate_all("els => els.map(e => e.dataset.state)")
        self.assertEqual(states, sorted(states, key=lambda x: x not in ('busy', 'needs_input')))
        self.assertEqual(p.locator('.fp-session-row .fp-session-tool svg').count(), len(states))

    def test_phone_sessions_tab_lists_berths_in_berth_order(self):
        self.session_fixture('ui-order-idle', 'claude'); self.busy_fixture('ui-order-busy')
        p = self.page(390, 844); p.goto(self.base + '/sessions')
        rows = p.locator('.fp-session-row')
        self.assertTrue(rows.first.is_visible(), 'the list stays open on phones')
        states = rows.evaluate_all("els => els.map(e => e.dataset.state)")
        self.assertEqual(states.count('busy') > 0 and states[0], 'busy', 'busy sessions come first')
        self.assertEqual(states, sorted(states, key=lambda x: x not in ('busy', 'needs_input')), 'busy before the rest')
        self.assertEqual(p.locator('.fp-session-row .fp-dot').count(), rows.count())
        self.assertGreaterEqual(rows.first.bounding_box()['height'], 40)

    def test_tab_bar_respects_safe_area_and_english_labels(self):
        # Shell styles live in static/shell.css (controller ruling R10), loaded after ds.css and app.css.
        css = ''.join((ROOT / 'static' / f).read_text() for f in ('ds.css', 'app.css', 'shell.css') if (ROOT / 'static' / f).exists())
        self.assertRegex(css, r'\.fp-tabbar[^}]*safe-area-inset-bottom')
        p = self.page(390, 844, lang='en'); p.goto(self.base + '/')
        bar = p.locator('.fp-tabbar'); box = bar.bounding_box()
        self.assertLessEqual(box['y'] + box['height'], 844)
        for el in bar.locator('a').all(): self.assertLessEqual(el.evaluate('e => e.scrollWidth - e.clientWidth'), 0)

    def test_settings_live_inside_the_shell(self):
        p = self.page(1440, 900); p.goto(self.base + '/settings')
        self.assertEqual(p.locator('.fp-rail [data-nav=settings][aria-current=page]').count(), 1)
        # Categories sit in the content area's left column, not in a separate settings-only sidebar.
        self.assertEqual(p.locator('#main .settings-rail [data-settings-category]').count(), 5)
        self.assertTrue(p.locator('#main .settings-rail').is_visible())

    def test_closed_phone_project_list_shows_nothing(self):
        """Counts inside the closed full-page project list must not leak out (visibility on a child beats a hidden parent)."""
        p = self.page(390, 844); p.goto(self.base + '/')
        counts = p.locator('.side .side-proj :is(em, .side-unread)')
        self.assertGreater(counts.count(), 0)
        self.assertEqual([c.is_visible() for c in counts.all()], [False] * counts.count())
        leaked = p.evaluate("() => [...document.querySelectorAll('#side *')].filter(el => getComputedStyle(el).visibility === 'visible').map(el => el.className || el.tagName).slice(0, 5)")
        self.assertEqual(leaked, [], 'nothing inside the closed project list is rendered visible')
        p.locator('.tb-proj').click()
        p.wait_for_function('() => document.body.classList.contains("side-open")')
        p.locator('.side .side-proj .side-unread').first.wait_for(state='visible')
        self.assertTrue(any(c.is_visible() for c in counts.all()), 'opening the list shows the counts')

    # ---------- Task 5: home "Today's arrivals", /today, project page ----------
    def test_home_leads_with_needs_band_then_arrivals(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        order = p.evaluate("[...document.querySelectorAll('main > section')].map(s => s.dataset.section)")
        # Ruling R12 (supersedes R6 and the plan's step-3 order): home first answers "what is waiting for me",
        # and the pinned group sits directly above the arrivals board. The fixture always pins alpha/pinned-item.
        self.assertEqual(order[:3], ['needs', 'pinned', 'arrivals'])

    def test_needs_band_shows_three_and_total(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('[data-section=needs] .fp-needs-item').count(), 3)
        self.assertIn(str(self.needs_count()), p.locator('[data-section=needs] a[href="/needs"]').inner_text())

    def test_unread_is_a_dot_not_a_count(self):
        # Ruling R13: unread rows carry a dot, never a number badge or a count element.
        p = self.page(1440, 900); p.goto(self.base + '/')
        rows = p.locator('.fp-board-row')
        self.assertGreater(rows.count(), 0)
        counts = p.evaluate("""() => [...document.querySelectorAll('.fp-board-row *')]
            .filter(e => !e.children.length && /^\\s*\\d+\\s*$/.test(e.textContent))
            .map(e => e.className || e.tagName)""")
        self.assertEqual(counts, [], 'no element inside a row is only a number')
        self.assertGreater(p.locator('.fp-board-row[data-unread="1"] .fp-dot--signal').count(), 0)

    def test_board_hover_actions(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        row = p.locator('.fp-board-row').first; row.hover()
        self.assertEqual(row.locator('[data-row-act]').count(), 3)  # 置顶、标为未读、归档
        self.assertTrue(row.locator('[data-row-act]').first.is_visible())

    def test_touch_rows_keep_a_one_tap_pin(self):
        # Ruling R14: on touch screens (no hover) every row keeps a visible pin with a 40px hit area.
        rid = 'beta/beta-report'
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'item', 'id': rid, 'pinned': False}))
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertTrue(p.evaluate("matchMedia('(hover: none)').matches"))
        pin = p.locator(f'[data-section=arrivals] .fp-board-row[data-id="{rid}"] [data-row-act=pin]')
        pin.scroll_into_view_if_needed()
        self.assertTrue(pin.is_visible())
        box = pin.bounding_box()
        self.assertGreaterEqual(round(box['width']), 40); self.assertGreaterEqual(round(box['height']), 40)
        self.assertEqual(pin.get_attribute('aria-pressed'), 'false')
        # The longest title must stop before the pin, so taps on its end open the document.
        long_row = p.locator('[data-section=arrivals] .fp-board-row[data-id="foliopier-personal-cloud-pilot/long-title-item"]')
        long_row.scroll_into_view_if_needed()
        long_pin = long_row.locator('[data-row-act=pin]').bounding_box()
        for sel in ('.fp-board-t', '.fp-board-name', '.fp-col-title'):
            right = long_row.locator(sel).evaluate('e => e.getBoundingClientRect().right')
            self.assertLessEqual(right, long_pin['x'] + 0.5, sel + ' runs under the pin')
        pin.scroll_into_view_if_needed()
        pin.tap()
        p.locator(f'[data-section=pinned] .fp-board-row[data-id="{rid}"]').wait_for()
        self.assertEqual(p.locator(f'[data-section=arrivals] .fp-board-row[data-id="{rid}"] [data-row-act=pin]').get_attribute('aria-pressed'), 'true')

    def test_long_names_do_not_overflow_on_phone(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)

    def test_empty_install_home(self):
        p = self.page(1440, 900); p.goto(self.base_empty + '/')
        self.assertEqual(p.locator('[data-section=needs] .fp-needs-item').count(), 0)
        self.assertEqual(p.locator('[data-section=needs] .fp-needs-none').count(), 1)
        self.assertLess(p.locator('[data-section=needs]').bounding_box()['height'], 64)
        self.assertIn('foliopier publish', p.locator('.fp-empty').inner_text())

    def test_project_page_tabs_reach_workflows(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        self.assertEqual(p.locator('.fp-tabs a').all_inner_texts(), ['Items', 'Decisions', 'Packages', 'Templates', 'Records'])

    def test_today_route_still_works(self):
        p = self.page(1440, 900); p.goto(self.base + '/today')
        self.assertGreater(p.locator('.fp-board-row').count(), 0)

    # ---------- Task 6: answer and tick in place (home band, /needs) ----------
    def test_choice_question_answers_inline_and_disappears(self):
        pid = self.add_prompt('alpha', kind='question')
        p = self.page(1440, 900); p.goto(self.base + '/')
        item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]'); item.locator('[data-expand]').click()
        self.assertTrue(item.locator('.fp-needs-form').is_visible())
        item.locator('.pr-q input[type=radio]').first.check(); item.locator('[data-act=answer]').click()
        p.wait_for_selector(f'.fp-needs-item[data-prompt-id="{pid}"]', state='detached')
        self.assertEqual(self.prompt_status(pid), 'answered')

    def test_inline_answer_double_click_sends_once(self):
        # Like test/ui-review.py test_double_click_is_one_submission, on the home band (ruling R7: count in the test).
        pid = self.add_prompt('alpha', kind='question')
        p = self.page(1440, 900); p.goto(self.base + '/')
        posts = []
        p.on('request', lambda r: posts.append(r.url) if r.method == 'POST' and r.url.endswith('/api/prompts/' + pid + '/answer') else None)
        def slow(route):
            time.sleep(.3); route.continue_()
        p.route('**/api/prompts/' + pid + '/answer', slow)
        item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]'); item.locator('[data-expand]').click()
        item.locator('.pr-q input[type=radio]').first.check()
        item.locator('[data-act=answer]').dblclick(delay=30)
        p.wait_for_selector(f'.fp-needs-item[data-prompt-id="{pid}"]', state='detached')
        self.assertEqual(len(posts), 1)
        self.assertEqual(self.prompt_status(pid), 'answered')

    def test_inline_error_keeps_choice(self):
        pid = self.add_prompt('alpha', kind='question')
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.route('**/api/prompts/' + pid + '/answer', lambda route: route.fulfill(status=503, content_type='application/json', body=json.dumps({'error': 'error text'})))
        item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]'); item.locator('[data-expand]').click()
        item.locator('.pr-q input[type=radio]').nth(1).check(); item.locator('[data-act=answer]').click()
        item.locator('[data-pr-status]').filter(has_text='error text').wait_for()
        self.assertTrue(item.locator('.pr-q input:checked').count() == 1)
        self.assertEqual(item.locator('.pr-q input:checked').input_value(), 'B')
        self.assertIn('error text', item.locator('[data-pr-status]').inner_text())
        self.assertTrue(item.locator('[data-act=answer]').is_enabled())
        self.assertEqual(self.prompt_status(pid), 'pending')

    def test_permission_and_approval_are_links_only(self):
        pid = self.add_prompt('alpha', kind='permission')
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(1440, 900); p.goto(self.base + '/needs')
        self.assertEqual(p.locator(f'[data-prompt-id="{pid}"] .fp-needs-form').count(), 0)
        self.assertEqual(p.locator(f'[data-prompt-id="{pid}"] [data-expand]').count(), 0)
        self.assertEqual(p.locator(f'[data-prompt-id="{pid}"] a[href="/prompts/{pid}"]').count(), 1)
        approval = p.locator('[data-approval-id="test/approval-item"]')
        self.assertEqual(approval.locator('.fp-needs-form').count(), 0)
        self.assertEqual(approval.locator('a[href="/p/test/approval-item"]').count(), 1)

    def test_todo_ticks_inline(self):
        # The home band shows the three most urgent (questions first); every to-do is reachable on /needs.
        p = self.page(1440, 900); p.goto(self.base + '/needs?project=test&kind=todo')
        item = p.locator('.fp-needs-item[data-kind=todo]').first; item.locator('[data-expand]').click()
        item_key = item.locator('input[type=checkbox]').first.get_attribute('data-k')
        self.addCleanup(lambda: self.post('/api/todo', {'id': 'test/todo-one', 'v': 1, 'key': item_key, 'done': False}))
        with p.expect_response(lambda r: r.url.endswith('/api/todo') and r.request.method == 'POST') as ticked:
            item.locator('input[type=checkbox]').first.check()
        self.assertTrue(ticked.value.ok)
        p.reload(); item = p.locator('.fp-needs-item[data-kind=todo]').first; item.locator('[data-expand]').click()
        self.assertTrue(item.locator('input[type=checkbox]').first.is_checked())
        self.assertIn('1 left', item.inner_text())

    def test_open_todo_stays_open_when_the_list_refreshes(self):
        p = self.page(1440, 900); p.goto(self.base + '/needs?project=test&kind=todo')
        item = p.locator('.fp-needs-item[data-todo-id="test/todo-one"]'); item.locator('[data-expand]').click()
        box = item.locator('input[type=checkbox]').nth(1)
        key = box.get_attribute('data-k')
        self.addCleanup(lambda: self.post('/api/todo', {'id': 'test/todo-one', 'v': 1, 'key': key, 'done': False}))
        with p.expect_response(lambda r: r.request.method == 'GET' and '/needs' in r.url):
            box.check()  # the server broadcasts "response"; the page refetches the list
        p.wait_for_timeout(200)
        self.assertTrue(item.locator('.fp-needs-form').is_visible())
        self.assertTrue(item.locator('input[type=checkbox]').nth(1).is_checked())

    def test_draft_survives_a_list_refresh(self):
        pid = self.add_prompt('alpha', kind='question')
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(1440, 900); p.goto(self.base + '/')
        item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]'); item.locator('[data-expand]').click()
        item.locator('.ap-other-text').first.fill('my own route')
        with p.expect_response(lambda r: r.request.method == 'GET' and r.url.rstrip('/') == self.base):
            self.publish('refresh-trigger', '# Refresh trigger\n\nA new arrival.', 'report', 'beta')
        p.wait_for_timeout(200)
        item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]')
        self.assertTrue(item.locator('.fp-needs-form').is_visible())
        self.assertEqual(item.locator('.ap-other-text').first.input_value(), 'my own route')
        self.assertTrue(item.locator('.pr-q input[value="__other__"]').is_checked())

    def test_keyboard_triage(self):
        pid = self.add_prompt('alpha', kind='question')
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(1440, 900); p.goto(self.base + '/needs')
        p.keyboard.press('j'); p.keyboard.press('a'); p.keyboard.press('1')
        self.assertEqual(p.locator('.fp-needs-item.is-current').get_attribute('data-prompt-id'), pid)
        self.assertEqual(p.locator('.fp-needs-item.is-current .pr-q input:checked').count(), 1)
        self.assertEqual(p.locator('.fp-needs-item.is-current .pr-q input:checked').input_value(), 'A')
        p.keyboard.press('2')
        self.assertEqual(p.locator('.fp-needs-item.is-current .pr-q input:checked').input_value(), 'B')
        # typing in "Other" is not a shortcut
        p.locator('.fp-needs-item.is-current .ap-other-text').fill('')
        p.locator('.fp-needs-item.is-current .ap-other-text').press('j')
        self.assertEqual(p.locator('.fp-needs-item.is-current').get_attribute('data-prompt-id'), pid)
        p.locator('.fp-needs-item.is-current .ap-other-text').press('Escape')
        self.assertFalse(p.locator('.fp-needs-item.is-current .fp-needs-form').is_visible())
        p.keyboard.press('j')
        self.assertNotEqual(p.locator('.fp-needs-item.is-current').get_attribute('data-prompt-id'), pid)
        p.keyboard.press('k')
        self.assertEqual(p.locator('.fp-needs-item.is-current').get_attribute('data-prompt-id'), pid)
        with p.expect_navigation():
            p.keyboard.press('Enter')
        self.assertTrue(p.url.endswith('/prompts/' + pid))
        self.assertEqual(self.prompt_status(pid), 'pending')

    def test_lan_device_gets_links_not_inline_forms(self):
        # Same pairing and approval route as test/ui-review.py test_lan_browser_pairing_approval_revoke_and_logout.
        ip = subprocess.check_output(['node', '--input-type=module', '-e',
            "import {lanAddresses} from './lib/lan.mjs'; console.log(lanAddresses()[0]||'')"], cwd=ROOT, env=self.env, text=True).strip()
        if not ip: self.skipTest('No private LAN interface')
        pid = self.add_prompt('alpha', kind='question')
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        # a setup card (allow the Codex hooks): this computer gets its button, a LAN device never does
        codex = Path(self.env['MYDASH_CODEX_HOME']); codex.mkdir(exist_ok=True)
        self.cli('integrate', 'codex')
        self.addCleanup(lambda: self.cli('integrate', 'codex', '--remove'))
        with urllib.request.urlopen(self.base + '/needs', timeout=5) as r:
            self.assertIn('data-setup="codex-trust"', r.read().decode())
        self.addCleanup(lambda: self.post('/api/access', {'action': 'set', 'enabled': False}))
        code = self.post('/api/access', {'action': 'set', 'enabled': True})['code']
        base = self.base.replace('127.0.0.1', ip)
        visitor = self.browser.new_context(viewport={'width': 1440, 'height': 900})
        self.addCleanup(visitor.close)
        page = visitor.new_page()
        page.goto(base + '/login#code=' + code, wait_until='domcontentloaded')
        page.wait_for_selector('#lan-login')
        page.locator('[name=device]').fill('Redesign phone')
        with page.expect_navigation(wait_until='domcontentloaded'):
            page.get_by_role('button', name='Request access', exact=True).click()
        page.wait_for_selector('#lan-pair')
        with urllib.request.urlopen(self.base + '/api/access', timeout=5) as r:
            pending = json.load(r)['pending']
        self.assertEqual(len(pending), 1)
        self.post('/api/access', {'action': 'approve', 'id': pending[0]['id']})
        page.wait_for_selector('.lan-logout')
        for route in ('/', '/needs'):
            page.goto(base + route, wait_until='domcontentloaded')
            self.assertEqual(page.evaluate('document.body.dataset.lan'), '1')
            self.assertGreater(page.locator('.fp-needs-item').count(), 0)
            self.assertEqual(page.locator('.fp-needs-form').count(), 0)
            self.assertEqual(page.locator('[data-expand]').count(), 0)
            if route == '/needs':
                self.assertEqual(page.locator(f'[data-prompt-id="{pid}"] a[href="/prompts/{pid}"]').count(), 1)
        for route in ('/', '/today', '/needs'):
            page.goto(base + route, wait_until='domcontentloaded')
            self.assertEqual(page.locator('[data-setup], [data-kind=setup]').count(), 0, route)
        # the count matches what the LAN device is shown
        self.assertEqual(page.locator('.fp-needs-item').count(), int(page.locator('meta[name="fp-needs"]').get_attribute('content')))
        page.keyboard.press('j'); page.keyboard.press('1')
        self.assertEqual(page.locator('input:checked').count(), 0)
        # a LAN device on a phone-width screen has no Share in the document top bar: the pin sits right beside ⋯, no gap
        page.set_viewport_size({'width': 390, 'height': 844})
        page.goto(base + '/p/alpha/search-report', wait_until='domcontentloaded')
        self.assertEqual(page.locator('.fp-doc-tools .share-action').count(), 0)
        pin = page.locator('.fp-doc-tools .fp-doc-acts > .pin-btn').bounding_box()
        more = page.locator('.fp-doc-tools .fp-doc-acts > .more-btn').bounding_box()
        self.assertLessEqual(abs(more['x'] - (pin['x'] + pin['width'])), 1)

    def test_needs_page_filters_by_project_and_kind(self):
        p = self.page(1440, 900); p.goto(self.base + '/needs?project=alpha&kind=todo')
        kinds = set(p.locator('.fp-needs-item').evaluate_all('es => es.map(e => e.dataset.kind)'))
        self.assertEqual(kinds, {'todo'})
        self.assertEqual(p.locator('.fp-needs-item').evaluate_all('es => es.map(e => e.dataset.todoId)'), ['alpha/alpha-todo'])
        p.goto(self.base + '/needs?project=test&kind=todo')
        kinds = set(p.locator('.fp-needs-item').evaluate_all('es => es.map(e => e.dataset.kind)'))
        self.assertEqual(kinds, {'todo'})
        self.assertEqual(p.locator('.fp-needs-item').evaluate_all('es => es.map(e => e.dataset.todoId)'), ['test/todo-one'])
        self.assertEqual(p.locator('.fp-seg a[aria-current=page]').inner_text(), 'To-dos')
        with p.expect_navigation():
            p.locator('[data-needs-project]').select_option('')
        self.assertTrue(p.url.endswith('/needs?kind=todo'))
        self.assertEqual(set(p.locator('.fp-needs-item').evaluate_all('es => es.map(e => e.dataset.todoId)')), {'test/todo-one', 'beta/todo-two', 'alpha/alpha-todo'})
        p.locator('.fp-seg a', has_text='All').click(); p.wait_for_load_state('domcontentloaded')
        self.assertEqual(p.locator('.fp-needs-item').count(), self.needs_count())

    def test_home_band_links_to_needs_with_everything(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('#waiting-more').count(), 0)
        p.locator('[data-section=needs] a[href="/needs"]').click(); p.wait_for_url('**/needs')
        self.assertEqual(p.locator('.fp-rail [data-nav=needs][aria-current=page]').count(), 1)
        self.assertEqual(p.locator('.fp-needs-item').count(), self.needs_count())

    def test_plan_approval_inline_keeps_the_plan_short(self):
        p = self.page(1440, 900); p.goto(self.base + '/needs')
        item = p.locator(f'.fp-needs-item[data-prompt-id="{self.plan_id}"]'); item.locator('[data-expand]').click()
        peek = item.locator('.fp-plan-peek')
        self.assertIn('Second step', peek.inner_text())
        self.assertLessEqual(peek.bounding_box()['height'], 900 * .4 + 1)
        self.assertEqual(peek.evaluate('e => getComputedStyle(e).overflowY'), 'auto')
        self.assertEqual(item.locator(f'.fp-plan-full a[href="/prompts/{self.plan_id}"]').count(), 1)
        item.locator('[data-act=revise]').click()
        self.assertIn('Say what should change first.', item.locator('[data-pr-status]').inner_text())
        self.assertEqual(self.prompt_status(self.plan_id), 'pending')

    def test_inline_forms_fit_a_phone(self):
        pid = self.add_prompt('alpha', kind='question')
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(390, 844); p.goto(self.base + '/')
        item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]'); item.locator('[data-expand]').tap()
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)
        for el in [item.locator('[data-expand]'), item.locator('[data-act=answer]'), item.locator('.ap-opt').first]:
            self.assertGreaterEqual(round(el.bounding_box()['height']), 40)
        self.assertGreaterEqual(float(item.locator('.ap-other-text').evaluate('e => parseFloat(getComputedStyle(e).fontSize)')), 16)

    def test_prompt_page_still_answers(self):
        # The question page now mounts static/prompt-form.js; answering there works as before.
        pid = self.add_prompt('alpha', kind='question')
        p = self.page(390, 844); p.goto(self.base + '/prompts/' + pid)
        p.locator('.pr-q input[value="B"]').check()
        p.locator('.pr-go').click()
        p.locator('.pr-status.pr-answered').wait_for()
        self.assertEqual(self.prompt_status(pid), 'answered')

    # ---------- Task 8: document page on desktop (three panes, reading type, margin comments) ----------
    DOC = '/p/alpha/search-report'

    def select_text(self, p, selector):
        p.locator(selector).first.evaluate("e => { const r = document.createRange(); r.selectNodeContents(e); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }")

    def doc_page(self, route=None, width=1440, height=900, theme='light'):
        p = self.page(width, height, theme)
        errors = []
        p.on('pageerror', lambda e: errors.append(str(e)))
        self.addCleanup(lambda: self.assertEqual(errors, []))
        if route: p.goto(self.base + route)
        return p

    def add_comment(self, quote, text):
        comments = self.post('/api/comment', {'id': 'alpha/search-report', 'v': 1, 'file': 'search-report.md', 'quote': quote, 'text': text})['comments']
        cid = comments[-1]['id']
        self.addCleanup(lambda: self.post('/api/comment/delete', {'id': 'alpha/search-report', 'cid': cid}))
        return cid

    def test_desktop_doc_has_three_panes_and_reading_measure(self):
        p = self.doc_page(self.DOC)
        self.assertEqual(p.locator('.fp-doc-left, .fp-doc-main, #article-rail').count(), 3)
        boxes = [p.locator(s).bounding_box() for s in ('.fp-doc-left', '.fp-doc-main', '#article-rail')]
        self.assertTrue(all(boxes), 'all three panes are visible')
        self.assertLess(boxes[0]['x'] + boxes[0]['width'], boxes[1]['x'] + 1)
        self.assertLess(boxes[1]['x'] + boxes[1]['width'], boxes[2]['x'] + 1)
        w = p.locator('.fp-doc-main .prose').evaluate('e => parseFloat(getComputedStyle(e).maxWidth)')
        self.assertTrue(560 <= w <= 680, w)
        para = p.locator('.fp-doc-main .prose p').first
        self.assertIn('Serif', para.evaluate('e => getComputedStyle(e).fontFamily'))
        self.assertEqual(para.evaluate('e => [getComputedStyle(e).fontSize, getComputedStyle(e).lineHeight]'), ['17px', '30.6px'])
        self.assertIn('Serif', p.locator('.fp-doc-main .doc-title').evaluate('e => getComputedStyle(e).fontFamily'))
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 1440)
        # The project column steps aside on document pages; the document's own left pane takes its place
        self.assertFalse(p.locator('#side').is_visible())

    def test_toolbar_has_four_icons_share_and_more(self):
        p = self.doc_page(self.DOC)
        tools = p.locator('.fp-doc-tools [data-tool]')
        self.assertEqual(tools.count(), 6)  # 置顶 未读 归档 打印 分享 ⋯
        self.assertEqual([tools.nth(i).get_attribute('data-tool') for i in range(6)], ['pin', 'unread', 'archive', 'print', 'share', 'more'])
        for i in range(6):
            self.assertTrue(tools.nth(i).is_visible())
            self.assertTrue(tools.nth(i).get_attribute('aria-label') or tools.nth(i).inner_text().strip(), 'every tool has a name')
        self.assertEqual(p.locator('[data-tool=share]').inner_text().strip(), 'Share')
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as unread'")
        p.locator('[data-tool=unread]').click()
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as read'")
        self.assertEqual(p.locator('[data-tool=unread] svg').count(), 1, 'the icon survives the label change')
        p.locator('[data-tool=more]').click()
        menu = p.locator('#doc-more')
        for name in ('Open original file', 'Download'):
            self.assertTrue(menu.get_by_role('link', name=name).is_visible(), name)
        menu.get_by_role('button', name='Publication details').click()
        self.assertTrue(p.locator('#detail-publication').is_visible())
        self.assertIn('Content type', p.locator('#detail-publication').inner_text())

    def test_toc_and_checklists_live_in_left_pane(self):
        p = self.doc_page(self.DOC)
        left = p.locator('.fp-doc-left')
        self.assertGreater(left.locator('.toc a').count(), 0)
        self.assertEqual(left.locator('.toc a').first.inner_text(), 'Conclusion')
        for name in ('Acceptance checklist', 'Create a handoff card'):
            self.assertTrue(left.get_by_role('link', name=name).is_visible(), name)
        # one version: "Compare versions" is shown but unavailable, with the reason
        compare = left.locator('[data-doc-compare]')
        self.assertTrue(compare.is_visible()); self.assertTrue(compare.is_disabled())
        self.assertIn('Only one version', left.inner_text())
        # the right pane is the conversation only: no Contents tab or Contents pane on desktop
        self.assertFalse(p.locator('#article-rail [data-article-mode=contents]').is_visible())
        self.assertFalse(p.locator('#article-contents-pane').is_visible())
        self.assertTrue(p.locator('#article-rail .article-messages').is_visible())

    def test_left_pane_versions_and_files(self):
        p = self.doc_page('/p/test/two-versions')
        left = p.locator('.fp-doc-left')
        rows = left.locator('.fp-doc-versions li')
        self.assertEqual(rows.count(), 2)
        self.assertEqual(left.locator('.fp-doc-versions [aria-current=page]').inner_text().split()[0], 'v2')
        self.assertTrue(left.get_by_role('link', name='Compare with v1').is_visible())
        p.goto(self.base + '/p/test/twenty-files')
        self.assertEqual(p.locator('.fp-doc-left .fp-doc-files li').count(), 20)
        self.assertEqual(p.locator('.fp-doc-left .fp-doc-files [aria-current=page]').count(), 1)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 1440)
        # the left pane collapses and remembers it
        p.locator('[data-doc-left-toggle]').click()
        self.assertFalse(p.locator('.fp-doc-left').is_visible())
        p.reload(); self.assertFalse(p.locator('.fp-doc-left').is_visible())
        p.locator('[data-doc-left-toggle]').click()
        self.assertTrue(p.locator('.fp-doc-left').is_visible())

    def test_comment_shows_underline_and_margin_note_when_rail_closed(self):
        self.add_comment('Three confirmed security issues need fixing first.', 'Fix these before the next release.')
        p = self.doc_page(self.DOC)
        mark = p.locator('.fp-doc-main mark.fp-annot')
        self.assertEqual(mark.count(), 1)
        self.assertTrue(mark.get_attribute('data-comment-id'))
        self.assertEqual(mark.evaluate('e => e.nextElementSibling && e.nextElementSibling.tagName + ":" + getComputedStyle(e.nextElementSibling, "::after").content'), 'SUP:"1"')
        self.assertIn('Fix these before the next release.', p.locator('.fp-doc-left').inner_text())
        note = p.locator('.fp-annot-note').first
        self.assertFalse(note.is_visible(), 'no room for margin notes while the conversation is open')
        p.locator('#article-rail [data-rail-toggle]').click()
        self.assertFalse(p.locator('#article-rail').is_visible())
        note.wait_for(state='visible')
        self.assertIn('Fix these before the next release.', note.inner_text())
        m, n, prose = mark.bounding_box(), note.bounding_box(), p.locator('.fp-doc-main .prose').bounding_box()
        self.assertGreaterEqual(n['x'], prose['x'] + prose['width'])
        self.assertLess(abs(n['y'] - m['y']), 40)
        # reopening the conversation from the toolbar hides the notes again
        ask = p.locator('.fp-doc-tools [data-article-open=conversation]')
        self.assertEqual(ask.inner_text().strip(), 'Ask Codex')
        ask.click()
        self.assertTrue(p.locator('#article-rail').is_visible())
        self.assertFalse(note.is_visible())

    def test_selection_toolbar_offers_comment_and_ask(self):
        p = self.doc_page(self.DOC)
        self.select_text(p, '.fp-doc-main .prose p')
        p.locator('.fp-sel-tools').wait_for()
        self.assertEqual(p.locator('.fp-sel-tools button').all_inner_texts(), ['Comment', 'Ask Codex'])
        p.locator('.fp-sel-tools button').nth(1).click()
        self.assertTrue(p.locator('.article-quote').is_visible())
        self.assertIn('This review only read the code', p.locator('.article-quote blockquote').inner_text())
        self.assertTrue(p.evaluate("document.activeElement.id === 'article-message'"))

    def test_rail_hidden_when_sessions_off(self):
        self.sessions(False)
        p = self.doc_page(self.DOC)
        self.assertFalse(p.locator('#article-rail').is_visible())
        self.assertTrue(p.locator('.fp-doc-left').is_visible())
        self.assertEqual(p.locator('.fp-doc-tools [data-article-open]').count(), 0)
        self.select_text(p, '.fp-doc-main .prose p')
        p.locator('.fp-sel-tools').wait_for()
        self.assertEqual(p.locator('.fp-sel-tools button').all_inner_texts(), ['Comment'])

    def conversation_doc(self, slug='doc-conversation'):
        """A document published from session_fixture's project folder, so its right pane shows that session."""
        project_dir = self.tmp / 'test'; project_dir.mkdir(exist_ok=True)
        self.publish(slug, '# Conversation document\n\nRead it here.\n\n## Part one\n\nMore text.', 'report', 'test')
        meta_file = self.home / 'data/test' / slug / 'meta.json'
        meta = json.loads(meta_file.read_text()); meta['versions'][-1]['cwd'] = str(project_dir); meta_file.write_text(json.dumps(meta))
        return '/p/test/' + slug

    def test_doc_conversation_messages_have_no_bordered_bubbles(self):
        self.session_fixture('doc-chat-111')
        p = self.doc_page(self.conversation_doc())
        p.locator('#article-rail .article-messages .session-message.assistant').first.wait_for()
        style = "e => { const s = getComputedStyle(e); return [s.borderTopWidth, s.backgroundColor]; }"
        agent = p.locator('#article-rail .session-message.assistant').first.evaluate(style)
        own = p.locator('#article-rail .session-message.user').first.evaluate(style)
        self.assertEqual(agent, ['0px', 'rgba(0, 0, 0, 0)'])
        self.assertEqual(own[0], '0px'); self.assertNotEqual(own[1], 'rgba(0, 0, 0, 0)')

    def test_reading_font_sheet_does_not_block_first_paint(self):
        with urllib.request.urlopen(self.base + self.DOC, timeout=5) as r:
            html = r.read().decode()
        head = html.split('</head>')[0]
        self.assertNotRegex(re.sub(r'<noscript>.*?</noscript>', '', head, flags=re.S), r'<link[^>]+rel="stylesheet"[^>]+noto-serif-sc\.css')
        self.assertRegex(head, r'<link[^>]+rel="preload"[^>]+as="style"[^>]+noto-serif-sc\.css')
        p = self.doc_page(self.DOC)
        p.wait_for_function("() => [...document.styleSheets].some(s => (s.href || '').includes('noto-serif-sc.css'))")

    # ---------- Task 9: document page on phones (top bar, bottom bar, sheets) ----------
    def phone_doc(self, route=None, width=390, height=844, theme='light'):
        return self.doc_page(route, width, height, theme)

    def test_phone_doc_first_screen_shows_first_sentence(self):
        p = self.phone_doc(self.DOC)
        first = p.locator('.fp-doc-main .prose p').first.bounding_box()
        self.assertLess(first['y'], 844 - 64)  # above the bottom bar
        # before the text: the large title and one line of meta, nothing else
        title, meta = p.locator('.fp-doc-main .doc-title').bounding_box(), p.locator('.fp-doc-main .doc-meta').bounding_box()
        self.assertLess(meta['height'], 30, 'one line of meta')
        self.assertLess(first['y'] - (meta['y'] + meta['height']), 48)
        self.assertFalse(p.locator('.doc-detail-controls').is_visible())
        bar = p.locator('.fp-doc-tools').bounding_box()
        self.assertLess(title['y'] - (bar['y'] + bar['height']), 48)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)

    def test_phone_top_bar_back_title_and_more(self):
        p = self.phone_doc(self.DOC)
        back = p.locator('.fp-doc-tools .fp-doc-back')
        self.assertTrue(back.is_visible()); self.assertEqual(back.get_attribute('href'), '/p/alpha')
        self.assertEqual(p.locator('.fp-doc-tools .fp-doc-crumbs span').inner_text(), 'Search report')
        self.assertFalse(p.locator('.fp-band').is_visible(), 'the document top bar takes the band’s place')
        more = p.locator('.fp-doc-tools [data-tool=more]')
        self.assertTrue(more.is_visible())
        for box in (back.bounding_box(), more.bounding_box()):
            self.assertGreaterEqual(round(box['height']), 40); self.assertGreaterEqual(round(box['width']), 40)
        self.assertLess(abs(back.bounding_box()['y'] - more.bounding_box()['y']), 2, 'back and ⋯ share the top bar')
        # the rest of the actions live in ⋯ (pin and share stay in the top bar: test_phone_top_bar_keeps_pin_and_share)
        for tool in ('unread', 'archive'):
            self.assertFalse(p.locator(f'[data-tool={tool}]').is_visible(), tool)
        more.click()
        for tool in ('unread', 'archive'):
            el = p.locator(f'[data-tool={tool}]')
            self.assertTrue(el.is_visible(), tool); self.assertGreaterEqual(round(el.bounding_box()['height']), 40)
        menu = p.locator('#doc-more')
        for name in ('Publication details', 'Open original file', 'Download'):
            self.assertTrue(menu.get_by_text(name, exact=False).first.is_visible(), name)
        box = p.locator('.fp-doc-acts').bounding_box()
        self.assertLessEqual(box['x'] + box['width'], 390); self.assertGreaterEqual(box['x'], 0)
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as unread'")  # opened = read
        p.locator('[data-tool=unread]').click()
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as read'")
        self.assertFalse(p.locator('[data-tool=archive]').is_visible(), 'choosing an action closes ⋯')
        # version history (and the file list) open from ⋯, under the meta line
        p.goto(self.base + '/p/test/two-versions')
        p.locator('[data-tool=more]').click()
        p.locator('#doc-more [data-detail-open=versions]').click()
        self.assertTrue(p.locator('#detail-versions').is_visible())
        self.assertEqual(p.locator('#detail-versions .on b').inner_text(), 'v2')
        p.locator('#doc-more').wait_for(state='hidden')  # the menu closes itself after a choice

    def test_phone_top_bar_keeps_pin_and_share(self):
        # spec 5.11 (controller ruling R20): pin and share stay one tap away on phones, between the title and ⋯
        p = self.phone_doc(self.DOC)
        self.assertTrue(p.evaluate('matchMedia("(pointer: coarse)").matches'), 'a touch phone')
        bar = p.locator('.fp-doc-tools').bounding_box()
        title = p.locator('.fp-doc-tools .fp-doc-crumbs').bounding_box()
        boxes = [p.locator(f'.fp-doc-tools [data-tool={tool}]').bounding_box() for tool in ('pin', 'share', 'more')]
        for tool, box in zip(('pin', 'share', 'more'), boxes):
            self.assertIsNotNone(box, tool)
            self.assertGreaterEqual(round(box['width']), 40, tool); self.assertGreaterEqual(round(box['height']), 40, tool)
            self.assertGreaterEqual(box['y'], bar['y'] - 1); self.assertLessEqual(box['y'] + box['height'], bar['y'] + bar['height'] + 1)
        self.assertLessEqual(title['x'] + title['width'], boxes[0]['x'] + 1, 'title, then pin')
        self.assertLess(boxes[0]['x'], boxes[1]['x']); self.assertLess(boxes[1]['x'], boxes[2]['x'])
        self.assertLessEqual(boxes[2]['x'] + boxes[2]['width'], 390)
        self.assertEqual(p.locator('[data-tool=pin]').count(), 1, 'the toolbar’s own button, not a copy')
        self.assertEqual(p.get_by_role('button', name='Share', exact=True).count(), 1)
        # one tap pins it, one more unpins it
        pin = p.locator('[data-tool=pin]')
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'item', 'id': 'alpha/search-report', 'pinned': False}))
        pin.tap()
        p.wait_for_function("() => document.querySelector('[data-tool=pin]').getAttribute('aria-pressed') === 'true'")
        self.assertEqual(pin.get_attribute('aria-label'), 'Unpin')
        self.assertFalse(p.locator('#doc-more').is_visible())
        pin.tap()
        p.wait_for_function("() => document.querySelector('[data-tool=pin]').getAttribute('aria-pressed') === 'false'")
        p.locator('[data-tool=share]').tap()
        p.locator('#share-owner-dialog').wait_for()

    def test_phone_top_bar_long_title_truncates(self):
        p = self.phone_doc('/p/%s/long-title-item' % LONG_PROJECT, 375, 667)
        crumbs = p.locator('.fp-doc-tools .fp-doc-crumbs')
        self.assertGreater(crumbs.evaluate('e => e.scrollWidth - e.clientWidth'), 0, 'the long title is cut short')
        self.assertEqual(crumbs.evaluate('e => getComputedStyle(e).textOverflow'), 'ellipsis')
        title, pin, back = crumbs.bounding_box(), p.locator('[data-tool=pin]').bounding_box(), p.locator('.fp-doc-back').bounding_box()
        self.assertGreater(title['width'], 120, 'room for the title')
        self.assertLessEqual(title['x'] + title['width'], pin['x'] + 1)
        self.assertGreaterEqual(title['x'], back['x'] + back['width'] - 1)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 375)

    def test_phone_doc_bar_replaces_tab_bar(self):
        p = self.phone_doc(self.DOC)
        self.assertFalse(p.locator('.fp-tabbar').is_visible())
        bar = p.locator('.fp-doc-bar')
        self.assertTrue(bar.is_visible())
        sheets = bar.locator('[data-sheet]')
        self.assertEqual([sheets.nth(i).get_attribute('data-sheet') for i in range(sheets.count())], ['toc', 'comments', 'agent'])
        box = bar.bounding_box()
        self.assertLessEqual(box['y'] + box['height'], 844)
        for i in range(3):
            b = sheets.nth(i).bounding_box()
            self.assertGreaterEqual(round(b['height']), 40); self.assertGreaterEqual(b['x'], 0); self.assertLessEqual(b['x'] + b['width'], 390)
            self.assertLessEqual(sheets.nth(i).evaluate('e => e.scrollWidth - e.clientWidth'), 0)
        css = (ROOT / 'static' / 'doc.css').read_text()
        self.assertRegex(css, r'\.fp-doc-bar[^}]*safe-area-inset-bottom')
        # the text never hides under the bar: the page leaves room for it at the end
        p.evaluate('scrollTo(0, document.documentElement.scrollHeight)')
        last = p.locator('.cm-panel').bounding_box()
        self.assertLessEqual(last['y'] + last['height'], box['y'] + 1)

    def test_phone_doc_bar_opens_sheets(self):
        self.add_comment('Three confirmed security issues need fixing first.', 'Fix these before the next release.')
        p = self.phone_doc(self.DOC)
        bar = p.locator('.fp-doc-bar')
        self.assertEqual(bar.locator('[data-sheet=comments] [data-doc-comments-n]').inner_text(), '1')
        # 目录: contents and a second tab with the acceptance checklist and handoff card
        bar.locator('[data-sheet=toc]').click()
        sheet = p.locator('.fp-sheet:visible')
        self.assertEqual(sheet.count(), 1)
        self.assertEqual(sheet.locator('.toc a').first.inner_text(), 'Conclusion')
        self.assertEqual(sheet.locator('[data-doc-seg]').all_inner_texts(), ['Contents', 'Checks and handoff'])
        sheet.locator('[data-doc-seg=review]').click()
        for name in ('Acceptance checklist', 'Create a handoff card'):
            self.assertTrue(sheet.get_by_role('link', name=name).is_visible(), name)
        self.assertFalse(sheet.locator('.toc').is_visible())
        p.keyboard.press('Escape')
        self.assertEqual(p.locator('.fp-sheet:visible').count(), 0)
        # 批注: the list, numbered like the marks in the text
        bar.locator('[data-sheet=comments]').click()
        sheet = p.locator('.fp-sheet:visible')
        self.assertIn('Fix these before the next release.', sheet.inner_text())
        sheet.locator('[data-comment-id]').first.click()
        self.assertEqual(p.locator('.fp-sheet:visible').count(), 0, 'choosing a comment closes the sheet')
        # 问 Agent: the publishing agent's conversation, the same #article-rail, as a sheet
        bar.locator('[data-sheet=agent]').click()
        p.wait_for_function("() => document.getElementById('article-rail').classList.contains('is-open')")
        if p.locator('.article-compose').is_hidden(): p.locator('[data-article-compose-toggle]').click()
        self.assertTrue(p.locator('.fp-sheet #article-message').is_visible())
        self.assertEqual(p.locator('#article-message').count(), 1, 'the conversation is not duplicated')
        rail = p.locator('#article-rail').bounding_box()
        self.assertLessEqual(rail['y'] + rail['height'], 844 + 1); self.assertGreaterEqual(rail['x'], 0)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)

    def test_phone_toc_sheet_sizes_to_its_list(self):
        # a short document: 目录 is as tall as its list, not as tall as the conversation sheet
        p = self.phone_doc(self.DOC)
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        p.wait_for_function("() => document.getElementById('article-rail').classList.contains('is-open')")
        p.wait_for_timeout(300)
        toc = p.locator('#article-rail').bounding_box()
        last = p.locator('#article-rail .toc a').last.bounding_box()
        self.assertLess(toc['height'], 844 * .6, 'no large empty area under three headings')
        self.assertLessEqual(last['y'] + last['height'], toc['y'] + toc['height'])
        self.assertLessEqual(toc['y'] + toc['height'], 844 + 1)
        # switching to the conversation in the same sheet gives it the tall sheet back
        p.locator('#article-rail [data-article-agent=codex]').click()
        p.wait_for_timeout(300)
        self.assertGreater(p.locator('#article-rail').bounding_box()['height'], 844 * .8)
        # and back to the contents tab inside the open sheet: the height stays, so the tab row does not jump under the finger
        tabs = p.locator('#article-rail .article-modes').bounding_box()
        p.locator('#article-rail [data-article-mode=contents]').click(); p.wait_for_timeout(300)
        self.assertAlmostEqual(p.locator('#article-rail .article-modes').bounding_box()['y'], tabs['y'], delta=1)
        # closed and opened again from 目录: fitted again
        p.keyboard.press('Escape'); p.wait_for_timeout(300)
        p.locator('.fp-doc-bar [data-sheet=toc]').click(); p.wait_for_timeout(300)
        self.assertLess(p.locator('#article-rail').bounding_box()['height'], 844 * .6)

    def test_phone_comment_mark_opens_comments_sheet(self):
        cid = self.add_comment('Three confirmed security issues need fixing first.', 'Fix these before the next release.')
        p = self.phone_doc(self.DOC)
        mark = p.locator('.fp-doc-main mark.fp-annot')
        self.assertEqual(mark.evaluate('e => getComputedStyle(e).textDecorationLine'), 'underline')
        self.assertFalse(p.locator('.fp-annot-note').first.is_visible(), 'no margin notes on a phone')
        mark.click()
        sheet = p.locator('.fp-sheet:visible')
        self.assertEqual(sheet.count(), 1)
        self.assertEqual(sheet.locator('[data-comment-id="%s"]' % cid).count(), 1)

    def test_phone_composer_not_hidden_by_keyboard_bar(self):
        p = self.phone_doc(self.DOC)
        p.locator('.fp-doc-bar [data-sheet=agent]').click()
        if p.locator('.article-compose').is_hidden(): p.locator('[data-article-compose-toggle]').click()
        p.locator('#article-message').focus()
        # iPhone keyboard: the visual viewport shrinks while the layout viewport stays 844px tall
        p.evaluate("""() => { const vv = visualViewport, h = innerHeight - 336;
          Object.defineProperty(vv, 'height', { configurable: true, get: () => h });
          vv.dispatchEvent(new Event('resize')); }""")
        p.wait_for_timeout(100)
        bottom = p.locator('#article-message').evaluate('e => e.getBoundingClientRect().bottom')
        visible = p.evaluate('visualViewport.offsetTop + visualViewport.height')
        self.assertLessEqual(bottom, visible)
        self.assertGreater(bottom, 0)
        hit = p.locator('#article-message').evaluate("e => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e; }")
        self.assertTrue(hit, 'nothing covers the composer')
        rail = p.locator('#article-rail').bounding_box()
        self.assertGreaterEqual(rail['y'], 0, 'the sheet stays on screen')

    def test_phone_multi_file_tabs_scroll_horizontally(self):
        p = self.phone_doc('/p/test/twenty-files')
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)
        tabs = p.locator('.fp-doc-main .tabs')
        self.assertGreater(tabs.evaluate('e => e.scrollWidth - e.clientWidth'), 100)
        self.assertIn(tabs.evaluate('e => getComputedStyle(e).overflowX'), ('auto', 'scroll'))
        tabs.evaluate('e => { e.scrollLeft = 200; }')
        self.assertGreater(tabs.evaluate('e => e.scrollLeft'), 100)
        # the strip sits right under the meta line
        meta = p.locator('.fp-doc-main .doc-meta').bounding_box()
        self.assertLess(tabs.bounding_box()['y'] - (meta['y'] + meta['height']), 48)
        # touch targets: each file tab and both arrows are at least 40px
        for tab in p.locator('.fp-doc-main .tabs .tab').all()[:3]:
            self.assertGreaterEqual(round(tab.bounding_box()['height']), 40)
        steps = p.locator('.fp-doc-main .file-nav-step')
        self.assertEqual(steps.count(), 2)
        for step in steps.all():
            box = step.bounding_box()
            self.assertGreaterEqual(round(box['height']), 40); self.assertGreaterEqual(round(box['width']), 40)

    def test_phone_back_returns_where_you_came_from(self):
        # controller ruling R21: from home (or Needs you) the top bar's back goes back there; opened directly, to the project
        p = self.phone_doc('/')
        p.locator('.fp-board-link[href="/p/alpha/search-report"]').first.tap()
        p.wait_for_url('**/p/alpha/search-report')
        back = p.locator('.fp-doc-tools .fp-doc-back')
        self.assertEqual(back.get_attribute('href'), '/p/alpha', 'without script the link still goes to the project')
        back.tap()
        p.wait_for_url(self.base + '/')
        # a reload of the document keeps where it came from
        p.locator('.fp-board-link[href="/p/alpha/search-report"]').first.tap()
        p.wait_for_url('**/p/alpha/search-report')
        p.reload(); p.locator('.fp-doc-tools .fp-doc-back').tap()
        p.wait_for_url(self.base + '/')
        # from the Needs you page
        p.goto(self.base + '/needs')
        p.locator('li[data-kind=approval] a.fp-needs-link[href^="/p/test/approval-item"]').first.tap()
        p.wait_for_url('**/p/test/approval-item*')
        p.locator('.fp-doc-tools .fp-doc-back').tap()
        p.wait_for_url(self.base + '/needs')
        # another file of the same document keeps where it came from (twenty-files has 20 tabs)
        p.goto(self.base + '/')
        p.locator('.fp-board-link[href="/p/test/twenty-files"]').first.tap()
        p.wait_for_url('**/p/test/twenty-files')
        p.locator('.fp-doc-main .tabs a').nth(1).tap()
        p.wait_for_url('**/p/test/twenty-files?*')
        p.locator('.fp-doc-tools .fp-doc-back').tap()
        p.wait_for_url(self.base + '/')
        # …and keeps it when that other file is reloaded
        p.locator('.fp-board-link[href="/p/test/twenty-files"]').first.tap()
        p.wait_for_url('**/p/test/twenty-files')
        p.locator('.fp-doc-main .tabs a').nth(2).tap()
        p.wait_for_url('**/p/test/twenty-files?*')
        p.reload(); p.locator('.fp-doc-tools .fp-doc-back').tap()
        p.wait_for_url(self.base + '/')
        # typed or bookmarked in the same tab after a workbench page: not an in-app arrival, so back goes to the project
        p.goto(self.base + '/')
        p.goto(self.base + self.DOC)
        p.locator('.fp-doc-tools .fp-doc-back').tap()
        p.wait_for_url(self.base + '/p/alpha')
        # opened directly in a new tab: back goes to the project page
        q = self.phone_doc(self.DOC)
        q.locator('.fp-doc-tools .fp-doc-back').tap()
        q.wait_for_url(self.base + '/p/alpha')
        # a stored origin that is not a path on this workbench is ignored ("/\\host" parses as another host)
        q.goto(self.base + self.DOC)
        q.evaluate("() => sessionStorage.setItem('mydash.nav.click', JSON.stringify({ from: '/\\\\example.com/x', to: location.pathname, at: Date.now() }))")
        q.reload(); q.locator('.fp-doc-tools .fp-doc-back').tap()
        q.wait_for_url(self.base + '/p/alpha')

    def test_phone_doc_without_sessions_has_no_ask(self):
        self.sessions(False)
        p = self.phone_doc(self.DOC)
        sheets = p.locator('.fp-doc-bar [data-sheet]')
        self.assertEqual([sheets.nth(i).get_attribute('data-sheet') for i in range(sheets.count())], ['toc', 'comments'])
        self.assertEqual(p.locator('#article-rail').count(), 0)
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        sheet = p.locator('.fp-sheet:visible')
        self.assertEqual(sheet.locator('.toc a').first.inner_text(), 'Conclusion')
        sheet.locator('[data-doc-seg=review]').click()
        self.assertTrue(sheet.get_by_role('link', name='Acceptance checklist').is_visible())

    def test_phone_doc_dark_and_short_screen(self):
        p = self.phone_doc(self.DOC, 375, 667, theme='dark')
        first = p.locator('.fp-doc-main .prose p').first.bounding_box()
        self.assertLess(first['y'], 667 - 64)
        bg = lambda sel: p.locator(sel).evaluate('e => getComputedStyle(e).backgroundColor')
        self.assertNotEqual(bg('.fp-doc-bar'), 'rgba(0, 0, 0, 0)')
        self.assertNotEqual(bg('.fp-doc-bar'), 'rgb(255, 255, 255)')
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        rail = p.locator('#article-rail').bounding_box()
        self.assertGreaterEqual(rail['y'], 0); self.assertLessEqual(rail['y'] + rail['height'], 667 + 1)

    # ---------- Task 10: remaining pages adopt the shell and the components (spec 4.1, 5.7) ----------
    CONTRAST_JS = """(el) => {
      const parse = s => { const n = (s.match(/[\\d.]+/g) || []).map(Number); const srgb = s.startsWith('color(');
        const rgb = n.slice(0, 3).map(v => srgb ? v * 255 : v); return { rgb, a: n.length > 3 ? n[3] : 1 }; };
      const lum = ([r, g, b]) => { const f = c => (c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      let node = el, bg = null;
      while (node) { const c = parse(getComputedStyle(node).backgroundColor); if (c.a > 0.5) { bg = c.rgb; break; } node = node.parentElement; }
      bg = bg || parse(getComputedStyle(document.documentElement).backgroundColor).rgb;
      const [hi, lo] = [lum(parse(getComputedStyle(el).color).rgb), lum(bg)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    }"""

    def test_forms_use_rows_not_cards(self):
        pid = self.add_prompt('test', 'question')
        for path in ['/p/test/approval-item', '/prompts/' + pid, '/settings']:
            p = self.page(1440, 900); p.goto(self.base + path, wait_until='domcontentloaded')
            self.assertEqual(p.locator('.ap-q .ap-q, .card .card, .sheet .sheet').count(), 0, path)
            # Options are rows split by hairlines: no box around a question, none around an option
            boxes = p.locator('.ap-q, .ap-opt, .set-sec, .pr-sheet').evaluate_all(
                "es => es.filter(e => { const s = getComputedStyle(e); return parseFloat(s.borderLeftWidth) > 0 || s.boxShadow !== 'none'; }).map(e => e.className)")
            self.assertEqual(boxes, [], path)
            opts = p.locator('.ap-opt')
            if opts.count() > 1:
                lines = opts.evaluate_all("es => es.slice(1).map(e => parseFloat(getComputedStyle(e).borderTopWidth))")
                self.assertTrue(all(w == 1 for w in lines), (path, lines))
                opts.first.click()
                tint = p.evaluate("(() => { const d = document.createElement('i'); d.style.background = 'var(--fp-signal-tint)'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; })()")
                self.assertEqual(opts.first.evaluate('e => getComputedStyle(e).backgroundColor'), tint, path)

    def test_required_mark_and_error_sit_under_the_question(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/approval-item', wait_until='domcontentloaded')
        q = p.locator('.ap-q').first
        self.assertEqual(q.locator('legend .ap-req').count(), 1)
        p.locator('.ap-send').click()
        err = q.locator(':scope > .ap-field-error')
        err.wait_for()
        order = q.evaluate("q => [...q.children].map(e => e.tagName === 'LEGEND' ? 'legend' : e.classList.contains('ap-field-error') ? 'error' : e.classList.contains('ap-body') ? 'body' : 'other')")
        self.assertLess(order.index('legend'), order.index('error'))
        self.assertLess(order.index('error'), order.index('body'))
        danger = p.evaluate("(() => { const d = document.createElement('i'); d.style.color = 'var(--fp-danger)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()")
        self.assertEqual(err.evaluate('e => getComputedStyle(e).color'), danger)
        self.assertEqual(q.locator('legend .ap-req').evaluate('e => getComputedStyle(e).color'), danger)

    def test_compare_page_uses_shell(self):
        p = self.page(1440, 900); p.goto(self.base + self.compare_href, wait_until='domcontentloaded')
        self.assertEqual(p.locator('.fp-rail').count(), 1)
        self.assertEqual(p.locator('.sheet .sheet, .card .card').count(), 0)
        self.assertEqual(p.locator('.diff').evaluate('e => parseFloat(getComputedStyle(e).borderLeftWidth)'), 0)
        for path in ['/workflow/test/decisions', '/workflow/test/templates', '/nope-' + str(random.randrange(10**6))]:
            p.goto(self.base + path, wait_until='domcontentloaded')
            self.assertEqual(p.locator('.fp-rail').count(), 1, path)
        self.assertEqual(p.locator('main .fp-empty').count(), 1)

    def test_agent_names_are_not_coloured_text(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        colours = set(p.locator('.fp-board-row .fp-col-source').evaluate_all('es => es.map(e => getComputedStyle(e).color)'))
        self.assertEqual(len(colours), 1)
        text, icon = {}, {}
        for agent, path in [('claude', '/p/alpha/alpha-plan'), ('codex', '/p/alpha/alpha-report')]:
            p.goto(self.base + path, wait_until='domcontentloaded')
            tag = p.locator('.doc-meta .agent').first
            text[agent] = tag.evaluate('e => getComputedStyle(e).color')
            icon[agent] = tag.locator('.ic').evaluate('e => getComputedStyle(e).color')
        ink = p.evaluate("(() => getComputedStyle(document.querySelector('.doc-meta')).color)()")
        self.assertEqual(text['claude'], text['codex'])
        self.assertIn(text['claude'], {ink, p.evaluate("(() => { const d = document.createElement('i'); d.style.color = 'var(--fp-ink-2)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()")})
        self.assertNotEqual(icon['claude'], icon['codex'])

    # ---------- Task 12: links are ink with an underline, never signal orange (spec 4.1, R22) ----------
    SIGNAL_LINKS_JS = """() => {
      const probe = v => { const d = document.createElement('i'); d.style.color = 'var(' + v + ')'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
      const signal = new Set(['--fp-signal', '--fp-signal-ink', '--fp-signal-fill'].map(probe));
      // allowed: the current selection, and the needs-you band's own "All N items"
      const allowed = a => a.matches('[aria-current], .on, .act, .fp-needs-all, .fp-btn, [role=tab], .fp-tabs a, .toc a.on') || a.closest('.fp-rail, .fp-tabbar, .fp-band, nav');
      return [...document.querySelectorAll('main a[href], #main a[href]')].filter(a => a.offsetParent && !allowed(a) && signal.has(getComputedStyle(a).color))
        .map(a => a.className + ' ' + a.textContent.trim().slice(0, 40));
    }"""

    def test_links_are_ink_not_signal_orange(self):
        self.publish('link-sample', '# Links\n\nSee [the changelog](https://example.com/changelog) and [the plan](/p/alpha/alpha-plan).', 'report', 'alpha')
        for theme in ('light', 'dark'):
            p = self.page(1440, 900, theme)
            for path in ['/', '/needs', '/p/test', '/p/alpha/link-sample', '/settings?section=updates', '/prompts/' + self.plan_id]:
                p.goto(self.base + path, wait_until='domcontentloaded')
                self.assertEqual(p.evaluate(self.SIGNAL_LINKS_JS), [], path + ' ' + theme)
            # in-place plan: "View the full plan" is a link, so ink and underlined
            p.goto(self.base + '/needs'); p.locator('.fp-needs-item[data-prompt-kind=plan] [data-expand]').first.click()
            full = p.locator('.fp-plan-full a').first
            self.assertEqual(p.evaluate(self.SIGNAL_LINKS_JS), [], 'needs with the plan open ' + theme)
            self.assertIn('underline', full.evaluate('e => getComputedStyle(e).textDecorationLine'))
            # a link in the reading column: the text colour, with a rule under it
            p.goto(self.base + '/p/alpha/link-sample')
            link = p.locator('.fp-doc-main .prose a').first
            self.assertEqual(link.evaluate('e => getComputedStyle(e).color'), p.locator('.fp-doc-main .prose p').first.evaluate('e => getComputedStyle(e).color'))
            self.assertNotEqual(link.evaluate('e => getComputedStyle(e).borderBottomStyle'), 'none')

    def test_body_only_search_shows_the_text_hits_alone(self):
        # words only in a document's text: the "mentioned in the text" group, without an empty board saying nothing matches
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.locator('#q').fill('sea-stone')
        p.locator('.ft-results a').first.wait_for()
        self.assertFalse(p.locator('.no-match').is_visible())
        self.assertFalse(p.locator('[data-section="arrivals"] .fp-arrivals').is_visible())
        self.assertIn('Search report', p.locator('.ft-results').inner_text())
        p.locator('#q').fill('')
        p.wait_for_function("() => !document.querySelector('.ft-results')")
        self.assertTrue(p.locator('[data-section="arrivals"] .fp-arrivals').is_visible())

    def test_no_category_colours_remain(self):
        css = (ROOT / 'static/app.css').read_text()
        self.assertNotRegex(css, r'--cat-(plan|report|approval|todo):\s*#')
        for f in (ROOT / 'static').glob('*.css'):
            self.assertFalse('--cat-' in f.read_text(), f.name)
        p = self.page(1440, 900)
        for path in ['/p/test', '/prompts/' + self.question_id]:
            p.goto(self.base + path, wait_until='domcontentloaded')
            self.assertEqual(p.locator('.av[style]').count(), 0, path)
            bgs = set(p.locator('.av').evaluate_all('es => es.map(e => getComputedStyle(e).backgroundColor)'))
            self.assertLessEqual(bgs, {'rgba(0, 0, 0, 0)'}, path)

    def test_lan_pairing_page_readable_in_dark(self):
        for theme in ('dark', 'light'):
            p = self.page(390, 844, theme=theme)
            p.goto(self.base + '/pair', wait_until='domcontentloaded')
            self.assertEqual(p.evaluate('document.documentElement.dataset.theme'), theme)
            for sel in ['#lan-pair p', '.pair-code', '#pair-cancel', 'h1']:
                ratio = p.locator(sel).first.evaluate(self.CONTRAST_JS)
                self.assertGreaterEqual(ratio, 4.5, (theme, sel, ratio))
            self.assertGreaterEqual(p.locator('#pair-cancel').bounding_box()['height'], 40)
            self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)

    OVERFLOW_JS = """() => [...document.querySelectorAll('main *, .login *')].filter(e => {
      const r = e.getBoundingClientRect(); if (!r.width || !r.height || r.right <= innerWidth + 1) return false;
      for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o !== 'visible') return false; }
      return getComputedStyle(e).visibility !== 'hidden';
    }).map(e => e.tagName + '.' + [...e.classList].join('.') + ' ' + Math.round(e.getBoundingClientRect().right))"""

    def test_remaining_pages_fit_narrow_phones(self):
        """Settings, prompts, workflow pages, the sign-in pages and the 404 never scroll sideways at 320px (long labels wrap)."""
        paths = ['/settings?section=' + s for s in ('general', 'access', 'sessions', 'notifications', 'updates')] + [
            '/prompts/' + self.plan_id, '/p/test/approval-item', '/p/test/todo-one', self.compare_href, '/workflow/test/decisions',
            '/workflow/test/templates?new=1', '/workflow/test/handoff?slug=two-versions&v=2', '/pair', '/no-such-page']
        for theme in ('light', 'dark'):
            p = self.page(320, 700, theme=theme)
            for path in paths:
                p.goto(self.base + path, wait_until='domcontentloaded')
                self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 320, (theme, path))
                # body clips sideways overflow, so also look for anything visible that runs past the right edge
                wide = p.evaluate(self.OVERFLOW_JS)
                self.assertEqual(wide, [], (theme, path))

    # ---------- final review fixes ----------
    @staticmethod
    def on_white(css):
        """WCAG contrast of a computed CSS colour against white paper, and the colour's alpha."""
        n = [float(x) for x in re.findall(r'[\d.]+', css)]
        rgb = [v * 255 for v in n[:3]] if css.startswith('color(') else n[:3]
        lum = lambda c: (c / 255) / 12.92 if c / 255 <= 0.03928 else ((c / 255 + 0.055) / 1.055) ** 2.4
        L = 0.2126 * lum(rgb[0]) + 0.7152 * lum(rgb[1]) + 0.0722 * lum(rgb[2])
        return 1.05 / (L + 0.05), (n[3] if len(n) > 3 else 1)

    PRINT_COLOURS_JS = """(sels) => sels.map(sel => { const e = document.querySelector(sel); if (!e) return [sel, null, null];
      const s = getComputedStyle(e); return [sel, s.color, s.backgroundColor]; })"""

    def test_dark_mode_prints_dark_ink_on_white(self):
        """Printing from dark mode uses the light tokens (ds.css @media print): reading text and table headers are dark ink on white."""
        p = self.doc_page(self.DOC, theme='dark')
        self.assertEqual(p.evaluate('document.documentElement.dataset.theme'), 'dark')
        p.emulate_media(media='print')
        sels = ['.fp-doc-main .doc-title', '.fp-doc-main .prose p', '.fp-doc-main .prose li', '.fp-doc-main .prose h2', '.fp-doc-main .prose th', '.fp-doc-main .prose td']
        for sel, color, bg in p.evaluate(self.PRINT_COLOURS_JS, sels):
            self.assertIsNotNone(color, sel)
            self.assertGreaterEqual(self.on_white(color)[0], 4.5, (sel, color))
            ratio, alpha = self.on_white(bg)
            self.assertTrue(alpha < .1 or ratio < 1.25, ('a printed background stays light', sel, bg))
        self.assertLess(self.on_white(p.evaluate('getComputedStyle(document.body).backgroundColor'))[0], 1.05)

    def test_response_event_updates_the_needs_count_on_a_document_page(self):
        """A new prompt arrives as the `response` SSE event: the rail badge, the tab-bar badge and the tab title follow without a reload."""
        p = self.doc_page()
        p.add_init_script("""(() => { const ES = window.EventSource; if (!ES) return;
          window.EventSource = class extends ES { constructor(...a) { super(...a); this.addEventListener('open', () => { window.__esOpen = true; }); } }; })()""")
        p.goto(self.base + self.DOC)
        p.wait_for_function('window.__esOpen === true')
        p.evaluate('window.__samePage = 1')
        n = self.needs_count()
        rail = p.locator('.fp-rail [data-nav=needs] [data-needs-badge]')
        expect(rail).to_have_text(str(n))
        pid = self.add_prompt('alpha', 'question')
        done = []
        self.addCleanup(lambda: done or self.post('/api/prompts/' + pid + '/cancel', {}))
        expect(rail).to_have_text(str(n + 1), timeout=5000)
        self.assertEqual(p.locator('[data-needs-badge]').all_text_contents(), [str(n + 1)] * p.locator('[data-needs-badge]').count())
        expect(p).to_have_title(re.compile(r'^\(%d\) ' % (n + 1)))
        self.post('/api/prompts/' + pid + '/cancel', {}); done.append(1)
        expect(rail).to_have_text(str(n), timeout=5000)
        expect(p).to_have_title(re.compile(r'^\(%d\) ' % n))
        self.assertEqual(p.evaluate('window.__samePage'), 1, 'the page was not reloaded')

    def test_prompt_actions_sit_on_the_keyboard_while_typing(self):
        """Phones: with a field focused the tab bar steps aside, so the sticky action bar comes down to the bottom edge, and sits right
        on top of the iPhone keyboard (the visual viewport shrinks, the layout viewport does not)."""
        body = {'tool': 'cli', 'kind': 'question', 'project': 'alpha',
                'payload': {'questions': [{'question': 'Which of these routes?', 'options': ['Route ' + str(i) for i in range(12)]}]}}
        pid = self.post('/api/prompts', body)['id']
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(390, 844); p.goto(self.base + '/prompts/' + pid)
        acts = p.locator('.pr-page .pr-acts')
        p.locator('.pr-q .ap-other-text').focus()
        p.evaluate('window.scrollTo(0, 0)')
        self.assertGreaterEqual(p.locator('.fp-tabbar').evaluate('e => e.getBoundingClientRect().top'), 844, 'the tab bar stepped aside')
        def check(what):
            bottom = acts.evaluate('e => e.getBoundingClientRect().bottom')
            visible = p.evaluate('visualViewport.offsetTop + visualViewport.height')
            self.assertLessEqual(bottom, visible + 1, (what, 'the bar stays in view', bottom, visible))
            self.assertGreaterEqual(bottom, visible - 1, (what, 'no gap where the tab bar was', bottom, visible))
            go = p.locator('.pr-acts .pr-go')
            self.assertTrue(go.evaluate("e => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e; }"), what)
        check('no keyboard')
        # iPhone keyboard: the visual viewport shrinks by 336px while the layout viewport stays 844px tall
        p.evaluate("""() => { const vv = visualViewport, h = innerHeight - 336;
          Object.defineProperty(vv, 'height', { configurable: true, get: () => h });
          vv.dispatchEvent(new Event('resize')); }""")
        p.wait_for_timeout(100)
        check('keyboard up')
        self.assertTrue(p.locator('.pr-q .ap-other-text').evaluate('e => e === document.activeElement'))

    def test_manifest_colours_match_the_page(self):
        with urllib.request.urlopen(self.base + '/manifest.webmanifest', timeout=5) as r:
            manifest = json.load(r)
        with urllib.request.urlopen(self.base + '/', timeout=5) as r:
            html = r.read().decode()
        theme = re.search(r'<meta name="theme-color" content="([^"]+)">', html).group(1)
        ground = re.search(r'--fp-ground:\s*(#[0-9A-Fa-f]{6})', (ROOT / 'static/ds.css').read_text()).group(1)
        self.assertEqual(manifest['theme_color'].lower(), theme.lower())
        self.assertEqual(manifest['background_color'].lower(), ground.lower())

    def test_fixtures_exist(self):
        self.assertTrue(self.compare_href)
        self.assertEqual(self.prompt_status(self.question_id), 'pending')
        self.assertEqual(self.prompt_status(self.plan_id), 'pending')
        self.assertEqual(urllib.request.urlopen(self.base_empty + '/', timeout=5).status, 200)


if __name__ == '__main__':
    unittest.main()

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
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
LONG_PROJECT = 'foliopier-personal-cloud-pilot'
LONG_TITLE = '社区图书馆借阅助手｜四项功能改进与实施计划'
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
        cls.publish_many('twenty-files', 20)
        for v in (1, 2):
            cls.publish('two-versions', '# Two versions\n\nRevision ' + str(v) + '\n\n' + 'Line.\n' * v, 'report', 'test')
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

    def test_fixtures_exist(self):
        self.assertTrue(self.compare_href)
        self.assertEqual(self.prompt_status(self.question_id), 'pending')
        self.assertEqual(self.prompt_status(self.plan_id), 'pending')
        self.assertEqual(urllib.request.urlopen(self.base_empty + '/', timeout=5).status, 200)


if __name__ == '__main__':
    unittest.main()

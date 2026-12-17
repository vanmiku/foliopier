"""Browser regressions, isolated data and server; requires Python Playwright + Chromium.
Run: python test/ui-review.py (screenshots: MYDASH_UI_SHOTS=/tmp/mydash-ui-shots).
No changes to an existing installation; no external notification services used.
"""
import json
import re
import random
import zipfile
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from playwright.sync_api import sync_playwright

import fake_agy

ROOT = Path(__file__).resolve().parent.parent


class ReviewUI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix='mydash-review-ui-'))
        cls.home = cls.tmp / 'home'
        cls.home.mkdir()
        # Avoid ephemeral client ports while publishing fixtures before the server starts.
        while True:
            port = random.randrange(20000, 40000)
            with socket.socket() as a, socket.socket() as b:
                try:
                    a.bind(('127.0.0.1', port))
                    b.bind(('127.0.0.1', port + 1))
                    break
                except OSError:
                    continue
        cls.base = 'http://127.0.0.1:' + str(port)
        cls.env = {**os.environ, 'MYDASH_HOME': str(cls.home), 'MYDASH_LANG': 'en',
                   'MYDASH_CODEX_HOME': str(cls.tmp / 'codex'), 'MYDASH_CLAUDE_HOME': str(cls.tmp / 'claude'),
                   'MYDASH_ANTIGRAVITY_HOME': str(cls.tmp / 'antigravity-config'), 'MYDASH_ANTIGRAVITY_DATA': str(cls.tmp / 'antigravity-data'),
                   # never the computer's real Tailscale: when this is set, only this (missing) path is used
                   'MYDASH_TAILSCALE_CLI': str(cls.tmp / 'no-tailscale')}
        for key in ['MYDASH_DATA', 'MYDASH_PORT', 'MYDASH_CONTENT_PORT', 'MYDASH_BASE_URL', 'MYDASH_REMOTE',
                    'MYDASH_TOKEN', 'MYDASH_PROMPT_MODE', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'MYDASH_PROJECT']:
            cls.env.pop(key, None)
        (cls.home / 'config.json').write_text(json.dumps({'port': port, 'contentPort': port + 1,
            'baseUrl': cls.base, 'lang': 'en', 'access': 'local', 'update': {'mode': 'off'},
            'prompts': {'pushDelay': -1}}))
        cls.publish('search-report', '# Search report\n\n' + 'Opening context. ' * 40 + '\n\nsea-stone', 'report', 'alpha')
        cls.publish('search-plan', '# Search plan\n\n' + 'Opening context. ' * 40 + '\n\nsea-stone', 'plan', 'beta', agent='claude')
        cls.log = open(cls.tmp / 'server.log', 'w')
        cls.server = subprocess.Popen(['node', str(ROOT / 'server.mjs')], env=cls.env, stdout=cls.log, stderr=cls.log)
        cls.addClassCleanup(cls.cleanup)
        for _ in range(100):
            try:
                urllib.request.urlopen(cls.base + '/healthz', timeout=.3).close()
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError((cls.tmp / 'server.log').read_text())
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True)

    @classmethod
    def cleanup(cls):
        if hasattr(cls, 'browser'): cls.browser.close()
        if hasattr(cls, 'pw'): cls.pw.stop()
        cls.server.terminate()
        try: cls.server.wait(timeout=10)
        except subprocess.TimeoutExpired: cls.server.kill(); cls.server.wait(timeout=5)
        cls.log.close()
        shutil.rmtree(cls.tmp)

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
    def post(cls, path, data):
        req = urllib.request.Request(cls.base + path, data=json.dumps(data).encode(),
            headers={'Content-Type': 'application/json', 'X-Mydash': '1'})
        return json.load(urllib.request.urlopen(req, timeout=5))

    @classmethod
    def get_json(cls, path):
        return json.load(urllib.request.urlopen(cls.base + path, timeout=5))

    def setUp(self):
        self.context = self.browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, reduced_motion='reduce')
        self.context.add_init_script("localStorage.setItem('mydash.theme', 'light');localStorage.setItem('mydash.feature.agent-conversations.v1','seen')")
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.errors, [])

    def go(self, route):
        self.page.goto(self.base + route, wait_until='domcontentloaded')
        self.page.wait_for_function('() => !!window.mydashSetThemeMode')
        try: self.page.wait_for_load_state('networkidle', timeout=1000)
        except Exception: pass  # The EventSource can remain open.
        self.page.evaluate('document.fonts.ready')

    def test_markdown_comment_reviews_close_the_loop_across_versions(self):
        from urllib.parse import urlsplit
        slug = 'markdown-review-loop'
        self.publish(slug, '# Metrics\n\nSample denominator.\n')
        item = 'test/' + slug
        file = slug + '.md'
        one = self.post('/api/comment', {'id': item, 'v': 1, 'file': file, 'text': 'Explain the denominator.', 'quote': 'Sample denominator.'})['comments'][0]
        two = self.post('/api/comment', {'id': item, 'v': 1, 'file': file, 'text': 'Add the data source.'})['comments'][1]
        self.publish(slug, '# Metrics\n\nDenominator is active accounts.\n')
        self.go('/needs?project=test&kind=comment-review')
        out = self.cli('feedback', 'request-review', item, '--version', '2', one['id'], two['id'], '--json')
        path = lambda url: urlsplit(url).path + '?' + urlsplit(url).query
        waiting = self.page.get_by_role('region', name='Needs you')
        waiting.get_by_role('link', name='2 comments to review', exact=False).click()
        stale = self.context.new_page()
        stale.goto(out['url'])
        one_card = self.page.locator('[data-comment-review]').filter(has_text='Explain the denominator.')
        two_card = self.page.locator('[data-comment-review]').filter(has_text='Add the data source.')
        one_card.get_by_role('link', name='View changes').click()
        self.page.locator('#review-quote').wait_for()
        self.assertIn('Sample denominator.', self.page.locator('#review-quote').inner_text())
        one_card.get_by_role('button', name='Confirm', exact=True).click()
        one_card.get_by_text('Confirmed', exact=True).wait_for()
        stale_card = stale.locator('[data-comment-review]').filter(has_text='Explain the denominator.')
        stale_card.get_by_text('Still needs changes', exact=True).click()
        stale_card.get_by_role('button', name='Return for changes', exact=True).click()
        stale_card.get_by_text('Confirmed', exact=True).wait_for()
        stale.close()
        two_card.get_by_text('Still needs changes', exact=True).click()
        two_card.get_by_label('Reason (optional)').fill('Link the source CSV.')
        two_card.get_by_role('button', name='Return for changes', exact=True).click()
        two_card.get_by_text('Link the source CSV.', exact=True).wait_for()
        self.assertEqual([c['id'] for c in self.cli('feedback', item, '--json')['open']], [two['id']])

        self.publish(slug, '# Metrics\n\nDenominator is active accounts. Source linked.\n')
        new = self.cli('feedback', 'request-review', item, '--version', '3', two['id'], '--json')
        self.go(path(new['url']))
        self.page.get_by_role('link', name='Review v2').click()
        two_card.get_by_text('Link the source CSV.', exact=True).wait_for()
        self.assertEqual(self.page.locator('[data-comment-review] button').count(), 0)

        old_link = two_card.get_by_role('link', name='Open reviewed v2').get_attribute('href')
        self.cli('rm', item, '--version', '2')
        self.assertEqual(self.page.request.get(self.base + old_link).status, 404)
        self.go(path(out['url']))
        self.page.get_by_text('The review version is unavailable.', exact=True).first.wait_for()
        self.assertEqual(self.page.locator('[data-comment-review] button').count(), 0)
        self.go(path(new['url']))
        two_card.get_by_role('button', name='Confirm', exact=True).click()
        two_card.get_by_text('Confirmed', exact=True).wait_for()

    def test_markdown_review_notification_is_once_per_batch_and_failure_keeps_it_actionable(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from queue import Empty, Queue
        from threading import Thread

        project, slug = 'review-notify-test', 'review-batch'
        self.publish(slug, '# Review batch\n\nBefore.', project=project)
        item = f'{project}/{slug}'
        comments = self.post('/api/comment', {'id': item, 'v': 1, 'file': slug + '.md', 'text': 'Private note for this review.'})['comments']
        self.publish(slug, '# Review batch\n\nAfter.', project=project)
        notifications = Queue()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if 'Comment review · ' in body.get('text', ''):
                    notifications.put(body['text'])
                self.send_response(503)
                self.end_headers()

        receiver = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.addCleanup(receiver.server_close)
        Thread(target=receiver.serve_forever, daemon=True).start()
        self.addCleanup(receiver.shutdown)
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        changed = json.loads(original)
        changed['notify'] = {'channels': [{'type': 'webhook', 'url': f'http://127.0.0.1:{receiver.server_port}'}]}
        config.write_text(json.dumps(changed))
        cmd = ('feedback', 'request-review', item, '--version', '2', comments[0]['id'], '--json')
        first = self.cli(*cmd)
        self.assertEqual(first['created'], 1)
        message = notifications.get(timeout=5)
        self.assertIn(first['url'], message)
        self.assertNotIn('Private note for this review.', message)
        self.assertEqual(self.cli(*cmd)['created'], 0)
        with self.assertRaises(Empty):
            notifications.get(timeout=.7)
        self.go('/needs?project=review-notify-test&kind=comment-review')
        self.page.get_by_role('region', name='Needs you').get_by_role('link', name='Review batch · v2', exact=False).click()
        self.page.get_by_role('button', name='Confirm', exact=True).click()
        self.page.get_by_text('Confirmed', exact=True).wait_for()

    def test_csv_raw_navigation_renders_table_and_preserves_downloads_on_both_ports(self):
        from urllib.parse import quote, urlsplit
        file = self.tmp / '明细 rows.csv'
        source = '\ufeff姓名,备注\r\n甲,"one;two;three|four\n<script>alert(1)</script>"\r\n乙,尾行\r\n'.encode('utf-8')
        file.write_bytes(source)
        self.cli('publish', str(file), '--force-project', 'test', '--slug', 'csv-navigation', '--json')
        raw = '/f/test/csv-navigation/v1/' + quote(file.name)
        self.go('/p/test/csv-navigation')
        self.assertEqual(self.page.locator('table.data').count(), 1)
        # Raw previews are self-contained. Exercise them without the workbench
        # test context's localStorage bootstrap or other injected scripts.
        self.context.close()
        self.context = self.browser.new_context(viewport={'width': 390, 'height': 844})
        self.page = self.context.new_page()
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        for origin in [self.base, 'http://127.0.0.1:' + str(urlsplit(self.base).port + 1)]:
            response = self.page.goto(origin + raw, wait_until='domcontentloaded')
            self.assertEqual(response.status, 200)
            self.assertIn('text/html', response.headers['content-type'])
            self.assertIn("default-src 'none'", response.headers['content-security-policy'])
            self.assertNotIn('allow-scripts', response.headers['content-security-policy'])
            self.assertEqual(self.page.locator('table.data th').all_text_contents(), ['姓名', '备注'])
            self.assertEqual(self.page.locator('table.data tbody tr').count(), 2)
            self.assertIn('<script>alert(1)</script>', self.page.locator('table.data tbody').inner_text())
            self.assertEqual(self.page.locator('script').count(), 0)
            with self.page.expect_download() as download:
                self.page.get_by_role('link', name='Download the full file').click()
            self.assertEqual(download.value.suggested_filename, file.name)
            self.assertEqual(Path(download.value.path()).read_bytes(), source)
            data = self.context.request.get(origin + raw, headers={'Accept': 'text/csv'})
            self.assertEqual(data.body(), source)
            self.assertIn('text/plain', data.headers['content-type'])
            fetch = self.context.request.get(origin + raw, headers={'Accept': 'text/html', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty'})
            self.assertEqual(fetch.body(), source)
            ranged = self.context.request.get(origin + raw, headers={'Range': 'bytes=0-2'})
            self.assertEqual(ranged.status, 206)
            self.assertEqual(ranged.body(), source[:3])

    def test_csv_embedded_download_retains_access_cookie(self):
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        file = self.tmp / 'embedded.csv'; source = b'name,value\nA,1\n'; file.write_bytes(source)
        self.cli('publish', str(file), '--force-project', 'test', '--slug', 'csv-embedded', '--json')
        raw = '/f/test/csv-embedded/v1/embedded.csv'
        preview = self.context.request.get(self.base + raw, headers={'Accept': 'text/html'})
        html = preview.body(); policy = preview.headers['content-security-policy']; downloads = []
        # Use a real HTTP download gate: native same-origin downloads do not
        # consistently emit Playwright page request events. The fixture serves
        # the exact production preview and refuses a missing access cookie.
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                if self.path == '/parent':
                    data = ('<iframe id="csv-embedded" style="width:100%;height:600px" src="' + raw + '"></iframe>').encode()
                    self.send_response(200); self.send_header('Content-Type', 'text/html')
                elif '?dl=1' in self.path:
                    cookie = self.headers.get('Cookie', ''); downloads.append(cookie)
                    approved = 'csv-preview-fixture=approved-fixture' in cookie
                    data = source if approved else b'Access cookie required'
                    self.send_response(200 if approved else 403)
                    self.send_header('Content-Type', 'text/csv' if approved else 'text/plain')
                    if approved: self.send_header('Content-Disposition', 'attachment; filename="embedded.csv"')
                else:
                    data = html
                    self.send_response(200); self.send_header('Content-Type', 'text/html')
                    self.send_header('Content-Security-Policy', policy)
                self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(data)
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(lambda: (server.shutdown(), server.server_close(), thread.join(timeout=2)))
        self.context.close()
        self.context = self.browser.new_context(viewport={'width': 1000, 'height': 800})
        self.context.add_cookies([{'name': 'csv-preview-fixture', 'value': 'approved-fixture', 'url': self.base, 'sameSite': 'Lax'}])
        self.page = self.context.new_page()
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.page.goto('http://127.0.0.1:' + str(server.server_port) + '/parent')
        embedded = self.page.frame_locator('#csv-embedded')
        embedded.locator('table.data').wait_for()
        with self.page.expect_download(timeout=3000) as download:
            embedded.get_by_role('link', name='Download the full file').click()
        self.assertEqual(Path(download.value.path()).read_bytes(), source)
        self.assertIn('csv-preview-fixture=approved-fixture', downloads[-1])

    def test_native_codex_question_keeps_choice_when_not_connected(self):
        p = self.post('/api/prompts', {'tool': 'codex', 'kind': 'question', 'cwd': '/isolated/native-question',
            'session': '44444444-4444-4444-8444-444444444444', 'both': True,
            'native': {'tool': 'request_user_input_async', 'callId': 'browser-question'},
            'payload': {'questions': [{'question': 'Which route?', 'options': ['A', 'B']}]}})
        self.go('/prompts/' + p['id'])
        self.page.locator('.pr-q input[value="A"]').check()
        self.page.locator('.pr-go').click()
        self.page.locator('#pr-connection').filter(has_text='The Codex project does not match this question.').wait_for()
        self.assertTrue(self.page.locator('.pr-q input[value="A"]').is_checked())
        self.assertTrue(self.page.locator('.pr-go').is_enabled())
        self.assertEqual(self.page.locator('.pr-status').count(), 0)
        self.post('/api/prompts/' + p['id'] + '/cancel', {})

    def test_native_codex_question_does_not_retry_unconfirmed_delivery(self):
        p = self.post('/api/prompts', {'tool': 'codex', 'kind': 'question', 'cwd': '/isolated/native-question',
            'session': '44444444-4444-4444-8444-444444444444', 'both': True,
            'native': {'tool': 'request_user_input_async', 'callId': 'browser-uncertain'},
            'payload': {'questions': [{'question': 'Which route?', 'options': ['A', 'B']}]}})
        self.go('/prompts/' + p['id'])
        self.page.route('**/api/prompts/' + p['id'] + '/answer', lambda route: route.fulfill(status=423,
            content_type='application/json', body=json.dumps({'error': 'Delivery is unconfirmed.', 'uncertain': True})))
        self.page.locator('.pr-q input[value="B"]').check()
        self.page.locator('.pr-go').click()
        self.page.get_by_text('Delivery is unconfirmed.', exact=True).wait_for()
        self.assertTrue(self.page.locator('.pr-go').is_disabled())
        self.assertTrue(self.page.locator('.pr-q input[value="B"]').is_checked())
        self.post('/api/prompts/' + p['id'] + '/cancel', {})

    def test_native_question_reconnect_does_not_submit_or_clear_choice(self):
        p = self.post('/api/prompts', {'tool': 'codex', 'kind': 'question', 'cwd': '/isolated/reconnect-question',
            'session': '55555555-5555-4555-8555-555555555555', 'both': True,
            'native': {'tool': 'request_user_input_async', 'callId': 'browser-reconnect'},
            'payload': {'questions': [{'question': 'Keep this choice?', 'options': ['A', 'B']}]}})
        self.go('/prompts/' + p['id'])
        self.page.locator('.pr-q input[value="A"]').check()
        requests = []
        self.page.on('request', lambda r: requests.append(r.url) if '/api/prompts/' + p['id'] + '/' in r.url else None)
        self.page.route('**/api/prompts/' + p['id'] + '/reconnect', lambda route: route.fulfill(status=200,
            content_type='application/json', body=json.dumps({'ok': True, 'state': 'ready'})))
        self.page.locator('[data-act="reconnect"]').click()
        self.page.locator('#pr-connection').filter(has_text='Connected to the original Codex question.').wait_for()
        self.assertTrue(self.page.locator('.pr-q input[value="A"]').is_checked())
        self.assertTrue(self.page.locator('.pr-go').is_enabled())
        self.assertFalse(any(url.endswith('/answer') for url in requests))
        self.assertEqual(len([url for url in requests if url.endswith('/reconnect')]), 1)
        self.shot('native-question-reconnected-mobile')
        self.post('/api/prompts/' + p['id'] + '/cancel', {})

    def test_native_codex_default_question_mode(self):
        self.go('/settings?section=sessions')
        self.assertEqual(self.page.locator('#s-pcodex').input_value(), 'parallel')
        self.assertEqual(self.page.locator('#s-pcodex option').count(), 4)
        self.assertFalse(self.page.locator('[data-cli-first-settings]').is_visible())

    def test_network_address_that_does_not_open_the_workbench_is_not_saved(self):
        self.addCleanup(lambda: self.post('/api/settings', {'customNetworkUrl': None}))
        self.go('/settings?section=access')
        link = self.page.locator('.settings-network')
        before = link.text_content()
        self.page.locator('[data-network-edit]').click()
        field = self.page.locator('#network-address')
        save = self.page.locator('#set-network-address .set-save')
        field.fill('http://made-up-box.invalid')
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST') as sent:
            save.click()
        self.assertEqual(sent.value.status, 400)
        status = self.page.locator('#network-address-status')
        status.filter(has_text='made-up-box.invalid').wait_for()
        self.assertIn('does not rename this computer', status.text_content())
        self.assertEqual(field.get_attribute('aria-invalid'), 'true')
        self.assertEqual(link.text_content(), before)
        self.assertNotIn('customBaseUrl', json.loads((self.home / 'config.json').read_text()))
        working = self.base.replace('127.0.0.1', 'localhost')
        field.fill(working)
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST') as sent:
            save.click()
        self.assertEqual(sent.value.status, 200)
        self.page.locator('#network-address-status').filter(has_text='Saved').wait_for()
        self.assertEqual(link.text_content(), working + '/')

    def test_codex_cli_first_delay_and_browser_preference_round_trip(self):
        prior = {'codexMode': 'parallel', 'cliDelay': 60, 'cliOpenBrowser': False,
                 **json.loads((self.home / 'config.json').read_text())['prompts']}
        self.addCleanup(lambda: self.post('/api/settings', {'prompts': prior}))
        self.go('/settings?section=sessions')
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
            self.page.locator('#s-pcodex').select_option('cli-first')
        self.assertTrue(self.page.locator('[data-cli-first-settings]').is_visible())
        self.assertEqual(self.page.locator('#s-pcliwait').input_value(), '60')
        self.assertFalse(self.page.locator('[name="promptsCliBrowser"]').is_checked())
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
            self.page.locator('#s-pcliwait').select_option('120')
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
            self.page.locator('[name="promptsCliBrowser"]').check()
        self.go('/settings?section=sessions')
        self.assertEqual(self.page.locator('#s-pcodex').input_value(), 'cli-first')
        self.assertEqual(self.page.locator('#s-pcliwait').input_value(), '120')
        self.assertTrue(self.page.locator('[name="promptsCliBrowser"]').is_checked())

    def test_cli_first_popup_recovers_a_question_revealed_during_event_disconnect(self):
        config = self.home / 'config.json'
        saved = config.read_text()
        settings = json.loads(saved)
        settings['prompts'].update(codexMode='cli-first', cliDelay=30, cliOpenBrowser=False)
        config.write_text(json.dumps(settings))
        self.addCleanup(lambda: config.write_text(saved))
        self.context.add_init_script("""
            const NativeEventSource = window.EventSource;
            window.EventSource = class extends EventTarget {
                constructor(path) { super(); this.path = path; this.opens = 0; window.testEvents = this; this.reconnect(); }
                reconnect() {
                    this.source = new NativeEventSource(this.path);
                    this.source.onopen = () => { this.opens++; this.onopen?.(); };
                    for (const type of ['prompt', 'prompt-available', 'prompt-sync']) {
                        this.source.addEventListener(type, event => this.dispatchEvent(new MessageEvent(type, { data: event.data })));
                    }
                }
                disconnect() { this.source.close(); this.onerror?.(); }
            };
        """)
        self.go('/')
        self.page.wait_for_function('window.testEvents.opens === 1')
        self.page.evaluate('window.testEvents.disconnect()')
        question = self.post('/api/prompts', {'tool': 'codex', 'kind': 'question', 'cwd': str(self.tmp),
            'both': True, 'session': 'a934761d-130d-4791-859a-931660c99af7',
            'native': {'tool': 'request_user_input', 'callId': 'missed-cli-question', 'turnId': 'cli-turn'},
            'payload': {'questions': [{'id': 'choose', 'question': 'Available while disconnected?', 'options': ['A', 'B']}]}})
        ident = question['id']
        def cancel(prompt_id):
            try:
                self.post('/api/prompts/' + prompt_id + '/cancel', {})
            except urllib.error.HTTPError as error:
                if error.code != 409:
                    raise
                error.close()

        self.addCleanup(cancel, ident)
        # A regular question belongs in the sidebar and should not become a popup on reconnect.
        regular = self.post('/api/prompts', {'tool': 'cli', 'kind': 'question', 'cwd': str(self.tmp),
            'payload': {'questions': [{'question': 'Sidebar only?', 'options': ['A', 'B']}]}})
        self.addCleanup(cancel, regular['id'])
        def available():
            return any(row['id'] == ident for row in self.page.request.get(self.base + '/api/prompts').json()['prompts'])

        self.assertFalse(available())
        deadline = time.monotonic() + 40
        while not available() and time.monotonic() < deadline:
            time.sleep(.3)
        self.assertTrue(available())
        self.page.evaluate('window.testEvents.reconnect()')
        dialog = self.page.locator('dialog.cli-prompt-dialog[open]')
        dialog.wait_for(timeout=4000)
        self.assertEqual(dialog.get_attribute('data-prompt-id'), ident)
        dialog.locator('iframe').content_frame.get_by_text('Available while disconnected?', exact=True).wait_for()

        self.page.evaluate('window.testEvents.disconnect()')
        self.post('/api/prompts/' + ident + '/cancel', {})
        self.page.evaluate('window.testEvents.reconnect()')
        dialog.wait_for(state='detached', timeout=4000)

    def test_mobile_can_set_web_first_and_answer_without_codex_ipc(self):
        sid = '44444444-4444-4444-8444-444444444444'
        question = self.post('/api/prompts', {
            'tool': 'codex', 'kind': 'question', 'cwd': str(self.tmp), 'session': sid,
            'both': True, 'native': {'tool': 'request_user_input_async', 'callId': 'preview-question'},
            'payload': {'questions': [{'question': 'Initial question?', 'options': ['A', 'B']}]},
        })
        self.go('/prompts/' + question['id'])
        self.page.route('**/api/prompts/' + question['id'] + '/answer', lambda route: route.fulfill(
            status=503, json={'reason': 'app_ipc_offline', 'error': 'This answer has not been delivered.'}))
        self.page.locator('.pr-q input[value="A"]').check()
        self.page.locator('.pr-go').tap()
        self.page.get_by_text('This answer has not been delivered.', exact=True).wait_for()
        self.assertTrue(self.page.locator('.pr-q input[value="A"]').is_checked())
        self.page.locator('[data-pr-web-first] a').tap()
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST') as changed:
            self.page.locator('#s-pcodex').select_option('hold')
        self.assertTrue(changed.value.ok)
        self.addCleanup(lambda: self.post('/api/settings', {'prompts': {'codexMode': 'parallel'}}))
        self.post('/api/prompts/' + question['id'] + '/cancel', {})
        env = {**self.env}
        env.pop('MYDASH_PROMPT_MODE', None)
        hook = subprocess.Popen(['node', str(ROOT / 'bin/agent-ask.mjs'), 'codex'], env=env,
                                text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(lambda: hook.terminate() if hook.poll() is None else None)
        hook.stdin.write(json.dumps({
            'hook_event_name': 'PreToolUse', 'tool_name': 'request_user_input_async',
            'cwd': str(self.tmp), 'session_id': sid, 'tool_use_id': 'mobile-web-first',
            'tool_input': {'questions': [{'title': 'A new question for the phone?', 'options': ['A', 'B']}]},
        }))
        hook.stdin.close()
        hook.stdin = None
        for _ in range(50):
            prompts = self.page.request.get(self.base + '/api/prompts').json()['prompts']
            pending = next((p for p in prompts if p['title'] == 'A new question for the phone?'), None)
            if pending:
                break
            time.sleep(.1)
        self.assertIsNotNone(pending)
        self.go('/prompts/' + pending['id'])
        self.page.locator('.pr-q input[value="B"]').check()
        self.page.locator('.pr-go').tap()
        stdout, _ = hook.communicate(timeout=10)
        output = json.loads(stdout)['hookSpecificOutput']
        self.assertIn('A new question for the phone? (id: q1): B', output['permissionDecisionReason'])
        self.assertEqual(output['permissionDecision'], 'deny')

    def show_article_conversation(self):
        if not self.page.locator('#article-rail').is_visible(): self.page.locator('[data-article-open=conversation]').click()
        agent=self.page.locator('#article-rail').get_attribute('data-agent') or 'claude'   # the tab that was showing (the rail says which agent it is on)
        chat=self.page.locator('[data-aside-tab=%s]'%agent)
        if chat.is_visible(): chat.click()

    def assert_article_session(self, ident):
        """The pane is connected to this session without any choosing: the session that published the document is the default (Task 7)."""
        self.page.wait_for_selector('#article-rail[data-agent]')
        self.assertEqual(self.page.locator('[data-article-switch]').get_attribute('data-session-id'),ident)

    def open_article_drawer(self, width=1000, height=None):
        # Since the three-pane document page (docs/design/unified-redesign.md 5.6) desktop shows the contents in the left
        # pane and the right pane is the conversation only; the Contents mode lives in the drawer below 1024px.
        # The height stays what the test set, so short-viewport checks keep running at their own height.
        self.page.set_viewport_size({'width':width,'height':height or self.page.viewport_size['height']})
        if not self.page.locator('#article-rail').evaluate('e=>e.classList.contains("is-open")'):
            self.page.locator('[data-article-open=conversation]').click()

    def choose_article_session(self, ident, agent=None):
        # The pane lists one agent's sessions. A session that has no registry file (a discovered one) has no known owner here, so
        # the agent tabs are tried in turn, the showing tab first, until one lists it; `agent` names the tab when it is known.
        rail=self.page.locator('#article-rail');tabs=self.page.locator('#article-rail [data-agent-tab]')
        names=[agent] if agent else tabs.evaluate_all('es=>es.map(e=>e.dataset.agentTab)')
        current=rail.get_attribute('data-agent')
        if current in names: names=[current]+[n for n in names if n!=current]
        option=self.page.locator('#article-session [role=option][data-value="'+ident+'"]')
        for name in names:
            if rail.get_attribute('data-agent')!=name: self.page.locator('#article-rail [data-aside-tab='+name+']').click()
            if self.page.locator('.article-session-picker-popover').is_hidden():
                opener=[b for b in (self.page.locator('[data-article-switch]'),self.page.locator('[data-article-choose]')) if b.is_visible()]
                if not opener: continue                  # this tab has no session to list
                opener[0].click()
            try:
                option.wait_for(state='visible',timeout=6000 if name==names[-1] else 3500)
            except Exception:
                self.page.keyboard.press('Escape');continue
            option.click();return
        raise AssertionError('no agent tab lists the session '+ident)

    def session_activity(self, ident, seconds):
        registry=self.home/'state/agents'/(ident+'.json');data=json.loads(registry.read_text())
        stamp=time.time()+seconds;data['at']=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(stamp));registry.write_text(json.dumps(data))
        os.utime(data['transcript'],(stamp,stamp))
        self.addCleanup(lambda:registry.unlink(missing_ok=True))

    def open_article_composer(self):
        if self.page.locator('.article-compose').is_hidden():
            self.page.locator('[data-article-compose-toggle]').click()

    def shot(self, name, full_page=True):
        folder = os.environ.get('MYDASH_UI_SHOTS')
        if folder:
            Path(folder).mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(Path(folder) / (name + '.png')), full_page=full_page)

    @staticmethod
    def approval(label='Publish?', qid='go', kind='choice'):
        q = {'id': qid, 'label': label, 'type': kind, 'required': True}
        if kind == 'choice': q['options'] = ['Yes', 'No']
        return '```approval\n' + json.dumps({'questions': [q]}) + '\n```'

    def header_fixture(self, slug):
        source = self.tmp / (slug + '.md')
        source.write_text('# Clear item header\n\n' + '\n\n'.join(['Reading content.'] * 20))
        files = [source]
        for i in range(11):
            f = self.tmp / ((('long-original-filename-' * 7) if i == 0 else 'attachment-') + str(i) + '.csv')
            f.write_text('name,value\nExample,1\n'); files.append(f)
        for version in [1, 2]:
            source.write_text('# Clear item header\n\n' + '\n\n'.join(['Reading content.'] * 20) + '\n\nRevision ' + str(version) + '.\n')   # the text changes, so the version popover can offer a comparison
            self.cli('publish', *map(str, files), '--force-project', 'test', '--slug', slug,
                     '--type', 'report', '--title', 'Clear item header', '--note', 'Revision ' + str(version),
                     '--json', env={**self.env, 'MYDASH_AGENT': 'codex'})

    def test_comments_tab_pauses_conversation_polling(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('visible-chat-111','codex');calls=[]
        def chat(route):
            calls.append(1);route.fulfill(json={'session':{'canSend':True,'transport':'codex-app','deliveries':[]},'stateLabel':'Idle','html':'<p>Visible chat</p>'})
        self.page.route('**/api/sessions/'+ident,chat)
        self.page.set_viewport_size({'width':1366,'height':760});self.go('/p/test/session-document')
        self.page.wait_for_function("()=>document.querySelector('.article-messages').textContent.includes('Visible chat')")
        self.page.locator('[data-aside-tab=comments]').click();self.page.wait_for_timeout(200)
        before=len(calls);self.page.wait_for_timeout(3300)
        self.assertEqual(len(calls),before)
        self.page.locator('[data-aside-tab=codex]').click()
        self.page.wait_for_function("()=>!document.querySelector('#article-conversation-pane').hidden")
        self.page.wait_for_timeout(400)
        self.assertGreater(len(calls),before)

    def test_finish_setup_previews_and_integrates_both_agents_in_the_browser(self):
        for agent in ('claude', 'codex'):
            home = self.tmp / agent
            home.mkdir(exist_ok=True)
        codex_config = self.tmp / 'codex' / 'config.toml'
        previous_trust = codex_config.read_bytes() if codex_config.exists() else None
        def restore():
            try:
                self.cli('integrate', 'all', '--remove', '--json')
            finally:
                if previous_trust is None:
                    codex_config.unlink(missing_ok=True)
                else:
                    codex_config.write_bytes(previous_trust)
        self.addCleanup(restore)
        codex_config.unlink(missing_ok=True)
        self.go('/')
        self.page.evaluate('window.mydashRefreshList()')
        self.page.get_by_role('button', name='Finish setup').click(timeout=2500)
        dialog = self.page.get_by_role('dialog', name='Finish setup')
        for agent, marker in [('claude', 'CLAUDE.md'), ('codex', 'AGENTS.md')]:
            home = self.tmp / agent
            self.assertFalse((home / marker).exists())
            rejected = self.page.request.post(self.base + '/api/onboarding',
                headers={'X-Mydash': '1'}, data={'action': 'apply', 'agent': agent})
            self.assertEqual(rejected.status, 409)
            self.assertFalse((home / marker).exists())
            dialog.locator(f'[data-onboard-integrate={agent}]').click()
            self.assertFalse((home / marker).exists())
            dialog.get_by_role('button', name='Apply changes').click()
            dialog.locator(f'[data-onboard-agent={agent}]').get_by_text('Integrated', exact=True).wait_for()
            self.assertIn('foliopier publish', (home / marker).read_text())
        dialog.locator('[data-onboard-trust]').click()
        self.page.get_by_role('dialog', name='Allow the FolioPier AI hooks in Codex?').get_by_role('button', name='Allow').click()
        dialog.locator('[data-onboard-agent=codex]').get_by_text('Hooks trusted', exact=True).wait_for()
        dialog.get_by_role('button', name='Close').click()
        self.addCleanup(lambda: self.post('/api/onboarding', {'action': 'restore'}))
        self.page.locator('#finish-setup').get_by_role('button', name='Not now').click()
        self.page.evaluate('window.mydashRefreshList()')
        self.assertFalse(self.page.locator('#finish-setup').is_visible())

    # ---------- the home "Finish setup" strip: shown only while setup is unfinished and not dismissed ----------
    def fresh_page(self, status=None, flag=False):
        """A second browser context (another device): optionally with a stubbed /api/onboarding status and the old per-browser flag."""
        context = self.browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, reduced_motion='reduce')
        self.addCleanup(context.close)
        script = "localStorage.setItem('mydash.theme', 'light');localStorage.setItem('mydash.feature.agent-conversations.v1','seen')"
        if flag: script += ";localStorage.setItem('mydash.onboarding.dismissed','1')"
        context.add_init_script(script)
        if status is not None:
            context.route('**/api/onboarding', lambda r: r.fulfill(json=status) if r.request.method == 'GET' and '?' not in r.request.url else r.fallback())
        page = context.new_page()
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        return page

    def open_home(self, page, settle=True):
        page.goto(self.base + '/', wait_until='domcontentloaded')
        page.wait_for_function('() => !!window.mydashSetThemeMode')
        if settle:   # the strip decides after the status answer arrives
            try: page.wait_for_load_state('networkidle', timeout=1000)
            except Exception: pass
            page.wait_for_timeout(300)

    INCOMPLETE = {'agents': [], 'channels': [], 'codexTrust': 0, 'complete': False}
    COMPLETE = {'agents': [], 'channels': [{'id': 'c1', 'label': 'Invented phone'}], 'codexTrust': 0, 'complete': True}

    def test_setup_dialog_lists_only_the_agents_found_here(self):
        """With a long registry most agents are not on this computer: they share one line instead of a row each."""
        absent = lambda i, name: {'id': 'made-up-%d' % i, 'name': name, 'present': False, 'integrated': False, 'hooks': None, 'trust': None, 'trustAction': None}
        status = dict(self.INCOMPLETE, agents=[{'id': 'claude', 'name': 'Claude Code', 'present': True, 'integrated': True, 'hooks': 'on', 'trust': None, 'trustAction': None},
                                               absent(1, 'Made Up One'), absent(2, 'Made Up Two'), absent(3, 'Made Up Three')])
        page = self.fresh_page(status)
        self.open_home(page)
        page.locator('#finish-setup').get_by_role('button', name='Finish setup').click()
        dialog = page.get_by_role('dialog', name='Finish setup')
        dialog.locator('[data-onboard-agent=claude]').wait_for()
        self.assertEqual(dialog.locator('[data-onboard-agent]').count(), 1)
        away = dialog.locator('[data-onboard-away]')
        self.assertEqual(away.get_attribute('data-onboard-away'), 'made-up-1 made-up-2 made-up-3')
        self.assertEqual(away.inner_text(), 'Not found on this computer: Made Up One, Made Up Two, Made Up Three. To set one up, open it on the computer that runs FolioPier AI, then check again.')
        # nothing missing: no line at all
        page = self.fresh_page(dict(status, agents=status['agents'][:1]))
        self.open_home(page)
        page.locator('#finish-setup').get_by_role('button', name='Finish setup').click()
        dialog = page.get_by_role('dialog', name='Finish setup')
        dialog.locator('[data-onboard-agent=claude]').wait_for()
        self.assertEqual(dialog.locator('[data-onboard-away]').count(), 0)

    def test_setup_strip_follows_whether_setup_is_complete(self):
        self.addCleanup(lambda: self.post('/api/onboarding', {'action': 'restore'}))
        page = self.fresh_page(self.INCOMPLETE)
        self.open_home(page)
        self.assertTrue(page.locator('#finish-setup').is_visible())
        page = self.fresh_page(self.COMPLETE)
        self.open_home(page)
        self.assertEqual(page.locator('#finish-setup').count(), 1, 'the section stays in the page for Settings')
        self.assertFalse(page.locator('#finish-setup').is_visible())
        # a status without the field (older answer) is treated as unfinished
        page = self.fresh_page({'agents': [], 'channels': []})
        self.open_home(page)
        self.assertTrue(page.locator('#finish-setup').is_visible())

    def test_setup_strip_is_hidden_when_the_real_setup_is_complete(self):
        for agent in ('claude', 'codex'): (self.tmp / agent).mkdir(exist_ok=True)
        codex_config = self.tmp / 'codex' / 'config.toml'
        previous = codex_config.read_bytes() if codex_config.exists() else None
        channel = {}
        def restore():
            if channel: self.post('/api/channels', {'op': 'remove', 'id': channel['id']})
            self.cli('integrate', 'all', '--remove', '--json')
            if previous is None: codex_config.unlink(missing_ok=True)
            else: codex_config.write_bytes(previous)
        self.addCleanup(restore)
        page = self.fresh_page()
        self.open_home(page)
        self.assertTrue(page.locator('#finish-setup').is_visible(), 'nothing is set up yet')
        self.cli('integrate', 'claude', '--json'); self.cli('integrate', 'codex', '--json')
        self.post('/api/setup', {'action': 'codex-trust'})
        self.open_home(page)
        self.assertTrue(page.locator('#finish-setup').is_visible(), 'agents are set up but there is no reminder channel')
        added = self.post('/api/channels', {'op': 'add', 'type': 'ntfy', 'fields': {'url': 'https://ntfy.invalid/invented-room'}})
        channel.update(id=added['channels'][-1]['id'])
        self.assertTrue(self.get_json('/api/onboarding')['complete'])
        self.open_home(page)
        self.assertFalse(page.locator('#finish-setup').is_visible())
        self.assertEqual(page.locator('#finish-setup').count(), 1)

    def test_not_now_hides_the_strip_on_every_device(self):
        self.addCleanup(lambda: self.post('/api/onboarding', {'action': 'restore'}))
        first = self.fresh_page(self.INCOMPLETE)
        self.open_home(first)
        first.locator('#finish-setup').get_by_role('button', name='Not now').click()
        first.wait_for_function("() => document.querySelector('#finish-setup').hidden")
        first.wait_for_timeout(300)
        self.assertTrue(json.loads((self.home / 'config.json').read_text())['onboarding']['dismissed'])
        second = self.fresh_page(self.INCOMPLETE)   # another browser, no localStorage
        self.open_home(second)
        self.assertFalse(second.locator('#finish-setup').is_visible())
        self.assertEqual(second.evaluate("() => document.querySelector('#finish-setup').dataset.onboardDismissed"), '1')
        self.assertIsNone(second.evaluate("() => localStorage.getItem('mydash.onboarding.dismissed')"))

    def test_old_browser_flag_still_hides_the_strip_and_moves_to_the_server(self):
        self.addCleanup(lambda: self.post('/api/onboarding', {'action': 'restore'}))
        old = self.fresh_page(self.INCOMPLETE, flag=True)
        posts = []
        old.on('request', lambda r: posts.append(r.post_data_json) if r.method == 'POST' and r.url.endswith('/api/onboarding') else None)
        self.open_home(old)
        self.assertFalse(old.locator('#finish-setup').is_visible())
        old.wait_for_timeout(300)
        self.assertEqual(posts, [{'action': 'dismiss'}])
        self.assertTrue(json.loads((self.home / 'config.json').read_text())['onboarding']['dismissed'])
        other = self.fresh_page(self.INCOMPLETE)
        self.open_home(other)
        self.assertFalse(other.locator('#finish-setup').is_visible())

    def test_settings_finish_setup_opens_the_dialog_when_the_strip_is_hidden(self):
        self.addCleanup(lambda: self.post('/api/onboarding', {'action': 'restore'}))
        self.post('/api/onboarding', {'action': 'dismiss'})
        page = self.fresh_page(self.COMPLETE)
        page.goto(self.base + '/settings?section=sessions', wait_until='domcontentloaded')
        page.wait_for_function('() => !!window.mydashSetThemeMode')
        page.locator('a[href="/#finish-setup"]').evaluate('e => e.click()')
        dialog = page.get_by_role('dialog', name='Finish setup')
        dialog.wait_for(timeout=4000)
        self.assertFalse(page.locator('#finish-setup').is_visible())
        dialog.get_by_role('button', name='Close').click()

    def test_dismiss_is_refused_without_the_header_or_from_another_origin(self):
        for headers in ({}, {'X-Mydash': '1', 'Origin': 'http://evil.example'}):
            r = self.page.request.post(self.base + '/api/onboarding', headers=headers, data={'action': 'dismiss'})
            self.assertEqual(r.status, 403)
        self.assertIsNot(json.loads((self.home / 'config.json').read_text()).get('onboarding', {}).get('dismissed'), True)

    def test_finish_setup_notification_test_requires_receipt_confirmation(self):
        def status(route):
            route.fulfill(json={'agents': [], 'channels': [{'id': 'test-target', 'label': 'Test phone'}]})
        self.page.route('**/api/onboarding', status)
        sent = []
        def send_test(route):
            sent.append(route.request.post_data_json)
            route.fulfill(json={'ok': len(sent) > 1, 'error': 'Provider unavailable'})
        self.page.route('**/api/notify-test', send_test)
        self.go('/')
        self.page.get_by_role('button', name='Finish setup').click(timeout=2500)
        dialog = self.page.get_by_role('dialog', name='Finish setup')
        dialog.get_by_role('button', name='Send a test').click()
        dialog.get_by_text('Provider unavailable', exact=True).wait_for()
        self.assertEqual(dialog.get_by_role('button', name='I received it').count(), 0)
        dialog.get_by_role('button', name='Send a test').click()
        self.assertEqual(sent, [{'id': 'test-target'}, {'id': 'test-target'}])
        dialog.get_by_text('Test sent. Check your phone.', exact=True).wait_for()
        self.assertEqual(dialog.get_by_text('Receipt confirmed', exact=True).count(), 0)
        dialog.get_by_role('button', name='I received it').click()
        dialog.get_by_text('Receipt confirmed', exact=True).wait_for()

    def test_finish_setup_sends_help_only_to_the_selected_ready_session(self):
        session = '73c9821c-07d4-4be5-9886-bb35e64d5bd5'
        readonly = '73c9821c-07d4-4be5-9886-bb35e64d5bd6'
        self.page.route('**/api/onboarding', lambda r: r.fulfill(json={'agents': [], 'channels': []}))
        self.page.route('**/api/onboarding?help=1', lambda r: r.fulfill(json={
            'enabled': True, 'send': True,
            'sessions': [
                {'id': session, 'agent': 'codex', 'project': 'test', 'title': 'Original conversation'},
                {'id': readonly, 'agent': 'claude', 'project': 'test', 'title': 'Read-only conversation'},
            ],
            'message': 'Please help me finish FolioPier AI setup.'}))
        def verify(route):
            target = route.request.url.split('=')[-1]
            route.fulfill(json={'session': {'id': target, 'canSend': target == session}})
        self.page.route('**/api/onboarding?session=*', verify)
        sent = []
        def send_help(route):
            sent.append(route.request.post_data_json)
            route.fulfill(status=202, json={'ok': True, 'delivery': {'label': 'Queued in the original conversation.'}})
        self.page.route('**/api/sessions/send', send_help)
        self.go('/')
        self.page.get_by_role('button', name='Finish setup').click(timeout=2500)
        dialog = self.page.get_by_role('dialog', name='Finish setup')
        dialog.get_by_role('button', name='Let my agent help').click()
        send = dialog.get_by_role('button', name='Send setup request')
        self.assertTrue(send.is_disabled())
        dialog.get_by_label('Original session').select_option(readonly)
        dialog.get_by_text('This session is read-only. Check its connection in the original session.', exact=True).wait_for()
        self.assertTrue(send.is_disabled())
        dialog.get_by_label('Original session').select_option(session)
        dialog.get_by_text('Ready to send to this session.', exact=True).wait_for()
        self.assertEqual(sent, [])
        send.click()
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]['id'], session)
        self.assertEqual(sent[0]['text'], 'Please help me finish FolioPier AI setup.')
        dialog.get_by_text('Queued in the original conversation.', exact=True).wait_for()

    def test_session_feature_intro_opens_settings_without_enabling_permissions(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}})
        self.context.close()
        self.context=self.browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,reduced_motion='reduce')
        self.page=self.context.new_page();self.page.on('pageerror',lambda e:self.errors.append(str(e)))
        self.go('/')
        dialog=self.page.locator('dialog[data-session-intro]')
        dialog.wait_for(state='visible',timeout=5000)
        self.assertEqual(dialog.get_attribute('aria-labelledby'),'session-intro-title')
        self.assertEqual(dialog.locator('.feature-tabs > *').all_text_contents(),['Claude Code','Codex','Antigravity','Comments'])   # the intro's picture of the right pane: one tab per agent, then 批注
        self.assertLessEqual(dialog.bounding_box()['width'],390)
        self.shot('session-feature-intro-mobile',full_page=False)
        self.page.get_by_role('link',name='Go to session settings').click()
        self.page.wait_for_url('**/settings#terminal-sessions')
        self.assertFalse(self.page.locator('[name=sessionsOn]').is_checked())
        self.assertFalse(self.page.locator('[name=sessionsSend]').is_checked())
        self.assertEqual(self.page.evaluate('document.activeElement.id'),'terminal-sessions')
        self.assertTrue(self.page.locator('[data-session-intro-open]').is_visible())
        self.go('/')
        self.assertEqual(self.page.locator('dialog[data-session-intro]').count(),0)

    def test_session_feature_intro_dismissal_is_remembered_and_enabled_users_are_quiet(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}})
        self.context.close();self.context=self.browser.new_context(viewport={'width':1366,'height':760})
        self.page=self.context.new_page();self.page.on('pageerror',lambda e:self.errors.append(str(e)))
        self.go('/')
        self.page.locator('dialog[data-session-intro]').wait_for(state='visible',timeout=5000)
        self.page.keyboard.press('Escape');self.go('/')
        self.assertEqual(self.page.locator('dialog[data-session-intro]').count(),0)
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.page.evaluate("localStorage.removeItem('mydash.feature.agent-conversations.v1')")
        self.go('/')
        self.assertEqual(self.page.locator('dialog[data-session-intro]').count(),0)

    def file_navigation_fixture(self, slug):
        folder = self.tmp / slug; folder.mkdir(exist_ok=True)
        for i in range(18):
            (folder / f'navigation-{i:02d}-long-name.md').write_text(f'# Document {i}\n\nBody {i}.')
        self.cli('publish', str(folder), '--main', 'navigation-00-long-name.md',
                 '--force-project', 'test', '--slug', slug, '--json')

    def test_file_navigation_includes_files_after_fourteen(self):
        self.file_navigation_fixture('file-navigation-all')
        self.go('/p/test/file-navigation-all')
        # six tabs at most: the first five and "All 18", whose pop-up has every file (Task 5)
        self.assertEqual(self.page.locator('.tabs a').count(), 5)
        self.page.locator('.fp-files-all').click()
        self.assertEqual(self.page.locator('#fp-files-pop li').count(), 18)
        self.page.locator('#fp-files-pop a').last.click()
        self.assertIn('navigation-17-long-name.md', self.page.locator('.tabs a.on').inner_text())
        self.assertIn('Body 17.', self.page.locator('.sheet').inner_text())

    def test_file_navigation_scroll_controls_and_current_file(self):
        self.file_navigation_fixture('file-navigation-scroll')
        for width in [390, 1366]:
            with self.subTest(width=width):
                self.page.set_viewport_size({'width': width, 'height': 900})
                self.go('/p/test/file-navigation-scroll')
                position = self.page.get_by_role('slider', name='File navigation position', exact=True)
                self.assertEqual(position.count(), 1)
                self.assertTrue(position.is_visible())
                previous = self.page.get_by_role('button', name='Previous files', exact=True)
                following = self.page.get_by_role('button', name='Next files', exact=True)
                self.assertEqual(following.count(), 1)
                self.assertTrue(previous.is_disabled())
                following.click()
                self.page.wait_for_function('document.querySelector(".tabs").scrollLeft > 100')
                previous.click()
                self.page.wait_for_function('document.querySelector(".tabs").scrollLeft < 2')
                position.fill('500')
                self.page.wait_for_function('() => { const e=document.querySelector(".tabs"); return Math.abs(e.scrollLeft/(e.scrollWidth-e.clientWidth)-.5) < .02; }')
                self.page.locator('.tabs').focus()
                self.page.keyboard.press('End')
                self.page.wait_for_function('() => { const e=document.querySelector(".tabs"); return e.scrollLeft+e.clientWidth >= e.scrollWidth-2; }')
                self.assertTrue(following.is_disabled())
                self.page.locator('.tabs a').last.click()
                self.page.wait_for_function('() => { const e=document.querySelector(".tabs"), a=e.querySelector(".on").getBoundingClientRect(), b=e.getBoundingClientRect(); return a.left>=b.left-1 && a.right<=b.right+1; }')
                self.assertEqual(self.page.locator('.tabs a.on').get_attribute('aria-current'), 'page')
                self.page.set_viewport_size({'width': 390, 'height': 900})
                self.page.wait_for_function('() => { const e=document.querySelector(".tabs"), a=e.querySelector(".on").getBoundingClientRect(), b=e.getBoundingClientRect(); return a.left>=b.left-1 && a.right<=b.right+1; }')
                self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), width)
                self.shot('file-navigation-' + str(width))
        folder = self.tmp / 'file-navigation-short'; folder.mkdir()
        for name in ['a.md', 'b.md']: (folder / name).write_text('# Short')
        self.cli('publish', str(folder), '--force-project', 'test', '--slug', 'file-navigation-short', '--json')
        self.go('/p/test/file-navigation-short')
        self.assertFalse(self.page.get_by_role('slider', name='File navigation position', include_hidden=True).is_visible())
        self.assertFalse(self.page.get_by_role('button', name='Next files', include_hidden=True).is_visible())
        self.publish('file-navigation-single', '# Single file')
        self.go('/p/test/file-navigation-single')
        self.assertEqual(self.page.locator('[data-file-nav]').count(), 0)

    def test_long_file_tab_fits_the_visible_navigation_strip(self):
        folder = self.tmp / 'long-file-tab'; folder.mkdir()
        name = 'very-long-file-name-' * 8 + '.md'
        (folder / 'main.md').write_text('# Main')
        (folder / name).write_text('# Long filename')
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'long-file-tab', '--json')
        self.page.set_viewport_size({'width': 320, 'height': 900})
        self.go('/p/test/long-file-tab')
        self.page.locator('.tabs a').last.click()
        self.page.wait_for_function('() => { const e=document.querySelector(".tabs"), a=e.querySelector(".on").getBoundingClientRect(), b=e.getBoundingClientRect(); return a.left>=b.left-1 && a.right<=b.right+1; }', timeout=3000)
        self.assertIn(name, self.page.locator('.tabs a.on').inner_text())

    def test_header_controls_stay_in_place_when_expanded(self):
        self.header_fixture('header-stable')
        for lang in ['en', 'zh']:
            for width in [320, 390, 1280]:
                with self.subTest(lang=lang, width=width):
                    self.page.set_viewport_size({'width': width, 'height': 900})
                    self.go('/p/test/header-stable?l=' + lang)
                    # Round 2: ⋯ is on every width; publication details are the one panel under the title and open only from there
                    self.assertTrue(self.page.locator('.more-btn').is_visible())
                    self.assertEqual(self.page.locator('.doc-detail-toggle').count(), 0)
                    # the version is a button ("v2 ▾"); its popover lists both versions and stays inside the screen at every width
                    version = self.page.locator('[data-ver-open]')
                    self.assertTrue(version.is_visible())
                    self.assertEqual(version.inner_text().split(), ['v2', '▾'])
                    version.click()
                    pop = self.page.locator('#fp-ver-pop'); box = pop.bounding_box()
                    self.assertEqual(pop.locator('li[data-v]').count(), 2)
                    self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], width)
                    self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), width)
                    compare = pop.locator('li[data-v="1"] [data-ver-compare]').bounding_box()
                    self.assertLessEqual(compare['x'] + compare['width'], box['x'] + box['width'])
                    self.assertIn('Revision 2', pop.locator('li[data-v="2"]').inner_text())
                    self.page.keyboard.press('Escape')
                    self.assertTrue(pop.is_hidden())
                    # the 12 files: five tabs and "All 12", whose pop-up lists every one of them without widening the page
                    self.page.locator('.fp-files-all').click()
                    self.assertEqual(self.page.locator('#fp-files-pop li').count(), 12)
                    self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), width)
                    pop = self.page.locator('#fp-files-pop').bounding_box()
                    self.assertGreaterEqual(pop['x'], 0); self.assertLessEqual(pop['x'] + pop['width'], width)
                    self.page.keyboard.press('Escape')
                    self.assertTrue(self.page.locator('#fp-files-pop').is_hidden())
                    choice = self.page.locator('#doc-more [data-detail-open="publication"]')
                    panel = self.page.locator('#detail-publication')
                    # the bar's controls stay put while the panel opens and closes
                    controls = self.page.locator('.fp-doc-tools :is(.fp-doc-back, .more-btn)')
                    tools = self.page.locator('.fp-doc-tools [data-tool]')
                    boxes = (lambda: [b.bounding_box() for b in tools.all() if b.is_visible()]) if width >= 1024 else (lambda: [b.bounding_box() for b in controls.all()])
                    before = boxes()
                    for expanded in ['true', 'false']:  # the second choice of the same item collapses it
                        self.page.locator('.more-btn').click(); choice.click()
                        self.page.locator('#doc-more').wait_for(state='hidden')  # the menu closes itself after a choice
                        self.assertEqual(choice.get_attribute('aria-expanded'), expanded)
                        self.assertEqual(panel.is_visible(), expanded == 'true')
                        after = boxes()
                        for a, b in zip(before, after):
                            self.assertAlmostEqual(a['x'], b['x'], delta=.5)
                            self.assertAlmostEqual(a['y'], b['y'], delta=.5)
                        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), width)
                    self.shot('header-' + lang + '-' + str(width))

    def test_header_details_keyboard_and_old_version(self):
        self.header_fixture('header-keyboard'); self.go('/p/test/header-keyboard')
        self.assertIn('Publishing tool', self.page.locator('.doc-meta').inner_text())
        self.assertNotIn('Report', self.page.locator('.doc-meta').inner_text())
        # Publication details open from ⋯ on every width, so the keyboard goes through that menu
        def menu():
            self.page.locator('#doc-more').wait_for(state='hidden'); self.page.locator('.more-btn').click(); self.page.locator('#doc-more').wait_for()
        publication = self.page.get_by_role('button', name='Publication details', exact=True)
        menu(); publication.focus(); self.page.keyboard.press('Enter')
        self.assertIn('Content type', self.page.locator('#detail-publication').inner_text())
        self.assertIn('Original paths', self.page.locator('#detail-publication').inner_text())
        # opened from ⋯ the panel takes the focus itself
        self.assertTrue(self.page.locator('#detail-publication').evaluate('(el) => el === document.activeElement'))
        self.page.keyboard.press('ArrowDown')
        self.page.wait_for_function('() => document.querySelector("#detail-publication").scrollTop > 0')
        self.shot('header-publication-mobile')
        self.page.keyboard.press('Escape')
        self.assertTrue(self.page.locator('#detail-publication').is_hidden())
        # focus returns to what opened it: ⋯
        self.assertTrue(self.page.locator('.more-btn').evaluate('(el) => el === document.activeElement'))
        # the version popover: the keyboard opens it with the version being read first, the arrows move, Esc closes and gives the focus back
        version = self.page.locator('[data-ver-open]')
        version.focus(); self.page.keyboard.press('Enter')
        self.assertTrue(self.page.locator('#fp-ver-pop').is_visible())
        self.assertEqual(self.page.locator('#fp-ver-pop li[aria-current]').get_attribute('data-v'), '2')
        self.assertEqual(self.page.evaluate("document.activeElement.closest('li').dataset.v"), '2')
        self.page.keyboard.press('ArrowDown'); self.assertEqual(self.page.evaluate("document.activeElement.closest('li').dataset.v"), '1')
        self.page.keyboard.press('Tab'); self.assertTrue(self.page.evaluate("document.activeElement.hasAttribute('data-ver-compare')"))
        self.assertLess(self.page.locator('#fp-ver-pop [data-ver-compare]').bounding_box()['width'], 160)
        self.page.keyboard.press('Escape')
        self.assertTrue(self.page.locator('#fp-ver-pop').is_hidden())
        self.assertTrue(version.evaluate('(el) => el === document.activeElement'))
        self.assertEqual(version.get_attribute('aria-expanded'), 'false')
        # the contents popover works the same way
        toc = self.page.locator('[data-doc-toc]')
        if toc.count():
            toc.focus(); self.page.keyboard.press('Enter')
            self.assertTrue(self.page.locator('#fp-toc-pop').is_visible())
            self.page.keyboard.press('Escape')
            self.assertTrue(self.page.locator('#fp-toc-pop').is_hidden())
            self.assertTrue(toc.evaluate('(el) => el === document.activeElement'))
        # an old version says so and offers the way back
        self.go('/p/test/header-keyboard?v=1')
        self.assertEqual(self.page.locator('.ver-badge').inner_text(), 'v1')
        self.assertIn('old', self.page.locator('[data-ver-open]').get_attribute('class'))
        self.page.locator('.old-banner a').click()
        self.page.wait_for_url('**/p/test/header-keyboard')
        self.assertEqual(self.page.locator('.ver-badge').inner_text(), 'v2')
        self.page.emulate_media(media='print')
        self.assertTrue(self.page.locator('.doc-inspector').is_hidden())

    def test_approval_blocks_keep_independent_answers(self):
        self.publish('multi', self.approval() + '\n\n' + self.approval('Keep the old version?'), 'approval')
        self.go('/p/test/multi')
        self.page.locator('.ap-q').nth(0).locator('label.ap-opt').first.click()
        self.page.locator('.ap-q').nth(1).locator('label.ap-opt').nth(1).click()
        self.assertEqual(self.page.locator('.ap-q input[type=radio]:checked').count(), 2)
        self.page.locator('.ap-send').click()
        self.assertEqual(self.page.locator('dialog .ap-review li span').all_text_contents(), ['Yes', 'No'])
        with self.page.expect_response('**/api/approval') as response:
            self.page.locator('dialog .ap-confirm').click()
        self.assertEqual(response.value.status, 200)
        self.shot('approval-mobile')

    def test_double_click_is_one_submission(self):
        self.publish('double', self.approval(), 'approval'); self.go('/p/test/double')
        self.page.locator('.ap-q label.ap-opt').first.click(); self.page.locator('.ap-send').click()
        calls = []
        def slow(route):
            calls.append(route.request.post_data); time.sleep(.3); route.continue_()
        self.page.route('**/api/approval', slow)
        self.page.locator('dialog .ap-confirm').dblclick(delay=30)
        self.page.wait_for_function('() => document.querySelector("#ap-form").classList.contains("locked")')
        r = json.loads((self.home / 'data/test/double/responses.json').read_text())
        self.assertEqual(len(calls), 1)
        self.assertEqual(len(r['approvals']), 1)

    def test_retry_after_unreadable_response_keeps_one_answer(self):
        self.publish('retry', self.approval(), 'approval'); self.go('/p/test/retry')
        self.page.locator('.ap-q label.ap-opt').first.click(); self.page.locator('.ap-send').click()
        calls = []
        def lose_response(route):
            calls.append(route.request.post_data)
            if len(calls) == 1:
                response = route.fetch()  # The server saved it, but the browser cannot read this response.
                route.fulfill(response=response, body='invalid JSON')
            else:
                route.continue_()
        self.page.route('**/api/approval', lose_response)
        self.page.locator('dialog .ap-confirm').click(); self.page.wait_for_timeout(300)
        self.assertEqual(self.page.locator('dialog .ap-confirm').count(), 1)
        self.page.locator('dialog .ap-confirm').click()
        self.page.wait_for_function('() => document.querySelector("#ap-form").classList.contains("locked")')
        r = json.loads((self.home / 'data/test/retry/responses.json').read_text())
        self.assertEqual(len(calls), 2); self.assertEqual(len(r['approvals']), 1)

    def test_approval_form_is_inert_until_its_script_has_run(self):
        # Root cause of the "cannot submit on the phone" reports: the radios and the text field live on <form id="ap-form"> in the HTML,
        # so before app.js has run (slow link, script request lost) a tap on Submit or Enter in a field was a native GET of the
        # form: the page reloaded as /p/..?go=Yes&notes= and nothing was sent. The form must stay inert until the script is ready.
        self.publish('nojs', self.approval() + '\n\n' + self.approval('Notes', 'notes', 'text'), 'approval')
        self.page.route('**/static/app.js*', lambda route: route.abort())
        self.page.goto(self.base + '/p/test/nojs', wait_until='load')
        url = self.page.url
        self.page.locator('.ap-q').nth(0).locator('label.ap-opt').first.tap()
        send = self.page.locator('.ap-send')
        self.assertTrue(send.is_disabled())
        self.assertIn('reload', self.page.locator('.ap-state').inner_text())
        send.tap(force=True)
        self.page.locator('.ap-q textarea').tap(); self.page.keyboard.type('x'); self.page.keyboard.press('Enter')
        self.page.wait_for_timeout(400)
        self.assertEqual(self.page.url, url)
        self.errors.clear()  # the aborted script request is the point of this test

    def test_approval_submit_failures_are_always_explained(self):
        # Every way the POST can fail must leave a readable message inside the confirmation dialog (a toast sits under the modal),
        # keep the answers, and let the user try again.
        self.publish('fails', self.approval(), 'approval'); self.go('/p/test/fails')
        self.page.locator('.ap-q label.ap-opt').first.tap(); self.page.locator('.ap-send').tap()
        confirm = self.page.locator('dialog .ap-confirm')
        cases = [
            ('network', lambda route: route.abort(), 'reach'),
            ('server error', lambda route: route.fulfill(status=500, content_type='application/json', body='{"error":"boom"}'), 'try again'),
            ('refused', lambda route: route.fulfill(status=403, content_type='application/json', body='{"error":"origin not allowed"}'), 'reload'),
            ('html error page', lambda route: route.fulfill(status=502, content_type='text/html', body='<h1>Bad gateway</h1>'), 'try again'),
        ]
        for name, handler, word in cases:
            self.page.route('**/api/approval', handler)
            confirm.tap()
            alert = self.page.locator('dialog [role=alert]')
            alert.wait_for(state='visible', timeout=3000)
            self.assertIn(word, alert.inner_text().lower(), name)
            box = alert.bounding_box()
            self.assertTrue(0 <= box['y'] and box['y'] + box['height'] <= 844, name)
            self.assertTrue(confirm.is_enabled(), name)
            self.page.unroute('**/api/approval', handler)
        confirm.tap()
        self.page.wait_for_function('() => document.querySelector("#ap-form").classList.contains("locked")')
        self.assertEqual(self.page.locator('dialog[open]').count(), 0)

    def test_hung_approval_request_times_out_with_a_message(self):
        self.publish('hung', self.approval(), 'approval')
        self.page.clock.install(); self.go('/p/test/hung')
        self.page.locator('.ap-q label.ap-opt').first.tap(); self.page.locator('.ap-send').tap()
        held = []
        self.page.route('**/api/approval', lambda route: held.append(route))  # never answered
        self.page.locator('dialog .ap-confirm').tap()
        self.page.clock.run_for(20000)
        alert = self.page.locator('dialog [role=alert]')
        alert.wait_for(state='visible', timeout=3000)
        self.assertIn('too long', alert.inner_text().lower())
        self.assertTrue(self.page.locator('dialog .ap-confirm').is_enabled())
        for route in held: route.abort()

    def test_editing_a_submitted_approval_restores_its_draft(self):
        self.publish('edit-draft', self.approval(), 'approval')
        self.post('/api/approval', {'id': 'test/edit-draft', 'v': 1, 'answers': {'go': 'Yes'}})
        self.go('/p/test/edit-draft')
        self.page.locator('.ap-edit').click(); self.page.locator('.ap-q label.ap-opt').nth(1).click()
        self.page.once('dialog', lambda d: d.accept()); self.page.reload(wait_until='domcontentloaded')
        self.page.wait_for_function('() => !!window.mydashSetThemeMode')
        self.assertEqual(self.page.locator('.ap-q input:checked').input_value(), 'No')
        self.assertFalse(self.page.locator('.ap-q input:checked').is_disabled())

    def test_missing_answer_gets_focus_and_an_inline_error(self):
        self.publish('missing', self.approval('Explanation', kind='text'), 'approval'); self.go('/p/test/missing')
        self.page.locator('.ap-send').click()
        field = self.page.get_by_role('textbox', name='Explanation')
        self.assertEqual(field.get_attribute('aria-invalid'), 'true')
        self.assertTrue(self.page.evaluate('document.activeElement.tagName === "TEXTAREA"'))
        self.assertTrue(self.page.locator('.ap-field-error').is_visible())
        field.fill('The explanation')
        self.assertIsNone(field.get_attribute('aria-invalid'))

    def test_new_version_preserves_comment_and_its_version(self):
        self.publish('draft', '# Report\n\nThe old content.'); self.go('/p/test/draft')
        self.page.locator('.cm-add').click(); self.page.locator('.cm-text').fill('A draft about v1')
        self.publish('draft', '# Report\n\nThe new content.')
        self.page.wait_for_timeout(1200)
        self.assertEqual(self.page.locator('.cm-text').input_value(), 'A draft about v1')
        self.assertEqual(self.page.locator('body').get_attribute('data-version'), '1')
        self.assertTrue(self.page.locator('.version-update').is_visible())
        self.page.locator('dialog .ap-confirm').click()
        self.page.wait_for_function('() => !document.querySelector("dialog .cm-text")')
        r = json.loads((self.home / 'data/test/draft/responses.json').read_text())
        self.assertEqual(r['comments'][-1]['v'], 1)
        self.assertEqual(r['comments'][-1]['text'], 'A draft about v1')
        self.shot('new-version-draft')

    def test_comment_draft_survives_reload(self):
        self.publish('restore-draft', '# Report\n\nContent.'); self.go('/p/test/restore-draft')
        self.page.locator('.cm-add').click(); self.page.locator('.cm-text').fill('Keep this draft')
        self.page.once('dialog', lambda d: d.accept())
        self.page.reload(wait_until='domcontentloaded'); self.page.wait_for_function('() => !!window.mydashSetThemeMode')
        self.page.locator('.cm-add').click()
        self.assertEqual(self.page.locator('.cm-text').input_value(), 'Keep this draft')

    def test_closed_approval_updates_open_page(self):
        self.publish('close', self.approval(), 'approval'); self.go('/p/test/close')
        self.cli('approvals', 'close', 'test/close', '--note', 'Decided in chat', '--json')
        self.page.wait_for_function('() => document.querySelector(".ap-q input").disabled', timeout=5000)
        self.assertIn('Decided in chat', self.page.locator('.ap-state').inner_text())

    def test_cmdk_full_text_results_follow_the_search_api_order(self):
        # the list filters no longer apply to search (the Command-K overlay searches everything); the order is the API's order
        self.go('/'); self.page.keyboard.press('Control+k')
        self.page.locator('#cmdk-q').fill('sea-stone')
        self.page.wait_for_selector('[data-cmdk-group=docs] .fp-cmdk-opt')
        expected = [r['url'] for r in json.load(urllib.request.urlopen(self.base + '/api/search?q=sea-stone'))]
        self.assertEqual(sorted(expected), ['/p/alpha/search-report', '/p/beta/search-plan'])
        self.assertEqual(self.page.locator('[data-cmdk-group=docs] .fp-cmdk-opt').evaluate_all('(es)=>es.map(e=>e.dataset.href)'), expected)
        self.shot('cmdk-search')

    def test_search_composes_agent_unread_and_archive_filters(self):
        def search(params):
            return json.load(urllib.request.urlopen(self.base + '/api/search?q=sea-stone&scope=list&' + params))
        self.post('/api/read', {'id': 'alpha/search-report', 'v': 1})
        self.post('/api/read', {'id': 'beta/search-plan', 'unread': True})
        self.assertEqual([r['id'] for r in search('agent=claude&show=unread')], ['beta/search-plan'])
        self.assertEqual(search('agent=codex&show=unread'), [])
        self.post('/api/archive', {'id': 'beta/search-plan', 'archived': True})
        try:
            self.assertEqual([r['id'] for r in search('')], ['alpha/search-report'])
            self.assertEqual([r['id'] for r in search('archived=1')], ['beta/search-plan'])
        finally:
            self.post('/api/archive', {'id': 'beta/search-plan', 'archived': False})

    def test_handled_approval_updates_open_page(self):
        self.publish('handled', self.approval(), 'approval')
        answer = self.post('/api/approval', {'id': 'test/handled', 'v': 1, 'answers': {'go': 'Yes'}, 'requestId': 'handled-confirmation'})
        self.go('/p/test/handled')
        self.cli('approvals', 'done', answer['submission']['id'], '--json')
        self.page.wait_for_function('() => document.querySelector(".ap-state").innerText.includes("Your agent has handled this.")')

    def test_read_event_does_not_steal_search_focus(self):
        self.post('/api/read', {'id': 'alpha/search-report', 'v': 1})
        self.go('/'); self.page.keyboard.press('Control+k'); self.page.locator('#cmdk-q').fill('search')
        result = self.post('/api/read', {'id': 'alpha/search-report', 'unread': True})
        self.assertTrue(result['changed']); self.page.wait_for_timeout(800)
        self.assertEqual(self.page.evaluate('document.activeElement.id'), 'cmdk-q')
        self.assertEqual(self.page.locator('#cmdk-q').input_value(), 'search')
        self.assertTrue(self.page.locator('#cmdk').evaluate('e => e.open'))

    def test_mobile_project_sheet_keeps_focus_inside(self):
        self.go('/'); self.page.locator('.tb-proj').click()
        self.page.wait_for_function('() => !!document.activeElement.closest("#side")')
        for _ in range(12):
            self.page.keyboard.press('Tab')
            self.assertTrue(self.page.evaluate('!!document.activeElement.closest("#side")'))
        self.assertEqual(self.page.locator('#side').get_attribute('aria-modal'), 'true')
        self.page.keyboard.press('Escape')
        self.assertEqual(self.page.evaluate('document.activeElement.className'), 'tb-item tb-proj')
        self.assertIsNone(self.page.locator('.col').get_attribute('inert'))

    def test_semantic_controls_are_named(self):
        self.publish('named', self.approval('Explanation', kind='text'), 'approval'); self.go('/p/test/named')
        self.assertEqual(self.page.get_by_role('textbox', name='Explanation').count(), 1)
        self.publish('named-todo', '# To-do\n\n- [ ] One thing', 'todo'); self.go('/p/test/named-todo')
        self.assertEqual(self.page.get_by_role('progressbar', name='To-do progress').count(), 1)
        self.go('/settings?section=notifications')
        self.assertEqual(self.page.get_by_label('Daily summary time', exact=True).count(), 1)

    def test_notification_password_is_masked_and_can_be_shown(self):
        self.go('/settings?section=notifications')
        self.page.locator('.set-add').click(); self.page.locator('.set-type[data-type=email]').click()
        field = self.page.locator('#set-ed [name=pass]'); field.fill('example-only-password')
        self.assertEqual(field.get_attribute('type'), 'password')
        self.page.get_by_role('button', name='Show password', exact=True).click()
        self.assertEqual(field.get_attribute('type'), 'text')
        self.page.get_by_role('button', name='Hide password', exact=True).click()
        self.assertEqual(field.get_attribute('type'), 'password')
        self.assertIn('Not saved', self.page.locator('.set-ed-state').inner_text())
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), 390)
        self.shot('settings-password')

    def test_settings_categories_restore_history_and_keep_notification_drafts(self):
        self.page.set_viewport_size({'width': 1280, 'height': 900})
        self.go('/settings?section=unknown')
        self.assertTrue(self.page.locator('#side').is_visible())
        self.assertEqual(self.page.get_by_role('link', name='Back to workbench').count(), 0)
        self.page.keyboard.press('[')
        self.assertTrue(self.page.locator('html').evaluate("el => el.classList.contains('side-collapsed')"))
        category = self.page.locator('[data-settings-category]')
        panels = self.page.locator('[data-settings-panel]:visible')
        self.assertEqual(category.count(), 5)
        self.assertEqual(panels.get_attribute('data-settings-panel'), 'general')
        self.page.get_by_role('link', name='Access and sharing').click()
        self.assertEqual(panels.get_attribute('data-settings-panel'), 'access')
        manage = self.page.locator('.set-share-management')
        self.assertFalse(manage.locator('[data-sharing-management]').is_visible())
        with self.page.expect_request('**/api/shares?details=1'):
            manage.locator('summary').click()
        manage.locator('[data-sharing-management]').wait_for()
        manage.locator('summary').click()
        self.page.evaluate('window.scrollTo(0, 0)')
        self.shot('settings-desktop', full_page=False)
        self.page.get_by_role('link', name='Notifications', exact=True).click()
        self.page.locator('.set-add').click()
        self.page.locator('.set-type[data-type=bark]').click()
        name = self.page.locator('#set-ed [name=name]')
        name.fill('Draft phone')
        self.page.get_by_role('link', name='Updates', exact=True).click()
        self.assertEqual(panels.get_attribute('data-settings-panel'), 'updates')
        self.assertEqual(self.page.locator('[aria-current=page][data-settings-category]').get_attribute('data-settings-category'), 'updates')
        self.page.go_back()
        self.assertTrue(name.is_visible())
        self.assertEqual(name.input_value(), 'Draft phone')
        self.page.go_forward()
        self.assertTrue(self.page.locator('#s-umode').is_visible())
        self.page.reload()
        self.assertTrue(self.page.locator('#s-umode').is_visible())
        self.page.locator('.fp-rail [data-nav=arrivals]').click()
        self.page.wait_for_url(self.base + '/')
        self.assertTrue(self.page.locator('html').evaluate("el => el.classList.contains('side-collapsed')"), 'the collapsed state follows to the home page')
        self.page.keyboard.press('[')
        self.assertFalse(self.page.locator('html').evaluate("el => el.classList.contains('side-collapsed')"))
        self.assertTrue(self.page.locator('#side').is_visible())

    def test_settings_save_only_the_changed_field_across_tabs(self):
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        self.go('/settings?section=sessions')
        other = self.context.new_page()
        other.goto(self.base + '/settings?section=notifications', wait_until='domcontentloaded')
        saved = lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'

        with self.page.expect_response(saved) as change:
            self.page.locator('#s-pcodex').select_option('hold')
        self.assertTrue(change.value.ok)
        self.assertEqual(change.value.request.post_data_json, {'prompts': {'codexMode': 'hold'}})
        with other.expect_response(saved) as change:
            other.locator('#s-ppush').select_option('60')
        self.assertTrue(change.value.ok)
        self.assertEqual(change.value.request.post_data_json, {'prompts': {'pushDelay': 60}})
        other.locator('#settings-category').select_option('general')
        with other.expect_response(saved) as change:
            other.locator('#s-days').select_option('60')
        self.assertTrue(change.value.ok)
        self.assertEqual(change.value.request.post_data_json, {'autoArchiveDays': 60})
        settings = json.loads(config.read_text())
        self.assertEqual(settings['autoArchiveDays'], 60)
        self.assertEqual(settings['prompts']['codexMode'], 'hold')
        self.assertEqual(settings['prompts']['pushDelay'], 60)

    def test_settings_save_error_identifies_hidden_setting_and_can_retry(self):
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        self.go('/settings')
        category = self.page.locator('#settings-category')
        submitted = []

        def respond(route):
            submitted.append(route.request.post_data_json)
            if len(submitted) == 1:
                category.select_option('updates')
                route.fulfill(status=400, json={'field': 'autoArchiveDays'})
            elif len(submitted) == 2:
                route.fulfill(status=503, json={'error': 'Temporarily unavailable'})
            else:
                route.continue_()

        self.page.route('**/api/settings', respond)
        days = self.page.locator('#s-days')
        days.select_option('30')
        notice = self.page.locator('.set-save-error')
        notice.get_by_text('Check “Archive unread items after” in General.').wait_for()
        self.assertFalse(days.is_visible())
        self.assertFalse(notice.get_by_role('button', name='Retry saving').is_visible())
        notice.get_by_role('button', name='Go to setting').click()
        self.assertEqual(category.input_value(), 'general')
        self.assertTrue(days.evaluate('el => document.activeElement === el'))
        self.assertIn('bad', days.get_attribute('class'))

        days.select_option('60')
        notice.get_by_text('Could not save “Archive unread items after” in General.').wait_for()
        self.assertNotIn('bad', days.get_attribute('class') or '')
        notice.get_by_role('button', name='Retry saving').click()
        notice.wait_for(state='detached')
        self.assertEqual(submitted, [{'autoArchiveDays': 30}, {'autoArchiveDays': 60}, {'autoArchiveDays': 60}])
        self.assertEqual(json.loads(config.read_text())['autoArchiveDays'], 60)

    def test_settings_pending_save_survives_leaving_and_can_retry(self):
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}})
        self.page.set_viewport_size({'width': 1280, 'height': 900})
        self.go('/settings')
        self.page.evaluate("""() => {
            const fetch = window.fetch;
            window.fetch = async (url, options) => {
                const response = await fetch(url, options);
                return url === '/api/settings' ? new Promise(() => {}) : response;
            };
        }""")
        saved = lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'
        with self.page.expect_response(saved):
            self.page.locator('#s-days').select_option('60')
        self.page.get_by_role('link', name='Sessions and questions').click()
        self.page.locator('#s-pcodex').select_option('hold')
        self.page.locator('[name=sessionsOn]').uncheck()
        self.page.locator('[name=sessionsOn]').check()
        messages = []
        def leave(dialog):
            messages.append(dialog.type)
            dialog.accept()
        self.page.once('dialog', leave)
        self.page.locator('.fp-rail [data-nav=arrivals]').click()
        self.page.wait_for_url(self.base + '/')
        self.assertEqual(messages, ['beforeunload'])
        self.assertNotEqual(json.loads(config.read_text())['prompts'].get('codexMode'), 'hold')

        self.go('/settings?section=sessions')
        pending = self.page.locator('.set-save-error').filter(has_text='Unsaved change to “Codex choice questions”')
        pending.wait_for()
        self.assertEqual(self.page.locator('#s-pcodex').input_value(), 'hold')
        with self.page.expect_response(saved) as resumed:
            pending.get_by_role('button', name='Retry saving').click()
        self.assertTrue(resumed.value.ok)
        self.assertEqual(resumed.value.request.post_data_json, {'prompts': {'codexMode': 'hold'}})
        pending.wait_for(state='detached')
        sessions = self.page.locator('.set-save-error').filter(has_text='Unsaved change to “Show terminal sessions”')
        self.assertFalse(self.page.locator('[name=sessionsSend]').is_checked())
        with self.page.expect_response(saved) as resumed:
            sessions.get_by_role('button', name='Retry saving').click()
        self.assertEqual(resumed.value.request.post_data_json, {'terminalSessions': {'enabled': True, 'send': False}})
        sessions.wait_for(state='detached')
        actual = json.loads(config.read_text())
        self.assertEqual(actual['prompts']['codexMode'], 'hold')
        self.assertEqual(actual['terminalSessions'], {'enabled': True, 'send': False})

    def test_settings_save_timeout_releases_queue_and_offers_retry(self):
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        self.go('/settings')
        self.page.clock.install()
        self.page.evaluate("""() => {
            const fetch = window.fetch;
            window.fetch = (url, options) => {
                if (url !== '/api/settings' || window.stalledSettings) return fetch(url, options);
                window.stalledSettings = true;
                return new Promise((resolve, reject) => {
                    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
                });
            };
        }""")
        self.page.locator('#s-days').select_option('60')
        self.page.wait_for_function('() => window.stalledSettings')
        category = self.page.get_by_role('combobox', name='Settings category')
        category.select_option('sessions')
        self.page.locator('#s-pcodex').select_option('hold')
        saved = lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'
        with self.page.expect_response(saved) as following:
            self.page.clock.fast_forward(16000)
        self.assertEqual(following.value.request.post_data_json, {'prompts': {'codexMode': 'hold'}})
        pending = self.page.locator('.set-save-error').filter(has_text='Could not save “Archive unread items after” in General.')
        with self.page.expect_response(saved) as retried:
            pending.get_by_role('button', name='Retry saving').click()
        self.assertEqual(retried.value.request.post_data_json, {'autoArchiveDays': 60})
        pending.wait_for(state='detached')

    def test_clearing_daily_summary_time_turns_off_the_checkbox(self):
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        self.post('/api/settings', {'daily': '08:30'})
        self.go('/settings?section=notifications')
        toggle = self.page.locator('[name=dailyOn]')
        time = self.page.get_by_label('Daily summary time', exact=True)
        self.assertTrue(toggle.is_checked())
        saved = lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'
        with self.page.expect_response(saved) as cleared:
            time.fill('')
            time.press('Tab')
        self.assertEqual(cleared.value.request.post_data_json, {'daily': ''})
        self.assertFalse(toggle.is_checked())
        self.assertTrue(time.is_disabled())
        with self.page.expect_response(saved) as restored:
            toggle.check()
        self.assertEqual(restored.value.request.post_data_json, {'daily': '08:30'})
        self.assertEqual(time.input_value(), '08:30')

    def test_stale_session_settings_show_server_state_instead_of_saved_message(self):
        config = self.home / 'config.json'
        original = config.read_text()
        self.addCleanup(lambda: config.write_text(original))
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': False}})
        self.go('/settings?section=sessions')
        enabled = self.page.locator('[name=sessionsOn]')
        sending = self.page.locator('[name=sessionsSend]')
        self.assertTrue(enabled.is_checked())
        self.post('/api/settings', {'terminalSessions': {'enabled': False}})
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST') as response:
            sending.click()
        self.assertEqual(response.value.json()['terminalSessions'], {'enabled': False, 'send': False})
        self.page.locator('.toast').filter(has_text='Terminal sessions are off.').wait_for()
        self.assertFalse(enabled.is_checked())
        self.assertFalse(sending.is_checked())
        self.assertTrue(sending.is_disabled())

    def test_switching_settings_language_replaces_old_language_override(self):
        self.go('/settings?l=zh&section=general#s-lang')
        self.assertEqual(self.page.locator('html').get_attribute('lang'), 'zh-CN')
        with self.page.expect_navigation(wait_until='domcontentloaded'):
            self.page.locator('#s-lang .lang-btn[data-lang=en]').click()
        self.assertEqual(self.page.url, self.base + '/settings?section=general#s-lang')
        self.assertEqual(self.page.locator('html').get_attribute('lang'), 'en')
        self.assertEqual(self.page.get_by_role('combobox', name='Settings category').input_value(), 'general')

    def test_mobile_settings_categories_legacy_links_and_reminders(self):
        self.go('/settings?l=zh')
        category = self.page.get_by_role('combobox', name='设置分类')
        self.assertEqual(category.locator('option').all_text_contents(), ['常规', '访问与分享', '会话与提问', '通知', '更新'])
        self.assertFalse(self.page.locator('.settings-rail').is_visible())
        for width in [320, 390]:
            self.page.set_viewport_size({'width': width, 'height': 844})
            for section in ['general', 'access', 'sessions', 'notifications', 'updates']:
                category.select_option(section)
                self.assertEqual(self.page.locator('[data-settings-panel]:visible').get_attribute('data-settings-panel'), section)
                self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), width)
        for fragment, section in [('update', 'updates'), ('internet-sharing', 'access'), ('s-pcodex', 'sessions')]:
            self.go('/settings?l=zh#' + fragment)
            self.assertEqual(category.input_value(), section)
            self.assertTrue(self.page.locator('#' + fragment).is_visible())
        self.page.locator('[data-settings-link][href$="#s-ppush"]').click()
        self.assertEqual(category.input_value(), 'notifications')
        self.page.wait_for_function("() => document.activeElement.id === 's-ppush'")
        self.page.go_back()
        self.assertEqual(category.input_value(), 'sessions')
        category.select_option('notifications')
        self.shot('settings-mobile', full_page=False)

    def test_mobile_notification_test_remains_reachable(self):
        self.page.route('**/api/notify-test', lambda r: r.fulfill(json={'ok': True}))
        self.go('/settings')
        self.page.get_by_role('combobox', name='Settings category').select_option('notifications')
        self.page.locator('.set-add').click()
        self.page.locator('.set-type[data-type=bark]').click()
        self.page.locator('#set-ed [name=url]').fill('https://example.test/test-device')
        with self.page.expect_request(lambda r: r.url.endswith('/api/notify-test')) as request:
            self.page.locator('.set-edtest').click()
        self.assertEqual(request.value.post_data_json['type'], 'bark')
        self.page.locator('.toast').filter(has_text='Sent. Check your phone.').wait_for()

    def test_waiting_card_shows_five_and_links_to_the_rest(self):
        # Round 2 Task 10 fix: the home card lists at most 5 rows plus "N more" to /needs; the heading keeps the full number.
        for i in range(7):
            self.post('/api/prompts', {'tool': 'cli', 'kind': 'question', 'project': 'test',
                'payload': {'questions': [{'question': 'Waiting ' + str(i), 'options': ['Yes', 'No']}]}})
        self.go('/')
        total = int(self.page.locator('meta[name="fp-needs"]').get_attribute('content'))
        self.assertGreater(total, 5)
        self.assertEqual(int(self.page.locator('[data-section=waiting] .fp-wait-n').inner_text()), total)
        self.assertEqual(self.page.locator('[data-section=waiting] .fp-needs-item').count(), 5)
        link = self.page.locator('[data-section=waiting] a.fp-wait-more')
        self.assertIn(str(total - 5), link.inner_text())
        link.click(); self.page.wait_for_url('**/needs')
        self.assertEqual(self.page.locator('[data-section=waiting] .fp-needs-item').count(), total)
        listed = ' '.join(self.page.locator('.fp-needs-item').all_inner_texts())
        for i in range(7): self.assertIn('Waiting ' + str(i), listed)
        self.shot('waiting-mobile')

    def test_update_from_settings_shows_progress_and_reloads(self):
        config_path, state = self.home / 'config.json', self.home / 'state' / 'update.json'
        config = config_path.read_text()
        state.parent.mkdir(exist_ok=True)
        try:
            config_path.write_text(json.dumps({**json.loads(config), 'update': {'mode': 'notify'},
                'source': str(self.tmp / 'no-source'), 'sourceRemote': 'https://example.invalid/mydash.git'}))
            state.write_text(json.dumps({'checkedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                'latest': {'version': '99.0.0', 'tag': 'v99.0.0', 'url': None}}))
            # 不真的更新：模拟更新进程依次走过几个阶段、服务重启时断一下、最后装好
            base = {'current': '0.0.1', 'latest': {'version': '99.0.0', 'tag': 'v99.0.0', 'url': None}, 'available': True,
                    'mode': 'notify', 'canCheck': True, 'canUpdate': True, 'running': None, 'last': None}
            steps = ['fetch', 'deps', 'install', 'down', 'done']
            posted = []
            def answer(route):
                if route.request.method == 'POST':
                    posted.append(json.loads(route.request.post_data)['action'])
                    return route.fulfill(status=200, content_type='application/json', body='{"ok":true}')
                if 'start' not in posted:
                    return route.fulfill(status=200, content_type='application/json', body=json.dumps(base))
                step = steps.pop(0) if len(steps) > 1 else steps[0]
                if step == 'down': return route.abort('connectionrefused')
                if step == 'done':
                    body = {**base, 'available': False, 'last': {'ok': True, 'at': '2030-01-01T00:00:00Z', 'to': '99.0.0', 'human': [], 'url': None, 'seen': False}}
                else:
                    body = {**base, 'running': {'pid': 1, 'startedAt': '2030-01-01T00:00:00Z', 'stage': step}}
                return route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
            self.page.route('**/api/update', answer)
            self.go('/settings?section=updates'); self.assertEqual(self.page.locator('.upd-top:visible').count(), 1)
            self.assertEqual(self.page.locator('.fp-rail [data-nav=settings] .fp-update-dot').count(), 1)
            self.page.locator('.upd-top:visible').click()
            self.page.locator('[data-upd-go]').click()
            self.page.wait_for_selector('.upd-prog[role=progressbar]')
            self.assertIn('running', self.page.locator('.upd-top:visible').get_attribute('class'))
            self.page.wait_for_function('() => Number(document.querySelector(".upd-prog")?.getAttribute("aria-valuenow")) > 10')
            self.page.wait_for_selector('[data-upd-ok]', timeout=20000)
            self.assertIn('99.0.0', self.page.locator('.upd-dlg h3').inner_text())
            with self.page.expect_navigation():
                self.page.locator('[data-upd-ok]').click()
            self.assertEqual(posted, ['start', 'seen'])
        finally:
            config_path.write_text(config); state.unlink(missing_ok=True)

    def test_running_update_is_followed_from_every_page_and_reloads(self):
        # an update started elsewhere (nightly auto-install, another device): any page marks the rail dot and the phone gear,
        # follows it in the background, shows the result dialog and reloads on OK
        config_path, state = self.home / 'config.json', self.home / 'state' / 'update.json'
        config = config_path.read_text()
        state.parent.mkdir(exist_ok=True)
        try:
            config_path.write_text(json.dumps({**json.loads(config), 'update': {'mode': 'notify'},
                'source': str(self.tmp / 'no-source'), 'sourceRemote': 'https://example.invalid/mydash.git'}))
            state.write_text(json.dumps({'checkedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                'latest': {'version': '99.0.0', 'tag': 'v99.0.0', 'url': None},
                'running': {'pid': None, 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}}))
            base = {'current': '0.0.1', 'latest': {'version': '99.0.0', 'tag': 'v99.0.0', 'url': None}, 'available': True,
                    'mode': 'notify', 'canCheck': True, 'canUpdate': True, 'running': None, 'last': None}
            steps = ['fetch', 'deps', 'done']
            posted = []
            def answer(route):
                if route.request.method == 'POST':
                    posted.append(json.loads(route.request.post_data)['action'])
                    return route.fulfill(status=200, content_type='application/json', body='{"ok":true}')
                step = steps.pop(0) if len(steps) > 1 else steps[0]
                if step == 'done':
                    body = {**base, 'available': False, 'last': {'ok': True, 'at': '2030-01-01T00:00:00Z', 'to': '99.0.0', 'human': [], 'url': None, 'seen': False}}
                else:
                    body = {**base, 'running': {'pid': 1, 'startedAt': '2030-01-01T00:00:00Z', 'stage': step}}
                return route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
            self.page.route('**/api/update', answer)
            self.page.set_viewport_size({'width': 1280, 'height': 900})
            self.go('/')
            self.assertEqual(self.page.locator('.upd-top').count(), 0, 'the home page has no update button, only the dot')
            self.assertEqual(self.page.locator('.fp-rail [data-nav=settings] .fp-update-dot[data-upd-running]').count(), 1)
            self.page.wait_for_selector('[data-upd-ok]', timeout=20000)
            self.assertIn('99.0.0', self.page.locator('.upd-dlg h3').inner_text())
            with self.page.expect_navigation():
                self.page.locator('[data-upd-ok]').click()
            self.assertEqual(posted, ['seen'])
            # the phone gear carries the same marker (the update state still says running, the mock is what ends it)
            steps[:] = ['fetch']
            self.page.set_viewport_size({'width': 390, 'height': 844})
            self.go('/')   # the home page's phone bar keeps the gear (the project page's bar holds the pin and ⋯ instead)
            self.assertEqual(self.page.locator('.fp-phonebar .set-link .fp-update-dot[data-upd-running]').count(), 1)
        finally:
            config_path.write_text(config); state.unlink(missing_ok=True)

    def test_codex_hooks_are_allowed_from_the_home_page(self):
        codex = Path(self.env['MYDASH_CODEX_HOME']); codex.mkdir(exist_ok=True)
        self.cli('integrate', 'codex')
        try:
            self.go('/')
            # round 2: setup cards sit in the collapsed 「你的待办」 group on home; open it first
            self.page.locator('#fp-todos > summary').click()
            card = self.page.locator('[data-setup=codex-trust]')
            self.assertEqual(card.count(), 1)
            card.click()
            self.page.locator('[data-setup-go]').click()
            self.page.wait_for_selector('[data-setup=codex-trust]', state='detached')
            self.assertEqual((codex / 'config.toml').read_text().count('trusted_hash = "sha256:'), 4)
            self.shot('codex-allowed')
        finally:
            self.cli('integrate', 'codex', '--remove')

    def test_boot_setup_waits_for_the_mac_password_prompt(self):
        posted, polls = [], []
        def answer(route):
            if route.request.method == 'POST':
                posted.append(json.loads(route.request.post_data)['action'])
                return route.fulfill(status=200, content_type='application/json', body='{"ok":true}')
            polls.append(1)
            if len(polls) == 1: return route.fulfill(status=200, content_type='application/json', body=json.dumps({'codexTrust': 0, 'boot': {'pending': True, 'running': True, 'last': None}}))
            if len(polls) == 2: return route.abort('connectionrefused')  # 换成开机启动时服务重启了一下
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'codexTrust': 0, 'boot': {'pending': False, 'running': False, 'last': {'ok': True}}}))
        self.page.route('**/api/setup', answer)
        self.go('/')
        # 卡片要在装成开机启动、还没做管理员那一步时才出现；这里直接放一个按钮，看弹窗的流程
        self.page.evaluate("document.querySelector('#main').insertAdjacentHTML('afterbegin', '<button type=button data-setup=boot>boot</button>')")
        self.page.locator('[data-setup=boot]').click()
        self.assertIn('password', self.page.locator('.upd-dlg').inner_text())
        self.page.locator('[data-setup-go]').click()
        self.page.wait_for_selector('.upd-dlg.upd-ok', timeout=15000)
        self.assertEqual(posted, ['boot'])
        with self.page.expect_navigation():
            self.page.locator('.upd-dlg [data-close]').click()

    def test_boot_interaction_failure_has_an_accurate_message(self):
        def answer(route):
            if route.request.method == 'POST':
                return route.fulfill(status=200, content_type='application/json', body='{"ok":true}')
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'codexTrust': 0,
                'boot': {'pending': True, 'running': False, 'last': {'ok': False, 'error': '管理员用户名或密码不正确。 (-60007)'}}}))
        self.page.route('**/api/setup', answer); self.go('/?l=zh')
        self.page.evaluate("document.querySelector('#main').insertAdjacentHTML('afterbegin', '<button type=button data-setup=boot>boot</button>')")
        self.page.locator('[data-setup=boot]').click(); self.page.locator('[data-setup-go]').click()
        self.page.wait_for_selector('.upd-dlg.upd-bad')
        text = self.page.locator('.upd-dlg.upd-bad').inner_text()
        self.assertIn('macOS 无法打开系统授权窗口', text)
        self.assertNotIn('密码不正确', text); self.assertNotIn('-60007', text)
        self.shot('boot-authorization-error-zh')

    def test_boot_without_a_gui_session_can_show_recovery(self):
        self.page.route('**/api/setup', lambda route: route.fulfill(status=409, content_type='application/json',
            body='{"ok":false,"error":"interaction-unavailable"}'))
        self.go('/')
        self.page.evaluate("document.querySelector('#main').insertAdjacentHTML('afterbegin', '<button type=button data-setup=boot>boot</button>')")
        self.page.locator('[data-setup=boot]').click(); self.page.locator('[data-setup-go]').click()
        self.page.wait_for_selector('.upd-dlg.upd-bad')
        self.assertIn('Sign in or unlock this Mac', self.page.locator('.upd-dlg.upd-bad').inner_text())
        self.assertIn('mydash service boot', self.page.locator('.upd-cmd').inner_text())

    def test_separate_device_users_get_a_move_card_that_explains_the_new_address(self):
        config = self.home / 'config.json'; saved = config.read_text()
        state = self.home / 'state' / 'tailscale-setup.json'
        self.addCleanup(lambda: (config.write_text(saved), state.unlink(missing_ok=True)))
        data = json.loads(saved); data.update(access='tailscale-node', hostname='oldbox', tailnetNames=['oldbox']); config.write_text(json.dumps(data))
        plan = {'access': 'tailscale-node', 'current': 'http://oldbox/', 'next': 'https://studio.example.ts.net/', 'name': 'studio', 'tailnet': 'example.ts.net',
                'https': True, 'node': 'oldbox', 'blocker': None, 'mac': True, 'sharing': True, 'remoteClients': 1}
        self.page.route('**/api/setup?plan=tailscale', lambda r: r.fulfill(json={'plan': plan}))
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.go('/')
        self.page.locator('#fp-todos > summary').click()   # setup cards sit in the collapsed group on home
        card = self.page.locator('[data-setup-id=tailscale-migrate]')
        card.wait_for()
        card.get_by_role('button', name='Move…').click()
        dlg = self.page.get_by_role('dialog', name='Move FolioPier AI to this computer’s Tailscale?')
        dlg.wait_for()
        text = dlg.inner_text()
        for part in ['“oldbox”', 'http://oldbox/', 'https://studio.example.ts.net/', 'Retry enabling sharing', '--remote', 'logged in to the Mac']:
            self.assertIn(part, text)
        self.assertEqual(dlg.get_by_role('link', name='https://studio.example.ts.net/').count(), 1, 'the new address is a link')
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), 390)
        self.shot('tailscale-move-dialog-mobile', full_page=False)
        dlg.get_by_role('button', name='Remind me in two weeks').click()
        card.wait_for(state='detached')
        self.assertTrue(json.loads(state.read_text())['snoozedUntil'])
        # Another tailnet blocks the move: the button stays off and says why
        plan.update(blocker='other-tailnet'); state.unlink()
        self.go('/')
        self.page.locator('#fp-todos > summary').click()
        self.page.locator('[data-setup=tailscale-migrate]').click()
        dlg.wait_for()
        self.assertIn('different tailnet', dlg.get_by_role('alert').inner_text())
        self.assertTrue(dlg.get_by_role('button', name='Move', exact=True).is_disabled())
        dlg.get_by_role('button', name='Not now').click()
        # The separate device does not respond: the user removes it in the admin console first, then confirms here.
        # The page sends back the tailnet the dialog described; if it changed meanwhile, nothing happens and the user is told
        pin = {'id': 'TN-1', 'name': 'owner@example.invalid', 'suffix': 'example.ts.net'}
        plan.update(blocker='node-unreachable', pin=pin)
        posted = []
        def setup_post(route):
            if route.request.method != 'POST': return route.fallback()
            posted.append(route.request.post_data_json)
            route.fulfill(status=409, json={'ok': False, 'error': 'tailnet-changed'})
        self.page.route('**/api/setup', setup_post)
        self.go('/')
        self.page.locator('#fp-todos > summary').click()
        self.page.locator('[data-setup=tailscale-migrate]').click()
        dlg.wait_for()
        self.assertIn('is not responding', dlg.inner_text())
        self.assertEqual(dlg.get_by_role('alert').count(), 0)
        dlg.get_by_role('button', name='Removed it, move').click()
        dlg.wait_for(state='hidden')
        self.assertEqual(posted, [{'action': 'tailscale-migrate', 'tailnet': pin, 'nodeRemoved': True}])
        self.page.get_by_text('changed tailnets while this was open').wait_for()

    def test_stale_boot_card_reports_the_service_is_already_set_up(self):
        self.page.route('**/api/setup', lambda route: route.fulfill(status=409, content_type='application/json',
            body='{"ok":false,"error":"nothing to do","status":{"boot":{"pending":false,"running":false,"last":null}}}'))
        self.go('/')
        self.page.evaluate("document.querySelector('#main').insertAdjacentHTML('afterbegin', '<button type=button data-setup=boot>boot</button>')")
        self.page.locator('[data-setup=boot]').click(); self.page.locator('[data-setup-go]').click()
        self.page.wait_for_selector('.upd-dlg.upd-ok')
        self.assertIn('starts at boot', self.page.locator('.upd-dlg.upd-ok').inner_text())
        self.assertEqual(self.page.locator('.upd-cmd').count(), 0)

    def test_workbench_timezone_and_new_share_defaults(self):
        config = self.home / 'config.json'
        saved = config.read_text()
        self.addCleanup(lambda: (config.write_text(saved), self.post('/api/settings', {'timezone': json.loads(saved).get('timezone', '')})))
        self.go('/settings')
        timezone = self.page.get_by_label('Time zone', exact=True)
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
            timezone.select_option('Asia/Shanghai')
        self.assertEqual(json.loads(config.read_text())['timezone'], 'Asia/Shanghai')
        self.page.locator('#settings-category').select_option('notifications')
        self.page.locator('[data-summary-timezone]').filter(has_text='Asia/Shanghai').wait_for()
        self.page.locator('#settings-category').select_option('access')
        for field, value in [('shareHours', '168'), ('shareMode', 'fixed')]:
            with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
                self.page.locator('[name=' + field + ']').select_option(value)
        with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
            self.page.locator('[name=sharePdf]').uncheck()
        self.go('/p/alpha/search-report')
        dialog = self.page.locator('#share-create-form')
        self.assertEqual(dialog.locator('[name=duration]').input_value(), '168')
        self.assertEqual(dialog.locator('[name=mode]').input_value(), 'fixed')
        self.assertFalse(dialog.locator('[name=allowPdf]').is_checked())

    def test_notification_rules_and_project_override_persist(self):
        config = self.home / 'config.json'
        saved = config.read_text()
        self.addCleanup(lambda: config.write_text(saved))
        self.go('/settings?section=notifications')
        for name, value in [('notifyPublication', 'summary'), ('notifyQuietStart', '23:00'), ('notifyQuietEnd', '08:00')]:
            field = self.page.locator('[name=' + name + ']')
            with self.page.expect_response(lambda r: r.url.endswith('/api/settings') and r.request.method == 'POST'):
                if name == 'notifyPublication':
                    field.select_option(value)
                else:
                    field.fill(value)
        self.page.get_by_text('Rules by project', exact=True).click()
        form = self.page.locator('#set-notify-project')
        form.get_by_label('Project', exact=True).select_option('alpha')
        form.get_by_label('Project notifications').select_option('off')
        form.get_by_role('button', name='Save').click()
        form.get_by_role('status').filter(has_text='Saved').wait_for()
        self.page.reload()
        self.assertEqual(self.page.locator('[name=notifyPublication]').input_value(), 'summary')
        self.assertEqual(self.page.locator('[name=notifyQuietStart]').input_value(), '23:00')
        self.assertEqual(self.page.locator('#s-notify-project option[value=alpha]').get_attribute('data-mode'), 'off')

    def test_office_preview_diagnostics_and_regeneration(self):
        self.go('/settings?section=updates')
        self.page.get_by_role('button', name='Check preview setup').click()
        self.page.locator('[data-office-status] p').first.wait_for()
        with urllib.request.urlopen(self.base + '/api/office-preview') as r:
            available = json.load(r)['available']
        if not available:
            self.skipTest('LibreOffice is required for real preview regeneration')
        fixture = ROOT / 'test/fixtures/office-chinese/Chinese.docx'
        src = self.tmp / 'Preview.docx'
        with zipfile.ZipFile(fixture) as original, zipfile.ZipFile(src, 'w') as copy:
            for member in original.namelist():
                data = original.read(member)
                if member == 'word/document.xml':
                    data = re.sub(r'[\u3400-\u9fff]', 'A', data.decode()).encode()
                copy.writestr(member, data)
        published = self.cli('publish', str(src), '--force-project', 'office-check', '--slug', 'chinese', '--json')
        meta_path = self.home / 'data' / 'office-check' / 'chinese' / 'meta.json'
        first = json.loads(meta_path.read_text())['versions'][0]['files'][0].get('preview')
        self.go('/p/office-check/chinese')
        self.page.locator('.more-btn').click()  # spec 5.6: "Regenerate preview" lives in the ⋯ menu
        self.page.get_by_role('button', name='Regenerate preview').click()
        card = self.page.locator('[data-office-result]')
        self.page.wait_for_function("() => document.querySelector('[data-office-result]').textContent !== 'Regenerating preview…'", timeout=180000)
        self.assertIn('Preview regenerated.', card.inner_text())
        self.assertTrue(self.page.get_by_role('link', name='Open updated preview').is_visible())
        version = json.loads(meta_path.read_text())['versions'][0]
        self.assertEqual(version['v'], published['version'])
        self.assertNotEqual(version['files'][0]['preview'], first)
        self.assertTrue((meta_path.parent / 'v1' / version['files'][0]['preview']).is_file())
        self.assertEqual((meta_path.parent / 'v1' / 'Preview.docx').read_bytes(), src.read_bytes())

    def test_version_cleanup_requires_review_and_preserves_comments(self):
        config = self.home / 'config.json'
        saved = config.read_text()
        self.addCleanup(lambda: config.write_text(saved))
        for n in range(1, 5):
            self.publish('prune-me', '# Retention fixture\n\n' + str(n), project='cleanup-check')
        self.post('/api/comment', {'id': 'cleanup-check/prune-me', 'v': 2, 'text': 'Open review'})
        folder = self.home / 'data' / 'cleanup-check' / 'prune-me'
        self.go('/settings?section=updates')
        panel = self.page.locator('#version-cleanup')
        panel.get_by_label('Project', exact=True).select_option('cleanup-check')
        panel.get_by_label('Item', exact=True).select_option('prune-me')
        panel.get_by_label('Recent versions to keep per item').fill('1')
        panel.get_by_role('button', name='Preview cleanup').click()
        panel.get_by_text('Versions to delete (2)', exact=True).wait_for()
        self.assertTrue((folder / 'v1').is_dir())
        panel.get_by_text('Protected versions (1)', exact=True).click()
        self.assertTrue(panel.get_by_text('Retention fixture · v2 · Unresolved comment', exact=True).is_visible())
        self.post('/api/comment', {'id': 'cleanup-check/prune-me', 'v': 3, 'text': 'Just added'})
        panel.get_by_role('button', name='Delete reviewed versions').click()
        panel.get_by_role('status').filter(has_text='1 versions were skipped').wait_for()
        self.assertEqual([v['v'] for v in json.loads((folder / 'meta.json').read_text())['versions']], [2, 3, 4])
        self.assertFalse((folder / 'v1').exists())

    def test_edit_and_reset_network_address(self):
        config = self.home / 'config.json'
        saved = config.read_text()
        self.addCleanup(lambda: config.write_text(saved))
        self.go('/settings?section=access')
        card = self.page.locator('#https-access')
        link = card.locator('.settings-network')
        self.assertEqual(link.get_attribute('href'), self.base + '/')
        card.get_by_role('button', name='Edit address').click()
        address = card.get_by_label('Network address:')
        address.fill('https://preferred.example.net/not-the-root')
        card.get_by_role('button', name='Save', exact=True).click()
        status = card.get_by_role('status').filter(has_text='Enter an HTTP or HTTPS address')
        status.wait_for()
        self.assertEqual(address.get_attribute('aria-invalid'), 'true')
        self.assertEqual(link.get_attribute('href'), self.base + '/')
        # saved only when it opens this workbench, so use another name for this computer (written in capitals: it is normalised)
        working = self.base.replace('127.0.0.1', 'localhost')
        address.fill(working.replace('localhost', 'LOCALHOST') + '/')
        card.get_by_role('button', name='Save', exact=True).click()
        self.page.wait_for_function("(url) => document.querySelector('.settings-network').href === url", arg=working + '/')
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), 390)
        self.page.reload()
        self.assertEqual(link.get_attribute('href'), working + '/')
        result = self.publish('address-test', '# Address fixture\n', project='address-test')
        self.assertEqual(result['url'], working + '/p/address-test/address-test')
        self.assertEqual(self.cli('url', '--local').strip(), self.base + '/')
        card.get_by_role('button', name='Edit address').click()
        card.get_by_role('button', name='Use automatic address').click()
        self.page.wait_for_function("(url) => document.querySelector('.settings-network').href === url", arg=self.base + '/')
        self.assertNotIn('customBaseUrl', json.loads(config.read_text()))
        self.assertEqual(json.loads(config.read_text())['baseUrl'], self.base)

    def test_https_status_reports_connections_and_points_to_the_tailscale_admin(self):
        off={'access':'tailscale','state':'running','https':'off','name':'mac.example.ts.net'}
        state={'value':'unavailable','reason':'certificate','tailnet':None}
        self.page.route('**/api/https-access*',lambda r:r.fulfill(json={'state':state['value'],'reason':state['reason'],'tailnet':state['tailnet']}))
        self.go('/settings?section=access')
        self.page.wait_for_function("()=>document.querySelector('[data-https-state]').textContent.includes('certificate could not be verified')")
        self.assertEqual(self.page.locator('[name=httpsRedirect]').count(),0,'there is no switch: HTTPS is used once it is ready')
        admin=self.page.locator('[data-https-admin]');self.assertFalse(admin.is_visible())
        state.update(reason=None,tailnet=off);self.page.locator('[data-https-check]').click()
        self.page.wait_for_function("()=>document.querySelector('[data-https-state]').textContent.includes('HTTPS is off for your tailnet')")
        self.assertTrue(admin.is_visible())
        self.assertEqual(admin.locator('a').get_attribute('href'),'https://login.tailscale.com/admin/dns')
        state.update(value='ready',tailnet={**off,'https':'on'});self.page.locator('[data-https-check]').click()
        self.page.wait_for_function("()=>document.querySelector('[data-https-state]').textContent.includes('HTTPS is ready')")
        self.assertFalse(admin.is_visible())
        self.page.set_viewport_size({'width':390,'height':844});self.page.locator('#https-access').scroll_into_view_if_needed()
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),390)
        self.shot('https-access-mobile',full_page=False)

    def test_local_entry_survives_tailnet_disconnect_without_losing_drafts(self):
        config = self.home / 'config.json'; saved = config.read_text()
        data = json.loads(saved); data.update(access='tailscale', baseUrl='http://example-tailnet', httpsUrl='https://offline.example.ts.net')
        config.write_text(json.dumps(data))
        self.addCleanup(lambda: config.write_text(saved))
        self.context.add_init_script("""
            window.EventSource = class extends EventTarget {
                constructor() { super(); window.testEvents = this; queueMicrotask(() => this.onopen?.()); }
                close() {}
            };
        """)
        remote = 'http://mydash-browser-test.invalid'
        self.page.route(remote + '/**', lambda r: r.fulfill(response=r.fetch(url=self.base + r.request.url[len(remote):])))
        self.page.goto(remote + '/p/alpha/search-report?f=report.md', wait_until='domcontentloaded')
        self.page.wait_for_function('() => !!window.mydashSetThemeMode')
        self.page.evaluate("const el=document.createElement('textarea'); el.id='offline-draft'; document.body.append(el)")
        self.page.locator('#offline-draft').fill('Keep my unsent question')
        self.page.evaluate('window.testEvents.onerror()')
        self.page.wait_for_selector('.connection-notice', state='visible')
        self.assertIn('Tailscale', self.page.locator('.connection-notice').inner_text())
        self.assertEqual(self.page.locator('.connection-local').get_attribute('href'), self.base + '/p/alpha/search-report?f=report.md')
        self.assertEqual(self.page.locator('#offline-draft').input_value(), 'Keep my unsent question')
        self.page.evaluate('window.scrollTo(0, 0)')
        self.shot('tailscale-disconnected', full_page=False)
        self.page.evaluate('window.testEvents.onopen()')
        self.page.wait_for_selector('.connection-notice', state='hidden')
        self.assertEqual(self.page.locator('#offline-draft').input_value(), 'Keep my unsent question')
        self.go('/settings?section=access')
        self.assertEqual(self.page.locator('.settings-local').get_attribute('href'), self.base + '/')
        self.page.evaluate('window.testEvents.onerror()')
        self.page.wait_for_selector('.connection-notice', state='visible')
        self.assertIn('service is running', self.page.locator('.connection-notice').inner_text())
        self.assertEqual(self.page.locator('.connection-local').count(), 0)
        self.page.evaluate('window.testEvents.onopen()')
        self.page.wait_for_selector('.connection-notice', state='hidden')
        self.page.locator('.settings-access').click()
        self.page.wait_for_selector('.access-local a')
        self.assertEqual(self.page.locator('.access-local a').get_attribute('href'), self.base + '/')
        self.assertIn('Tailscale', self.page.locator('.access-local').inner_text())
        self.shot('local-entry-without-tailscale', full_page=False)
        self.page.locator('[data-close]').click()
        self.go('/settings?section=access&l=zh')
        self.page.locator('.settings-access').click()
        self.page.wait_for_selector('.access-local a')
        self.assertIn('关闭 Tailscale 后仍可使用', self.page.locator('.access-local').inner_text())
        self.page.evaluate("window.mydashSetThemeMode('dark')")
        self.shot('local-entry-without-tailscale-zh-dark', full_page=False)

    def open_access(self):
        self.page.set_viewport_size({'width': 1280, 'height': 900})
        self.go('/settings?section=access')
        self.page.locator('.settings-access').click()
        self.page.wait_for_selector('#lan-toggle')

    def test_access_switch_recovers_after_a_failed_save(self):
        self.post('/api/access', {'action': 'set', 'enabled': False})
        self.page.route('**/api/access', lambda r: r.fulfill(status=500, body='{}') if r.request.method == 'POST' else r.continue_())
        self.go('/settings?section=access')
        self.page.locator('.settings-access').click()
        self.page.wait_for_selector('#lan-toggle')
        self.page.locator('#lan-toggle').check()
        self.page.wait_for_function("() => document.querySelector('.access-error').textContent.length > 0 && !document.querySelector('#lan-toggle').checked && !document.querySelector('#lan-toggle').disabled")
        self.assertFalse(self.page.locator('#lan-toggle').is_checked())
        self.assertTrue(self.page.locator('#lan-toggle').is_enabled())
        self.assertIn('try again', self.page.locator('.access-error').inner_text())

    def test_access_dialog_handles_long_devices_and_mobile_themes(self):
        info = {'computer': 'My computer', 'instance': 'a1b2c3d4', 'lan': True, 'code': 'ABCD-EFGH',
                'urls': ['http://computer.local:4870/'], 'tailnet': None, 'qr': None,
                'pending': [{'id': 'a'*64, 'name': '<script>' + 'A'*52, 'pairCode': 'ABCDEF', 'ip': '192.168.1.20'}],
                'authorized': [{'id': 'b'*64, 'name': 'Borrowed computer', 'expires': '2026-12-01T10:00:00Z'}]}
        self.page.route('**/api/access', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(info)))
        self.open_access()
        self.assertEqual(self.page.locator('.access-device script').count(), 0)
        self.assertIn('ABC-DEF', self.page.locator('.access-pair-code').inner_text())
        for theme in ['light', 'dark']:
            self.page.evaluate("theme => window.mydashSetThemeMode(theme)", theme)
            for width in [320, 390, 1280]:
                self.page.set_viewport_size({'width': width, 'height': 900})
                self.assertLessEqual(self.page.locator('dialog.access-dlg').evaluate('(e)=>e.scrollWidth-e.clientWidth'), 1)
                self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'), width)
                self.assertGreaterEqual(self.page.locator('.access-switch').bounding_box()['height'], 34)
        self.shot('lan-owner-authorization')

    def test_access_reset_requires_confirmation(self):
        self.post('/api/access', {'action': 'set', 'enabled': True})
        self.addCleanup(lambda: self.post('/api/access', {'action': 'set', 'enabled': False}))
        self.open_access()
        code = self.page.locator('.ad-code').inner_text()
        self.page.locator('[data-access=reset]').click()
        self.page.wait_for_selector('[data-reset-go]')
        self.page.keyboard.press('Escape')
        self.assertEqual(self.page.locator('.ad-code').inner_text(), code)
        self.page.locator('[data-access=reset]').click()
        self.page.locator('[data-reset-go]').click()
        self.page.wait_for_function('(old) => document.querySelector(".ad-code").textContent !== old', arg=code)

    def test_lan_browser_pairing_approval_revoke_and_logout(self):
        ip = subprocess.check_output(['node', '--input-type=module', '-e',
            "import {lanAddresses} from './lib/lan.mjs'; console.log(lanAddresses()[0]||'')"], cwd=ROOT, env=self.env, text=True).strip()
        if not ip: self.skipTest('No private LAN interface')
        visitor = self.browser.new_context(viewport={'width': 390, 'height': 844})
        self.addCleanup(visitor.close)
        self.addCleanup(lambda: self.post('/api/access', {'action': 'set', 'enabled': False}))
        page = visitor.new_page(); page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.open_access(); self.page.locator('#lan-toggle').check()
        self.page.wait_for_selector('.ad-code')
        code = self.page.locator('.ad-code').inner_text()
        base = self.base.replace('127.0.0.1', ip)
        response = page.goto(base + '/login#code=' + code, wait_until='domcontentloaded')
        self.assertEqual(response.status, 200, page.locator('body').inner_text())
        page.wait_for_selector('#lan-login')
        self.assertEqual(page.locator('#lan-login').count(), 1)
        page.wait_for_function("() => !location.hash")
        self.assertEqual(page.locator('[name=code]').input_value(), code)
        self.assertFalse(page.locator('[name=remember]').is_checked())
        page.locator('[name=device]').fill('My phone')
        with page.expect_navigation(wait_until='domcontentloaded') as navigation:
            page.get_by_role('button', name='Request access', exact=True).click()
        self.assertEqual(navigation.value.status, 200, page.locator('body').inner_text())
        self.assertEqual(page.locator('#lan-pair').count(), 1, page.locator('body').inner_text())
        page.wait_for_selector('#lan-pair')
        pair = page.locator('.pair-code').inner_text()
        self.page.wait_for_selector('[data-access=approve]')
        self.assertEqual(pair, self.page.locator('.access-pair-code').inner_text())
        self.shot('lan-matching-request')
        if os.environ.get('MYDASH_UI_SHOTS'):
            page.screenshot(path=str(Path(os.environ['MYDASH_UI_SHOTS']) / 'lan-visitor-pairing.png'), full_page=True)
        self.page.locator('[data-access=approve]').click()
        page.wait_for_selector('.lan-logout')
        self.page.wait_for_selector('[data-access=revoke]')
        page.locator('.lan-logout').click()
        page.wait_for_selector('#lan-login')
        self.assertEqual(len(self.post('/api/access', {'action': 'set', 'enabled': True})['authorized']), 0)
        page.locator('[name=code]').fill(code); page.locator('[name=device]').fill('Revoke test')
        page.get_by_role('button', name='Request access', exact=True).click()
        self.page.wait_for_selector('[data-access=approve]'); self.page.locator('[data-access=approve]').click()
        page.wait_for_selector('.lan-logout')
        self.page.wait_for_selector('[data-access=revoke]'); self.page.locator('[data-access=revoke]').click()
        page.goto(base + '/', wait_until='domcontentloaded'); page.wait_for_selector('#lan-login')
        self.assertNotIn('search-report', page.content())
        page.locator('[name=code]').fill(code)
        page.get_by_role('button', name='Request access', exact=True).click()
        page.wait_for_selector('#pair-cancel'); page.locator('#pair-cancel').click()
        page.wait_for_selector('#lan-login')
        self.assertEqual(self.post('/api/access', {'action': 'set', 'enabled': True})['pending'], [])

    def session_fixture(self, ident='ui-session-111', agent='claude'):
        project_dir = self.tmp / 'test'; project_dir.mkdir(exist_ok=True)
        if agent == 'claude':
            folder = self.tmp / 'claude/projects/fixture'
            rows = [{'type':'user','cwd':str(project_dir),'message':{'content':'Why this design?'}},
                    {'type':'assistant','message':{'content':[{'type':'text','text':'<script>unsafe()</script> A clear explanation.'},{'type':'tool_use','name':'Bash','input':{'command':'secret output must be hidden'}}]}},
                    {'type':'user','message':{'content':[{'type':'tool_result','content':'secret output must be hidden'}]}}]
        else:
            folder = self.tmp / 'codex/sessions/2026/11/03'
            rows = [{'type':'session_meta','payload':{'cwd':str(project_dir)}},
                    {'type':'event_msg','payload':{'type':'user_message','message':'Explain this version'}},
                    {'type':'event_msg','payload':{'type':'agent_message','message':'Codex desktop can be viewed here.'}}]
        folder.mkdir(parents=True, exist_ok=True)
        transcript = folder / (ident+'.jsonl'); transcript.write_text(''.join(json.dumps(x)+'\n' for x in rows))
        registry = self.home / 'state/agents'; registry.mkdir(parents=True,exist_ok=True)
        (registry / (ident+'.json')).write_text(json.dumps({'agent':agent,'state':'idle','at':'2026-11-03T12:00:00Z','cwd':str(project_dir),'transcript':str(transcript)}))
        self.publish('session-document', '# A document\n\nRead it here.\n\n' + '\n\n'.join('## Section '+str(n)+'\n\n'+'Reading context. '*60 for n in range(1,9)), project='test')
        extra = self.tmp / 'session-extra.md'; extra.write_text('# Other file\n\nDifferent context.')
        self.cli('publish',str(self.tmp/'session-document.md'),str(extra),'--force-project','test','--slug','session-document','--json',env={**self.env,'MYDASH_AGENT':agent})
        meta_file=self.home/'data/test/session-document/meta.json'
        meta=json.loads(meta_file.read_text()); meta['versions'][-1].update({'cwd':str(project_dir),'session':ident,'agent':agent})
        meta_file.write_text(json.dumps(meta))
        return ident

    def test_sessions_are_disabled_by_default_and_can_be_enabled_from_settings(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture()
        self.go('/p/test'); self.assertEqual(self.page.locator('[data-session-list]').count(),0)
        self.go('/settings?section=sessions')
        self.assertFalse(self.page.locator('[name=sessionsOn]').is_checked())
        self.assertTrue(self.page.locator('[name=sessionsSend]').is_disabled())
        self.page.locator('[name=sessionsOn]').check(); self.page.wait_for_function("() => !document.querySelector('[data-session-open]').hidden")
        self.page.wait_for_timeout(200)
        self.go('/p/test'); self.assertEqual(self.page.locator('[data-session-list]').count(),0)
        self.go('/p/test/session-document')
        self.page.locator('[data-article-open=conversation]').click()
        self.page.wait_for_function("() => document.querySelector('.article-messages').textContent.includes('A clear explanation')")
        self.assertIn('A clear explanation',self.page.locator('.article-messages').inner_text())
        self.assertEqual(self.page.locator('.article-messages script').count(),0)
        self.assertNotIn('secret output',self.page.locator('.article-messages').inner_text())
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_disabled())
        self.assertFalse(self.page.locator('#article-message').is_disabled())
        self.shot('sessions-mobile-readonly', full_page=False)

    def test_antigravity_conversation_takes_text_and_images_and_the_send_button_names_it(self):
        # an Antigravity conversation of the document's project: the right pane's Antigravity tab sends text and an image through the
        # internal interface (a fake language server records the body), and its send button reads "Ask Antigravity"
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident='61111111-2222-4333-8444-555555555591'
        project_dir=self.tmp/'test'; project_dir.mkdir(exist_ok=True)
        folder=self.tmp/'antigravity-data/brain'/ident/'.system_generated/logs'; folder.mkdir(parents=True,exist_ok=True)
        transcript=folder/'transcript_full.jsonl'
        transcript.write_text(json.dumps({'step_index':0,'source':'USER_EXPLICIT','type':'USER_INPUT','status':'DONE','created_at':'2026-12-12T10:00:00Z','content':'<USER_REQUEST>\nAn earlier Antigravity question\n</USER_REQUEST>'})+'\n')
        registry=self.home/'state/agents'; registry.mkdir(parents=True,exist_ok=True)
        (registry/(ident+'.json')).write_text(json.dumps({'agent':'antigravity','state':'idle','at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'cwd':str(project_dir),'workspace':str(project_dir),'transcript':str(transcript)}))
        def remove():
            (registry/(ident+'.json')).unlink(missing_ok=True); shutil.rmtree(self.tmp/'antigravity-data',ignore_errors=True)
        self.addCleanup(remove)
        ls=fake_agy.FakeAgy(); ls.ids.add(ident); self.addCleanup(ls.close)
        hub=self.tmp/'antigravity-data/daemon'; hub.mkdir(parents=True,exist_ok=True)
        (hub/'hub_1.json').write_text(json.dumps({'pid':os.getpid(),'httpPort':ls.port,'csrfToken':fake_agy.TOKEN}))
        self.assertTrue(fake_agy.wait_until_reachable(self.home),'the server never saw the fake Antigravity')
        slug='agy-ask-document'
        # published by a Codex session: the send button follows the tab and conversation the user picks; the pane's entry stays "Ask agent"
        self.publish(slug,'# A document for two agents\n\nRead it here.\n',project='test',agent='codex')
        meta_file=self.home/'data/test'/slug/'meta.json'
        meta=json.loads(meta_file.read_text()); meta['versions'][-1].update({'cwd':str(project_dir),'agent':'codex'}); meta_file.write_text(json.dumps(meta))
        png=bytes([137,80,78,71,13,10,26,10,0,0,0,13])+b'IHDR'+bytes([0,0,0,2,0,0,0,2,8,6,0,0,0])+b'demo-pixels'
        image=self.tmp/'demo.png'; image.write_bytes(png)
        self.page.set_viewport_size({'width':1440,'height':900}); self.go('/p/test/'+slug)
        self.assertEqual(self.page.locator('#article-rail').get_attribute('data-ask-label'),'Ask agent')
        self.choose_article_session(ident,'antigravity')
        self.assertEqual(self.page.locator('[data-article-switch]').get_attribute('data-session-id'),ident)
        self.assertEqual(self.page.locator('#article-rail').get_attribute('data-ask-label'),'Ask agent')
        self.page.wait_for_function("() => document.querySelector('.article-messages').textContent.includes('An earlier Antigravity question')",timeout=15000)
        self.page.wait_for_selector('#article-message',state='visible')
        self.assertFalse(self.page.locator('[data-article-add-image]').is_hidden())     # the image button
        self.assertEqual(self.page.locator('#article-compose [type=submit]').inner_text(),'Ask Antigravity')
        self.page.locator('#article-image-files').set_input_files(str(image))
        self.page.wait_for_selector('.article-image-preview img')
        self.page.locator('#article-message').fill('What colour is this?')
        self.page.locator('#article-compose [type=submit]').click()
        sends=ls.wait_for_send(1)
        import base64
        self.assertEqual(sends,[{'cascadeId':ident,'items':[{'text':'What colour is this?'}],'media':[{'mimeType':'image/png','inlineData':base64.b64encode(png).decode()}]}])

    def test_article_agent_tabs_isolate_drafts_quotes_sessions_and_versions(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        c=self.session_fixture('article-claude-111'); x=self.session_fixture('article-codex-111','codex')
        c2=self.session_fixture('article-claude-222')
        self.page.set_viewport_size({'width':1600,'height':1000})
        self.go('/p/test/session-document')
        # the pane connects to the session that published the document (the last fixture, Claude Code), not to the newest one
        self.assertEqual(self.page.locator('[data-article-switch]').get_attribute('data-session-id'),c2)
        self.assertTrue(self.page.locator('[data-article-target-title]').inner_text().startswith('Claude Code'))
        self.assertEqual(self.page.locator('.article-modes, [data-article-agent]').count(),0)
        self.open_article_composer(); self.page.locator('#article-message').fill('Claude draft')
        self.page.locator('.sheet p').first.evaluate("e=>{const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r)}")
        self.page.locator('[data-article-quote]').click()
        self.assertFalse(self.page.locator('.article-quote').is_hidden())
        self.choose_article_session(x)
        self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.assertTrue(self.page.locator('.article-quote').is_hidden())
        self.open_article_composer(); self.page.locator('#article-message').fill('Codex draft')
        self.choose_article_session(c2)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Claude draft')
        self.assertFalse(self.page.locator('.article-quote').is_hidden())
        self.choose_article_session(c)
        self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.open_article_composer(); self.page.locator('#article-message').fill('Other session draft')
        self.choose_article_session(c2)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Claude draft')
        self.page.reload(); self.page.wait_for_selector('#article-message',state='attached')
        self.assertEqual(self.page.locator('#article-message').input_value(),'Claude draft')
        self.page.locator('.tabs a').filter(has_text='session-extra.md').click()
        self.page.wait_for_selector('#article-message',state='attached'); self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.page.locator('.tabs a').filter(has_text='session-document.md').click()
        self.page.wait_for_selector('#article-message',state='attached'); self.assertEqual(self.page.locator('#article-message').input_value(),'Claude draft')
        version=self.page.locator('body').get_attribute('data-version')
        self.go('/p/test/session-document?v='+str(int(version)-1))
        self.assertEqual(self.page.locator('#article-message').input_value(),'')
        # an old version without a recorded publisher does not borrow another version's session: nothing is connected, the draft box is its own
        self.assertEqual(self.page.locator('[data-article-switch]').get_attribute('data-session-id'),'')
        self.assertTrue(self.page.locator('[data-article-missing]').is_visible())
        self.go('/p/test/session-document')
        current=self.page.locator('body').get_attribute('data-version')
        self.open_article_composer(); self.page.locator('#article-message').fill('Keep this version')
        self.publish('session-document','# New document\n\nUpdated context.',project='test')
        self.page.wait_for_selector('.version-update')
        self.assertEqual(self.page.locator('body').get_attribute('data-version'),current)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep this version')

    def test_article_contents_anchor_composer_and_mobile_focus(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture('article-layout-111')
        self.page.set_viewport_size({'width':1600,'height':900}); self.go('/p/test/session-document')
        self.open_article_drawer()
        self.assertTrue(self.page.locator('.article-conversation').is_visible())   # the sheet holds the conversation only; contents and comments are dialogs
        self.page.keyboard.press('Escape')
        self.show_article_conversation()
        self.page.keyboard.press('Escape'); self.page.set_viewport_size({'width':1600,'height':900})
        self.page.evaluate('window.scrollTo(0,1000)'); self.page.wait_for_timeout(100)
        self.open_article_composer(); rect=self.page.locator('.article-compose-actions button:visible').bounding_box()
        self.assertLessEqual(rect['y']+rect['height'],900)
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),1600)
        self.shot('article-sidebar-desktop', full_page=False)
        self.page.set_viewport_size({'width':390,'height':844})
        self.page.evaluate('window.scrollTo(0,0)')
        self.page.locator('[data-article-open=conversation]').click()
        self.assertEqual(self.page.locator('#article-rail').get_attribute('role'),'dialog')
        self.assertTrue(self.page.locator('.doc-main').evaluate('e=>e.inert'))
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),390)
        self.shot('article-sidebar-mobile', full_page=False)
        self.page.keyboard.press('Escape')
        self.page.locator('.fp-doc-bar [data-sheet=toc]').click()   # contents: its own dialog; choosing a heading closes it
        self.page.locator('#doc-sheet-toc .toc a').first.click()
        self.assertFalse(self.page.locator('#article-rail').is_visible())
        self.assertFalse(self.page.locator('#doc-sheet-toc').is_visible())
        self.assertFalse(self.page.locator('.doc-main').evaluate('e=>e.inert'))
        self.page.locator('[data-article-open=conversation]').click(); self.page.keyboard.press('Escape')
        self.assertEqual(self.page.evaluate('document.activeElement.dataset.articleOpen'),'conversation')
        self.page.set_viewport_size({'width':320,'height':568})
        self.page.locator('[data-article-open=conversation]').click()
        self.open_article_composer(); rect=self.page.locator('.article-compose-actions button:visible').bounding_box()
        self.assertLessEqual(rect['y']+rect['height'],568)
        self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),320)
        self.page.keyboard.press('Escape')
        self.page.set_viewport_size({'width':1366,'height':550})
        self.assertFalse(self.page.locator('#article-rail').is_visible())
        self.page.locator('.fp-doc-tools [data-tool=rail]').click()   # on a laptop the toolbar's conversation button opens the drawer
        self.open_article_composer(); rect=self.page.locator('.article-compose-actions button:visible').bounding_box()
        self.assertLessEqual(rect['y']+rect['height'],550)


    def test_short_laptop_readonly_prioritizes_messages_and_keeps_folded_draft(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture('article-air-111')
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        self.page.wait_for_selector('.article-messages .session-message')
        self.assertTrue(self.page.locator('.article-compose').is_hidden())
        self.assertGreater(self.page.locator('.article-messages').bounding_box()['height'],330)
        self.shot('laptop-compact',full_page=False)
        self.page.locator('[data-article-compose-toggle]').click()
        self.open_article_composer(); self.page.locator('#article-message').fill('A compact laptop draft')
        self.page.locator('[data-article-compose-toggle]').click()
        self.assertTrue(self.page.locator('.article-compose').is_hidden())
        self.page.wait_for_timeout(3100)
        self.assertTrue(self.page.locator('.article-compose').is_hidden())
        self.page.reload();self.page.wait_for_selector('[data-article-switch]')
        self.assertTrue(self.page.locator('.article-compose').is_hidden())
        self.page.locator('[data-article-compose-toggle]').click()
        self.assertEqual(self.page.locator('#article-message').input_value(),'A compact laptop draft')
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_disabled())
        self.shot('laptop-draft',full_page=False)

    def test_laptop_conversation_expands_and_restores_article_focus(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture('article-focus-111')
        self.page.set_viewport_size({'width':1280,'height':650});self.go('/p/test/session-document')
        self.assertEqual(self.page.locator('[data-article-expand]').count(),1)
        self.page.evaluate('window.scrollTo(0,700)');self.page.wait_for_timeout(100)
        scroll=self.page.evaluate('window.scrollY')
        trigger=self.page.locator('[data-article-expand]').bounding_box()
        self.page.mouse.click(trigger['x']+trigger['width']/2,trigger['y']+trigger['height']/2)
        self.assertEqual(self.page.locator('#article-rail').get_attribute('role'),'dialog')
        self.assertTrue(self.page.locator('.doc-main').evaluate('e=>e.inert'))
        rect=self.page.locator('#article-rail').bounding_box()
        self.assertGreater(rect['width'],700);self.assertLessEqual(rect['y']+rect['height'],650)
        self.assertGreater(self.page.locator('.article-messages').bounding_box()['height'],350)
        self.shot('laptop-expanded',full_page=False)
        self.page.keyboard.press('Shift+Tab')
        self.assertTrue(self.page.evaluate('document.activeElement.hasAttribute("data-article-compose-toggle")'))
        self.page.keyboard.press('Escape')
        self.assertIsNone(self.page.locator('#article-rail').get_attribute('role'))
        self.assertFalse(self.page.locator('.doc-main').evaluate('e=>e.inert'))
        self.assertEqual(self.page.evaluate('document.activeElement.hasAttribute("data-article-expand")'),True)
        self.assertAlmostEqual(self.page.evaluate('window.scrollY'),scroll,delta=2)

    def test_article_has_one_flat_tab_row_and_migrates_existing_drafts(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('article-flat-111')
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        self.open_article_drawer(1000,650)
        # one flat row of tabs: one per agent, then 批注 (the agent is the tab; the session picker only lists that agent's sessions)
        self.assertEqual(self.page.locator('#article-rail [role=tablist]').count(),1)
        tabs=self.page.locator('#article-rail [role=tab]')
        self.assertEqual([re.sub(r'\d+$','',x) for x in tabs.evaluate_all('es=>es.map(e=>e.getAttribute("aria-label")||e.innerText)')],['Claude Code','Codex','Antigravity','Comments'])   # one tab per agent, then Comments (which carries the open count)
        rects=[b for b in (tabs.nth(i).bounding_box() for i in range(4)) if b]   # in the sheet (below 1024px) 批注 is a dialog, so only the three agent tabs show
        self.assertEqual(len(rects),3)
        self.assertEqual(self.page.locator('[data-article-switch]').get_attribute('data-session-id'),ident)
        self.assertGreater(self.page.locator('.article-messages').bounding_box()['height'],350)
        data=json.loads(self.page.locator('#article-session-data').text_content())
        prefix='mydash.article.'+json.dumps([data['id'],data['v'],data['file']],separators=(',',':'))
        self.page.add_init_script('sessionStorage.setItem('+json.dumps(prefix+'.selection')+',JSON.stringify('+json.dumps({'mode':'conversation','agent':'claude','claude':ident})+'));sessionStorage.setItem('+json.dumps(prefix+'.claude.'+ident)+',JSON.stringify({text:"Existing two-level draft",composeOpen:true}));')
        self.page.reload();self.open_article_drawer(1000,650);self.page.wait_for_selector('#article-message')
        self.assertEqual(self.page.locator('#article-message').input_value(),'Existing two-level draft')
        self.assertTrue(self.page.locator('.article-conversation').is_visible())
        # on a desktop (all tabs shown) End moves focus and selection to 批注, Home back to the first agent's tab, and the draft stays
        self.page.keyboard.press('Escape');self.page.set_viewport_size({'width':1440,'height':900});self.page.wait_for_selector('#article-rail [data-aside-tab=comments]',state='visible')
        selected=lambda:self.page.evaluate("()=>[document.activeElement.id,[...document.querySelectorAll('#article-rail [role=tab][aria-selected=true]')].map(e=>e.id)]")
        self.page.locator('[data-aside-tab=claude]').focus()
        self.page.keyboard.press('End');self.assertEqual(selected(),['aside-tab-comments',['aside-tab-comments']])
        self.assertTrue(self.page.locator('#article-comments-pane').is_visible())
        self.page.keyboard.press('Home');self.assertEqual(selected(),['aside-tab-claude',['aside-tab-claude']])
        self.assertTrue(self.page.locator('.article-conversation').is_visible())
        self.assertEqual(self.page.locator('#article-message').input_value(),'Existing two-level draft')

    def test_readonly_conversation_explains_questions_and_copy_without_sending(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture('article-question-111');sent=[]
        transcript=self.tmp/'claude/projects/fixture/article-question-111.jsonl'
        rows=[json.loads(line) for line in transcript.read_text().splitlines()]
        rows[0]['message']['content']="# Files mentioned by the user:\n\n## screenshot.png: /Users/private/screenshot.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\nExplain the design."
        transcript.write_text(''.join(json.dumps(row)+'\n' for row in rows))
        self.page.add_init_script("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copiedQuestion=text},configurable:true})")
        self.page.route('**/api/sessions/send',lambda r:(sent.append(r.request.post_data_json),r.fulfill(status=403,content_type='application/json',body='{}')))
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        self.assertEqual(self.page.locator('[data-article-compose-toggle]').inner_text(),'Record a question')
        self.assertTrue(self.page.locator('[data-article-quote]').is_hidden())
        self.assertEqual(self.page.locator('.article-compose-summary').inner_text(),'Sync only')
        self.page.locator('[data-article-send-help]').click()
        self.assertIn('turned off',self.page.locator('#article-send-reason').inner_text())
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.page.wait_for_function("()=>document.querySelector('#article-send-reason').textContent.includes('turn on Remote Control in its details')")
        self.page.locator('[data-article-send-help]').click()
        self.assertEqual(self.page.locator('.session-speaker').last.inner_text(),'Claude Code')
        self.assertNotIn('Files mentioned by the user',self.page.locator('.article-messages').inner_text())
        self.assertEqual(self.page.locator('.session-attachments').inner_text(),'1 attachment')
        self.assertNotEqual(self.page.locator('.article-conversation').evaluate('e=>getComputedStyle(e).backgroundColor'),'rgba(0, 0, 0, 0)')
        self.page.locator('.sheet p').first.evaluate("e=>{const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r)}")
        self.page.locator('[data-article-quote]').click()
        self.assertEqual(self.page.locator('.article-quote blockquote').inner_text(),'Read it here.')
        self.assertTrue(self.page.locator('[data-article-quote]').is_hidden())
        self.page.locator('#article-message').fill('Please explain this passage.')
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_hidden())
        self.page.locator('[data-article-copy]').click()
        self.assertIn('Please explain this passage.',self.page.evaluate('window.copiedQuestion'))
        self.assertIn('Read it here.',self.page.evaluate('window.copiedQuestion'))
        self.assertNotIn('session-document.md',self.page.evaluate('window.copiedQuestion'))
        self.assertEqual(sent,[])
        self.page.evaluate("Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});document.execCommand=command=>{window.copyFallback={command,text:document.activeElement.value};return true}")
        self.page.locator('[data-article-copy]').click()
        self.assertEqual(self.page.evaluate('window.copyFallback.command'),'copy')
        self.assertIn('Please explain this passage.',self.page.evaluate('window.copyFallback.text'))
        self.assertEqual(self.page.locator('#article-message').input_value(),'Please explain this passage.')
        self.shot('conversation-question-editor',full_page=False)

    def test_codex_app_send_waits_for_completion_and_can_cancel_a_queue(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('app-ui-native-111','codex')
        stage={'state':None,'text':'Explain this article','calls':0,'cancel':0}
        def chat(route):
            deliveries=[] if stage['state'] is None else [{'nonce':'abc1234567890','state':stage['state'],'text':stage['text'],'label':{'queued':'Queued. Waiting for Codex App to finish its current turn.','working':'Codex is working. Waiting for its reply…','completed':'Codex has finished replying.','cancelled':'Queued message cancelled.'}[stage['state']]}]
            route.fulfill(json={'session':{'canSend':True,'transport':'codex-app','sendReason':None,'deliveries':deliveries},'stateLabel':'Working','html':'<article class="session-msg"><p><strong>Interim</strong> update</p></article>'})
        self.page.route('**/api/sessions/'+ident,chat)
        def send(route):
            stage['calls']+=1;stage['state']='queued';route.fulfill(status=202,json={'ok':True,'transport':'codex-app','delivery':{'state':'queued','label':'Queued. Waiting for Codex App to finish its current turn.'}})
        def cancel(route):
            stage['cancel']+=1;stage['state']='cancelled';route.fulfill(json={'ok':True})
        self.page.route('**/api/sessions/send',send);self.page.route('**/api/sessions/cancel',cancel)
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document');self.show_article_conversation()
        self.page.wait_for_function("()=>!document.querySelector('#article-compose').hidden")
        self.page.locator('#article-message').fill(stage['text']);self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_function("()=>document.querySelector('.article-delivery').textContent.includes('Queued.')")
        self.assertEqual(stage['calls'],1);self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.page.locator('[data-article-cancel-delivery]').click();self.page.wait_for_function("()=>document.querySelector('.article-delivery').textContent.includes('cancelled')");self.assertEqual(stage['cancel'],1)
        stage['state']='working';self.page.wait_for_function("()=>document.querySelector('.article-delivery').textContent.includes('Waiting for its reply')")
        self.assertNotIn('finished replying',self.page.locator('.article-delivery').inner_text())
        self.shot('codex-app-working',full_page=False)
        stage['state']='completed';self.page.wait_for_function("()=>document.querySelector('.article-delivery').textContent.includes('finished replying')")
        self.assertNotIn('Queued.',self.page.locator('.article-send-status').inner_text())
        self.page.reload();self.page.wait_for_function("()=>document.querySelector('.article-delivery').textContent.includes('finished replying')")

    def delivery_notice_fixture(self, standalone=False):
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions': {'enabled': False, 'send': False}}))
        ident=self.session_fixture('notice-lifecycle-111','codex')
        rows=[{'nonce':'notice-message-111','state':'working','label':'Codex is working. Waiting for its reply…','text':'A fixture question','transport':'codex-app','updatedAt':int(time.time()*1000)}]
        actions=[]
        self.page.route('**/api/sessions/'+ident,lambda r:r.fulfill(json={'session':{'canSend':True,'transport':'codex-app','deliveries':rows},'stateLabel':'Idle','html':'<p>Original conversation is retained.</p>'}))
        self.page.route('**/api/sessions/cancel',lambda r:(actions.append(r.request.post_data_json),r.fulfill(json={'ok':True})))
        self.page.set_viewport_size({'width':1366,'height':700})
        self.go('/sessions/'+ident if standalone else '/p/test/session-document')
        if not standalone:self.show_article_conversation()
        self.page.wait_for_selector('.delivery-item')
        return rows,actions

    def test_completed_delivery_notice_auto_hides_without_a_new_poll_and_stays_hidden_after_reload(self):
        rows,actions=self.delivery_notice_fixture()
        rows[0].update({'state':'completed','label':'Codex has finished replying.','updatedAt':int(time.time()*1000)})
        self.page.wait_for_function('()=>document.querySelector(".delivery-item")?.dataset.state==="completed"')
        self.page.wait_for_selector('.article-delivery',state='hidden',timeout=10000)
        self.page.reload();self.page.wait_for_timeout(500)
        self.assertTrue(self.page.locator('.article-delivery').is_hidden())
        self.assertIn('Original conversation',self.page.locator('.article-messages').inner_text())
        self.assertEqual(actions,[])

    def test_dismissal_hides_working_notice_without_cancelling_and_new_errors_can_reappear(self):
        rows,actions=self.delivery_notice_fixture()
        self.page.locator('#article-message').fill('Keep my draft')
        self.page.locator('[data-delivery-dismiss]').click()
        self.page.wait_for_timeout(3300)
        self.assertEqual(self.page.locator('.delivery-item').count(),0)
        self.assertEqual(actions,[])
        self.page.reload();self.page.wait_for_timeout(400)
        self.assertEqual(self.page.locator('.delivery-item').count(),0)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep my draft')
        self.page.locator('[data-delivery-show]').click()
        self.page.wait_for_selector('.delivery-item')
        self.page.locator('[data-delivery-dismiss]').click()
        rows[0].update({'state':'uncertain','label':'Delivery unconfirmed. Check the original App.'})
        self.page.wait_for_function('()=>document.querySelector(".delivery-item")?.dataset.state==="uncertain"')
        self.assertTrue(self.page.locator('[data-article-cancel-delivery]').is_visible())
        self.page.wait_for_timeout(5500)
        self.assertTrue(self.page.locator('.delivery-item[data-state=uncertain]').is_visible())
        self.assertEqual(actions,[])
        self.shot('delivery-notice-dismissible',full_page=False)
        self.page.locator('[data-delivery-dismiss]').click()
        rows.append({'nonce':'notice-message-222','state':'queued','label':'Another message queued','text':'Another fixture question','transport':'codex-app'})
        self.page.wait_for_selector('.delivery-item[data-nonce=notice-message-222]')
        self.assertEqual(actions,[])

    def test_standalone_notice_can_close_and_old_completed_messages_are_not_replayed(self):
        rows,actions=self.delivery_notice_fixture(standalone=True)
        self.page.locator('[data-delivery-dismiss]').click()
        self.assertEqual(self.page.locator('.delivery-item').count(),0)
        self.assertEqual(actions,[])
        rows[0].update({'state':'completed','label':'Codex has finished replying.','updatedAt':int(time.time()*1000)-60000})
        self.page.reload();self.page.wait_for_timeout(500)
        self.assertTrue(self.page.locator('.session-deliveries').is_hidden())

    def test_every_pending_delivery_remains_actionable_after_a_later_message_is_cancelled(self):
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}})
        self.addCleanup(lambda: self.post('/api/settings', {'terminalSessions': {'enabled': False, 'send': False}}))
        ident = self.session_fixture('queue-review-111', 'codex')
        rows = [{'nonce': 'first-message-111', 'state': 'uncertain', 'text': 'First question', 'label': 'First unconfirmed', 'transport': 'codex-app'}, {'nonce': 'second-message-222', 'state': 'queued', 'text': 'Second question', 'label': 'Second queued', 'transport': 'codex-app'}]
        requests = []
        self.page.route('**/api/sessions/' + ident, lambda r: r.fulfill(json={'session': {'canSend': True, 'transport': 'codex-app', 'deliveries': rows}, 'stateLabel': 'Working', 'html': '<p>Reply</p>'}))
        def cancel(route):
            body = route.request.post_data_json; requests.append(body)
            row = next(x for x in rows if x['nonce'] == body['nonce']); row['state'] = 'stopped' if body.get('stopWaiting') else 'cancelled'; row['label'] = row['state']
            route.fulfill(json={'ok': True})
        self.page.route('**/api/sessions/cancel', cancel)
        self.page.set_viewport_size({'width': 1366, 'height': 700}); self.go('/p/test/session-document'); self.show_article_conversation()
        self.page.locator('[data-article-cancel-delivery][data-nonce="second-message-222"]').click()
        first = self.page.locator('[data-article-cancel-delivery][data-nonce="first-message-111"]')
        first.wait_for(state='visible'); first.click()
        self.page.wait_for_function('() => !document.querySelector("[data-article-cancel-delivery]")')
        self.assertEqual([r['nonce'] for r in requests], ['second-message-222', 'first-message-111'])
        self.assertTrue(requests[-1]['stopWaiting'])

    def test_image_storage_cleanup_has_explicit_scope_and_preserves_current_work(self):
        info = {'usedBytes': 4096, 'maxBytes': 268435456, 'count': 3, 'unused': 1, 'completed': 1, 'inUse': 1}
        requests = []
        def storage(route):
            if route.request.method == 'POST':
                requests.append(route.request.post_data_json); info['count'] -= 1; info['unused'] = 0
            route.fulfill(json=info)
        self.page.route('**/api/session-image-storage', storage)
        self.go('/settings?section=sessions')
        self.page.wait_for_selector('[data-image-storage-status]')
        self.page.on('dialog', lambda d: d.accept())
        self.page.locator('[data-image-clean="unused"]').click()
        self.page.wait_for_function('() => !document.querySelector("[data-image-clean=unused]").disabled')
        self.assertEqual(requests[0], {'action': 'clean', 'includeCompleted': False})
        self.assertIn('Queued', self.page.locator('[data-image-storage]').inner_text())

    def test_codex_images_preview_reload_remove_and_send_without_article_prefix(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('app-image-ui-111','codex');sent=[];uploads=[]
        import base64
        png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZfoAAAAASUVORK5CYII=')
        def chat(route):route.fulfill(json={'session':{'canSend':True,'transport':'codex-app','deliveries':[]},'stateLabel':'Idle','html':'<p>Ready</p>'})
        def upload(route):
            n=len(uploads)+1;uploads.append(route.request.post_data_json);route.fulfill(json={'ok':True,'image':{'id':str(n)*40,'name':route.request.post_data_json['name'],'mime':'image/png','size':8,'url':'/api/session-images/'+str(n)*40}})
        def send(route):sent.append(route.request.post_data_json);route.fulfill(status=202,json={'ok':True,'transport':'codex-app','delivery':{'label':'Queued'}})
        self.page.route('**/api/sessions/'+ident,chat);self.page.route('**/api/sessions/images',upload);self.page.route('**/api/sessions/send',send)
        self.page.route('**/api/session-images/*',lambda route:route.fulfill(content_type='image/png',body=png))
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document');self.show_article_conversation()
        self.page.locator('[data-article-add-image]').wait_for(state='visible')
        self.page.locator('#article-image-files').set_input_files({'name':'screenshot.png','mimeType':'image/png','buffer':png})
        self.page.wait_for_selector('.article-image-preview img');self.page.locator('#article-message').fill('Only my words')
        self.page.reload();self.page.wait_for_selector('.article-image-preview img');self.assertEqual(self.page.locator('#article-message').input_value(),'Only my words')
        self.shot('codex-images-desktop',full_page=False)
        self.page.locator('[data-remove-image]').click();self.assertEqual(self.page.locator('.article-image-preview img').count(),0)
        self.page.locator('#article-image-files').set_input_files({'name':'screenshot.png','mimeType':'image/png','buffer':png});self.page.wait_for_selector('.article-image-preview img')
        self.page.locator('.article-compose [type=submit]').click();self.page.wait_for_function("()=>document.querySelector('#article-message').value===''")
        self.assertEqual(sent[0]['text'],'Only my words');self.assertEqual(len(sent[0]['images']),1);self.assertEqual(self.page.locator('.article-image-preview img').count(),0)
        self.page.locator('#article-image-files').set_input_files({'name':'only-image.png','mimeType':'image/png','buffer':png});self.page.wait_for_selector('.article-image-preview img')
        self.page.set_viewport_size({'width':390,'height':844});self.page.locator('[data-article-open=conversation]').click();self.shot('codex-images-mobile',full_page=False)
        self.page.locator('.article-compose [type=submit]').click();self.page.wait_for_timeout(100)
        self.assertEqual(sent[-1]['text'],'');self.assertEqual(len(sent[-1]['images']),1)

    def test_readonly_claude_explains_why_and_the_picker_switches_to_codex_without_sending(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        readonly=self.session_fixture('readonly-claude-111');codex=self.session_fixture('available-codex-111','codex');sent=[]
        self.page.route('**/api/sessions/'+codex,lambda route:route.fulfill(json={'session':{'canSend':True,'transport':'codex-app','deliveries':[]},'stateLabel':'Idle','html':'<p>Connected</p>'}))
        self.page.route('**/api/sessions/send',lambda route:(sent.append(route.request.post_data_json),route.fulfill(json={'ok':True})))
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document');self.choose_article_session(readonly)   # the document was published by the Codex session; pick the read-only Claude one
        self.page.wait_for_function("()=>document.querySelector('#article-send-reason').textContent.includes('turn on Remote Control in its details')")
        self.assertTrue(self.page.locator('#article-send-reason').is_visible())
        self.open_article_composer();self.page.locator('#article-message').fill('Keep this Claude draft')
        self.choose_article_session(codex);self.page.wait_for_function("()=>!document.querySelector('.article-compose [type=submit]').disabled")
        self.assertEqual(self.page.locator('#article-rail').get_attribute('data-agent'),'codex');self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.choose_article_session(readonly);self.assertEqual(self.page.locator('#article-message').input_value(),'Keep this Claude draft');self.assertEqual(sent,[])
        self.shot('claude-readonly-explanation',full_page=False)

    def test_codex_conversation_without_a_mydash_hook_entry_is_discovered_for_the_article(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture('discovery-old-claude')
        ident='discovery-prehook-codex-111';folder=self.tmp/'codex/sessions/2026/11/03';folder.mkdir(parents=True,exist_ok=True)
        file=folder/('rollout-2026-11-03-'+ident+'.jsonl')
        rows=[{'type':'session_meta','payload':{'id':ident,'cwd':str(self.tmp/'test'),'source':'vscode'}}, {'type':'event_msg','payload':{'type':'user_message','message':'An existing App conversation'}}]
        file.write_text(''.join(json.dumps(x)+'\n' for x in rows));self.addCleanup(lambda:file.unlink(missing_ok=True))
        self.page.route('**/api/sessions/'+ident,lambda route:route.fulfill(json={'session':{'canSend':True,'transport':'codex-app','deliveries':[]},'stateLabel':'Idle','html':'<p>Existing App conversation found</p>'}))
        self.page.set_viewport_size({'width':1366,'height':650})
        self.go('/p/test/session-document');self.choose_article_session(ident)   # the discovered session is listed with the folder's others
        self.page.wait_for_function("()=>document.querySelector('.article-messages').textContent.includes('Existing App conversation found')",timeout=15000)
        self.assertFalse((self.home/'state/agents'/(ident+'.json')).exists())
        self.assertEqual(self.page.locator('[data-article-send-help]').inner_text(),'Connected to Codex App')

    def test_shared_codex_daemon_exposes_its_actual_source_and_readonly_reason(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('daemon-browser-111','codex');mode={'connected':True};sent=[]
        def chat(route):
            route.fulfill(json={'session':{'canSend':mode['connected'],'canConnect':False,'sendReason':None if mode['connected'] else 'daemon_readonly','connectionSource':'daemon','transport':'codex-app' if mode['connected'] else None,'deliveries':[]},'stateLabel':'Idle','html':'<p>Original daemon conversation</p>'})
        self.page.route('**/api/sessions/'+ident,chat)
        self.page.route('**/api/sessions/send',lambda route:sent.append(route.request.post_data_json))
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document');self.assert_article_session(ident)
        self.page.wait_for_function("()=>document.querySelector('[data-article-send-help]').textContent==='Connected to the original Codex session'")
        self.page.locator('#article-message').fill('Preserve my draft')
        mode['connected']=False
        self.page.wait_for_function("()=>document.querySelector('#article-send-reason').textContent.includes('does not allow direct input')",timeout=15000)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Preserve my draft')
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_disabled());self.assertEqual(sent,[])

    def test_busy_codex_distinguishes_steer_from_send_after_the_turn(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('busy-codex-timing-111','codex')
        turn='22222222-2222-4222-8222-222222222222'
        source='daemon'
        posted=[]
        def chat(route):
            route.fulfill(json={'session':{'agent':'codex','state':'busy','canSend':True,'transport':'codex-app',
                'connectionSource':source,'steerTurnId':turn if source=='daemon' else None},
                'stateLabel':'Working','html':'<p>Active Codex turn</p>'})
        def send(route):
            posted.append(route.request.post_data_json)
            route.fulfill(status=409,json={'error':'This turn changed. Your draft is kept.'})
        self.page.route('**/api/sessions/'+ident,chat)
        self.page.route('**/api/sessions/send',send)
        self.page.set_viewport_size({'width':1366,'height':820})
        self.go('/p/test/session-document')
        self.assert_article_session(ident)
        steer=self.page.locator('[data-codex-steer]')
        draft=self.page.locator('#article-message')
        draft.fill('Keep this follow-up')
        steer.click()
        self.page.wait_for_function("()=>document.querySelector('.article-send-status').textContent.includes('turn changed')")
        self.assertEqual(posted[0]['expectedTurnId'],turn)
        self.assertEqual(draft.input_value(),'Keep this follow-up')
        source='queue'
        self.page.locator('[data-steer-unavailable]').wait_for(state='visible')
        self.assertTrue(steer.is_disabled())
        after=self.page.locator('.article-compose [type=submit]')
        self.assertEqual(after.inner_text(),'Send after this turn')
        after.click()
        self.page.wait_for_function("()=>document.querySelector('.article-send-status').textContent.includes('turn changed')")
        self.assertEqual(len(posted),2)
        self.assertNotIn('expectedTurnId',posted[1])
        self.assertNotEqual(posted[0]['nonce'],posted[1]['nonce'])

    def test_claude_tmux_send_tracks_receipt_and_reply_and_exposes_only_a_valid_app_link(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('claude-tmux-browser-111');sent=[];delivery=[]
        def chat(route):
            route.fulfill(json={'session':{'canSend':True,'transport':'tmux','appUrl':'claude://code/session_testShared123','deliveries':delivery},'stateLabel':'Idle','html':'<p>Claude original conversation</p>'})
        self.page.route('**/api/sessions/'+ident,chat)
        def send(route):
            body=route.request.post_data_json;sent.append(body);delivery.append({'nonce':body['nonce'],'state':'waiting_receipt','text':body['text'],'label':'Waiting for receipt'})
            route.fulfill(json={'ok':True,'transport':'tmux','delivery':'terminal'})
        self.page.route('**/api/sessions/send',send)
        self.page.set_viewport_size({'width':1366,'height':650})
        self.go('/p/test/session-document');self.assert_article_session(ident)
        self.page.wait_for_function("()=>document.querySelector('[data-article-send-help]').textContent.includes('original tmux')")
        self.page.locator('[data-article-details]').click()
        self.assertEqual(self.page.locator('[data-article-session-detail] a').get_attribute('href'),'claude://code/session_testShared123')
        self.open_article_composer();self.page.locator('#article-message').fill('Only this question');self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_function("()=>document.querySelector('.article-delivery p').textContent==='Waiting for receipt'")
        self.assertEqual(sent[0]['text'],'Only this question');self.assertEqual(self.page.locator('#article-message').input_value(),'')
        delivery[-1].update({'state':'completed','label':'Claude Code replied.'})
        self.page.wait_for_function("()=>document.querySelector('.article-delivery p').textContent==='Claude Code replied.'",timeout=10000)
        self.assertTrue(self.page.locator('[data-article-cancel-delivery]').is_hidden())

    def test_claude_app_remote_control_has_a_send_composer_and_explains_protected_sessions(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('claude-app-remote-ui-111');state={'canSend':True,'transport':'claude-remote','deliveries':[]}
        self.page.route('**/api/sessions/'+ident,lambda route:route.fulfill(json={'session':state,'stateLabel':'Idle','html':'<p>Original App reply</p>'}))
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document');self.assert_article_session(ident)
        self.page.wait_for_function("()=>document.querySelector('[data-article-send-help]').textContent==='Connected to Claude Remote Control'")
        self.open_article_composer();self.page.locator('#article-message').fill('Keep my App draft')
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_enabled())
        state.update({'canSend':False,'sendReason':'claude_busy'})
        self.page.wait_for_function("()=>document.querySelector('#article-send-reason').textContent.includes('Send when it is idle')",timeout=10000)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep my App draft')
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_hidden())
        state.update({'canSend':False,'sendReason':'claude_trusted'})
        self.page.wait_for_function("()=>document.querySelector('#article-send-reason').textContent.includes('trusted-device verification')",timeout=10000)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep my App draft')
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_hidden())

    def picker_fixture(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        older=self.session_fixture('picker-review-111','codex');self.session_activity(older,60)
        current=self.session_fixture('picker-drawing-222','codex');self.session_activity(current,120)
        for ident,title,state in [(older,'Review code purpose and design','idle'),(current,'Analyze drawings and quantities','busy')]:
            path=self.home/'state/agents'/(ident+'.json');record=json.loads(path.read_text());record.update({'title':title,'state':state});path.write_text(json.dumps(record))
        self.page.route('**/api/sessions/picker-*',lambda r:r.fulfill(json={'session':{'canSend':True,'transport':'codex-app','deliveries':[]},'stateLabel':'Working' if r.request.url.endswith(current) else 'Idle','html':'<p>Original conversation</p>'}))
        return older,current

    def test_conversation_picker_shows_target_and_detailed_live_options(self):
        older,current=self.picker_fixture()
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        trigger=self.page.locator('[data-article-switch]');target=self.page.locator('.article-session-target')
        self.assertIn('Analyze drawings and quantities',target.inner_text())
        self.assertIn('Published from this session',target.inner_text())
        self.assertEqual(trigger.inner_text(),'Switch session ▾')
        self.assertEqual(self.page.locator('select#article-session').count(),0)
        before=self.page.locator('.article-messages').bounding_box()
        trigger.click();options=self.page.locator('#article-session [role=option]')
        busy=options.filter(has=self.page.locator('[data-session-title]',has_text='Analyze drawings and quantities')).last
        self.assertIn('Working',busy.inner_text());self.assertIn('Session that published this',busy.inner_text())
        self.assertIn('Updated',busy.inner_text());self.assertIn('drawing-222',busy.inner_text())
        self.assertIn('Codex desktop can be viewed here.',busy.inner_text())
        self.assertEqual(options.first.get_attribute('data-value'),current)   # the publisher leads, the other sessions of the folder follow
        self.assertIn(older,options.evaluate_all('es=>es.map(e=>e.dataset.value)'))
        self.assertEqual(self.page.locator('#article-session [aria-selected=true]').get_attribute('data-value'),current)
        self.assertEqual(options.locator('.article-agent-icon svg').count(),options.count())   # each row starts with its tool's icon
        self.assertEqual(before,self.page.locator('.article-messages').bounding_box())
        self.page.locator('#article-session-search').fill('review code')
        self.assertEqual(self.page.locator('#article-session [role=option]').count(),1)
        self.page.locator('#article-session [role=option]').click()
        self.assertIn('Session you chose',target.inner_text());self.assertIn('Review code purpose and design',target.inner_text())
        self.assertTrue(self.page.locator('.article-session-picker-popover').is_hidden())
        self.assertTrue(trigger.evaluate('e=>e===document.activeElement'))
        self.page.reload();self.page.wait_for_selector('[data-article-switch]')
        self.assertIn('Review code purpose and design',target.inner_text())
        self.choose_article_session(current)
        self.assertIn('Analyze drawings and quantities',target.inner_text());self.assertIn('Published from this session',target.inner_text())

    def test_open_conversation_picker_keeps_target_and_keyboard_focus_during_live_updates(self):
        older,current=self.picker_fixture()
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        self.page.locator('[data-article-switch]').click()
        self.page.locator('#article-session [data-value="'+current+'"]').focus()
        newer=self.session_fixture('picker-next-333','codex');self.session_activity(newer,180)
        p=self.home/'state/agents'/(newer+'.json');r=json.loads(p.read_text());r['title']='A newer project conversation';p.write_text(json.dumps(r))
        self.page.wait_for_selector('#article-session [data-value="'+newer+'"]')   # the live update lists the new session ...
        self.assertEqual(self.page.locator('.article-session-update, [data-article-current]').count(),0)   # ... and offers no "follow" banner
        self.assertIn('Analyze drawings and quantities',self.page.locator('[data-article-target-title]').inner_text())   # ... and never moves the target
        self.assertTrue(self.page.locator('.article-session-picker-popover').is_visible())
        self.assertEqual(self.page.evaluate('document.activeElement.dataset.value'),current)
        self.page.locator('#article-session [data-value="'+newer+'"]').click()
        self.assertIn('A newer project conversation',self.page.locator('[data-article-target-title]').inner_text())
        self.assertEqual(self.page.locator('[data-article-target-mode]').inner_text(),'Session you chose')

    def test_conversation_picker_sends_to_selected_target_and_preserves_other_drafts(self):
        older,current=self.picker_fixture()
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        self.page.locator('.article-compose').wait_for(state='visible');self.page.locator('#article-message').fill('Draft for the current conversation')
        self.choose_article_session(older)
        self.page.locator('.article-compose').wait_for(state='visible');self.page.locator('#article-message').fill('Send only to the selected conversation')
        posted=[]
        def capture(route):
            posted.append(route.request.post_data_json)
            route.fulfill(json={'ok':True,'transport':'codex-app'})
        self.page.route('**/api/sessions/send',capture)
        self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_function('()=>document.querySelector("#article-message").value===""')
        self.assertEqual(len(posted),1);self.assertEqual(posted[0]['id'],older)
        self.choose_article_session(current)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Draft for the current conversation')
        self.assertIn('Analyze drawings and quantities',self.page.locator('[data-article-target-title]').inner_text())

    def test_conversation_picker_keyboard_and_mobile_dismissal(self):
        self.picker_fixture();self.go('/p/test/session-document')
        self.page.locator('[data-article-open=conversation]').click()
        trigger=self.page.locator('[data-article-switch]');target=self.page.locator('[data-article-target-title]');trigger.focus();self.page.keyboard.press('ArrowDown')
        self.assertTrue(self.page.locator('.article-session-picker-popover').is_visible())
        self.page.locator('#article-session-search').fill('Review code purpose')
        self.page.keyboard.press('ArrowDown');self.page.keyboard.press('End');self.page.keyboard.press('Enter')
        self.assertIn('Review code purpose and design',target.inner_text())
        trigger.click();self.page.locator('#article-session-search').fill('no such conversation')
        self.assertTrue(self.page.get_by_text('No matching conversations.').is_visible())
        self.page.keyboard.press('Escape')
        self.assertTrue(self.page.locator('.article-session-picker-popover').is_hidden())
        self.assertTrue(self.page.locator('#article-rail').evaluate('e=>e.classList.contains("is-open")'))
        trigger.click();self.page.locator('[data-aside-tab=codex]').click()   # another control in the sheet (the tab that is showing): the list closes
        self.assertTrue(self.page.locator('.article-session-picker-popover').is_hidden())
        trigger.click();rect=self.page.locator('.article-session-picker-popover').bounding_box()
        self.assertGreaterEqual(rect['x'],0);self.assertLessEqual(rect['x']+rect['width'],390)
        self.assertLessEqual(rect['y']+rect['height'],844)
        self.shot('conversation-picker-mobile',full_page=False)

    def test_unloaded_codex_thread_explains_host_computer_and_can_retry_without_sending(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('unloaded-codex-111','codex');calls=[];sent=[]
        def chat(route):
            calls.append(1);route.fulfill(json={'session':{'canSend':False,'sendReason':'app_not_open','deliveries':[]},'stateLabel':'Idle','html':'<p>Saved conversation</p>'})
        self.page.route('**/api/sessions/'+ident,chat)
        self.page.route('**/api/sessions/send',lambda r:(sent.append(1),r.fulfill(status=500,json={})))
        self.page.set_viewport_size({'width':1366,'height':820});self.go('/p/test/session-document')
        self.assertIn('computer hosting FolioPier AI',self.page.locator('#article-send-reason').inner_text())
        self.open_article_composer();self.page.locator('#article-message').fill('Keep this question')
        count=len(calls);self.page.locator('[data-article-reconnect]').click()
        self.page.wait_for_function('()=>!document.querySelector("[data-article-reconnect]").disabled')
        self.assertGreater(len(calls),count);self.assertEqual(sent,[])
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep this question')

    def test_unloaded_codex_retry_restores_queue_composer_for_the_same_conversation(self):
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}})
        self.addCleanup(lambda: self.post('/api/settings', {'terminalSessions': {'enabled': False, 'send': False}}))
        ident = self.session_fixture('recheck-codex-111', 'codex')
        rechecks, sent = [], []
        def chat(route):
            if 'recheck=1' in route.request.url:
                rechecks.append(route.request.url)
            base = {'canConnect': False, 'deliveries': [], 'state': 'busy'}
            session = {**base, 'canSend': True, 'transport': 'codex-app', 'connectionSource': 'queue'} if rechecks else {
                **base, 'canSend': False, 'sendReason': 'daemon_not_loaded',
            }
            route.fulfill(json={'session': session, 'stateLabel': 'Busy', 'html': '<p>Original conversation</p>'})
        self.page.route('**/api/sessions/' + ident + '*', chat)
        self.page.route('**/api/sessions/send', lambda r: (sent.append(r.request.post_data_json),
            r.fulfill(status=202, json={'transport': 'codex-app', 'delivery': {'state': 'native_queued'}})))
        self.page.set_viewport_size({'width': 1366, 'height': 820})
        self.go('/p/test/session-document')
        self.open_article_composer()
        text = self.page.locator('#article-message')
        text.fill('Queued for the original conversation')
        self.page.locator('[data-article-reconnect]').click()
        self.page.get_by_text('Codex message queue available', exact=True).first.wait_for()
        self.assertEqual(len(rechecks), 1)
        self.assertEqual(sent, [])
        self.assertEqual(text.input_value(), 'Queued for the original conversation')
        self.page.locator('.article-compose [type=submit]').click()
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]['id'], ident)
        self.assertEqual(sent[0]['text'], 'Queued for the original conversation')
        self.assertNotIn('expectedTurnId', sent[0])

    def auto_wake_fixture(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('auto-wake-fixture-111','codex');opened=[];sent=[]
        self.page.route('**/api/sessions/'+ident,lambda r:r.fulfill(json={
            'session':{'canSend':False,'canConnect':True,'sendReason':'app_not_open','deliveries':[],
                       'connection':{'state':'connecting'} if opened else None},
            'stateLabel':'Idle','html':'<p>Saved conversation available immediately</p>'}))
        self.page.route('**/api/sessions/connect',lambda r:(opened.append(r.request.post_data_json),r.fulfill(status=202,json={'connection':{'state':'connecting'}})))
        self.page.route('**/api/sessions/send',lambda r:(sent.append(r.request.post_data_json),r.fulfill(status=202,json={'transport':'codex-app','delivery':{'state':'queued'}})))
        return ident,opened,sent

    def test_selected_codex_wakes_without_message_and_can_queue_first_message(self):
        ident,opened,sent=self.auto_wake_fixture()
        self.page.set_viewport_size({'width':1366,'height':820});self.go('/p/test/session-document')
        self.page.wait_for_function('()=>document.querySelector("[data-article-send-help]").textContent.includes("Connecting")')
        self.assertTrue(self.page.locator('[data-article-reconnect]').is_hidden())
        self.assertIn('Saved conversation',self.page.locator('.article-messages').inner_text())
        self.assertEqual(len(opened),1);self.assertEqual(opened[0]['id'],ident);self.assertEqual(sent,[])
        self.assertNotIn('text',opened[0])
        self.page.locator('#article-message').fill('Only this message')
        self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_timeout(200)
        self.assertEqual(len(sent),1);self.assertEqual(sent[0]['text'],'Only this message')
        self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.page.wait_for_timeout(3300);self.assertEqual(len(opened),1)
        self.shot('codex-auto-wake-desktop',full_page=False)

    def test_standalone_session_uses_the_same_automatic_wake_without_submitting_input(self):
        ident,opened,sent=self.auto_wake_fixture();self.go('/sessions/'+ident)
        self.page.wait_for_function('()=>document.querySelector("[data-session-send-hint]").textContent.includes("Connecting")')
        self.assertTrue(self.page.locator('[data-session-connect]').is_hidden())
        self.assertEqual(len(opened),1);self.assertEqual(sent,[])
        self.assertTrue(self.page.locator('#session-text').is_enabled())
        self.assertEqual(self.page.locator('#session-send [type=submit]').inner_text(),'Connect and send')
        self.page.locator('#session-text').fill('Standalone draft')
        self.page.wait_for_timeout(3100)
        self.assertEqual(len(opened),1)
        self.assertEqual(self.page.locator('#session-text').input_value(),'Standalone draft')

    def test_offline_codex_connection_keeps_draft_and_recovers_on_poll(self):
        ident,opened,sent=self.auto_wake_fixture()
        self.page.set_viewport_size({'width':1366,'height':820});self.go('/p/test/session-document')
        self.page.wait_for_function('()=>document.querySelector("[data-article-send-help]").textContent.includes("Connecting")')
        self.page.locator('#article-message').fill('Keep this draft during reconnection')
        url='**/api/sessions/'+ident
        self.page.unroute(url)
        source=None
        def chat(route):
            route.fulfill(json={'session':{'canSend':bool(source),'canConnect':True,
                'connection':None if source else {'state':'failed','reason':'app_ipc_offline'},
                'sendReason':None if source else 'app_ipc_offline', 'connectionSource':source,
                'transport':'codex-app' if source else None,'deliveries':[]},'stateLabel':'Idle','html':''})
        self.page.route(url,chat)
        self.page.wait_for_function('()=>document.querySelector("[data-article-send-help]").textContent==="Codex connection unavailable"')
        self.assertIn('continue in the desktop app',self.page.locator('#article-send-reason').inner_text())
        self.assertTrue(self.page.locator('[data-article-reconnect]').is_visible())
        source='queue'
        self.page.wait_for_function('()=>document.querySelector("[data-article-send-help]").textContent==="Codex message queue available"')
        self.assertTrue(self.page.locator('[data-article-reconnect]').is_hidden())
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_enabled())
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep this draft during reconnection')
        self.assertEqual(len(opened),1);self.assertEqual(sent,[])

    def test_mobile_closed_panel_and_contents_do_not_wake_codex(self):
        ident,opened,sent=self.auto_wake_fixture();self.go('/p/test/session-document')
        self.assertEqual(opened,[])
        self.page.locator('.fp-doc-bar [data-sheet=toc]').click()   # the contents are their own dialog now and never open the conversation
        self.page.wait_for_timeout(300);self.assertEqual(opened,[])
        self.page.keyboard.press('Escape')
        self.page.locator('[data-article-open=conversation]').click()
        self.assert_article_session(ident)
        self.page.wait_for_timeout(300);self.assertEqual(len(opened),1);self.assertEqual(sent,[])
        self.assertIn('Saved conversation',self.page.locator('.article-messages').inner_text())
        self.shot('codex-auto-wake-mobile',full_page=False)

    def test_view_only_article_never_requests_wake_even_if_server_metadata_is_stale(self):
        ident,opened,sent=self.auto_wake_fixture()
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.page.set_viewport_size({'width':1366,'height':820});self.go('/p/test/session-document')
        self.assertEqual(opened,[]);self.assertEqual(sent,[])
        self.assertTrue(self.page.locator('.article-compose [type=submit]').is_hidden())

    def test_comment_to_agent_goes_to_the_publisher_session_and_each_article_keeps_its_own(self):
        # replaces test_project_current_conversation_is_shared_across_articles (Task 7): the pane is no longer one conversation per project
        # that follows the newest session; every document connects to the session that published it
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        old=self.session_fixture('project-old-111');self.session_activity(old,60)
        current=self.session_fixture('project-new-222','codex');self.session_activity(current,120)
        meta_file=self.home/'data/test/session-document/meta.json';meta=json.loads(meta_file.read_text())
        meta['versions'][-1].update({'agent':'claude','session':old});meta_file.write_text(json.dumps(meta))
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        # the newer Codex session of the same folder does not take the pane: the Claude Code session that published the document does
        self.assertEqual(self.page.locator('#article-rail').get_attribute('data-agent'),'claude')
        self.assertEqual(self.page.locator('[data-article-target-mode]').inner_text(),'Published from this session')
        self.assertIn(old,self.page.locator('[data-article-session-detail]').text_content())
        self.assertNotIn(current,self.page.locator('[data-article-session-detail]').text_content())
        self.assertTrue(self.page.locator('.article-session-picker-popover').is_hidden())
        comment=self.post('/api/comment',{'id':'test/session-document','v':meta['versions'][-1]['v'],'file':'session-document.md','text':'Discuss in the publishing conversation'})['comments'][-1]
        self.go('/p/test/session-document')
        self.page.wait_for_selector('.cm-agent[data-comment="'+comment['id']+'"]')
        self.page.locator('.cm-agent[data-comment="'+comment['id']+'"]').click()
        self.assertIn(old,self.page.locator('[data-article-session-detail]').text_content())
        self.assertEqual(self.page.locator('#article-message').input_value(),'Discuss in the publishing conversation')
        # another article published by the Codex session connects to that one
        self.publish('other-project-article','# Another article\n\nSame project.',project='test',agent='codex')
        second=self.home/'data/test/other-project-article/meta.json';meta=json.loads(second.read_text());meta['versions'][-1].update({'cwd':str(self.tmp/'test'),'session':current});second.write_text(json.dumps(meta))
        self.go('/p/test/other-project-article')
        self.assertEqual(self.page.locator('#article-rail').get_attribute('data-agent'),'codex')
        self.assertIn(current,self.page.locator('[data-article-session-detail]').text_content())

    def test_publisher_session_stays_and_a_newer_session_never_retargets_an_edited_question(self):
        # replaces test_project_auto_follows_current_without_retargeting_an_edited_question (Task 7): there is no "follow the current
        # conversation" any more, so newer sessions neither take the pane over nor offer to
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        first=self.session_fixture('project-follow-111');self.session_activity(first,60)
        self.page.set_viewport_size({'width':1366,'height':650});self.go('/p/test/session-document')
        self.assertIn(first,self.page.locator('[data-article-session-detail]').text_content())
        second=self.session_fixture('project-follow-222');self.session_activity(second,120)
        self.page.locator('[data-article-switch]').click();self.page.wait_for_selector('#article-session [data-value="'+second+'"]')   # the poll lists it
        self.page.keyboard.press('Escape')
        self.assertIn(first,self.page.locator('[data-article-session-detail]').text_content())
        self.open_article_composer();self.page.locator('#article-message').fill('Keep this question with its conversation')
        third=self.session_fixture('project-follow-333');self.session_activity(third,180)
        for _ in range(2):
            with self.page.expect_response(lambda r:"/api/article-sessions" in r.url,timeout=10000):pass   # a full poll (3 s interval) after the new session exists
        self.assertEqual(self.page.locator('.article-session-update, [data-article-current]').count(),0)
        self.assertEqual(self.page.locator('[data-article-switch]').get_attribute('data-session-id'),first)
        self.assertIn(first,self.page.locator('[data-article-session-detail]').text_content())
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep this question with its conversation')
        self.choose_article_session(third)
        self.assertIn(third,self.page.locator('[data-article-session-detail]').text_content())
        self.assertEqual(self.page.locator('#article-message').input_value(),'')
        self.choose_article_session(first)
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep this question with its conversation')

    def test_article_modes_share_full_height_and_agent_icons_are_visible(self):
        # the right pane's tabs are one per agent, then 批注; each agent tab carries its icon and lists that agent's sessions
        # the contents mode is gone (the toolbar's Contents button and the page margin have it), so its checks moved to the comments tab
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        self.session_fixture('article-mode-000','codex');self.session_fixture('article-mode-111')
        self.page.set_viewport_size({'width':1600,'height':900}); self.go('/p/test/session-document')
        self.assertTrue(self.page.locator('[data-article-switch]').is_visible());self.assertEqual(self.page.locator('.article-modes').count(),0)
        self.assertTrue(self.page.locator('#article-comments-pane').is_hidden())
        self.assertTrue(self.page.locator('.article-conversation').is_visible())
        self.assertGreater(self.page.locator('.article-messages').bounding_box()['height'],300)
        self.assertTrue(self.page.locator('.article-target-icon svg').is_visible())
        shown=self.page.locator('#article-rail').get_attribute('data-agent')
        for agent in ['codex','claude']:
            self.assertTrue(self.page.locator('#article-rail [data-aside-tab='+agent+'] .article-agent-icon svg').is_visible())   # each tab carries its agent's icon
        self.page.locator('[data-article-switch]').click()
        self.assertTrue(self.page.locator('#article-session [data-agent='+shown+'] svg').first.is_visible())
        self.assertEqual(self.page.locator('#article-session [role=option]:not([data-agent='+shown+'])').count(),0)   # the list is the tab's agent only
        self.page.keyboard.press('Escape')
        self.open_article_composer(); self.page.locator('#article-message').fill('Keep across tabs')
        comments=self.page.locator('[data-aside-tab=comments]')
        comments.click()
        self.assertTrue(self.page.locator('.article-conversation').is_hidden())
        self.assertTrue(self.page.locator('#article-comments-pane').is_visible())
        self.assertGreater(self.page.locator('#article-comments-pane').bounding_box()['height'],300)   # the pane fills the column like the conversation does
        comments.focus(); self.page.keyboard.press('ArrowLeft')
        self.assertTrue(self.page.locator('.article-conversation').is_visible())
        self.assertEqual(self.page.locator('[data-aside-tab=antigravity]').get_attribute('aria-selected'),'true')   # ArrowLeft from 批注 lands on the agent tab before it (the last one in the registry)
        self.page.locator('[data-aside-tab='+shown+']').click()
        self.assertEqual(self.page.locator('[data-aside-tab='+shown+']').get_attribute('aria-selected'),'true')
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep across tabs')
        comments.click()
        self.page.reload(); self.page.wait_for_selector('#article-comments-pane', state='attached')
        self.assertTrue(self.page.locator('#article-conversation-pane').evaluate('e=>e.hidden'))
        self.assertTrue(self.page.locator('.article-conversation').is_hidden())
        self.show_article_conversation()
        self.assertEqual(self.page.locator('#article-message').input_value(),'Keep across tabs')

    def test_article_markdown_renders_without_running_html_or_loading_images(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':False}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('article-markdown-111')
        transcript=self.tmp/'claude/projects/fixture'/(ident+'.jsonl')
        answer='## Review result\n\n**Ready** with `inline code`.\n\n- First improvement\n- Second improvement\n\n> A useful quote\n\n```js\nconst ready = true;\n```\n\n| Item | State |\n| --- | --- |\n| Layout | Ready |\n\n<script>window.badSessionHtml=true</script>\n\n![Tracking](https://example.com/pixel.png)'
        answer += '\n\n' + '\n\n'.join('Reading paragraph '+str(i)+'. '+('Context '*20) for i in range(20))
        with transcript.open('a') as f: f.write(json.dumps({'type':'assistant','message':{'content':[{'type':'text','text':answer}]}})+'\n')
        external=[];self.page.on('request',lambda r:external.append(r.url) if 'example.com' in r.url else None)
        self.page.set_viewport_size({'width':1600,'height':900}); self.go('/p/test/session-document')
        self.page.wait_for_selector('.article-messages h2')
        self.assertEqual(self.page.locator('.article-messages h2').inner_text(),'Review result')
        self.assertGreater(self.page.locator('.article-messages strong').filter(has_text='Ready').count(),0)
        self.assertEqual(self.page.locator('.article-messages pre code').inner_text(),'const ready = true;')
        self.assertEqual(self.page.locator('.article-messages table').count(),1)
        self.assertEqual(self.page.locator('.article-messages script, .article-messages img').count(),0)
        self.assertFalse(self.page.evaluate('!!window.badSessionHtml')); self.assertEqual(external,[])
        self.assertEqual(self.page.locator('.session-markdown').last.evaluate('e=>getComputedStyle(e).whiteSpace'),'normal')
        self.page.locator('.article-messages').evaluate('e=>e.scrollTop=40')
        self.page.wait_for_timeout(100)
        before=self.page.locator('.article-messages').evaluate('e=>e.scrollTop')
        self.page.locator('[data-aside-tab=comments]').click(); self.page.wait_for_timeout(100)   # away to the comments tab and back
        self.show_article_conversation(); self.page.wait_for_timeout(100)
        self.assertAlmostEqual(self.page.locator('.article-messages').evaluate('e=>e.scrollTop'),before,delta=2)
        with transcript.open('a') as f: f.write(json.dumps({'type':'assistant','message':{'content':'A later update'}})+'\n')
        self.page.wait_for_function("()=>document.querySelector('.article-messages').textContent.includes('A later update')")
        self.assertAlmostEqual(self.page.locator('.article-messages').evaluate('e=>e.scrollTop'),before,delta=2)
        self.shot('article-conversation-markdown',full_page=False)

    def check_enter_send_keys(self, textarea, button, sent, inflight):
        textarea.fill('First line')
        textarea.press('Shift+Enter')
        textarea.press('End')
        self.page.keyboard.insert_text('Second line')
        self.assertEqual(textarea.input_value(), 'First line\nSecond line')
        for props in [{'isComposing': True}, {'keyCode': 229}, {'repeat': True}]:
            textarea.evaluate('(e, props)=>e.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true,...props}))', props)
        self.assertEqual(sent, [])
        textarea.fill('   ')
        textarea.press('Enter')
        self.assertEqual(sent, [])
        textarea.fill('First line\nSecond line')
        button.evaluate('e=>e.disabled=true')
        textarea.press('Enter')
        self.assertEqual(sent, [])
        button.evaluate('e=>e.disabled=false')
        with self.page.expect_request('**/api/sessions/send', timeout=2000):
            textarea.press('Enter')
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]['text'], 'First line\nSecond line')
        textarea.press('Enter')
        self.assertEqual(len(sent), 1)
        inflight[0].fulfill(status=409, json={'error': 'Keyboard fixture refusal'})
        self.page.wait_for_function("()=>document.querySelector('.article-send-status, .session-send-status').textContent==='Keyboard fixture refusal'")
        self.assertEqual(textarea.input_value(), 'First line\nSecond line')
        with self.page.expect_request('**/api/sessions/send', timeout=2000):
            textarea.press('Enter')
        self.assertEqual(sent[0]['nonce'], sent[1]['nonce'])
        inflight[1].fulfill(json={'ok': True, 'transport': 'codex-app'})
        self.page.wait_for_function('(selector)=>document.querySelector(selector).value===\'\'', arg='#' + textarea.get_attribute('id'))

    def test_article_enter_sends_shift_enter_newlines_and_ime_does_not_send(self):
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}})
        self.addCleanup(lambda: self.post('/api/settings', {'terminalSessions': {'enabled': False, 'send': False}}))
        ident = self.session_fixture('article-keyboard-111'); sent = []; inflight = []
        self.page.route('**/api/sessions/' + ident, lambda r: r.fulfill(json={'session': {'canSend': True}, 'stateLabel': 'Idle', 'html': '<p>Keyboard fixture</p>'}))
        self.page.route('**/api/sessions/send', lambda r: (sent.append(r.request.post_data_json), inflight.append(r)))
        self.page.set_viewport_size({'width': 1600, 'height': 900}); self.go('/p/test/session-document')
        self.open_article_composer()
        self.page.wait_for_function("()=>!document.querySelector('.article-compose [type=submit]').disabled")
        self.check_enter_send_keys(self.page.locator('#article-message'), self.page.locator('.article-compose [type=submit]'), sent, inflight)

    def test_session_enter_sends_shift_enter_newlines_and_ime_does_not_send(self):
        self.post('/api/settings', {'terminalSessions': {'enabled': True, 'send': True}})
        self.addCleanup(lambda: self.post('/api/settings', {'terminalSessions': {'enabled': False, 'send': False}}))
        ident = self.session_fixture('session-keyboard-111'); sent = []; inflight = []
        self.page.route('**/api/sessions/' + ident, lambda r: r.fulfill(json={'session': {'canSend': True}, 'stateLabel': 'Idle', 'html': '<p>Keyboard fixture</p>'}))
        self.page.route('**/api/sessions/send', lambda r: (sent.append(r.request.post_data_json), inflight.append(r)))
        self.go('/sessions/' + ident)
        self.page.wait_for_function("()=>!document.querySelector('#session-send [type=submit]').disabled")
        self.check_enter_send_keys(self.page.locator('#session-text'), self.page.locator('#session-send [type=submit]'), sent, inflight)

    def test_article_failed_send_retains_context_and_nonce_after_reload(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('article-send-111'); sent=[]
        self.page.route('**/api/sessions/'+ident,lambda r:r.fulfill(status=200,content_type='application/json',body=json.dumps({'session':{'canSend':True},'stateLabel':'Idle','html':'<p>Fixture only</p>'})))
        def refuse(r):
            sent.append(r.request.post_data_json)
            r.fulfill(status=409,content_type='application/json',body='{"error":"Check fixture terminal"}')
        self.page.route('**/api/sessions/send',refuse)
        self.page.set_viewport_size({'width':1600,'height':900}); self.go('/p/test/session-document')
        self.page.locator('.article-compose [type=submit]').wait_for(state='visible')
        self.page.wait_for_function("()=>!document.querySelector('.article-compose [type=submit]').disabled")
        self.open_article_composer(); self.page.locator('#article-message').fill('A fixture message')
        self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_function("()=>document.querySelector('.article-send-status').textContent==='Check fixture terminal'")
        self.page.reload(); self.page.wait_for_function("()=>!document.querySelector('.article-compose [type=submit]').disabled")
        self.assertEqual(self.page.locator('#article-message').input_value(),'A fixture message')
        self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_function("()=>document.querySelector('.article-send-status').textContent==='Check fixture terminal'")
        self.assertEqual(len(sent),2); self.assertEqual(sent[0]['nonce'],sent[1]['nonce'])
        self.assertEqual(sent[0]['article']['id'],'test/session-document')
        self.assertEqual(sent[0]['id'],ident)

    def test_article_comment_opens_a_draft_before_any_delivery(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('article-comment-111'); sent=[]
        meta=json.loads((self.home/'data/test/session-document/meta.json').read_text()); version=meta['versions'][-1]['v']
        comment=self.post('/api/comment',{'id':'test/session-document','v':version,'file':'session-document.md','quote':'Read it here.','text':'Please explain this.'})['comments'][-1]
        self.page.route('**/api/sessions/'+ident,lambda r:r.fulfill(status=200,content_type='application/json',body=json.dumps({'session':{'canSend':True},'stateLabel':'Idle','html':'<p>Fixture only</p>'})))
        def deliver(r):
            sent.append(r.request.post_data_json); r.fulfill(status=200,content_type='application/json',body='{"ok":true}')
        self.page.route('**/api/sessions/send',deliver)
        self.page.set_viewport_size({'width':1600,'height':900}); self.go('/p/test/session-document')
        self.page.locator('.cm-agent[data-comment="'+comment['id']+'"]').click()
        self.assertEqual(sent,[])
        self.assertEqual(self.page.locator('#article-message').input_value(),'Please explain this.')
        self.assertEqual(self.page.locator('.article-quote blockquote').inner_text(),'Read it here.')
        self.page.wait_for_function("()=>!document.querySelector('.article-compose [type=submit]').disabled")
        self.page.locator('.article-compose [type=submit]').click()
        self.page.wait_for_function("()=>document.querySelector('#article-message').value===''")
        self.assertEqual(sent[0]['comment'],comment['id'])
        self.assertEqual(sent[0]['id'],ident)

    def test_session_chat_keeps_drafts_during_refresh_and_reload(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('ui-session-222')
        self.page.route('**/api/sessions/'+ident,lambda r:r.fulfill(status=200,content_type='application/json',body=json.dumps({'session':{'canSend':True},'stateLabel':'Idle','html':'<p>Updated response</p>'})))
        self.go('/sessions/'+ident); self.page.locator('#session-text').evaluate('(e)=>e.disabled=false')
        self.page.locator('#session-text').fill('Keep this unsent draft')
        self.page.wait_for_selector('#session-messages p')
        self.assertEqual(self.page.locator('#session-text').input_value(),'Keep this unsent draft')
        self.page.reload(); self.page.wait_for_selector('#session-text')
        self.assertEqual(self.page.locator('#session-text').input_value(),'Keep this unsent draft')

    def test_session_messages_do_not_clear_the_draft_when_terminal_refuses(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('ui-session-333')
        self.page.route('**/api/sessions/send',lambda r:r.fulfill(status=409,content_type='application/json',body='{"error":"Check the terminal first"}'))
        self.go('/sessions/'+ident)
        self.page.locator('#session-text').evaluate('(e)=>e.disabled=false'); self.page.locator('#session-send [type=submit]').evaluate('(e)=>e.disabled=false')
        self.page.locator('#session-text').fill('Please explain')
        self.page.locator('#session-send [type=submit]').click()
        self.page.wait_for_function("() => document.querySelector('.session-send-status').textContent.includes('Check the terminal')")
        self.assertEqual(self.page.locator('#session-text').input_value(),'Please explain')
        self.assertTrue(self.page.locator('#session-send [type=submit]').is_enabled())

    def test_session_retry_keeps_message_identifier_across_reload(self):
        self.post('/api/settings', {'terminalSessions':{'enabled':True,'send':True}})
        self.addCleanup(lambda:self.post('/api/settings', {'terminalSessions':{'enabled':False,'send':False}}))
        ident=self.session_fixture('ui-session-444'); nonces=[]
        def deliver(route):
            nonces.append(route.request.post_data_json['nonce'])
            if len(nonces)==1: route.abort()
            else: route.fulfill(status=200,content_type='application/json',body='{"ok":true}')
        self.page.route('**/api/sessions/send',deliver)
        self.go('/sessions/'+ident)
        self.page.locator('#session-text').evaluate('(e)=>e.disabled=false'); self.page.locator('#session-send [type=submit]').evaluate('(e)=>e.disabled=false')
        self.page.locator('#session-text').fill('Do this once')
        self.page.locator('#session-send [type=submit]').click()
        self.page.wait_for_function("() => document.querySelector('.session-send-status').textContent.length > 0")
        self.page.reload(); self.page.wait_for_selector('#session-text')
        self.page.locator('#session-text').evaluate('(e)=>e.disabled=false'); self.page.locator('#session-send [type=submit]').evaluate('(e)=>e.disabled=false')
        self.page.locator('#session-send [type=submit]').click()
        self.page.wait_for_function("() => document.querySelector('#session-text').value === ''")
        self.assertEqual(len(nonces),2); self.assertEqual(nonces[0],nonces[1])

    def test_semantic_text_contrast_in_both_themes(self):
        self.publish('color-approval', self.approval(), 'approval'); self.go('/')
        contrast = '''([selector,rootBg])=>{const e=document.querySelector(selector),s=getComputedStyle(e),root=getComputedStyle(document.documentElement);
          const ctx=document.createElement('canvas').getContext('2d');const rgb=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3)};
          const lum=c=>rgb(c).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
          const a=lum(s.color),b=lum(rootBg?root.getPropertyValue('--bg'):s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)}'''
        for theme in ['light', 'dark']:
            self.page.evaluate("window.mydashSetThemeMode('" + theme + "')")
            self.page.wait_for_timeout(150)
            for selector, root_bg in [('a[href$="/color-approval"] .fp-needs-go', False), ('.fp-wait-n', True), ('.fp-tabbar [data-nav=needs] .fp-badge', False)]:
                self.assertGreaterEqual(self.page.evaluate(contrast, [selector, root_bg]), 4.5, theme + ' ' + selector)
        self.shot('home-dark')


if __name__ == '__main__':
    unittest.main(verbosity=2)

"""Round-2 redesign browser regressions (docs/design/round-2.md): isolated installs and servers; needs Python Playwright + Chromium.
Run: python test/ui-round2.py
The install, fixtures and helpers live in test/redesign_fixture.py (shared with test/ui-redesign.py).
"""
import base64
import json
import os
import random
import re
import shutil
import sys
import time
import unittest
import urllib.error
import urllib.request

from playwright.sync_api import expect

import redesign_fixture as fx
import fake_agy


class Round2UI(fx.RedesignBase):
    # ---------- Task 1: onboarding strip, system fonts ----------
    def test_onboarding_entry_is_dismissible(self):
        # "Not now" is kept by the server (config.json onboarding.dismissed): the shared server must show the strip again to the next test
        self.addCleanup(lambda: self.post('/api/onboarding', {'action': 'restore'}))
        p = self.page(1440, 900, onboarding=True); p.goto(self.base + '/')
        entry = p.locator('#finish-setup')
        entry.wait_for(state='visible')
        entry.get_by_role('button', name='Not now').click()
        self.assertFalse(entry.is_visible())
        p.reload()
        p.wait_for_load_state('domcontentloaded')
        self.assertFalse(p.locator('#finish-setup').is_visible())

    # ---------- a new workbench: the first step first ----------
    def test_an_empty_workbench_starts_with_connecting_an_agent(self):
        inst = self._installs[1]; claude = inst['tmp'] / 'claude'; config = (inst['home'] / 'config.json').read_text()
        self.assertFalse(claude.exists())
        self.addCleanup(lambda: (inst['home'] / 'config.json').write_text(config))
        self.addCleanup(shutil.rmtree, claude, True)
        def fresh():
            # a browser that has never been here: nothing seen, nothing put off. The conversations feature is there to be introduced
            p = self.page(1280, 800, onboarding=True); p.add_init_script("localStorage.removeItem('mydash.feature.agent-conversations.v1')"); return p
        off = json.loads(config); off['terminalSessions'] = {'enabled': False, 'send': False}; (inst['home'] / 'config.json').write_text(json.dumps(off))
        p = fresh(); p.goto(self.base_empty + '/')
        self.assertEqual(p.locator('body').get_attribute('data-session-feature'), 'available')
        expect(p.locator('.fp-empty--home h2')).to_have_text('Connect an agent first')
        self.assertEqual(p.locator('.fp-empty--home [data-say]').count(), 0)            # no agent would know what to do with the sentence
        p.wait_for_timeout(600)
        self.assertEqual(p.locator('dialog[open]').count(), 0)                          # "New in FolioPier AI" does not cover the first step
        expect(p.locator('#finish-setup')).to_be_hidden()                               # one first step, not two
        # none on this computer: the dialog says which ones it can connect
        p.get_by_role('button', name='Connect an agent').click(); dlg = p.get_by_role('dialog', name='Finish setup')
        expect(dlg.locator('[data-onboard-away]')).to_contain_text('Not found on this computer: Claude Code'); dlg.get_by_role('button', name='Close').click()
        # one found: connected from the page, and the page moves on by itself
        claude.mkdir()
        p.get_by_role('button', name='Connect an agent').click(); dlg = p.get_by_role('dialog', name='Finish setup')
        dlg.locator('[data-onboard-integrate=claude]').click(); dlg.locator('[data-onboard-apply]').click()
        expect(p.locator('.fp-empty--home [data-say]')).to_have_count(1)
        dlg.get_by_role('button', name='Close').click()
        expect(p.locator('.fp-empty--home h2')).to_have_text('Deliverables from your agents arrive here')
        expect(p.locator('#finish-setup')).to_contain_text('Not set up yet: phone reminders')
        p.wait_for_timeout(300); self.assertEqual(p.locator('dialog[open]').count(), 0)
        # a workbench with documents still introduces the feature
        mine = (self.home / 'config.json').read_text(); self.addCleanup(lambda: (self.home / 'config.json').write_text(mine))
        (self.home / 'config.json').write_text(json.dumps({**json.loads(mine), 'terminalSessions': {'enabled': False, 'send': False}}))
        p = fresh(); p.goto(self.base + '/')
        expect(p.locator('.session-feature-intro')).to_be_visible()

    def test_a_long_button_label_stays_on_a_narrow_screen(self):
        p = self.page(320, 700, onboarding=True); p.goto(self.base_empty + '/')
        for text, lines in (('Connect an agent on the computer that runs FolioPier AI', 2), ('Not now', 1), ('接入 Agent', 1)):
            box = p.evaluate("""text => { const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;width:288px'; const b = document.createElement('button'); b.className = 'fp-btn'; b.style.fontSize = '22px'; b.textContent = text;
                row.append(b); document.querySelector('#main').append(row); const r = b.getBoundingClientRect(), s = document.createRange(); s.selectNodeContents(b); const out = { over: r.right - row.getBoundingClientRect().right, lines: new Set([...s.getClientRects()].map(x => Math.round(x.top))).size, h: r.height, text: s.getBoundingClientRect().height }; row.remove(); return out; }""", text)
            self.assertLessEqual(box['over'], 0.5, text); self.assertLessEqual(box['text'], box['h'], text)
            (self.assertGreaterEqual if lines > 1 else self.assertEqual)(box['lines'], lines, text)
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_every_field_has_an_edge_you_can_see(self):
        # WCAG 1.4.11: what bounds a field stands out from the page by 3:1, whichever stylesheet draws it
        measure = """() => {
          const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const rgb = c => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data]; };
          const lum = c => { const [r, g, b] = c.map(v => v / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
          const ground = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] === 255) return c; } return [255, 255, 255, 255]; };
          const out = [];
          for (const el of document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=range], [type=hidden], [type=file], [type=color]), select, textarea')) {
            if (!el.checkVisibility({ visibilityProperty: true }) || el.disabled || el === document.activeElement) continue;
            const box = el.closest('.article-compose') || el, s = getComputedStyle(box);
            const ring = /inset/.test(s.boxShadow) ? s.boxShadow.match(/^(rgba?\\([^)]*\\)|color\\([^)]*\\))/)?.[0] : null;
            const edge = parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' ? s.borderTopColor : ring;
            const on = ground(box.parentElement), ratio = edge ? (([a, b]) => (a + .05) / (b + .05))([lum(rgb(edge).slice(0, 3)), lum(on.slice(0, 3))].sort((x, y) => y - x)) : 0;
            out.push([el.name || el.id || el.className || el.tagName, Math.round(ratio * 100) / 100]);
          }
          return out; }"""
        routes = ['/settings?section=general', '/settings?section=notifications', '/settings?section=access', '/p/test/approval-item', '/needs', '/search?q=a', '/p/test']
        for theme in ('light', 'dark'):
            p = self.page(1280, 900, theme=theme, lang='en')
            seen = 0
            for route in routes:
                p.goto(self.base + route); p.wait_for_timeout(250)
                fields = p.evaluate(measure); seen += len(fields)
                self.assertEqual([f for f in fields if f[1] < 3], [], f'{theme} {route}')
            self.assertGreater(seen, 8, 'the pages checked have fields')
            p.context.close()

    def test_every_page_uses_the_system_font_stack(self):
        for route in ('/', '/p/alpha', self.DOC, '/settings', '/sessions', '/needs'):
            p = self.page(1440, 900); p.goto(self.base + route)
            self.assertTrue(p.evaluate('getComputedStyle(document.body).fontFamily').startswith('-apple-system'), route)
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        self.assertTrue(p.locator('.prose p').first.evaluate('e => getComputedStyle(e).fontFamily').startswith('-apple-system'))
        self.assertTrue(p.locator('.prose code, .prose pre').first.evaluate('e => getComputedStyle(e).fontFamily').startswith('ui-monospace'))

    def test_no_webfont_is_requested(self):
        for route in ('/', self.DOC, '/prompts/' + self.question_id):
            p = self.page(1440, 900); urls = []
            p.on('request', lambda r: urls.append(r.url))
            p.goto(self.base + route); p.wait_for_load_state('load'); p.wait_for_timeout(600)   # not networkidle: the pages keep a live connection open
            self.assertEqual([u for u in urls if '/fonts/' in u or u.endswith(('.woff2', '.woff', '.ttf'))], [], route)
            self.assertEqual(p.evaluate('document.fonts.size'), 0, route)

    # ---------- Task 2: the shell (no top band, labelled rail, project column on every page) ----------
    def test_no_top_band_or_berth_words(self):
        for lang in ('en', 'zh'):
            for route in ('/', '/p/alpha', self.DOC, '/sessions', '/settings', '/needs'):
                p = self.page(1440, 900, lang=lang); p.goto(self.base + route)
                self.assertEqual(p.locator('.fp-band, [class*=berth]').count(), 0, route)
                self.assertNotRegex(p.content(), r'泊位|Berths?\b', route)
        self.assertEqual(self.get('/api/berths')[0], 404)

    def test_doc_page_keeps_project_column_and_collapse_is_shared(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        side = p.locator('#side')
        self.assertTrue(side.is_visible())
        self.assertEqual(side.locator('.side-proj[aria-current=page] .side-name').inner_text(), 'alpha')
        p.keyboard.press('[')
        expect(side).to_be_hidden()
        p.reload(); expect(p.locator('#side')).to_be_hidden()
        p.goto(self.base + '/'); expect(p.locator('#side')).to_be_hidden()   # home and the document page share one state
        p.keyboard.press('['); p.goto(self.base + self.DOC); expect(p.locator('#side')).to_be_visible()
        self.assertIsNone(p.evaluate("localStorage.getItem('mydash.doc.left')"))

    def test_rail_marks_one_current_item(self):
        for route, nav in ((self.DOC, 'projects'), ('/p/test/approval-item', 'projects'), ('/', 'arrivals'), ('/settings', 'settings')):
            p = self.page(1440, 900); p.goto(self.base + route)
            self.assertEqual(p.locator('.fp-rail [aria-current=page]').evaluate_all('es => es.map(e => e.dataset.nav)'), [nav], route)
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-rail-foot a').evaluate_all('es => es.map(e => e.dataset.nav)'), ['settings'])
        self.assertEqual(p.locator('.fp-rail .lang-btn, .fp-rail .theme-btn').count(), 0)
        for item in p.locator('.fp-rail a[data-nav]').all():
            self.assertTrue(item.locator('.fp-rail-label').inner_text().strip())

    def test_rail_labels_keep_clear_of_the_edges_and_toggles_report_state(self):
        measure = """() => { const r = document.querySelector('.fp-rail').getBoundingClientRect();
          return [...document.querySelectorAll('.fp-rail-label')].map(l => { const g = document.createRange(); g.selectNodeContents(l); const b = g.getBoundingClientRect();
            return { text: l.textContent, left: b.left - r.left, right: r.right - b.right, lines: Math.round(b.height / 15) }; }); }"""
        for lang in ('en', 'zh'):
            p = self.page(1440, 900, lang=lang); p.goto(self.base + '/')
            for m in p.evaluate(measure):
                self.assertGreaterEqual(min(m['left'], m['right']), 4, (lang, m))
                if lang == 'zh': self.assertEqual(m['lines'], 1, m)
        # aria-expanded is right on a plain load, expanded and collapsed
        p = self.page(1440, 900); p.goto(self.base + '/')
        state = "() => [document.querySelector('.fp-rail [data-nav=projects]').getAttribute('aria-expanded'), document.querySelector('[data-side-toggle]').getAttribute('aria-expanded')]"
        self.assertEqual(p.evaluate(state), ['true', 'true'])
        p.keyboard.press('['); p.reload()
        self.assertEqual(p.evaluate(state), ['false', 'false'])

    def test_rail_projects_toggles_and_peeks_when_collapsed(self):
        p = self.page(1100, 800); p.goto(self.base + self.DOC); url = p.url
        p.locator('.fp-rail [data-nav=projects]').click()
        self.assertEqual(p.url, url); expect(p.locator('#side')).to_be_hidden()
        p.locator('.fp-rail [data-nav=projects]').hover()
        expect(p.locator('#side')).to_be_visible()
        self.assertTrue(p.evaluate("document.documentElement.classList.contains('side-peek')"))
        p.mouse.move(900, 400); expect(p.locator('#side')).to_be_hidden()
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_settings_and_archived_have_the_project_column(self):
        for route in ('/settings', '/?archived=1'):
            p = self.page(1440, 900); p.goto(self.base + route)
            expect(p.locator('#side')).to_be_visible()
        p = self.page(1440, 900); p.goto(self.base + '/settings')
        self.assertEqual(p.locator('#appearance [data-theme-set]').count(), 3)
        self.assertEqual(p.locator('#appearance .lang-btn').count(), 2)
        self.assertEqual(p.get_by_text('Back to workbench').count(), 0)

    def test_shell_tops_line_up(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        mid = lambda s: (lambda b: b['y'] + b['height'] / 2)(p.locator(s).first.bounding_box())
        for s in ('.fp-rail-mark', '.side-search', 'main .page-title'):
            self.assertAlmostEqual(mid(s), 28, delta=3, msg=s)

    # ---------- Task 3: the running group and readable session titles ----------
    def fixture(self, ident, **kw):
        """session_fixture that removes its registry file and transcript afterwards, so the counts in other tests stay true."""
        self.session_fixture(ident, **kw)
        def remove():
            (self.home / 'state/agents' / (ident + '.json')).unlink(missing_ok=True)
            for f in self.tmp.glob('claude/projects/fixture/%s.jsonl' % ident): f.unlink()
            for f in self.tmp.glob('codex/sessions/*/*/*/%s.jsonl' % ident): f.unlink()
            shutil.rmtree(self.tmp / 'antigravity-data/brain' / ident, ignore_errors=True)
            shutil.rmtree(self.tmp / 'antigravity-data/daemon', ignore_errors=True)
        self.addCleanup(remove)
        return ident

    def test_running_group_lists_busy_and_waiting_only(self):
        self.fixture('run-busy-001', state='busy', created='2026-11-01T08:00:00Z')
        self.fixture('run-wait-002', agent='codex', state='needs_input', created='2026-11-01T09:00:00Z')
        self.fixture('run-idle-003', state='idle')
        p = self.page(1440, 900); p.goto(self.base + '/')
        rows = p.locator('#side .fp-run-row')
        self.assertEqual(rows.evaluate_all('es => es.map(e => e.getAttribute("href"))'), ['/sessions/run-busy-001', '/sessions/run-wait-002'])
        self.assertRegex(rows.nth(1).locator('.fp-run-meta').text_content(), r'test · Codex · Needs you')
        self.assertEqual(p.locator('.fp-rail [data-busy-n]').inner_text(), '1')
        self.assertEqual(p.locator('[data-running]').get_attribute('data-n'), '2')

    def test_running_group_lists_a_busy_antigravity_conversation(self):
        ident = self.fixture('31111111-2222-4333-8444-555555555561', agent='antigravity', state='busy', user='Tidy the demo folder')
        p = self.page(1440, 900); p.goto(self.base + '/')
        row = p.locator('#side .fp-run-row')
        expect(row).to_have_count(1)
        self.assertEqual(row.get_attribute('href'), '/sessions/' + ident)
        self.assertIn('ag-antigravity', row.get_attribute('class').split())
        self.assertRegex(row.locator('.fp-run-meta').text_content(), r'test · Antigravity · Working')
        self.assertEqual(row.locator('.fp-run-title').inner_text(), 'Tidy the demo folder')
        # the sessions list shows the same conversation with the agent's name and colour class
        p.goto(self.base + '/sessions')
        item = p.locator('.fp-session-row[href="/sessions/%s"]' % ident)
        expect(item).to_have_count(1)
        self.assertEqual(item.locator('.fp-session-tool').get_attribute('title'), 'Antigravity')
        self.assertIn('ag-antigravity', item.locator('.fp-session-tool').get_attribute('class').split())
        # and the conversation view shows the user's words without the wrapper
        p.goto(self.base + '/sessions/' + ident)
        text = p.locator('main').inner_text()
        self.assertIn('Tidy the demo folder', text); self.assertNotIn('USER_REQUEST', text); self.assertNotIn('ADDITIONAL_METADATA', text)

    def test_running_group_is_ordered_by_start_and_caps_at_five(self):
        # ids run opposite to the start times, and the last activity is "now" for all, so only the start time can give this order
        for n in range(12):
            self.fixture(f'run-many-{n:03d}', state='busy', created=f'2026-11-02T{11 - n:02d}:00:00Z', user='Long session title ' * 6)
        p = self.page(1440, 900); p.goto(self.base + '/')
        hrefs = p.locator('#side .fp-run-row').evaluate_all('es => es.map(e => e.getAttribute("href"))')
        self.assertEqual(hrefs, [f'/sessions/run-many-{n:03d}' for n in range(11, 6, -1)])
        self.assertRegex(p.locator('.fp-running-all').inner_text(), r'All \d+')
        self.assertEqual(p.locator('.fp-running-all').get_attribute('href'), '/sessions')
        self.assertLessEqual(p.locator('#side').evaluate('e => e.scrollWidth - e.clientWidth'), 0)
        self.assertTrue(p.locator('#side .fp-run-title').first.get_attribute('title').startswith('Long session title'))

    def test_long_project_name_keeps_the_status_visible(self):
        self.fixture('run-long-001', agent='codex', state='needs_input', project='long-project-name-for-the-running-group')
        p = self.page(1440, 900); p.goto(self.base + '/')
        # The column is replaced wholesale whenever the page refreshes it (live events, the 15 s running poll), and the running group is
        # filled from the session list. So wait until the group is rendered with the row's status in it, then measure everything in ONE
        # evaluate on that same DOM; separate locator calls can land on either side of a replacement.
        snapshot = """() => {
          const side = document.querySelector('#side'), rows = side ? side.querySelectorAll('.fp-run-row') : [];
          const proj = rows.length === 1 && rows[0].querySelector('.fp-run-proj'), tail = rows.length === 1 && rows[0].querySelector('.fp-run-tail');
          if (!proj || !tail || !/Needs you/.test(tail.textContent) || !side.clientWidth) return null;
          // .fp-run-tail is an inline span (its clientWidth is 0): "fits" means the line holding it is not clipped and the span ends inside that line
          const t = tail.getBoundingClientRect(), s = side.getBoundingClientRect(), meta = tail.closest('.fp-run-meta'), mb = meta.getBoundingClientRect();
          return { side: side.clientWidth, projCut: proj.scrollWidth > proj.clientWidth, projTitle: proj.getAttribute('title'),
                   tailRight: t.right, sideRight: s.right, tailFits: meta.scrollWidth <= meta.clientWidth + 1 && t.right <= mb.right + .5, tailText: tail.innerText };
        }"""
        # passed as a function, not as an expression that calls one: Playwright evals the string once, inside its own call (which the page
        # CSP allows), keeps the function and calls it on every later poll. An expression is eval'ed again on each poll, from a timer,
        # where the page CSP (no 'unsafe-eval') refuses it with an EvalError: the wait only ever worked if the first look succeeded.
        m = p.wait_for_function(snapshot, timeout=15000).json_value()   # the object the wait saw is the one measured
        self.assertAlmostEqual(m['side'], 240, delta=2)
        self.assertTrue(m['projCut'])   # the project name is the one that gives way
        self.assertEqual(m['projTitle'], 'long-project-name-for-the-running-group')
        self.assertLessEqual(m['tailRight'], m['sideRight'])
        self.assertTrue(m['tailFits'], m)
        self.assertIn('Codex', m['tailText']); self.assertIn('Needs you', m['tailText'])

    def test_rail_busy_count_updates_while_the_column_is_collapsed(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('['); expect(p.locator('#side')).to_be_hidden()
        self.assertEqual(p.locator('.fp-rail [data-busy-n]').inner_text(), '')
        self.fixture('run-collapsed-001', state='busy')
        p.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(p.locator('.fp-rail [data-busy-n]')).to_have_text('1', timeout=20000)

    def test_running_group_absent_when_sessions_off(self):
        self.sessions(False)
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('[data-running], .fp-rail [data-nav=sessions]').count(), 0)
        self.assertEqual(self.get('/api/running')[2], '')

    def test_busy_dot_breathes_unless_reduced_motion(self):
        self.fixture('run-breathe-001', state='busy')
        for motion, expected in (('no-preference', 'fp-breathe'), ('reduce', 'none')):
            p = self.page(1440, 900, motion=motion); p.goto(self.base + '/')
            self.assertEqual(p.locator('#side .fp-dot--busy').first.evaluate('e => getComputedStyle(e).animationName'), expected)

    def test_running_group_follows_the_sessions_without_a_reload(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('#side .fp-run-row').count(), 0)
        self.fixture('run-live-001', state='busy')
        status, headers, text = self.get('/api/running')
        self.assertEqual((status, headers.get('Cache-Control')), (200, 'no-store')); self.assertIn('/sessions/run-live-001', text)
        p.evaluate("document.dispatchEvent(new Event('visibilitychange'))")   # the refresh itself is covered by the timer; this is the wake-up path
        expect(p.locator('#side .fp-run-row')).to_have_count(1, timeout=20000)
        self.assertEqual(p.locator('.fp-rail [data-busy-n]').inner_text(), '1')

    def test_session_page_title_is_the_session_title(self):
        self.fixture('title-page-001', user='Plan the release notes')
        p = self.page(1440, 900); p.goto(self.base + '/sessions/title-page-001')
        self.assertEqual(p.locator('main .page-title').inner_text(), 'Plan the release notes')
        self.assertIn('Claude Code', p.locator('main .page-sub').inner_text())
        p = self.page(390, 844); p.goto(self.base + '/sessions/title-page-001')
        self.assertEqual(p.locator('.fp-phonebar-back').get_attribute('href'), '/sessions')
        self.assertEqual(p.locator('.fp-phonebar-title').inner_text(), 'Plan the release notes')

    def test_placeholder_title_uses_latest_reply(self):
        self.fixture('title-reply-001', user=None, reply='Finished the migration. All tests pass.')
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        self.assertEqual(p.locator('a[href="/sessions/title-reply-001"] .fp-row-title').inner_text(), 'Finished the migration')

    # ---------- Task 1: the shared test base ----------
    def test_fixture_helpers(self):
        # session_fixture: rows carry timestamps; an explicit `at` also sets the file's mtime; user=None leaves no user message
        self.session_fixture('fx-old-111', at='2026-10-01T08:00:00Z', created='2026-10-01T07:00:00Z', state='busy', user=None, reply='Latest line.', project='gamma')
        rows = [json.loads(x) for x in next(self.tmp.glob('claude/projects/fixture/fx-old-111.jsonl')).read_text().splitlines()]
        self.assertTrue(all(r['timestamp'] == '2026-10-01T08:00:00Z' for r in rows))
        self.assertEqual([r['type'] for r in rows], ['assistant'])
        self.assertEqual(round(next(self.tmp.glob('claude/projects/fixture/fx-old-111.jsonl')).stat().st_mtime), 1790841600)
        reg = json.loads((self.home / 'state/agents/fx-old-111.json').read_text())
        self.assertEqual((reg['state'], reg['at'], reg['createdAt']), ('busy', '2026-10-01T08:00:00Z', '2026-10-01T07:00:00Z'))
        # publisher_doc: the last version names the session and the project folder, or `remote` and no folder
        route = self.publisher_doc('fx-doc', 'fx-old-111', project='gamma')
        meta = json.loads((self.home / 'data/gamma/fx-doc/meta.json').read_text())['versions'][-1]
        self.assertEqual((route, meta['session'], meta['cwd']), ('/p/gamma/fx-doc', 'fx-old-111', str(self.tmp / 'gamma')))
        self.publisher_doc('fx-remote', 'fx-old-111', project='gamma', remote=True)
        meta = json.loads((self.home / 'data/gamma/fx-remote/meta.json').read_text())['versions'][-1]
        self.assertTrue(meta['remote']); self.assertNotIn('cwd', meta)
        # get: status, headers, text; a 302 stays visible with follow=False
        status, headers, text = self.get('/')
        self.assertEqual(status, 200); self.assertIn('text/html', headers['Content-Type']); self.assertIn('<html', text)
        self.assertEqual(self.get('/p/gamma/nothing-here')[0], 404)
        # /login on the host machine redirects to `next`: follow=False shows the redirect itself, follow=True lands on the page
        status, headers, _ = self.get('/login?next=/p/gamma/fx-doc', follow=False)
        self.assertEqual((status, headers.get('Location')), (303, '/p/gamma/fx-doc'))
        status, headers, text = self.get('/login?next=/p/gamma/fx-doc')
        self.assertEqual(status, 200); self.assertIn('fx-doc', text)
        # no_js_page and overflow_x
        p = self.no_js_page(390, 844); p.goto(self.base + '/')
        self.assertLessEqual(self.overflow_x(p), 0)
        self.assertEqual(self.page(1440, 900, onboarding=False).evaluate('1'), 1)

    def test_comment_review_helper_creates_a_pending_review(self):
        before = self.needs_count()
        review = self.comment_review()
        self.assertTrue(review['review']); self.assertTrue(review['href'].startswith('/workflow/zeta/comment-review?'))
        self.assertEqual(review['route'], '/p/zeta/review-doc')
        self.assertEqual(self.get(review['href'])[0], 200)
        self.assertEqual(self.needs_count(), (before or 0) + 1)

    # ---------- Task 4: the Command-K overlay and the no-script search page ----------
    def test_cmdk_opens_over_doc_and_escape_returns(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        p.mouse.wheel(0, 600)
        p.wait_for_function('() => scrollY > 0')
        # the wheel scrolls smoothly: wait until the position stops changing before taking it as the baseline
        p.evaluate('''() => new Promise(done => { let last = -1, still = 0; const tick = () => { still = scrollY === last ? still + 1 : 0; last = scrollY; still >= 6 ? done() : requestAnimationFrame(tick); }; tick(); })''')
        y = p.evaluate('scrollY'); url = p.url
        self.assertGreater(y, 0)
        p.keyboard.press('Meta+k')
        expect(p.locator('#cmdk')).to_be_visible(); expect(p.locator('#cmdk-q')).to_be_focused()
        self.assertEqual(p.locator('#cmdk').get_attribute('aria-label'), 'Search')
        self.assertEqual(p.locator('#cmdk-q').get_attribute('aria-expanded'), 'true')
        p.keyboard.press('Escape')
        expect(p.locator('#cmdk')).to_be_hidden()
        self.assertEqual((p.url, p.evaluate('scrollY')), (url, y))
        self.assertEqual(p.locator('#cmdk-q').get_attribute('aria-expanded'), 'false')

    def test_cmdk_escape_restores_focus_and_toggles_from_the_input(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        entry = p.locator('#side .side-search'); entry.focus()
        p.keyboard.press('Control+k'); expect(p.locator('#cmdk-q')).to_be_focused()
        p.keyboard.press('Control+k'); expect(p.locator('#cmdk')).to_be_hidden()   # the same shortcut closes it, even from the field
        self.assertTrue(entry.evaluate('e => e === document.activeElement'))
        entry.click(); expect(p.locator('#cmdk')).to_be_visible()   # the project column entry opens it without leaving the page
        self.assertEqual(p.url, self.base + '/')
        p.keyboard.press('Escape')
        self.assertTrue(entry.evaluate('e => e === document.activeElement'))

    def test_cmdk_traps_focus_and_has_dialog_semantics(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k'); p.locator('#cmdk-q').fill('zzzz-no-such')
        self.assertEqual(p.locator('#cmdk').evaluate('e => e.tagName + ":" + e.matches(":modal")'), 'DIALOG:true')
        self.assertEqual(p.locator('#cmdk-list').get_attribute('role'), 'listbox')
        self.assertEqual(p.locator('#cmdk-q').get_attribute('role'), 'combobox')
        for key in ['Tab'] * 8 + ['Shift+Tab'] * 8:
            p.keyboard.press(key)
            self.assertTrue(p.evaluate("!!document.activeElement.closest('#cmdk')"))

    def test_cmdk_groups_and_keyboard_open(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.locator('#side .side-search').click()
        p.locator('#cmdk-q').fill('alpha')
        groups = p.locator('#cmdk-list [data-cmdk-group]:not([hidden])').evaluate_all('es => es.map(e => e.dataset.cmdkGroup)')
        self.assertEqual(groups[0], 'projects'); self.assertIn('jump', groups)
        expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt').first).to_contain_text('Alpha')
        p.keyboard.press('Enter'); p.wait_for_url('**/p/alpha')

    def test_cmdk_arrows_cycle_through_all_groups(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        # the list re-renders when the sessions request resolves (static/cmdk.js loadSessions); wait for that before reading anything, and read
        # the selection and aria-activedescendant in one evaluate. (This test was flaky: the sessions group appears once other tests have
        # registered sessions, and a re-render between two separate reads moved the selection.)
        with p.expect_response(lambda r: r.url.split('?')[0].endswith('/api/sessions')):
            p.keyboard.press('Meta+k')
        p.evaluate("() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 80)))")
        opts = p.locator('#cmdk-list .fp-cmdk-opt'); n = opts.count()
        self.assertGreater(n, 4)
        selected = lambda: p.locator('#cmdk-list [aria-selected=true]').evaluate_all('es => es.map(e => e.id)')
        both = p.evaluate("() => ({ selected: [...document.querySelectorAll('#cmdk-list [aria-selected=true]')].map(e => e.id), active: document.getElementById('cmdk-q').getAttribute('aria-activedescendant') })")
        first = both['selected']; self.assertEqual(len(first), 1)
        self.assertEqual(both['active'], first[0])
        p.keyboard.press('ArrowUp')   # wraps to the last option, which is in the last group
        self.assertEqual(selected(), [opts.nth(n - 1).get_attribute('id')])
        p.keyboard.press('ArrowDown'); self.assertEqual(selected(), first)
        groups = p.locator('#cmdk-list [data-cmdk-group]:not([hidden])').evaluate_all('es => es.map(e => e.dataset.cmdkGroup)')
        self.assertEqual(groups, [g for g in ('projects', 'sessions', 'docs', 'jump') if g in groups])   # fixed order
        self.assertEqual(groups[-1], 'jump')
        self.assertLessEqual(p.locator('[data-cmdk-group=projects] .fp-cmdk-opt').count(), 5)
        self.assertEqual(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt').count(), 0)   # no words yet, so no documents
        p.locator('[data-cmdk-group=jump] .fp-cmdk-opt[data-href="/needs"]').hover()
        p.keyboard.press('Enter'); p.wait_for_url('**/needs')

    def test_cmdk_full_text_hit(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/beta')
        p.keyboard.press('Control+k'); p.locator('#cmdk-q').fill('sea-stone')
        expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')).to_contain_text(['Search report'])
        self.assertEqual(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt[data-href="/p/alpha/search-report"]').count(), 1)

    def test_cmdk_escapes_what_it_shows(self):
        title = '<img src=x onerror="window.__cmdk_xss=1">'
        self.publish('markup-title', '# ' + title + '\n\nmarkup-needle', 'report', 'alpha')
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k'); p.locator('#cmdk-q').fill('markup-needle')
        expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')).to_have_count(1)
        self.assertEqual(p.locator('#cmdk-list img').count(), 0)
        self.assertIsNone(p.evaluate('window.__cmdk_xss'))
        p.locator('#cmdk-q').fill('<b>x</b>')
        expect(p.locator('.fp-cmdk-empty')).to_be_visible()
        self.assertEqual(p.locator('#cmdk-list b').count(), 0)

    def test_cmdk_shows_the_sentence_that_matched(self):
        self.publish('quarry-notes', '# Quarry notes\n\n<img src=x onerror="window.__sn=1"> The pebble-needle sentence & its end.', 'report', 'alpha')
        for width in (1440, 390):
            p = self.page(width, 900); p.goto(self.base + '/')
            p.keyboard.press('Control+k'); p.locator('#cmdk-q').fill('pebble-needle')
            line = p.locator('[data-cmdk-group=docs] .fp-cmdk-sn')
            expect(line).to_contain_text('The pebble-needle sentence & its end.')
            self.assertEqual(line.locator('mark').all_inner_texts(), ['pebble-needle'])
            box, mark = line.bounding_box(), line.locator('mark').bounding_box()
            self.assertLess(mark['x'] + mark['width'], box['x'] + box['width'])   # the word itself is not cut off
            self.assertEqual(p.locator('#cmdk-list img').count(), 0); self.assertIsNone(p.evaluate('window.__sn'))
            self.assertLessEqual(self.overflow_x(p), 0)

    def test_rows_say_what_a_document_is_about(self):
        self.publish('row-summary', '# Row summary\n\nThe harbour plan needs two boats & a pier.', 'report', 'alpha')
        for width in (1440, 390):
            p = self.page(width, 900); p.goto(self.base + '/')
            line = p.locator('.fp-day .fp-board-row[data-id="alpha/row-summary"] .fp-board-sum')
            self.assertEqual(line.inner_text(), 'The harbour plan needs two boats & a pier.')
            box = line.bounding_box(); self.assertLess(box['height'], 24); self.assertLessEqual(box['x'] + box['width'], width)
            self.assertLessEqual(self.overflow_x(p), 0)

    def test_an_earlier_day_with_many_items_is_folded(self):
        day = '2026-01-05T10:%02d:00.000Z'
        for i in range(9):
            slug = 'old-day-%d' % i
            self.publish(slug, '# Old day %d\n\nText.' % i, 'report', 'old-days')
            f = self.home / 'data' / 'old-days' / slug / 'meta.json'
            meta = json.loads(f.read_text()); meta['updated'] = day % i; f.write_text(json.dumps(meta))
        p = self.page(1440, 900); p.goto(self.base + '/p/old-days?archived=1')
        rows = p.locator('.fp-day .fp-board-row')
        if rows.count() == 0: p.goto(self.base + '/p/old-days')
        self.assertEqual(rows.count(), 9); self.assertEqual(rows.locator('visible=true').count(), 6)
        p.locator('.fp-board-more').click()
        self.assertEqual(rows.locator('visible=true').count(), 9)

    def test_cmdk_empty_result_links_to_the_full_search(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k'); p.locator('#cmdk-q').fill('zzzz-no-such')
        expect(p.locator('.fp-cmdk-empty')).to_be_visible()
        self.assertEqual(p.locator('#cmdk-list [data-cmdk-group]:not([hidden])').count(), 0)
        link = p.locator('.fp-cmdk-empty a')
        self.assertEqual(link.get_attribute('href'), '/search?q=zzzz-no-such')
        link.click(); p.wait_for_url('**/search?q=zzzz-no-such')

    def test_cmdk_adds_the_current_projects_jumps(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        p.keyboard.press('Meta+k')
        hrefs = p.locator('[data-cmdk-group=jump] .fp-cmdk-opt').evaluate_all('es => es.map(e => e.dataset.href)')
        for h in ('/needs', '/settings', '/?archived=1', '/p/alpha?view=done'): self.assertIn(h, hrefs)
        self.assertFalse([h for h in hrefs if h.startswith('/workflow/')])
        # a query that names another project adds that project's jumps too
        p.locator('#cmdk-q').fill('beta')
        hrefs = p.locator('[data-cmdk-group=jump] .fp-cmdk-opt').evaluate_all('es => es.map(e => e.dataset.href)')
        self.assertIn('/p/beta?view=done', hrefs); self.assertNotIn('/needs', hrefs)

    def test_cmdk_sessions_group(self):
        self.fixture('cmdk-busy-001', state='busy', user='Refactor the export button')
        self.fixture('cmdk-idle-002', state='idle', user='Review the parser tests')
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k')
        expect(p.locator('[data-cmdk-group=sessions] .fp-cmdk-opt[data-href="/sessions/cmdk-busy-001"]')).to_have_count(1)
        self.assertEqual(p.locator('[data-cmdk-group=sessions] .fp-cmdk-opt[data-href="/sessions/cmdk-idle-002"]').count(), 0)   # empty field: running ones only
        p.locator('#cmdk-q').fill('parser')
        expect(p.locator('[data-cmdk-group=sessions] .fp-cmdk-opt[data-href="/sessions/cmdk-idle-002"]')).to_have_count(1)

    def test_cmdk_uses_only_the_last_full_text_request(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        calls = []
        p.on('request', lambda r: calls.append(r.url) if '/api/search' in r.url else None)
        p.keyboard.press('Meta+k'); field = p.locator('#cmdk-q')
        field.press_sequentially('sea-stone', delay=30)
        expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')).to_contain_text(['Search report'])
        self.assertEqual(len(calls), 1)   # typing faster than 150 ms sends one request, for the whole word
        self.assertIn('q=sea-stone', calls[0])
        field.fill('s')   # one letter: no request and no stale hits
        self.assertEqual(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt').count(), 0)
        self.assertEqual(len(calls), 1)

    def test_cmdk_is_full_screen_on_a_phone_and_a_panel_on_desktop(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        p.evaluate("document.querySelector('[data-search-open]').click()")
        expect(p.locator('#cmdk')).to_be_visible()
        box = p.locator('#cmdk').bounding_box()
        self.assertEqual((round(box['width']), round(box['height'])), (390, 844))
        self.assertGreaterEqual(p.locator('#cmdk-q').evaluate('e => parseFloat(getComputedStyle(e).fontSize)'), 16)
        self.assertLessEqual(self.overflow_x(p), 0)
        p = self.page(1440, 900); p.goto(self.base + '/'); p.keyboard.press('Meta+k')
        box = p.locator('#cmdk .fp-cmdk-box').bounding_box()
        self.assertEqual(round(box['width']), 640)
        self.assertAlmostEqual(box['y'], 900 * 0.12, delta=3)

    def test_search_page_without_script(self):
        p = self.no_js_page(1440, 900); p.goto(self.base + '/')
        p.locator('#side .side-search').click(); p.wait_for_url('**/search')
        p.locator('form[action="/search"] input[name=q]').fill('sea-stone'); p.keyboard.press('Enter')
        expect(p.locator('main a[href="/p/alpha/search-report"]')).to_be_visible()

    def test_search_page_lists_projects_and_escapes_the_query(self):
        status, _, text = self.get('/search?q=alp')
        self.assertEqual(status, 200); self.assertIn('href="/p/alpha"', text)
        status, _, text = self.get('/search?q=%3Cscript%3Ealert(1)%3C/script%3E')
        self.assertNotIn('<script>alert(1)', text)
        self.assertEqual(self.get('/search')[0], 200)

    def test_slash_does_not_open_in_text_fields(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/approval-item')
        field = p.locator('.ap-q textarea, .ap-q input[type=text]').first
        self.assertEqual(field.count(), 1)
        field.click(); p.keyboard.press('/')
        expect(p.locator('#cmdk')).to_be_hidden()
        p.locator('h1').first.click(); p.keyboard.press('/')   # a heading is not focusable, so focus leaves the field (a corner click would hit the rail logo link)
        expect(p.locator('#cmdk')).to_be_visible()

    def test_shortcuts_ignore_open_dialog(self):
        p = self.page(1440, 900, onboarding=True); p.goto(self.base + '/')
        p.get_by_role('button', name='Finish setup').click()
        expect(p.get_by_role('dialog', name='Finish setup')).to_be_visible()
        for key in ('/', '[', ']', 'j', 'k', 'Meta+k', 'Control+k'): p.keyboard.press(key)
        expect(p.locator('#cmdk')).to_be_hidden()
        expect(p.locator('#side')).to_be_visible()

    def test_old_list_search_is_gone(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('#q, .list-filter, .ft-results').count(), 0)
        p.goto(self.base + '/#q'); self.assertEqual(p.locator('#cmdk[open]').count(), 0)

    # ---------- Task 4, fix round 1 ----------
    def test_cmdk_project_rows_show_the_colour_square(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k')
        rows = p.locator('[data-cmdk-group=projects] .fp-cmdk-opt')
        self.assertGreater(rows.count(), 0)
        self.assertEqual(p.locator('[data-cmdk-group=projects] .fp-cmdk-opt .fp-cmdk-ic .fp-pc').count(), rows.count())
        # one evaluate: the rows are redrawn when /api/sessions answers, so a locator could point at a node that was just replaced
        size, colour = p.evaluate('''() => { const c = document.querySelector('[data-cmdk-group=projects] .fp-pc'); const r = c.getBoundingClientRect(); return [[Math.round(r.width), Math.round(r.height)], getComputedStyle(c).backgroundColor]; }''')
        self.assertEqual(size, [8, 8])
        self.assertNotIn(colour, ('rgba(0, 0, 0, 0)', 'transparent'))

    def test_cmdk_lists_pinned_projects_first_when_the_field_is_empty(self):
        self.post('/api/pin', {'kind': 'project', 'id': 'beta', 'pinned': True})
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'project', 'id': 'beta', 'pinned': False}))
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k')
        hrefs = p.locator('[data-cmdk-group=projects] .fp-cmdk-opt').evaluate_all('es => es.map(e => e.dataset.href)')
        self.assertEqual(hrefs[0], '/p/beta'); self.assertLessEqual(len(hrefs), 5)
        self.assertEqual(len(hrefs), len(set(hrefs)))

    def test_cmdk_does_not_open_over_the_modal_document_drawer(self):
        # the drawer is a div with role=dialog aria-modal=true, not a <dialog>: the shortcuts must still stand down
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        p.locator('.fp-doc-bar [data-sheet=agent]').click()
        p.wait_for_function("() => document.getElementById('article-rail').classList.contains('is-open')")
        self.assertEqual(p.locator('#article-rail').get_attribute('aria-modal'), 'true')
        for key in ('Control+k', 'Meta+k', '/', '[', ']', 'j', 'k'): p.keyboard.press(key)
        expect(p.locator('#cmdk')).to_be_hidden()
        self.assertTrue(p.evaluate("!!document.activeElement.closest('#article-rail')"))
        self.assertTrue(p.evaluate("document.getElementById('article-rail').classList.contains('is-open')"))
        p.keyboard.press('Escape')
        self.assertFalse(p.evaluate("document.getElementById('article-rail').classList.contains('is-open')"))

    def test_cmdk_opened_from_the_phone_project_sheet_keeps_focus_somewhere_real(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        p.locator('.fp-tabbar [data-nav=projects]').click()
        p.wait_for_function("() => document.body.classList.contains('side-open')")
        p.locator('#side .side-search').click()
        expect(p.locator('#cmdk')).to_be_visible()   # the sheet is aria-modal too, but its own search entry must work
        p.keyboard.press('Escape')
        expect(p.locator('#cmdk')).to_be_hidden()
        # the sheet closed when the link was tapped, so the entry is gone: focus goes to the Projects tab, not to <body>
        self.assertEqual(p.evaluate('document.activeElement.tagName'), 'A')
        self.assertTrue(p.evaluate("document.activeElement.matches('.fp-tabbar [data-nav=projects]')"))

    def test_cmdk_marks_archived_documents_and_ranks_them_last(self):
        hits = json.loads(self.get('/api/search?q=opening%20context')[2])
        self.assertGreaterEqual(len(hits), 3)
        self.assertTrue(all(isinstance(h['archived'], bool) for h in hits))
        first = hits[0]['id']
        self.post('/api/archive', {'id': first, 'archived': True})
        self.addCleanup(lambda: self.post('/api/archive', {'id': first, 'archived': False}))
        self.assertTrue([h for h in json.loads(self.get('/api/search?q=opening%20context')[2]) if h['id'] == first][0]['archived'])
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.keyboard.press('Meta+k'); p.locator('#cmdk-q').fill('opening context')
        docs = p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')
        expect(docs.last).to_have_attribute('data-archived', '1')
        self.assertIn('Archived', docs.last.inner_text())
        self.assertEqual(docs.last.get_attribute('data-href'), '/p/' + first)
        self.assertEqual(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt[data-archived]').count(), 1)
        # the no-script page: the same order and a tag
        status, _, text = self.get('/search?q=opening%20context')
        rows = re.findall(r'<a class="fp-search-row fp-search-hit" href="([^"]+)"( data-archived="1")?', text)
        self.assertEqual(rows[-1][0], '/p/' + first); self.assertTrue(rows[-1][1]); self.assertEqual(sum(1 for r in rows if r[1]), 1)
        self.assertIn('Archived', text.split(rows[-1][0], 1)[1].split('</a>')[0])

    def test_cmdk_refuses_links_that_could_leave_the_site(self):
        bad = ['//evil.example/x', '/\\evil.example/x', '/%5Cevil.example/x', '/%2F%2Fevil.example/x', '/\t/evil.example/x', 'javascript:alert(1)', 'https://evil.example/']
        good = '/p/alpha/search-report'
        payload = [{'id': 'x/%d' % n, 'title': 'Bad link %d' % n, 'project': 'x', 'url': u, 'archived': False, 'hits': 1, 'snippet': ''} for n, u in enumerate(bad)]
        payload.append({'id': 'alpha/search-report', 'title': 'Good link', 'project': 'alpha', 'url': good, 'archived': False, 'hits': 1, 'snippet': ''})
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.route('**/api/search*', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(payload)))
        p.keyboard.press('Meta+k'); p.locator('#cmdk-q').fill('anything')
        expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')).to_have_count(1)
        self.assertEqual(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt').get_attribute('data-href'), good)
        # a path with a real space (a project name with a space, encoded as %20) is fine
        payload[-1]['url'] = '/p/my%20project/a%20doc'
        p.locator('#cmdk-q').fill('anything else')
        expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')).to_have_count(1)

    def test_cmdk_placeholder_fits_on_a_phone(self):
        for lang in ('en', 'zh'):
            p = self.page(390, 844, lang=lang); p.goto(self.base + '/')
            p.evaluate("document.querySelector('[data-search-open]').click()")
            expect(p.locator('#cmdk')).to_be_visible()
            fit = p.locator('#cmdk-q').evaluate("""e => { const c = document.createElement('canvas').getContext('2d'); c.font = getComputedStyle(e).font;
              return [c.measureText(e.placeholder).width, e.clientWidth]; }""")
            self.assertLess(fit[0], fit[1], (lang, fit))


    # ---------- Task 5: the document page, part one (toolbar, previous / next, ⋯, file tabs) ----------
    def test_doc_toolbar_layout_and_tips(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        tools = p.locator('.fp-doc-tools')
        self.assertEqual(tools.locator('.fp-doc-acts > [data-tool]').evaluate_all('es => es.map(e => e.dataset.tool)'),
                         ['pin', 'unread', 'share', 'more', 'rail'])
        for b in tools.locator('.fp-btn--icon').all():
            self.assertTrue(b.get_attribute('aria-label') and b.get_attribute('data-tip'), b.evaluate('e => e.outerHTML'))
            self.assertEqual(b.get_attribute('aria-label'), b.get_attribute('data-tip'))
        self.assertEqual(p.locator('.fp-doc-left, [data-doc-left-toggle]').count(), 0)
        tools.locator('[data-side-toggle]').click(); expect(p.locator('#side')).to_be_hidden()
        p.reload(); expect(p.locator('#side')).to_be_hidden()
        self.assertAlmostEqual((lambda b: b['y'] + b['height'] / 2)(tools.bounding_box()), 28, delta=3)
        # the crumbs: colour square, project link, a slash, the title; Share is the one button with text
        crumbs = tools.locator('nav.fp-doc-crumbs')
        self.assertEqual(crumbs.locator('.fp-pc').count(), 1)
        self.assertEqual(crumbs.locator('a').get_attribute('href'), '/p/alpha')
        self.assertEqual(crumbs.inner_text().split(), ['alpha', '/', 'Search', 'report'])
        self.assertEqual(tools.locator('[data-tool=share]').inner_text().strip(), 'Share')
        self.assertEqual(tools.locator('[data-tool=share].fp-btn--icon').count(), 0)
        # the contents button follows the crumbs and the arrows (this document has headings)
        self.assertEqual(tools.locator('button[data-doc-toc]').count(), 1)
        expect(tools.locator('button[data-doc-toc]')).to_be_visible()
        toc, step, acts = (tools.locator(x).first.bounding_box() for x in ('.fp-doc-toc-btn', '.fp-doc-step', '.fp-doc-acts'))
        self.assertGreater(toc['x'], step['x']); self.assertLess(toc['x'] + toc['width'], acts['x'])

    def test_doc_toolbar_tips_show_at_once_and_lean_inwards_at_the_edge(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        pin = p.locator('.fp-doc-tools [data-tool=pin]')
        self.assertEqual(pin.evaluate("e => getComputedStyle(e, '::after').content"), 'none')
        pin.hover()
        self.assertEqual(pin.evaluate("e => getComputedStyle(e, '::after').content"), '"Pin"')
        self.assertEqual(pin.evaluate("e => getComputedStyle(e, '::after').transitionDelay"), '0s')
        self.assertEqual(pin.evaluate("e => getComputedStyle(e, '::after').animationDelay"), '0s')
        # keyboard focus shows it too
        p.locator('.fp-doc-tools [data-tool=unread]').focus(); p.keyboard.press('Shift+Tab'); p.keyboard.press('Tab')
        self.assertEqual(p.locator('.fp-doc-tools [data-tool=unread]').evaluate("e => getComputedStyle(e, '::after').content"), '"%s"' % p.locator('.fp-doc-tools [data-tool=unread]').get_attribute('data-tip'))
        # the last button sits at the screen edge: its tip hangs inwards (anchored to its right edge)
        rail = p.locator('.fp-doc-tools [data-tool=rail]'); rail.hover()
        self.assertEqual(rail.evaluate("e => [getComputedStyle(e, '::after').right, getComputedStyle(e, '::after').transform]"), ['0px', 'none'])
        # ... and the side toggle at the left edge leans the other way
        side = p.locator('.fp-doc-tools [data-side-toggle]'); side.hover()
        self.assertEqual(side.evaluate("e => getComputedStyle(e, '::after').left"), '0px')

    def test_prev_next_follow_the_project_list_and_keys(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        order = p.locator('[data-section=arrivals] .fp-board-row .fp-board-link').evaluate_all('es => es.map(e => e.getAttribute("href"))')
        self.assertGreaterEqual(len(order), 3)
        p.goto(self.base + order[1])
        self.assertEqual(p.locator('[data-doc-step=prev]').get_attribute('href'), order[0])
        self.assertEqual(p.locator('[data-doc-step=next]').get_attribute('href'), order[2])
        self.assertTrue(p.locator('[data-doc-step=prev]').get_attribute('aria-label') and p.locator('[data-doc-step=prev]').get_attribute('data-tip'))
        p.keyboard.press('j'); p.wait_for_url('**' + order[2])
        p.keyboard.press('k'); p.wait_for_url('**' + order[1])
        p.goto(self.base + order[0]); self.assertEqual(p.locator('span[data-doc-step=prev][aria-disabled=true]').count(), 1)
        self.assertEqual(p.locator('a[data-doc-step=prev]').count(), 0)
        url = p.url; p.keyboard.press('k'); p.wait_for_timeout(150); self.assertEqual(p.url, url)   # nothing above it: K does nothing
        p.goto(self.base + order[-1]); self.assertEqual(p.locator('span[data-doc-step=next][aria-disabled=true]').count(), 1)

    def test_prev_next_skip_archived_and_stay_in_the_project(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        order = p.locator('[data-section=arrivals] .fp-board-row .fp-board-link').evaluate_all('es => es.map(e => e.getAttribute("href"))')
        slug = order[1].rsplit('/', 1)[1]
        self.post('/api/archive', {'id': 'alpha/' + slug, 'archived': True})
        self.addCleanup(lambda: self.post('/api/archive', {'id': 'alpha/' + slug, 'archived': False}))
        p.goto(self.base + order[0])
        self.assertEqual(p.locator('[data-doc-step=next]').get_attribute('href'), order[2])   # the archived one is skipped
        self.assertEqual(p.locator('[data-doc-step=next]').get_attribute('href').split('/')[2], 'alpha')

    def test_prev_next_skip_action_items_and_tolerate_a_lone_document(self):
        # to-dos and approvals are not in the project list, so they are not neighbours; a project's only document has none
        p = self.page(1440, 900); p.goto(self.base + '/p/beta/beta-report')
        self.assertEqual(p.locator('span[data-doc-step][aria-disabled=true]').count(), 2)
        self.assertEqual(p.locator('a[data-doc-step]').count(), 0)

    def test_more_menu_has_checklist_handoff_archive_print(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC); p.locator('[data-tool=more]').click()
        menu = p.locator('#doc-more')
        for sel in ('.arch-btn', '.print-btn', '[data-detail-open=publication]'):
            expect(menu.locator(sel)).to_be_visible()
        # the order spec 5.5 gives, and nothing that was only for phones
        names = menu.locator('.act').evaluate_all('es => es.map(e => e.textContent.trim())')
        # the fixture is published on this computer from files that still exist, so the menu also shows the source file
        reveal = {'darwin': 'Show in Finder', 'win32': 'Show in File Explorer'}.get(sys.platform, 'Open containing folder')
        self.assertEqual(names, ['Open original file', 'Download', reveal, 'Archive', 'Print or save as PDF', 'Publication details'])
        self.assertEqual(p.locator('.fp-phone-only, #detail-versions, #detail-files, .doc-detail-toggle').count(), 0)
        # archive from the menu flips its own label and the data-archived hook
        self.addCleanup(lambda: self.post('/api/archive', {'id': 'alpha/search-report', 'archived': False}))
        menu.locator('.arch-btn').click()
        p.wait_for_function("() => document.querySelector('.arch-btn').dataset.archived === '1'")
        self.assertEqual(p.locator('.arch-btn svg').count(), 1, 'the icon survives the label change')
        p.locator('[data-tool=more]').click()
        self.assertEqual(p.locator('.arch-btn').inner_text().strip(), 'Unarchive')

    def test_more_menu_has_comment_review_link_only_with_reviews(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC); p.locator('[data-tool=more]').click()
        self.assertEqual(p.locator('#doc-more a[href*="/comment-review?"]').count(), 0)
        made = self.comment_review('zeta', 'review-link-doc')
        p = self.page(1440, 900); p.goto(self.base + made['route']); p.locator('[data-tool=more]').click()
        link = p.locator('#doc-more a[href*="/comment-review?"]')
        expect(link).to_be_visible()
        self.assertTrue(link.evaluate('e => e.parentElement.firstElementChild === e'))   # the first item of the menu
        self.assertEqual(link.inner_text().strip(), 'Comment reviews')

    def test_publication_details_open_from_the_menu_only(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        panel = p.locator('#detail-publication')
        expect(panel).to_be_hidden()
        item = p.locator('#doc-more [data-detail-open=publication]')
        p.locator('[data-tool=more]').click(); item.click()
        expect(panel).to_be_visible(); self.assertIn('Content type', panel.inner_text())
        self.assertEqual(item.get_attribute('aria-expanded'), 'true')
        p.keyboard.press('Escape')
        expect(panel).to_be_hidden()
        self.assertTrue(p.locator('[data-tool=more]').evaluate('e => e === document.activeElement'))
        self.assertEqual(p.locator('.doc-inspector .doc-detail-toggle').count(), 0)

    def test_doc_meta_line_and_release_note(self):
        self.publish('note-doc', '# Note doc\n\nBody.', 'report', 'alpha')
        meta = json.loads((self.home / 'data/alpha/note-doc/meta.json').read_text())
        meta['versions'][-1]['note'] = 'Added the second table'
        (self.home / 'data/alpha/note-doc/meta.json').write_text(json.dumps(meta))
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha/note-doc')
        self.assertEqual(p.locator('.doc-meta .ver-badge').inner_text(), 'v1')
        line = p.locator('.doc-meta').inner_text()
        self.assertIn('alpha', line); self.assertIn('Codex', line)
        note = p.locator('p.doc-note')
        self.assertIn('Added the second table', note.inner_text())
        self.assertTrue(note.inner_text().startswith('This version:'), note.inner_text())
        p = self.page(1440, 900, lang='zh'); p.goto(self.base + '/p/alpha/note-doc')
        self.assertTrue(p.locator('p.doc-note').inner_text().startswith('这一版：'))

    def test_doc_reading_type_follows_the_spec(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        size = lambda sel: p.locator(sel).first.evaluate('e => { const s = getComputedStyle(e); return [s.fontSize, s.fontWeight, s.lineHeight]; }')
        self.assertEqual(size('.fp-doc-main h1.doc-title')[:2], ['26px', '600'])
        self.assertEqual(size('.fp-doc-main .prose h2')[:2], ['20px', '600'])
        fs, _, lh = size('.fp-doc-main .prose p')
        self.assertEqual(fs, '17px'); self.assertAlmostEqual(float(lh[:-2]) / 17, 1.85, delta=.01)
        self.assertEqual(p.locator('.fp-doc-main .prose').evaluate('e => getComputedStyle(e).maxWidth'), '680px')
        self.assertLessEqual(p.locator('.fp-doc-main .prose').bounding_box()['width'], 680.5)

    def test_file_tabs_overflow_into_all_menu(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/twenty-files')
        nav = p.locator('[data-file-nav] .tabs')
        self.assertEqual(nav.locator('a.tab').count(), 5)
        btn = nav.locator('.fp-files-all')
        self.assertEqual(btn.get_attribute('aria-controls'), 'fp-files-pop'); self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        self.assertEqual(btn.inner_text().strip(), 'All 20')
        expect(p.locator('#fp-files-pop')).to_be_hidden()
        btn.click()
        self.assertEqual(btn.get_attribute('aria-expanded'), 'true')
        self.assertEqual(p.locator('#fp-files-pop li').count(), 20)
        self.assertEqual(p.locator('#fp-files-pop[class~=fp-pop]').count(), 1)
        self.assertTrue(p.locator('#fp-files-pop li').first.inner_text().strip())   # name, kind and size
        # Escape closes it and gives the focus back to the button; so does a click outside
        p.keyboard.press('Escape'); expect(p.locator('#fp-files-pop')).to_be_hidden()
        self.assertTrue(btn.evaluate('e => e === document.activeElement'))
        btn.click(); p.locator('h1.doc-title').click(); expect(p.locator('#fp-files-pop')).to_be_hidden()
        btn.click()
        p.locator('#fp-files-pop a').nth(15).click()
        expect(p.locator('[data-file-nav] a.tab[aria-current=page]')).to_have_count(1)   # the current file is always one of the tabs
        self.assertEqual(p.locator('[data-file-nav] a.tab').count(), 5)
        self.assertEqual(p.locator('[data-file-nav] a.tab').last.get_attribute('aria-current'), 'page')   # swapped into the last cell

    def test_file_tabs_list_download_only_files_in_the_menu(self):
        folder = self.tmp / 'mixed-files'; folder.mkdir()
        (folder / 'main.md').write_text('# Main\n\nBody.')
        for n in range(6): (folder / ('part-%d.md' % n)).write_text('# Part %d' % n)
        (folder / 'data.bin').write_bytes(b'\x00\x01')
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'mixed-files', '--json')
        p = self.page(1440, 900); p.goto(self.base + '/p/test/mixed-files')
        p.locator('.fp-files-all').click()
        self.assertEqual(p.locator('#fp-files-pop li').count(), 8)
        self.assertIn('data.bin', p.locator('#fp-files-pop').inner_text())
        self.assertEqual(p.locator('#fp-files-pop a', has_text='data.bin').get_attribute('href'), '/f/test/mixed-files/v1/data.bin')   # not a page, the file itself

    def test_one_viewable_file_with_attachments_keeps_them_reachable(self):
        folder = self.tmp / 'attach-doc'; folder.mkdir()
        (folder / 'main.md').write_text('# Main\n\nBody.')
        (folder / 'data.zip').write_bytes(b'PK\x03\x04')
        (folder / 'assets').mkdir(); (folder / 'assets' / 'chart.png').write_bytes(b'\x89PNG\r\n\x1a\n')
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'attach-doc', '--json')
        for width, height in ((1440, 900), (390, 844)):
            p = self.page(width, height); p.goto(self.base + '/p/test/attach-doc')
            btn = p.locator('.fp-files-all')
            self.assertEqual(btn.inner_text().strip(), 'All 3', width)
            btn.click()
            self.assertEqual(p.locator('#fp-files-pop li').count(), 3)
            zip_link = p.locator('#fp-files-pop a', has_text='data.zip')
            expect(zip_link).to_be_visible()
            self.assertEqual(zip_link.get_attribute('href'), '/f/test/attach-doc/v1/data.zip')
            self.assertLessEqual(self.overflow_x(p), 0)
        # no attachments, one file: no row at all
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha/search-report')
        self.assertEqual(p.locator('[data-file-nav], .fp-files-all').count(), 0)

    def test_all_files_button_stays_on_screen_on_a_phone(self):
        p = self.page(390, 844); p.goto(self.base + '/p/test/twenty-files')
        btn = p.locator('.fp-files-all'); expect(btn).to_be_visible()
        box = btn.bounding_box()
        self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 390)
        self.assertEqual(p.locator('.tabs').evaluate('e => e.scrollLeft'), 0)   # without scrolling the strip
        # it is the visible thing at the strip's right edge, not covered by a tab
        self.assertTrue(btn.evaluate("""e => { const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t === e; }"""))
        btn.click(); expect(p.locator('#fp-files-pop')).to_be_visible()

    def test_current_tab_stays_clear_of_the_pinned_all_button(self):
        for width in (390, 360):
            p = self.page(width, 844); p.goto(self.base + '/p/test/twenty-files?f=many-19.csv')
            expect(p.locator('[data-file-nav] a.tab[aria-current=page]')).to_have_count(1)
            p.wait_for_function("""() => { const t = document.querySelector('.tabs'); return t.scrollLeft > 0; }""")
            p.wait_for_timeout(200)   # the reveal runs after layout and fonts; scrolling is instant, so this only lets it settle
            tab = p.locator('[data-file-nav] a.tab[aria-current=page]').bounding_box(); btn = p.locator('.fp-files-all').bounding_box()
            self.assertLessEqual(tab['x'] + tab['width'], btn['x'] + 1, width)
            self.assertGreaterEqual(tab['x'], 0, width)
        # keyboard: tabbing to a tab that sits under the button brings it clear
        p = self.page(390, 844); p.goto(self.base + '/p/test/twenty-files')
        tabs = p.locator('[data-file-nav] a.tab'); tabs.nth(4).focus()
        tab = tabs.nth(4).bounding_box(); btn = p.locator('.fp-files-all').bounding_box()
        self.assertLessEqual(tab['x'] + tab['width'], btn['x'] + 1)

    def test_tip_is_hidden_while_its_menu_is_open(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        more = p.locator('.fp-doc-tools [data-tool=more]'); more.hover()
        self.assertEqual(more.evaluate("e => getComputedStyle(e, '::after').content"), '"More"')
        more.click()
        self.assertEqual(more.evaluate("e => getComputedStyle(e, '::after').content"), 'none')
        expect(p.locator('#doc-more')).to_be_visible()

    def test_file_tabs_without_overflow_have_no_menu(self):
        self.publish_many('three-files', 3)
        p = self.page(1440, 900); p.goto(self.base + '/p/test/three-files')
        self.assertEqual(p.locator('[data-file-nav] a.tab').count(), 3)
        self.assertEqual(p.locator('.fp-files-all, #fp-files-pop').count(), 0)

    def test_shortcuts_ignore_text_fields(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/approval-item'); url = p.url
        field = p.locator('.ap-q textarea, .ap-q input[type=text]').first
        field.click()
        for key in ('[', ']', 'j', 'k'): p.keyboard.press(key)
        self.assertEqual(p.url, url)
        expect(p.locator('#side')).to_be_visible()

    def test_prev_next_keys_stay_quiet_under_modifiers_and_modals(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        order = p.locator('[data-section=arrivals] .fp-board-row .fp-board-link').evaluate_all('es => es.map(e => e.getAttribute("href"))')
        p.goto(self.base + order[1]); url = p.url
        for key in ('Meta+j', 'Control+j', 'Alt+j', 'Shift+k'): p.keyboard.press(key)
        p.wait_for_timeout(150); self.assertEqual(p.url, url)
        # an open dialog (the share dialog)
        p.evaluate("document.querySelector('#share-owner-dialog').showModal()")
        p.keyboard.press('j'); p.keyboard.press('k'); p.wait_for_timeout(150); self.assertEqual(p.url, url)
        p.evaluate("document.querySelector('#share-owner-dialog').close()")
        # a modal that is not a <dialog> (aria-modal, like the document drawer)
        p.evaluate("""() => { const d = document.createElement('div'); d.id = 'fake-modal'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
          d.textContent = 'modal'; d.style.cssText = 'position:fixed;top:10px;left:10px;width:50px;height:50px'; document.body.append(d); }""")
        p.keyboard.press('j'); p.wait_for_timeout(150); self.assertEqual(p.url, url)
        p.evaluate("document.getElementById('fake-modal').remove()")
        p.keyboard.press('j'); p.wait_for_url('**' + order[2])
        # focus in a select or a contenteditable
        p.evaluate("""() => { const e = document.createElement('div'); e.id = 'ce'; e.contentEditable = 'true'; e.textContent = 'x'; document.body.prepend(e); e.focus(); }""")
        p.keyboard.press('j'); p.wait_for_timeout(150); self.assertTrue(p.url.endswith(order[2]))

    def test_rail_button_toggles_the_conversation(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        rail, btn = p.locator('#article-rail'), p.locator('.fp-doc-tools [data-tool=rail]')
        expect(rail).to_be_visible(); self.assertEqual(btn.get_attribute('aria-expanded'), 'true')
        btn.click(); expect(rail).to_be_hidden(); self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        p.reload(); expect(rail).to_be_hidden(); self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        btn.click(); expect(rail).to_be_visible(); self.assertEqual(btn.get_attribute('aria-expanded'), 'true')

    def test_rail_button_is_there_without_sessions_and_opens_comments(self):
        # Task 6: the right pane exists on every document page, so the toolbar button does too (it was hidden without sessions in Task 5)
        self.sessions(False)
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        btn = p.locator('.fp-doc-tools [data-tool=rail]')
        self.assertEqual(p.locator('.fp-doc-tools .fp-doc-acts > [data-tool]').evaluate_all('es => es.map(e => e.dataset.tool)'), ['pin', 'unread', 'share', 'more', 'rail'])
        self.assertEqual(btn.get_attribute('aria-expanded'), 'false'); self.assertEqual(btn.get_attribute('aria-label'), 'Show right pane (])')
        btn.click(); expect(p.locator('#article-comments-pane')).to_be_visible()
        self.assertEqual(btn.get_attribute('aria-expanded'), 'true'); self.assertEqual(btn.get_attribute('aria-label'), 'Hide right pane (])')


    # ---------- Task 6: the document page, part two (version popover, contents, the right pane, comparison) ----------
    def comment_on(self, item, quote, text='A note.'):
        slug = item.split('/')[1]
        comments = self.post('/api/comment', {'id': item, 'v': 1, 'file': slug + '.md', 'quote': quote, 'text': text})['comments']
        cid = comments[-1]['id']
        self.addCleanup(lambda: self.post('/api/comment/delete', {'id': item, 'cid': cid}))
        return cid

    def test_all_comments_go_to_the_agent_in_one_message(self):
        solo = self.fixture('cmsend-000001', agent='claude', at=self.ago(10), user='Write it', project='cmsend')
        route = self.publisher_doc('doc-cmsend', solo, project='cmsend', agent='claude'); item = 'cmsend/doc-cmsend'
        first = self.comment_on(item, 'Read it here.', 'Say who reads it.'); second = self.comment_on(item, 'More text.', 'Shorter.')
        # the message itself, from the server: both comments, their ids and how to report back
        text = json.loads(self.get('/api/comment-request?id=' + item)[2])['text']
        for part in (first, second, 'Say who reads it.', 'Shorter.', 'foliopier feedback done <id>'): self.assertIn(part, text)
        # nothing here can take a message: refused, and nothing is marked as sent
        status, data = self.post_raw('/api/sessions/comment', {'id': item, 'cids': [first, second], 'nonce': 'comments-000001'})
        self.assertEqual(status, 409); self.assertEqual(data['url'], '/sessions/' + solo)
        self.assertEqual(self.post_raw('/api/sessions/comment', {'id': item, 'cids': [first, 'c-gone'], 'nonce': 'comments-000002'})[0], 409)
        responses = json.loads((self.home / 'data' / item / 'responses.json').read_text())
        self.assertFalse([c for c in responses['comments'] if c.get('agentDelivery')])
        p = self.page(1440, 900); sent = []
        handed = lambda **extra: [{**c, 'agentDelivery': {'session': solo, 'marker': '', 'nonce': 'comments-000003', **extra}} for c in responses['comments']]
        p.route('**/api/sessions/comment', lambda r: (sent.append(r.request.post_data_json), r.fulfill(json={'ok': True, 'url': '/sessions/' + solo, 'comments': handed()})))
        p.goto(self.base + route)
        bar = p.locator('#comments [data-cm-send]'); button = bar.locator('[data-cm-send-all]')
        expect(button).to_have_text('Send 2 comments to the agent'); button.click()
        expect(bar).to_contain_text('Sent. The agent publishes a new version when it is done.'); expect(button).to_be_hidden()
        self.assertEqual(bar.locator('a').get_attribute('href'), '/sessions/' + solo)
        self.assertEqual(len(sent), 1); self.assertEqual(sent[0]['cids'], [first, second])
        self.assertEqual(p.locator('#comments .cm-st').all_inner_texts(), ['Sent to the agent'] * 2)
        # it may not have arrived: not offered for sending again, only for copying, and the page says to look first
        p.unroute('**/api/sessions/comment')
        p.route('**/api/sessions/comment', lambda r: r.fulfill(status=409, json={'ok': False, 'uncertain': True, 'error': 'Check it first.', 'url': '/sessions/' + solo, 'comments': handed(uncertain=True)}))
        p.reload(); button.click()
        expect(bar).to_contain_text('Check it first.'); expect(button).to_have_text('Copy the comments for the agent')
        self.assertEqual(p.locator('#comments .cm-st').all_inner_texts(), ['Delivery not confirmed'] * 2)
        # another tab sent one of them (or a waiting message was cancelled): this page follows without a reload
        p.reload(); expect(button).to_have_text('Send 2 comments to the agent')
        path = self.home / 'data' / item / 'responses.json'; now = json.loads(path.read_text())
        now['comments'][0]['agentDelivery'] = {'session': solo, 'marker': '', 'at': now['comments'][0]['createdAt']}; path.write_text(json.dumps(now))
        self.post('/api/responded', {'id': item})
        expect(button).to_have_text('Send 1 comment to the agent')
        # what the agent has is not copied again
        text = json.loads(self.get('/api/comment-request?id=' + item + '&cids=' + second)[2])['text']
        self.assertIn('Shorter.', text); self.assertNotIn('Say who reads it.', text)

    def test_comments_that_cannot_be_sent_can_be_copied(self):
        solo = self.fixture('cmcopy-000001', agent='claude', at=self.ago(10), user='Write it', project='cmcopy')
        route = self.publisher_doc('doc-cmcopy', solo, project='cmcopy', agent='claude'); item = 'cmcopy/doc-cmcopy'
        self.comment_on(item, 'Read it here.', 'Say who reads it.')
        p = self.page(375, 800); p.add_init_script('window.copied = []'); p.goto(self.base + route)
        p.evaluate('() => { window.__copyText = async text => { window.copied.push(text); return true; }; }')
        p.locator('.fp-doc-bar [data-sheet=comments]').click()
        bar = p.locator('#doc-sheet-comments [data-cm-send]'); button = bar.locator('[data-cm-send-all]')
        expect(button).to_have_text('Send 1 comment to the agent'); button.click()                     # the real server refuses: this session takes no messages
        expect(button).to_have_text('Copy the comments for the agent'); expect(bar.locator('p')).not_to_be_empty()
        button.click(); expect(bar.locator('p')).to_contain_text('Copied')
        self.assertIn('Say who reads it.', p.evaluate('window.copied[0]'))

    def test_a_session_that_cannot_be_written_to_says_why_instead_of_a_dead_box(self):
        ident = self.fixture('noend-000001', agent='claude', at=self.ago(10), user='Hello', project='noend')
        p = self.page(1440, 900); fake = {'canSend': False, 'canConnect': False, 'agent': 'claude', 'state': 'idle'}
        help_ = {'text': 'It has ended.', 'passing': False, 'copy': 'claude --resume x', 'label': 'Copy command'}
        reply = {'session': fake, 'stateLabel': 'Idle', 'html': '<p>Hi</p>', 'help': help_}
        p.route('**/api/sessions/' + ident, lambda r: r.fulfill(json=reply))
        p.goto(self.base + '/sessions/' + ident)
        expect(p.locator('[data-session-send-hint]')).to_have_text('It has ended.')
        expect(p.locator('#session-text')).to_be_hidden(); expect(p.locator('[data-session-fix] code')).to_have_text('claude --resume x')
        p.evaluate('() => { window.__copyText = async text => { window.copied = text; return true; }; }')
        p.locator('[data-session-fix] button').click(); self.assertEqual(p.evaluate('window.copied'), 'claude --resume x')
        # an agent that is only busy keeps the box, and one that can take a message again gets it back
        reply['help'] = {'text': 'Busy.', 'passing': True}
        expect(p.locator('#session-text')).to_be_visible(timeout=9000); expect(p.locator('#session-text')).to_be_disabled()
        expect(p.locator('[data-session-fix]')).to_be_hidden()
        reply['session'] = {**fake, 'canSend': True}; reply['help'] = None
        expect(p.locator('#session-text')).to_be_enabled(timeout=9000)

    def pane_state(self, p):
        return p.evaluate("""() => { const r = document.getElementById('article-rail'); return { visible: r.getClientRects().length > 0, open: r.classList.contains('is-open'),
          tab: [...r.querySelectorAll('[data-aside-tab][aria-selected=true]')].map(e => e.dataset.asideTab) }; }""")

    def test_version_popover_lists_changes_and_compare(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/two-files')
        p.locator('[data-ver-open]').click()
        pop = p.locator('#fp-ver-pop'); expect(pop).to_be_visible()
        self.assertEqual(pop.locator('li[data-v]').count(), 2)
        self.assertIn('notes.md', pop.locator('li[data-v="2"] .fp-ver-files').inner_text())
        self.assertNotIn('main.md', pop.locator('li[data-v="2"] .fp-ver-files').inner_text())
        # the version being read has no compare action; the other one has it
        self.assertEqual(pop.locator('li[data-v="2"] [data-ver-compare]').count(), 0)
        self.assertEqual(pop.locator('li[data-v="2"]').get_attribute('aria-current'), 'true')
        pop.locator('li[data-v="1"] [data-ver-compare]').click()
        self.assertIn('f=notes.md', p.url)
        expect(p.locator('.diff-n.add, .diff-n.del').first).to_be_visible()   # the compare view loads after the click
        self.assertGreater(p.locator('.diff-n.add, .diff-n.del').count(), 0)

    def test_version_popover_reading_an_old_version(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/two-files?v=1')
        btn = p.locator('[data-ver-open]')
        self.assertIn('old', btn.get_attribute('class'))
        self.assertEqual(btn.inner_text().split(), ['v1'])
        btn.click()
        pop = p.locator('#fp-ver-pop')
        self.assertEqual(pop.locator('li[data-v="1"]').get_attribute('aria-current'), 'true')
        self.assertEqual(pop.locator('li[data-v="1"] [data-ver-compare]').count(), 0)
        # comparing the newer one with the current (older) one still reads from v1 to v2
        pop.locator('li[data-v="2"] [data-ver-compare]').click()
        self.assertRegex(p.url, r'v=2&diff=1&f=notes\.md')
        # "View" goes to that version
        p.goto(self.base + '/p/test/two-files'); p.locator('[data-ver-open]').click()
        p.locator('#fp-ver-pop li[data-v="1"] [data-ver-view]').click()
        self.assertIn('v=1', p.url)

    def test_single_version_shows_plain_v1(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        self.assertEqual(p.locator('[data-ver-open], #fp-ver-pop').count(), 0)
        badge = p.locator('.doc-meta .ver-badge')
        self.assertEqual(badge.inner_text(), 'v1')
        self.assertNotIn('▾', p.locator('.doc-meta').inner_text())
        self.assertEqual(p.locator('.doc-meta button').count(), 0)

    def test_version_popover_keyboard_escape_and_focus(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/two-files')
        btn = p.locator('[data-ver-open]')
        self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        btn.focus(); p.keyboard.press('Enter')
        pop = p.locator('#fp-ver-pop'); expect(pop).to_be_visible()
        self.assertEqual(btn.get_attribute('aria-expanded'), 'true')
        # opened from the keyboard the focus moves into the list: the version being read comes first
        self.assertTrue(p.evaluate("document.activeElement.closest('#fp-ver-pop') !== null"))
        self.assertEqual(p.evaluate("document.activeElement.closest('li').dataset.v"), '2')
        p.keyboard.press('ArrowDown')
        self.assertEqual(p.evaluate("document.activeElement.closest('li').dataset.v"), '1')
        p.keyboard.press('ArrowUp')
        self.assertEqual(p.evaluate("document.activeElement.closest('li').dataset.v"), '2')
        p.keyboard.press('Escape'); expect(pop).to_be_hidden()
        self.assertTrue(btn.evaluate('e => e === document.activeElement'))
        self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        # a click outside closes it too, and the mouse does not steal the focus into the list
        btn.click(); expect(pop).to_be_visible(); p.locator('h1.doc-title').click(); expect(pop).to_be_hidden()

    def test_version_popover_fits_a_phone(self):
        p = self.page(390, 844); p.goto(self.base + '/p/test/two-files')
        p.locator('[data-ver-open]').click()
        pop = p.locator('#fp-ver-pop'); expect(pop).to_be_visible()
        box = pop.bounding_box()
        self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 390)
        self.assertLessEqual(self.overflow_x(p), 0)
        act = pop.locator('li[data-v="1"] [data-ver-compare]'); ab = act.bounding_box()
        self.assertLessEqual(ab['x'] + ab['width'], box['x'] + box['width'])
        self.assertGreaterEqual(ab['height'], 36); self.assertLessEqual(ab['height'], 48)   # one line, a touch target

    def test_compare_opens_first_changed_file(self):
        status, _, html = self.get('/p/test/two-files?diff=1')
        self.assertEqual(status, 200); self.assertIn('notes.md', html); self.assertNotIn('No changes in this file', html)
        self.assertIn('class="diff-head"', html)
        # an explicit file still wins
        status, _, html = self.get('/p/test/two-files?diff=1&f=main.md')
        self.assertEqual(status, 200); self.assertIn('No changes in this file', html)

    def test_compare_link_for_a_table_file_goes_to_the_review_workflow(self):
        # a table file compares in the review workflow; the popover links straight to it with the first changed file (image and PDF: ui-workflows.py)
        folder = self.tmp / 'kinds-doc'; folder.mkdir()
        for v in (1, 2):
            (folder / 'main.md').write_text('# Kinds\n\nUnchanged.\n')
            (folder / 'rows.csv').write_text('id,value\n1,%d\n' % v)
            self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'kinds-doc', '--json')
        p = self.page(1440, 900); p.goto(self.base + '/p/test/kinds-doc')
        p.locator('[data-ver-open]').click()
        href = p.locator('#fp-ver-pop li[data-v="1"] [data-ver-compare]').get_attribute('href')
        self.assertTrue(href.startswith('/workflow/test/compare?'), href)
        self.assertIn('file=rows.csv', href); self.assertIn('v=2', href); self.assertIn('base=1', href)

    def test_toc_button_popover(self):
        p = self.page(1600, 900); p.goto(self.base + self.DOC)
        btn = p.locator('[data-doc-toc]')
        self.assertEqual(btn.get_attribute('aria-controls'), 'fp-toc-pop'); self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        btn.click()
        self.assertEqual(btn.get_attribute('aria-expanded'), 'true')
        self.assertGreater(p.locator('#fp-toc-pop a').count(), 1)
        self.assertEqual(p.locator('#fp-toc-pop nav.toc').count(), 1)
        p.locator('#fp-toc-pop a').nth(1).click()
        expect(p.locator('#fp-toc-pop')).to_be_hidden()                 # choosing a heading closes it
        self.assertTrue(p.url.split('#')[-1])

    def test_no_headings_no_contents_button(self):
        self.publish('flat-doc', 'Just a paragraph, no headings at all.\n', 'report', 'alpha')
        p = self.page(1600, 900); p.goto(self.base + '/p/alpha/flat-doc'); p.keyboard.press(']')
        self.assertEqual(p.locator('[data-doc-toc], #fp-toc-pop').count(), 0)

    def test_toc_popover_keyboard_escape_and_focus(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        btn = p.locator('[data-doc-toc]'); pop = p.locator('#fp-toc-pop')
        btn.focus(); p.keyboard.press('Enter'); expect(pop).to_be_visible()
        self.assertTrue(p.evaluate("document.activeElement.closest('#fp-toc-pop') !== null"))
        first = p.evaluate("document.activeElement.textContent")
        p.keyboard.press('ArrowDown'); self.assertNotEqual(p.evaluate("document.activeElement.textContent"), first)
        p.keyboard.press('Escape'); expect(pop).to_be_hidden()
        self.assertTrue(btn.evaluate('e => e === document.activeElement'))
        btn.click(); expect(pop).to_be_visible(); p.mouse.click(1300, 500); expect(pop).to_be_hidden()

    def test_right_pane_tabs_chat_and_comments(self):
        route = self.publisher_pair('doc-tabs'); self.fixture('tabs-cdx-pair1', agent='codex', at=self.ago(300))
        self.comment_on('test/doc-tabs', 'Read it here.', 'Check this sentence.')
        p = self.page(1440, 900); p.goto(self.base + route)
        tabs = p.locator('#article-rail [role=tab][data-aside-tab]')
        self.assertEqual(tabs.evaluate_all('es => es.filter(e => !e.hidden).map(e => e.dataset.asideTab)'), ['claude', 'codex', 'comments'])
        self.assertEqual(p.locator('#article-rail [data-aside-tab=comments] [data-doc-comments-n]').inner_text(), '1')
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        expect(p.locator('#article-conversation-pane')).to_be_visible(); expect(p.locator('#article-comments-pane')).to_be_hidden()
        # the conversation pane has no agent tabs of its own: the agent is the pane's tab, the session picker only picks a session of that agent
        self.assertEqual(p.locator('#article-conversation-pane [data-article-agent], #article-conversation-pane [role=tab]').count(), 0)
        self.assertEqual(p.locator('#article-conversation-pane [data-article-switch]').count(), 1)
        p.locator('mark.fp-annot').first.click()
        expect(p.locator('#article-comments-pane')).to_be_visible(); expect(p.locator('#article-conversation-pane')).to_be_hidden()
        self.assertEqual(self.pane_state(p)['tab'], ['comments'])
        row = p.locator('#article-comments-pane [data-comment-id]').first
        self.assertIn('Check this sentence.', row.inner_text())
        # back to the conversation, and the choice is remembered for this tab
        tabs.first.click(); expect(p.locator('#article-conversation-pane')).to_be_visible()
        self.assertEqual(p.evaluate("sessionStorage.getItem('mydash.doc.aside')"), 'chat')
        p.locator('[data-aside-tab=comments]').click(); p.reload()
        self.assertEqual(self.pane_state(p)['tab'], ['comments'])

    def test_right_pane_tabs_keyboard(self):
        # Antigravity has nothing to do with this project: no tab, so the arrows go from Codex to 批注
        self.fixture('tabs-cdx-pair2', agent='codex', at=self.ago(300))
        p = self.page(1440, 900); p.goto(self.base + self.publisher_pair('doc-tabs-keys'))
        claude, codex, comments = p.locator('[data-aside-tab=claude]'), p.locator('[data-aside-tab=codex]'), p.locator('[data-aside-tab=comments]')
        self.assertEqual([t.get_attribute('tabindex') for t in (claude, codex, comments)], ['0', '-1', '-1'])
        claude.focus(); p.keyboard.press('ArrowRight')
        self.assertEqual(self.pane_state(p)['tab'], ['codex']); self.assertTrue(codex.evaluate('e => e === document.activeElement'))
        expect(p.locator('#article-conversation-pane')).to_be_visible()
        self.assertEqual(p.locator('#article-rail').get_attribute('data-agent'), 'codex')
        p.keyboard.press('ArrowRight')
        self.assertEqual(self.pane_state(p)['tab'], ['comments']); self.assertTrue(comments.evaluate('e => e === document.activeElement'))
        p.keyboard.press('ArrowRight')            # wraps
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        p.keyboard.press('End'); self.assertEqual(self.pane_state(p)['tab'], ['comments'])
        p.keyboard.press('Home'); self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        for tab in (claude, codex):
            self.assertEqual(tab.get_attribute('aria-controls'), 'article-conversation-pane')
        self.assertEqual(comments.get_attribute('aria-controls'), 'article-comments-pane')
        # the conversation panel is labelled by the agent tab that is selected
        self.assertEqual(p.locator('#article-conversation-pane').get_attribute('aria-labelledby'), 'aside-tab-claude')

    # ---------- one conversation tab per agent (Claude Code | Codex | 批注) ----------
    def agent_tabs_doc(self, slug, publisher='codex', project='test'):
        """Two Claude Code sessions and two Codex sessions in the project folder; the document was published by one of them."""
        tail = slug[-6:]
        ids = {
            'claude': self.fixture('tabs-cla-' + tail, agent='claude', at=self.ago(30), user='Claude question ' + tail, project=project),
            'claude2': self.fixture('tabs-clb-' + tail, agent='claude', at=self.ago(25), user='Claude other ' + tail, project=project),
            'codex': self.fixture('tabs-cdx-' + tail, agent='codex', at=self.ago(20), user='Codex question ' + tail, project=project),
            'codex2': self.fixture('tabs-cdy-' + tail, agent='codex', at=self.ago(15), user='Codex other ' + tail, project=project),
        }
        return self.publisher_doc(slug, ids[publisher], project=project), ids

    def agy_session(self, n, project='test'):
        """An Antigravity session in the project, which is what gives it a tab there."""
        return self.fixture('41111111-2222-4333-8444-5555555556%02d' % n, agent='antigravity', at=self.ago(40), user='Antigravity question %d' % n, project=project)

    def workbuddy_session(self, ident, user, project='test', edition='workbuddy'):
        """A WorkBuddy conversation as the app writes it, in the project's folder."""
        folder = (self.tmp / project).resolve(); folder.mkdir(exist_ok=True)
        now = int(time.time() * 1000)
        rows = [{'id': 'u1', 'timestamp': now - 9000, 'type': 'message', 'role': 'user', 'cwd': str(folder), 'content': [{'type': 'input_text', 'text': '<system-reminder data-role="user-context">hidden words</system-reminder>\n<user_query>%s</user_query>' % user}]},
                {'id': 'a1', 'timestamp': now - 5000, 'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': 'Here is the plan.'}]},
                {'id': 'e1', 'timestamp': now - 4000, 'type': 'acp-terminal-state', 'stopReason': 'end_turn'}, {'type': 'ai-title', 'aiTitle': 'A plan for the shop'}]
        f = self.tmp / edition / 'projects' / 'shop' / (ident + '.jsonl'); f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text('\n'.join(json.dumps(r) for r in rows) + '\n'); self.addCleanup(lambda: f.unlink(missing_ok=True))
        return folder

    SHOWN_TABS = "() => [...document.querySelectorAll('#article-rail [role=tab]')].filter(e => e.getClientRects().length).map(e => e.dataset.asideTab)"

    def picker_ids(self, p):
        # (a tab with no session picked shows 「选一个会话」 instead of the switch button; both open the same list)
        (p.locator('[data-article-switch]') if p.locator('[data-article-switch]').is_visible() else p.locator('[data-article-choose]')).click()
        ids = p.locator('#article-session [role=option]').evaluate_all('es => es.map(e => e.dataset.value)')
        p.keyboard.press('Escape')
        return sorted(ids)

    def test_agent_tabs_are_built_from_the_registry_with_icons(self):
        route, _ = self.agent_tabs_doc('doc-agtabs-000001'); self.agy_session(1)
        p = self.page(1440, 900); p.goto(self.base + route)
        tabs = p.locator('#article-rail [role=tab]:not([hidden])')
        # the agents that have a session here: one tab each, in the registry's order, then Comments
        registry = p.evaluate('Object.keys(JSON.parse(document.getElementById("agents-data").textContent))')
        self.assertEqual(registry, ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok'])
        registry = registry[:3]                                                      # the others have no session in this project: no tab
        self.assertEqual([re.sub(r'\d+$', '', x.strip()) for x in tabs.evaluate_all('es => es.map(e => e.getAttribute("aria-label") || e.innerText)')], ['Claude Code', 'Codex', 'Antigravity', 'Comments'])
        self.assertEqual(tabs.evaluate_all('es => es.map(e => e.dataset.asideTab)'), registry + ['comments'])
        for agent in registry:
            icon = p.locator('#article-rail [data-aside-tab=%s] .article-agent-icon' % agent)
            self.assertEqual(icon.count(), 1); self.assertIn('ag-' + agent, icon.get_attribute('class'))
            expect(icon.locator('svg')).to_be_visible()
        self.assertEqual(p.locator('#article-rail [data-aside-tab=comments] .article-agent-icon').count(), 0)
        self.assertEqual(p.locator('#article-rail [role=tablist]').count(), 1)
        self.assertEqual(p.locator('#article-rail [role=tab]:visible').count(), 4)

    def test_a_workbuddy_conversation_can_be_read_but_not_written_to(self):
        solo = self.fixture('tabs-wb-000001', agent='claude', at=self.ago(10), user='Claude is here too', project='tabwb')
        ident = '61111111-2222-4333-8444-555555555501'; self.workbuddy_session(ident, 'Plan the shop', project='tabwb', edition='workbuddy-ai')
        route = self.publisher_doc('doc-agwb-000001', solo, project='tabwb')
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-aside-tab=workbuddy]')).to_be_visible(timeout=20000)     # found by the next look at the folders, no hook needed
        self.assertEqual(p.evaluate(self.SHOWN_TABS), ['claude', 'workbuddy', 'comments'])
        p.locator('[data-aside-tab=workbuddy]').click()
        self.assertEqual(self.picker_ids(p), [ident])                                    # nothing is picked for the user
        p.locator('[data-article-choose]').click(); p.locator('#article-session [role=option]').click()
        expect(p.locator('#article-rail')).to_contain_text('Plan the shop')
        expect(p.locator('#article-rail')).to_contain_text('Here is the plan.')
        expect(p.locator('#article-rail')).not_to_contain_text('hidden words')
        expect(p.locator('#article-rail')).to_contain_text("You can't send to WorkBuddy from here yet.")
        icon = p.locator('[data-aside-tab=workbuddy] .article-agent-icon svg'); expect(icon).to_be_visible()
        p.goto(self.base + '/sessions/' + ident)
        expect(p.locator('h1')).to_have_text('A plan for the shop')
        expect(p.locator('[data-session-send-hint]')).to_have_text("You can't send to WorkBuddy from here yet.")
        expect(p.locator('#session-text')).to_be_hidden(); expect(p.locator('#session-send [type=submit]')).to_be_hidden()

    def test_agents_that_have_nothing_to_do_with_the_project_have_no_tab(self):
        # only Claude Code works in this project: the others are not in the row and not in 更多, on the computer and in the phone sheet
        solo = self.fixture('tabs-inv-000001', agent='claude', at=self.ago(10), user='Only Claude here', project='tabinv')
        route = self.publisher_doc('doc-aginv-000001', solo, project='tabinv')
        with urllib.request.urlopen(self.base + route) as resp: html = resp.read().decode()
        self.assertEqual(re.findall(r'data-agent-tab="(\w+)"[^>]*? hidden ', html), ['codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok'])   # hidden from the first paint, before any script
        q = self.page(375, 800); q.goto(self.base + route)
        q.locator('.fp-doc-bar [data-sheet=agent]').click(); expect(q.locator('#article-rail')).to_be_visible()
        self.assertEqual(q.evaluate(self.SHOWN_TABS), ['claude'])
        q.close()
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', solo)
        self.assertEqual(p.evaluate(self.SHOWN_TABS), ['claude', 'comments'])
        expect(p.locator('#article-rail [data-more-agents]')).to_be_hidden()
        # the arrows step over the hidden ones
        p.locator('[data-aside-tab=claude]').focus(); p.keyboard.press('ArrowRight')
        self.assertEqual(self.pane_state(p)['tab'], ['comments'])
        p.keyboard.press('ArrowRight'); self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        # Codex gets its first session here while the page is open: its tab appears by itself and nothing else moves
        self.fixture('tabs-inv-000002', agent='codex', at=self.ago(1), user='Codex joined', project='tabinv')
        expect(p.locator('[data-aside-tab=codex]')).to_be_visible(timeout=20000)
        self.assertEqual(p.evaluate(self.SHOWN_TABS), ['claude', 'codex', 'comments'])
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])

    def test_a_remembered_tab_of_an_agent_no_longer_involved_is_not_opened(self):
        solo = self.fixture('tabs-old-000001', agent='claude', at=self.ago(10), project='tabold')
        route = self.publisher_doc('doc-agold-000001', solo, project='tabold')
        p = self.page(1440, 900)
        p.add_init_script("sessionStorage.setItem('mydash.article-tabs.tabold/doc-agold-000001', JSON.stringify({agent: 'antigravity', picks: {}}))")
        p.goto(self.base + route)
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        self.assertEqual(p.evaluate(self.SHOWN_TABS), ['claude', 'comments'])

    def test_default_agent_tab_is_the_publisher_and_the_last_one_used_is_remembered(self):
        for publisher, other in (('codex', 'claude'), ('claude', 'codex')):
            route, ids = self.agent_tabs_doc('doc-agdef-%s1' % publisher[:3], publisher)
            p = self.page(1440, 900); p.goto(self.base + route)
            self.assertEqual(self.pane_state(p)['tab'], [publisher])
            expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids[publisher])
            self.assertEqual(p.locator('#article-rail').get_attribute('data-agent'), publisher)
            p.locator('[data-aside-tab=%s]' % other).click()
            self.assertEqual(self.pane_state(p)['tab'], [other])
            p.reload()                                  # the last tab used on this document stays; a fresh page still opens on the publisher
            self.assertEqual(self.pane_state(p)['tab'], [other])
            p.evaluate('sessionStorage.clear()'); p.reload()
            self.assertEqual(self.pane_state(p)['tab'], [publisher])

    def test_agent_tab_lists_only_that_agents_sessions_and_keeps_the_draft(self):
        route, ids = self.agent_tabs_doc('doc-agsw-000001', 'codex')
        p = self.page(1440, 900); p.goto(self.base + route)
        self.assertEqual(self.picker_ids(p), sorted([ids['codex'], ids['codex2']]))
        p.locator('[data-article-compose-toggle]').click()
        expect(p.locator('label[for=article-message]')).to_have_text('Question to keep for Codex')
        p.locator('#article-message').fill('A draft for the Codex session')
        p.locator('[data-aside-tab=claude]').click()
        # the document was not published from this agent: nothing is picked for the user, the tab asks them to choose
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')
        expect(p.locator('[data-article-missing]')).to_contain_text('Choose a session to continue.')
        expect(p.locator('#article-compose [type=submit]')).to_be_disabled()
        self.assertEqual(self.picker_ids(p), sorted([ids['claude'], ids['claude2']]))
        expect(p.locator('label[for=article-message]')).to_have_text('Question to keep for Claude Code')
        self.assertEqual(p.locator('#article-message').input_value(), '')       # the Claude Code side has its own composer text
        # choose the other Claude session: it is this tab's selection, and the Codex tab keeps its own
        p.locator('[data-article-choose]').click(); p.locator('[role=option][data-value="%s"]' % ids['claude']).click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['claude'])
        expect(p.locator('[data-article-target-mode]')).to_have_text('Session you chose')
        p.locator('[data-aside-tab=codex]').click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['codex'])
        expect(p.locator('[data-article-target-mode]')).to_have_text('Published from this session')
        expect(p.locator('label[for=article-message]')).to_have_text('Question to keep for Codex')
        self.assertEqual(p.locator('#article-message').input_value(), 'A draft for the Codex session')   # the typed draft survived the round trip
        p.locator('[data-aside-tab=claude]').click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['claude'])
        p.reload(); self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['claude'])
        p.locator('[data-aside-tab=codex]').click()
        self.assertEqual(p.locator('#article-message').input_value(), 'A draft for the Codex session')

    def agy_server(self, *ids):
        """A fake Antigravity language server the FolioPier server's watcher can reach (test/fake_agy.py), listing these conversations as idle."""
        ls = fake_agy.FakeAgy(); ls.ids.update(ids); self.addCleanup(ls.close)
        hub = self.tmp / 'antigravity-data/daemon'; hub.mkdir(parents=True, exist_ok=True)
        (hub / 'hub_1.json').write_text(json.dumps({'pid': os.getpid(), 'httpPort': ls.port, 'csrfToken': fake_agy.TOKEN}))
        self.assertTrue(fake_agy.wait_until_reachable(self.home), 'the server never saw the fake Antigravity')
        return ls

    def select_doc_text(self, p):
        p.locator('.fp-doc-main .prose p').first.evaluate("e => { const r = document.createRange(); r.selectNodeContents(e); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }")
        p.locator('.fp-sel-tools').wait_for()

    def test_antigravity_tab_sends_through_the_internal_interface(self):
        # The document was published by a Codex session; the user picks the Antigravity tab and its conversation. The send button names
        # that tab's agent; the pane's entry (selection toolbar, phone bar) is always the generic "Ask agent", since the pane holds every
        # agent. Antigravity's registry row has a sending channel, so the tab gets a working composer and an image button.
        route, ids = self.agent_tabs_doc('doc-agagy-000001', 'codex')
        agy = self.fixture('41111111-2222-4333-8444-555555555571', agent='antigravity', at=self.ago(5), user='Antigravity question one', project='test')
        ls = self.agy_server(agy)
        p = self.page(1440, 900); p.goto(self.base + route)
        self.assertEqual(p.locator('#article-rail').get_attribute('data-ask-label'), 'Ask agent')   # never the publisher's name
        p.locator('[data-aside-tab=antigravity]').click()
        self.assertEqual(self.pane_state(p)['tab'], ['antigravity'])
        self.assertEqual(self.picker_ids(p), [agy])
        (p.locator('[data-article-switch]') if p.locator('[data-article-switch]').is_visible() else p.locator('[data-article-choose]')).click()
        p.locator('#article-session [role=option][data-value="%s"]' % agy).click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', agy)
        # the conversation has loaded once the session's own message shows in the pane; only then is the composer state the real one
        expect(p.locator('.article-messages')).to_contain_text('Antigravity question one', timeout=15000)
        expect(p.locator('[data-article-send-help]')).to_have_text('Connected to Antigravity')
        if p.locator('[data-article-compose-toggle]').is_visible() and p.locator('#article-compose').is_hidden(): p.locator('[data-article-compose-toggle]').click()
        expect(p.locator('label[for=article-message]')).to_have_text('Message Antigravity')
        expect(p.locator('#article-compose [type=submit]')).to_be_enabled()
        expect(p.locator('#article-compose [type=submit]')).to_have_text('Ask Antigravity')
        expect(p.locator('[data-article-add-image]')).to_be_visible()
        expect(p.locator('#article-compose-hint')).to_have_text('Only your message and the images or passages you attach will be sent.')
        # the pane's entry stays generic whichever tab shows: on a selection, and on the phone bar's button
        self.assertEqual(p.locator('#article-rail').get_attribute('data-ask-label'), 'Ask agent')
        self.select_doc_text(p)
        self.assertEqual(p.locator('.fp-sel-tools button').all_inner_texts(), ['Comment', 'Ask agent'])
        p.locator('[data-aside-tab=codex]').click()
        self.assertEqual(p.locator('#article-rail').get_attribute('data-ask-label'), 'Ask agent')
        p.locator('[data-aside-tab=antigravity]').click()
        p.locator('#article-message').fill('Please look at section two')
        p.locator('#article-compose [type=submit]').click()
        sends = ls.wait_for_send(1)
        # the words reach the conversation exactly as typed, with nothing around them
        self.assertEqual(sends, [{'cascadeId': agy, 'items': [{'text': 'Please look at section two'}]}])
        expect(p.locator('.article-delivery')).to_contain_text('Antigravity')
        self.assertEqual(p.locator('#article-message').input_value(), '')

    def test_ask_label_stays_generic_when_the_tab_changes_in_zh(self):
        route, ids = self.agent_tabs_doc('doc-agagy-000002', 'codex')
        agy = self.fixture('41111111-2222-4333-8444-555555555572', agent='antigravity', at=self.ago(5), user='Antigravity question two', project='test')
        p = self.page(1440, 900, lang='zh'); p.goto(self.base + route)
        self.assertEqual(p.locator('#article-rail').get_attribute('data-ask-label'), '问 Agent')
        p.locator('[data-aside-tab=antigravity]').click()
        self.assertEqual(p.locator('#article-rail').get_attribute('data-ask-label'), '问 Agent')

    def test_antigravity_tab_busy_conversation_cannot_be_sent_to(self):
        route, ids = self.agent_tabs_doc('doc-agagy-000003', 'codex')
        agy = self.fixture('41111111-2222-4333-8444-555555555573', agent='antigravity', at=self.ago(5), user='Antigravity question three', project='test', state='busy')
        ls = self.agy_server(agy); ls.status = fake_agy.RUNNING
        p = self.page(1440, 900); p.goto(self.base + route)
        p.locator('[data-aside-tab=antigravity]').click()
        (p.locator('[data-article-switch]') if p.locator('[data-article-switch]').is_visible() else p.locator('[data-article-choose]')).click()
        p.locator('#article-session [role=option][data-value="%s"]' % agy).click()
        expect(p.locator('.article-messages')).to_contain_text('Antigravity question three', timeout=15000)
        if p.locator('[data-article-compose-toggle]').is_visible() and p.locator('#article-compose').is_hidden(): p.locator('[data-article-compose-toggle]').click()
        # the button stays, disabled, and says why; Codex's own tab is not touched by it
        expect(p.locator('#article-compose [type=submit]')).to_be_visible()
        expect(p.locator('#article-compose [type=submit]')).to_be_disabled()
        expect(p.locator('#article-compose [type=submit]')).to_have_text('Antigravity is replying. Wait for this turn to finish, then send.')
        p.locator('[data-article-send-help]').click()
        expect(p.locator('#article-send-reason')).to_have_text('Antigravity is replying. Wait for this turn to finish, then send.')
        self.assertEqual(ls.sends, [])

    def short_antigravity(self, page):
        """Serve the document page with Antigravity's registry short name set to 'AGY' (the real row's short is its full name, which never fits next to the other two)."""
        def serve(route):
            resp = route.fetch(); html = resp.text()
            html = re.sub(r'(data-aside-tab="antigravity".*?<span class="fp-aside-tab-name">)Antigravity(</span>)', r'\1<span class="fp-aside-tab-long">Antigravity</span><span class="fp-aside-tab-short" aria-hidden="true">AGY</span>\2', html, count=1, flags=re.S)
            html = re.sub(r'(<script type="application/json" id="article-session-data">)(.*?)(</script>)', lambda m: m.group(1) + m.group(2).replace('"short":"Antigravity"', '"short":"AGY"') + m.group(3), html, count=1, flags=re.S)
            route.fulfill(response=resp, body=html)
        page.route('**/p/test/**', serve)

    VISIBLE_LABELS = """() => [...document.querySelectorAll('.fp-aside-tabs .fp-aside-tab')].filter(t => t.getClientRects().length).map(t => { const n = t.querySelector('.fp-aside-tab-name'); if (!n) return t.innerText.replace(/\\d+$/, '').trim();
      const spans = [...n.querySelectorAll('span')]; return (spans.length ? spans.filter(e => e.getClientRects().length && getComputedStyle(e).display !== 'none') : [n]).map(e => e.textContent).join(''); })"""

    def test_agent_tabs_use_short_names_when_they_fit_the_pane(self):
        route, _ = self.agent_tabs_doc('doc-agshort-00001', 'codex'); self.agy_session(2)
        p = self.page(1700, 900); self.short_antigravity(p); p.goto(self.base + route)
        expect(p.locator('#article-rail [data-aside-tab=codex]')).to_be_visible()
        self.assertEqual(p.locator('#article-rail').bounding_box()['width'], 400)      # the widest pane: three short names fit beside 批注 (at 340-374px the row is icons for the unselected tabs)
        probe = p.evaluate(self.FIT_PROBE)
        self.assertEqual((probe['fit'], probe['over'], probe['rows'], probe['inside'], probe['n']), ('short', 0, 1, True, 4))
        # the labels that can actually be seen are the registry's short names, in registry order
        self.assertEqual(p.evaluate(self.VISIBLE_LABELS), ['Claude', 'Codex', 'AGY', 'Comments'])
        # the full names stay for assistive technology
        self.assertEqual(p.locator('#article-rail [role=tab]').evaluate_all('es => es.map(e => e.getAttribute("aria-label"))')[:3], ['Claude Code', 'Codex', 'Antigravity'])

    def test_agent_tab_without_sessions_says_so(self):
        # Codex published this version but has no session in the project: it still gets its tab, and the tab says so
        solo = self.fixture('tabs-solo-000001', agent='claude', at=self.ago(10), user='Only Claude here', project='tabsolo')
        route = self.publisher_doc('doc-agsolo-000001', 'gone-solo-1', project='tabsolo', agent='codex')
        p = self.page(1440, 900); p.goto(self.base + route)
        self.assertEqual(self.pane_state(p)['tab'], ['codex'])
        self.assertEqual(p.evaluate(self.SHOWN_TABS), ['claude', 'codex', 'comments'])
        expect(p.locator('[data-article-missing]')).to_be_visible()
        expect(p.locator('[data-article-missing]')).to_contain_text('No Codex conversations in this project yet.')
        expect(p.locator('[data-article-switch]')).to_be_disabled()
        expect(p.locator('[data-article-choose]')).to_be_hidden()
        p.locator('[data-aside-tab=claude]').click()
        self.assertEqual(self.picker_ids(p), [solo])

    def test_agent_tabs_fit_the_phone_sheet(self):
        route, ids = self.agent_tabs_doc('doc-agphone-00001', 'claude'); self.agy_session(3)
        p = self.page(375, 800); p.goto(self.base + route)
        p.locator('.fp-doc-bar [data-sheet=agent]').click(); expect(p.locator('#article-rail')).to_be_visible()
        tabs = p.locator('#article-rail [role=tab]')
        visible = tabs.evaluate_all('es => es.filter(e => e.getClientRects().length).map(e => e.dataset.asideTab)')
        self.assertEqual(visible, ['claude', 'codex', 'antigravity'])            # 批注 is the phone bar's own button (R19), the sheet holds the agents
        for i in range(3):
            box = tabs.nth(i).bounding_box()
            self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 375)
            self.assertGreaterEqual(box['height'], 40)
        self.assertEqual(p.evaluate("""() => { const t = document.querySelector('#article-rail .article-rail-toolbar'); const r = document.getElementById('article-rail');
          return [t.scrollWidth - t.clientWidth, r.scrollWidth - r.clientWidth, document.documentElement.scrollWidth - innerWidth]; }"""), [0, 0, 0])
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        tabs.nth(1).click()
        self.assertEqual(self.pane_state(p)['tab'], ['codex'])
        self.assertEqual(self.picker_ids(p), sorted([ids['codex'], ids['codex2']]))
        expect(p.locator('#article-rail')).to_be_visible()

    FIT_PROBE = """() => { const l = document.querySelector('.fp-aside-tabs'), tabs = [...l.querySelectorAll('.fp-aside-tab')].filter(e => e.getClientRects().length), r = document.getElementById('article-rail').getBoundingClientRect(), hide = document.querySelector('.article-expand').getBoundingClientRect();
      return { fit: l.dataset.fit, over: l.scrollWidth - l.clientWidth, rows: new Set(tabs.map(e => Math.round(e.getBoundingClientRect().top))).size, n: tabs.length,
               inside: hide.right <= r.right && tabs.every(e => e.getBoundingClientRect().right <= l.getBoundingClientRect().right + 1),
               shown: tabs.map(e => e.innerText.replace(/\\d+$/, '').trim()) }; }"""

    def involve(self, page, *agents):
        """Serve the document page and its polls with one more (made up) session in the project for each of these agents: only agents involved in
        a project have a tab."""
        rows = [{'id': 'made-up-' + a, 'agent': a, 'state': 'idle', 'at': self.ago(60), 'title': 'Made up session', 'original': False, 'current': True} for a in agents]
        def poll(route):
            resp = route.fetch(); body = resp.json(); body['sessions'] = (body.get('sessions') or []) + rows
            route.fulfill(response=resp, json=body)
        page.route('**/api/article-sessions?*', poll)
        def add(html):
            def data(m):
                d = json.loads(m.group(2).replace('\\u003c', '<')); d['sessions'] = d['sessions'] + rows
                return m.group(1) + json.dumps(d).replace('<', '\\u003c') + m.group(3)
            return re.sub(r'(<script type="application/json" id="article-session-data">)(.*?)(</script>)', data, html, count=1, flags=re.S)
        return add

    def extra_agents(self, page, more=0, project='test'):
        """Serve the document page as if AGENTS had two more entries than the real ones; every agent but the read-only ones has a session in the project."""
        involve = self.involve(page, 'antigravity', 'gemini', 'zeta', *['more%d' % i for i in range(more)])
        def serve(route):
            resp = route.fetch(); html = resp.text()
            m = re.search(r'<button[^>]*data-aside-tab="claude".*?</button>', html, re.S)
            if not m: return route.fulfill(response=resp)
            def clone(ident, name, short):
                t = m.group(0).replace('aside-tab-claude', 'aside-tab-' + ident).replace('data-aside-tab="claude"', 'data-aside-tab="%s"' % ident).replace('data-agent-tab="claude"', 'data-agent-tab="%s"' % ident)
                t = t.replace('ag-claude', 'ag-' + ident).replace('title="Claude Code"', 'title="%s"' % name).replace('aria-label="Claude Code"', 'aria-label="%s"' % name)
                t = re.sub(r'<span class="fp-aside-tab-name">.*</span></button>', '<span class="fp-aside-tab-name"><span class="fp-aside-tab-long">%s</span><span class="fp-aside-tab-short" aria-hidden="true">%s</span></span></button>' % (name, short), t, flags=re.S)
                return t
            extra = clone('gemini', 'Gemini CLI', 'Gemini') + clone('zeta', 'Zeta Agent', 'ZA')     # ZA is not a prefix of Zeta Agent
            extra += ''.join(clone('more%d' % i, 'More agent %d' % i, 'M%d' % i) for i in range(more))
            html = html.replace('<button type="button" role="tab" id="aside-tab-comments"', extra + '<button type="button" role="tab" id="aside-tab-comments"', 1)
            def data(mm):
                d = json.loads(mm.group(2).replace('\\u003c', '<'))
                base = d['agents']['codex']
                d['agents']['gemini'] = dict(base, name='Gemini CLI', short='Gemini'); d['agents']['zeta'] = dict(base, name='Zeta Agent', short='ZA')
                for i in range(more):
                    d['agents']['more%d' % i] = dict(base, name='More agent %d' % i, short='M%d' % i)
                return mm.group(1) + json.dumps(d).replace('<', '\\u003c') + mm.group(3)
            html = re.sub(r'(<script type="application/json" id="article-session-data">)(.*?)(</script>)', data, html, count=1, flags=re.S)
            route.fulfill(response=resp, body=involve(html))
        page.route('**/p/%s/**' % project, serve)

    MORE_PROBE = """() => { const w = document.querySelector('[data-more-agents]'), b = w.querySelector('[data-menu]'), r = document.getElementById('article-rail').getBoundingClientRect(),
        l = document.querySelector('.fp-aside-tabs').getBoundingClientRect(), h = document.querySelector('.article-expand').getBoundingClientRect(), bb = b.getBoundingClientRect();
      return { shown: [...document.querySelectorAll('.fp-aside-tabs [data-agent-tab]')].filter(e => e.getClientRects().length).map(e => e.dataset.agentTab),
               more: w.hidden ? [] : [...w.querySelectorAll('[data-more-agent]')].map(e => e.dataset.moreAgent),
               // the row, then 更多, then the pane's own buttons, all inside the pane
               inline: h.right <= r.right && l.right <= (w.hidden ? h.left : bb.left) + 1 && (w.hidden || bb.right <= h.left + 1) }; }"""

    def pick_agent(self, p, ident):
        """Open an agent's tab, from 「更多」 when it is not in the row."""
        tab = p.locator('#article-rail [data-aside-tab=%s]' % ident)
        if tab.is_visible(): tab.click(); return
        p.locator('#article-rail [data-more-agents] [data-menu]').click()
        expect(p.locator('#article-more-agents')).to_be_visible()
        p.locator('#article-more-agents [data-more-agent=%s]' % ident).click()
        expect(p.locator('#article-more-agents')).to_be_hidden()

    def test_agent_tabs_that_do_not_fit_move_into_more(self):
        route, _ = self.agent_tabs_doc('doc-agfit-000001', 'codex')
        self.comment_on('test/doc-agfit-000001', 'Read it here.', 'A note for the count.')
        p = self.page(1200, 800)                                         # 1200 wide is the narrowest inline pane: 340px
        p.goto(self.base + route)
        expect(p.locator('#article-rail [data-aside-tab=codex]')).to_be_visible()
        self.assertEqual(p.locator('#article-rail').bounding_box()['width'], 340)
        three, m = p.evaluate(self.FIT_PROBE), p.evaluate(self.MORE_PROBE)
        # Claude Code and Codex have sessions here, Antigravity has not: two tabs and 批注, in one row, and nothing in 更多
        self.assertEqual((three['n'], three['over'], three['rows'], three['inside'], m['more'], m['inline']), (3, 0, 1, True, [], True), (three, m))

        self.extra_agents(p); p.goto(self.base + route)
        expect(p.locator('#article-rail [data-aside-tab=zeta]')).to_be_attached()
        self.assertEqual(p.locator('#article-rail [data-aside-tab=comments] [data-doc-comments-n]').inner_text(), '1')      # a non-zero count rides on 批注
        everyone = ['claude', 'codex', 'gemini', 'antigravity', 'zeta']
        for tab in ('claude', 'codex', 'gemini', 'antigravity', 'zeta', 'comments', 'zeta', 'codex'):
            self.pick_agent(p, tab)
            self.assertEqual(self.pane_state(p)['tab'], [tab])
            probe, m = p.evaluate(self.FIT_PROBE), p.evaluate(self.MORE_PROBE)
            self.assertEqual((probe['over'], probe['rows'], m['inline']), (0, 1, True), (tab, probe, m))
            self.assertEqual(sorted(m['shown'] + m['more']), sorted(everyone), m)
            self.assertIn('codex', m['shown'])                                            # the publisher's tab never moves
            if tab != 'comments': self.assertIn(tab, m['shown'])
            # Claude Code is the first in the registry: it leaves the row only after every other agent that could
            if 'claude' in m['more']:
                self.assertTrue(set(everyone) - {'claude', 'codex', tab} <= set(m['more']), m)
        self.pick_agent(p, 'gemini')
        self.assertEqual(p.evaluate("document.querySelector('.fp-aside-tab[aria-selected=true] .fp-aside-tab-short').textContent"), 'Gemini')   # the registry's short, not a prefix guess
        self.assertEqual(p.evaluate("document.querySelector('[data-aside-tab=zeta] .fp-aside-tab-short').textContent"), 'ZA')
        # far more agents than the pane could hold even as icons: the row keeps what fits and 更多 holds the rest, in registry order
        q = self.page(1200, 800); self.extra_agents(q, more=6); q.goto(self.base + route)
        expect(q.locator('#article-rail [data-aside-tab=more5]')).to_be_attached()
        full, m = q.evaluate(self.FIT_PROBE), q.evaluate(self.MORE_PROBE)
        self.assertEqual((full['over'], full['rows'], m['inline']), (0, 1, True), (full, m))
        self.assertIn('codex', m['shown']); self.assertIn('more5', m['more'])
        order = q.locator('#article-rail [data-agent-tab]').evaluate_all('es => es.map(e => e.dataset.agentTab)')
        self.assertEqual(m['more'], [x for x in order if x in m['more']])
        self.assertEqual(q.locator('[data-more-agents] [data-menu]').get_attribute('aria-label'), 'More agents')
        self.pick_agent(q, 'more5')
        self.assertEqual(self.pane_state(q)['tab'], ['more5'])
        self.assertEqual(q.evaluate("document.activeElement.dataset.asideTab"), 'more5')      # focus follows the choice into the row
        m = q.evaluate(self.MORE_PROBE)
        self.assertIn('more5', m['shown']); self.assertNotIn('more5', m['more'])
        self.assertEqual((q.evaluate(self.FIT_PROBE)['over'], m['inline']), (0, True))

    def test_agent_tabs_keep_their_look_when_comments_is_picked(self):
        # 批注 has no Expand button; its place stays, so the row keeps its width and the unselected agent tabs do not turn from icons
        # into names (and back) as the user moves between an agent and 批注
        route, _ = self.agent_tabs_doc('doc-agkeep-00001', 'codex')
        for width in (1200, 1300, 1440, 1600, 1700):
            p = self.page(width, 900); p.goto(self.base + route)
            expect(p.locator('#article-rail [data-aside-tab=codex]')).to_be_visible()
            look = lambda: p.evaluate("""() => { const l = document.querySelector('.fp-aside-tabs');
              return [l.dataset.fit, Math.round(l.clientWidth), [...l.querySelectorAll('[data-agent-tab]')].filter(t => !t.hidden).map(t => t.dataset.agentTab)]; }""")
            before = look()
            self.pick_agent(p, 'comments')
            self.assertEqual(self.pane_state(p)['tab'], ['comments'])
            self.assertEqual(look(), before, width)
            self.pick_agent(p, 'codex')
            self.assertEqual(look(), before, width)
            p.close()

    def test_more_agents_menu_works_in_the_phone_sheet(self):
        route, _ = self.agent_tabs_doc('doc-agmore-00001', 'claude')
        p = self.page(375, 800); self.extra_agents(p, more=6); p.goto(self.base + route)
        p.locator('.fp-doc-bar [data-sheet=agent]').click(); expect(p.locator('#article-rail')).to_be_visible()
        expect(p.locator('#article-rail [data-more-agents]')).to_be_visible()        # the row is measured once the sheet has its width
        m = p.evaluate(self.MORE_PROBE)
        # as icons, as many agents as fit stay in the row; 更多 takes the rest, the last in the registry
        # first. Claude Code (open) and Codex (the publisher) stay
        order = [x for x in p.locator('#article-rail [data-agent-tab]').evaluate_all('es => es.map(e => e.dataset.agentTab)') if x not in ('workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok')]   # no session here: in neither
        idle = [x for x in order if x not in ('claude', 'codex')]
        self.assertEqual(p.evaluate("document.querySelector('.fp-aside-tabs').dataset.fit"), 'icons')
        self.assertTrue(m['more'] and m['more'] == idle[len(idle) - len(m['more']):], m)
        self.assertEqual(m['shown'], [x for x in order if x not in m['more']], m)
        self.assertEqual(p.evaluate("""() => { const t = document.querySelector('#article-rail .article-rail-toolbar'), r = document.getElementById('article-rail');
          return [t.scrollWidth - t.clientWidth, r.scrollWidth - r.clientWidth, document.documentElement.scrollWidth - innerWidth]; }"""), [0, 0, 0])
        button = p.locator('#article-rail [data-more-agents] [data-menu]')
        self.assertGreaterEqual(button.bounding_box()['height'], 40)
        button.click()
        menu = p.locator('#article-more-agents'); expect(menu).to_be_visible()
        box = menu.bounding_box()
        self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 375); self.assertLessEqual(box['y'] + box['height'], 800)
        item = menu.locator('[data-more-agent]').last
        self.assertGreaterEqual(item.bounding_box()['height'], 44)
        ident = item.get_attribute('data-more-agent'); item.click()
        self.assertEqual(self.pane_state(p)['tab'], [ident])
        self.assertIn(ident, p.evaluate(self.MORE_PROBE)['shown'])

    FRAMES = "() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"   # the ResizeObserver refit has run

    def test_more_agents_menu_keeps_the_focus_and_escape_closes_only_the_menu(self):
        route, _ = self.agent_tabs_doc('doc-agesc-000001', 'codex')
        p = self.page(375, 800); self.extra_agents(p, more=6); p.goto(self.base + route)
        p.locator('.fp-doc-bar [data-sheet=agent]').click(); expect(p.locator('#article-rail')).to_be_visible()
        button = p.locator('#article-rail [data-more-agents] [data-menu]'); expect(button).to_be_visible()
        menu = p.locator('#article-more-agents')
        button.focus(); p.keyboard.press('Enter'); expect(menu).to_be_visible()
        p.keyboard.press('Escape')
        expect(menu).to_be_hidden(); expect(p.locator('#article-rail')).to_be_visible()      # the sheet around it stays open
        focused = "document.activeElement.getAttribute('aria-controls') || document.activeElement.dataset.moreAgent || document.activeElement.tagName"
        self.assertEqual(p.evaluate(focused), 'article-more-agents')
        # the row is refitted while the focus is in 更多 (the window changes size): it stays where it was
        p.set_viewport_size({'width': 390, 'height': 800}); p.evaluate(self.FRAMES)
        self.assertEqual(p.evaluate(focused), 'article-more-agents')
        p.keyboard.press('Enter'); expect(menu).to_be_visible()
        p.locator('#article-more-agents [data-more-agent=more3]').focus()
        p.set_viewport_size({'width': 375, 'height': 800}); p.evaluate(self.FRAMES)
        expect(menu).to_be_visible(); self.assertEqual(p.evaluate(focused), 'more3')

    def test_with_very_large_text_the_row_scrolls_and_the_publishing_sessions_agent_stays(self):
        claude = self.fixture('tabkeep-cla-00001', agent='claude', at=self.ago(10), project='tabkeep')
        # the version names Codex, but the session that published it is Claude Code's: that tab is the publisher's, as for the tab that opens
        route = self.publisher_doc('doc-agkeep-000001', claude, project='tabkeep', agent='codex')
        p = self.page(1200, 800); self.extra_agents(p, more=6, project='tabkeep'); p.goto(self.base + route)
        expect(p.locator('#article-rail [data-aside-tab=more5]')).to_be_attached()
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        p.add_style_tag(content=':root { --fp-t-13: 34px; }'); p.evaluate(self.FRAMES)   # the reader's text made very large
        for tab in ('more5', 'gemini'):
            self.pick_agent(p, tab); p.evaluate(self.FRAMES)
            probe, m = p.evaluate(self.FIT_PROBE), p.evaluate(self.MORE_PROBE)
            self.assertEqual(probe['fit'], 'scroll', probe)
            self.assertEqual(sorted(m['shown']), sorted(['claude', tab]), m)                 # only the open tab and the publisher's are left in the row
            self.assertTrue(m['inline'], m)
            # the row scrolls inside its own box: the open tab can be seen, nothing else in the pane or the page is pushed sideways
            self.assertEqual(p.evaluate("""() => { const l = document.querySelector('.fp-aside-tabs').getBoundingClientRect(), s = document.querySelector('.fp-aside-tab[aria-selected=true]').getBoundingClientRect(),
              t = document.querySelector('#article-rail .article-rail-toolbar'), r = document.getElementById('article-rail');
              return [s.left >= l.left - 1 && s.right <= l.right + 1, t.scrollWidth - t.clientWidth, r.scrollWidth - r.clientWidth, document.documentElement.scrollWidth - innerWidth]; }"""), [True, 0, 0, 0])

    # ---------- the tab that opens, and what each tab remembers ----------
    def test_default_tab_follows_the_publisher_session_then_the_version_agent_then_the_first_with_sessions(self):
        # 1. the session that published it is listed: its owner wins over the agent recorded for the version
        claude = self.fixture('tabsrc-cla-00001', agent='claude', at=self.ago(10), project='tabsrc1'); self.fixture('tabsrc-cdx-00001', agent='codex', at=self.ago(5), project='tabsrc1')
        p = self.page(1440, 900); p.goto(self.base + self.publisher_doc('doc-agsrc-000001', claude, project='tabsrc1', agent='codex'))
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', claude)
        # 2. a known agent with no session in the project still gets its own tab, and its empty state
        self.fixture('tabsrc-cdx-00002', agent='codex', at=self.ago(5), project='tabsrc2')
        p = self.page(1440, 900); p.goto(self.base + self.publisher_doc('doc-agsrc-000002', 'gone-0002', project='tabsrc2', agent='claude'))
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        expect(p.locator('[data-article-missing]')).to_contain_text('No Claude Code conversations in this project yet.')
        p.locator('[data-aside-tab=codex]').click(); expect(p.locator('[data-article-choose]')).to_be_visible()   # the other agent's session is one choice away
        # 3. the same when the whole project has no session at all (and nothing explains why: no other reason is given)
        p = self.page(1440, 900); p.goto(self.base + self.publisher_doc('doc-agsrc-000003', 'gone-0003', project='tabsrc3', agent='codex'))
        self.assertEqual(self.pane_state(p)['tab'], ['codex'])
        expect(p.locator('[data-article-missing]')).to_contain_text('No Codex conversations in this project yet.')
        # 4. the publisher is not known at all: the first agent that has a session
        self.fixture('tabsrc-cdx-00004', agent='codex', at=self.ago(5), project='tabsrc4')
        p = self.page(1440, 900); p.goto(self.base + self.publisher_doc('doc-agsrc-000004', '', project='tabsrc4', agent=''))
        self.assertEqual(self.pane_state(p)['tab'], ['codex'])
        # ... and with no session anywhere, the first tab
        p = self.page(1440, 900); p.goto(self.base + self.publisher_doc('doc-agsrc-000005', '', project='tabsrc5', agent=''))
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])

    def test_a_choice_saved_by_the_single_pick_storage_moves_to_the_agent_that_owns_it(self):
        route, ids = self.agent_tabs_doc('doc-agmig-000001', 'claude')
        item = 'test/doc-agmig-000001'
        p = self.page(1440, 900)
        p.add_init_script("if (!sessionStorage.getItem('mydash.article-chat.%s')) sessionStorage.setItem('mydash.article-chat.%s', JSON.stringify({id: '%s'}))" % (item, item, ids['codex2']))
        p.goto(self.base + route)
        # the old record is a Codex session: the Codex tab owns it, and the page opens on that tab
        self.assertEqual(self.pane_state(p)['tab'], ['codex'])
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['codex2'])
        self.assertEqual(json.loads(p.evaluate("sessionStorage.getItem('mydash.article-tabs.%s')" % item))['picks'], {'codex': ids['codex2']})
        # picking in the other tab overwrites the single record, not the Codex tab's pick
        p.locator('[data-aside-tab=claude]').click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['claude'])    # the publisher's session
        p.locator('[data-article-switch]').click(); p.locator('[role=option][data-value="%s"]' % ids['claude2']).click()
        self.assertEqual(json.loads(p.evaluate("sessionStorage.getItem('mydash.article-chat.%s')" % item)), {'id': ids['claude2']})
        p.locator('[data-aside-tab=codex]').click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['codex2'])
        # an old record of a session that is not listed has no known owner: no tab claims it
        q = self.page(1440, 900)
        q.add_init_script("sessionStorage.setItem('mydash.article-chat.%s', JSON.stringify({id: 'unknown-legacy-1'}))" % item)
        q.goto(self.base + route)
        expect(q.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['claude'])        # the publisher, as with no record
        self.assertNotIn('Looking for the session you chose', q.locator('#article-rail').inner_text())
        self.assertIsNone(q.evaluate("sessionStorage.getItem('mydash.article-chat.%s')" % item))

    def test_a_list_answer_that_arrives_after_the_tab_changed_is_discarded_whole(self):
        route, ids = self.agent_tabs_doc('doc-agstale-00001', 'codex')
        item = 'test/doc-agstale-00001'
        held, parked = [], []
        def article_sessions(route):
            if not held and 'chosen=' in route.request.url: held.append(route)
            else: parked.append(route)                  # no other poll answers while the stale one is judged
        p = self.page(1440, 900)
        p.add_init_script("sessionStorage.setItem('mydash.article-tabs.%s', JSON.stringify({agent: 'claude', picks: {claude: 'stale-claude-pick', codex: '%s'}}))" % (item, ids['codex2']))
        p.route('**/api/article-sessions*', article_sessions)
        p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')
        for _ in range(50):
            if held: break
            p.wait_for_timeout(100)
        self.assertTrue(held)
        p.locator('[data-aside-tab=codex]').click()                                  # the Claude tab's request is still on the way
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['codex2'])
        # ... and its answer says the project has no sessions, the folder is missing and the pick is gone
        scope = json.loads(p.evaluate("document.getElementById('article-session-data').textContent"))['scope']
        held[0].fulfill(json={'sessions': [], 'reason': 'project_missing', 'chosenState': 'gone', 'scope': scope})
        p.wait_for_timeout(600)
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', ids['codex2'])      # still connected to what the Codex tab picked
        self.assertEqual(self.picker_ids(p), sorted([ids['codex'], ids['codex2']]))                           # the list was not replaced
        p.locator('[data-article-details]').click()
        self.assertNotIn('folder is unavailable', p.locator('[data-article-session-detail]').inner_text())    # nor the reason
        self.assertEqual(json.loads(p.evaluate("sessionStorage.getItem('mydash.article-tabs.%s')" % item))['picks'].get('claude'), 'stale-claude-pick')   # the claude pick was not judged by a stale answer

    def test_a_late_answer_about_one_tabs_pick_does_not_touch_another_tabs_pick(self):
        route, ids = self.agent_tabs_doc('doc-aglate-000001', 'codex')
        item = 'test/doc-aglate-000001'
        held = []
        def article_sessions(route):
            if not held and 'chosen=' in route.request.url: held.append(route)       # the first answer is held back
            elif 'chosen=' in route.request.url:
                body = route.fetch().json(); body['chosenState'] = 'indexing'; route.fulfill(json=body)
            else: route.continue_()
        p = self.page(1440, 900)
        p.add_init_script("sessionStorage.setItem('mydash.article-tabs.%s', JSON.stringify({agent: 'claude', picks: {claude: 'late-claude-pick', codex: 'late-codex-pick'}}))" % item)
        p.route('**/api/article-sessions*', article_sessions)
        p.goto(self.base + route)
        self.assertEqual(self.pane_state(p)['tab'], ['claude'])
        expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')
        for _ in range(50):
            if held: break
            p.wait_for_timeout(100)
        self.assertTrue(held, 'the claude tab asked about its pick')
        p.locator('[data-aside-tab=codex]').click()                                  # the answer is still on the way
        expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')
        body = held[0].fetch().json(); body['chosenState'] = 'gone'                  # ... and it says the CLAUDE pick is gone
        held[0].fulfill(json=body)
        p.wait_for_timeout(500)
        picks = json.loads(p.evaluate("sessionStorage.getItem('mydash.article-tabs.%s')" % item))['picks']
        self.assertEqual(picks.get('codex'), 'late-codex-pick')                      # the Codex tab's pick was not forgotten by it
        expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')
        self.assertNotIn('no longer available', p.locator('[data-article-note]').inner_text())

    def test_agent_tabs_meet_contrast_in_dark_mode(self):
        route, _ = self.agent_tabs_doc('doc-agdark-000001', 'codex')
        p = self.page(1440, 900, theme='dark'); p.goto(self.base + route)
        expect(p.locator('#article-rail [data-aside-tab=codex]')).to_be_visible()
        self.assertEqual(p.locator('html').get_attribute('data-theme'), 'dark')
        self.assertEqual(self.aa_failures(p), [])
        p.locator('[data-aside-tab=claude]').click()
        self.assertEqual(self.aa_failures(p), [])
        p = self.page(375, 800, theme='dark'); p.goto(self.base + route)
        p.locator('.fp-doc-bar [data-sheet=agent]').click(); expect(p.locator('#article-rail [data-aside-tab=codex]')).to_be_visible()
        self.assertEqual(self.aa_failures(p), [])

    def test_comments_tab_hides_the_conversation_and_shows_the_empty_hint(self):
        p = self.page(1440, 900); p.goto(self.base + self.conversation_doc('doc-tabs-empty'))
        p.locator('[data-aside-tab=comments]').click()
        expect(p.locator('#article-comments-pane [data-doc-comments-empty]')).to_be_visible()
        self.assertEqual(p.locator('#article-comments-pane [data-doc-comments] li').count(), 0)
        self.assertEqual(p.locator('#article-rail [data-aside-tab=comments] [data-doc-comments-n]').inner_text(), '')

    def test_sessions_off_right_pane_has_only_comments(self):
        self.sessions(False)
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        expect(p.locator('#article-rail')).to_be_hidden()          # nothing stored and no sessions: closed by default
        self.assertTrue(p.evaluate("document.documentElement.classList.contains('doc-rail-closed')"))
        self.assertEqual(p.locator('#article-session-data, #article-conversation-pane').count(), 0)
        p.keyboard.press(']')
        expect(p.locator('#article-rail')).to_be_visible()
        self.assertEqual(p.locator('#article-rail [role=tab]').evaluate_all('es => es.map(e => e.dataset.asideTab)'), ['comments'])
        expect(p.locator('#article-comments-pane')).to_be_visible()
        self.assertEqual(p.locator('.fp-doc-tools [data-tool=rail]').get_attribute('aria-expanded'), 'true')
        p.reload(); expect(p.locator('#article-rail')).to_be_visible()   # the choice (open) is kept
        p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_hidden()

    def test_bracket_toggles_right_pane_and_persists(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        expect(p.locator('#article-rail')).to_be_visible()
        p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_hidden()
        p.reload(); expect(p.locator('#article-rail')).to_be_hidden()
        self.assertEqual(p.evaluate("localStorage.getItem('mydash.doc.rail')"), 'closed')
        p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_visible()
        self.assertEqual(p.evaluate("localStorage.getItem('mydash.doc.rail')"), 'open')

    def test_bracket_stays_quiet_in_fields_and_dialogs(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        p.locator('[data-aside-tab=codex]').click()
        p.locator('[data-article-compose-toggle]').click(); p.locator('#article-message').click()
        p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_visible()
        self.assertEqual(p.locator('#article-message').input_value(), ']')
        p.evaluate("document.activeElement.blur(); document.querySelector('#share-owner-dialog').showModal()")
        p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_visible()

    def test_narrow_desktop_doc_has_no_overflow(self):
        p = self.page(1100, 800); p.goto(self.base + self.DOC)
        expect(p.locator('#side')).to_be_visible()
        p.locator('[data-tool=rail]').click()
        self.assertTrue(p.locator('#article-rail').evaluate("e => e.classList.contains('is-open')"))   # a drawer
        self.assertLessEqual(self.overflow_x(p), 0)
        self.assertGreaterEqual(p.locator('.fp-doc-main').bounding_box()['width'], 600)
        p.keyboard.press('Escape'); self.assertFalse(p.locator('#article-rail').evaluate("e => e.classList.contains('is-open')"))
        self.assertTrue(p.locator('[data-tool=rail]').evaluate('e => e === document.activeElement'))

    def test_rail_button_opens_the_pane_itself_not_the_phone_bar(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        p.evaluate("""() => { window.__phone = 0; document.querySelectorAll('[data-article-open]').forEach(b => b.addEventListener('click', () => window.__phone++, true)); }""")
        rail = p.locator('.fp-doc-tools [data-tool=rail]')
        rail.click(); expect(p.locator('#article-rail')).to_be_hidden()
        rail.click(); expect(p.locator('#article-rail')).to_be_visible()
        self.assertEqual(p.evaluate('window.__phone'), 0)
        # in a drawer the same button opens it and Esc brings the focus back to the button
        p = self.page(1100, 800); p.goto(self.base + self.DOC)
        p.evaluate("""() => { window.__phone = 0; document.querySelectorAll('[data-article-open]').forEach(b => b.addEventListener('click', () => window.__phone++, true)); }""")
        p.locator('.fp-doc-tools [data-tool=rail]').click()
        self.assertTrue(p.locator('#article-rail').evaluate("e => e.classList.contains('is-open')"))
        self.assertEqual(p.evaluate('window.__phone'), 0)

    def test_comment_mark_in_the_text_opens_the_comments_tab(self):
        self.comment_on('alpha/search-report', 'Three confirmed security issues need fixing first.', 'Fix these before the next release.')
        p = self.page(1600, 900); p.goto(self.base + self.DOC); p.keyboard.press(']')
        self.assertEqual(p.locator('.fp-doc-main mark.fp-annot').count(), 1)
        self.assertEqual(p.locator('.fp-doc-main sup.fp-annot-n').count(), 1)
        # with the pane closed, clicking the mark opens it on the comments tab
        p.locator('mark.fp-annot').click()
        expect(p.locator('#article-comments-pane')).to_be_visible()
        self.assertIn('Fix these before the next release.', p.locator('#article-comments-pane').inner_text())
    # ---------- R18: margin comments when the right pane is closed and there is room; contents only from the toolbar ----------
    Q1, Q2 = 'Three confirmed security issues need fixing first.', 'The LAN code endpoint does not rate-limit.'

    def two_comments(self):
        self.comment_on('alpha/search-report', self.Q1, 'Fix these before the next release.')
        self.comment_on('alpha/search-report', self.Q2, 'Add a limit per device.')

    def delete_quietly(self, response):
        try:
            for c in response.json()['comments']: self.post('/api/comment/delete', {'id': 'alpha/search-report', 'cid': c['id']})
        except Exception: pass

    def token_color(self, p, token='--fp-annot'):
        # the computed colour of a CSS variable, as the browser would paint it
        return p.evaluate("""t => { const e = document.createElement('i'); e.style.color = 'var(' + t + ')'; document.body.appendChild(e);
          const c = getComputedStyle(e).color; e.remove(); return c; }""", token)

    def test_margin_comments_sit_beside_their_sentences_when_the_pane_is_closed(self):
        self.two_comments()
        p = self.page(1440, 900); p.goto(self.base + self.DOC); p.keyboard.press(']')
        notes = p.locator('.fp-doc-margin .fp-annot-note')
        expect(notes).to_have_count(2); expect(notes.first).to_be_visible(); expect(notes.nth(1)).to_be_visible()
        p.wait_for_function("document.querySelectorAll('.fp-annot-note[style*=hidden]').length === 0")
        marks = p.locator('.fp-doc-main mark.fp-annot')
        prose = p.locator('.fp-doc-main .prose').bounding_box()
        for i in range(2):
            n, m = notes.nth(i).bounding_box(), marks.nth(i).bounding_box()
            self.assertLessEqual(abs(n['y'] - m['y']), 4, (i, n, m))
            self.assertGreaterEqual(n['x'], prose['x'] + prose['width'] - 1)            # to the right of the text
        self.assertIn('Fix these before the next release.', notes.first.inner_text())
        self.assertIn('Add a limit per device.', notes.nth(1).inner_text())
        self.assertLessEqual(self.overflow_x(p), 0)
        # vermilion, from the token, in both the number line and the text
        want = self.token_color(p)
        self.assertEqual(notes.first.evaluate('e => getComputedStyle(e).color'), want)
        self.assertEqual(notes.first.locator('span').evaluate('e => getComputedStyle(e).color'), want)
        self.assertEqual(notes.first.locator('small').evaluate('e => getComputedStyle(e).color'), want)

    def test_margin_comments_follow_the_right_pane_toggle(self):
        self.two_comments()
        p = self.page(1440, 900); p.goto(self.base + self.DOC)
        notes = p.locator('.fp-doc-margin .fp-annot-note')
        self.assertEqual(p.locator('#article-rail').evaluate('e => e.getClientRects().length > 0'), True)      # open by default
        expect(notes.first).to_be_hidden()                                                                    # open pane: no margin notes
        p.keyboard.press(']'); expect(notes.first).to_be_visible(); expect(notes.nth(1)).to_be_visible()
        p.locator('.fp-doc-tools [data-tool=rail]').click(); expect(notes.first).to_be_hidden()               # the button does the same
        p.locator('.fp-doc-tools [data-tool=rail]').click(); expect(notes.first).to_be_visible()
        marks = p.locator('.fp-doc-main mark.fp-annot')
        for i in range(2):                                                                                    # still aligned after the toggles
            self.assertLessEqual(abs(notes.nth(i).bounding_box()['y'] - marks.nth(i).bounding_box()['y']), 4)
        # the highlights and the 批注 tab keep working with the pane open
        p.keyboard.press(']'); self.assertEqual(p.locator('.fp-doc-main mark.fp-annot').count(), 2)

    def test_margin_comments_stay_aligned_on_resize(self):
        p = self.page(1440, 900); p.goto(self.base + self.DOC); p.keyboard.press(']')
        notes = p.locator('.fp-doc-margin .fp-annot-note')
        self.assertEqual(notes.count(), 0)
        expect(p.locator('.fp-doc-margin')).to_be_hidden()                                                    # nothing to show, nothing drawn
        self.comment_on('alpha/search-report', self.Q2, 'Live note.')
        p.reload(); p.wait_for_selector('.fp-doc-margin .fp-annot-note', state='visible')
        # narrower: the same pane state, no room for the margin
        p.set_viewport_size({'width': 1100, 'height': 900})
        self.assertLess(p.locator('.fp-doc-main').bounding_box()['width'], 1040)
        expect(p.locator('.fp-doc-margin .fp-annot-note')).to_be_hidden()
        # wide again: the note is back and sits beside its sentence
        p.set_viewport_size({'width': 1500, 'height': 900})
        expect(p.locator('.fp-doc-margin .fp-annot-note')).to_be_visible()
        p.wait_for_function("""() => { const n = document.querySelector('.fp-annot-note'), m = document.querySelector('mark.fp-annot');
          return Math.abs(n.getBoundingClientRect().top - m.getBoundingClientRect().top) <= 4; }""")

    def test_margin_comments_appear_and_vanish_with_live_adds_and_deletes(self):
        # the page's own comment editor (select a sentence, Comment, Save) adds a margin note at once; deleting it removes the note
        p = self.page(1440, 900); p.goto(self.base + self.DOC); p.keyboard.press(']')
        self.assertEqual(p.locator('.fp-doc-margin .fp-annot-note').count(), 0)
        p.evaluate("""([q]) => { const w = document.createTreeWalker(document.querySelector('.fp-doc-main .prose'), NodeFilter.SHOW_TEXT); let n;
          while ((n = w.nextNode())) { const at = n.nodeValue.indexOf(q); if (at >= 0) { const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + q.length);
            getSelection().removeAllRanges(); getSelection().addRange(r); break; } } }""", [self.Q1])
        p.on('response', lambda r: r.url.endswith('/api/comment') and r.request.method == 'POST' and self.addCleanup(self.delete_quietly, r))
        p.locator('[data-sel=comment]').click()
        p.locator('.cm-text').fill('Typed in the page.'); p.locator('.ap-confirm').click()
        expect(p.locator('.fp-doc-margin .fp-annot-note')).to_have_count(1)
        expect(p.locator('.fp-doc-margin .fp-annot-note').first).to_be_visible()
        self.assertIn('Typed in the page.', p.locator('.fp-doc-margin .fp-annot-note').first.inner_text())
        p.once('dialog', lambda d: d.accept())
        p.locator('.cm-panel .cm-del').first.click()
        expect(p.locator('.fp-doc-margin .fp-annot-note')).to_have_count(0)

    def test_margin_note_click_opens_the_comments_tab(self):
        cid = self.comment_on('alpha/search-report', self.Q1, 'Fix these before the next release.')
        p = self.page(1440, 900); p.goto(self.base + self.DOC); p.keyboard.press(']')
        p.locator('.fp-doc-margin .fp-annot-note').first.click()
        expect(p.locator('#article-comments-pane')).to_be_visible()
        self.assertEqual(self.pane_state(p)['tab'], ['comments'])
        self.assertIn('Fix these before the next release.', p.locator('#article-comments-pane').inner_text())
        expect(p.locator('.fp-doc-margin .fp-annot-note').first).to_be_hidden()                               # the pane is open again: no margin notes

    def test_margin_comments_need_room_at_1024(self):
        self.two_comments()
        p = self.page(1024, 800); p.goto(self.base + self.DOC)
        if p.locator('#article-rail').evaluate('e => e.classList.contains("is-open")'): p.keyboard.press('Escape')
        self.assertLess(p.locator('.fp-doc-main').bounding_box()['width'], 1040)
        expect(p.locator('.fp-doc-margin .fp-annot-note').first).to_be_hidden()
        self.assertEqual(p.locator('.fp-doc-main mark.fp-annot').count(), 2)                                  # still marked in the text
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_margin_comments_use_the_dark_token(self):
        self.two_comments()
        p = self.page(1440, 900, theme='dark'); p.goto(self.base + self.DOC); p.keyboard.press(']')
        notes = p.locator('.fp-doc-margin .fp-annot-note'); expect(notes.first).to_be_visible()
        self.assertEqual(p.evaluate("document.documentElement.dataset.theme"), 'dark')
        want = self.token_color(p)
        self.assertEqual(want, 'rgb(255, 138, 115)')
        for sel in ('', 'span', 'small'):
            self.assertEqual((notes.first.locator(sel) if sel else notes.first).evaluate('e => getComputedStyle(e).color'), want)
        light = self.page(1440, 900); light.goto(self.base + self.DOC); light.keyboard.press(']')
        self.assertEqual(self.token_color(light), 'rgb(181, 50, 27)')

    def test_no_margin_contents_anywhere(self):
        # R18: the margin shows comments, never the table of contents; contents stay in the toolbar popover and the phone sheet
        self.two_comments()
        for w, h in ((1600, 900), (1440, 900), (1280, 900)):
            p = self.page(w, h); p.goto(self.base + self.DOC); p.keyboard.press(']')
            self.assertEqual(p.locator('.fp-doc-margin-toc').count(), 0, w)
            self.assertEqual(p.locator('.fp-doc-margin a[href^="#"]').count(), 0, w)
        p = self.page(1600, 900); p.goto(self.base + self.DOC); p.keyboard.press(']')
        self.assertEqual(p.locator('[data-doc-toc]').count(), 1)
        p.locator('[data-doc-toc]').click(); expect(p.locator('#fp-toc-pop')).to_be_visible()

    def test_phone_contents_sheet_is_a_dialog_with_or_without_sessions(self):
        for on in (True, False):
            self.sessions(on)
            p = self.page(390, 844); p.goto(self.base + self.DOC)
            p.locator('.fp-doc-bar [data-sheet=toc]').click()
            expect(p.locator('#doc-sheet-toc')).to_be_visible()
            self.assertGreater(p.locator('#doc-sheet-toc .toc a').count(), 1)
            self.assertEqual(p.locator('[data-article-mode]').count(), 0)

    # ---------- Task 6 fix round 1 ----------
    def test_bracket_three_times_ends_open_and_never_types_into_the_composer(self):
        p = self.page(1440, 900); p.goto(self.base + self.conversation_doc('doc-bracket'))
        rail = p.locator('#article-rail'); expect(rail).to_be_visible()
        p.keyboard.press(']'); expect(rail).to_be_hidden()            # start closed
        for _ in range(3): p.keyboard.press(']')                       # open, close, open
        expect(rail).to_be_visible()
        self.assertEqual(p.locator('#article-message').input_value(), '')
        self.assertFalse(p.evaluate("document.activeElement && document.activeElement.id === 'article-message'"))
        # the toolbar button reopens without taking the focus either
        p.locator('.fp-doc-tools [data-tool=rail]').click(); expect(rail).to_be_hidden()
        p.locator('.fp-doc-tools [data-tool=rail]').click(); expect(rail).to_be_visible()
        self.assertTrue(p.locator('.fp-doc-tools [data-tool=rail]').evaluate('e => e === document.activeElement'))
        self.assertEqual(p.locator('#article-message').input_value(), '')

    def test_reopening_the_pane_restores_the_last_tab(self):
        p = self.page(1440, 900); p.goto(self.base + self.conversation_doc('doc-lasttab'))
        p.locator('[data-aside-tab=comments]').click()
        p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_hidden()
        p.keyboard.press(']'); expect(p.locator('#article-comments-pane')).to_be_visible()
        self.assertEqual(self.pane_state(p)['tab'], ['comments'])
        p.locator('[data-aside-tab=codex]').click()
        p.locator('.fp-doc-tools [data-tool=rail]').click(); p.locator('.fp-doc-tools [data-tool=rail]').click()
        self.assertEqual(self.pane_state(p)['tab'], ['codex'])

    def test_popover_closes_when_the_focus_leaves_it(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test/two-files')
        btn, pop = p.locator('[data-ver-open]'), p.locator('#fp-ver-pop')
        btn.focus(); p.keyboard.press('Enter'); expect(pop).to_be_visible()
        for _ in range(6):                                              # Tab through the list and out of it
            p.keyboard.press('Tab')
            if not pop.is_visible(): break
        expect(pop).to_be_hidden()
        self.assertFalse(p.evaluate("!!document.activeElement.closest('#fp-ver-pop')"))
        self.assertEqual(btn.get_attribute('aria-expanded'), 'false')
        self.assertFalse(btn.evaluate('e => e === document.activeElement'), 'leaving by Tab does not pull the focus back')

    def test_popover_focus_returns_on_a_phone_sized_screen(self):
        p = self.page(390, 844); p.goto(self.base + '/p/test/two-files')
        btn, pop = p.locator('[data-ver-open]'), p.locator('#fp-ver-pop')
        btn.focus(); p.keyboard.press('Enter'); expect(pop).to_be_visible()
        p.keyboard.press('Escape'); expect(pop).to_be_hidden()
        self.assertTrue(btn.evaluate('e => e === document.activeElement'))
        p.goto(self.base + self.DOC)                                    # the phone has no Contents button; the version popover is the case
        self.assertEqual(p.locator('[data-ver-open]').count(), 0)

    def test_version_that_only_removes_files_has_a_row_and_no_compare_link(self):
        folder = self.tmp / 'removal-doc'; folder.mkdir()
        (folder / 'main.md').write_text('# Removal\n\nStays.\n'); (folder / 'gone.md').write_text('# Gone\n\nGoes.\n')
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'removal-doc', '--json')
        (folder / 'gone.md').unlink()
        self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'removal-doc', '--json')
        meta = json.loads((self.home / 'data/test/removal-doc/meta.json').read_text())
        if len(meta['versions'][-1]['files']) != 1: self.skipTest('publish carries removed files forward')
        for lang, word in (('en', 'Removed: gone.md'), ('zh', '删除了：gone.md')):
            p = self.page(1440, 900, lang=lang); p.goto(self.base + '/p/test/removal-doc'); p.locator('[data-ver-open]').click()
            self.assertIn(word, p.locator('#fp-ver-pop li[data-v="2"] .fp-ver-files').inner_text())
            self.assertEqual(p.locator('#fp-ver-pop li[data-v="1"] [data-ver-compare]').count(), 0)

    def test_bare_diff_uses_the_same_comparable_set_as_the_popover(self):
        folder = self.tmp / 'kinds-bare'; folder.mkdir()
        for v in (1, 2):
            (folder / 'main.md').write_text('# Kinds\n\nUnchanged.\n'); (folder / 'rows.csv').write_text('id,value\n1,%d\n' % v)
            (folder / 'zz-notes.md').write_text('# Notes\n\nRevision %d.\n' % v)
            self.cli('publish', str(folder), '--main', 'main.md', '--force-project', 'test', '--slug', 'kinds-bare', '--json')
        status, headers, _ = self.get('/p/test/kinds-bare?diff=1', follow=False)
        self.assertEqual(status, 302)
        self.assertTrue(headers['Location'].startswith('/workflow/test/compare?'), headers['Location'])
        self.assertIn('file=rows.csv', headers['Location'])
        p = self.page(1440, 900); p.goto(self.base + '/p/test/kinds-bare'); p.locator('[data-ver-open]').click()
        self.assertEqual(p.locator('#fp-ver-pop li[data-v="1"] [data-ver-compare]').get_attribute('href'), headers['Location'])

    # ---------- Task 7: the conversation defaults to the session that published the document ----------
    @staticmethod
    def ago(minutes):
        return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - minutes * 60))

    def wait_article_polls(self, p, n=2):
        """Wait until the rail has completed n polls (static/article-sessions.js polls every 3 s): the first may have started
        before the change under test, so a full poll after it is what proves 'a poll went by'."""
        for _ in range(n):
            with p.expect_response(lambda r: '/api/article-sessions' in r.url, timeout=10000): pass

    def publisher_pair(self, slug):
        """A document published by an older session (idle) while a newer one (busy) runs in the same folder: the old default
        ("follow the latest session") would have connected the newer one."""
        tail = slug[-6:]
        self.fixture('pub-old-' + tail, at=self.ago(180))
        self.fixture('newer-' + tail, at=self.ago(20), state='busy')
        return self.publisher_doc(slug, 'pub-old-' + tail)

    def post_raw(self, path, data):
        """(status, json) of a write request; an error status is returned, not raised."""
        req = urllib.request.Request(self.base + path, data=json.dumps(data).encode(), headers={'Content-Type': 'application/json', 'X-Mydash': '1'})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read().decode() or '{}')

    NOT_MEMBER = 'The selected session does not belong to this document’s project.'

    def test_doc_rail_defaults_to_publisher_session(self):
        route = self.publisher_pair('doc-pub-000001')
        p = self.page(1440, 900); p.goto(self.base + route)
        switch = p.locator('#article-rail [data-article-switch]')
        expect(switch).to_have_attribute('data-session-id', 'pub-old-000001')
        expect(switch).to_have_text('Switch session')
        expect(p.locator('[data-article-target-mode]')).to_have_text('Published from this session')
        self.assertIn('Claude Code', p.locator('[data-article-target-title]').inner_text())
        self.assertEqual(p.locator('#article-rail').get_by_text('Follow current conversation').count(), 0)
        self.assertEqual(p.locator('#article-rail').get_by_text('Following latest').count(), 0)
        self.assertEqual(p.locator('.article-session-update, [data-article-current], [data-article-agent]').count(), 0)
        expect(p.locator('[data-article-missing]')).to_be_hidden()
        p.reload(); expect(switch).to_have_attribute('data-session-id', 'pub-old-000001')
        # a session that starts later, in the same folder, never takes the pane over (the poll runs every 3 seconds)
        self.fixture('newest-000001', at=self.ago(1))
        self.wait_article_polls(p)
        expect(switch).to_have_attribute('data-session-id', 'pub-old-000001')
        p.locator('[data-article-switch]').click()
        self.assertEqual(p.locator('#article-session [role=option]').count(), 3)      # all three are Claude Code sessions (the tab lists one agent)

    def test_choosing_another_session_sticks_to_this_document_only(self):
        a = self.publisher_pair('doc-pub-000002'); b = self.publisher_doc('doc-pub-other', 'pub-old-000002')
        p = self.page(1440, 900); p.goto(self.base + a)
        p.locator('[data-article-switch]').click(); p.locator('[role=option][data-value="newer-000002"]').click()
        expect(p.locator('[data-article-target-mode]')).to_have_text('Session you chose')
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'newer-000002')
        self.assertEqual(json.loads(p.evaluate("sessionStorage.getItem('mydash.article-chat.test/doc-pub-000002')")), {'id': 'newer-000002'})
        p.reload(); expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'newer-000002')
        p.goto(self.base + b)
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-old-000002')
        expect(p.locator('[data-article-target-mode]')).to_have_text('Published from this session')

    def test_picker_lists_the_tabs_agent_marks_the_publisher_and_the_tab_follows_the_session(self):
        route = self.publisher_pair('doc-pub-000007')
        self.fixture('codex-seven-1', agent='codex', at=self.ago(40), state='idle')
        p = self.page(1440, 900); p.goto(self.base + route)
        p.locator('[data-article-switch]').click()
        options = p.locator('#article-session [role=option]')
        self.assertEqual(options.evaluate_all('es => es.map(e => e.dataset.value)')[0], 'pub-old-000007')   # the publisher leads
        self.assertEqual(sorted(options.evaluate_all('es => es.map(e => e.dataset.value)')), ['newer-000007', 'pub-old-000007'])   # the Claude Code tab: Claude Code sessions only
        self.assertEqual(options.locator('.article-agent-icon svg').count(), 2)
        self.assertIn('Session that published this', options.first.inner_text())
        self.assertNotIn('Session that published this', p.locator('[role=option][data-value="newer-000007"]').inner_text())
        self.assertEqual(options.first.get_attribute('aria-selected'), 'true')
        p.keyboard.press('Escape')
        p.locator('[data-aside-tab=codex]').click()
        expect(p.locator('#article-rail')).to_have_attribute('data-agent', 'codex')
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')    # published from a Claude Code session: nothing is picked here for the user
        p.locator('[data-article-choose]').click()
        self.assertEqual(p.locator('#article-session [role=option]').evaluate_all('es => es.map(e => e.dataset.value)'), ['codex-seven-1'])
        p.locator('[role=option][data-value="codex-seven-1"]').click()
        self.assertTrue(p.locator('[data-article-target-title]').inner_text().startswith('Codex'))
        p.locator('[data-aside-tab=claude]').click()
        expect(p.locator('#article-rail')).to_have_attribute('data-agent', 'claude')
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-old-000007')

    def test_publisher_missing_cases(self):
        self.fixture('busy-elsewhere-01', state='busy')
        cases = {
            'no-session': self.publisher_doc('doc-nosession', '', agent='claude'),          # no ver.session recorded (the agent is Claude Code, whose tab shows)
            'ended': self.publisher_doc('doc-ended', self.fixture('pub-ended-0001', state='ended')),
            'remote': self.publisher_doc('doc-remote', 'busy-elsewhere-01', remote=True, agent='claude'),
            'vanished': self.publisher_doc('doc-vanished', 'never-registered-1', agent='claude'),
        }
        for name, route in cases.items():
            p = self.page(1440, 900); p.goto(self.base + route)
            expect(p.locator('[data-article-missing]')).to_contain_text("Can't find the session that published this.")
            expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')
            expect(p.locator('#article-compose [type=submit]')).to_be_disabled()
            self.wait_article_polls(p)       # the poll must not pick a session either
            expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')
        # why: in the session details
        reasons = {'no-session': 'did not record', 'ended': 'has ended', 'remote': 'another computer'}
        for name, word in reasons.items():
            p = self.page(1440, 900); p.goto(self.base + cases[name])
            p.locator('[data-article-details]').click()
            self.assertIn(word, p.locator('[data-article-session-detail]').inner_text(), name)
        # an old version connects to its own publisher, not to the latest version's
        self.fixture('pub-v1-000001'); self.fixture('pub-v2-000001')
        route = self.publisher_doc('doc-two-pubs', 'pub-v1-000001'); self.publisher_doc('doc-two-pubs', 'pub-v2-000001')
        p = self.page(1440, 900); p.goto(self.base + route + '?v=1')
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-v1-000001')
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-v2-000001')

    def test_missing_publisher_choose_a_session_and_it_sticks(self):
        self.fixture('someone-missing-1', state='idle', at=self.ago(5))
        route = self.publisher_doc('doc-choose-001', 'gone-session-001', folder='test', agent='claude')
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_be_visible()
        self.assertEqual(p.locator('[data-article-missing] button[data-article-choose]').inner_text(), 'Choose a session')
        p.locator('[data-article-choose]').click()
        expect(p.locator('.article-session-picker-popover')).to_be_visible()
        p.locator('[role=option][data-value="someone-missing-1"]').click()
        expect(p.locator('[data-article-missing]')).to_be_hidden()
        expect(p.locator('[data-article-target-mode]')).to_have_text('Session you chose')
        p.reload(); expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'someone-missing-1')

    def test_publishing_message_has_doc_reference(self):
        route = self.publisher_pair('doc-pub-000003')
        p = self.page(1440, 900); p.goto(self.base + route)
        ref = p.locator('#article-rail .article-messages a.fp-doc-ref')
        expect(ref).to_have_count(1); self.assertIn('viewing now', ref.inner_text()); self.assertIn('v1', ref.inner_text())
        self.assertEqual(ref.get_attribute('href').split('?')[0], route)
        # the reference follows the poll: it is still one link after the message list is replaced
        self.wait_article_polls(p); expect(ref).to_have_count(1)
        # another session is not the publisher: no reference there
        p.locator('[data-article-switch]').click(); p.locator('[role=option][data-value="newer-000003"]').click()
        p.wait_for_selector('#article-rail .article-messages .session-message')
        expect(p.locator('#article-rail a.fp-doc-ref')).to_have_count(0)

    def test_project_ambiguous_shows_plain_message(self):
        # the viewed version's folder is gone and the project's other documents come from two different folders
        for n in (1, 2):
            (self.tmp / ('ambig-folder-%d' % n)).mkdir(exist_ok=True)
            self.publisher_doc('ambig-other-%d' % n, 'nobody-%d' % n, project='ambig', folder='ambig-folder-%d' % n)
        route = self.publisher_doc('ambig-doc', 'nobody-3', project='ambig', folder='ambig-gone')
        import shutil; shutil.rmtree(self.tmp / 'ambig-gone')
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_contain_text("Can't find the session that published this.")
        p.locator('[data-article-details]').click()
        self.assertIn('folder', p.locator('[data-article-session-detail]').inner_text())
        self.assertIn('several folders', p.locator('[data-article-session-detail]').inner_text())
        expect(p.locator('#article-compose [type=submit]')).to_be_disabled()

    def test_old_version_page_connects_and_sends_to_that_versions_publisher(self):
        # v1 was published from one folder, v2 from another: the context of the version being viewed decides which sessions belong to it
        self.fixture('pub-vone-0001', at=self.ago(30)); self.fixture('pub-vtwo-0001', at=self.ago(10), project='other-folder')
        self.publisher_doc('doc-two-folders', 'pub-vone-0001', folder='test')
        self.publisher_doc('doc-two-folders', 'pub-vtwo-0001', folder='other-folder')
        item = 'test/doc-two-folders'
        status, _, text = self.get('/api/article-sessions?id=%s&v=1' % item); self.assertEqual(status, 200)
        self.assertIn('pub-vone-0001', [s['id'] for s in json.loads(text)['sessions']])
        self.assertNotIn('pub-vtwo-0001', [s['id'] for s in json.loads(text)['sessions']])
        status, _, text = self.get('/api/article-sessions?id=%s&v=2' % item)
        self.assertIn('pub-vtwo-0001', [s['id'] for s in json.loads(text)['sessions']])
        self.assertNotIn('pub-vone-0001', [s['id'] for s in json.loads(text)['sessions']])
        article = lambda v: {'id': item, 'v': v, 'file': 'doc-two-folders.md'}
        nonce = lambda: '%032x' % random.getrandbits(128)
        # The session of the version being viewed passes the document check. A fixture session has no terminal, so what comes back is the
        # transport's own refusal, and the send answer is asserted exactly (a 400, 404 or 500 would be a different failure). That the message
        # really lands in v1's session is proved by test/codex-app.mjs (fake Codex App, 202) and by the page-level test below (the request body).
        view_only = 'This session is view-only. A verified tmux terminal is required.'
        status, body = self.post_raw('/api/sessions/send', {'id': 'pub-vone-0001', 'article': article(1), 'text': 'Question about v1', 'quote': '', 'nonce': nonce()})
        self.assertEqual((status, body.get('error')), (409, view_only))
        status, body = self.post_raw('/api/sessions/send', {'id': 'pub-vtwo-0001', 'article': article(2), 'text': 'Question about v2', 'quote': '', 'nonce': nonce()})
        self.assertEqual((status, body.get('error')), (409, view_only))
        status, body = self.post_raw('/api/sessions/connect', {'id': 'pub-vone-0001', 'article': article(1)})
        self.assertIn(status, (200, 202, 403)); self.assertNotEqual(body.get('error'), self.NOT_MEMBER)   # connect answers by platform (403 off macOS)
        # ... and the other version's session does not pass
        for path, extra in (('/api/sessions/connect', {}), ('/api/sessions/send', {'text': 'Question about v1', 'quote': '', 'nonce': nonce()})):
            status, body = self.post_raw(path, {'id': 'pub-vtwo-0001', 'article': article(1), **extra})
            self.assertEqual((status, body.get('error')), (409, self.NOT_MEMBER), path)
        # the page of v1 connects to v1's publisher
        p = self.page(1440, 900); p.goto(self.base + '/p/test/doc-two-folders?v=1')
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-vone-0001')

    # ---------- Task 7 fix round 1 ----------
    def test_old_version_page_request_names_the_viewed_version_and_its_publisher(self):
        # the page's own request (not only the server's check): the body of a send from the ?v=1 page names v1's publisher and article.v 1
        self.fixture('pub-reqone-001', at=self.ago(30)); self.fixture('pub-reqtwo-001', at=self.ago(10), project='other-folder')
        self.publisher_doc('doc-req-pages', 'pub-reqone-001', folder='test'); self.publisher_doc('doc-req-pages', 'pub-reqtwo-001', folder='other-folder')
        sent = []
        p = self.page(1440, 900)
        p.route('**/api/sessions/pub-reqone-001', lambda r: r.fulfill(json={'session': {'canSend': True, 'transport': 'tmux', 'deliveries': []}, 'stateLabel': 'Idle', 'html': '<p>Original</p>'}))
        p.route('**/api/sessions/send', lambda r: (sent.append(r.request.post_data_json), r.fulfill(json={'ok': True, 'transport': 'tmux'})))
        p.goto(self.base + '/p/test/doc-req-pages?v=1')
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-reqone-001')
        expect(p.locator('#article-compose [type=submit]')).to_be_enabled()
        p.locator('#article-message').fill('Question for v1'); p.locator('#article-compose [type=submit]').click()
        p.wait_for_function('() => document.querySelector("#article-message").value === ""')
        self.assertEqual(len(sent), 1)
        self.assertEqual((sent[0]['id'], sent[0]['article']['v'], sent[0]['article']['id']), ('pub-reqone-001', 1, 'test/doc-req-pages'))

    def test_null_body_and_bad_document_reference_are_rejected_not_500(self):
        nonce = lambda: '%032x' % random.getrandbits(128)
        for path in ('/api/sessions/send', '/api/sessions/connect', '/api/sessions/cancel'):
            self.assertEqual(self.post_raw(path, None)[0], 400, path)
        self.assertEqual(self.post_raw('/api/sessions/send', [])[0], 400)
        for bad in ('../x', '', 'solo', 'test/../x', 5):
            for path, extra in (('/api/sessions/send', {'text': 't', 'quote': '', 'nonce': nonce()}), ('/api/sessions/connect', {})):
                status, _ = self.post_raw(path, {'id': 'whatever-0001', 'article': {'id': bad, 'v': 1, 'file': 'f.md'}, **extra})
                self.assertEqual(status, 400, (path, bad))
        status, body = self.post_raw('/api/sessions/send', {'id': 'whatever-0001', 'article': {'id': 'test/no-such-doc', 'v': 1, 'file': 'f.md'}, 'text': 't', 'quote': '', 'nonce': nonce()})
        self.assertEqual((status, body.get('error')), (409, self.NOT_MEMBER))
        self.assertEqual(self.get('/api/article-sessions?id=..%2Fx&v=1')[0], 404)

    def chat_key(self, item):
        return "sessionStorage.getItem('mydash.article-chat.%s')" % item

    def test_remembered_choice_that_is_not_listed_yet_is_kept_and_connects_when_it_turns_up(self):
        pub = self.fixture('pubkeep-000001', at=self.ago(60))
        chosen = self.fixture('chosen-000001', at=self.ago(5), project='other-folder')   # known to the server, not part of this version's folder
        route = self.publisher_doc('doc-keep-001', pub)
        status, _, text = self.get('/api/article-sessions?id=test/doc-keep-001&v=1&chosen=' + chosen)
        self.assertEqual(json.loads(text)['chosenState'], 'elsewhere')
        self.assertEqual(json.loads(self.get('/api/article-sessions?id=test/doc-keep-001&v=1&chosen=' + pub)[2])['chosenState'], 'listed')
        self.assertEqual(json.loads(self.get('/api/article-sessions?id=test/doc-keep-001&v=1&chosen=never-existed-77')[2])['chosenState'], 'gone')
        real = json.loads(self.get('/api/sessions/' + chosen)[2])['session']
        phase = {'turned_up': False}
        def article_sessions(route):
            body = route.fetch().json()
            if phase['turned_up']:
                body['sessions'] = body['sessions'] + [real]; body['chosenState'] = 'listed'
            else:
                body['chosenState'] = 'indexing'      # the index is still warming up: the session is not known to be gone
            route.fulfill(json=body)
        p = self.page(1440, 900)
        p.add_init_script("if (!sessionStorage.getItem('mydash.article-chat.test/doc-keep-001')) { sessionStorage.setItem('mydash.article-chat.test/doc-keep-001', JSON.stringify({id: '%s'})); sessionStorage.setItem('mydash.article-tabs.test/doc-keep-001', JSON.stringify({picks: {claude: '%s'}})) }" % (chosen, chosen))
        p.route('**/api/article-sessions*', article_sessions)
        p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')
        self.assertNotIn("Can't find", p.locator('[data-article-missing]').inner_text())
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')    # the publisher is NOT connected in its place
        self.wait_article_polls(p)                                                            # a poll goes by; still waiting, choice kept
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')
        self.assertEqual(json.loads(p.evaluate(self.chat_key('test/doc-keep-001'))), {'id': chosen})
        expect(p.locator('#article-compose [type=submit]')).to_be_disabled()
        phase['turned_up'] = True                                                              # it reappears: the next poll connects it
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', chosen, timeout=8000)
        expect(p.locator('[data-article-target-mode]')).to_have_text('Session you chose')
        self.assertEqual(json.loads(p.evaluate(self.chat_key('test/doc-keep-001'))), {'id': chosen})

    def test_remembered_choice_that_is_gone_or_ended_is_forgotten_with_a_note(self):
        pub = self.fixture('pubfall-000001', at=self.ago(60))
        ended = self.fixture('endedpick-00001', state='ended', at=self.ago(300))
        for slug, stored, word, wait in (('doc-fall-gone', 'never-existed-88', 'no longer available', 20000), ('doc-fall-ended', ended, 'has ended', 8000)):   # "gone" must hold for 12 s; an ended one is forgotten at once
            route = self.publisher_doc(slug, pub)
            p = self.page(1440, 900)
            p.add_init_script("sessionStorage.setItem('mydash.article-chat.test/%s', JSON.stringify({id: '%s'})); sessionStorage.setItem('mydash.article-tabs.test/%s', JSON.stringify({picks: {claude: '%s'}}))" % (slug, stored, slug, stored))
            p.goto(self.base + route)
            expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', pub, timeout=wait)
            expect(p.locator('[data-article-target-mode]')).to_have_text('Published from this session')
            expect(p.locator('[data-article-note]')).to_be_visible(); self.assertIn(word, p.locator('[data-article-note]').inner_text(), slug)
            self.assertIsNone(p.evaluate(self.chat_key('test/' + slug)), slug)      # the record is gone: forgotten only because it is over

    def seed_pick(self, p, slug, pick):
        p.add_init_script("if (!sessionStorage.getItem('mydash.article-chat.test/%s')) { sessionStorage.setItem('mydash.article-chat.test/%s', JSON.stringify({id: '%s'})); sessionStorage.setItem('mydash.article-tabs.test/%s', JSON.stringify({picks: {claude: '%s'}})) }" % (slug, slug, pick, slug, pick))

    def pick_poll_drive(self, slug, pick, script, apart=None, extra_sessions=(), manual=False, agent='claude'):
        """A document whose remembered pick (not in the list) is asked after by the page's 3 s poll, under a controlled browser clock.
        The poll answers come from `script` (the chosenState of the 1st, 2nd... answer; the last one repeats), on top of the real
        list from the server, plus `extra_sessions`. The first answer is held until the clock stands where `apart` says: the
        later polls then come exactly `apart` ms, `apart`+3 s... after it (the first answer is the one that starts the "gone"
        clock). manual: the first answer stays held (self.held_first() delivers it). Returns (page, step, publisher id): step() runs the clock to the next poll and waits for its answer."""
        pub = self.fixture('pub-' + slug[-9:], at=self.ago(60))
        route = self.publisher_doc(slug, pub)
        log, held = [], []
        def article_sessions(r):
            body = r.fetch().json()
            body['chosenState'] = script[min(len(log), len(script) - 1)]
            body['sessions'] = body['sessions'] + list(extra_sessions)
            log.append(body['chosenState'])
            if len(log) == 1: held.append((r, body))
            else: r.fulfill(json=body)
        p = self.page(1440, 900)
        p.clock.install(time=1_800_000_000)             # seconds
        p.add_init_script("""(() => { const si = window.setInterval; window.setInterval = function (f, ms, ...a) { if (ms === 3000) window.__pollSince = Date.now(); return si.call(this, f, ms, ...a) } })()""")
        self.seed_pick(p, slug, pick)
        p.route('**/api/article-sessions*', article_sessions)
        p.goto(self.base + route)
        for _ in range(100):
            if held: break
            p.wait_for_timeout(100)
        self.assertTrue(held, 'the page asked after its pick')
        now = lambda: p.evaluate('Date.now()')
        p.clock.pause_at((now() + 100) / 1000)
        since, here = p.evaluate('window.__pollSince'), now()
        # the instant the first answer arrives (so, when the "gone" clock starts): chosen so that a later poll falls `apart` after it
        first = here
        if apart is not None:
            k = 1
            while since + 3000 * k - apart < here: k += 1
            first = since + 3000 * k - apart
        p.clock.run_for(first - here)                                       # polls that fall in this stretch are skipped: the first is still on the way
        def deliver():
            held[0][0].fulfill(json=held[0][1]); p.wait_for_timeout(300)
        self.held_first = deliver
        if not manual: deliver()
        def step():
            n = len(log)
            p.clock.run_for(3000 - (now() - since) % 3000)                  # to the next tick of the page's poll
            for _ in range(100):
                if len(log) > n: break
                p.wait_for_timeout(50)
            self.assertEqual(len(log), n + 1)
            p.wait_for_timeout(200)
        return p, step, pub

    def stored_pick(self, p, slug):
        return json.loads(p.evaluate(self.chat_key('test/' + slug)) or 'null')

    def test_a_single_gone_answer_keeps_the_remembered_pick(self):
        pick = 'invented-pick-0001'
        p, step, pub = self.pick_poll_drive('doc-gone-once', pick, ['gone', 'indexing'])
        expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')   # nothing alarming
        self.assertEqual(p.locator('[data-article-note]').is_visible(), False)
        self.assertEqual(self.stored_pick(p, 'doc-gone-once'), {'id': pick})
        step()                                                                              # the next normal poll
        self.assertEqual(self.stored_pick(p, 'doc-gone-once'), {'id': pick})
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')   # the publisher did not take its place
        self.assertNotIn('no longer available', p.locator('#article-rail').inner_text())

    def test_gone_that_persists_is_kept_at_eleven_point_nine_seconds_and_forgotten_at_twelve(self):
        for apart, kept_after in ((11900, 4), (12000, 3)):               # the polls fall 2.9, 5.9, 8.9, 11.9 s / 3, 6, 9, 12 s after the first "gone"
            slug = 'doc-gone-%d' % apart
            p, step, pub = self.pick_poll_drive(slug, 'invented-pick-0002', ['gone'], apart=apart)
            for _ in range(kept_after):                                                      # polls 3 s, 6 s, 9 s (and 11.9 s) after the first "gone"
                step()
                self.assertEqual(self.stored_pick(p, slug), {'id': 'invented-pick-0002'}, (apart, 'kept'))
                self.assertEqual(p.locator('[data-article-note]').is_visible(), False)
                expect(p.locator('[data-article-missing]')).to_contain_text('Looking for the session you chose')
            step()                                                                           # 12 s (or more) after the first "gone"
            expect(p.locator('[data-article-note]')).to_be_visible()
            self.assertIn('no longer available', p.locator('[data-article-note]').inner_text())
            expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', pub)
            self.assertIsNone(self.stored_pick(p, slug), apart)

    def test_gone_then_another_answer_starts_the_count_again(self):
        slug, pick = 'doc-gone-reset', 'invented-pick-0003'
        # "gone" at 0, 3, 6 and 9 s, "indexing" at 12 s (the count restarts), then "gone" again at 15 s and from then on
        p, step, pub = self.pick_poll_drive(slug, pick, ['gone', 'gone', 'gone', 'gone', 'indexing', 'gone'], apart=3000)
        for _ in range(3): step()                                                             # the "gone" answers at 3, 6 and 9 s
        step()                                                                                # "indexing", 12 s after the first "gone"
        step()                                                                                # the next "gone": 15 s after the first, which would have been enough
        self.assertEqual(self.stored_pick(p, slug), {'id': pick}, 'a count that was not reset would have forgotten it here')
        for _ in range(3):
            step(); self.assertEqual(self.stored_pick(p, slug), {'id': pick})                  # 3, 6, 9 s since the reset
        self.assertEqual(p.locator('[data-article-note]').is_visible(), False)
        step()                                                                                # 12 s since the reset
        expect(p.locator('[data-article-note]')).to_be_visible()
        self.assertIsNone(self.stored_pick(p, slug))

    def test_gone_seen_before_polling_paused_does_not_count_after_it_resumes(self):
        slug, pick = 'doc-gone-pause', 'invented-pick-0004'
        p, step, pub = self.pick_poll_drive(slug, pick, ['gone'])
        step()                                                                                # "gone" has been seen for 3 s
        p.evaluate("Object.defineProperty(document, 'hidden', { get: () => true, configurable: true })")     # the tab goes to the background
        p.clock.run_for(60000)                                                                # a minute with no polling
        p.evaluate("delete document.hidden")
        step()                                                                                # polling resumes: one "gone" is a new observation
        self.assertEqual(self.stored_pick(p, slug), {'id': pick})
        self.assertEqual(p.locator('[data-article-note]').is_visible(), False)

    def test_a_remembered_pick_that_turns_up_ended_is_forgotten_at_once_with_the_note(self):
        for agent in ('claude', 'codex'):                                                      # the pick belongs to this tab's agent, or to another
            slug = 'doc-turned-ended-' + agent
            over = self.fixture('turnedend-' + agent, agent=agent, state='ended', at=self.ago(300), project='other-folder')   # known to the server, not in this folder's list
            real = json.loads(self.get('/api/sessions/' + over)[2])['session']
            self.assertEqual((real['state'], real['agent']), ('ended', agent))
            p, step, pub = self.pick_poll_drive(slug, over, ['indexing'])
            self.assertEqual(self.stored_pick(p, slug), {'id': over})
            # the next answer lists it, as the server does once it is known to belong to this folder, but it is over
            p.unroute('**/api/article-sessions*')
            def listed(r):
                body = r.fetch().json(); body['sessions'] = body['sessions'] + [real]; body['chosenState'] = 'listed'; r.fulfill(json=body)
            p.route('**/api/article-sessions*', listed)
            p.clock.run_for(3000); p.wait_for_timeout(600)
            expect(p.locator('[data-article-note]')).to_be_visible()
            self.assertIn('has ended', p.locator('[data-article-note]').inner_text(), agent)
            self.assertIsNone(self.stored_pick(p, slug), agent)
            tabs = json.loads(p.evaluate("sessionStorage.getItem('mydash.article-tabs.test/%s')" % slug) or '{}')
            self.assertNotIn(over, (tabs.get('picks') or {}).values(), agent)                   # not remembered in any tab
            expect(p.locator('[data-article-switch]')).not_to_have_attribute('data-session-id', over)
            self.assertEqual(p.locator('[data-article-missing]').inner_text().count('Looking for the session you chose'), 0, agent)

    def sight(self, p, visible):
        """The page goes to the background / comes back, as the browser reports it (and says so with visibilitychange)."""
        p.evaluate("""(visible) => {
            Object.defineProperty(document, 'hidden', { get: () => !visible, configurable: true });
            Object.defineProperty(document, 'visibilityState', { get: () => (visible ? 'visible' : 'hidden'), configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        }""", visible)

    def test_gone_seen_before_suspended_timers_resume_does_not_count(self):
        # a background page's timers may not run at all: no poll ever sees the page hidden, and a minute goes by without one
        slug, pick = 'doc-gone-asleep', 'invented-pick-0005'
        p, step, pub = self.pick_poll_drive(slug, pick, ['gone'])
        step()                                                                                # "gone" has been seen for 3 s
        self.sight(p, False)
        p.clock.set_system_time((p.evaluate('Date.now()') + 60000) / 1000)                    # time passes, no timer fires
        self.sight(p, True)
        step()                                                                                # the first poll since: one "gone", a new observation
        self.assertEqual(self.stored_pick(p, slug), {'id': pick})
        self.assertEqual(p.locator('[data-article-note]').is_visible(), False)

    def test_gone_seen_before_the_pane_was_closed_does_not_count_after_it_is_reopened(self):
        slug, pick = 'doc-gone-closed', 'invented-pick-0006'
        p, step, pub = self.pick_poll_drive(slug, pick, ['gone'])
        step()
        p.locator('.fp-doc-tools [data-tool=rail]').click()                                   # the pane closes
        self.assertTrue(p.evaluate("document.documentElement.classList.contains('doc-rail-closed')"))
        p.clock.set_system_time((p.evaluate('Date.now()') + 60000) / 1000)                    # a minute with no poll in between
        p.locator('.fp-doc-tools [data-tool=rail]').click()                                   # and it opens again
        self.assertFalse(p.evaluate("document.documentElement.classList.contains('doc-rail-closed')"))
        step()
        self.assertEqual(self.stored_pick(p, slug), {'id': pick})
        self.assertEqual(p.locator('[data-article-note]').is_visible(), False)

    def test_a_gone_answer_that_was_on_the_way_across_a_pause_does_not_start_the_count(self):
        slug, pick = 'doc-gone-flight', 'invented-pick-0007'
        p, step, pub = self.pick_poll_drive(slug, pick, ['gone'], manual=True)                # the first answer is still on the way
        since, here = p.evaluate('window.__pollSince'), p.evaluate('Date.now()')
        p.clock.run_for(3000 - (here - since) % 3000)                                         # onto a poll tick, so the polls after it are exactly 3 s apart
        self.sight(p, False)
        p.clock.set_system_time((p.evaluate('Date.now()') + 60000) / 1000)
        self.sight(p, True)
        self.held_first()                                                                     # the answer arrives: it is about the time before the pause
        for _ in range(4):                                                                    # 3, 6, 9, 12 s after it
            step()
            self.assertEqual(self.stored_pick(p, slug), {'id': pick})                          # the answer on the way did not start a count: 12 s are not over
        step()                                                                                # 15 s after it, 12 s after the first "gone" that counted
        expect(p.locator('[data-article-note]')).to_be_visible()

    def test_publisher_that_comes_back_to_life_is_connected_by_the_poll(self):
        pub = self.fixture('pubalive-000001', state='ended')
        route = self.publisher_doc('doc-alive-001', pub)
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_contain_text("Can't find the session that published this.")
        registry = self.home / 'state/agents' / (pub + '.json'); record = json.loads(registry.read_text())
        record.update({'state': 'idle', 'at': self.ago(0)}); registry.write_text(json.dumps(record))
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', pub, timeout=8000)

    def test_busy_state_stays_visible_in_the_header(self):
        pub = self.fixture('pubbusy-000001', state='busy', at=self.ago(2))
        p = self.page(1440, 900); p.goto(self.base + self.publisher_doc('doc-busy-001', pub))
        state = p.locator('.article-session-state')
        expect(state).to_have_text('Working'); expect(state).to_be_in_viewport()
        box, rail = state.bounding_box(), p.locator('#article-rail').bounding_box()
        self.assertLessEqual(box['x'] + box['width'], rail['x'] + rail['width'])
        self.assertIn('Working', p.locator('[data-article-switch]').get_attribute('aria-label'))

    def test_missing_publisher_has_one_call_to_action_and_no_repeated_text(self):
        self.fixture('someone-cta-00001', at=self.ago(5))
        route = self.publisher_doc('doc-cta-0001', 'gone-session-cta1', agent='claude')
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_be_visible()
        expect(p.locator('[data-article-switch]')).to_be_hidden()                    # the header's button hides: one way to open the list
        expect(p.locator('[data-article-choose]')).to_be_visible()
        expect(p.locator('#article-send-reason')).to_be_hidden()
        for text in ('Choose a session to continue.', 'No session selected'):
            self.assertEqual(p.locator('#article-rail').get_by_text(text).filter(visible=True).count(), 0, text)    # nothing repeats the block above
        expect(p.locator('[data-article-target-title]')).to_be_hidden()
        p.locator('[data-article-details]').click(); self.assertIn('no longer available', p.locator('[data-article-session-detail]').inner_text())   # the reason lives here
        p.locator('[data-article-choose]').click(); expect(p.locator('.article-session-picker-popover')).to_be_visible()

    def test_a_question_written_before_choosing_a_session_goes_with_the_chosen_one(self):
        target = self.fixture('carry-target-001', at=self.ago(5))
        route = self.publisher_doc('doc-carry-001', 'gone-session-carry', agent='claude')
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_be_visible()
        p.locator('[data-article-compose-toggle]').click(); p.locator('#article-message').fill('My unsent question')
        p.locator('[data-article-choose]').click(); p.locator('[role=option][data-value="%s"]' % target).click()
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', target)
        self.assertEqual(p.locator('#article-message').input_value(), 'My unsent question')
        p.reload(); p.wait_for_selector('#article-message', state='attached')
        self.assertEqual(p.locator('#article-message').input_value(), 'My unsent question')


    # ---------- Task 8: All / Unread / Done switch in place, rows, the wide records page ----------
    def hold_back_live_sidebar(self, p):
        """Stop this page's live sidebar refresh (static/app.js refreshSide, run on every server event: a publish, a read, a prompt). That swap
        of #side is intended, and a write by an earlier test can still reach a fresh page 0.2 s after it opens (the data folder's watcher
        batches for 250 ms). A test that asks whether something else replaced the column must not share it with the live refresh."""
        p.add_init_script("""(() => { const f = window.fetch; window.fetch = (u, o) =>
            String(u).includes('/api/sidebar') ? Promise.reject(new TypeError('live sidebar refresh held back by the test')) : f(u, o); })()""")

    def test_project_view_switch_is_in_place(self):
        p = self.page(1440, 900); self.hold_back_live_sidebar(p); p.goto(self.base + '/p/test')
        p.evaluate("window.__noReload = 1; document.querySelector('#side').dataset.keep = '1'")
        n = p.evaluate('history.length')
        p.locator('[data-view-switch] a[data-view=done]').click()
        p.wait_for_url('**/p/test?view=done')
        self.assertEqual(p.evaluate('history.length'), n)                      # replaceState: no new history entry
        self.assertEqual(p.evaluate('window.__noReload'), 1)                   # the page was not reloaded
        self.assertEqual(p.locator('#side[data-keep="1"]').count(), 1)         # nor was the project column replaced
        self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')
        self.assertGreater(p.locator('#fp-view .rec-row').count(), 0)
        # the type filter inside Done is in place too, and keeps the view in the address
        p.locator('[data-done-kind=todo]').click(); p.wait_for_url('**/p/test?view=done&kind=todo')
        self.assertEqual(p.evaluate('window.__noReload'), 1)
        self.assertEqual(p.locator('#fp-view .rec-row').evaluate_all('es => [...new Set(es.map(e => e.dataset.kind))]'), ['todo'])
        p.locator('[data-view-switch] a[data-view=all]').click(); p.wait_for_url(re.compile(r'/p/test$'))
        self.assertEqual(p.evaluate('history.length'), n)
        self.assertGreater(p.locator('#fp-view .fp-board-row').count(), 0)

    def test_view_survives_reload_and_back(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test')
        p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
        p.locator('#fp-view .rec-row').first.click(); p.wait_for_load_state()
        p.go_back(); p.wait_for_url('**/p/test?view=done')
        self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')
        p.reload(); self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')

    def test_home_view_switch_counts_and_in_place(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        nums = p.locator('[data-view-switch] a em').all_inner_texts()
        self.assertEqual(len(nums), 3); self.assertTrue(all(x.isdigit() for x in nums))
        # A number and the rows it counts are compared inside one response, read in one step: the page's own live refresh (and records that
        # appear while the test runs, such as a prompt the server gives up on) may change the counts between the first load and the switch.
        p.locator('[data-view-switch] a[data-view=unread]').click(); p.wait_for_url('**/?view=unread')
        shown, rows = p.evaluate("""() => [Number(document.querySelector('[data-view-switch] a[data-view=unread] em').textContent),
            document.querySelectorAll('#fp-view [data-section=arrivals] .fp-board-row').length]""")
        self.assertGreater(rows, 0)
        self.assertEqual(p.locator('#fp-view .fp-board-row[data-unread="0"]').count(), 0)
        self.assertEqual(rows, shown)      # the Unread number is the number of rows (the pinned group repeats some of them above)
        p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**/?view=done')
        shown, rows = p.evaluate("""() => [Number(document.querySelector('[data-view-switch] a[data-view=done] em').textContent),
            document.querySelectorAll('#fp-view .rec-row').length]""")
        self.assertEqual(rows, shown)

    def test_a_refresh_started_before_the_switch_does_not_undo_it(self):
        # the page refreshes its list on events; an answer that arrives after the user switched view must not bring the old view back
        p = self.page(1440, 900); p.goto(self.base + '/p/test')
        p.evaluate("""() => { const f = window.fetch; window.fetch = (u, o) => (String(u).endsWith('/p/test') ? new Promise(r => setTimeout(r, 700)).then(() => f(u, o)) : f(u, o)); }""")
        p.evaluate('() => { window.mydashRefreshList(); }')      # not awaited: the answer comes 700 ms later
        p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
        p.wait_for_timeout(1300)
        self.assertEqual(p.locator('#fp-view').get_attribute('data-view'), 'done')
        self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')

    def test_setup_entry_stays_while_the_view_changes(self):
        p = self.page(1440, 900, onboarding=True); p.goto(self.base + '/')
        entry = p.locator('#finish-setup'); entry.wait_for(state='visible')
        p.evaluate("document.querySelector('#finish-setup').dataset.keep = '1'")
        p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
        self.assertEqual(p.locator('#finish-setup[data-keep="1"]').count(), 1)
        self.assertEqual(p.locator('#fp-view #finish-setup').count(), 0)

    def test_done_view_has_no_horizontal_scroll(self):
        self.publish('records-long', '# ' + fx.LONG_TITLE * 12 + '\n\n- [x] Done', 'todo', 'test')
        for w, h in ((390, 844), (1440, 900)):
            for route in ('/p/test?view=done', '/?view=done'):
                p = self.page(w, h); p.goto(self.base + route)
                # the publish above reaches the open page as a live refresh: measure only once #main has stopped changing
                self.settled(p)
                self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), w, (w, route))
                expect(p.locator('.rec-row', has_text=fx.LONG_TITLE).first).to_be_visible()
                title = p.locator('.rec-row', has_text=fx.LONG_TITLE).first.locator('.rec-t')
                cut = title.evaluate('e => ({ more: e.scrollHeight > e.clientHeight + 1, lines: Math.round(e.clientHeight / parseFloat(getComputedStyle(e).lineHeight)), wide: e.scrollWidth - e.clientWidth })')
                self.assertEqual(cut, {'more': True, 'lines': 2, 'wide': 0}, 'a long title is cut after two lines inside its row')

    def test_view_switch_works_without_script(self):
        p = self.no_js_page(1440, 900); p.goto(self.base + '/p/test')
        p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
        p.locator('[data-done-kind=todo]').click(); p.wait_for_url('**kind=todo')
        self.assertGreater(p.locator('.rec-row').count(), 0)
        p.goto(self.base + '/'); p.locator('[data-view-switch] a[data-view=unread]').click(); p.wait_for_url('**/?view=unread')

    def test_done_question_row_shows_question_and_answer(self):
        pid = self.post('/api/prompts', {'tool': 'cli', 'kind': 'question', 'project': 'test', 'payload': {'questions': [
            {'question': 'Which kettle?', 'options': [{'label': 'Red one'}, {'label': 'Blue one'}]}]}})['id']
        self.post(f'/api/prompts/{pid}/answer', {'answers': {'Which kettle?': 'Blue one'}})
        p = self.page(1440, 900); p.goto(self.base + '/p/test?view=done')
        row = p.locator(f'.rec-row[href="/prompts/{pid}"]')
        expect(row.locator('.rec-t')).to_have_text('Which kettle?')            # not "cli is asking you: …": the row already sits under "Done"
        expect(row.locator('.rec-answer')).to_have_text('You chose: Blue one')
        self.assertGreaterEqual(row.locator('.rec-meta').bounding_box()['y'], row.locator('.rec-t').bounding_box()['y'] + row.locator('.rec-t').bounding_box()['height'])

    # ---------- the line that jumps to an approval form's questions ----------

    def test_long_form_offers_a_jump_to_its_questions(self):
        self.publish('long-form', '# Long form\n\n' + 'Invented filler text about kettles.\n\n' * 80 + self.approval('Which kettle?', 'kettle'), 'approval', 'test')
        for w, h in ((1440, 900), (390, 844)):
            p = self.page(w, h); p.goto(self.base + '/p/test/long-form')
            jump = p.locator('.ap-jump'); expect(jump).to_contain_text('1 question waiting for you')
            title, first = p.locator('h1:visible').first.bounding_box(), p.locator('.prose p:visible').first.bounding_box()
            box = jump.locator('button').bounding_box()
            self.assertGreaterEqual(box['y'], title['y'] + title['height']); self.assertLessEqual(box['y'] + box['height'], first['y'])   # its own line: covers no text
            if w == 390: self.assertGreaterEqual(box['height'], 40)
            p.evaluate('scrollTo(0, 900)'); expect(jump).to_be_visible()
            bar = p.locator('.fp-doc-tools:visible, .fp-phonebar:visible').first.bounding_box()
            self.assertGreaterEqual(jump.locator('button').bounding_box()['y'], bar['y'] + bar['height'])   # below the toolbar
            jump.locator('button').click()
            expect(p.locator('.ap-q').first).to_be_in_viewport(); expect(jump).to_be_hidden()
            p.locator('.ap-q input[type=radio]').first.check(); p.evaluate('scrollTo(0, 900)')
            expect(jump).to_contain_text('All answered'); jump.locator('button').click(); expect(p.locator('.ap-submit button').first).to_be_in_viewport()
            self.reset_drafts(p)
        # a form that is on screen when the page opens needs no such line, and neither does an answered one
        self.publish('short-form', '# Short form\n\n' + self.approval('Which kettle?', 'kettle'), 'approval', 'test')
        p = self.page(1440, 900); p.goto(self.base + '/p/test/short-form'); expect(p.locator('.ap-q').first).to_be_in_viewport(); expect(p.locator('.ap-jump')).to_be_hidden()
        self.post('/api/approval', {'id': 'test/long-form', 'v': 1, 'answers': {'kettle': 'Yes'}, 'requestId': 'round2-long-form'})
        p.goto(self.base + '/p/test/long-form'); expect(p.locator('.ap-answered')).to_be_attached(); expect(p.locator('.ap-jump:visible')).to_have_count(0)

    def reset_drafts(self, p):
        p.evaluate('localStorage.clear()')

    def test_narrow_table_never_breaks_a_word(self):
        self.publish('wide-table', '# Wide table\n\n| Tool | Where the data is | Answers on the page | Notes |\n|---|---|---|---|\n'
                     '| Wombatware | `~/Library/Application Support/Wombatware` | No, it only sends reminders | An invented remark that is long enough to need several lines in its cell |\n', 'report', 'test')
        for w, h in ((1440, 900), (390, 844)):
            p = self.page(w, h); p.goto(self.base + '/p/test/wide-table')
            first = p.locator('.prose td').first
            self.assertEqual(first.evaluate('e => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length }'), 1, 'the name stays on one line')
            self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), w)      # the table scrolls inside its own frame

    def test_a_table_that_fits_shows_no_line_at_its_edges(self):
        # the shade for "there is more to the side" is covered while nothing is hidden, also at a fractional zoom
        self.publish('fitting-table', '# Fitting table\n\n| Tool | Notes |\n|---|---|\n| Kettle | Boils |\n', 'report', 'test')
        darkest = """async s => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
          const g = c.getContext('2d'); g.drawImage(i, 0, 0); const d = g.getImageData(0, 0, i.width, i.height).data; let m = 255; for (let k = 0; k < d.length; k += 4) m = Math.min(m, d[k], d[k + 1], d[k + 2]); return m; }"""
        for ratio in (1.1, 1.5, 1.75):
            context = self.browser.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=ratio); self.addCleanup(context.close)
            p = context.new_page(); p.goto(self.base + '/p/test/fitting-table'); p.evaluate("document.documentElement.dataset.theme = 'light'")
            p.add_style_tag(content='.prose th { color: transparent !important; } .prose .table-wrap { margin-top: 20.3px; }'); box = p.locator('.prose .table-wrap').bounding_box()
            left, top, right, bottom = box['x'], box['y'], box['x'] + box['width'], box['y'] + box['height']
            strips = [(x - 3, top + 1, 6, 5) for x in (left, right)] + [(x, y - 3, 14, 6) for x in (left - 1, right - 13) for y in (top, bottom)]
            for x, y, w, h in strips:
                strip = p.screenshot(clip={'x': x, 'y': y, 'width': w, 'height': h})
                self.assertGreaterEqual(p.evaluate(darkest, base64.b64encode(strip).decode()), 254, (ratio, x, y))

    def test_sessions_use_the_name_given_to_a_project(self):
        self.publish('named-1', '# Named', 'report', 'zeta-folder')
        self.post('/api/project-name', {'project': 'zeta-folder', 'name': 'Kettle club'})
        self.fixture('named-session', state='busy', user='Boil the water', project='zeta-folder')
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        row = p.locator('.fp-session-row[href="/sessions/named-session"]')
        expect(row).to_contain_text('Kettle club'); expect(row).not_to_contain_text('zeta-folder')
        p.goto(self.base + '/sessions/named-session'); expect(p.locator('main')).to_contain_text('Kettle club'); expect(p.locator('main')).not_to_contain_text('zeta-folder')

    def test_records_tab_redirects_to_done(self):
        status, headers, _ = self.get('/p/test?tab=records', follow=False)
        self.assertEqual((status, headers['Location']), (302, '/p/test?view=done'))
        p = self.page(1440, 900); p.goto(self.base + '/p/test')
        self.assertEqual(p.locator('[data-view-switch] a[data-view=done]').get_attribute('href'), '/p/test?view=done')

    def test_unread_empty_state_offers_see_all(self):
        self.publish('all-read-1', '# All read', 'report', 'delta')      # its own project, so other tests keep their unread numbers
        self.post('/api/read-all', {'project': 'delta'})
        p = self.page(1440, 900); p.goto(self.base + '/p/delta?view=unread')
        expect(p.locator('#fp-view')).to_contain_text('You have read everything in this project.')
        p.locator('#fp-view a[href$="?view=all"]').click(); p.wait_for_url('**view=all')
        expect(p.locator('#fp-view .fp-board-row')).to_have_count(1)

    def test_done_empty_state_and_kind_without_entries(self):
        self.publish('quiet-1', '# Quiet', 'report', 'epsilon')
        p = self.page(1440, 900); p.goto(self.base + '/p/epsilon?view=done')
        expect(p.locator('#fp-view')).to_contain_text('Answered approval forms, finished to-dos and questions from your AI tools are kept here.')
        p.goto(self.base + '/p/test?view=done&kind=decision')
        expect(p.locator('#fp-view [data-empty=kind]')).to_be_visible()
        self.assertEqual(p.locator('[data-done-kind=decision]').get_attribute('aria-current'), 'page')

    def test_done_kind_links_are_touch_sized_and_wrap(self):
        p = self.page(390, 844); p.goto(self.base + '/p/test?view=done')
        links = p.locator('.fp-done-kinds a')
        self.assertGreater(links.count(), 1)
        for i in range(links.count()):
            box = links.nth(i).bounding_box()
            self.assertGreaterEqual(box['height'], 40, i)
            self.assertLessEqual(box['x'] + box['width'], 390, i)

    def test_rows_follow_the_spec(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.settled(p)
        row = p.locator('.fp-board-row').first
        self.assertEqual(row.locator('.fp-col-proj .fp-pc').count(), 1)
        self.assertEqual(p.locator('.fp-board-row .cat, .fp-board-ex').count(), 0)
        self.assertEqual(row.locator('.fp-col-source svg').count(), 1)
        source = row.locator('.fp-col-source')
        self.assertIn(source.get_attribute('title'), ('Claude Code', 'Codex'))
        self.assertEqual(source.locator('.fp-vh').inner_text(), source.get_attribute('title'))
        self.assertRegex(p.locator('.fp-day-h').first.inner_text(), r'Today')
        self.assertTrue(p.locator('.fp-day-n').first.inner_text().isdigit())
        # the unread dot leads the title, in the gap before it: away from the agent mark, and the title keeps its place
        unread = p.locator('.fp-board-row[data-unread="1"]').first
        self.assertEqual(unread.locator('.fp-board-t > *').first.get_attribute('class').split()[0], 'fp-unread-dot')
        dot, name, mark = (unread.locator(s).bounding_box() for s in ('.fp-unread-dot', '.fp-board-name', '.fp-col-source > svg'))
        self.assertLess(dot['x'] + dot['width'], name['x']); self.assertLess(name['x'] - dot['x'], 24)
        self.assertGreater(dot['x'] - mark['x'] - mark['width'], 40)
        self.assertAlmostEqual(dot['y'] + dot['height'] / 2, name['y'] + name['height'] / 2, delta=1.5)
        self.assertEqual(unread.locator('.fp-board-t').bounding_box()['x'], name['x'])
        # unread titles are 600, the type is plain grey text, times use tabular figures
        self.assertEqual(unread.locator('.fp-board-name').evaluate('e => getComputedStyle(e).fontWeight'), '600')
        self.assertEqual(unread.locator('.fp-board-type').evaluate('e => getComputedStyle(e).backgroundColor'), 'rgba(0, 0, 0, 0)')
        self.assertEqual(unread.locator('time').evaluate('e => getComputedStyle(e).fontVariantNumeric'), 'tabular-nums')
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_phone_rows_have_two_layers_with_the_time_on_the_second(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        link = p.locator('.fp-board-row .fp-board-link').first
        title, meta, time_ = (link.locator(s).bounding_box() for s in ('.fp-board-t', '.fp-board-meta', '.fp-col-time'))
        self.assertLess(title['y'], meta['y'])
        self.assertAlmostEqual(meta['y'] + meta['height'] / 2, time_['y'] + time_['height'] / 2, delta=4)
        self.assertGreater(time_['x'], meta['x'])
        self.assertEqual(link.locator('.fp-meta-proj .fp-pc').count(), 1)
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_arrivals_rows_start_with_the_agent_mark_and_keep_their_columns_without_one(self):
        self.publish('markless-note', '# Invented note without an agent\n\nNothing to see.', 'report', 'alpha', agent='')
        self.addCleanup(lambda: self.post('/api/archive', {'id': 'alpha/markless-note', 'archived': True}))
        for size, name in (((1440, 900), 'desktop'), ((390, 844), 'phone')):
            for route in ('/', '/p/alpha'):
                p = self.page(size[0], size[1]); p.goto(self.base + route)
                self.settled(p)
                # on a phone a pinned row keeps its pin in sight and makes room for it, so its time sits further left
                rows = p.locator('.fp-board-row' if name == 'desktop' else '.fp-board-row:not(.is-pinned)')
                with_mark = rows.filter(has=p.locator('.fp-col-source > svg')); without = p.locator('.fp-board-row[data-agent=""]')
                self.assertGreater(with_mark.count(), 0, '%s %s' % (name, route)); self.assertGreater(without.count(), 0, '%s %s: a row with no agent' % (name, route))
                first = lambda row, sel: row.locator(sel).bounding_box()
                xs = {'mark': set(), 'time': set(), 'title': set()}
                for i in range(min(with_mark.count(), 6)):
                    row = with_mark.nth(i)
                    # DOM order: the mark, then the time (the unread dot belongs to the title)
                    kids = row.locator(':scope > .fp-board-link > *').evaluate_all('es => es.map(e => e.className.split(" ")[0])')
                    self.assertEqual(kids[:2], ['fp-col-source', 'fp-col-time'], '%s %s' % (name, route))
                    mark, time_, title = first(row, '.fp-col-source > svg'), first(row, '.fp-col-time'), first(row, '.fp-board-t')
                    self.assertLess(mark['x'] + mark['width'], time_['x'] + 0.5, '%s %s: the mark comes before the time' % (name, route))
                    if name == 'desktop':
                        if route == '/': proj = first(row, '.fp-col-proj'); self.assertLess(time_['x'], proj['x']); self.assertLess(proj['x'], title['x'])
                        ver = first(row, '.fp-col-ver'); self.assertGreater(ver['x'], title['x'])
                    else:
                        self.assertLess(mark['x'], title['x']); self.assertLess(title['x'], time_['x'] + time_['width'])
                    xs['mark'].add(round(mark['x'])); xs['time'].add(round(time_['x'])); xs['title'].add(round(title['x']))
                    source = row.locator('.fp-col-source')
                    self.assertEqual(source.locator('.fp-vh').inner_text(), source.get_attribute('title'), 'the name stays for screen readers')
                # a row with no agent keeps the same cell widths: the time and the title start where they do on every other row
                bare = without.first
                self.assertEqual(bare.locator('.fp-col-source > *').count(), 0)
                self.assertIsNone(bare.locator('.fp-col-source').get_attribute('title'))
                time_, title = first(bare, '.fp-col-time'), first(bare, '.fp-board-t')
                self.assertEqual(round(time_['x']), next(iter(xs['time'])), '%s %s: time column' % (name, route))
                self.assertEqual(round(title['x']), next(iter(xs['title'])), '%s %s: title column' % (name, route))
                # whatever the minute: a font may draw "11" closer together
                at = p.evaluate("""() => { const c = document.querySelector('.fp-board-row:not(.is-pinned) .fp-col-time'), n = [...c.childNodes].filter(x => x.nodeType === 3 || x.children?.length === 0).pop(), was = n.textContent;
                    const x = ['11:59', '12:00', '11:11'].map(t => { n.textContent = t; const r = document.createRange(); r.selectNodeContents(n); return [r.getBoundingClientRect().width.toFixed(2), getComputedStyle(c).fontKerning]; }); n.textContent = was; return x; }""")
                self.assertEqual(len({w for w, _ in at}), 1, '%s %s: every time is equally wide %s' % (name, route, at)); self.assertEqual({k for _, k in at}, {'none'})
                self.assertEqual(len(xs['mark']), 1, '%s %s: the marks line up' % (name, route)); self.assertEqual(len(xs['time']), 1); self.assertEqual(len(xs['title']), 1)
                self.assertLessEqual(self.overflow_x(p), 0, '%s %s' % (name, route))

    NEEDS_TEXT_JS = """row => {
        if (!row.isConnected) return null; // a live refresh has just replaced the list: measure the new row
        const rgba = c => {
            const m = /^(rgba?|color)\\(([^)]*)\\)/.exec(c); if (!m) throw new Error('colour ' + c);
            const v = m[2].replace('srgb', '').split(/[\\s,\\/]+/).filter(Boolean).map(Number);
            return m[1] === 'color' ? [v[0] * 255, v[1] * 255, v[2] * 255, v.length > 3 ? v[3] : 1] : [v[0], v[1], v[2], v.length > 3 ? v[3] : 1];
        };
        const out = {};
        for (const [name, sel] of Object.entries({ title: '.fp-needs-txt > b, .fp-needs-title b', agent: '.fp-sess-agent', project: '.fp-sess-proj > span', time: 'small time', kind: '.fp-needs-det > span:last-child' })) {
            const el = row.querySelector(sel); if (!el) continue;
            const chain = []; for (let n = el; n; n = n.parentElement) chain.unshift(n);
            out[name] = { parts: chain.map(n => { const cs = getComputedStyle(n); return { bg: rgba(cs.backgroundColor), op: parseFloat(cs.opacity) }; }), fg: rgba(getComputedStyle(el).color).slice(0, 3) };
        }
        return out;
    }"""

    def needs_rows_fixture(self):
        """Needs-you rows from known agents, in a project of their own (cancelled / archived again at cleanup). Returns {agent: {kind: row id}}."""
        ids = {}
        for agent in ('claude', 'codex'):
            body = {'tool': agent, 'kind': 'question', 'project': 'needsagent', 'payload': {'questions': [{'question': 'Which way, invented?', 'options': ['A', 'B']}]}}
            pid = self.post('/api/prompts', body)['id']; ids[agent] = {'prompt': pid}
            self.keep_waiting(pid, self.base)
            self.addCleanup(lambda pid=pid: self.post_raw('/api/prompts/' + pid + '/cancel', {'reason': 'dismissed'}))
        for agent in ('claude', 'codex'):
            self.publish('needs-%s-todo' % agent, '# Invented chores for %s\n\n- [ ] First chore\n- [ ] Second chore' % agent, 'todo', 'needsagent', agent=agent)
            self.publish('needs-%s-form' % agent, '# Invented form for %s\n\n' % agent + self.approval('Go on?', 'go'), 'approval', 'needsagent', agent=agent)
            for kind in ('todo', 'form'):
                self.addCleanup(lambda a=agent, k=kind: self.post('/api/archive', {'id': 'needsagent/needs-%s-%s' % (a, k), 'archived': True}))
            ids[agent].update({'todo': 'needsagent/needs-%s-todo' % agent, 'approval': 'needsagent/needs-%s-form' % agent})
        return ids

    SETTLE_JS = """() => new Promise(done => { let last = null, same = 0, n = 0; const t = setInterval(() => { const now = document.querySelector('#main')?.innerHTML; same = now === last ? same + 1 : 0; last = now; if (same >= 8 || ++n > 150) { clearInterval(t); done(); } }, 100); })"""

    def settled(self, p):
        # a fixture's publishes reach an open page as live refreshes that re-render its rows: measure only once #main stops changing
        p.evaluate(self.SETTLE_JS)

    def token_colour(self, p, token):
        return p.evaluate("""v => { const i = document.createElement('i'); i.style.color = 'var(' + v + ')'; document.body.appendChild(i); const c = getComputedStyle(i).color; i.remove(); return c; }""", token)

    def test_needs_rows_lead_with_the_agent_and_the_project_in_both_themes(self):
        ids = self.needs_rows_fixture()
        names = {'claude': 'Claude Code', 'codex': 'Codex'}
        rows = [(a, kind, '[data-%s-id="%s"]' % ('prompt' if kind == 'prompt' else kind if kind == 'todo' else 'approval', i)) for a, d in ids.items() for kind, i in d.items()]
        for theme in ('light', 'dark'):
            for route in ('/needs', '/'):
                p = self.page(1440, 900, theme=theme); p.goto(self.base + route)
                p.add_style_tag(content='*, *::before, *::after { transition: none !important; animation: none !important; }')
                # the fixture's publishes reach the open page as live refreshes that re-render the rows: wait until #main stops changing
                self.settled(p)
                if route == '/': p.locator('#fp-todos > summary').click()
                for agent, kind, sel in rows:
                    row = p.locator('.fp-needs-item' + sel)
                    if row.count() == 0: self.assertEqual(route, '/', 'every row is on /needs: %s %s' % (agent, kind)); continue   # the home card lists five
                    what = '%s %s on %s (%s)' % (agent, kind, route, theme)
                    self.assertIn('ag-' + agent, row.get_attribute('class').split(), what)
                    name = row.locator('.fp-sess-agent'); expect(name).to_have_count(1); self.assertEqual(name.inner_text(), names[agent], what)
                    # the mark carries the agent's colour; its name is plain grey, the project's name is the strong word
                    self.assertEqual(name.evaluate('e => getComputedStyle(e).fontWeight'), '400', what)
                    self.assertEqual(name.evaluate('e => getComputedStyle(e).color'), self.token_colour(p, '--fp-ink-2'), '%s: a grey agent name' % what)
                    chip = row.locator('.fp-sess-proj'); expect(chip).to_have_count(1)
                    self.assertEqual(chip.evaluate('e => { const s = getComputedStyle(e); return [s.color, s.fontWeight, s.borderTopWidth, s.backgroundColor]; }'), [self.token_colour(p, '--fp-ink'), '500', '0px', 'rgba(0, 0, 0, 0)'], '%s: colour square and name, no box' % what)
                    self.assertEqual(chip.locator('.fp-pc').count(), 1, what); self.assertEqual(chip.inner_text().strip(), 'needsagent', what)
                    self.assertEqual(row.locator('.fp-session-tool.ag-' + agent + ' svg').count(), 1, '%s: the mark' % what)
                    # order along the line: mark, name, chip, time
                    # a live refresh of the home page can re-render the to-do card closed: open it again before measuring
                    if route == '/' and not p.evaluate("() => document.querySelector('#fp-todos')?.open"): p.locator('#fp-todos > summary').click()
                    expect(row.locator('.fp-session-tool')).to_be_visible()
                    mark, nb, cb, tb = (row.locator(s).first.bounding_box() for s in ('.fp-session-tool', '.fp-sess-agent', '.fp-sess-proj', 'small time'))
                    self.assertLess(mark['x'] + mark['width'], nb['x'] + 0.5, what); self.assertLess(nb['x'] + nb['width'], cb['x'] + 0.5, what)
                    self.assertLess(cb['x'] + cb['width'], tb['x'] + 0.5, what)
                    # the state and the time stay visible and readable
                    data = None
                    for _ in range(20):
                        d = row.evaluate(self.NEEDS_TEXT_JS)
                        if d is None: data = None; continue
                        if d == data: break
                        data = d; p.wait_for_timeout(50)
                    for part_name, part in data.items():
                        fg = self.composite(part['parts'], part['fg']); bg = self.composite(part['parts'], None)
                        ratio = self.wcag([round(c) for c in fg], [round(c) for c in bg])
                        self.assertGreaterEqual(ratio, 4.5, '%s: %s text %.2f:1' % (what, part_name, ratio))
                    self.assertEqual(set(data), {'title', 'agent', 'project', 'time', 'kind'}, what)

    def test_needs_rows_with_an_unknown_agent_show_only_the_project(self):
        # the class-level question and plan come in through the plain command line (tool "cli"): no agent to name
        ids = self.needs_rows_fixture()
        for route in ('/needs', '/'):
            p = self.page(1440, 900); p.goto(self.base + route)
            self.settled(p)
            for pid in (self.question_id, self.plan_id):
                row = p.locator('.fp-needs-item[data-prompt-id="%s"]' % pid); expect(row).to_have_count(1)
                self.assertEqual(row.locator('.fp-sess-agent').count(), 0, route)
                self.assertEqual(row.locator('.fp-session-tool').count(), 0, route)
                self.assertEqual(row.locator('.fp-sess-proj').count(), 1, route)
                small = row.locator('small')
                self.assertEqual(small.locator(':scope > *').first.get_attribute('class'), 'fp-needs-who')   # the chip leads, no empty slot before it
                self.assertEqual(small.locator('.fp-needs-who > *').count(), 1)
                self.assertEqual([c for c in row.get_attribute('class').split() if c.startswith('ag-')], [], route)
                self.assertEqual(row.locator('.fp-needs-mark svg').count(), 1, '%s: the kind icon fills the lead slot' % route)
                self.assertGreater(row.locator('.fp-needs-mark svg').bounding_box()['width'], 10, route)
                lead = row.locator('.fp-needs-mark').bounding_box(); known = p.locator('.fp-needs-item .fp-session-tool').first
                self.assertEqual(round(lead['width']), round(known.bounding_box()['width']), '%s: same lead width as a known agent' % route)
                self.assertEqual(round(row.locator('.fp-needs-txt').bounding_box()['x']), round(p.locator('.fp-needs-item[data-prompt-id="%s"] .fp-needs-txt' % ids['claude']['prompt']).bounding_box()['x']), '%s: the text lines up' % route)
        # the filtered page drops the chip (every row is that project) but keeps the agent
        p = self.page(1440, 900); p.goto(self.base + '/needs?project=needsagent')
        self.settled(p)
        row = p.locator('.fp-needs-item[data-prompt-id="%s"]' % ids['claude']['prompt'])
        self.assertEqual(row.locator('.fp-sess-proj').count(), 0); self.assertEqual(row.locator('.fp-sess-agent').inner_text(), 'Claude Code')

    def test_needs_rows_wrap_on_a_phone_and_keep_the_time_and_state(self):
        ids = self.needs_rows_fixture()
        for theme in ('light', 'dark'):
            for route in ('/needs', '/'):
                p = self.page(390, 844, theme=theme); p.goto(self.base + route)
                self.settled(p)
                row = p.locator('.fp-needs-item[data-prompt-id="%s"]' % ids['claude']['prompt']).first; expect(row).to_be_visible()
                box = row.bounding_box()
                # the text starts at the same x whether the lead is an agent's tile or a kind's icon
                lefts = {round(p.locator('.fp-needs-item[data-prompt-id="%s"] .fp-needs-txt' % pid).first.bounding_box()['x']) for pid in (ids['claude']['prompt'], self.question_id)}
                self.assertEqual(len(lefts), 1, '%s %s: %s' % (route, theme, lefts))
                for sel in ('.fp-sess-agent', '.fp-sess-proj', 'small time', '.fp-needs-det > span:last-child'):
                    b = row.locator(sel).first.bounding_box()
                    self.assertGreater(b['width'], 0, '%s %s %s' % (sel, route, theme)); self.assertLessEqual(b['x'] + b['width'], 390.5, '%s %s %s' % (sel, route, theme))
                    self.assertGreaterEqual(b['x'], box['x'] - 0.5)
                self.assertLessEqual(self.overflow_x(p), 0, '%s %s' % (route, theme))

    def test_pinned_rows_have_the_mark_first_too(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        self.settled(p)
        row = p.locator('.fp-board-row.is-pinned').first
        expect(row).to_be_visible()
        mark, time_ = row.locator('.fp-col-source > svg').bounding_box(), row.locator('.fp-col-time').bounding_box()
        self.assertLess(mark['x'], time_['x'])

    def test_pages_keep_to_two_widths(self):
        # lists end at one right edge, whatever is read or filled in keeps the reading measure (680px) from the same left edge
        lists = {'/': '.list-tools', '/needs': '.fp-needs-page', '/p/alpha': '.list-tools', '/search?q=plan': '.fp-search-sec', '/sessions': '.session-page-list'}
        reads = {'/prompts/' + self.question_id: '.pr-page', '/settings': '.set-form', '/search?q=plan': '.fp-search-form'}
        for w in (1440, 1920):
            edges, measures, lefts = {}, {}, set()
            p = self.page(w, 900)
            for route, sel in lists.items():
                # where its text starts and ends: the sessions list lets the hover tint reach past that, with a negative margin
                p.goto(self.base + route); left, right = p.locator(sel).first.evaluate('e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return [r.left - Math.min(0, parseFloat(s.marginLeft)), r.right + Math.min(0, parseFloat(s.marginRight))]; }')
                edges[route] = round(right); lefts.add(round(left))
            self.assertEqual(len(set(edges.values())), 1, '%d %s' % (w, edges))
            for route, sel in reads.items():
                p.goto(self.base + route); b = p.locator(sel).first.bounding_box(); measures[route] = round(b['width'])
                if route != '/settings': lefts.add(round(b['x']))   # settings has its own menu on the left
            self.assertEqual(set(measures.values()), {680}, '%d %s' % (w, measures))
            self.assertEqual(len(lefts), 1, '%d %s' % (w, lefts))

    def test_selects_carry_the_interface_chevron_and_match_the_switch(self):
        self.needs_rows_fixture()
        for size, theme in (((1440, 900), 'light'), ((1440, 900), 'dark'), ((390, 844), 'light')):
            p = self.page(*size, theme=theme); p.goto(self.base + '/needs')
            sel = p.locator('.fp-needs-proj select'); expect(sel).to_be_visible()
            look = sel.evaluate('e => { const s = getComputedStyle(e); return [s.appearance, s.backgroundImage.startsWith("url("), s.backgroundRepeat, parseFloat(s.paddingRight) >= 28]; }')
            self.assertEqual(look, ['none', True, 'no-repeat', True], theme)
            if size[0] > 1023:
                switch = p.locator('.fp-needs-page .fp-seg').first.bounding_box(); box = sel.bounding_box()
                self.assertAlmostEqual(box['height'], switch['height'], delta=1); self.assertAlmostEqual(box['y'], switch['y'], delta=1)
            else: self.assertGreaterEqual(sel.bounding_box()['height'], 40)
        p = self.page(1440, 900); p.goto(self.base + '/settings')
        self.assertEqual(p.locator('.set-form select').first.evaluate('e => getComputedStyle(e).appearance'), 'none')

    def test_archived_page_subtitle_and_no_switch(self):
        p = self.page(1440, 900); p.goto(self.base + '/?archived=1')
        self.assertEqual(p.locator('[data-view-switch]').count(), 0)
        self.assertRegex(p.locator('.page-sub').inner_text(), r'\d+ items?\s+·\s+Items unread for over \d+ days are archived automatically')

    # ---------- Task 9: project header and menu, workflow pages inside the project shell, whole-project archive ----------
    def test_project_header_and_menu(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
        self.assertEqual(p.locator('.proj-head .fp-pc').count(), 1)
        self.assertEqual(p.locator('.proj-head h1.proj-title').count(), 1)
        self.assertRegex(p.locator('.proj-head .page-sub').inner_text(), r'\d+ items?\s+·\s+Updated')
        self.assertEqual(p.locator('.fp-tabs').count(), 0)
        expect(p.locator('#proj-menu')).to_be_hidden()
        p.locator('.proj-menu-btn').click()
        self.assertEqual(p.locator('#proj-menu > *').evaluate_all('es => es.map(e => e.textContent.trim())'),
                         ['Mark all as read', 'Rename project', 'Mute', 'Archive project'])

    def test_project_menu_items_are_touch_sized_on_phone(self):
        p = self.page(390, 844); p.goto(self.base + '/p/alpha')
        btn = p.locator('.fp-phonebar [aria-controls=proj-menu]'); box = btn.bounding_box()   # the top bar's ⋯ (the title area's is hidden on a phone)
        self.assertGreaterEqual(box['width'], 40); self.assertGreaterEqual(box['height'], 40)
        btn.click()
        items = p.locator('#proj-menu > *')
        for i in range(items.count()):
            self.assertGreaterEqual(items.nth(i).bounding_box()['height'], 40, i)
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_header_stays_correct_after_an_in_place_view_switch(self):
        # round 2 Task 8 review I1: nothing outside #fp-view may keep showing the old view
        p = self.page(1440, 900); p.goto(self.base + '/p/test')
        before = p.locator('.proj-head .page-sub').inner_text()
        p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
        self.assertEqual(p.locator('.fp-tabs, [data-tab]').count(), 0)
        self.assertEqual(p.locator('.proj-head .page-sub').inner_text(), before)
        self.assertEqual(p.locator('#proj-menu > *').count(), 4)
        self.assertEqual(p.locator('.proj-head [aria-current]').count(), 0)

    def test_decisions_link_only_when_there_are_decisions(self):
        slug = 'decision-source'
        self.publish(slug, '# Decision source\n\nApproved scope.', 'report', 'eta')
        p = self.page(1440, 900); p.goto(self.base + '/p/eta')
        self.assertEqual(p.locator('.fp-decisions-link').count(), 0)
        cid = self.post('/api/comment', {'id': 'eta/' + slug, 'v': 1, 'file': slug + '.md', 'text': 'Keep current scope.'})['comments'][0]['id']
        p.goto(self.base + '/workflow/eta/decisions?slug=%s&type=comment&source=%s' % (slug, cid))
        p.get_by_label('Title').fill('Project scope')
        p.get_by_label('Decision', exact=True).fill('Keep this scope.')
        p.get_by_label('Reason for the decision').fill('Confirmed in review.')
        p.get_by_role('button', name='Save decision').click(); p.wait_for_url('**/decisions?id=*')
        p.goto(self.base + '/p/eta')
        link = p.locator('.fp-decisions-link')
        expect(link).to_have_text(re.compile(r'Decisions made\s*1'))
        self.assertEqual(link.get_attribute('href'), '/workflow/eta/decisions')

    def test_workflow_pages_wear_the_project_shell(self):
        for name in ('decisions', 'packages', 'templates'):
            p = self.page(1440, 900); p.goto(self.base + f'/workflow/alpha/{name}')
            expect(p.locator('#side .side-proj[aria-current=page] .side-name')).to_have_text('alpha')
            expect(p.locator('.wf-head .wf-crumbs a').first).to_have_text('alpha')
            self.assertEqual(p.locator('.wf-head .wf-crumbs .fp-pc').count(), 1)
            self.assertEqual(p.locator('.wf-head h1').count(), 1)
            self.assertEqual(p.get_by_text('Back to project').count(), 0)
            self.assertEqual(p.locator('body').get_attribute('data-nav'), 'projects')

    def test_workflow_page_phone_bar_goes_back_to_the_project(self):
        p = self.page(390, 844); p.goto(self.base + '/workflow/alpha/templates')
        back = p.locator('.fp-phonebar a').first
        self.assertEqual(back.get_attribute('href'), '/p/alpha')
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_comment_review_page_wears_the_project_shell(self):
        # c9b6c80 added /workflow/<project>/comment-review; it gets the same shell, crumb "Comment reviews", and its own form keeps working
        made = self.comment_review('zeta', 'review-shell-doc')
        p = self.page(1440, 900); p.goto(self.base + made['href'] + '&change=' + made['review'])
        expect(p.locator('#side .side-proj[aria-current=page] .side-name')).to_have_text('zeta')
        expect(p.locator('.wf-crumbs a').first).to_have_text('zeta')
        expect(p.locator('.wf-crumbs')).to_contain_text('Comment reviews')
        self.assertEqual(p.locator('[data-comment-review]').count(), 1)
        self.assertGreaterEqual(p.locator('[data-work-form=comment-review]').count(), 1)
        self.assertEqual(p.locator('#review-quote').count(), 1)
        p.get_by_role('button', name='Confirm', exact=True).click()
        p.get_by_text('Confirmed', exact=True).first.wait_for()

    def test_workflow_urls_still_work(self):
        for path in ('/workflow/alpha/decisions', '/workflow/alpha/packages', '/workflow/alpha/templates'):
            self.assertEqual(self.get(path)[0], 200, path)
        self.assertEqual(self.get('/workflow/alpha/templates?new=1')[0], 200)
        made = self.comment_review('zeta', 'review-url-doc')
        self.assertEqual(self.get(made['href'])[0], 200)
        self.assertEqual(self.get('/workflow/alpha/handoff?slug=alpha-report&v=1')[0], 200)
        for v in (1, 2):
            (self.tmp / 'cmp.csv').write_text('id,value\n1,a\n2,b%d\n' % v)
            self.cli('publish', str(self.tmp / 'cmp.csv'), '--force-project', 'theta', '--slug', 'cmp-table', '--type', 'report', '--json', env={**self.env, 'MYDASH_AGENT': 'codex'})
        self.assertEqual(self.get('/workflow/theta/compare?slug=cmp-table&v=2&base=1&file=cmp.csv')[0], 200)

    def test_packages_page_without_sharing_points_to_settings(self):
        p = self.page(1440, 900); p.goto(self.base + '/workflow/alpha/packages?new=1')
        self.assertEqual(p.locator('form[data-work-form=package]').count(), 0)
        expect(p.get_by_role('link', name='Set up internet sharing')).to_be_visible()

    def test_archive_project_from_menu(self):
        self.publish('arch-1', '# One', 'report', 'gamma'); self.publish('arch-2', '# Two', 'report', 'gamma')
        p = self.page(1440, 900); p.goto(self.base + '/p/gamma')
        seen = []
        p.once('dialog', lambda d: (seen.append(d.message), d.accept()))
        p.locator('.proj-menu-btn').click(); p.locator('[data-proj-act=archive]').click()
        p.wait_for_url(self.base + '/')
        self.assertEqual(len(seen), 1); self.assertIn('gamma', seen[0])
        self.assertRegex(seen[0], r'\b[0-9]+ items?\b')
        p.goto(self.base + '/p/gamma?archived=1'); self.assertEqual(p.locator('.fp-board-row').count(), 2)
        self.assertEqual(p.locator('.fp-board-row[data-id="gamma/arch-1"]').count(), 1)
        p.goto(self.base + '/p/gamma'); self.assertEqual(p.locator('.fp-board-row').count(), 0)
        # and back: "Unarchive all" at the bottom of the archived view
        p.goto(self.base + '/p/gamma?archived=1')
        p.locator('[data-proj-act=unarchive-all]').click(); p.wait_for_url(re.compile(r'/p/gamma$'))
        expect(p.locator('.fp-board-row')).to_have_count(2)

    def test_archive_project_confirm_can_be_dismissed(self):
        self.publish('keep-1', '# Keep', 'report', 'kappa')
        p = self.page(1440, 900); p.goto(self.base + '/p/kappa')
        p.once('dialog', lambda d: d.dismiss())
        p.locator('.proj-menu-btn').click(); p.locator('[data-proj-act=archive]').click()
        p.wait_for_timeout(300)
        self.assertEqual(p.url, self.base + '/p/kappa')
        p.reload(); self.assertEqual(p.locator('.fp-board-row').count(), 1)

    def test_archive_project_api_checks(self):
        def raw(headers, data, path='/api/archive', base=None):
            req = urllib.request.Request((base or self.base) + path, data=json.dumps(data).encode(), headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=5) as r: return r.status, json.load(r)
            except urllib.error.HTTPError as e:
                with e: return e.code, None
        ok = {'Content-Type': 'application/json', 'X-Mydash': '1'}
        self.assertEqual(raw({'Content-Type': 'application/json'}, {'project': 'alpha', 'archived': True})[0], 403)
        self.assertEqual(raw({**ok, 'Origin': 'http://evil.example'}, {'project': 'alpha', 'archived': True})[0], 403)
        self.assertEqual(raw({'X-Mydash': '1'}, {'project': 'alpha', 'archived': True})[0], 415)
        self.assertEqual(raw(ok, {'project': 'no-such-project', 'archived': True})[0], 404)
        self.assertEqual(raw(ok, {'project': '', 'archived': True})[0], 404)
        # the read-only content port does not serve the write API
        self.assertEqual(raw(ok, {'project': 'alpha', 'archived': True}, base=self.base.rsplit(':', 1)[0] + ':' + str(int(self.base.rsplit(':', 1)[1]) + 1))[0], 405)
        # the body must be typed: a list is not a project name, "false" is not a boolean
        self.assertEqual(raw(ok, {'project': ['alpha'], 'archived': True})[0], 400)
        self.assertEqual(raw(ok, {'project': 'alpha', 'archived': 'false'})[0], 400)
        self.assertEqual(raw(ok, {'project': 'alpha'})[0], 400)
        self.publish('count-1', '# One', 'report', 'lambda'); self.publish('count-2', '# Two', 'report', 'lambda')
        status, body = raw(ok, {'project': 'lambda', 'archived': True})
        self.assertEqual((status, body['ok'], body['archived'], body['count']), (200, True, True, 2))
        status, body = raw(ok, {'project': 'lambda', 'archived': False})
        self.assertEqual((status, body['archived'], body['count']), (200, False, 2))
        # only items whose state really changes are counted
        self.assertEqual(self.post('/api/archive', {'id': 'lambda/count-1', 'archived': True})['archived'], True)
        status, body = raw(ok, {'project': 'lambda', 'archived': True})
        self.assertEqual((status, body['count']), (200, 1))
        status, body = raw(ok, {'project': 'lambda', 'archived': True})
        self.assertEqual((status, body['count']), (200, 0))
        status, body = raw(ok, {'project': 'lambda', 'archived': False})
        self.assertEqual((status, body['count']), (200, 2))
        status, body = raw(ok, {'project': 'lambda', 'archived': False})
        self.assertEqual((status, body['count']), (200, 0))

    def test_project_archive_skips_items_still_waiting_on_you(self):
        self.publish('wa-doc-1', '# Doc one', 'report', 'omega'); self.publish('wa-doc-2', '# Doc two', 'report', 'omega')
        self.publish('wa-todo', '# Todo\n\n- [ ] Still to do', 'todo', 'omega')
        needs = self.needs_count()
        ok = {'Content-Type': 'application/json', 'X-Mydash': '1'}
        def post(data):
            req = urllib.request.Request(self.base + '/api/archive', data=json.dumps(data).encode(), headers=ok)
            with urllib.request.urlopen(req, timeout=5) as r: return json.load(r)
        p = self.page(1440, 900); p.goto(self.base + '/p/omega')
        self.assertEqual(p.locator('[data-proj-act=archive]').get_attribute('data-count'), '2')
        self.assertEqual(post({'project': 'omega', 'archived': True})['count'], 2)
        self.assertEqual(self.needs_count(), needs)
        self.assertIn('/p/omega/wa-todo', self.get('/needs')[2])
        p.goto(self.base + '/p/omega?archived=1'); self.assertEqual(p.locator('.fp-board-row').count(), 2)
        post({'project': 'omega', 'archived': False})
        p.goto(self.base + '/p/omega'); self.assertEqual(p.locator('.fp-board-row').count(), 2)
        self.assertEqual(self.needs_count(), needs)

    def test_project_page_survives_a_project_name_the_workflow_store_rejects(self):
        self.publish('colon-doc', '# Colon', 'report', 'a:b')
        status, _, text = self.get('/p/a%3Ab')
        self.assertEqual(status, 200); self.assertNotIn('data-decisions', text); self.assertNotIn('/workflow/a%3Ab/decisions', text)
        self.assertEqual(self.get('/p/a%3Ab?view=unread')[0], 200)


    # ---------- Task 10: "Needs you" in two parts, the badge rule, answered forms ----------
    def test_home_needs_split_card_and_collapsed_todos(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        card = p.locator('[data-section=waiting]'); expect(card).to_be_visible()
        todos = p.locator('details[data-section=todos]')
        self.assertFalse(todos.evaluate('e => e.open'))
        self.assertRegex(todos.locator('summary').inner_text(), r'Your to-dos \d+ · earliest \d+/\d+')
        bordered = p.evaluate("""() => [...document.querySelectorAll('#main *')].filter(e => {
            if (e.closest('button, input, select, textarea, kbd, code, pre, dialog, .fp-pop, .fp-menu, [hidden]')) return false;
            const s = getComputedStyle(e); return ['Top','Right','Bottom','Left'].every(k => parseFloat(s['border' + k + 'Width']) > 0) && parseFloat(s.borderRadius) > 0;
          }).map(e => e.dataset.section || e.className)""")
        self.assertEqual(bordered, ['waiting'])

    def own_todo(self, slug):
        # A to-do of the test's own, with three open boxes: ticking one leaves it on the needs list. The shared install's first to-do
        # is whatever an earlier test published last; test_project_archive_skips_* leaves a one-box to-do there, and ticking its only
        # box takes the row off the list (a finished to-do is not "needs you"), so a reload finds nothing to expand.
        self.publish(slug, '# Own to-do\n\n- [ ] First own step\n- [ ] Second own step\n- [ ] Third own step', 'todo', 'tickproj')
        self.addCleanup(lambda: self.cli('rm', 'tickproj/' + slug))
        return 'tickproj/' + slug

    def test_todos_tick_inline_inside_the_collapsed_row(self):
        todo_id = self.own_todo('tick-inline-todo')
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.wait_for_load_state('load')            # deferred scripts (app.js, triage.js) have attached their handlers
        todos = p.locator('details[data-section=todos]')
        todos.locator('> summary').click(); expect(todos).to_have_attribute('open', '')
        # address the row by id every time: a list refresh replaces the element, so a handle taken earlier can go stale
        row = p.locator(f'[data-section=todos] .fp-needs-item[data-todo-id="{todo_id}"]')
        row.locator('[data-expand]').click()
        box = row.locator('input[type=checkbox]').first
        expect(box).to_be_visible()
        key = box.get_attribute('data-k')
        self.addCleanup(lambda: self.post('/api/todo', {'id': todo_id, 'v': 1, 'key': key, 'done': False}))
        box.check()
        # the tick lands on the server and the refreshed row (a new element) still shows it; the folded line stays open
        expect(row.locator('input[type=checkbox]').first).to_be_checked()
        expect(todos).to_have_attribute('open', '')
        p.reload(); p.wait_for_load_state('load')
        todos.locator('> summary').click(); expect(todos).to_have_attribute('open', '')
        item = p.locator(f'[data-section=todos] .fp-needs-item[data-todo-id="{todo_id}"]'); item.locator('[data-expand]').click()
        expect(item.locator('input[type=checkbox]').first).to_be_checked()

    def test_a_list_refresh_landing_mid_tick_does_not_undo_the_tick(self):
        # The race behind a flaky test_todos_tick_inline_*: a refresh fetched before the POST was written lands while the POST is in
        # flight and rebuilds the row from the server's older state, so the box un-ticks. Hold the POST back to make the window wide.
        todo_id = self.own_todo('tick-race-todo')
        p = self.page(1440, 900); p.goto(self.base + '/')
        p.locator('details[data-section=todos] > summary').click()
        item = p.locator(f'[data-section=todos] .fp-needs-item[data-todo-id="{todo_id}"]')
        item.locator('[data-expand]').click()
        box = item.locator('input[type=checkbox]').first
        key = box.get_attribute('data-k')
        self.addCleanup(lambda: self.post('/api/todo', {'id': todo_id, 'v': 1, 'key': key, 'done': False}))
        held = []
        p.route('**/api/todo', lambda route: held.append(route))
        box.click()
        deadline = time.time() + 10
        while not held:                                      # the POST is in flight and held
            if time.time() > deadline: self.fail('the tick never sent its POST to /api/todo within 10 s')
            p.wait_for_timeout(20)
        p.evaluate('window.mydashRefreshList()')            # a refresh whose answer predates the tick
        p.wait_for_timeout(400)                              # it lands while the POST is still held
        self.assertTrue(p.locator(f'[data-section=todos] .fp-needs-item[data-todo-id="{todo_id}"] input[data-k="{key}"]').first.is_checked(), 'the tick was undone by a refresh')
        p.unroute('**/api/todo')                              # releases the held POST
        p.wait_for_function('([id, k]) => document.querySelector(`.fp-needs-item[data-todo-id="${id}"] input[data-k="${k}"]`)?.checked', arg=[todo_id, key])

    def test_needs_section_absent_when_nothing_waits(self):
        p = self.page(1440, 900); p.goto(self.base_empty + '/')
        self.assertEqual(p.locator('[data-section=waiting], [data-section=todos]').count(), 0)

    def test_rail_badge_counts_agent_waiting_only(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        waiting = int(p.locator('[data-section=waiting] .fp-wait-n').inner_text())     # the heading number, not the (capped) row count
        self.assertLessEqual(p.locator('[data-section=waiting] .fp-needs-item').count(), 5)
        self.assertGreater(p.locator('[data-section=todos] .fp-needs-item[data-kind=todo]').count(), 0)   # to-dos exist but are not counted
        self.assertEqual(p.locator('.fp-rail [data-needs-badge]').inner_text(), str(waiting))
        self.assertEqual(p.locator('meta[name="fp-needs"]').get_attribute('content'), str(waiting))
        self.assertRegex(p.title(), r'^\(%d\) ' % waiting)

    def _many_prompts(self, n):
        ids = [self.add_prompt('test', 'question') for _ in range(n)]
        def close():
            for pid in ids: self.post(f'/api/prompts/{pid}/answer', {'answers': {'Which route?': 'A'}})
        self.addCleanup(close)

    def test_waiting_card_caps_at_five_rows_with_a_more_link(self):
        self._many_prompts(12)
        p = self.page(1440, 900); p.goto(self.base + '/')
        total = int(p.locator('[data-section=waiting] .fp-wait-n').inner_text())
        self.assertGreaterEqual(total, 12)
        self.assertEqual(p.locator('[data-section=waiting] .fp-needs-item').count(), 5)
        more = p.locator('[data-section=waiting] a.fp-wait-more')
        expect(more).to_have_text('%d more' % (total - 5)); self.assertEqual(more.get_attribute('href'), '/needs')
        self.assertEqual(p.locator('.fp-rail [data-needs-badge]').inner_text(), str(total))
        more.click(); p.wait_for_url('**/needs')
        self.assertEqual(p.locator('[data-section=waiting] .fp-needs-item').count(), total)
        p = self.page(1440, 900, lang='zh'); p.goto(self.base + '/')
        expect(p.locator('a.fp-wait-more')).to_contain_text('还有 %d 个' % (total - 5))

    def test_project_line_counts_waiting_only_and_is_a_phone_tap_target(self):
        self._many_prompts(1)
        p = self.page(390, 844); p.goto(self.base + '/p/test')
        line = p.locator('.fp-needs-line')
        self.assertEqual(line.locator('.fp-wait-n').count(), 1)
        self.assertEqual(line.locator('.fp-wait-n').inner_text(), p.locator('.fp-rail [data-needs-badge], .fp-tabbar [data-needs-badge]').first.inner_text())
        for el in line.locator('a').all(): self.assertGreaterEqual(el.bounding_box()['height'], 40)

    def test_needs_page_groups(self):
        p = self.page(1440, 900); p.goto(self.base + '/needs')
        self.assertEqual(p.locator('main section[data-section] h2').count(), 3)
        self.assertEqual(p.locator('main section[data-section=waiting], main section[data-section=todos], main section[data-section=shelved]').evaluate_all('es => es.map(e => e.dataset.section)'), ['waiting', 'todos', 'shelved'])
        self.assertEqual(p.locator('[data-section=shelved] .fp-needs-nothing').count(), 1)    # an empty group is one quiet line
        expect(p.get_by_role('region', name='Needs you')).to_be_visible()      # the comment-review tests find the list by this region name
        # a type filter keeps all three groups
        p.goto(self.base + '/needs?kind=todo')
        self.assertEqual(p.locator('main section[data-section] h2').count(), 3)
        self.assertEqual(p.locator('[data-section=waiting] .fp-needs-item').count(), 0)

    def test_comment_review_is_listed_with_agents_waiting(self):
        self.comment_review('zeta', 'review-needs-doc')
        p = self.page(1440, 900); p.goto(self.base + '/needs?project=zeta&kind=comment-review')
        row = p.get_by_role('region', name='Needs you').locator('[data-section=waiting] [data-kind=comment-review]')
        expect(row).to_have_count(1); expect(row.get_by_role('link')).to_contain_text('comment to review')
        row.get_by_role('link').click(); p.wait_for_url('**/comment-review?**')

    def test_answered_approval_is_neutral(self):
        self.publish('approval-answered', '# Answered\n\n' + self.approval(), 'approval', 'test')
        self.post('/api/approval', {'id': 'test/approval-answered', 'v': 1, 'answers': {'go': 'Yes'}, 'requestId': 'round2-answered'})
        p = self.page(1440, 900); p.goto(self.base + '/p/test/approval-answered')
        expect(p.locator('.ap-answered')).to_contain_text('You answered on')
        self.assertLess(p.locator('.ap-answered').bounding_box()['y'], p.locator('.ap-q').first.bounding_box()['y'])   # above the first question
        self.assertRegex(p.locator('.ap-answered').inner_text(), r'\d+/\d+')
        chosen = p.locator('.is-chosen'); expect(chosen).to_have_count(1)
        self.assertIn('Yes', chosen.inner_text())
        bg = chosen.evaluate('e => getComputedStyle(e).backgroundColor')
        self.assertNotIn(bg, ('rgb(238, 90, 36)', 'rgb(194, 65, 12)', 'rgb(180, 64, 15)', 'rgb(255, 106, 51)'))
        self.assertNotEqual(bg, 'rgba(0, 0, 0, 0)')                                  # a neutral tint, not nothing
        self.assertEqual(chosen.evaluate('e => getComputedStyle(e, "::before").content'), '""')   # the check mark
        self.assertEqual(p.locator('.ap-opt:not(.is-chosen)').count(), 2)             # "No" and "Other" are not marked
        # the same dark
        p = self.page(1440, 900, theme='dark'); p.goto(self.base + '/p/test/approval-answered')
        expect(p.locator('.is-chosen')).to_have_count(1)

    def test_answered_prompt_collapses_to_a_sentence(self):
        pid = self.add_prompt('test', 'question')
        self.post(f'/api/prompts/{pid}/answer', {'answers': {'Which route?': 'A'}})
        p = self.page(1440, 900); p.goto(self.base + f'/prompts/{pid}')
        expect(p.locator('.pr-answered-summary')).to_contain_text('You chose: A')
        expect(p.locator('.pr-answered-summary')).to_contain_text('answered here')
        self.assertFalse(p.locator('details.pr-original').evaluate('e => e.open'))
        expect(p.locator('details.pr-original .pr-q')).to_be_hidden()
        p.locator('details.pr-original > summary').click(); expect(p.locator('details.pr-original .pr-q')).to_be_visible()

    def test_answered_prompt_wording_labels_answers_and_has_no_space_before_a_full_width_bracket(self):
        pid = self.post('/api/prompts', {'tool': 'cli', 'kind': 'question', 'project': 'test', 'payload': {'questions': [
            {'question': 'Which route?', 'options': ['A', 'B']}, {'question': 'Which colour?', 'options': ['Red', 'Blue']}]}})['id']
        self.post(f'/api/prompts/{pid}/answer', {'answers': {'Which route?': 'A', 'Which colour?': 'Red'}})
        p = self.page(390, 844, lang='zh'); p.goto(self.base + f'/prompts/{pid}')
        text = p.locator('.pr-answered-summary').inner_text()
        self.assertIn('Which route?：A', text); self.assertIn('Which colour?：Red', text)
        self.assertNotRegex(text, r' （')
        self.assertGreaterEqual(p.locator('details.pr-original > summary').bounding_box()['height'], 40)

    def test_session_page_uses_the_derived_title(self):
        self.fixture('fallback-sess-003', state='busy', user=None, reply='')
        self.publisher_doc('fallback-title-doc-3', 'fallback-sess-003', text='# Third fallback doc\n\nRead it.\n')
        p = self.page(390, 844); p.goto(self.base + '/sessions/fallback-sess-003')
        expect(p.locator('h1.page-title')).to_have_text('test · Third fallback doc')
        expect(p.locator('.fp-phonebar-title')).to_contain_text('Third fallback doc')

    def test_jk_stay_in_the_waiting_card_until_todos_are_open(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        waiting = p.locator('[data-section=waiting] .fp-needs-item').count()
        for _ in range(waiting + 3): p.keyboard.press('j')
        last = p.locator('.fp-needs-item.is-current')
        self.assertEqual(last.count(), 1); self.assertEqual(last.evaluate("e => e.closest('[data-section]').dataset.section"), 'waiting')
        p.locator('details[data-section=todos] > summary').click()
        p.keyboard.press('j')
        self.assertEqual(p.locator('.fp-needs-item.is-current').evaluate("e => e.closest('[data-section]').dataset.section"), 'todos')

    def test_project_page_has_a_one_line_needs_summary(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/test')
        line = p.locator('.fp-needs-line'); expect(line).to_have_count(1)
        self.assertLessEqual(line.bounding_box()['height'], 56)
        self.assertEqual(line.locator('a.fp-needs-all').get_attribute('href'), '/needs?project=test')
        p.goto(self.base + '/p/zz-no-needs'); self.assertEqual(p.locator('.fp-needs-line').count(), 0)

    def test_untitled_session_row_falls_back_to_project_and_document_title(self):
        # a session with no readable title (no user message, no reply text) that published a document: "<project> · <document title>"
        self.fixture('fallback-sess-001', state='busy', user=None, reply='')
        self.publisher_doc('fallback-title-doc', 'fallback-sess-001', text='# Fallback title doc\n\nRead it here.\n')
        # the same kind of session with nothing published keeps the dated placeholder
        self.fixture('fallback-sess-002', state='busy', user=None, reply='')
        p = self.page(1440, 900); p.goto(self.base + '/')
        titles = p.locator('#side .fp-run-row').evaluate_all('es => es.map(e => [e.getAttribute("href"), e.querySelector(".fp-run-title").textContent])')
        by = dict(titles)
        self.assertEqual(by['/sessions/fallback-sess-001'], 'test · Fallback title doc')
        self.assertRegex(by['/sessions/fallback-sess-002'], r'^Session updated ')

    # ---------- Task 11: phones (<1024px) ----------
    def test_phone_doc_top_bar(self):
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        bar = p.locator('.fp-phonebar')
        expect(bar).to_have_count(1)
        expect(bar.locator('.fp-phonebar-back')).to_contain_text('alpha')
        for tool in ('share', 'more'): expect(bar.locator(f'[data-tool={tool}]')).to_be_visible()
        self.assertEqual(p.locator('#side:visible').count(), 0)
        # the other toolbar buttons are not on a phone; pin is a row in the ⋯ menu
        for sel in ('[data-tool=rail]', '[data-doc-step]', '[data-side-toggle]', '[data-doc-toc]', '[data-tool=pin]', '[data-tool=unread]'):
            self.assertFalse(bar.locator(sel).first.is_visible(), sel)
        bar.locator('[data-tool=more]').click()
        expect(bar.locator('[data-tool=pin]')).to_be_visible()
        self.assertGreaterEqual(bar.locator('[data-tool=pin]').bounding_box()['height'], 40)
        # on a desktop the same element is the document toolbar and shows no phone back link
        d = self.page(1440, 900); d.goto(self.base + self.DOC)
        self.assertFalse(d.locator('.fp-doc-tools .fp-phonebar-back').is_visible())
        self.assertTrue(d.locator('.fp-doc-tools [data-tool=share]').is_visible())

    def test_phone_doc_pin_is_one_tap_in_the_menu(self):
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'item', 'id': 'alpha/search-report', 'pinned': False}))
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        p.locator('.fp-phonebar [data-tool=more]').click()
        pin = p.locator('.fp-phonebar [data-tool=pin]'); pin.tap()
        p.wait_for_function("() => document.querySelector('[data-tool=pin]').getAttribute('aria-pressed') === 'true'")
        expect(p.locator('#doc-more')).to_be_hidden()      # choosing an action closes ⋯

    def test_phone_project_top_bar(self):
        p = self.page(390, 844); p.goto(self.base + '/p/alpha')
        bar = p.locator('.fp-phonebar')
        expect(bar.locator('.fp-phonebar-back')).to_contain_text('Projects')
        self.assertEqual(bar.locator('.fp-phonebar-back').get_attribute('href'), '/#side')
        expect(bar.locator('.pin-btn')).to_be_visible(); bar.locator('[aria-controls=proj-menu]').click()
        expect(p.locator('#proj-menu')).to_be_visible()
        self.assertEqual(p.locator('#proj-menu').count(), 1, 'one menu, two buttons')
        box = p.locator('#proj-menu').bounding_box()
        self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 390)
        self.assertGreaterEqual(box['y'], p.locator('.fp-phonebar').bounding_box()['height'] - 2)
        self.assertEqual(p.locator('.proj-head .pin-btn:visible, .proj-head .proj-menu-btn:visible').count(), 0, 'the title area does not repeat them')
        # "‹ Projects" opens the project list in place
        p.keyboard.press('Escape')
        bar.locator('.fp-phonebar-back').click()
        expect(p.locator('#side')).to_be_visible()

    def test_phone_project_bar_pin_toggles(self):
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'project', 'id': 'alpha', 'pinned': False}))
        p = self.page(390, 844); p.goto(self.base + '/p/alpha')
        pin = p.locator('.fp-phonebar .pin-btn'); pin.tap()
        p.wait_for_function("() => document.querySelector('.fp-phonebar .pin-btn').getAttribute('aria-pressed') === 'true'")

    def test_phone_home_search_icon_opens_full_screen_search(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        link = p.locator('.fp-phonebar .fp-phone-search')
        self.assertEqual(link.get_attribute('href'), '/search'); self.assertIsNotNone(link.get_attribute('data-search-open'))
        link.click()
        expect(p.locator('#cmdk')).to_be_visible()
        box = p.locator('#cmdk').bounding_box()
        self.assertGreaterEqual(box['width'], 390 - 1); self.assertGreaterEqual(box['height'], 844 - 1)

    def test_phone_search_icon_without_script_goes_to_the_search_page(self):
        p = self.no_js_page(390, 844); p.goto(self.base + '/')
        p.locator('.fp-phonebar .fp-phone-search').click(); p.wait_for_url('**/search')

    def test_phone_rows_two_lines_time_right(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        row = p.locator('.fp-board-row').first
        t, title = row.locator('time').bounding_box(), row.locator('.fp-board-name').bounding_box()
        self.assertGreater(t['y'], title['y'] + title['height'] - 2)   # the time is on the second line
        self.assertGreater(t['x'], 390 / 2)                            # at the right
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_phone_toc_sheet_has_one_layer(self):
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        self.assertEqual(p.locator('.fp-doc-seg:visible, [data-doc-seg]:visible').count(), 0)
        self.assertEqual(p.locator('#doc-sheet-toc').get_by_text('Checks and handoff').count(), 0)

    def test_phone_version_sheet_from_meta(self):
        p = self.page(390, 844); p.goto(self.base + '/p/test/two-versions')
        p.locator('[data-ver-open]').click()
        pop = p.locator('#fp-ver-pop'); expect(pop).to_be_visible()
        box = pop.bounding_box()
        self.assertAlmostEqual(box['y'] + box['height'], 844, delta=2)
        self.assertEqual(box['x'], 0); self.assertEqual(box['width'], 390)
        self.assertEqual(pop.evaluate('e => getComputedStyle(e).borderTopLeftRadius'), '14px')
        self.assertEqual(pop.evaluate('e => getComputedStyle(e).position'), 'fixed')
        # the same list on a desktop is a popover under the meta line
        d = self.page(1440, 900); d.goto(self.base + '/p/test/two-versions')
        d.locator('[data-ver-open]').click()
        db = d.locator('#fp-ver-pop').bounding_box()
        self.assertLess(db['y'] + db['height'], 900 - 40); self.assertEqual(d.locator('#fp-ver-pop').evaluate('e => getComputedStyle(e).position'), 'absolute')

    def test_phone_files_sheet_comes_up_from_the_bottom(self):
        p = self.page(390, 844); p.goto(self.base + '/p/test/twenty-files')
        p.locator('.fp-files-all').click()
        box = p.locator('#fp-files-pop').bounding_box()
        self.assertAlmostEqual(box['y'] + box['height'], 844, delta=2); self.assertEqual(box['width'], 390)

    def test_phone_onboarding_entry_and_dialog_fit(self):
        # c9b6c80's "Finish setup" strip and dialog: no overflow on a phone, fields at least 16px (iOS zooms the page otherwise)
        p = self.page(390, 844, onboarding=True); p.goto(self.base + '/')
        expect(p.locator('#finish-setup')).to_be_visible()
        self.assertLessEqual(self.overflow_x(p), 0)
        for b in p.locator('#finish-setup button').all(): self.assertGreaterEqual(round(b.bounding_box()['height']), 40)
        p.get_by_role('button', name='Finish setup').click()
        dlg = p.get_by_role('dialog', name='Finish setup'); expect(dlg).to_be_visible()
        box = dlg.bounding_box(); self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 390)
        dlg.get_by_role('button', name='Let my agent help').click()      # opens the panel with the select and the textarea
        expect(dlg.locator('textarea[data-onboard-message]')).to_be_visible()
        sizes = dlg.locator('textarea, select, input').evaluate_all('es => es.filter(e => e.getClientRects().length).map(e => parseFloat(getComputedStyle(e).fontSize))')
        self.assertTrue(sizes and min(sizes) >= 16, sizes)
        for b in dlg.locator('button').evaluate_all('es => es.filter(e => e.getClientRects().length).map(e => e.getBoundingClientRect().height)'): self.assertGreaterEqual(round(b), 40)
        self.assertLessEqual(self.overflow_x(p), 0)

    def test_phone_type_scale(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        px = lambda s: p.locator(s).first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)')
        self.assertEqual(px('.fp-board-name'), 16); self.assertEqual(px('.fp-board-row time'), 12.5)
        self.assertEqual(px('.fp-board-meta'), 12.5)
        self.assertTrue(23 <= px('main .page-title') <= 26)
        d = self.page(390, 844); d.goto(self.base + self.DOC)
        self.assertEqual(d.locator('.prose p').first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)'), 17)
        self.assertTrue(23 <= d.locator('h1.doc-title').evaluate('e => parseFloat(getComputedStyle(e).fontSize)') <= 26)
        self.assertEqual(d.locator('.doc-meta').evaluate('e => parseFloat(getComputedStyle(e).fontSize)'), 12.5)

    # ---------- Task 11 fix round 1 ----------
    def test_phone_project_bar_more_is_a_bare_button(self):
        # I1: the bar's ⋯ is a <button>; without a reset it showed a grey bevelled box
        for theme in ('light', 'dark'):
            p = self.page(390, 844, theme=theme); p.goto(self.base + '/p/alpha')
            more = p.locator('.fp-phonebar .proj-bar-more')
            st = more.evaluate("e => { const s = getComputedStyle(e); return { bw: ['Top','Right','Bottom','Left'].map(x => s['border' + x + 'Width']), bg: s.backgroundColor, ff: s.fontFamily, body: getComputedStyle(document.body).fontFamily }; }")
            self.assertEqual(st['bw'], ['0px'] * 4, theme)
            self.assertIn(st['bg'], ('rgba(0, 0, 0, 0)', 'transparent'), theme)
            box = more.bounding_box(); self.assertGreaterEqual(round(box['width']), 40); self.assertGreaterEqual(round(box['height']), 40)

    def open_sheet_at(self, width, height, route='/p/test/two-versions'):
        p = self.page(width, height); p.goto(self.base + route)
        p.evaluate("document.body.style.minHeight = '3000px'")     # something to scroll behind the sheet
        return p

    def tap(self, p, x, y):
        if p.viewport_size['width'] < 600: p.touchscreen.tap(x, y)
        else: p.mouse.click(x, y)

    def test_phone_sheets_are_modal_scrim_takes_the_tap(self):
        # I2: a tap on the scrim closes the sheet and never reaches the page below (the back link is under the scrim)
        for w, h in ((390, 844), (800, 1000)):
            p = self.open_sheet_at(w, h)
            url = p.url
            p.locator('[data-ver-open]').click()
            expect(p.locator('#fp-ver-pop')).to_be_visible()
            back = p.locator('.fp-phonebar-back').bounding_box()
            x, y = back['x'] + back['width'] / 2, back['y'] + back['height'] / 2
            top = p.evaluate("([x, y]) => { const e = document.elementFromPoint(x, y); return e.className + ''; }", [x, y])
            self.assertIn('fp-sheet-scrim', top, (w, top))
            self.tap(p, x, y)
            expect(p.locator('#fp-ver-pop')).to_be_hidden()
            p.wait_for_timeout(300)
            self.assertEqual(p.url, url, 'the tap must not reach the back link')
            self.assertEqual(p.locator('[data-ver-open]').get_attribute('aria-expanded'), 'false')
            self.assertTrue(p.evaluate("document.activeElement === document.querySelector('[data-ver-open]')"), 'focus returns to the opener')

    def test_phone_sheets_lock_page_scroll_and_restore_it(self):
        for w, h in ((390, 844), (800, 1000)):
            p = self.open_sheet_at(w, h)
            p.evaluate("window.scrollTo(0, 240)"); p.wait_for_timeout(100)
            before = p.evaluate("window.scrollY"); self.assertGreater(before, 100)
            p.locator('[data-ver-open]').evaluate('e => e.click()')      # a real click would scroll the button into view first
            expect(p.locator('#fp-ver-pop')).to_be_visible()
            self.assertEqual(p.evaluate("window.scrollY"), before, 'opening the sheet does not move the page')
            p.mouse.move(w / 2, 150); p.mouse.wheel(0, 400); p.wait_for_timeout(200)
            self.assertEqual(p.evaluate("window.scrollY"), before, (w, 'the page does not scroll behind the sheet'))
            self.assertEqual(p.evaluate("getComputedStyle(document.documentElement).overflow"), 'hidden')
            p.keyboard.press('Escape'); expect(p.locator('#fp-ver-pop')).to_be_hidden()
            self.assertNotEqual(p.evaluate("getComputedStyle(document.documentElement).overflow"), 'hidden')
            self.assertEqual(p.evaluate("window.scrollY"), before, 'the scroll position is kept')
            p.mouse.wheel(0, 200); p.wait_for_timeout(200)
            self.assertGreater(p.evaluate("window.scrollY"), before, 'scrolling works again after closing')

    def test_phone_sheets_trap_focus_and_ignore_page_keys(self):
        p = self.open_sheet_at(390, 844)
        opener = p.locator('[data-ver-open]')
        opener.focus(); p.keyboard.press('Enter')
        pop = p.locator('#fp-ver-pop'); expect(pop).to_be_visible()
        self.assertEqual(pop.get_attribute('aria-modal'), 'true')
        inside = "() => document.querySelector('#fp-ver-pop').contains(document.activeElement)"
        self.assertTrue(p.evaluate(inside), 'focus moves into the sheet')
        n = p.evaluate("() => [...document.querySelectorAll('#fp-ver-pop a, #fp-ver-pop button')].filter(e => e.getClientRects().length).length")
        self.assertGreater(n, 1)
        for _ in range(n * 2 + 2):          # more Tabs than there are controls: focus must cycle, never leave
            p.keyboard.press('Tab'); self.assertTrue(p.evaluate(inside))
        for _ in range(n * 2 + 2):
            p.keyboard.press('Shift+Tab'); self.assertTrue(p.evaluate(inside))
        # from the last control, Tab goes to the first
        p.evaluate("() => { const e = [...document.querySelectorAll('#fp-ver-pop a, #fp-ver-pop button')].filter(e => e.getClientRects().length); window.__first = e[0]; e[e.length - 1].focus(); }")
        p.keyboard.press('Tab')
        self.assertTrue(p.evaluate("() => document.activeElement === window.__first"))
        # the page's single-key shortcuts do nothing while the sheet is open
        url = p.url
        for key in ('j', 'k', ']', '['): p.keyboard.press(key)
        p.wait_for_timeout(200); self.assertEqual(p.url, url); expect(pop).to_be_visible()
        p.keyboard.press('Escape'); expect(pop).to_be_hidden()
        self.assertTrue(p.evaluate("document.activeElement === document.querySelector('[data-ver-open]')"))
        self.assertIsNone(pop.get_attribute('aria-modal'))

    def test_phone_menu_rows_keep_their_labels_under_a_hover_pointer(self):
        # I3: below 1024px the row label is ::after (aria-label); the [data-tip] tooltip also draws on ::after and used to replace it
        p = self.page(820, 1180); p.goto(self.base + self.DOC)
        p.locator('.fp-phonebar [data-tool=more]').click()
        for sel in ('.fp-doc-acts > .pin-btn', '.fp-doc-acts > .read-toggle'):
            row = p.locator(sel); row.hover()
            st = row.evaluate("""e => { const s = getComputedStyle(e, '::after'), r = e.getBoundingClientRect(); return { content: s.content, position: s.position, bg: s.backgroundColor, label: e.getAttribute('aria-label') }; }""")
            self.assertEqual(st['content'], '"%s"' % st['label'], sel)
            self.assertEqual(st['position'], 'static', sel)
            self.assertIn(st['bg'], ('rgba(0, 0, 0, 0)', 'transparent'), sel)
            # the text sits inside the row, not hanging below it
            box = row.bounding_box()
            self.assertEqual(p.evaluate("([x, y]) => document.elementFromPoint(x, y) && document.elementFromPoint(x, y).closest('.fp-doc-acts') !== null", [box['x'] + box['width'] / 2, box['y'] + box['height'] + 4]), True)

    def test_phone_type_scale_reaches_the_waiting_card_and_needs_page(self):
        # I4: the home "Agents waiting for you" card and /needs use the phone scale: 12.5 meta, 13.5 UI, 16 titles
        allowed = {12.5, 13.5, 16}
        leaf = """root => { const out = {}; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let n; (n = w.nextNode());) { if (!n.nodeValue.trim()) continue; const e = n.parentElement; if (!e.getClientRects().length) continue;
            const s = parseFloat(getComputedStyle(e).fontSize); (out[s] = out[s] || []).push(e.className || e.tagName); } return out; }"""
        for route, root in (('/', '.fp-wait-card'), ('/needs', '.fp-needs-page')):
            p = self.page(390, 844); p.goto(self.base + route)
            sizes = p.locator(root).first.evaluate(leaf)
            bad = {k: v for k, v in sizes.items() if float(k) not in allowed}
            self.assertEqual(bad, {}, route)
        p = self.page(390, 844); p.goto(self.base + '/')
        px = lambda s: p.locator(s).first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)')
        self.assertEqual(px('.fp-needs-txt b'), 16)
        self.assertEqual(px('.fp-needs-h'), 16)
        d = self.page(390, 844); d.goto(self.base + self.DOC)
        self.assertEqual(d.locator('.fp-doc-back-label').evaluate('e => parseFloat(getComputedStyle(e).fontSize)'), 16)

    def test_phone_onboarding_dialog_links_are_touch_sized(self):
        # M3
        p = self.page(390, 844, onboarding=True); p.goto(self.base + '/')
        p.get_by_role('button', name='Finish setup').click()
        dlg = p.get_by_role('dialog', name='Finish setup'); expect(dlg).to_be_visible()
        link = dlg.get_by_role('link', name='Set up phone reminders')
        self.assertGreaterEqual(round(link.bounding_box()['height']), 40)
        dlg.get_by_role('button', name='Let my agent help').click()
        expect(dlg.get_by_role('link', name='Open session settings')).to_be_visible()
        self.assertGreaterEqual(round(dlg.get_by_role('link', name='Open session settings').bounding_box()['height']), 40)

    def test_phone_project_title_is_at_least_24px(self):
        # M6
        p = self.page(390, 844); p.goto(self.base + '/p/alpha')
        self.assertEqual(p.locator('main .proj-display').first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)'), 24)

    def test_phone_sheets_pad_the_side_safe_areas(self):
        # M5: the sheet's left and right padding is max(space, env(safe-area-inset-*)); read the stylesheet rule rather than faking an inset
        css = urllib.request.urlopen(self.base + '/static/doc.css').read().decode()
        rule = css[css.index('.fp-ver-pop, .fp-toc-pop, .fp-files-pop {') if '.fp-ver-pop, .fp-toc-pop, .fp-files-pop {' in css else css.index('.fp-ver-pop, .fp-files-pop {'):]
        rule = rule[:rule.index('}')]
        self.assertIn('safe-area-inset-left', rule); self.assertIn('safe-area-inset-right', rule)

    def test_phone_tab_bar_colours(self):
        # the tab bar sits on the project column's grey; the current tab is ink, the others the second grey
        for theme in ('light', 'dark'):
            p = self.page(390, 844, theme=theme); p.goto(self.base + '/')
            c = p.evaluate("""() => { const css = getComputedStyle(document.documentElement), tb = document.querySelector('.fp-tabbar'), cur = tb.querySelector('[aria-current=page]'), other = tb.querySelector('.tb-item:not([aria-current])');
              const probe = v => { const d = document.createElement('i'); d.style.color = 'var(' + v + ')'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
              return { bg: getComputedStyle(tb).backgroundColor, side: probe('--fp-side'), cur: getComputedStyle(cur).color, ink: probe('--fp-ink'), other: getComputedStyle(other).color, ink2: probe('--fp-ink-2') }; }""")
            self.assertEqual((c['bg'], c['cur'], c['other']), (c['side'], c['ink'], c['ink2']), theme)

    def test_phone_tab_bar_has_four_cells_or_three_without_sessions(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-tabbar .tb-item').evaluate_all('es => es.map(e => e.dataset.nav)'), ['arrivals', 'needs', 'sessions', 'projects'])
        self.sessions(False)
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-tabbar .tb-item').evaluate_all('es => es.map(e => e.dataset.nav)'), ['arrivals', 'needs', 'projects'])

    def test_phone_settings_bar_goes_back_home(self):
        p = self.page(390, 844); p.goto(self.base + '/settings')
        self.assertEqual(p.locator('.fp-phonebar .fp-phonebar-back').get_attribute('href'), '/')
        self.assertEqual(p.locator('.fp-phonebar-title').inner_text(), 'Settings')
        self.assertLessEqual(self.overflow_x(p), 0)


    # ---------- Task 12b: permission prompts - plain-language reading, Claude app (Remote Control) hand-off ----------
    REMOTE = 'session_01ABCDEFGH'

    def add_permission(self, command='git add -A && git push origin main', **extra):
        body = {'tool': 'claude', 'kind': 'permission', 'project': 'alpha', 'cwd': '/tmp/fp-proj',
                'payload': {'toolName': 'Bash', 'description': 'Send my work', 'input': command, 'suggestions': []}, **extra}
        pid = self.post('/api/prompts', body)['id']
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        return pid

    def test_antigravity_plan_review_shows_the_plan_and_the_reminder_without_buttons(self):
        # A plan Antigravity handed over for review: FolioPier shows it and reminds the user to answer in the app. It never answers for them.
        cid = self.fixture('6e1a9c3d-2b7f-4d48-a5c0-9f3e8b1d7a24', agent='antigravity', state='idle', user='Plan the tidy-up')  # a conversation our hooks track
        folder = self.tmp / 'antigravity-data/brain' / cid; folder.mkdir(parents=True, exist_ok=True)
        plan = '# Tidy the demo folder\n\n1. Sort the files\n2. Report back'
        body = {'tool': 'antigravity', 'kind': 'plan', 'project': 'alpha', 'session': cid, 'cwd': '/tmp/fp-proj', 'appOnly': True,
                'payload': {'plan': plan}, 'subtitle': 'A short invented summary of the plan',
                'review': {'cascadeId': cid, 'path': str(folder / 'implementation_plan.md'), 'hash': 'c' * 64, 'stepIndex': 2}}
        pid = self.post('/api/prompts', body)['id']
        self.addCleanup(lambda: self.post_raw('/api/prompts/' + pid + '/cancel', {'reason': 'dismissed'}))  # a review closes only that way from here
        p = self.page(1440, 900); p.goto(self.base + '/prompts/' + pid)
        expect(p.locator('.pr-plan')).to_contain_text('Sort the files')
        expect(p.locator('.pr-plan')).to_contain_text('Report back')
        expect(p.locator('.pr-sub')).to_have_text('A short invented summary of the plan')
        expect(p.locator('.pr-note')).to_contain_text('Approve the plan or ask for changes in Antigravity')
        self.assertEqual(p.locator('[data-act]').count(), 0)
        self.assertEqual(p.locator('button').filter(has_text=re.compile('Go ahead|Ask for changes|Approve|Reject')).count(), 0)
        self.assertEqual(p.locator('textarea').count(), 0)
        self.assertLessEqual(self.overflow_x(p), 0)
        # on the "needs you" list it is a plain link: nothing to expand or answer in place
        p.goto(self.base + '/needs')
        row = p.locator('[data-prompt-id="%s"]' % pid)
        self.assertEqual(row.locator('[data-expand]').count(), 0)
        self.assertEqual(row.locator('a.fp-needs-link').get_attribute('href'), '/prompts/' + pid)
        zh = self.page(390, 844, lang='zh'); zh.goto(self.base + '/prompts/' + pid)
        expect(zh.locator('.pr-note')).to_contain_text('去 Antigravity 里批准或提修改')
        self.assertEqual(zh.locator('[data-act]').count(), 0)
        self.assertLessEqual(self.overflow_x(zh), 0)

    def test_permission_page_explains_and_shows_the_command(self):
        pid = self.add_permission()
        p = self.page(1440, 900, lang='zh'); p.goto(self.base + '/prompts/' + pid)
        sentence = p.locator('.pr-sum')
        self.assertTrue(sentence.is_visible()); self.assertIn('推送', sentence.inner_text())
        self.assertEqual(p.locator('.pr-steps li').count(), 2)
        # what is allowed is the command, not the reading of it: it shows without a click, below the plain sentence
        self.assertTrue(p.locator('.pr-raw pre').is_visible())
        self.assertGreater(p.locator('.pr-raw').bounding_box()['y'], sentence.bounding_box()['y'])
        self.assertIn('对外可见', p.locator('.pr-risks').inner_text())
        self.assertIn('Send my work', p.locator('.pr-desc').inner_text())
        self.assertIn('git push origin main', p.locator('.pr-raw pre').inner_text())
        p.locator('.pr-raw summary').click()
        self.assertFalse(p.locator('.pr-raw pre').is_visible())
        # the title everywhere else is the same sentence
        self.assertIn('push commits to the remote', next(x['title'] for x in json.loads(self.get('/api/prompts')[2])['prompts'] if x['id'] == pid))

    def test_high_risk_has_a_label_and_icon_not_only_colour(self):
        pid = self.add_permission('rm -rf node_modules', payload={'toolName': 'Bash', 'description': '', 'input': 'rm -rf node_modules', 'suggestions': []})
        p = self.page(1440, 900); p.goto(self.base + '/prompts/' + pid)
        high = p.locator('.pr-risks li.is-high')
        self.assertEqual(high.count(), 1)
        self.assertEqual(high.locator('svg').count(), 1); self.assertEqual(high.locator('b').inner_text(), 'High risk')

    def test_remote_permission_points_to_claude_app(self):
        pid = self.add_permission(appOnly=True, remote=self.REMOTE)
        p = self.page(1440, 900); p.goto(self.base + '/prompts/' + pid)
        link = p.locator('a[href="https://claude.ai/code/%s"]' % self.REMOTE)
        self.assertEqual(link.count(), 1); self.assertEqual(link.get_attribute('rel'), 'noopener')
        self.assertEqual(p.locator('[data-act=allow], [data-act=deny], [data-act=always]').count(), 0)
        self.assertEqual(p.locator('a[href="/settings?section=sessions#s-premote"]').count(), 1)
        self.assertIn('Claude app', p.locator('.pr-note.pr-app').inner_text())
        self.assertIn('push', p.locator('.pr-sum').inner_text().lower())

    def test_remote_value_that_is_not_a_session_id_is_dropped(self):
        pid = self.add_permission(appOnly=True, remote='session_../../x')
        items = json.loads((self.home / 'state/prompts.json').read_text())['items']
        self.assertNotIn('remote', next(x for x in items if x['id'] == pid))
        p = self.page(1440, 900); p.goto(self.base + '/prompts/' + pid)
        self.assertEqual(p.locator('a[href^="https://claude.ai/"]').count(), 0)

    def test_remote_here_mode_says_app_cannot_see_it(self):
        pid = self.add_permission(both=True, remote=self.REMOTE)
        p = self.page(1440, 900, lang='zh'); p.goto(self.base + '/prompts/' + pid)
        self.assertEqual(p.locator('[data-act=allow]').count(), 1)
        note = p.locator('.pr-remote-note')
        self.assertIn('Claude App 里看不到', note.inner_text())
        self.assertEqual(note.locator('a[href="/settings?section=sessions#s-premote"]').count(), 1)
        plain = self.add_permission(both=True)
        p.goto(self.base + '/prompts/' + plain)
        self.assertEqual(p.locator('.pr-remote-note').count(), 0)

    def test_one_question_sets_where_every_agent_asks(self):
        config = self.home / 'config.json'; before = config.read_text()
        self.addCleanup(lambda: config.write_text(before))
        (self.tmp / 'codex').mkdir(exist_ok=True)      # Codex's own fields show only where Codex is; other tests happen to leave this folder
        prompts = lambda: json.loads(config.read_text()).get('prompts', {})
        def until(check):
            for _ in range(80):
                if check(): return
                time.sleep(0.1)
            self.fail(json.dumps(prompts()))
        self.post('/api/settings', {'prompts': {'enabled': True, 'mode': 'parallel', 'remote': 'app', 'codexMode': 'parallel'}})
        p = self.page(1440, 900); p.goto(self.base + '/settings?section=sessions')
        where = p.locator('#s-pwhere'); self.assertEqual(where.input_value(), 'both')
        expect(p.locator('#s-pmode')).to_be_hidden()                                  # the details are folded
        where.select_option('here')
        until(lambda: prompts().get('mode') == 'hold' and prompts().get('codexMode') == 'hold' and prompts().get('remote') == 'here')
        where.select_option('app'); until(lambda: prompts().get('enabled') is False)
        p.reload(); self.assertEqual(p.locator('#s-pwhere').input_value(), 'app')
        p.locator('#s-pwhere').select_option('both')
        until(lambda: prompts().get('enabled') is True and prompts().get('mode') == 'parallel' and prompts().get('codexMode') == 'parallel' and prompts().get('remote') == 'app')
        p.locator('#s-padvanced > summary').click(); p.locator('#s-pcodex').select_option('app')
        self.assertEqual(p.locator('#s-pwhere').input_value(), 'custom')               # one agent differs: said on top, too
        until(lambda: prompts().get('codexMode') == 'app')
        p.reload(); self.assertEqual(p.locator('#s-pwhere').input_value(), 'custom')

    def test_the_setup_strip_names_what_is_missing(self):
        p = self.page(1440, 900, onboarding=True); state = {'agents': [], 'channels': [], 'complete': False, 'ready': False, 'missing': ['connecting Claude Code', 'phone reminders']}
        p.route('**/api/onboarding', lambda r: r.fulfill(json=state)); p.goto(self.base + '/')
        expect(p.locator('#finish-setup')).to_contain_text('Not set up yet: connecting Claude Code, phone reminders')
        state.update(ready=True, missing=[]); p.reload(); p.wait_for_timeout(500)       # another agent may still be unconnected: Settings has it
        expect(p.locator('#finish-setup')).to_be_hidden()

    def test_a_project_that_uses_the_workflow_tools_keeps_them_in_its_menus(self):
        config = self.home / 'config.json'; before = config.read_text()
        self.addCleanup(lambda: config.write_text(before))
        p = self.page(1440, 900); p.goto(self.base + self.DOC); self.assertEqual(p.locator('#doc-more a[href*="/workflow/"]').count(), 0)
        config.write_text(json.dumps({**json.loads(before), 'workflowTools': True}))
        p.goto(self.base + self.DOC); p.locator('.fp-doc-tools [data-tool=more]').click()
        for name in ('Acceptance checklist', 'Create a handoff card'): expect(p.locator('#doc-more').get_by_role('link', name=name)).to_be_visible()

    def test_settings_remote_mode_persists(self):
        self.addCleanup(lambda: self.post('/api/settings', {'prompts': {'remote': 'app'}}))
        p = self.page(1440, 900); p.goto(self.base + '/settings?section=sessions#s-premote')
        select = p.locator('#s-premote')
        self.assertTrue(select.is_visible()); self.assertEqual(select.input_value(), 'app')
        self.assertEqual(select.locator('option').all_text_contents(), ['Ask in the Claude app; just remind me here', 'Ask here; the Claude app will not show them'])
        select.select_option('here')
        for _ in range(50):
            if json.loads((self.home / 'config.json').read_text()).get('prompts', {}).get('remote') == 'here': break
            time.sleep(0.1)
        self.assertEqual(json.loads((self.home / 'config.json').read_text())['prompts']['remote'], 'here')
        p.reload()
        self.assertEqual(p.locator('#s-premote').input_value(), 'here')
        self.post('/api/settings', {'prompts': {'remote': 'nonsense'}})
        self.assertEqual(json.loads((self.home / 'config.json').read_text())['prompts']['remote'], 'app')

    def test_settings_antigravity_group_saves_and_persists(self):
        default = {'ask': 'parallel', 'permissions': 'parallel', 'idleMinutes': 5}
        self.addCleanup(lambda: self.post('/api/settings', {'prompts': {'antigravity': default}}))
        agy = lambda: json.loads((self.home / 'config.json').read_text()).get('prompts', {}).get('antigravity')
        (self.tmp / 'antigravity-data').mkdir(exist_ok=True)   # the group shows only when Antigravity is found on this computer
        p = self.page(1440, 900); p.goto(self.base + '/settings?section=sessions#s-agy')
        ask, perm, idle = p.locator('#s-pagyask'), p.locator('#s-pagyperm'), p.locator('#s-pagyidle')
        self.assertTrue(ask.is_visible())
        self.assertEqual([ask.input_value(), perm.input_value(), idle.input_value()], ['parallel', 'parallel', '5'])
        self.assertEqual(perm.locator('option').all_text_contents(), ['Ask in Antigravity and here at the same time', 'Only in Antigravity', 'Ask in Antigravity, and here too when I am away from this Mac'])
        ask.select_option('web'); perm.select_option('away'); idle.select_option('10')
        want = {'ask': 'web', 'permissions': 'away', 'idleMinutes': 10}
        for _ in range(80):
            if agy() == want: break
            time.sleep(0.1)
        self.assertEqual(agy(), want)
        p.reload()
        self.assertEqual([p.locator('#s-pagyask').input_value(), p.locator('#s-pagyperm').input_value(), p.locator('#s-pagyidle').input_value()], ['web', 'away', '10'])
        # an unknown value goes back to its default; the other two stay
        self.post('/api/settings', {'prompts': {'antigravity': {'ask': 'nonsense'}}})
        self.assertEqual(agy(), {'ask': 'parallel', 'permissions': 'away', 'idleMinutes': 10})

    def test_settings_antigravity_group_says_why_the_interface_is_unavailable(self):
        # An install of its own whose Antigravity data folder never exists: its watcher never writes the state file, so only this test
        # does. (The shared install gets that folder from other tests' fixtures; its watcher could then write the state file between
        # this test's write and the page load, which made the test flaky.) The group still says why, above its fields.
        inst = self.make_install('agy-reason')
        self.addCleanup(lambda: self.stop_install(inst))
        self.start_server(inst)
        base, home = inst['base'], inst['home']
        self.assertFalse((inst['tmp'] / 'antigravity-data').exists())
        state = home / 'state' / 'antigravity-rpc.json'
        self.assertFalse(state.exists())
        # no agent was ever found on this computer: none of their settings show, the common ones stay
        p = self.page(1440, 900); p.goto(base + '/settings?section=sessions')
        expect(p.locator('#s-pwhere')).to_be_visible(); p.locator('#s-padvanced > summary').click()
        expect(p.locator('[name=promptsOn]')).to_be_visible()
        for field in ('#s-pmode', '#s-premote', '#s-pcodex', '#s-agy'): expect(p.locator(field)).to_be_hidden()
        # Antigravity was connected here, though its folder is not where the server looks: its settings stay within reach
        (home / 'state/integrations.json').write_text(json.dumps({'antigravity': {}}))
        p = self.page(1440, 900); p.goto(base + '/settings?section=sessions#s-agy')
        expect(p.locator('#s-pmode')).to_be_hidden()
        reason = p.locator('#s-agy [data-agy-reason]')
        expect(reason).to_be_visible()
        self.assertIn('Antigravity is not running', reason.inner_text())
        self.assertIn('Until it can, approvals stay in Antigravity.', reason.inner_text())
        self.assertLess(reason.bounding_box()['y'], p.locator('#s-pagyask').bounding_box()['y'])
        # the text follows the modes chosen, at once (no reload). Only "Only in Antigravity" with an explicit question mode does not
        # depend on the interface; "at the same time" and "away" do (ruling P36: away holds approvals here only while it cannot reach it)
        # (inner_text: what is shown; the other sentences stay in the page, hidden)
        AWAY = 'Until it can, command and file-edit approvals are held here while you are away from this Mac.'
        NONE = 'The modes you chose below do not depend on it.'
        def shown(want, *gone):
            for _ in range(30):
                text = reason.inner_text()
                if want in text and not any(g in text for g in gone): return text
                time.sleep(0.1)
            self.fail('not updated in place: ' + reason.inner_text())
        # every mode change below is one queued save (they go out one after another): count them, to reload only once all are done
        saves = {'sent': 0, 'done': 0}
        is_save = lambda r: r.method == 'POST' and r.url.endswith('/api/settings')
        def count(key):
            return lambda r: saves.__setitem__(key, saves[key] + 1) if is_save(r) else None
        p.on('request', count('sent')); p.on('requestfinished', count('done')); p.on('requestfailed', count('done'))
        p.locator('#s-pagyask').select_option('web')
        self.assertIn('Until it can, approvals stay in Antigravity.', shown('approvals stay', 'questions are asked here'))
        p.locator('#s-pagyperm').select_option('away')
        shown(AWAY, NONE, 'approvals stay', 'questions are asked here')
        p.locator('#s-pagyperm').select_option('app')
        self.assertNotIn('Until it can', shown(NONE, 'Until it can'))
        p.locator('#s-pagyask').select_option('parallel')
        shown('Until it can, questions are asked here', NONE, AWAY)
        # and after a reload it is the same as the saved modes: wait until the save queue is empty (all six changes answered;
        # p.wait_for_timeout lets the page events through), then check both saved fields
        p.locator('#s-pagyperm').select_option('away')
        p.locator('#s-pagyask').select_option('web')
        for _ in range(150):
            if saves['sent'] >= 6 and saves['done'] == saves['sent']: break
            p.wait_for_timeout(100)
        self.assertEqual(saves['done'], saves['sent'])
        self.assertGreaterEqual(saves['sent'], 6)
        p.wait_for_timeout(300)
        self.assertEqual(saves['done'], saves['sent'], 'no save left in the queue')
        saved = json.loads((home / 'config.json').read_text()).get('prompts', {}).get('antigravity', {})
        self.assertEqual((saved.get('ask'), saved.get('permissions')), ('web', 'away'))
        p.reload()
        self.assertIn(AWAY, p.locator('#s-agy [data-agy-reason]').inner_text())
        self.assertNotIn(NONE, p.locator('#s-agy [data-agy-reason]').inner_text())
        self.assertNotIn('Until it can, approvals stay', p.locator('#s-agy [data-agy-reason]').inner_text())
        self.assertNotIn('Until it can, questions', p.locator('#s-agy [data-agy-reason]').inner_text())
        # a failed check names its reason; while the interface answers there is no such line
        state.parent.mkdir(parents=True, exist_ok=True)
        state.write_text(json.dumps({'ok': False, 'at': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime()), 'reason': 'http_500'}))
        p.reload()
        self.assertIn('HTTP status 500', p.locator('#s-agy [data-agy-reason]').inner_text())
        state.write_text(json.dumps({'ok': True, 'at': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime()), 'version': '9.9.9'}))
        p.reload()
        self.assertEqual(p.locator('#s-agy [data-agy-reason]').count(), 0)

    def test_antigravity_page_drawn_while_sending_reaches_dismiss_without_its_event_stream(self):
        # A fake Antigravity interface (synthetic ids and text) in its own install: a mirrored question, a web answer whose send is
        # held, the conversation missing meanwhile. The page is drawn while the send is open ("being sent", no Dismiss) and its
        # event stream never connects; the send then fails. The page must check back by itself and show Dismiss.
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        cid, tid = '5b7c2d1e-8f4a-4c3b-9e2d-1a0f6e5d4c3b', '2c4e6a8b-1d3f-4a5c-8e7b-9d0c1b2a3f4e'
        step = {'stepIndex': 2, 'step': {'type': 'CORTEX_STEP_TYPE_ASK_QUESTION', 'status': 'CORTEX_STEP_STATUS_WAITING',
                'metadata': {'toolCall': {'name': 'ask_question'}, 'sourceTrajectoryStepInfo': {'trajectoryId': tid, 'stepIndex': 2, 'cascadeId': cid}},
                'requestedInteraction': {'askQuestion': {'questions': [{'question': 'Pick a colour', 'options': [{'id': '1', 'text': 'Red'}, {'id': '2', 'text': 'Blue'}]}]}}}}
        fake = {'convs': {cid: [step]}, 'sends': 0, 'release': threading.Event()}

        class Ls(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_POST(self):
                self.rfile.read(int(self.headers.get('Content-Length') or 0))
                if self.path.endswith('/GetAllCascadeTrajectories'):
                    out = {'trajectorySummaries': {k: {'summary': 'demo', 'stepCount': 3, 'trajectoryId': tid, 'status': 'CASCADE_RUN_STATUS_RUNNING',
                           'lastModifiedTime': '2026-01-01T00:00:00Z', **({'waitingSteps': w} if w else {})} for k, w in fake['convs'].items()}}
                    body, code = json.dumps(out).encode(), 200
                elif self.path.endswith('/HandleCascadeUserInteraction'):
                    fake['sends'] += 1
                    fake['release'].wait(10)
                    body, code = b'nope', 500  # the send fails
                else:
                    body, code = b'{}', 404
                try:
                    self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
                except OSError: pass

        ls = ThreadingHTTPServer(('127.0.0.1', 0), Ls)
        threading.Thread(target=ls.serve_forever, daemon=True).start()
        inst = self.make_install('agy-send')
        self.addCleanup(lambda: self.stop_install(inst))
        self.addCleanup(lambda: (fake['release'].set(), ls.shutdown(), ls.server_close()))
        (inst['tmp'] / 'antigravity-data' / 'daemon').mkdir(parents=True)
        (inst['tmp'] / 'antigravity-data' / 'daemon' / 'hub_1.json').write_text(json.dumps({'pid': os.getpid(), 'httpPort': ls.server_address[1], 'lsVersion': '9.9.9', 'csrfToken': 'FAKE-TOKEN-ui-round2'}))
        (inst['home'] / 'state' / 'agents').mkdir(parents=True)
        (inst['home'] / 'state' / 'agents' / (cid + '.json')).write_text(json.dumps({'agent': 'antigravity', 'state': 'busy', 'at': '2026-01-01T00:00:00Z'}))
        self.start_server(inst)
        prompts = lambda: [x for x in json.loads((inst['home'] / 'state' / 'prompts.json').read_text()).get('items', []) if x.get('tool') == 'antigravity'] if (inst['home'] / 'state' / 'prompts.json').exists() else []
        def wait(fn, what, secs=8):
            for _ in range(int(secs * 10)):
                v = fn()
                if v: return v
                time.sleep(0.1)
            self.fail('timed out waiting for ' + what)
        pid = wait(lambda: prompts() and prompts()[0]['id'], 'the mirrored question')
        def answer():
            req = urllib.request.Request(inst['base'] + '/api/prompts/' + pid + '/answer', data=json.dumps({'answers': {'Pick a colour': 'Blue'}}).encode(),
                                         headers={'Content-Type': 'application/json', 'X-Mydash': '1', 'Origin': inst['base']})
            try: urllib.request.urlopen(req, timeout=15).close()
            except urllib.error.HTTPError as e: e.close()
        threading.Thread(target=answer, daemon=True).start()
        wait(lambda: fake['sends'] == 1, 'the held send', 5)
        fake['convs'] = {}  # a good, empty list while the send is open
        wait(lambda: prompts()[0]['native'].get('availability') == 'missing', 'missing during the send', 3)
        p = self.page(1440, 900)
        p.route('**/events', lambda route: route.abort())  # the event stream never connects
        p.goto(inst['base'] + '/prompts/' + pid)
        expect(p.locator('.pr-note')).to_contain_text('This answer is being sent to Antigravity')
        self.assertEqual(p.locator('[data-act="dismiss"]').count(), 0)
        self.assertEqual(prompts()[0]['nativeDelivery']['state'], 'dispatching')
        fake['release'].set()  # the send fails now
        wait(lambda: prompts()[0]['nativeDelivery']['state'] == 'uncertain', 'the failed send', 5)
        expect(p.locator('[data-act="dismiss"]')).to_be_visible(timeout=8000)
        expect(p.locator('.pr-note')).to_contain_text('The earlier answer may not have arrived; check it in Antigravity.')
        self.assertEqual(p.locator('[data-act="answer"]').count(), 0)
        self.assertEqual(fake['sends'], 1)

    def test_description_markup_is_text_and_cannot_hide_the_risk(self):
        evil = '<style>.pr-explain,.pr-raw{display:none}</style><img src=x onerror="window.__pwned=1"><a href="https://evil.example">Allow</a>Just listing files'
        pid = self.add_permission('rm -rf ~/work', payload={'toolName': 'Bash', 'description': evil, 'input': 'rm -rf ~/work', 'suggestions': []})
        p = self.page(1440, 900); p.goto(self.base + '/prompts/' + pid)
        self.assertEqual(p.locator('.pr-desc img, .pr-desc a, .pr-desc style').count(), 0)
        self.assertIn('<style>', p.locator('.pr-desc').inner_text())
        self.assertTrue(p.locator('.pr-sum').is_visible()); self.assertTrue(p.locator('.pr-risks li.is-high').is_visible())
        self.assertTrue(p.locator('.pr-raw summary').is_visible())
        self.assertIsNone(p.evaluate('window.__pwned'))
        self.assertEqual(p.locator('a[href^="https://evil.example"]').count(), 0)
        # the same prompt on the "needs you" list: its title is escaped there too
        p.goto(self.base + '/needs'); self.assertEqual(p.locator('img[src="x"]').count(), 0)

    def test_remote_here_note_link_is_tappable_on_a_phone(self):
        pid = self.add_permission(both=True, remote=self.REMOTE)
        p = self.page(390, 844); p.goto(self.base + '/prompts/' + pid)
        box = p.locator('.pr-remote-note a').bounding_box()
        self.assertGreaterEqual(box['height'], 40); self.assertLessEqual(self.overflow_x(p), 0)
        self.assertLessEqual(box['x'] + box['width'], 391)

    def test_permission_page_fits_a_phone(self):
        long_cmd = 'cd /Users/x/proj && git add -A && git commit -m "a very long message that keeps going and going" && git push --force origin some-very-long-branch-name-here && rm -rf /tmp/some/really/long/path/that/never/ends/node_modules'
        ids = [self.add_permission(long_cmd), self.add_permission(long_cmd, both=True, remote=self.REMOTE), self.add_permission(long_cmd, appOnly=True, remote=self.REMOTE)]
        p = self.page(390, 844)
        for pid in ids:
            p.goto(self.base + '/prompts/' + pid)
            self.assertLessEqual(self.overflow_x(p), 0)
            for sel in ['.pr-sum', '.pr-risks', '.pr-acts']:
                box = p.locator(sel).first.bounding_box()
                self.assertIsNotNone(box); self.assertLessEqual(box['x'] + box['width'], 391)

    # ---------- Task 13: contrast and the brand orange (docs/design/round-2.md 8) ----------
    def aa_failures(self, p):
        """Contrast failures once the page has settled: load finished, fonts ready, no running transition or animation."""
        p.wait_for_load_state('load')
        p.wait_for_function("document.fonts.status === 'loaded' && document.getAnimations().every(a => a.playState !== 'running')", timeout=10000)
        return p.evaluate(self.AA_JS)

    AA_JS = """() => {
      // color-mix() computes to color(srgb r g b) with channels 0..1 (the agent names in the needs rows and the sessions list)
      const rgb = c => { const m = /^color\\(srgb\\s+([^)]*)\\)/.exec(c); return m ? m[1].split(/[\\s/]+/).filter(Boolean).map(Number).map((v, i) => (i < 3 ? v * 255 : v)) : (c.match(/[\\d.]+/g) || []).map(Number); };
      const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
      // the colour under an element: the nearest ancestor background that is not (mostly) transparent, composited over the page ground
      const bg = e => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length >= 3 && (c.length < 4 || c[3] > .5)) return c; } return rgb(getComputedStyle(document.documentElement).backgroundColor).length >= 3 ? rgb(getComputedStyle(document.body).backgroundColor) : [255, 255, 255]; };
      const bad = [];
      for (const e of document.querySelectorAll('body *')) {
        if (!e.checkVisibility?.() || ![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        if (e.closest('[disabled], [aria-disabled=true], .fp-vh, svg, script, style, dialog:not([open])')) continue;
        const s = getComputedStyle(e); if (s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
        const a = lum(rgb(s.color)), b = lum(bg(e));
        const r = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        if (r < 4.5) bad.push(`${e.tagName}.${e.className} in ${e.closest("[class]:not(em)")?.className} ${r.toFixed(2)} "${e.textContent.trim().slice(0, 30)}"`);
      }
      return bad.slice(0, 10);
    }"""

    def seed_ended_prompts(self, project='alpha'):
        """One prompt for every status the Done list can show a pill for (answered, terminal, released, cancelled), so the contrast
        check does not depend on which prompts earlier tests happened to leave behind. Returns the project's Done route."""
        ask = lambda: self.post('/api/prompts', {'tool': 'claude', 'kind': 'question', 'project': project, 'cwd': '/tmp/fp-proj',
                                                  'payload': {'questions': [{'question': 'Which route?', 'options': ['A', 'B']}]}})['id']
        answered, terminal, released, cancelled = ask(), ask(), ask(), ask()
        self.post(f'/api/prompts/{answered}/answer', {'answers': {'Which route?': 'A'}})
        self.post_raw(f'/api/prompts/{terminal}/cancel', {'reason': 'terminal'})
        self.post_raw(f'/api/prompts/{released}/release', {})
        self.post_raw(f'/api/prompts/{cancelled}/cancel', {})
        for pid, status in ((answered, 'answered'), (terminal, 'terminal'), (released, 'released'), (cancelled, 'cancelled')):
            self.assertEqual(self.prompt_status(pid), status)
        return f'/p/{project}?view=done'

    def test_rendered_text_meets_aa(self):
        ended = self.seed_ended_prompts()
        for theme in ('light', 'dark'):
            for w, h in ((1440, 900), (390, 844)):
                p = self.page(w, h, theme=theme)
                for route in ('/', '/p/alpha', ended, '/?view=done', self.DOC, '/needs', '/sessions', '/settings', '/p/test/approval-item'):
                    p.goto(self.base + route)
                    self.assertEqual(self.aa_failures(p), [], f'{theme} {w} {route}')

    def test_rendered_text_meets_aa_in_dialogs_and_review_page(self):
        # the first-run "Finish setup" strip and its dialog, and the comment review page: both themes, both widths
        made = self.comment_review('zeta', 'review-aa-doc')
        for theme in ('light', 'dark'):
            for w, h in ((1440, 900), (390, 844)):
                p = self.page(w, h, theme=theme, onboarding=True); p.goto(self.base + '/')
                self.assertEqual(self.aa_failures(p), [], f'{theme} {w} onboarding entry')
                p.get_by_role('button', name='Finish setup').click(); p.get_by_role('dialog', name='Finish setup').wait_for()
                self.assertEqual(self.aa_failures(p), [], f'{theme} {w} onboarding dialog')
                p = self.page(w, h, theme=theme); p.goto(self.base + made['href'])
                self.assertEqual(self.aa_failures(p), [], f'{theme} {w} comment review')

    def test_orange_only_marks_unread_needs_and_primary(self):
        # brand orange (the dot, the block, the text and the pressed shade) on home, the project page, /needs, a document, sessions, settings, an approval and a to-do, in both themes
        allowed = '.fp-unread-dot, .fp-badge, .fp-wait-n, .fp-needs-n, .fp-btn--primary, .fp-needs-go:not(.fp-needs-go--quiet), .fp-dot--signal, :focus-visible'
        orange = {'light': ['rgb(238, 90, 36)', 'rgb(194, 65, 12)', 'rgb(180, 64, 15)', 'rgb(173, 58, 11)'], 'dark': ['rgb(255, 106, 51)', 'rgb(204, 71, 24)', 'rgb(255, 156, 115)', 'rgb(190, 65, 21)']}
        for theme in ('light', 'dark'):
            for route in ('/', '/p/test', '/needs', self.DOC, '/sessions', '/settings', '/p/test/approval-item', '/p/test/todo-one'):
                p = self.page(1440, 900, theme=theme); p.goto(self.base + route)
                hits = p.evaluate("""([allowed, orange]) => [...document.querySelectorAll('body *')].filter(e => {
                    if (!e.checkVisibility?.()) return false;
                    const s = getComputedStyle(e); return [s.color, s.backgroundColor, s.borderTopColor].some(c => orange.includes(c));
                  }).filter(e => !e.closest(allowed)).map(e => e.tagName + '.' + e.className)""", [allowed, orange[theme]])
                self.assertEqual(hits, [], f'{theme} {route}')


    # ---------- phone fix: the on-screen keyboard never covers the field being typed in (static/keyboard.js) ----------
    KB = 380   # an iPhone keyboard with its suggestion bar

    def kb_up(self, p, height=KB, top=0):
        """iPhone: the visual viewport shrinks and the layout viewport stays put, so the page is told by visualViewport.resize only."""
        p.evaluate("""([h, top]) => { const vv = visualViewport, full = innerHeight;
          Object.defineProperty(vv, 'height', { configurable: true, get: () => full - h - top });
          Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => top });
          vv.dispatchEvent(new Event('resize')); }""", [height, top])
        p.wait_for_timeout(200)

    def kb_down(self, p):
        p.evaluate("() => { delete visualViewport.height; delete visualViewport.offsetTop; visualViewport.dispatchEvent(new Event('resize')); }")
        p.wait_for_timeout(200)

    def above_keyboard(self, p, selector):
        return p.locator(selector).first.evaluate("""e => { const r = e.getBoundingClientRect(), vv = visualViewport;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - Math.min(10, r.height / 2));
          return { top: r.top, bottom: r.bottom, vtop: vv.offsetTop, vbottom: vv.offsetTop + vv.height, hit: Boolean(hit && (hit === e || e.contains(hit))) }; }""")

    def assert_above_keyboard(self, p, selector, what):
        r = self.above_keyboard(p, selector)
        self.assertLessEqual(r['bottom'], r['vbottom'], (what, 'the bottom edge is under the keyboard', r))
        self.assertGreaterEqual(r['top'], r['vtop'], (what, 'the top edge is off the screen', r))
        self.assertTrue(r['hit'], (what, 'something covers it', r))

    def place_low(self, p, selector):
        """Scroll so the field sits near the bottom of the screen, where an iPhone keyboard would land on it; returns its bottom edge."""
        p.evaluate("sel => { const r = document.querySelector(sel).getBoundingClientRect(); scrollBy(0, r.bottom - (innerHeight - 100)); }", selector)
        bottom = p.locator(selector).first.evaluate('e => e.getBoundingClientRect().bottom')
        self.assertGreater(bottom, 844 - self.KB, 'the field starts where the keyboard will be')
        return bottom

    def long_item(self, slug, text, kind):
        self.publish(slug, text, kind, 'kbtest')
        self.addCleanup(lambda: self.cli('rm', 'kbtest/' + slug))
        return '/p/kbtest/' + slug

    def test_keyboard_keeps_the_comment_composer_visible(self):
        for how in ('sheet', 'selection'):
            p = self.page(390, 844); p.goto(self.base + self.DOC)
            if how == 'sheet':
                p.locator('.fp-doc-bar [data-sheet=comments]').click()
                p.locator('[data-sheet-add-comment]').click()
            else:
                p.evaluate("""() => { const t = document.querySelector('.fp-doc-main .prose p').firstChild, r = document.createRange();
                  r.setStart(t, 0); r.setEnd(t, 40); getSelection().removeAllRanges(); getSelection().addRange(r); }""")
                p.locator('.fp-sel-tools [data-sel=comment]').click()
            ta = p.locator('dialog.md-dlg .cm-text'); expect(ta).to_be_visible(); ta.focus()
            dlg = p.locator('dialog.md-dlg'); before = dlg.bounding_box()
            self.kb_up(p)
            self.assert_above_keyboard(p, 'dialog.md-dlg .cm-text', how)
            self.assert_above_keyboard(p, 'dialog.md-dlg .ap-confirm', how + ' save button')   # the buttons under the field come up with it
            self.assertGreaterEqual(dlg.bounding_box()['y'], 0)
            self.kb_down(p)
            self.assertAlmostEqual(dlg.bounding_box()['y'], before['y'], delta=1, msg=how + ': back in place when the keyboard closes')
            self.assertEqual(p.evaluate("document.documentElement.classList.contains('fp-kb-open')"), False)

    def test_keyboard_keeps_the_todo_ask_box_visible(self):
        route = self.long_item('kb-todo', '# Long to-do\n\n' + '\n'.join('- [ ] Step %d of the work, in plain words' % i for i in range(1, 31)), 'todo')
        p = self.page(390, 844); p.goto(self.base + route)
        p.locator('.ask-btn').last.scroll_into_view_if_needed(); p.locator('.ask-btn').last.tap()
        ta = p.locator('.ask-new .ask-text'); expect(ta).to_be_visible()
        self.place_low(p, '.ask-new .ask-text'); ta.focus()
        self.kb_up(p)
        self.assert_above_keyboard(p, '.ask-new .ask-text', 'to-do ask box')
        self.assert_above_keyboard(p, '.ask-new .ask-send', 'to-do ask box send button')

    def test_keyboard_keeps_approval_text_fields_visible(self):
        questions = [{'id': 'go', 'label': 'Ship it?', 'type': 'choice', 'options': ['Yes', 'No'], 'required': True},
                     {'id': 'notes', 'label': 'Anything to add?', 'type': 'text', 'required': False},
                     {'id': 'name', 'label': 'Who signs?', 'type': 'line', 'required': False}]
        text = '# Long approval\n\n' + '\n\n'.join('Paragraph %d. ' % i + 'Some context for the decision. ' * 12 for i in range(8)) + '\n\n```approval\n' + json.dumps({'questions': questions}) + '\n```'
        route = self.long_item('kb-approval', text, 'approval')
        for sel in ('textarea[name=notes]', 'input[name=name]'):
            p = self.page(390, 844); p.goto(self.base + route)
            self.place_low(p, '.ap-q ' + sel); p.locator('.ap-q ' + sel).focus()
            self.kb_up(p)
            self.assert_above_keyboard(p, '.ap-q ' + sel, 'approval ' + sel)
            self.kb_down(p)

    def test_keyboard_keeps_question_fields_clear_of_the_action_bar(self):
        # the question page: the field and the bar that sits on the keyboard, one above the other
        body = {'tool': 'cli', 'kind': 'question', 'project': 'alpha',
                'payload': {'questions': [{'question': 'Which of these routes?', 'options': ['Route ' + str(i) for i in range(12)]}]}}
        pid = self.post('/api/prompts', body)['id']
        self.addCleanup(lambda: self.post('/api/prompts/' + pid + '/cancel', {}))
        p = self.page(390, 844); p.goto(self.base + '/prompts/' + pid)
        self.place_low(p, '.pr-q .ap-other-text'); p.locator('.pr-q .ap-other-text').focus()
        self.kb_up(p)
        field = self.above_keyboard(p, '.pr-q .ap-other-text'); bar = self.above_keyboard(p, '.pr-acts')
        self.assertLessEqual(field['bottom'], bar['top'] + 1, ('the field is above the action bar', field, bar))
        self.assertLessEqual(bar['bottom'], bar['vbottom'] + 1)

    def test_keyboard_keeps_the_rename_field_visible(self):
        p = self.page(390, 844); p.goto(self.base + '/p/alpha')
        p.locator('.fp-phonebar [aria-controls=proj-menu]').click(); p.locator('#proj-menu .rename').click()
        field = p.locator('.rename-form input'); expect(field).to_be_focused()
        self.kb_up(p)
        self.assert_above_keyboard(p, '.rename-form input', 'rename')
        self.assert_above_keyboard(p, '.rename-form .rename-save', 'rename save')

    def test_keyboard_keeps_onboarding_fields_visible(self):
        p = self.page(390, 844, onboarding=True); p.goto(self.base + '/')
        p.get_by_role('button', name='Finish setup').click()
        dlg = p.get_by_role('dialog', name='Finish setup'); expect(dlg).to_be_visible()
        dlg.get_by_role('button', name='Let my agent help').click()
        field = dlg.locator('textarea[data-onboard-message]'); expect(field).to_be_visible()
        field.scroll_into_view_if_needed(); field.focus()
        before = p.locator('dialog.onboarding-dialog').bounding_box()
        self.kb_up(p)
        self.assert_above_keyboard(p, 'dialog.onboarding-dialog textarea[data-onboard-message]', 'onboarding')
        top = p.locator('dialog.onboarding-dialog').bounding_box()['y']
        self.assertGreaterEqual(top, 0, 'the dialog is still on screen')
        self.kb_down(p)
        self.assertAlmostEqual(p.locator('dialog.onboarding-dialog').bounding_box()['y'], before['y'], delta=1)

    def test_keyboard_offset_top_is_respected(self):
        # iOS also scrolls the visual viewport inside the layout viewport (offsetTop > 0): what counts is its bottom edge
        route = self.long_item('kb-todo-top', '# Long to-do\n\n' + '\n'.join('- [ ] Step %d of the work, in plain words' % i for i in range(1, 31)), 'todo')
        p = self.page(390, 844); p.goto(self.base + route)
        p.locator('.ask-btn').last.scroll_into_view_if_needed(); p.locator('.ask-btn').last.tap()
        self.place_low(p, '.ask-new .ask-text'); p.locator('.ask-new .ask-text').focus()
        self.kb_up(p, height=self.KB - 60, top=60)
        self.assert_above_keyboard(p, '.ask-new .ask-text', 'offsetTop 60')


    # ---------- phone fix (R19): the document's bottom bar ends with 项目, which opens the project list in place ----------
    def test_phone_doc_bar_has_four_items_ending_with_projects(self):
        for lang, label in (('en', 'Projects'), ('zh', '项目')):
            for theme in ('light', 'dark'):
                p = self.page(390, 844, theme=theme, lang=lang); p.goto(self.base + self.DOC)
                items = p.locator('.fp-doc-bar > *')
                self.assertEqual(items.evaluate_all("es => es.map(e => e.dataset.sheet || (e.hasAttribute('data-side-open') ? 'projects' : '?'))"), ['toc', 'comments', 'agent', 'projects'], (lang, theme))
                last = p.locator('.fp-doc-bar [data-side-open]')
                self.assertEqual(last.locator('.fp-doc-bar-label').inner_text(), label)
                self.assertEqual(last.locator('svg.ic').count(), 1, 'icon and label like the others')
                bar = p.locator('.fp-doc-bar').bounding_box()
                self.assertLessEqual(bar['y'] + bar['height'], 844)
                for i in range(items.count()):
                    b = items.nth(i).bounding_box()
                    self.assertGreaterEqual(round(b['height']), 40, (lang, i)); self.assertGreaterEqual(b['x'], 0); self.assertLessEqual(b['x'] + b['width'], 390)
                    self.assertLessEqual(items.nth(i).locator('.fp-doc-bar-label:visible').evaluate('e => e.scrollWidth - e.clientWidth'), 0, (lang, theme, i, 'the label fits'))
                self.assertEqual(last.evaluate('e => getComputedStyle(e).textDecorationLine'), 'none')
                self.assertEqual(last.locator('svg.ic').evaluate('e => getComputedStyle(e).color'), p.locator('.fp-doc-bar [data-sheet=toc] svg.ic').evaluate('e => getComputedStyle(e).color'))
                self.assertEqual(p.locator('.fp-tabbar').is_visible(), False)
        self.sessions(False)
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        self.assertEqual(p.locator('.fp-doc-bar > *').evaluate_all("es => es.map(e => e.dataset.sheet || 'projects')"), ['toc', 'comments', 'projects'], 'without sessions there is no ask, the rest keep their order')

    def test_phone_doc_projects_opens_the_list_in_place_and_keeps_the_scroll(self):
        p = self.page(390, 844); p.goto(self.base + self.DOC)
        p.evaluate('scrollTo(0, 300)'); y = p.evaluate('scrollY'); self.assertGreater(y, 100)
        url = p.url; button = p.locator('.fp-doc-bar [data-side-open]')
        button.tap()
        expect(p.locator('#side')).to_be_visible()
        self.assertEqual(p.url, url, 'not a page navigation')
        self.assertEqual(button.get_attribute('aria-expanded'), 'true')
        self.assertEqual(p.locator('#side .side-proj[aria-current=page] .side-name').inner_text(), 'alpha', 'the current project is marked')
        self.assertTrue(p.locator('#side .side-proj.on').count() == 1)
        self.assertEqual(p.locator('#side').get_attribute('aria-modal'), 'true')
        self.assertTrue(p.evaluate("document.querySelector('.col').inert"), 'the document and its keys are inert while the list is open (R7)')
        p.keyboard.press('Escape'); expect(p.locator('#side')).to_be_hidden()
        self.assertEqual(p.evaluate('scrollY'), y, 'back at the same place')
        self.assertEqual(button.get_attribute('aria-expanded'), 'false')
        self.assertFalse(p.evaluate("document.querySelector('.col').inert"))
        self.assertTrue(p.evaluate("document.activeElement === document.querySelector('.fp-doc-bar [data-side-open]')"), 'focus returns to the button')
        button.tap(); expect(p.locator('#side')).to_be_visible()
        p.locator('#side .side-close').tap(); expect(p.locator('#side')).to_be_hidden()
        self.assertEqual(p.evaluate('scrollY'), y)
        # choose another project: it opens that project
        button.tap(); expect(p.locator('#side')).to_be_visible()
        p.locator('#side .side-proj', has_text='beta').first.tap()
        p.wait_for_url(self.base + '/p/beta')

    def test_phone_doc_projects_without_script_goes_to_the_project_list(self):
        p = self.no_js_page(390, 844); p.goto(self.base + self.DOC)
        self.assertEqual(p.locator('.fp-doc-bar [data-side-open]').get_attribute('href'), '/#side')

    # ---------- agent marks: they really paint, their colours come from the right place, and the session rows' text is readable ----------
    @staticmethod
    def png_pixels(data):
        """(width, height, rows of [r, g, b, a]) from a PNG (8-bit, non-interlaced, as Chromium writes it); no imaging library needed."""
        import struct, zlib
        assert data[:8] == b'\x89PNG\r\n\x1a\n'
        pos, idat, w = 8, b'', 0
        while pos < len(data):
            n, kind = struct.unpack('>I4s', data[pos:pos + 8]); chunk = data[pos + 8:pos + 8 + n]; pos += 12 + n
            if kind == b'IHDR': w, h, depth, ctype, _, _, interlace = struct.unpack('>IIBBBBB', chunk); assert depth == 8 and interlace == 0 and ctype in (2, 6)
            elif kind == b'IDAT': idat += chunk
        bpp = 4 if ctype == 6 else 3
        raw, rows, prev = zlib.decompress(idat), [], bytearray(w * bpp)
        for y in range(h):
            f, line = raw[y * (w * bpp + 1)], bytearray(raw[y * (w * bpp + 1) + 1:(y + 1) * (w * bpp + 1)])
            for i in range(len(line)):
                a = line[i - bpp] if i >= bpp else 0; b = prev[i]; c = prev[i - bpp] if i >= bpp else 0
                if f == 1: line[i] = (line[i] + a) & 255
                elif f == 2: line[i] = (line[i] + b) & 255
                elif f == 3: line[i] = (line[i] + (a + b) // 2) & 255
                elif f == 4:
                    pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                    line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
            rows.append([list(line[x * bpp:x * bpp + bpp]) + ([255] if bpp == 3 else []) for x in range(w)]); prev = line
        return w, h, rows

    def test_agent_marks_really_paint_in_both_themes(self):
        # A 96px copy of each mark, drawn through the page's own sprite on a transparent background, so "the gradient is there" is read from pixels
        for theme in ('light', 'dark'):
            p = self.page(1440, 900, theme=theme); p.goto(self.base + '/')
            p.evaluate("""() => { document.querySelector('.app').style.display = 'none'; document.documentElement.style.background = 'transparent'; document.body.style.background = 'transparent';
              const d = document.createElement('div'); d.id = 'mark-probe'; d.style.cssText = 'position:fixed;left:20px;top:20px;display:flex;gap:20px;background:transparent;z-index:99999';
              for (const id of ['claude', 'antigravity', 'chatgpt']) d.insertAdjacentHTML('beforeend', '<svg class="ic i-' + id + '" id="probe-' + id + '" style="width:96px;height:96px;color:#D97757" aria-hidden="true"><use href="#fp_' + id + '"/></svg>');
              document.body.appendChild(d); }""")
            def pixels(name):
                png = p.locator('#probe-' + name).screenshot(omit_background=True)
                return self.png_pixels(png)
            # Antigravity: the legs are blue, the top of the arch carries the rainbow (green/yellow on the left, orange/red on the right), the whole thing is not grey
            w, h, rows = pixels('antigravity')
            solid = lambda y: [(x, px) for x, px in enumerate(rows[y]) if px[3] > 200]
            leg = solid(int(h * .8)); self.assertGreater(len(leg), 4, 'the legs of the arch are painted')
            for x, px in leg: self.assertGreater(px[2], px[0] + 60, 'the legs are blue (%s, %s): %s' % (theme, x, px))
            top = solid(int(h * .2)); self.assertGreater(len(top), 6, 'the top of the arch is painted')
            left, right = top[0][1], top[-1][1]
            self.assertGreater(left[1], left[2] + 20, 'the left of the top is green or yellow, not blue: %s' % left)
            self.assertGreater(right[0], right[2] + 40, 'the right of the top is orange or red, not blue: %s' % right)
            # Claude and Codex follow currentColor (here set to #D97757): the painted pixels are that colour
            for name in ('claude', 'chatgpt'):
                w, h, rows = pixels(name)
                painted = [px for row in rows for px in row if px[3] == 255]
                self.assertGreater(len(painted), w * h * .15, '%s paints' % name)
                self.assertTrue(all(abs(px[0] - 0xD9) < 3 and abs(px[1] - 0x77) < 3 and abs(px[2] - 0x57) < 3 for px in painted[:2000]), '%s takes currentColor' % name)

    def test_agent_marks_stay_visible_on_the_session_chips_in_both_themes(self):
        ids = {'claude': self.fixture('mark-vis-cla001', agent='claude'), 'codex': self.fixture('mark-vis-cdx001', agent='codex'),
               'antigravity': self.fixture('0a1b2c3d-2222-4222-8333-444455556677', agent='antigravity')}
        for theme in ('light', 'dark'):
            p = self.page(1440, 900, theme=theme); p.goto(self.base + '/sessions')
            p.add_style_tag(content='*, *::before, *::after { transition: none !important; } .fp-session-tool { width: 72px !important; height: 72px !important; } .fp-session-tool svg { width: 64px !important; height: 64px !important; }')
            for agent, ident in ids.items():
                chip = p.locator('.fp-session-row[href="/sessions/%s"] .fp-session-tool' % ident)
                expect(chip).to_have_count(1); p.mouse.move(2, 2)
                w, h, rows = self.png_pixels(chip.screenshot())
                bg = rows[4][4][:3]   # inside the chip's corner radius, inside its 1px edge
                marks = [px[:3] for row in rows for px in row if max(abs(px[k] - bg[k]) for k in range(3)) > 90]
                self.assertGreater(len(marks), 200, '%s mark paints on its chip (%s)' % (agent, theme))
                if agent == 'antigravity':
                    # the brand mark keeps its true colours: both the blue and the rainbow cap are there, on a neutral chip
                    blues = [px for px in marks if px[2] > px[0] + 60]; warm = [px for px in marks if px[0] > px[2] + 60]
                    self.assertGreater(len(blues), 200, 'the blue is painted (%s)' % theme); self.assertGreater(len(warm), 20, 'the rainbow cap is painted (%s)' % theme)
                    self.assertLess(max(bg) - min(bg), 12, 'the chip is neutral, not tinted (%s): %s' % (theme, bg))
                    ratios = sorted((self.wcag(px, bg) for px in blues), reverse=True)
                    dominant = ratios[len(ratios) // 4]   # the darker-blue end of the gradient: the best quarter of the blue pixels
                    print('antigravity blue on its chip (%s): darkest dominant %.2f:1, median %.2f:1, lightest %.2f:1' % (theme, dominant, ratios[len(ratios) // 2], ratios[-1]))
                    self.assertGreaterEqual(dominant, 3.0, 'the darkest dominant blue against its chip (%s): %.2f:1' % (theme, dominant))
                else:
                    ratios = sorted(self.wcag(px, bg) for px in marks)
                    self.assertGreaterEqual(ratios[len(ratios) // 2], 3.0, '%s mark against its chip (%s): median %.2f:1' % (agent, theme, ratios[len(ratios) // 2]))

    def test_claude_and_codex_marks_take_their_agent_colour_in_the_list_and_the_filter(self):
        for theme in ('light', 'dark'):
            p = self.page(1440, 900, theme=theme); p.goto(self.base + '/p/alpha')
            want = lambda agent: p.evaluate("""a => { const i = document.createElement('i'); i.style.color = 'var(--fp-tool-' + a + ')'; document.body.appendChild(i); const c = getComputedStyle(i).color; i.remove(); return c; }""", agent)
            for agent in ('claude', 'codex'):
                mark = p.locator('.fp-board-row[data-agent=%s] .fp-col-source > .ic' % agent).first
                self.assertEqual(mark.evaluate('e => getComputedStyle(e).color'), want(agent), 'the list: %s (%s)' % (agent, theme))
            p.locator('.filter-btn').first.click()
            for agent in ('claude', 'codex'):
                self.assertEqual(p.locator('.agent-seg button[data-agent=%s] .ic' % agent).evaluate('e => getComputedStyle(e).color'), want(agent), 'the filter: %s (%s)' % (agent, theme))

    def test_sprite_ids_cannot_collide_with_markdown_headings_and_every_use_resolves(self):
        heads = ['fp-claude', 'fp_claude', 'fp agy mask', 'fp-agy-mask', 'fp_agy_mask', 'fp_sprite', 'fp chatgpt']
        self.publish('sprite-heads', '# Sprite heads\n\n' + '\n\n'.join('## %s\n\nText.' % h for h in heads), 'report', 'alpha')
        for route in ('/p/alpha/sprite-heads', '/', '/sessions', '/needs'):
            p = self.page(1440, 900); p.goto(self.base + route)
            info = p.evaluate("""() => {
                const ids = [...document.querySelectorAll('[id]')].map(e => e.id), seen = new Set(), dup = new Set();
                for (const id of ids) { if (seen.has(id)) dup.add(id); seen.add(id); }
                const missing = [...new Set([...document.querySelectorAll('use')].map(u => u.getAttribute('href')).filter(h => h && h[0] === '#' && !document.getElementById(h.slice(1))))];
                return { dup: [...dup], missing, sprites: document.querySelectorAll('svg.fp-sprite').length };
            }""")
            self.assertEqual(info['dup'], [], '%s: ids are unique' % route)
            self.assertEqual(info['missing'], [], '%s: every <use> finds its symbol' % route)
            self.assertEqual(info['sprites'], 1, '%s: one sprite' % route)

    def test_a_page_without_the_sprite_gets_it_back_after_the_stream_reconnects(self):
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        p.wait_for_function("document.body.dataset.nav === 'sessions'")
        p.wait_for_timeout(500)   # the event stream is open
        p.evaluate("document.getElementById('fp_sprite').remove()")
        self.assertEqual(p.locator('svg.fp-sprite').count(), 0)
        # a stream that reconnects is what a server update looks like to an open tab: the page hears the same event it hears when the stream opens
        p.evaluate("document.dispatchEvent(new CustomEvent('mydash-stream-open'))")
        expect(p.locator('svg.fp-sprite')).to_have_count(1, timeout=20000)
        # the sidebar of a tab from before the sprite (no sprite=1) carries one; the new client asks without it
        old = p.request.get(self.base + '/api/sidebar?current=').text(); new = p.request.get(self.base + '/api/sidebar?sprite=1&current=').text()
        self.assertIn('id="fp_sprite"', old); self.assertNotIn('id="fp_sprite"', new)

    def test_sprite_refetch_is_coalesced_and_the_newest_response_wins(self):
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        p.wait_for_function("document.body.dataset.nav === 'sessions'"); p.wait_for_timeout(500)   # the first stream open has happened
        held = []
        p.route('**/api/sprite', lambda route: held.append(route))
        for _ in range(4): p.evaluate("document.dispatchEvent(new CustomEvent('mydash-stream-open'))")
        for _ in range(50):
            if len(held) == 4: break
            p.wait_for_timeout(100)
        self.assertEqual(len(held), 4, 'one request per reconnect, each replacing the one before')
        # the answers arrive newest first, then the older ones: only the newest may be installed
        for n in (4, 3, 2, 1):
            try: held[n - 1].fulfill(status=200, content_type='text/html', body='<svg class="fp-sprite" id="fp_sprite" width="0" height="0"><symbol id="fp_marker_%d"/></svg>' % n)
            except Exception: pass   # the client aborted the superseded requests
            p.wait_for_timeout(150)
        p.wait_for_timeout(300)
        self.assertEqual(p.locator('svg.fp-sprite').count(), 1, 'exactly one sprite')
        self.assertEqual(p.evaluate("[...document.querySelectorAll('svg.fp-sprite symbol')].map(s => s.id)"), ['fp_marker_4'], 'and it is the newest')

    def test_old_tabs_get_the_symbols_inside_the_session_rows_and_new_scripts_do_not(self):
        self.fixture('old-tab-cla001', agent='claude'); self.fixture('old-tab-cdx001', agent='codex'); self.fixture('0a1b2c3d-4444-4222-8333-444455556677', agent='antigravity')
        import json as _json
        old = _json.loads(self.get('/api/sessions')[2])['html']; new = _json.loads(self.get('/api/sessions?sprite=1')[2])['html']
        self.assertEqual(new.count('<symbol'), 0, 'a new script gets rows without a sprite')
        self.assertIn('<use href="#fp_claude"/>', new)
        self.assertEqual(old.count('<svg class="fp-sprite"'), 1, 'an old script gets one sprite with the rows')
        self.assertNotIn('id="fp_sprite"', old, 'which is never taken for the page sprite')
        for sym in ('fp_claude', 'fp_chatgpt', 'fp_antigravity'): self.assertIn('<symbol id="%s"' % sym, old)
        self.assertIn('id="fp_agy_blue"', old); self.assertLess(len(old) - len(new), 8000, 'only the symbols the rows use')
        # in a page with no sprite (a tab from before), the rows alone are enough to draw every mark
        p = self.page(1440, 900); p.goto(self.base + '/sessions'); p.evaluate("document.getElementById('fp_sprite').remove()")
        missing = p.evaluate("""html => { const d = document.createElement('div'); d.innerHTML = html; document.body.appendChild(d);
            return [...d.querySelectorAll('use')].map(u => u.getAttribute('href')).filter(h => !document.getElementById(h.slice(1))); }""", old)
        self.assertEqual(missing, [])

    SESSION_TEXT_JS = """row => {
        if (!row.isConnected) return null; // a live refresh has just replaced the list: measure the new row
        const rgba = c => {
            const m = /^(rgba?|color)\\(([^)]*)\\)/.exec(c); if (!m) throw new Error('colour ' + c);
            const v = m[2].replace('srgb', '').split(/[\\s,\\/]+/).filter(Boolean).map(Number);
            return m[1] === 'color' ? [v[0] * 255, v[1] * 255, v[2] * 255, v.length > 3 ? v[3] : 1] : [v[0], v[1], v[2], v.length > 3 ? v[3] : 1];
        };
        const out = {};
        for (const [name, sel] of Object.entries({ title: '.fp-row-title', agent: '.fp-sess-agent', project: '.fp-sess-proj > span', state: '.session-state', last: '.fp-session-last' })) {
            const el = row.querySelector(sel); if (!el) continue;
            const chain = []; for (let n = el; n; n = n.parentElement) chain.unshift(n);
            out[name] = { parts: chain.map(n => { const cs = getComputedStyle(n); return { bg: rgba(cs.backgroundColor), op: parseFloat(cs.opacity) }; }), fg: rgba(getComputedStyle(el).color).slice(0, 3) };
        }
        return out;
    }"""

    def test_session_row_text_is_readable_in_every_state_both_themes_and_on_hover(self):
        stamp = self.ago(60 * 48)
        rows = []
        for agent, ident in (('claude', 'txt-cla-%s'), ('codex', 'txt-cdx-%s'), ('antigravity', '0a1b2c3d-3%s-4222-8333-444455556677')):
            for state in ('idle', 'busy', 'ended'):
                key = ident % ('%s%s' % (state[:2], '0')) if agent != 'antigravity' else ident % ({'idle': '111', 'busy': '222', 'ended': '333'}[state])
                rows.append((agent, state, self.fixture(key, agent=agent, state=state, at=stamp if state == 'ended' else None)))
        for theme in ('light', 'dark'):
            p = self.page(1440, 900, theme=theme); p.goto(self.base + '/sessions')
            p.add_style_tag(content='*, *::before, *::after { transition: none !important; animation: none !important; }')
            p.locator('details.session-ended summary').click()
            for agent, state, ident in rows:
                row = p.locator('.fp-session-row[href="/sessions/%s"]' % ident); expect(row).to_have_count(1)
                for hovered in (False, True):
                    data = None
                    for _ in range(40):
                        if hovered: row.hover()
                        else: p.mouse.move(2, 2)
                        p.wait_for_timeout(100)
                        if row.evaluate('el => el.matches(":hover")') != hovered: continue
                        d = row.evaluate(self.SESSION_TEXT_JS)
                        if d is None: data = None; continue
                        if d == data: break
                        data = d
                    self.assertEqual(data, d)
                    for name, part in data.items():
                        fg = self.composite(part['parts'], part['fg']); bg = self.composite(part['parts'], None)
                        ratio = self.wcag([round(c) for c in fg], [round(c) for c in bg])
                        self.assertGreaterEqual(ratio, 4.5, '%s %s row, %s text, %s theme, hovered=%s: %.2f:1' % (agent, state, name, theme, hovered, ratio))
                self.assertEqual(row.evaluate('el => getComputedStyle(el).opacity'), '1', 'rows are not dimmed with opacity')

    # ---------- Antigravity's colour and icon: from the tokens, readable in both themes, in the source filter and the agent tabs ----------
    AGY_JS = """el => {
        const num = c => (c.match(/[\\d.]+/g) || []).map(Number);
        // the filter menu draws its icons in the grey ink (round 2); there the agent's colour is the --ag the button carries. Told by where the
        // button is, not by a mark the test puts on it: a live refresh swaps the button for a new one
        const probe0 = document.createElement('i'); probe0.style.color = 'var(--ag)'; el.appendChild(probe0);
        const color = el.closest('.agent-seg') ? getComputedStyle(probe0).color : getComputedStyle(el).color; probe0.remove();
        const rgb = num(color).slice(0, 3);
        let n = el.parentElement, bg = null;
        while (n && !bg) { const v = num(getComputedStyle(n).backgroundColor); if (v.length === 3 || v[3] === 1) bg = v.slice(0, 3); n = n.parentElement; }
        const root = getComputedStyle(document.documentElement), tok = root.getPropertyValue('--fp-tool-antigravity').trim();
        const probe = document.createElement('i'); probe.style.color = tok; document.body.appendChild(probe);
        const want = num(getComputedStyle(probe).color).slice(0, 3); probe.remove();
        return { rgb, bg, want, token: tok };
    }"""

    @staticmethod
    def wcag(a, b):
        lin = lambda c: (c / 255 / 12.92) if c / 255 <= 0.03928 else (((c / 255) + 0.055) / 1.055) ** 2.4
        lum = lambda rgb: 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
        hi, lo = sorted((lum(a), lum(b)), reverse=True)
        return (hi + 0.05) / (lo + 0.05)

    def assert_agy_colour(self, p, locator, tint, theme, what):
        # the colour may still be in its transition right after a class change (CI once read the midpoint): poll up to about 2 s until
        # the computed colour is the token colour, then assert on that same reading
        info = locator.evaluate(self.AGY_JS)
        for _ in range(40):
            if info['rgb'] == info['want']: break
            p.wait_for_timeout(50)
            info = locator.evaluate(self.AGY_JS)
        self.assertEqual(info['rgb'], info['want'], '%s takes its colour from --fp-tool-antigravity (%s)' % (what, theme))
        self.assertTrue(info['token'], what)
        tinted = [round(c * tint + b * (1 - tint)) for c, b in zip(info['rgb'], info['bg'])]
        for bg in (info['bg'], tinted):
            self.assertGreaterEqual(self.wcag(info['rgb'], bg), 4.5, '%s on %s in %s' % (what, bg, theme))

    def test_antigravity_colour_and_icon_in_the_source_filter_and_the_agent_tabs(self):
        self.publish('agy-colour-note', '# Antigravity colour note\n\n' + 'Invented text for the filter. ' * 20, 'report', 'alpha', agent='antigravity')
        route, _ = self.agent_tabs_doc('doc-agycol-000001'); self.agy_session(4)
        shots = os.environ.get('AGY_SHOTS')
        if shots: os.makedirs(shots, exist_ok=True)
        for theme in ('light', 'dark'):
            for size, name in (((1440, 900), 'desktop'), ((390, 844), 'phone')):
                p = self.page(size[0], size[1], theme=theme); p.goto(self.base + '/')
                p.locator('.filter-btn').first.click()
                button = p.locator('.agent-seg button[data-agent=antigravity]')
                expect(button).to_be_visible()
                self.assertIn('ag-antigravity', button.get_attribute('class').split())
                self.assertIn('Antigravity', button.inner_text())
                expect(button.locator('svg.i-antigravity')).to_be_visible()
                self.assertEqual(p.locator('.agent-seg button[data-agent=antigravity]').evaluate_all('es => es.length'), 1)
                self.assert_agy_colour(p, button, 0.12, theme, 'the filter button colour')
                if shots: button.scroll_into_view_if_needed(); p.screenshot(path='%s/source-filter-%s-%s.png' % (shots, name, theme))
                p.keyboard.press('Escape')
                p = self.page(size[0], size[1], theme=theme); p.goto(self.base + route)
                if name == 'phone' and not p.locator('#article-rail').is_visible():
                    p.locator('.fp-doc-bar [data-article-open=conversation]').first.tap()
                tab = p.locator('#article-rail [data-aside-tab=antigravity]')
                expect(tab).to_be_visible()
                icon = tab.locator('.article-agent-icon')
                expect(icon.locator('svg.i-antigravity')).to_be_visible()
                self.assert_agy_colour(p, icon, 0.10, theme, 'the agent tab icon')
                others = {a: p.locator('#article-rail [data-aside-tab=%s] .article-agent-icon' % a).evaluate('e => getComputedStyle(e).color') for a in ('claude', 'codex')}
                self.assertEqual(len(set(others.values()) | {icon.evaluate('e => getComputedStyle(e).color')}), 3, 'three different agent colours')
                if shots: p.screenshot(path='%s/agent-tabs-%s-%s.png' % (shots, name, theme))

    # ---------- the agent mark on a session row stays readable (3:1) in every state, ended rows and hover included ----------
    COMPOSITE_JS = """el => {
        // a computed colour as [r, g, b, a] (0-255, a 0-1): rgb() / rgba(), or color(srgb …) which is what color-mix() resolves to
        const rgba = c => {
            const m = /^(rgba?|color)\\(([^)]*)\\)/.exec(c); if (!m) throw new Error('colour ' + c);
            const v = m[2].replace('srgb', '').split(/[\\s,\\/]+/).filter(Boolean).map(Number);
            return m[1] === 'color' ? [v[0] * 255, v[1] * 255, v[2] * 255, v.length > 3 ? v[3] : 1] : [v[0], v[1], v[2], v.length > 3 ? v[3] : 1];
        };
        const chain = []; for (let n = el.closest('.fp-session-tool'); n; n = n.parentElement) chain.unshift(n);
        const parts = chain.map(n => { const cs = getComputedStyle(n); return { bg: rgba(cs.backgroundColor), op: parseFloat(cs.opacity) }; });
        return { parts, stroke: rgba(getComputedStyle(el).color).slice(0, 3) };
    }"""

    @staticmethod
    def composite(parts, leaf):
        """What a point looks like when the page is painted: every element's background over what is under it, and every element's
        own opacity applied to its whole subtree (the row's dimming included). leaf=None gives the background point."""
        def paint(i, under):
            if i == len(parts): return leaf if leaf is not None else under
            bg, op = parts[i]['bg'], parts[i]['op']
            inner = [bg[k] * bg[3] + under[k] * (1 - bg[3]) for k in range(3)]
            out = paint(i + 1, inner)
            return [out[k] * op + under[k] * (1 - op) for k in range(3)]
        return paint(0, [255, 255, 255])   # the canvas; html or body paint over it

    def test_session_agent_mark_keeps_contrast_in_ended_rows_and_on_hover(self):
        stamp = self.ago(60 * 48)
        rows = {
            'claude': self.fixture('ended-mark-cla01', agent='claude', state='ended', at=stamp),
            'codex': self.fixture('ended-mark-cdx01', agent='codex', state='ended', at=stamp),
            'antigravity': self.fixture('0a1b2c3d-1111-4222-8333-444455556677', agent='antigravity', state='ended', at=stamp),
        }
        # Measured on settled styles only: transitions are switched off in this page (the row's hover background fades in over
        # 180 ms, and a busy renderer can still be mid-fade after a fixed wait), and a reading counts only when the row is (or is not)
        # hovered as intended and two readings in a row agree (the list re-renders every 3 s; a fresh row may not be hovered yet).
        def settled(p, row, hovered):
            last = None
            for _ in range(40):
                if hovered: row.hover()
                else: p.mouse.move(2, 2)
                p.wait_for_timeout(100)
                data = row.locator('.fp-session-tool svg').evaluate(self.COMPOSITE_JS)
                if row.evaluate('el => el.matches(":hover")') != hovered: last = None; continue
                if data == last: return data
                last = data
            self.fail('the row never settled (hovered=%s)' % hovered)
        for theme in ('light', 'dark'):
            p = self.page(1440, 900, theme=theme); p.goto(self.base + '/sessions')
            p.add_style_tag(content='*, *::before, *::after { transition: none !important; animation: none !important; }')
            p.locator('details.session-ended summary').click()
            for agent, ident in rows.items():
                row = p.locator('.session-ended .fp-session-row[href="/sessions/%s"]' % ident)
                expect(row).to_have_count(1)
                self.assertEqual(row.locator('.fp-session-tool').get_attribute('class').split()[-1], 'ag-' + agent)
                for state in ('ended', 'ended + hover'):
                    data = settled(p, row, state == 'ended + hover')
                    parts = [{'bg': x['bg'], 'op': x['op']} for x in data['parts']]
                    fg = self.composite(parts, data['stroke']); bg = self.composite(parts, None)
                    ratio = self.wcag([round(c) for c in fg], [round(c) for c in bg])
                    self.assertGreaterEqual(ratio, 3.0, '%s mark in an %s row, %s theme: %.2f:1' % (agent, state, theme, ratio))

    def test_settings_do_not_promise_file_edit_approvals_in_both_places(self):
        for lang, label, hint in (('en', 'Antigravity command approvals', 'File-edit approvals are asked in Antigravity'), ('zh', 'Antigravity 的命令确认', '改文件的确认在 Antigravity 里问')):
            p = self.page(1440, 900, lang=lang); p.goto(self.base + '/settings?section=sessions#s-agy')
            field = p.locator('#s-pagyperm').locator('xpath=..')
            self.assertEqual(field.locator('label').inner_text(), label)
            self.assertIn(hint, field.inner_text())
            # only the sentences that fit the modes: where Antigravity is not installed the block is not drawn and inner_text() would return the hidden ones too
            shown = p.locator('#s-agy').evaluate("e => { const c = e.cloneNode(true); c.querySelectorAll('[hidden]').forEach(x => x.remove()); return c.textContent; }")
            self.assertNotRegex(shown, r'file-edit approvals\b(?! are asked)|命令和改文件')

    # ---------- the design review of 2026-12-24: getting around, menus, sessions, messages that may not have arrived ----------
    def test_phone_search_is_on_every_page_that_has_the_shared_bar(self):
        self.fixture('phone-search-001')
        p = self.page(390, 844)
        for route in ('/', '/today', '/needs', '/sessions', '/sessions/phone-search-001', '/settings', '/prompts/' + self.question_id):
            p.goto(self.base + route)
            icon = p.locator('.fp-phonebar .fp-phone-search'); self.assertEqual(icon.count(), 1, route)
            box = icon.bounding_box(); self.assertGreaterEqual(min(box['width'], box['height']), 40, route)
            self.assertLessEqual(self.overflow_x(p), 0, route)
        p.goto(self.base + '/search?q=alpha')                                          # this page is the search
        self.assertEqual(p.locator('.fp-phonebar .fp-phone-search').count(), 0)

    def test_first_tab_stop_skips_to_the_page(self):
        p = self.page(1440, 900)
        for route in ('/', self.DOC, '/settings'):
            p.goto(self.base + route); p.keyboard.press('Tab')
            skip = p.locator('.fp-skip'); expect(skip).to_be_focused(); expect(skip).to_have_text('Skip to content')
            self.assertGreaterEqual(skip.bounding_box()['height'], 40, route)
            p.keyboard.press('Enter'); expect(p.locator('#main')).to_be_focused()
            self.assertEqual(skip.evaluate('e => getComputedStyle(e).width'), '1px')     # out of the way again
            p.keyboard.press('Tab')
            self.assertTrue(p.evaluate("document.querySelector('#main').contains(document.activeElement)"), route)

    def test_phone_filter_menu_is_a_sheet_and_a_tap_beside_it_only_closes_it(self):
        for w, h in ((390, 844), (800, 1000)):
            p = self.page(w, h); p.goto(self.base + '/'); url = p.url
            button = p.locator('.list-tools .filter-btn'); sheet = p.locator('#list-more')
            self.assertGreaterEqual(button.bounding_box()['width'], 40)
            button.click(); expect(sheet).to_be_visible()
            box = sheet.bounding_box()
            self.assertAlmostEqual(box['y'] + box['height'], h, delta=1)                # at the bottom, over the tab bar
            self.assertTrue(p.evaluate("([x, y]) => document.querySelector('#list-more').contains(document.elementFromPoint(x, y))", [w / 2, h - 12]))
            for b in sheet.locator('.seg > button').all(): self.assertGreaterEqual(b.bounding_box()['height'], 40)
            row = p.locator('.fp-board-link').first.bounding_box(); x, y = row['x'] + 30, min(row['y'] + row['height'] / 2, box['y'] - 20)
            self.tap(p, x, y); expect(sheet).to_be_hidden(); p.wait_for_timeout(200)
            self.assertEqual(p.url, url, 'the tap must not open the row under it')
            self.assertEqual(button.get_attribute('aria-expanded'), 'false')
            # and the sheet still does its work
            button.click(); sheet.locator('[data-cat=plan]').click()
            expect(p.locator('.fp-board-row:visible').first).to_be_visible()
            self.assertEqual(set(p.locator('.fp-board-row:visible').evaluate_all('es => es.map(e => e.dataset.cat)')), {'plan'})

    def test_a_project_page_has_one_more_menu_with_mark_all_in_it(self):
        for n in (1, 2): self.publish('mark-all-%d' % n, '# Mark all %d\n\nSome text.' % n, 'report', 'markall')
        for w, h, opener in ((1440, 900, '.proj-menu-btn'), (390, 844, '.fp-phonebar [aria-controls=proj-menu]')):
            self.post('/api/read', {'id': 'markall/mark-all-1', 'unread': True})
            p = self.page(w, h); p.goto(self.base + '/p/markall')
            self.assertEqual(p.locator('#main .list-menu-wrap').count(), 0)
            self.assertGreater(p.locator('.fp-board-row[data-unread="1"]').count(), 0)
            p.locator(opener).click(); item = p.locator('#proj-menu .mark-all'); expect(item).to_have_text('Mark all as read'); item.click()
            expect(p.locator('.fp-board-row[data-unread="1"]')).to_have_count(0)
            expect(p.locator('#proj-menu')).to_be_hidden()
        # the other projects were left alone, and the home list keeps its own menu
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertGreater(p.locator('.fp-board-row[data-unread="1"]').count(), 0)
        self.assertEqual(p.locator('#list-menu .mark-all').count(), 1)

    def test_the_actions_on_a_hovered_row_cover_neither_title_nor_version(self):
        # an item of the test's own, so it is among the newest and not behind "show more"
        title = 'Notes on the spring reading list and on how the evening meetings are arranged'
        self.publish('hover-row', '# ' + title + '\n\nA line.', 'report', 'alpha'); self.addCleanup(lambda: self.cli('rm', 'alpha/hover-row'))
        p = self.page(1180, 900); p.goto(self.base + '/')
        row = p.locator('.fp-board-row').filter(has_text=title).first
        ver = row.locator('.fp-col-ver'); expect(ver).to_be_visible()
        row.hover(); expect(ver).to_be_hidden(); expect(row.locator('.fp-row-acts')).to_have_css('opacity', '1')
        text = row.locator('.fp-board-name').evaluate('e => { const r = document.createRange(); r.selectNodeContents(e); return Math.min(r.getBoundingClientRect().right, e.getBoundingClientRect().right); }')
        self.assertLessEqual(text, row.locator('.fp-row-acts').bounding_box()['x'] + .5)
        p.mouse.move(2, 2); expect(ver).to_be_visible()

    def test_links_inside_a_line_of_text_have_a_40px_target_on_a_phone(self):
        self.own_todo('touch-title')
        def reach(p, locator):
            return locator.evaluate("""e => { e.scrollIntoView({ block: 'center' }); const r = e.getClientRects()[0], x = r.left + Math.min(r.width / 2, 20), mid = r.top + r.height / 2; let up = 0, down = 0;
                const mine = y => { const at = document.elementFromPoint(x, y); return at && (e === at || e.contains(at)); };
                while (up < 60 && mine(mid - up - 1)) up++; while (down < 60 && mine(mid + down + 1)) down++; return up + down + 1; }""")
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertGreaterEqual(reach(p, p.locator('.digest-link').first), 38)
        p.goto(self.base + self.DOC); self.assertGreaterEqual(reach(p, p.locator('.fp-doc .doc-meta-proj').first), 38)
        p.goto(self.base + '/needs'); self.assertGreaterEqual(reach(p, p.locator('a.fp-needs-title').first), 38)

    def test_sessions_page_groups_filters_and_keeps_what_was_opened(self):
        self.fixture('grp-wait-001', state='needs_input', user='Which colour?'); self.fixture('grp-busy-001', state='busy', user='Sort the notes')
        self.fixture('grp-idle-001', agent='codex', at=self.ago(30), user='Count the crates'); self.fixture('grp-old-0001', at=self.ago(60 * 24 * 3), user='An old errand')
        os.utime(self.tmp / 'claude/projects/fixture/grp-old-0001.jsonl', (time.time() - 3 * 86400,) * 2)
        p = self.page(1440, 900); p.goto(self.base + '/sessions')
        self.assertEqual(p.locator('.fp-session-group').evaluate_all('es => es.map(e => e.dataset.group)'), ['waiting', 'busy', 'idle'])
        self.assertIn('/sessions/grp-wait-001', p.locator('[data-group=waiting] a').evaluate_all('es => es.map(e => e.getAttribute("href"))'))
        ended = p.locator('[data-fold=ended]'); old = ended.locator('[href="/sessions/grp-old-0001"]')
        expect(old).to_be_hidden(); ended.locator('summary').click(); expect(old).to_be_visible()
        # the list is replaced under the reader: the fold stays open and the keyboard stays where it was
        old.focus(); p.evaluate("document.querySelector('[data-session-list]').dataset.mark = '1'; document.querySelector('[data-group=busy]').dataset.old = '1'")
        self.fixture('grp-busy-002', state='busy', user='Label the shelves')
        expect(p.locator('[href="/sessions/grp-busy-002"].fp-session-row')).to_be_visible(timeout=15000)
        self.assertEqual(p.locator('[data-group=busy][data-old]').count(), 0)
        expect(old).to_be_visible(); self.assertEqual(p.evaluate('document.activeElement.getAttribute("href")'), '/sessions/grp-old-0001')
        # one agent only, by address, and the refresh keeps to it
        p.locator('#sessions-agent').select_option('codex'); p.wait_for_url('**/sessions?*agent=codex*')
        self.assertEqual(set(p.locator('.fp-session-row').evaluate_all('es => es.map(e => e.getAttribute("href"))')) - {'/sessions/grp-idle-001'}, set())
        with p.expect_response(lambda r: '/api/sessions?' in r.url and 'agent=codex' in r.url, timeout=10000): pass
        self.assertEqual(p.locator('.fp-session-row').count(), 1)
        q = self.page(390, 844); q.goto(self.base + '/sessions'); self.assertLessEqual(self.overflow_x(q), 0)

    def test_the_right_pane_has_one_button_and_it_is_in_the_toolbar(self):
        self.fixture('one-toggle-01'); route = self.publisher_doc('doc-one-toggle', 'one-toggle-01')
        p = self.page(1440, 900); p.goto(self.base + route); expect(p.locator('#article-rail')).to_be_visible()
        self.assertEqual(p.get_by_role('button', name=re.compile('Hide (right pane|conversation)')).count(), 1)
        p.locator('.fp-doc-tools [data-tool=rail]').click(); expect(p.locator('#article-rail')).to_be_hidden()
        expect(p.locator('.fp-doc-tools [data-tool=rail]')).to_be_focused()

    LOST = 'Check the totals in part two once more'

    def lost_message(self, page, ident, **row):
        """The conversation says one message may not have arrived; everything else comes from the server."""
        now = int(time.time() * 1000); sent = []
        item = {'nonce': 'lost-message-1', 'state': 'uncertain', 'label': 'Delivery not confirmed.', 'text': self.LOST, 'createdAt': now, 'updatedAt': now, 'transport': 'tmux', **row}
        def answer(route):
            r = route.fetch(); d = r.json()
            if d.get('session'): d['session'].update(deliveries=[item], canSend=True, transport='tmux'); d.pop('help', None)
            route.fulfill(response=r, json=d)
        page.route(re.compile(r'/api/sessions/' + ident + r'(\?|$)'), answer)
        page.route('**/api/sessions/send', lambda r: (sent.append(r.request.post_data_json), r.fulfill(json={'ok': True, 'state': 'waiting_receipt'})))
        return sent

    def test_a_message_that_may_not_have_arrived_offers_what_to_do_next(self):
        ident = self.fixture('lost-msg-0001', at=self.ago(5)); route = self.publisher_doc('doc-lost-msg', ident)
        for place, box in (('/sessions/' + ident, '#session-text'), (route, '#article-message')):
            p = self.page(1440, 900); sent = self.lost_message(p, ident); p.goto(self.base + place)
            item = p.locator('.delivery-item'); expect(item).to_be_visible(timeout=10000)
            labels = ['Put back in the box', 'Dismiss']
            self.assertEqual(item.locator('.delivery-actions > *').all_inner_texts(), labels if box == '#session-text' else ['View conversation', *labels])
            if box != '#session-text': self.assertEqual(item.locator('.delivery-actions a').get_attribute('href'), '/sessions/' + ident)
            # a draft in the way stays, and so does the notice
            p.locator(box).fill('My own words'); item.locator('[data-delivery-back]').click()
            expect(p.locator(box)).to_have_value('My own words'); expect(item).to_be_visible()
            expect(p.get_by_text('Your draft is kept. Clear it before putting the message back.')).to_be_visible()
            p.locator(box).fill(''); item.locator('[data-delivery-back]').click()
            expect(p.locator(box)).to_have_value(self.LOST); expect(p.locator(box)).to_be_focused(); expect(item).to_have_count(0)
            expect(p.get_by_text('The message is back in the box.')).to_be_visible()
            p.wait_for_timeout(300); self.assertEqual(sent, [], 'nothing goes out by itself')

    def test_a_lost_message_that_cannot_go_back_whole_is_not_offered_for_it(self):
        ident = self.fixture('lost-msg-0002', at=self.ago(5))
        for row in ({'withheld': True, 'text': 'The message is not shown'}, {'images': [{'name': 'sketch.png'}], 'imageCount': 1}, {'text': '[mydash-comment:abc] A note'}):
            p = self.page(1440, 900); self.lost_message(p, ident, **row); p.goto(self.base + '/sessions/' + ident)
            item = p.locator('.delivery-item'); expect(item).to_be_visible(timeout=10000)
            self.assertEqual(item.locator('[data-delivery-back]').count(), 0, row)
            item.locator('[data-delivery-dismiss]').click(); expect(item).to_have_count(0)

    def test_the_message_box_on_a_session_page_is_one_box(self):
        ident = self.fixture('compose-box-01', at=self.ago(5))
        for w, h in ((1440, 900), (390, 844)):
            p = self.page(w, h); self.lost_message(p, ident, state='completed', updatedAt=0); p.goto(self.base + '/sessions/' + ident)
            field, frame = p.locator('#session-text'), p.locator('[data-session-compose]'); expect(field).to_be_enabled(timeout=10000)
            self.assertEqual(field.evaluate('e => getComputedStyle(e).borderTopWidth'), '0px')
            self.assertEqual(frame.evaluate('e => getComputedStyle(e).borderTopWidth'), '1px')
            send = p.locator('#session-send button[type=submit]').bounding_box(); outer = frame.bounding_box()
            self.assertGreater(send['y'], outer['y']); self.assertLessEqual(send['y'] + send['height'], outer['y'] + outer['height'])
            self.assertLessEqual(outer['x'] + outer['width'] - send['x'] - send['width'], 16)
            self.assertGreaterEqual(send['height'], 40 if w < 600 else 30); self.assertLessEqual(self.overflow_x(p), 0)

    # ---------- the design review of 2026-12-24: small things ----------
    def test_the_archive_lights_archived_and_not_arrivals(self):
        p = self.page(1440, 900); p.goto(self.base + '/?archived=1')
        row = p.locator('#side .side-arch'); expect(row).to_have_attribute('aria-current', 'page')
        self.assertEqual(p.locator('.fp-rail [aria-current=page]').count(), 0); self.assertIn('Archived', p.title())
        lit = row.evaluate('e => getComputedStyle(e).backgroundColor')
        self.assertNotEqual(lit, 'rgba(0, 0, 0, 0)')
        with p.expect_response(lambda r: '/api/sidebar' in r.url): self.publish('arch-refresh', '# Archive refresh\n\nInvented text.', 'report', 'alpha')
        p.wait_for_timeout(300); expect(p.locator('#side .side-arch')).to_have_attribute('aria-current', 'page')   # the column is swapped whole
        p.goto(self.base + '/'); self.assertIsNone(p.locator('#side .side-arch').get_attribute('aria-current'))
        phone = self.page(390, 844); phone.goto(self.base + '/?archived=1')
        phone.locator('.fp-phonebar').get_by_text('Arrivals').click(); phone.wait_for_url(self.base + '/')

    def test_the_dark_hours_show_only_while_the_look_is_automatic(self):
        p = self.page(1440, 900); p.goto(self.base + '/settings'); hint = p.locator('.set-auto-hint')
        for mode, shown in (('light', False), ('auto', True), ('dark', False)):
            p.locator(f'[data-theme-set={mode}]').click(); expect(p.locator(f'[data-theme-set={mode}]')).to_have_attribute('aria-pressed', 'true')
            (expect(hint).to_be_visible if shown else expect(hint).to_be_hidden)()
        p.locator('[data-theme-set=auto]').click(); field, box = p.locator('#s-theme').bounding_box(), hint.bounding_box()
        self.assertGreaterEqual(box['y'], field['y'] + field['height']); self.assertAlmostEqual(box['x'], field['x'], delta=2)
        self.assertEqual(p.locator('.set-sec h2 .ic').count(), 0, 'section headings are words, all of them')

    def test_a_wrapped_line_of_facts_neither_starts_nor_ends_with_a_dot(self):
        self.publish('dots', '# Dots\n\nInvented text.', 'report', 'alpha')
        seen = 0
        for w in (320, 390, 1440):
            p = self.page(w, 844); p.goto(self.base + '/today')
            facts = p.evaluate("""() => { const box = document.querySelector('.fp-dots'), cut = box.getBoundingClientRect().left + parseFloat(getComputedStyle(box).clipPath.match(/ ([\\d.]+)px\\)$/)[1]);
              return [...box.querySelectorAll('.fp-dot-i')].map(e => { const b = e.querySelector('b'), r = e.getBoundingClientRect(); if (!b) return { y: r.top, first: true };
                const range = document.createRange(); range.selectNodeContents(b); return { y: r.top, shown: range.getBoundingClientRect().right > cut }; }); }""")
            line = None
            for fact in facts:
                if line is not None: self.assertEqual(fact['shown'], fact['y'] == line, (w, facts)); seen += fact['y'] != line
                line = fact['y']
            self.assertLessEqual(self.overflow_x(p), 0)
            left = lambda s: p.locator(s).first.evaluate("e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }")
            self.assertAlmostEqual(left('.page-title'), left('.fp-dot-i > span'), delta=2) if w < 1024 else None
        self.assertGreater(seen, 0, 'at least one line wrapped')

    def test_headers_close_with_the_same_cross_and_no_comments_is_no_number(self):
        self.publish('close-cross', '# Close cross\n\n## One part\n\nInvented text.\n\n## Another part\n\nMore text.', 'report', 'alpha')
        p = self.page(390, 844); p.goto(self.base + '/p/alpha/close-cross')
        for name in ('toc', 'comments'):
            p.locator(f'.fp-doc-bar [data-sheet={name}]').click(); sheet = p.locator(f'#doc-sheet-{name}'); expect(sheet).to_be_visible()
            if name == 'comments': self.assertEqual(sheet.locator('h2').inner_text().strip(), 'Comments')
            cross = sheet.get_by_role('button', name='Close'); box = cross.bounding_box(); self.assertGreaterEqual(min(box['width'], box['height']), 40)
            self.assertEqual(cross.locator('svg').count(), 1); cross.click(); expect(sheet).to_be_hidden()
        d = self.page(1440, 900); d.goto(self.base + '/p/alpha/close-cross'); d.locator('[data-share-open]').first.click()
        dialog = d.locator('.share-owner-dialog[open]'); expect(dialog).to_be_visible(); dialog.locator('.share-owner-head').first.get_by_role('button', name='Close').click(); expect(dialog).to_have_count(0)

    def test_folds_use_our_chevron_not_the_triangle_of_the_browser(self):
        p = self.page(1440, 900)
        for route in ('/settings?section=sessions', '/settings?section=access', '/settings?section=notifications', '/prompts/' + self.question_id):
            p.goto(self.base + route)
            bare = p.evaluate("""() => [...document.querySelectorAll('main summary')].filter(e => getComputedStyle(e).display === 'list-item' && getComputedStyle(e).listStyleType !== 'none').map(e => e.textContent.trim())""")
            self.assertEqual(bare, [], route)
        p.goto(self.base + '/settings?section=sessions'); fold = p.locator('#s-padvanced > summary')
        turn = lambda: fold.evaluate("e => getComputedStyle(e, '::before').transform")
        shut = turn(); fold.click(); p.wait_for_timeout(300); self.assertNotEqual(turn(), shut)

    def test_the_line_under_the_file_tabs_runs_to_the_end(self):
        p = self.page(1440, 900); p.goto(self.base + '/p/alpha/alpha-plan')
        self.assertIn('inset', p.evaluate("""() => { const b = document.createElement('button'); b.className = 'fp-files-all'; const t = document.createElement('div'); t.className = 'tabs'; t.append(b);
          document.querySelector('.fp-doc').append(t); const s = getComputedStyle(b).boxShadow; t.remove(); return s; }"""))


if __name__ == '__main__':
    unittest.main()

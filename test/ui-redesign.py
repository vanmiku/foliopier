"""Unified-redesign browser regressions: isolated installs and servers; needs Python Playwright + Chromium.
Run: python test/ui-redesign.py
The install, fixtures and helpers live in test/redesign_fixture.py (shared with test/ui-round2.py).
"""
import json
import os
import random
import re
import shutil
import subprocess
import time
import unittest
import urllib.request
from pathlib import Path
from playwright.sync_api import expect

import redesign_fixture as fx
from redesign_fixture import LONG_PROJECT, ROOT


class RedesignUI(fx.RedesignBase):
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

    # ---------- Task 4: shell (icon rail, project column, phone tab bar) ----------
    def test_rail_has_five_destinations_with_sessions_on(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        # Labels only: the "Needs you" link also carries its count badge.
        self.assertEqual(p.locator('.fp-rail a[data-nav] .fp-rail-label').all_inner_texts(), ['Arrivals', 'Needs you', 'Sessions', 'Projects', 'Settings'])
        self.assertEqual(p.locator('.fp-rail [data-nav=needs] .fp-badge').inner_text(), str(self.needs_count()))

    def test_shell_without_sessions_feature(self):
        self.sessions(False)
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-rail [data-nav=sessions]').count(), 0)
        self.assertEqual(p.locator('[data-running]').count(), 0)
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertEqual(p.locator('.fp-tabbar a').count(), 3)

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

    def test_phone_sessions_tab_lists_busy_sessions_first(self):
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
        order = p.evaluate("[...document.querySelectorAll('main :is(section, details)[data-section]')].map(s => s.dataset.section).filter(Boolean)")
        # Ruling R12 (supersedes R6 and the plan's step-3 order): home first answers "what is waiting for me",
        # and the pinned group sits directly above the arrivals board. The fixture always pins alpha/pinned-item.
        # Round 2 Task 10: the needs block is two parts, "Agents waiting for you" then the folded "Your to-dos" line
        self.assertEqual(order[:4], ['waiting', 'todos', 'pinned', 'arrivals'])

    def test_unread_is_a_dot_not_a_count(self):
        # Ruling R13: unread rows carry a dot, never a number badge or a count element.
        p = self.page(1440, 900); p.goto(self.base + '/')
        rows = p.locator('.fp-board-row')
        self.assertGreater(rows.count(), 0)
        counts = p.evaluate("""() => [...document.querySelectorAll('.fp-board-row *')]
            .filter(e => !e.children.length && /^\\s*\\d+\\s*$/.test(e.textContent))
            .map(e => e.className || e.tagName)""")
        self.assertEqual(counts, [], 'no element inside a row is only a number')
        self.assertGreater(p.locator('.fp-board-row[data-unread="1"] > .fp-board-link > i.fp-unread-dot').count(), 0)

    def test_board_hover_actions(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        row = p.locator('.fp-board-row').first; row.hover()
        self.assertEqual(row.locator('[data-row-act]').count(), 3)  # 置顶、标为未读、归档
        self.assertTrue(row.locator('[data-row-act]').first.is_visible())

    def swipe(self, p, row, dx, dy=0):
        row.scroll_into_view_if_needed(); b = row.bounding_box(); x, y = b['x'] + b['width'] * .7, b['y'] + b['height'] / 2
        cdp = p.context.new_cdp_session(p)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        for i in range(1, 9): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x + dx * i / 8, 'y': y + dy * i / 8}]})
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); cdp.detach()

    def test_touch_rows_are_swiped_left_for_their_actions(self):
        # no pin on every row any more: swiping a row left uncovers pin, read and archive; a pinned row keeps its pin (this replaces ruling R14)
        rid = 'beta/beta-report'
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'item', 'id': rid, 'pinned': False}))
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertTrue(p.evaluate("matchMedia('(hover: none)').matches"))
        row = p.locator(f'[data-section=arrivals] .fp-board-row[data-id="{rid}"]'); acts = row.locator('.fp-row-acts')
        shown = lambda: acts.evaluate('e => getComputedStyle(e).opacity') == '1'
        self.assertFalse(shown())
        self.swipe(p, row, -20); self.assertNotIn('is-open', row.get_attribute('class'))          # too short
        self.swipe(p, row, -20, -120); self.assertNotIn('is-open', row.get_attribute('class'))    # scrolling
        self.swipe(p, row, -150); expect(row).to_have_class(re.compile(r'\bis-open\b')); p.wait_for_timeout(300); self.assertTrue(shown())
        for b in row.locator('[data-row-act]').all():
            box = b.bounding_box(); self.assertGreaterEqual(round(box['width']), 40); self.assertGreaterEqual(round(box['height']), 40)
            self.assertLessEqual(round(box['x'] + box['width']), 390)
        self.assertEqual(p.evaluate('document.documentElement.scrollWidth'), 390)
        row.locator('.fp-board-link').tap(position={'x': 240, 'y': 12}, force=True)              # a tap on an open row closes it
        expect(row).not_to_have_class(re.compile(r'\bis-open\b')); self.assertEqual(p.url, self.base + '/')
        self.swipe(p, row, -150); row.locator('[data-row-act=pin]').tap()
        pinned = p.locator(f'[data-section=pinned] .fp-board-row[data-id="{rid}"]'); pinned.wait_for()
        pin = pinned.locator('[data-row-act=pin]'); expect(pin).to_be_visible(); expect(pinned.locator('[data-row-act=archive]')).to_be_hidden()
        self.assertGreaterEqual(round(pin.bounding_box()['width']), 40)
        right = pinned.locator('.fp-board-t').evaluate('e => e.getBoundingClientRect().right'); self.assertLessEqual(right + 12, pin.bounding_box()['x'] + .5)
        pin.tap(); pinned.wait_for(state='detached')                                             # one tap takes it off
        row.locator('.fp-board-link').tap(); p.wait_for_url('**/p/beta/beta-report')             # an ordinary tap still opens the document

    def test_long_names_do_not_overflow_on_phone(self):
        p = self.page(390, 844); p.goto(self.base + '/')
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)

    def test_empty_install_home(self):
        # an agent is connected (without one the page leads with connecting it: test/ui-round2.py)
        inst = self._installs[1]; (inst['tmp'] / 'claude').mkdir(); self.addCleanup(shutil.rmtree, inst['tmp'] / 'claude', True)
        subprocess.run(['node', str(fx.ROOT / 'bin/mydash.mjs'), 'integrate', 'claude'], env=inst['env'], check=True, capture_output=True, timeout=30)
        p = self.page(1440, 900); p.goto(self.base_empty + '/')
        # nothing waits and there are no to-dos: the whole needs block is absent (no "nothing waiting" line)
        self.assertEqual(p.locator('.fp-needs-item, [data-section=waiting], [data-section=todos], .fp-needs-none').count(), 0)
        say = p.locator('.fp-empty [data-say]'); p.evaluate('() => { window.__copyText = async text => { window.copied = text; return true; }; }'); say.click()
        self.assertIn('Publish the plan', p.evaluate('window.copied')); self.assertEqual(p.evaluate('window.copied'), p.locator('.fp-empty-say').inner_text())
        self.assertFalse(p.locator('.fp-empty pre').is_visible()); self.assertIn('foliopier publish', p.locator('.fp-empty pre').text_content())

    def test_today_says_what_to_read_first_and_why(self):
        slug = 'digest-plan'
        self.publish(slug, '# Digest plan\n\nMove the opening to May.', kind='plan', project='beta')
        p = self.page(1440, 900); p.goto(self.base + '/today')
        first = p.locator('[data-section=worth] .fp-board-row'); self.assertGreater(first.count(), 0); self.assertLessEqual(first.count(), 5)
        row = first.filter(has_text='Digest plan'); expect(row.locator('.fp-board-sum')).to_have_text('Move the opening to May.')
        self.assertEqual(p.locator('[data-section=arrivals] .fp-board-row[data-id="beta/%s"]' % slug).count(), 0, 'listed once')
        row.locator('.fp-board-link').click(); p.wait_for_url('**/p/beta/' + slug)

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
        self.assertEqual(page.locator('[data-section=waiting] .fp-needs-item').count(), int(page.locator('meta[name="fp-needs"]').get_attribute('content')))
        page.keyboard.press('j'); page.keyboard.press('1')
        self.assertEqual(page.locator('input:checked').count(), 0)
        # a LAN device on a phone-width screen has no Share in the document top bar. Task 11's bar contract: the bar holds only the back link and ⋯
        # (the pin is the first row of the ⋯ menu), so ⋯ sits at the right edge and the pin appears with the menu
        page.set_viewport_size({'width': 390, 'height': 844})
        page.goto(base + '/p/alpha/search-report', wait_until='domcontentloaded')
        self.assertEqual(page.locator('.fp-doc-tools .share-action').count(), 0)
        more = page.locator('.fp-doc-tools .fp-doc-acts > .more-btn')
        box = more.bounding_box()
        self.assertLessEqual(390 - (box['x'] + box['width']), 8)
        self.assertFalse(page.locator('.fp-doc-tools .fp-doc-acts > .pin-btn').is_visible())
        more.click()
        self.assertTrue(page.locator('.fp-doc-tools .fp-doc-acts > .pin-btn').is_visible())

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
        self.assertEqual(p.locator('[data-section=waiting] .fp-needs-item').count(), self.needs_count())

    def test_home_band_links_to_needs_with_everything(self):
        p = self.page(1440, 900); p.goto(self.base + '/')
        self.assertEqual(p.locator('#waiting-more').count(), 0)
        p.locator('[data-section=waiting] a[href="/needs"]').click(); p.wait_for_url('**/needs')
        self.assertEqual(p.locator('.fp-rail [data-nav=needs][aria-current=page]').count(), 1)
        # the page lists the waiting group in full (its size is the badge number) and, below it, the to-dos
        self.assertEqual(p.locator('[data-section=waiting] .fp-needs-item').count(), self.needs_count())
        self.assertGreater(p.locator('[data-section=todos] .fp-needs-item').count(), 0)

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
        # Round 2 (Task 5): the document has no left pane of its own; the three blocks are the project column, the text and the conversation
        p = self.doc_page(self.DOC)
        self.assertEqual(p.locator('.fp-doc-left').count(), 0)
        self.assertEqual(p.locator('#side, .fp-doc-main, #article-rail').count(), 3)
        boxes = [p.locator(s).bounding_box() for s in ('#side', '.fp-doc-main', '#article-rail')]
        self.assertTrue(all(boxes), 'all three blocks are visible')
        self.assertLess(boxes[0]['x'] + boxes[0]['width'], boxes[1]['x'] + 1)
        self.assertLess(boxes[1]['x'] + boxes[1]['width'], boxes[2]['x'] + 1)
        w = p.locator('.fp-doc-main .prose').evaluate('e => parseFloat(getComputedStyle(e).maxWidth)')
        self.assertTrue(560 <= w <= 680, w)
        para = p.locator('.fp-doc-main .prose p').first
        self.assertTrue(para.evaluate('e => getComputedStyle(e).fontFamily').startswith('-apple-system'))
        size, line = para.evaluate('e => [parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(e).lineHeight)]')
        self.assertEqual(size, 17); self.assertTrue(1.8 <= line / size <= 1.9, line / size)
        self.assertTrue(p.locator('.fp-doc-main .doc-title').evaluate('e => getComputedStyle(e).fontFamily').startswith('-apple-system'))
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 1440)
        self.assertEqual(p.locator('#side .side-proj[aria-current=page]').count(), 1)

    def test_unread_toggle_keeps_its_icon_and_label_in_step(self):
        # replaces the old six-tool check: the toolbar's own layout is test_doc_toolbar_layout_and_tips (test/ui-round2.py)
        p = self.doc_page(self.DOC)
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as unread'")
        p.locator('[data-tool=unread]').click()
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as read'")
        self.assertEqual(p.locator('[data-tool=unread]').get_attribute('data-tip'), 'Mark as read')
        self.assertEqual(p.locator('[data-tool=unread] svg').count(), 1, 'the icon survives the label change')
        p.locator('[data-tool=more]').click()
        menu = p.locator('#doc-more')
        for name in ('Open original file', 'Download'):
            self.assertTrue(menu.get_by_role('link', name=name).is_visible(), name)
        menu.get_by_role('button', name='Publication details').click()
        self.assertTrue(p.locator('#detail-publication').is_visible())
        self.assertIn('Content type', p.locator('#detail-publication').inner_text())

    def test_acceptance_and_handoff_are_not_offered_until_they_are_used(self):
        # hidden in a project that never used them (views.mjs workflowShown; ui-round2.py has one that did); the contents list comes back
        # with the toolbar's Contents button in Task 6 (test_toc_button_popover)
        p = self.doc_page(self.DOC)
        self.assertEqual(p.locator('.fp-doc-left').count(), 0)
        p.locator('[data-tool=more]').click()
        expect(p.locator('#doc-more')).to_be_visible()
        for name in ('Acceptance checklist', 'Create a handoff card'):
            self.assertEqual(p.locator('#doc-more').get_by_role('link', name=name).count(), 0, name)
        # the right pane is the conversation only: no Contents tab or Contents pane on desktop
        self.assertFalse(p.locator('#article-rail [data-article-mode=contents]').is_visible())
        self.assertFalse(p.locator('#article-contents-pane').is_visible())
        self.assertTrue(p.locator('#article-rail .article-messages').is_visible())

    def test_file_tabs_cover_twenty_files_and_the_current_one(self):
        # replaces the left pane's file list; the versions half of test_left_pane_versions_and_files moves to Task 6 (the version popover)
        p = self.doc_page('/p/test/twenty-files')
        self.assertEqual(p.locator('.fp-doc-left').count(), 0)
        p.locator('.fp-files-all').click()
        self.assertEqual(p.locator('#fp-files-pop li').count(), 20)
        self.assertEqual(p.locator('#fp-files-pop [aria-current=page]').count(), 1)
        self.assertEqual(p.locator('[data-file-nav] a.tab[aria-current=page]').count(), 1)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 1440)

    def test_comment_shows_underline_and_opens_the_comments_tab(self):
        # Task 6 / R18: the comment is the vermilion underline and the small number in the text, and the right pane's 批注 tab lists it; the
        # margin notes show only while the pane is closed (this page has it open), so none is visible here (ui-round2.py has the margin tests)
        self.add_comment('Three confirmed security issues need fixing first.', 'Fix these before the next release.')
        p = self.doc_page(self.DOC)
        mark = p.locator('.fp-doc-main mark.fp-annot')
        self.assertEqual(mark.count(), 1)
        self.assertTrue(mark.get_attribute('data-comment-id'))
        self.assertEqual(mark.evaluate('e => e.nextElementSibling && e.nextElementSibling.tagName + ":" + getComputedStyle(e.nextElementSibling, "::after").content'), 'SUP:"1"')
        self.assertIn('Fix these before the next release.', p.locator('.cm-panel').inner_text())   # the comments section under the text stays
        self.assertEqual(p.locator('.fp-annot-note:visible').count(), 0)
        self.assertEqual(p.locator('#article-rail [data-agent-tab][aria-selected=true]').evaluate_all('es => es.map(e => e.dataset.asideTab)'), ['codex'])   # the publisher's agent (no session here) is the tab that shows
        mark.click()
        self.assertTrue(p.locator('#article-comments-pane').is_visible())
        self.assertIn('Fix these before the next release.', p.locator('#article-comments-pane').inner_text())
        # closing the pane and clicking the mark opens it again, on the comments
        p.locator('#article-rail [data-rail-toggle]').click()
        self.assertFalse(p.locator('#article-rail').is_visible())
        mark.click()
        self.assertTrue(p.locator('#article-rail').is_visible())
        self.assertTrue(p.locator('#article-comments-pane').is_visible())
        ask = p.locator('.fp-doc-tools [data-tool=rail]')
        self.assertEqual(ask.get_attribute('aria-label'), 'Hide right pane (])')

    def test_selection_toolbar_offers_comment_and_ask(self):
        p = self.doc_page(self.DOC)
        self.select_text(p, '.fp-doc-main .prose p')
        p.locator('.fp-sel-tools').wait_for()
        self.assertEqual(p.locator('.fp-sel-tools button').all_inner_texts(), ['Comment', 'Ask agent'])
        p.locator('.fp-sel-tools button').nth(1).click()
        self.assertTrue(p.locator('.article-quote').is_visible())
        self.assertIn('This review only read the code', p.locator('.article-quote blockquote').inner_text())
        self.assertTrue(p.evaluate("document.activeElement.id === 'article-message'"))

    def test_rail_hidden_when_sessions_off(self):
        # Task 6: without sessions the right pane starts closed and holds only the comments (ui-round2.py test_sessions_off_right_pane_has_only_comments)
        self.sessions(False)
        p = self.doc_page(self.DOC)
        self.assertFalse(p.locator('#article-rail').is_visible())
        self.assertTrue(p.locator('#side').is_visible())
        self.assertEqual(p.locator('.fp-doc-tools [data-article-open]').count(), 0)
        self.select_text(p, '.fp-doc-main .prose p')
        p.locator('.fp-sel-tools').wait_for()
        self.assertEqual(p.locator('.fp-sel-tools button').all_inner_texts(), ['Comment'])

    def test_doc_conversation_messages_have_no_bordered_bubbles(self):
        self.session_fixture('doc-chat-111')
        p = self.doc_page(self.conversation_doc(session='doc-chat-111'))
        p.locator('#article-rail .article-messages .session-message.assistant').first.wait_for()
        style = "e => { const s = getComputedStyle(e); return [s.borderTopWidth, s.backgroundColor]; }"
        agent = p.locator('#article-rail .session-message.assistant').first.evaluate(style)
        own = p.locator('#article-rail .session-message.user').first.evaluate(style)
        self.assertEqual(agent, ['0px', 'rgba(0, 0, 0, 0)'])
        self.assertEqual(own[0], '0px'); self.assertNotEqual(own[1], 'rgba(0, 0, 0, 0)')

    def test_document_head_links_no_font_sheet(self):
        with urllib.request.urlopen(self.base + self.DOC, timeout=5) as r:
            html = r.read().decode()
        head = html.split('</head>')[0]
        self.assertNotRegex(head, r'rel="preload"[^>]+(?:as="font"|as="style"[^>]+id="fp-read-font")|\.woff2?|serif-sc')
        p = self.doc_page(self.DOC)
        self.assertEqual(p.evaluate("() => [...document.styleSheets].filter(s => /font/i.test(s.href || '')).length"), 0)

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
        # round 2 (Task 11): the document toolbar is the phone's top bar (.fp-phonebar): "‹ project" on the left, Share and ⋯ on the right, no title
        p = self.phone_doc(self.DOC)
        bar = p.locator('.fp-phonebar')
        back = bar.locator('.fp-doc-back')
        self.assertTrue(back.is_visible()); self.assertEqual(back.get_attribute('href'), '/p/alpha')
        self.assertIn('alpha', back.inner_text())
        self.assertFalse(bar.locator('.fp-doc-crumbs').is_visible(), 'the large title is under the bar, not in it')
        self.assertEqual(p.locator('.fp-band').count(), 0, 'there is no top band; the document top bar is the only bar')
        more, share = bar.locator('[data-tool=more]'), bar.locator('[data-tool=share]')
        self.assertTrue(more.is_visible()); self.assertTrue(share.is_visible())
        for box in (back.bounding_box(), more.bounding_box(), share.bounding_box()):
            self.assertGreaterEqual(round(box['height']), 40); self.assertGreaterEqual(round(box['width']), 40)
        self.assertLess(abs(back.bounding_box()['y'] - more.bounding_box()['y']), 2, 'back and ⋯ share the top bar')
        # pin and mark as unread are rows in ⋯ (Task 11 moved the pin out of the bar), with the rest of the actions
        hidden = ('[data-tool=pin]', '[data-tool=unread]', '.arch-btn')
        for sel in hidden:
            self.assertFalse(p.locator(sel).is_visible(), sel)
        for sel in ('[data-tool=rail]', '[data-doc-step]', '[data-side-toggle]', '[data-doc-toc]'):
            self.assertFalse(p.locator('.fp-doc-tools ' + sel).first.is_visible(), sel + ' is desktop only')
        more.click()
        for sel in hidden:
            el = p.locator(sel)
            self.assertTrue(el.is_visible(), sel); self.assertGreaterEqual(round(el.bounding_box()['height']), 40, sel)
        menu = p.locator('#doc-more')
        for name in ('Publication details', 'Open original file', 'Download'):
            self.assertTrue(menu.get_by_text(name, exact=False).first.is_visible(), name)
        box = p.locator('.fp-doc-acts').bounding_box()
        self.assertLessEqual(box['x'] + box['width'], 390); self.assertGreaterEqual(box['x'], 0)
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as unread'")  # opened = read
        p.locator('[data-tool=unread]').click()
        p.wait_for_function("() => document.querySelector('[data-tool=unread]').getAttribute('aria-label') === 'Mark as read'")
        self.assertFalse(p.locator('.arch-btn').is_visible(), 'choosing an action closes ⋯')
        # publication details open from ⋯, under the meta line (version history comes back as the v-button's popover in Task 6)
        p.locator('[data-tool=more]').click()
        p.locator('#doc-more [data-detail-open=publication]').click()
        self.assertTrue(p.locator('#detail-publication').is_visible())
        p.locator('#doc-more').wait_for(state='hidden')  # the menu closes itself after a choice

    def test_phone_top_bar_keeps_pin_and_share(self):
        # round 2 (Task 11): Share stays in the bar beside ⋯; the pin is a one-tap row in the ⋯ menu (it used to sit in the bar, ruling R20)
        p = self.phone_doc(self.DOC)
        self.assertTrue(p.evaluate('matchMedia("(pointer: coarse)").matches'), 'a touch phone')
        bar = p.locator('.fp-phonebar').bounding_box()
        boxes = [p.locator(f'.fp-phonebar [data-tool={tool}]').bounding_box() for tool in ('share', 'more')]
        for tool, box in zip(('share', 'more'), boxes):
            self.assertIsNotNone(box, tool)
            self.assertGreaterEqual(round(box['width']), 40, tool); self.assertGreaterEqual(round(box['height']), 40, tool)
            self.assertGreaterEqual(box['y'], bar['y'] - 1); self.assertLessEqual(box['y'] + box['height'], bar['y'] + bar['height'] + 1)
        self.assertLess(boxes[0]['x'], boxes[1]['x'])
        self.assertLessEqual(boxes[1]['x'] + boxes[1]['width'], 390)
        self.assertEqual(p.locator('[data-tool=pin]').count(), 1, 'the toolbar’s own button, not a copy')
        self.assertEqual(p.get_by_role('button', name='Share', exact=True).count(), 1)
        # open ⋯: one tap pins it (and closes the menu), one more unpins it
        pin = p.locator('[data-tool=pin]')
        self.addCleanup(lambda: self.post('/api/pin', {'kind': 'item', 'id': 'alpha/search-report', 'pinned': False}))
        p.locator('[data-tool=more]').tap()
        self.assertTrue(pin.is_visible())
        pin.tap()
        p.wait_for_function("() => document.querySelector('[data-tool=pin]').getAttribute('aria-pressed') === 'true'")
        self.assertEqual(pin.get_attribute('aria-label'), 'Unpin')
        self.assertFalse(p.locator('#doc-more').is_visible())
        p.locator('[data-tool=more]').tap(); pin.tap()
        p.wait_for_function("() => document.querySelector('[data-tool=pin]').getAttribute('aria-pressed') === 'false'")
        p.locator('[data-tool=share]').tap()
        p.locator('#share-owner-dialog').wait_for()

    def test_phone_top_bar_long_title_truncates(self):
        # the bar has no title any more; what can be long is the project name on the back link, and it must leave room for Share and ⋯
        p = self.phone_doc('/p/%s/long-title-item' % LONG_PROJECT, 375, 667)
        label = p.locator('.fp-phonebar .fp-doc-back-label')
        self.assertGreater(label.evaluate('e => e.scrollWidth - e.clientWidth'), 0, 'the long project name is cut short')
        self.assertEqual(label.evaluate('e => getComputedStyle(e).textOverflow'), 'ellipsis')
        back, share, more = (p.locator(f'.fp-phonebar {s}').bounding_box() for s in ('.fp-doc-back', '[data-tool=share]', '[data-tool=more]'))
        self.assertLessEqual(back['x'] + back['width'], share['x'] + 1)
        self.assertLess(share['x'], more['x']); self.assertLessEqual(more['x'] + more['width'], 375)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 375)

    def test_phone_doc_bar_replaces_tab_bar(self):
        p = self.phone_doc(self.DOC)
        self.assertFalse(p.locator('.fp-tabbar').is_visible())
        bar = p.locator('.fp-doc-bar')
        self.assertTrue(bar.is_visible())
        sheets = bar.locator('[data-sheet]')
        self.assertEqual([sheets.nth(i).get_attribute('data-sheet') for i in range(sheets.count())], ['toc', 'comments', 'agent'])
        # the right pane has a tab per agent, so its entry is never named after the publishing agent (this document is Codex's)
        self.assertEqual(bar.locator('[data-sheet=agent]').inner_text().strip(), 'Ask agent')
        items = bar.locator('> *')   # R19: the three sheets, then 项目 (the project list); was three items before
        self.assertEqual(items.evaluate_all("es => es.map(e => e.dataset.sheet || (e.hasAttribute('data-side-open') ? 'projects' : '?'))"), ['toc', 'comments', 'agent', 'projects'])
        box = bar.bounding_box()
        self.assertLessEqual(box['y'] + box['height'], 844)
        for i in range(4):
            b = items.nth(i).bounding_box()
            self.assertGreaterEqual(round(b['height']), 40); self.assertGreaterEqual(b['x'], 0); self.assertLessEqual(b['x'] + b['width'], 390)
            self.assertLessEqual(items.nth(i).evaluate('e => e.scrollWidth - e.clientWidth'), 0)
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
        # 目录: one layer (the headings). The acceptance checklist and the handoff card are nowhere here
        bar.locator('[data-sheet=toc]').click()
        sheet = p.locator('.fp-sheet:visible')
        self.assertEqual(sheet.count(), 1)
        self.assertEqual(sheet.locator('.toc a').first.inner_text(), 'Conclusion')
        self.assertEqual(sheet.locator('[data-doc-seg]').count(), 0)
        self.assertEqual(sheet.get_by_role('link', name='Acceptance checklist').count(), 0)
        p.keyboard.press('Escape')
        p.locator('.fp-phonebar [data-tool=more]').click()
        expect(p.locator('#doc-more')).to_be_visible()
        for name in ('Acceptance checklist', 'Create a handoff card'):
            self.assertEqual(p.locator('#doc-more').get_by_role('link', name=name).count(), 0, name)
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
        # a short document: 目录 is as tall as its list, not as tall as the conversation sheet (Task 6: it is its own dialog now)
        p = self.phone_doc(self.DOC)
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        p.wait_for_function("() => document.getElementById('doc-sheet-toc').open")
        p.wait_for_timeout(300)
        toc = p.locator('#doc-sheet-toc').bounding_box()
        last = p.locator('#doc-sheet-toc .toc a').last.bounding_box()
        self.assertLess(toc['height'], 844 * .6, 'no large empty area under three headings')
        self.assertLessEqual(last['y'] + last['height'], toc['y'] + toc['height'])
        self.assertLessEqual(toc['y'] + toc['height'], 844 + 1)
        self.assertFalse(p.locator('#article-rail').evaluate("e => e.classList.contains('is-open')"))
        # the conversation sheet keeps the tall height
        p.keyboard.press('Escape'); p.wait_for_timeout(300)
        p.locator('.fp-doc-bar [data-sheet=agent]').click(); p.wait_for_timeout(300)
        self.assertGreater(p.locator('#article-rail').bounding_box()['height'], 844 * .8)
        self.assertEqual(p.locator('#article-rail [data-aside-tab]').evaluate_all('es => es.filter(e => e.getClientRects().length).map(e => e.dataset.asideTab)'), ['codex'])   # its publisher, the only agent involved in this project
        # closed and opened again from 目录: fitted again
        p.keyboard.press('Escape'); p.wait_for_timeout(300)
        p.locator('.fp-doc-bar [data-sheet=toc]').click(); p.wait_for_timeout(300)
        self.assertLess(p.locator('#doc-sheet-toc').bounding_box()['height'], 844 * .6)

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
        self.assertFalse(p.locator('#article-rail').is_visible())   # the pane is on the page (comments only) but a phone never shows it
        self.assertEqual(p.locator('#article-session-data, #article-conversation-pane').count(), 0)
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        sheet = p.locator('.fp-sheet:visible')
        self.assertEqual(sheet.locator('.toc a').first.inner_text(), 'Conclusion')
        self.assertEqual(sheet.locator('[data-doc-seg]').count(), 0)   # one layer (Task 11)
        p.keyboard.press('Escape'); p.locator('.fp-phonebar [data-tool=more]').click()
        expect(p.locator('#doc-more')).to_be_visible()

    def test_phone_doc_dark_and_short_screen(self):
        p = self.phone_doc(self.DOC, 375, 667, theme='dark')
        first = p.locator('.fp-doc-main .prose p').first.bounding_box()
        self.assertLess(first['y'], 667 - 64)
        bg = lambda sel: p.locator(sel).evaluate('e => getComputedStyle(e).backgroundColor')
        self.assertNotEqual(bg('.fp-doc-bar'), 'rgba(0, 0, 0, 0)')
        self.assertNotEqual(bg('.fp-doc-bar'), 'rgb(255, 255, 255)')
        p.locator('.fp-doc-bar [data-sheet=toc]').click()
        rail = p.locator('#doc-sheet-toc').bounding_box()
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
                tint = p.evaluate("(() => { const d = document.createElement('i'); d.style.background = 'var(--fp-sel)'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; })()")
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
      const allowed = a => a.matches('[aria-current], .on, .act, .fp-needs-all, .fp-btn, [role=tab], .toc a.on') || a.closest('.fp-rail, .fp-tabbar, .fp-phonebar, nav');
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

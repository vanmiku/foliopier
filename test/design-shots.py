"""Render the main pages at desktop and phone sizes, light and dark, into --out. Asserts nothing.
Run: python test/design-shots.py [--out DIR]
"""
import argparse
import importlib.util
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('ui_redesign', HERE / 'ui-redesign.py')
ui = importlib.util.module_from_spec(spec); spec.loader.exec_module(ui)

SIZES = {'desktop': (1440, 900), 'phone': (390, 844)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out')
    args = ap.parse_args()
    out = Path(args.out) if args.out else Path(tempfile.mkdtemp(prefix='foliopier-shots-'))
    out.mkdir(parents=True, exist_ok=True)
    cls = ui.RedesignUI
    cls.setUpClass()
    lan_ip = ''
    try:
        # Sessions fixtures so the list and a conversation have content
        cls.session_fixture(cls, 'shot-claude-1', 'claude'); cls.session_fixture(cls, 'shot-codex-1', 'codex')
        permission_id = cls.add_prompt('test', 'permission')
        # A two-version CSV for the table comparison page, and the welcome item an install publishes
        table = cls.tmp / 'rows.csv'
        for text in ('id,value\n001,Before\n003,Removed\n', 'id,value\n004,Added\n001,After\n'):
            table.write_text(text); cls.cli('publish', str(table), '--force-project', 'test', '--slug', 'review-table', '--json')
        cls.cli('publish', str(HERE.parent / 'welcome/en'), '--force-project', 'foliopier', '--slug', 'welcome', '--json')
        routes = {'home': '/', 'today': '/today', 'needs': '/needs', 'project': '/p/test', 'project-records': '/p/test?tab=records', 'home-empty': cls.base_empty + '/', 'item': '/p/test/two-versions',
                  'prompt': '/prompts/' + cls.question_id, 'prompt-plan': '/prompts/' + cls.plan_id, 'prompt-permission': '/prompts/' + permission_id,
                  'settings': '/settings', 'sessions': '/sessions', 'session-chat': '/sessions/shot-claude-1',
                  **{'settings-' + s: '/settings?section=' + s for s in ('general', 'access', 'sessions', 'notifications', 'updates')},
                  'approval': '/p/test/approval-item', 'todo': '/p/test/todo-one', 'compare': cls.compare_href,
                  'compare-table': '/workflow/test/compare?slug=review-table&file=rows.csv&base=1&v=2&key=id',
                  'decisions': '/workflow/test/decisions', 'handoff': '/workflow/test/handoff?slug=two-versions&v=2',
                  'templates': '/workflow/test/templates', 'template-edit': '/workflow/test/templates?new=1',
                  'acceptance': '/workflow/test/acceptance?slug=two-versions&v=2', 'packages': '/workflow/test/packages',
                  'welcome': '/p/foliopier/welcome', 'welcome-page': '/p/foliopier/welcome?f=page.html',
                  'pair': '/pair', 'not-found': '/no-such-page'}
        # In-place handling (Task 6): the same pages with one item expanded
        opened = {'home-question-open': ('/', '.fp-needs-item[data-prompt-kind=question] [data-expand]'),
                  'needs-plan-open': ('/needs', '.fp-needs-item[data-prompt-kind=plan] [data-expand]'),
                  'needs-todo-open': ('/needs', '.fp-needs-item[data-kind=todo] [data-expand]'),
                  'approval-missing': ('/p/test/approval-item', '.ap-send'),
                  'share-dialog': ('/p/test/two-versions', '[data-share-open]:visible'),
                  'share-manage': ('/settings?section=access', '.set-share-management > summary')}
        # The LAN sign-in page only answers devices on the LAN: turn LAN access on for these shots when there is an interface
        lan_ip = ui.subprocess.run(['node', '--input-type=module', '-e', "import {lanAddresses} from './lib/lan.mjs'; console.log(lanAddresses()[0]||'')"],
                                   cwd=HERE.parent, env=cls.env, capture_output=True, text=True).stdout.strip()
        if lan_ip:
            cls.post('/api/access', {'action': 'set', 'enabled': True})
            routes['login'] = cls.base.replace('127.0.0.1', lan_ip) + '/login'
        for size, (w, h) in SIZES.items():
            for theme in ('light', 'dark'):
                ctx = cls.browser.new_context(viewport={'width': w, 'height': h}, is_mobile=w < 600, has_touch=w < 600, reduced_motion='reduce')
                ctx.add_init_script("localStorage.setItem('mydash.theme', '%s');localStorage.setItem('mydash.feature.agent-conversations.v1','seen')" % theme)
                page = ctx.new_page()
                for name, route in [*routes.items(), *opened.items()]:
                    try:
                        route, expand = route if isinstance(route, tuple) else (route, None)
                        page.goto(route if route.startswith('http') else cls.base + route, wait_until='domcontentloaded')
                        try: page.wait_for_load_state('networkidle', timeout=1000)
                        except Exception: pass
                        if expand:
                            page.locator(expand).first.click()
                            page.mouse.move(0, 0)
                            page.evaluate('scrollTo(0, 0)')
                        path = str(out / ('%s-%s-%s.png' % (name, size, theme)))
                        if w < 600:
                            # Chromium's full-page capture drops the mobile emulation (hover: none, touch), so phone
                            # shots grow the viewport to the page height instead; the tab bar then sits at the very bottom.
                            page.set_viewport_size({'width': w, 'height': max(h, page.evaluate('document.documentElement.scrollHeight'))})
                            page.screenshot(path=path)
                            page.set_viewport_size({'width': w, 'height': h})
                        else:
                            page.screenshot(path=path, full_page=True)
                    except Exception as e:
                        print('skipped', name, size, theme, e)
                ctx.close()
    finally:
        if lan_ip: cls.post('/api/access', {'action': 'set', 'enabled': False})
        cls.doClassCleanups()
    print(out)


if __name__ == '__main__':
    main()

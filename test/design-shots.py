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
    try:
        # Sessions fixtures so the list and a conversation have content
        cls.session_fixture(cls, 'shot-claude-1', 'claude'); cls.session_fixture(cls, 'shot-codex-1', 'codex')
        routes = {'home': '/', 'today': '/today', 'needs': '/needs', 'project': '/p/test', 'project-records': '/p/test?tab=records', 'home-empty': cls.base_empty + '/', 'item': '/p/test/two-versions',
                  'prompt': '/prompts/' + cls.question_id, 'settings': '/settings', 'sessions': '/sessions', 'session-chat': '/sessions/shot-claude-1'}
        # In-place handling (Task 6): the same pages with one item expanded
        opened = {'home-question-open': ('/', '.fp-needs-item[data-prompt-kind=question] [data-expand]'),
                  'needs-plan-open': ('/needs', '.fp-needs-item[data-prompt-kind=plan] [data-expand]'),
                  'needs-todo-open': ('/needs', '.fp-needs-item[data-kind=todo] [data-expand]')}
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
        cls.doClassCleanups()
    print(out)


if __name__ == '__main__':
    main()

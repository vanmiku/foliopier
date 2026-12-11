"""Render every page the redesign touched at desktop and phone sizes, light and dark, into --out. Asserts nothing.
Run: python test/design-shots.py [--out DIR] [--lang en|zh] [--only name,prefix*]
"""
import argparse
import fnmatch
import threading
import importlib.util
import json
import socket
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('ui_redesign', HERE / 'ui-redesign.py')
ui = importlib.util.module_from_spec(spec); spec.loader.exec_module(ui)

SIZES = {'desktop': (1440, 900), 'phone': (390, 844)}
DOC = '/p/alpha/search-report'


def enable_sharing(cls):
    """Restart the populated install with the public share server on a free local port; returns its base URL."""
    main = cls._installs[0]
    main['server'].terminate(); main['server'].wait(timeout=10); main['log'].close()
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]
    public = 'http://127.0.0.1:%d' % port
    cfg = json.loads((cls.home / 'config.json').read_text())
    cfg['sharing'] = {'enabled': True, 'localPort': port, 'publicUrl': public}
    (cls.home / 'config.json').write_text(json.dumps(cfg))
    cls.start_server(main)
    for _ in range(100):
        try:
            urllib.request.urlopen(public + '/healthz', timeout=.3).close(); break
        except OSError:
            time.sleep(.1)
    return public


def keep_prompts_waiting(cls, ids):
    """Pending CLI prompts are cancelled after 45 s without a waiting process; poll like one so they stay pending."""
    def wait(pid):
        while True:
            try: urllib.request.urlopen(cls.base + '/api/prompts/%s/wait' % pid, timeout=30).close()
            except OSError: time.sleep(1)
    for pid in ids: threading.Thread(target=wait, args=(pid,), daemon=True).start()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out')
    ap.add_argument('--lang', default='en', choices=['en', 'zh'])
    ap.add_argument('--only', help='comma-separated shot names; * wildcards allowed')
    args = ap.parse_args()
    out = Path(args.out) if args.out else Path(tempfile.mkdtemp(prefix='foliopier-shots-'))
    out.mkdir(parents=True, exist_ok=True)
    wanted = [x.strip() for x in (args.only or '').split(',') if x.strip()]
    want = lambda name: not wanted or any(fnmatch.fnmatch(name, w) for w in wanted)
    suffix = '' if args.lang == 'en' else '-' + args.lang
    cls = ui.RedesignUI
    cls.setUpClass()
    lan_ip = ''
    try:
        # Sessions fixtures so the list and a conversation have content
        cls.session_fixture(cls, 'shot-claude-1', 'claude'); cls.session_fixture(cls, 'shot-codex-1', 'codex')
        permission_id = cls.add_prompt('test', 'permission')
        keep_prompts_waiting(cls, [cls.question_id, cls.plan_id, permission_id])
        # A two-version CSV for the table comparison page, and the welcome item an install publishes
        table = cls.tmp / 'rows.csv'
        for text in ('id,value\n001,Before\n003,Removed\n', 'id,value\n004,Added\n001,After\n'):
            table.write_text(text); cls.cli('publish', str(table), '--force-project', 'test', '--slug', 'review-table', '--json')
        cls.cli('publish', str(HERE.parent / 'welcome/en'), '--force-project', 'foliopier', '--slug', 'welcome', '--json')
        # A comment on the search report: underline, number and margin note; a document whose right pane shows a session
        cls.post('/api/comment', {'id': 'alpha/search-report', 'v': 1, 'file': 'search-report.md',
                                  'quote': 'Three confirmed security issues need fixing first.', 'text': 'Fix these before the next release.'})
        doc_chat = ui.RedesignUI.conversation_doc(cls, 'shot-conversation')
        # The public share server: a shared document and a delivery package
        public = enable_sharing(cls)
        share = cls.post('/api/shares', {'project': 'alpha', 'slug': 'search-report', 'main': 'search-report.md', 'files': ['search-report.md'],
                                         'title': 'Search report', 'publisher': 'Sample Publisher', 'allowComments': True, 'allowPdf': True})
        draft = cls.post('/api/workflow/packages', {'action': 'preview', 'project': 'test', 'revision': 0, 'title': 'Customer handoff',
                                                    'description': 'Everything the customer needs for the December release.',
                                                    'entries': [{'slug': 'two-versions', 'version': 2, 'main': 'two-versions.md', 'files': ['two-versions.md']},
                                                                {'slug': 'review-table', 'version': 2, 'main': 'rows.csv', 'files': ['rows.csv']}]})['draft']
        package = cls.post('/api/workflow/packages', {'action': 'publish', 'draft': draft})

        routes = {'home': '/', 'today': '/today', 'needs': '/needs', 'archived': '/?archived', 'project': '/p/test', 'project-records': '/p/test?tab=records',
                  'home-empty': cls.base_empty + '/', 'item': '/p/test/two-versions', 'doc': DOC, 'doc-multi': '/p/test/twenty-files', 'doc-chat': doc_chat,
                  'prompt': '/prompts/' + cls.question_id, 'prompt-plan': '/prompts/' + cls.plan_id, 'prompt-permission': '/prompts/' + permission_id,
                  'settings': '/settings', 'sessions': '/sessions', 'session-chat': '/sessions/shot-claude-1',
                  **{'settings-' + s: '/settings?section=' + s for s in ('general', 'access', 'sessions', 'notifications', 'updates')},
                  'approval': '/p/test/approval-item', 'todo': '/p/test/todo-one', 'compare': cls.compare_href,
                  'compare-table': '/workflow/test/compare?slug=review-table&file=rows.csv&base=1&v=2&key=id',
                  'decisions': '/workflow/test/decisions', 'handoff': '/workflow/test/handoff?slug=two-versions&v=2',
                  'templates': '/workflow/test/templates', 'template-edit': '/workflow/test/templates?new=1',
                  'acceptance': '/workflow/test/acceptance?slug=two-versions&v=2', 'packages': '/workflow/test/packages',
                  'welcome': '/p/foliopier/welcome', 'welcome-page': '/p/foliopier/welcome?f=page.html',
                  'pair': '/pair', 'not-found': '/no-such-page',
                  'share-gate': share['url'], 'share-unavailable': public + '/s/' + 'f' * 32}
        # The same pages after one action: (route, selector to click, or a function of the page)
        search = lambda p: (p.locator('#q').fill('sea-stone'), p.locator('.ft-results').wait_for(timeout=5000))
        opened = {'home-question-open': ('/', '.fp-needs-item[data-prompt-kind=question] [data-expand]'),
                  'needs-plan-open': ('/needs', '.fp-needs-item[data-prompt-kind=plan] [data-expand]'),
                  'needs-todo-open': ('/needs', '.fp-needs-item[data-kind=todo] [data-expand]'),
                  'search': ('/', search),
                  'approval-missing': ('/p/test/approval-item', '.ap-send'),
                  'doc-more': (DOC, '.fp-doc-tools [data-tool=more]:visible'),
                  'share-dialog': ('/p/test/two-versions', '[data-share-open]:visible'),
                  'share-manage': ('/settings?section=access', '.set-share-management > summary')}
        unlock = lambda code: lambda p: (p.locator('#share-code').count() and (p.locator('#share-code').fill(code), p.locator('[data-share-unlock] button').click(),
                                         p.wait_for_timeout(700), p.reload()), p.locator('.share-main').wait_for(timeout=5000))
        opened.update({'share-reader': (share['url'], unlock(share['code'])),
                       'share-package': (package['url'], unlock(package['code'])),
                       'share-package-entry': (package['url'], lambda p: (unlock(package['code'])(p), p.locator('.package-directory > li a').first.click(),
                                                                       p.locator('.share-main > header h1').wait_for(timeout=5000)))})
        only = {'desktop': {'doc-rail-closed': (DOC, '#article-rail [data-rail-toggle]')},
                'phone': {'doc-sheet-toc': (DOC, '.fp-doc-bar [data-sheet=toc]'),
                          'doc-sheet-review': (DOC, lambda p: (p.locator('.fp-doc-bar [data-sheet=toc]').click(), p.locator('.fp-sheet:visible [data-doc-seg=review]').click())),
                          'doc-sheet-comments': (DOC, '.fp-doc-bar [data-sheet=comments]'),
                          'doc-sheet-agent': (doc_chat, '.fp-doc-bar [data-sheet=agent]'),
                          'project-tab': ('/', '.fp-tabbar [data-nav=projects]')}}
        # The LAN sign-in page only answers devices on the LAN: turn LAN access on for these shots when there is an interface
        lan_ip = ui.subprocess.run(['node', '--input-type=module', '-e', "import {lanAddresses} from './lib/lan.mjs'; console.log(lanAddresses()[0]||'')"],
                                   cwd=HERE.parent, env=cls.env, capture_output=True, text=True).stdout.strip()
        if lan_ip:
            cls.post('/api/access', {'action': 'set', 'enabled': True})
            routes['login'] = cls.base.replace('127.0.0.1', lan_ip) + '/login'
        for size, (w, h) in SIZES.items():
            for theme in ('light', 'dark'):
                ctx = cls.browser.new_context(viewport={'width': w, 'height': h}, is_mobile=w < 600, has_touch=w < 600, reduced_motion='reduce',
                                              locale='zh-CN' if args.lang == 'zh' else 'en-US')
                ctx.add_init_script("localStorage.setItem('mydash.theme', '%s');localStorage.setItem('mydash.share.theme', '%s');"
                                    "localStorage.setItem('mydash.feature.agent-conversations.v1','seen')" % (theme, theme))
                ctx.add_cookies([{'name': 'mydash_lang', 'value': args.lang, 'url': base} for base in (cls.base, cls.base_empty)])
                page = ctx.new_page()
                page.set_default_timeout(8000)
                for name, route in [*routes.items(), *opened.items(), *only[size].items()]:
                    if not want(name): continue
                    try:
                        route, action = route if isinstance(route, tuple) else (route, None)
                        lang_q = ('&' if '?' in route else '?') + 'l=' + args.lang if args.lang != 'en' and (route.startswith(public) or '/s/' in route) else ''
                        page.goto((route if route.startswith('http') else cls.base + route) + lang_q, wait_until='domcontentloaded')
                        try: page.wait_for_load_state('networkidle', timeout=1000)
                        except Exception: pass
                        if action:
                            if callable(action): action(page)
                            else: page.locator(action).first.click()
                            page.wait_for_timeout(250)
                            page.mouse.move(0, 0)
                            if not name.startswith('doc-sheet'): page.evaluate('scrollTo(0, 0)')
                        path = str(out / ('%s-%s-%s%s.png' % (name, size, theme, suffix)))
                        if w < 600 and not name.startswith('doc-sheet'):
                            # Chromium's full-page capture drops the mobile emulation (hover: none, touch), so phone
                            # shots grow the viewport to the page height instead; the tab bar then sits at the very bottom.
                            page.set_viewport_size({'width': w, 'height': max(h, page.evaluate('document.documentElement.scrollHeight'))})
                            page.screenshot(path=path)
                            page.set_viewport_size({'width': w, 'height': h})
                        elif w < 600:
                            page.screenshot(path=path)  # a bottom sheet: what the phone screen shows
                        else:
                            page.screenshot(path=path, full_page=True)
                    except Exception as e:
                        print('skipped', name, size, theme, str(e).splitlines()[0])
                ctx.close()
    finally:
        if lan_ip: cls.post('/api/access', {'action': 'set', 'enabled': False})
        cls.doClassCleanups()
    print(out)


if __name__ == '__main__':
    main()

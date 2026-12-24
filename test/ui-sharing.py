"""Isolated owner/public sharing browser regressions; no real Funnel changes."""
import importlib.util
from datetime import datetime, timedelta, timezone
import json
import os
import re
from pathlib import Path
import socket
import subprocess
import time
import unittest
import urllib.request

spec=importlib.util.spec_from_file_location('mydash_base_ui',Path(__file__).with_name('ui-review.py'))
base_ui=importlib.util.module_from_spec(spec);spec.loader.exec_module(base_ui)

class SharingUI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        f=base_ui.ReviewUI;f.setUpClass();cls.f=f;cls.addClassCleanup(f.doClassCleanups)
        f.server.terminate();f.server.wait(timeout=10)
        # Prefer the same installed browser as production. Ubuntu's packaged Chrome
        # has an AppArmor profile; downloaded Chromium may not be allowed a sandbox.
        found=subprocess.check_output(['node','--input-type=module','-e',
            'import {findPdfBrowser} from "./lib/share-pdf.mjs";process.stdout.write(findPdfBrowser()||"")'],cwd=base_ui.ROOT,env=f.env,text=True)
        f.env['MYDASH_PDF_BROWSER']=found or f.pw.chromium.executable_path
        print('Sandboxed PDF browser: '+f.env['MYDASH_PDF_BROWSER'],flush=True)
        sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1];sock.close()
        cls.public=f'http://127.0.0.1:{port}'
        cfg=json.loads((f.home/'config.json').read_text());cfg['sharing']={'enabled':True,'localPort':port,'publicUrl':cls.public}
        (f.home/'config.json').write_text(json.dumps(cfg))
        f.server=subprocess.Popen(['node',str(base_ui.ROOT/'server.mjs')],env=f.env,stdout=f.log,stderr=f.log)
        for _ in range(100):
            try:
                if urllib.request.urlopen(cls.public+'/healthz',timeout=.2).status==200:break
            except OSError:time.sleep(.05)
        else:raise RuntimeError((f.tmp/'server.log').read_text())
        folder=f.tmp/'shared-source';folder.mkdir()
        (folder/'main.md').write_text('# Public report\n\n| Item | Value |\n|---|---|\n|A|1|\n\n![diagram](diagram.svg)\n\n```mermaid\ngraph LR\nA-->B\n```')
        (folder/'result.csv').write_text('Name,Value\nB,2\n')
        (folder/'diagram.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="#4964ff"/></svg>')
        (folder/'preview.html').write_text('<h1>Read-only HTML preview</h1><script>document.body.textContent="SHOULD NOT RUN"</script>')
        (folder/'private.json').write_text('{"internal":"NOT_PUBLIC"}')
        cls.source=folder
        f.cli('publish',str(folder),'--main','main.md','--title','Shared report','--force-project','test','--slug','browser-share','--json')

    def setUp(self):
        self.context=self.f.browser.new_context(viewport={'width':1366,'height':900},accept_downloads=True)
        self.page=self.context.new_page();self.errors=[]
        self.page.on('pageerror',lambda e:self.errors.append(str(e)))
        status={'enabled':True,'phase':'configured','publicUrl':self.public,'pdfReady':True,'checks':{'installed':True,'loggedIn':True,'funnel':True,'localReady':True},'externalVerified':False,'activeShares':0}
        self.page.route('**/api/sharing/status',lambda r:r.fulfill(content_type='application/json',body=json.dumps(status)))
        self.page.add_init_script("localStorage.setItem('mydash.feature.agent-conversations.v1','seen')")

    def tearDown(self):
        self.context.close();self.assertEqual(self.errors,[])

    def go_owner(self):
        self.page.goto(self.f.base+'/p/test/browser-share?l=en');self.page.wait_for_function('() => !!window.mydashSetThemeMode')
        self.page.locator('[data-share-open]').click();self.page.locator('[data-share-submit]').wait_for(state='visible')
        self.page.wait_for_function('() => !document.querySelector("[data-share-submit]").disabled')

    def shot(self,name):
        folder=os.environ.get('MYDASH_UI_SHOTS')
        if folder:Path(folder).mkdir(parents=True,exist_ok=True);self.page.screenshot(path=str(Path(folder)/(name+'.png')),full_page=True)

    def test_copy_share_information_works_on_a_plain_http_workbench(self):
        # Opened over plain http (a LAN address), the page is not a secure context and has no clipboard API.
        # Copying then goes through the old copy command, from a text box inside the open dialog.
        self.page.add_init_script("""Object.defineProperty(window,'isSecureContext',{value:false});
            Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});
            window.copied=[];window.copyWorks=true;
            document.execCommand=c=>{const a=document.activeElement;window.copied.push({c,text:a&&a.value,inDialog:!!(a&&a.closest('dialog[open]'))});return window.copyWorks}""")
        self.go_owner();form=self.page.locator('#share-create-form')
        form.locator('.share-owner-more > summary').click();form.locator('input[name=title]').fill('Copy over http')
        form.locator('button[type=submit]').click();result=self.page.locator('[data-share-result]');result.wait_for(state='visible')
        url=result.locator('a').first.get_attribute('href');code=result.locator('code').inner_text()
        result.locator('[data-result-copy=all]').click()
        copied=self.page.evaluate('window.copied')
        self.assertEqual(len(copied),1);self.assertEqual(copied[0]['c'],'copy');self.assertTrue(copied[0]['inDialog'])
        self.assertIn(url,copied[0]['text']);self.assertIn(code,copied[0]['text']);self.assertIn('Copy over http',copied[0]['text'])
        self.assertEqual(self.page.locator('.share-owner-copybox').count(),0)
        self.page.get_by_text('Copied.').first.wait_for()
        self.assertEqual(self.page.evaluate('document.querySelectorAll("dialog[open] textarea[style*=opacity]").length'),0)
        # When the browser refuses even that, the text is shown selected for copying by hand, as before.
        self.page.evaluate('window.copyWorks=false')
        result.locator('[data-result-copy=code]').click()
        box=self.page.locator('.share-owner-copybox');box.wait_for(state='visible')
        self.assertEqual(box.input_value(),code)

    def test_real_owner_create_public_unlock_private_feedback_pdf_and_revoke(self):
        self.go_owner();form=self.page.locator('#share-create-form')
        form.locator('.share-owner-more > summary').click();form.locator('input[name=title]').fill('Public delivery report')
        for name in ['result.csv','diagram.svg','preview.html']:form.locator('input[name=files][value="'+name+'"]').check()
        self.page.locator('[data-share-preview]').click();preview=self.page.frame_locator('[data-share-preview-frame]')
        preview.locator('.share-main h1').filter(has_text='Public delivery report').wait_for()
        self.assertEqual(preview.locator('.file-nav a').count(),4)
        preview.locator('.mermaid svg').wait_for(timeout=10000)
        self.page.locator('[data-share-preview-close]').click()
        form.locator('button[type=submit]').click();result=self.page.locator('[data-share-result]');result.wait_for(state='visible')
        url=result.locator('a').first.get_attribute('href');code=result.locator('code').inner_text();share_id=url.split('/')[-1]
        self.assertEqual(len(code),8);self.page.locator('[data-share-close]').click()
        guest=self.f.browser.new_context(viewport={'width':390,'height':844},accept_downloads=True)
        self.addCleanup(guest.close);p=guest.new_page();p.on('pageerror',lambda e:self.errors.append(str(e)))
        p.goto(url);self.assertNotIn('Public delivery report',p.content());p.locator('#share-code').fill(code);p.locator('[data-share-unlock] button').click()
        p.locator('.share-main h1').filter(has_text='Public delivery report').wait_for()
        p.locator('.share-document img').wait_for();p.wait_for_function('() => document.querySelector(".share-document img").naturalWidth>0')
        p.locator('.share-document img').click();p.locator('.share-image-dialog[open] img').wait_for();p.locator('.share-image-dialog button').click()
        p.locator('.mermaid svg').wait_for(timeout=10000)
        self.assertEqual(p.locator('.tabs a').count(),4);self.assertNotIn('private.json',p.content());self.assertNotIn('NOT_PUBLIC',p.content())
        p.locator('.tabs a').filter(has_text='result.csv').click();p.locator('.share-document table.data td').filter(has_text='B').wait_for()
        p.locator('[data-share-comment] textarea').fill('CSV: please check row B.');p.locator('[data-share-comment] button').click();p.locator('[data-share-status]').filter(has_text='Your comment was sent.').wait_for()
        p.locator('.tabs a').filter(has_text='preview.html').click();frame=p.frame_locator('.share-web-preview');frame.locator('h1').filter(has_text='Read-only HTML preview').wait_for();self.assertNotIn('SHOULD NOT RUN',frame.locator('body').inner_text())
        p.locator('.tabs a').filter(has_text='main.md').click()
        with p.expect_download(timeout=30000) as download:
            with p.expect_response(lambda r:'/pdf?' in r.url) as pdf_response:p.locator('[data-share-pdf]').click()
            self.assertEqual(pdf_response.value.status,200,pdf_response.value.text()[:1000] if not pdf_response.value.ok else '')
        self.assertTrue(Path(download.value.path()).read_bytes().startswith(b'%PDF-'))
        pdf_bytes=Path(download.value.path()).read_bytes()
        (self.source/'native.pdf').write_bytes(pdf_bytes)
        self.f.cli('publish',str(self.source),'--main','main.md','--title','Shared report','--force-project','test','--slug','browser-share','--json')
        pdf_share=self.f.post('/api/shares',{'project':'test','slug':'browser-share','main':'main.md','files':['main.md','native.pdf'],'title':'PDF preview','version':2})
        pdf_guest=self.f.browser.new_context(viewport={'width':390,'height':844});self.addCleanup(pdf_guest.close);pdf_page=pdf_guest.new_page()
        pdf_page.goto(pdf_share['url']+'?f=native.pdf');pdf_page.locator('#share-code').fill(pdf_share['code']);pdf_page.locator('[data-share-unlock] button').click();pdf_page.locator('.pdf-view canvas').first.wait_for(timeout=15000)
        self.page.goto(self.f.base+'/p/test/browser-share?l=en');self.page.locator('[data-share-open]').click();self.page.locator('#share-create-form [name=files][value="native.pdf"]').check();self.page.locator('[data-share-preview]').click()
        pdf_preview=self.page.frame_locator('[data-share-preview-frame]');pdf_preview.locator('.tabs a').filter(has_text='native.pdf').click();pdf_preview.locator('.pdf-view canvas').first.wait_for(timeout=15000)
        self.page.locator('[data-share-preview-close]').click();self.page.locator('[data-share-close]').click()
        if os.environ.get('MYDASH_UI_SHOTS'):p.screenshot(path=str(Path(os.environ['MYDASH_UI_SHOTS'])/'public-reader-mobile.png'),full_page=True)
        self.page.locator('[data-share-open]').click();self.page.locator('[data-share-tab=manage]').click();card=self.page.locator('[data-share-id="'+share_id+'"]')
        card.get_by_text('CSV: please check row B.',exact=True).wait_for(state='attached');self.assertIn('result.csv',card.inner_text())
        # A slower control request must finish before testing the visitor's next read.
        self.page.evaluate('''id => { const fetch=window.fetch; window.fetch=(url,options) => String(url).endsWith('/api/shares/'+id) && options?.body && JSON.parse(options.body).action==='revoke' ? new Promise(resolve => setTimeout(resolve,500)).then(() => fetch(url,options)) : fetch(url,options); }''',share_id)
        card.locator('[data-share-action=revoke]').click()
        with self.page.expect_response(lambda r:r.url.endswith('/api/shares/'+share_id) and r.request.method=='POST') as stopped:
            self.page.locator('[data-share-confirm-accept]').click()
        self.assertEqual(stopped.value.status,200)
        self.assertEqual(stopped.value.json()['share']['status'],'revoked')
        card.locator('.share-owner-badge').filter(has_text='Stopped share').wait_for()
        self.assertEqual(p.reload().status,410)
        p.get_by_role('heading',name='This share is no longer available.').wait_for()

    def test_extending_expiry_keeps_an_open_visitor_and_renews_its_session(self):
        original=(datetime.now(timezone.utc)+timedelta(seconds=13)).isoformat()
        made=self.f.post('/api/shares',{'project':'test','slug':'browser-share','main':'main.md','files':['main.md'],'title':'Expiry extension','expiresAt':original})
        guest=self.f.browser.new_context(viewport={'width':390,'height':844});self.addCleanup(guest.close);p=guest.new_page()
        p.goto(made['url']);p.locator('#share-code').fill(made['code'])
        with p.expect_response(lambda r:r.url.endswith('/status')):p.locator('[data-share-unlock] button').click()
        p.locator('[data-share-countdown]').wait_for(state='visible')
        p.wait_for_timeout(9500)
        updated=self.f.post('/api/shares/'+made['share']['id'],{'action':'update','expiresInHours':1})['share']['expiresAt']
        p.wait_for_function('(expected) => window.__SHARE.expiresAt === expected',arg=updated,timeout=10000)
        p.wait_for_timeout(2000)
        self.assertTrue(p.locator('.share-main > header h1').is_visible())
        self.assertEqual(p.evaluate('(url) => fetch(url).then(r => r.status)',made['url']+'/status'),200)

    def test_guidance_return_preserves_selected_files_and_draft(self):
        self.go_owner();form=self.page.locator('#share-create-form');form.locator('.share-owner-more > summary').click();form.locator('[name=title]').fill('Keep this draft');form.locator('[name=files][value="result.csv"]').check()
        self.page.route('**/api/sharing/status',lambda r:r.fulfill(content_type='application/json',body=json.dumps({'enabled':False,'phase':'off','checks':{},'pdfReady':False})))
        self.page.locator('[data-share-close]').click();self.page.locator('[data-share-open]').click();self.page.locator('[data-share-setup-link]').first.click()
        self.page.locator('#internet-sharing').wait_for();back=self.page.locator('[data-sharing-return]');back.click()
        self.page.locator('#share-owner-dialog').wait_for();self.assertEqual(self.page.locator('#share-create-form [name=title]').input_value(),'Keep this draft');self.assertTrue(self.page.locator('#share-create-form [name=files][value="result.csv"]').is_checked())

    def test_public_reader_masthead_and_reading_column(self):
        """docs/design/unified-redesign.md 5.8: a thin light masthead (side ground, ink text, one hairline), the workbench reading column, comments unchanged."""
        folder=self.f.tmp/'public-reading';folder.mkdir()
        (folder/'notes.md').write_text('# Reading notes\n\n## 第一节\n\n中文正文用宋体阅读。\n\n| Item | Value |\n|---|---|\n|A|1|\n\n```js\nconst a = 1;\n```')
        self.f.cli('publish',str(folder),'--main','notes.md','--title','Reading notes','--force-project','test','--slug','public-reading','--json')
        made=self.f.post('/api/shares',{'project':'test','slug':'public-reading','main':'notes.md','files':['notes.md'],'title':'Reading notes','allowComments':True})
        for width,height in [(1440,900),(390,844)]:
            guest=self.f.browser.new_context(viewport={'width':width,'height':height},is_mobile=width<600,has_touch=width<600);self.addCleanup(guest.close)
            p=guest.new_page();bad=[];p.on('pageerror',lambda e:self.errors.append(str(e)))
            p.on('response',lambda r:bad.append(r.url+' '+str(r.status)) if '/_share/' in r.url and r.status>=400 else None)
            p.goto(made['url']+'?l=en');p.locator('#share-code').fill(made['code']);p.locator('[data-share-unlock] button').click()
            p.locator('.share-main > header h1').filter(has_text='Reading notes').wait_for();p.wait_for_load_state('networkidle')
            mast=p.locator('header.fp-share-mast')
            self.assertIn('Read-only document',mast.inner_text());self.assertEqual(mast.locator('[data-share-expiry]').count(),1)
            self.assertEqual(p.locator('[data-share-expiry]').count(),1)
            box=mast.bounding_box();self.assertLessEqual(box['height'],56 if width>600 else 72)
            self.assertEqual(p.locator('.fp-rail, .fp-tabbar, .fp-berths, .fp-band, #article-rail, .fp-running, .fp-phonebar, .fp-doc-tools, #cmdk').count(),0)
            self.assertEqual(p.locator('a[href^="/p/"], a[href^="/settings"], a[href^="/sessions"]').count(),0)
            # the workbench reading type (round 2): the system UI stack, 17px / 1.8, the same face for the title; the repeated first heading is dropped
            prose=p.evaluate('() => { const s=getComputedStyle(document.querySelector(".share-document .prose")); return [s.fontFamily,s.fontSize,s.lineHeight]; }')
            self.assertTrue(prose[0].startswith('-apple-system'),prose[0]);self.assertEqual(prose[1:],['17px','31.45px'])
            self.assertLessEqual(p.locator('.share-document .prose').evaluate('e => e.getBoundingClientRect().width'),680)
            self.assertEqual(p.evaluate('() => document.fonts.size'),0)
            # the masthead is the light side ground with ink text and one hairline under it, not navy
            self.assertEqual(mast.evaluate('e => { const s = getComputedStyle(e); return [s.backgroundColor, s.color, s.borderBottomWidth, s.borderBottomColor]; }'),['rgb(244, 244, 243)','rgb(29, 29, 31)','1px','rgb(236, 236, 234)'])
            self.assertTrue(p.locator('.share-main > header h1').evaluate('e => getComputedStyle(e).fontFamily').startswith('-apple-system'))
            self.assertEqual(p.locator('.share-document .prose h1').count(),0)
            self.assertEqual(p.locator('.share-document .prose th').first.evaluate('e => getComputedStyle(e).borderBottomWidth'),'2px')
            self.assertEqual(p.locator('link[rel=preload][as=style], link[href*=".woff"]').count(),0)
            self.assertEqual(bad,[])
            self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'),width)
            # visitor comments: same permission and wording
            panel=p.locator('#share-comment-panel')
            self.assertIn('Only you and the person who shared this document can see your comments. Comments do not send instructions to an agent.',panel.inner_text())
            if width<600:
                self.assertGreaterEqual(p.locator('[data-share-theme]').bounding_box()['height'],40)
                for field in ['[data-share-comment] input','[data-share-comment] textarea']:self.assertGreaterEqual(float(p.locator(field).evaluate('e => getComputedStyle(e).fontSize')[:-2]),16)
            # dark: the masthead takes the dark side ground and code highlighting follows the theme
            p.locator('[data-share-theme]').click()
            p.wait_for_function('() => document.documentElement.dataset.theme === "dark" && document.getElementById("hl-dark").media === "all" && document.getElementById("hl-light").media === "not all"')
            self.assertEqual(mast.evaluate('e => { const s = getComputedStyle(e); return [s.backgroundColor, s.color, s.borderBottomColor]; }'),['rgb(30, 30, 31)','rgb(242, 242, 243)','rgb(42, 42, 43)'])
            p.reload();p.locator('.share-main > header h1').wait_for();p.wait_for_load_state('networkidle')
            self.assertEqual(p.evaluate('document.getElementById("hl-dark").media'),'all')
            p.locator('[data-share-theme]').click();p.wait_for_function('() => document.documentElement.dataset.theme === "light"')

    def test_public_reader_prints_dark_ink_in_dark_mode(self):
        """Printing the public reader from dark mode uses the light tokens (ds.css @media print): dark ink on white, light table headers."""
        folder=self.f.tmp/'public-print';folder.mkdir()
        (folder/'notes.md').write_text('# Print notes\n\nBody text to print.\n\n- A list item\n\n| Item | Value |\n|---|---|\n|A|1|\n\n```js\nconst a = "text";\n```\n')
        self.f.cli('publish',str(folder),'--main','notes.md','--title','Print notes','--force-project','test','--slug','public-print','--json')
        made=self.f.post('/api/shares',{'project':'test','slug':'public-print','main':'notes.md','files':['notes.md'],'title':'Print notes'})
        guest=self.f.browser.new_context(viewport={'width':1440,'height':900});self.addCleanup(guest.close)
        guest.add_init_script("localStorage.setItem('mydash.share.theme','dark')")
        p=guest.new_page();p.on('pageerror',lambda e:self.errors.append(str(e)))
        p.goto(made['url']+'?l=en');p.locator('#share-code').fill(made['code']);p.locator('[data-share-unlock] button').click()
        p.locator('.share-main > header h1').filter(has_text='Print notes').wait_for()
        self.assertEqual(p.evaluate('document.documentElement.dataset.theme'),'dark')
        p.emulate_media(media='print')
        def on_white(css):
            n=[float(x) for x in re.findall(r'[\d.]+',css)];rgb=[v*255 for v in n[:3]] if css.startswith('color(') else n[:3]
            lum=lambda c:(c/255)/12.92 if c/255<=0.03928 else ((c/255+0.055)/1.055)**2.4
            return 1.05/(0.2126*lum(rgb[0])+0.7152*lum(rgb[1])+0.0722*lum(rgb[2])+0.05),(n[3] if len(n)>3 else 1)
        # code keeps readable ink too (the dark highlighting theme is still attached in dark mode)
        for sel in ['.share-main > header h1','.share-document .prose p','.share-document .prose li','.share-document .prose th','.share-document .prose td','.share-document pre code','.share-document pre code .hljs-string']:
            color,bg=p.locator(sel).first.evaluate('e => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]')
            self.assertGreaterEqual(on_white(color)[0],4.5,(sel,color))
            ratio,alpha=on_white(bg);self.assertTrue(alpha<.1 or ratio<1.25,('a printed background stays light',sel,bg))

    def test_long_public_file_tab_fits_the_visible_strip(self):
        folder=self.f.tmp/'public-long-file';folder.mkdir()
        name='very-long-file-name-'*5+'.md'
        (folder/'main.md').write_text('# Main');(folder/name).write_text('# Long file')
        self.f.cli('publish',str(folder),'--main','main.md','--force-project','test','--slug','public-long-file','--json')
        made=self.f.post('/api/shares',{'project':'test','slug':'public-long-file','main':'main.md','files':['main.md',name],'title':'Long files'})
        self.page.set_viewport_size({'width':320,'height':900})
        self.page.goto(made['url']);self.page.locator('#share-code').fill(made['code']);self.page.locator('[data-share-unlock] button').click()
        self.page.locator('.tabs a').last.click()
        self.page.wait_for_function('() => { const e=document.querySelector(".tabs"), on=e && e.querySelector(".on"); if (!on) return false; const a=on.getBoundingClientRect(), b=e.getBoundingClientRect(); return a.left>=b.left-1 && a.right<=b.right+1; }',timeout=3000)
        self.assertEqual(self.page.locator('.tabs a.on').get_attribute('title'),name)

if __name__=='__main__':unittest.main(verbosity=2)

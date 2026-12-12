import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const home=fs.mkdtempSync(path.join(os.tmpdir(),'mydash-share-rendering-'));process.env.MYDASH_HOME=home;
const {buildShareSnapshot}=await import('../lib/share-resources.mjs');const {renderSharedFile,shareReaderPage,shareGatePage,packageDirectory,sharePdfHtml}=await import('../lib/share-public-views.mjs');
const root=path.join(home,'data','p','s','v1');fs.mkdirSync(path.join(root,'assets'),{recursive:true});
const files={'main.md':'# Main','page.html':'<html><head><link rel="stylesheet" href="assets/theme.css"></head><body><div class="hero">Public preview</div></body></html>','assets/theme.css':'.hero{background-image:url(chart.svg);height:20px}','assets/chart.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="3"/></svg>','report.md':'# Report\n\n## Summary\n\n| Item | Value |\n|---|---|\n|A|1|\n\n## 中文小节\n\n正文。'};
for(const [p,s]of Object.entries(files))fs.writeFileSync(path.join(root,p),s);
fs.writeFileSync(path.join(root,'../meta.json'),JSON.stringify({versions:[{v:1,main:'main.md',time:new Date().toISOString(),files:Object.keys(files).map(p=>({path:p,size:fs.statSync(path.join(root,p)).size}))}]}));
test.after(()=>fs.rmSync(home,{recursive:true,force:true}));
const readerShare=(extra={})=>({id:'d'.repeat(32),project:'p',slug:'s',title:'Shared report',publisher:'Van',createdAt:new Date().toISOString(),expiresAt:'2030-01-02T03:04:05.000Z',allowComments:true,allowPdf:false,snapshot:buildShareSnapshot({project:'p',slug:'s',version:1,main:'report.md',files:['report.md','main.md']}),...extra});
test('share PDF html uses the system font stack and declares no web font',async()=>{
 const html=await sharePdfHtml(readerShare({allowPdf:true}),'report.md');
 assert.doesNotMatch(html,/@font-face|\.woff2?\b|\/fonts\//);
 assert.match(html,/body\{[^}]*font-family:var\(--fp-font-ui\)/);
 // the variable it points at is defined in the tokens that go into the same document
 assert.match(html,/--fp-font-ui:\s*-apple-system/);
});
test('share reader has masthead and reading column, no workbench shell',async()=>{
 const share=readerShare();
 const html=await shareReaderPage({share,file:'report.md',nonce:'n',csrf:'c',pdfReady:false});
 assert.match(html,/class="fp-share-mast"/);
 assert.doesNotMatch(html,/fp-rail|fp-tabbar|fp-berths|fp-band|article-rail|data-sessions|fp-running|fp-phonebar|fp-doc-tools|cmdk/);
 const mast=/<header class="fp-share-mast">([\s\S]*?)<\/header>/.exec(html)[1];
 assert.match(mast,/Read-only document/);
 assert.match(mast,/<time data-share-date data-share-expiry datetime="2030-01-02T03:04:05.000Z">/);
 assert.match(mast,/data-share-countdown/);assert.match(mast,/data-share-theme/);
 assert.equal((html.match(/data-share-expiry/g)||[]).length,1,'one expiry for share-public.js to update');
 // the body uses the workbench reading column: shared reading stylesheet, reading scope, serif title, prose
 assert.match(html,/<link rel="stylesheet" href="\/_share\/static\/reading\.css">/);
 assert.match(html,/class="share-main fp-read"/);assert.match(html,/<h1 class="doc-title">Shared report<\/h1>/);
 assert.match(html,/<article class="prose">/);assert.match(html,/<table>/);assert.match(html,/class="share-toc"/);
 // no small label above the title; the label lives in the masthead
 assert.doesNotMatch(html,/Read-only document share/);
 // system fonts only: no web font is preloaded, linked or declared
 assert.doesNotMatch(html,/fp-read-font|noto-serif-sc|\.woff2|@font-face/);
 for(const m of html.matchAll(/<script\b([^>]*)>/g))assert(/\bsrc=|\bnonce="n"/.test(m[1]),'every inline script carries the nonce: '+m[0]);
 // visitor comments keep their permission and wording
 assert.match(html,/Leave a private comment/);
 assert.match(html,/Only you and the person who shared this document can see your comments\. Comments do not send instructions to an agent\./);
 assert.match(html,/<form data-share-comment>/);assert.match(html,/name="nickname" maxlength="60"/);assert.match(html,/name="text" maxlength="2000" required/);
 const closed=await shareReaderPage({share:readerShare({allowComments:false}),file:'report.md',nonce:'n',csrf:'c',pdfReady:false});
 assert.doesNotMatch(closed,/data-share-comment|share-comment-panel/);
});
test('visitor wording has its own Chinese: code copy button and comment field',async()=>{
 const {withLang}=await import('../lib/i18n.mjs');
 const html=await withLang('zh',()=>shareReaderPage({share:readerShare(),file:'report.md',nonce:'n',csrf:'c',pdfReady:false}));
 // the reader's code-block button copies code, not an access code; the visitor leaves a message (留言), not an annotation (批注)
 assert.match(html,/"Copy code":"复制代码"/);assert.doesNotMatch(html,/复制访问码/);
 assert.match(html,/<label>留言<textarea/);assert.doesNotMatch(html,/<label>批注/);
 // English keeps the plain words
 const en=await shareReaderPage({share:readerShare(),file:'report.md',nonce:'n',csrf:'c',pdfReady:false});
 assert.match(en,/"Copy code":"Copy code"/);assert.match(en,/<label>Comment<textarea/);
});
test('Chinese documents fetch no font either: the system stack covers them',async()=>{
 const html=await shareReaderPage({share:readerShare({title:'中文报告'}),file:'main.md',nonce:'n',csrf:'c',pdfReady:false});
 assert.doesNotMatch(html,/noto-serif-sc|fp-read-font|rel="preload"|\.woff/);assert.match(html,/class="fp-share-mast"/);
});
test('share gate keeps the masthead quiet and reveals nothing about the share',()=>{
 const gate=shareGatePage({id:'d'.repeat(32),nonce:'n'});
 assert.match(gate,/class="fp-share-mast"/);assert.match(gate,/Read-only document/);
 assert.doesNotMatch(gate,/data-share-expiry|Shared report|reading\.css|noto-serif-sc/);
 const gone=shareGatePage({id:'',nonce:'n',unavailable:true});
 assert.match(gone,/class="fp-share-mast"/);assert.doesNotMatch(gone,/Read-only document/);
});
test('package directory carries the expiry in the masthead once',()=>{
 const snapshot=buildShareSnapshot({project:'p',slug:'s',version:1,main:'report.md',files:['report.md']});
 const r={id:'e'.repeat(32),title:'Customer handoff',description:'Read me first.',expiresAt:'2030-01-02T03:04:05.000Z',package:{revision:2,entries:[{id:'f'.repeat(32),title:'Report',snapshot,change:'added'}],removed:[]}};
 const html=packageDirectory(r,{nonce:'n'});
 const mast=/<header class="fp-share-mast">([\s\S]*?)<\/header>/.exec(html)[1];
 assert.match(mast,/data-share-expiry/);assert.equal((html.match(/data-share-expiry/g)||[]).length,1);
 assert.match(html,/class="package-directory"/);assert.match(html,/Revision 2/);assert.match(html,/<h1 class="doc-title">Customer handoff<\/h1>/);
});
test('static HTML preview resolves stylesheet images against the stylesheet directory',async()=>{
 const snapshot=buildShareSnapshot({project:'p',slug:'s',version:1,main:'main.md',files:['main.md','page.html']});
 const result=await renderSharedFile({id:'a'.repeat(32),project:'p',slug:'s',snapshot},'page.html');
 assert(result.html.includes('data:image/svg+xml;base64,'));assert(!result.html.includes('background-image:url(&quot;&quot;)'));
});
test('Markdown heading anchors keep the workbench styling and accessibility attributes',async()=>{
 const snapshot=buildShareSnapshot({project:'p',slug:'s',version:1,main:'main.md',files:['main.md']});
 const result=await renderSharedFile({id:'c'.repeat(32),project:'p',slug:'s',snapshot},'main.md');
 assert.match(result.html,/<a[^>]*class="anchor"[^>]*aria-hidden="true"/);assert(result.html.includes('tabindex="-1"'));
});
test('cached public rendering never bypasses a missing or changed source',async()=>{
 const snapshot=buildShareSnapshot({project:'p',slug:'s',version:1,main:'main.md',files:['main.md']});
 const r={id:'b'.repeat(32),project:'p',slug:'s',snapshot};await renderSharedFile(r,'main.md');
 fs.writeFileSync(path.join(root,'main.md'),'# Changed outside publishing');await assert.rejects(renderSharedFile(r,'main.md'));
 fs.rmSync(path.join(root,'main.md'));await assert.rejects(renderSharedFile(r,'main.md'));
});

import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
const home=fs.mkdtempSync(path.join(os.tmpdir(),'mydash-share-server-'));process.env.MYDASH_HOME=home;
const {updateConfig}=await import('../lib/store.mjs');updateConfig(()=>({sharing:{enabled:true}}));
const {createShare,revokeShare,ownerShareComments}=await import('../lib/shares.mjs');
const {createShareHandler}=await import('../lib/share-server.mjs');
const {findPdfBrowser}=await import('../lib/share-pdf.mjs');
const root=path.join(home,'data','p','s','v1');fs.mkdirSync(root,{recursive:true});
fs.writeFileSync(path.join(root,'main.md'),'---\ncwd: /private/owner/path\n---\n# Public report\n\n| Item | Value |\n|---|---|\n|A|1|\n\n[internal](private.json)\n<script>alert(1)</script>');
fs.writeFileSync(path.join(root,'private.json'),'{"secret":"INTERNAL_TOKEN"}');
fs.writeFileSync(path.join(root,'extra.csv'),'Name,Value\nB,2');
fs.writeFileSync(path.join(root,'../meta.json'),JSON.stringify({project:'p',slug:'s',versions:[{v:1,main:'main.md',title:'INTERNAL PRIVATE TITLE',agent:'codex',session:'INTERNAL_SESSION',time:new Date().toISOString(),files:['main.md','private.json','extra.csv'].map(p=>({path:p,kind:p.endsWith('.md')?'md':p.endsWith('.csv')?'table':'json',size:fs.statSync(path.join(root,p)).size}))}]}));
const server=http.createServer(createShareHandler());await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
test.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(home,{recursive:true,force:true});});
const post=(url,data,cookie='',csrf='')=>fetch(base+url,{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Mydash-Share':'1',Cookie:cookie,'X-Share-CSRF':csrf},body:JSON.stringify(data)});
function assertProductLinks(html) {
 const sections=[...html.matchAll(/<(header|footer) class="(fp-share-mast|share-footer)">([\s\S]*?)<\/\1>/g)];
 const links=sections.flatMap(([, , , markup])=>[...markup.matchAll(/<a href="([^"]+)"/g)].map(([,url])=>url));
 assert.deepEqual(links, Array(3).fill('https://foliopier.com'));
 assert.match(sections[0][3], /FolioPier AI/);
}
test('real public listener isolates workbench routes and gates every content request',async()=>{
 const {share,code}=await createShare({project:'p',slug:'s',main:'main.md',files:['main.md','extra.csv'],title:'Public title'});const route='/s/'+share.id;
 const locked=await fetch(base+route);const gate=await locked.text();assert(!gate.includes('Public title'));assert(!gate.includes('INTERNAL'));assert(!gate.includes('/private/owner'));
 assertProductLinks(gate);
 for(const suffix of ['/asset?file=main.md','/pdf?file=main.md','/status','/comments'])assert.equal((await fetch(base+route+suffix)).status,401);
 for(const route of ['/api/settings','/api/sessions','/p/p/s','/f/p/s/v1/private.json','/_share/static/app.js'])assert.equal((await fetch(base+route)).status,404);
 assert.equal((await post(route+'/unlock',{code:'00000000'})).status,401);
 const unlocked=await post(route+'/unlock',{code});assert.equal(unlocked.status,200);const cookie=unlocked.headers.get('set-cookie').split(';')[0];assert(unlocked.headers.get('set-cookie').includes('Secure; HttpOnly'));
 const response=await fetch(base+route,{headers:{Cookie:cookie}}),html=await response.text();
 assertProductLinks(html);
 assert(html.includes('Public title'));assert(html.includes('<table>'));assert(!html.includes('INTERNAL'));assert(!html.includes('/private/owner'));assert(!html.includes('private.json'));assert(!html.includes('<script>alert(1)</script>'));assert(!html.includes(cookie.split('=')[1]));
 assert.equal(response.headers.get('cache-control'),'no-store, private');assert(response.headers.get('content-security-policy').includes('frame-ancestors'));
 const config=JSON.parse(/window\.__SHARE=(.*?);window\.__T=/.exec(html)[1]);
 const csv=await fetch(base+route+'?f=extra.csv',{headers:{Cookie:cookie}});assert((await csv.text()).includes('<td>B</td>'));
 assert.equal((await fetch(base+route+'?f=private.json',{headers:{Cookie:cookie}})).status,404);
 const saved=await post(route+'/comments',{text:'Please expand the steps.',file:'main.md',version:1,requestId:'request-one'},cookie,config.csrf);assert.equal(saved.status,200);
 assert.equal((await post(route+'/comments',{text:'Please expand the steps.',file:'main.md',version:1,requestId:'request-one'},cookie,config.csrf)).status,200);assert.equal(ownerShareComments().length,1);
 const visitor2=await post(route+'/unlock',{code}),cookie2=visitor2.headers.get('set-cookie').split(';')[0];const comments=await fetch(base+route+'/comments',{headers:{Cookie:cookie2}});assert.deepEqual((await comments.json()).comments,[]);
 assert.equal((await post(route+'/comments',{text:'bad'},cookie,'bad-csrf')).status,401);
 await revokeShare(share.id);assert.equal((await fetch(base+route+'/status',{headers:{Cookie:cookie}})).status,410);
});
test('share server serves only whitelisted design assets',async()=>{
 const ok=async(route,type)=>{const r=await fetch(base+route);assert.equal(r.status,200,route);if(type)assert.match(r.headers.get('content-type'),type,route);return r;};
 await ok('/_share/static/ds.css',/text\/css/);await ok('/_share/static/reading.css',/text\/css/);
 await ok('/_share/static/fonts/SourceSerif4-Variable.woff2',/font\/woff2/);await ok('/_share/static/fonts/IBMPlexSans-Variable.woff2',/font\/woff2/);
 const sc=await(await ok('/_share/static/fonts/noto-serif-sc.css',/text\/css/)).text();
 assert.match(sc,/url\("\/_share\/static\/fonts\/noto-serif-sc\/noto-serif-sc-\d+-400-normal\.woff2"\)/);assert.doesNotMatch(sc,/url\("\/static\//);
 const slice=/\/_share\/static\/fonts\/noto-serif-sc\/noto-serif-sc-\d+-600-normal\.woff2/.exec(sc)[0];await ok(slice,/font\/woff2/);
 // the named Latin, Latin Extended, Cyrillic and Vietnamese slices too: every file the stylesheet points at is served
 for(const subset of ['latin','latin-ext','cyrillic','vietnamese'])for(const weight of [400,600])await ok(`/_share/static/fonts/noto-serif-sc/noto-serif-sc-${subset}-${weight}-normal.woff2`,/font\/woff2/);
 const urls=[...new Set([...sc.matchAll(/url\("([^"]+)"\)/g)].map(m=>m[1]))];assert.ok(urls.length>100);
 const failed=[];for(const u of urls){const r=await fetch(base+u);await r.arrayBuffer();if(r.status!==200)failed.push(u+' '+r.status);}assert.deepEqual(failed,[]);
 for(const route of ['/_share/static/app.js','/_share/static/doc.css','/_share/static/shell.css','/_share/static/fonts/OFL.txt','/_share/static/fonts/noto-serif-sc/OFL.txt',
  '/_share/static/fonts/x/noto-serif-sc-1-400-normal.woff2','/_share/static/fonts/noto-serif-sc/noto-serif-sc-1-700-normal.woff2',
  '/_share/static/fonts/noto-serif-sc/noto-serif-sc-latin-700-normal.woff2','/_share/static/fonts/noto-serif-sc/noto-serif-sc-greek-400-normal.woff2',
  '/_share/static/fonts/noto-serif-sc/noto-serif-sc-latin-ext-ext-400-normal.woff2','/_share/static/fonts/noto-serif-sc/noto-serif-sc-latin-400-italic.woff2',
  '/_share/static/fonts/noto-serif-sc/noto-serif-sc-latin-400-normal.woff2.map','/_share/static/fonts/noto-serif-sc/x-noto-serif-sc-latin-400-normal.woff2',
  '/_share/server.mjs','/api/sessions','/static/ds.css','/static/fonts/noto-serif-sc.css'])assert.equal((await fetch(base+route)).status,404,route);
 // raw paths, not normalised by a client: traversal out of the font folder never reaches other files
 const raw=route=>new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port:server.address().port,path:route},r=>{r.resume();resolve(r.statusCode);}).on('error',reject));
 for(const route of ['/_share/static/fonts/noto-serif-sc/../../app.js','/_share/static/fonts/noto-serif-sc/..%2f..%2fapp.js','/_share/static/fonts/noto-serif-sc/../../../server.mjs','/_share/static/../server.mjs',
  '/_share/static/fonts/noto-serif-sc/noto-serif-sc-latin-400-normal.woff2/../../../app.js','/_share/static/fonts/noto-serif-sc/noto-serif-sc-latin/../../../app.js-400-normal.woff2'])assert.equal(await raw(route),404,route);
});
test('public PDF download is a real PDF and cached output remains authorization gated',{skip:!findPdfBrowser(),timeout:40000},async()=>{
 const {share,code}=await createShare({project:'p',slug:'s',main:'main.md',files:['main.md'],title:'PDF report'});const route='/s/'+share.id;
 const login=await post(route+'/unlock',{code}),cookie=login.headers.get('set-cookie').split(';')[0];
 const pdf=await fetch(base+route+'/pdf?file=main.md&v=1',{headers:{Cookie:cookie}});assert.equal(pdf.status,200);const bytes=Buffer.from(await pdf.arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert(bytes.length>1000);
 await revokeShare(share.id);assert.equal((await fetch(base+route+'/pdf?file=main.md&v=1',{headers:{Cookie:cookie}})).status,410);
});
test('asset URLs cannot mix versions and fixed shares use the explicitly reviewed version',async()=>{
 const metaFile=path.join(root,'../meta.json'),meta=JSON.parse(fs.readFileSync(metaFile));
 fs.writeFileSync(path.join(root,'photo.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>');
 fs.appendFileSync(path.join(root,'main.md'),'\n![photo](photo.svg)');
 meta.versions[0].files.push({path:'photo.svg',kind:'image',size:100});fs.writeFileSync(metaFile,JSON.stringify(meta));
 const {share,code}=await createShare({project:'p',slug:'s',main:'main.md',files:['main.md','photo.svg'],version:1});const route='/s/'+share.id;
 const login=await post(route+'/unlock',{code}),cookie=login.headers.get('set-cookie').split(';')[0];
 const html=await(await fetch(base+route,{headers:{Cookie:cookie}})).text();assert(html.includes('photo.svg&amp;v=1'));
 const v2=path.join(root,'../v2');fs.cpSync(root,v2,{recursive:true});fs.writeFileSync(path.join(v2,'photo.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><rect fill="green"/></svg>');
 meta.versions.push({...meta.versions[0],v:2,time:new Date().toISOString()});fs.writeFileSync(metaFile,JSON.stringify(meta));
 assert.equal((await fetch(base+route+'/asset?file=photo.svg&v=1',{headers:{Cookie:cookie}})).status,409);
 const next=await fetch(base+route+'/asset?file=photo.svg&v=2',{headers:{Cookie:cookie}});assert.equal(next.status,200);assert((await next.text()).includes('green'));
 const fixed=await createShare({project:'p',slug:'s',main:'main.md',files:['main.md'],mode:'fixed',version:1});assert.equal(fixed.share.version,1);
 await assert.rejects(createShare({project:'p',slug:'s',main:'main.md',files:['main.md'],mode:'latest',version:1}),e=>e.code==='DOCUMENT_UPDATED');
});

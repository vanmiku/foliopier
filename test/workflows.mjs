import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import XLSX from 'xlsx';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-workflows-'));
process.env.MYDASH_HOME = home;
delete process.env.MYDASH_DATA;
const { updateConfig, DATA_DIR, readMeta } = await import('../lib/store.mjs');
const { addComment, addApproval } = await import('../lib/responses.mjs');
const { packageCandidate } = await import('../lib/package-snapshots.mjs');
const { publishPackage, resetShareCode, revokeShare } = await import('../lib/shares.mjs');
const { createShareHandler } = await import('../lib/share-server.mjs');
const { reviewFiles, exactFile } = await import('../lib/version-review.mjs');
const { decisionSource, saveDecision } = await import('../lib/project-decisions.mjs');
const { createHandoff, confirmHandoff, handoffCurrent } = await import('../lib/handoffs.mjs');
const { readWorkflow } = await import('../lib/workflow-state.mjs');
const { saveReview, saveTemplate, reviewMatchesVersion } = await import('../lib/review-templates.mjs');
const nonce = () => crypto.randomBytes(16).toString('hex');
updateConfig(() => ({ sharing: { enabled: true }, lang: 'en' }));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

function version(p, slug, v, main, files) {
  const dir = path.join(DATA_DIR, p, slug);
  const root = path.join(dir, 'v' + v);
  fs.mkdirSync(root, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(root, name), bytes);
  const loc = path.join(dir, 'meta.json');
  const meta = fs.existsSync(loc) ? JSON.parse(fs.readFileSync(loc)) : { project: p, slug, versions: [] };
  meta.versions.push({ v, main, title: slug + ' edition ' + v, time: new Date().toISOString(),
    files: Object.entries(files).map(([path, bytes]) => ({ path, size: Buffer.byteLength(bytes) })) });
  fs.writeFileSync(loc, JSON.stringify(meta));
  return root;
}

test('a package revision is atomic, isolates assets and survives source cleanup', async () => {
  version('package', 'a', 1, 'main.md', { 'main.md': '![first](same.svg)\n\n[Other file](extra.csv)', 'same.svg':'<svg><rect width="11"/></svg>', 'extra.csv':'id,value\n001,5', 'excluded.txt': 'Keep private' });
  const srcB = version('package', 'b', 1, 'main.md', { 'main.md': '![second](same.svg)', 'same.svg':'<svg><rect width="22"/></svg>' });
  const pick = (slug, v) => ({ slug, version:v, main:'main.md', files: slug === 'a' && v === 1 ? ['main.md','extra.csv'] : ['main.md'] });
  const entries = [pick('a',1),pick('b',1)];
  const { share, code } = await publishPackage({ project:'package', revision:0, entries, title:'Customer package', draft: nonce() }, packageCandidate('package',entries));
  const server = http.createServer(createShareHandler());
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const host = 'http://127.0.0.1:' + server.address().port;
  const route = host + '/s/' + share.id;
  const unlock = async code => {
    const res = await fetch(route + '/unlock', { method:'POST', headers:{ Origin:host, 'X-Mydash-Share':'1', 'Content-Type':'application/json' }, body:JSON.stringify({code}) });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  try {
    const [a,b] = share.package.entries.map(e => e.id);
    assert.equal((await fetch(route + '/asset?entry='+a+'&rev=1&file=same.svg&v=1')).status,401);
    const cookie = await unlock(code);
    const get = suffix => fetch(route + suffix,{headers:{Cookie:cookie}});
    assert.match(await (await get('')).text(),/Customer package/);
    const html = await (await get('?entry='+a+'&rev=1')).text();
    assert.match(html,new RegExp('entry='+a+'&amp;rev=1'));
    assert.match(html,/Other file/);
    assert.match(await (await get('/asset?entry='+a+'&rev=1&file=same.svg&v=1')).text(),/width="11"/);
    assert.match(await (await get('/asset?entry='+b+'&rev=1&file=same.svg&v=1')).text(),/width="22"/);
    assert.equal((await get('?entry='+a+'&rev=1&f=excluded.txt')).status,404);
    fs.rmSync(srcB,{recursive:true});
    assert.match(await (await get('/asset?entry='+b+'&rev=1&file=same.svg&v=1')).text(),/width="22"/);
    const srcA2 = version('package','a',2,'main.md',{'main.md':'new report'});
    const selected = [pick('a',2), pick('b',1)];
    const draft = packageCandidate('package',selected,share.package);
    fs.writeFileSync(path.join(srcA2,'main.md'),'changed after preview');
    const update = { id:share.id, project:'package', revision:1, entries:selected, title:'Customer package', draft: nonce() };
    await assert.rejects(publishPackage(update,draft), { code: 'PACKAGE_SOURCE_CHANGED' });
    assert.equal((await get('?entry='+a+'&rev=1')).status,200);
    const newDraft = packageCandidate('package',selected,share.package);
    const updated = await publishPackage(update,newDraft);
    assert.equal(updated.share.id,share.id);
    assert.deepEqual(updated.share.package.entries.map(e=>e.change),['updated','']);
    assert.equal((await get('?entry='+a+'&rev=1')).status,409);
    assert.match(await (await get('?entry='+a+'&rev=2')).text(),/changed after preview/);
    assert.match(await (await get('/asset?entry='+b+'&rev=2&file=same.svg&v=1')).text(),/width="22"/);
    await resetShareCode(share.id);
    assert.equal((await get('/status')).status,401);
    await revokeShare(share.id);
    assert.equal((await get('')).status,410);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('CSV review matches literal IDs, tracks inserted/deleted columns and detects bad records', () => {
  version('review','rows',1,'table.csv',{'table.csv':'id,amount,note\n003,7,"你好, 两行\n第二行"\n001,1,hello\n002,6,bye\n'});
  version('review','rows',2,'table.csv',{'table.csv':'id,amount,note\n001,1.0,hello\n004,5,new\n003,7,"你好, 两行\n第二行"\n'});
  version('review','rows',3,'table.csv',{'table.csv':'id,amount,note\n003,7,one\n003,1,two\n'});
  const f = v => exactFile('review','rows',v,'table.csv');
  const result = reviewFiles(f(1), f(2), 'table.csv', { key:'id' });
  assert.deepEqual(result.changes.map(row => [row.id,row.type]),[['001','changed'],['004','added'],['002','removed']]);
  assert.deepEqual(result.changes[0].cells,[{name:'amount',old:'1',current:'1.0'}]);
  assert.deepEqual(reviewFiles(f(1), f(3), 'table.csv', { key:'id' }).problems, [{row:3,first:2,id:'003'}]);
});

test('CSV review preserves GBK and UTF-16 record IDs', () => {
  const gbk = hex => Buffer.concat([Buffer.from('id,val\n'), Buffer.from(hex, 'hex'), Buffer.from(',1\n')]);
  version('review', 'gbk', 1, 'table.csv', { 'table.csv': gbk('d6d0') });
  version('review', 'gbk', 2, 'table.csv', { 'table.csv': gbk('b9fa') });
  const f = v => exactFile('review', 'gbk', v, 'table.csv');
  assert.deepEqual(reviewFiles(f(1), f(2), 'table.csv', { key: 'id' }).changes.map(r => [r.id, r.type]), [
    ['国', 'added'], ['中', 'removed'],
  ]);

  for (const [v, value] of [[1, '2'], [2, '3']]) {
    const bytes = Buffer.from('\uFEFFid,val\n0007,' + value + '\n', 'utf16le');
    version('review', 'utf16', v, 'table.csv', { 'table.csv': v === 1 ? bytes : bytes.swap16() });
  }
  const utf = v => exactFile('review', 'utf16', v, 'table.csv');
  const comparison = reviewFiles(utf(1), utf(2), 'table.csv', { key: 'id' });
  assert.deepEqual(comparison.changes, [{ id: '0007', type: 'changed', cells: [{ name: 'val', old: '2', current: '3' }] }]);
});

test('Excel review selects a matching worksheet and compares literal IDs', () => {
  for (const v of [1, 2]) {
    const book = XLSX.utils.book_new();
    const records = XLSX.utils.aoa_to_sheet([['ID', 'Value'], ['0003', v]]);
    XLSX.utils.book_append_sheet(book, records, 'Records');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Only in this version']]), 'Other ' + v);
    version('review', 'excel', v, 'book.xlsx', { 'book.xlsx': XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) });
  }
  const file = v => exactFile('review', 'excel', v, 'book.xlsx');
  assert.deepEqual(reviewFiles(file(1), file(2), 'book.xlsx').sheets, ['Records']);
  const result = reviewFiles(file(1), file(2), 'book.xlsx', { sheet: 'Records', key: 'ID' });
  assert.deepEqual(result.changes, [{ id: '0003', type: 'changed', cells: [{ name: 'Value', old: '1', current: '2' }] }]);
});

test('Excel review finds different numbers with the same formatted display', () => {
  for (const [v, amount] of [[1, 1.001], [2, 1.002]]) {
    const book = XLSX.utils.book_new();
    const rows = XLSX.utils.aoa_to_sheet([['ID', 'Amount'], [3, amount]]);
    rows.A2.z = '0000';
    rows.B2.z = '0.00';
    XLSX.utils.book_append_sheet(book, rows, 'Records');
    version('review', 'rounded', v, 'book.xlsx', { 'book.xlsx': XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) });
  }
  const file = v => exactFile('review', 'rounded', v, 'book.xlsx');
  const result = reviewFiles(file(1), file(2), 'book.xlsx', { sheet: 'Records', key: 'ID' });
  assert.deepEqual(result.changes, [{ id: '0003', type: 'changed', cells: [{ name: 'Amount', old: '1.001', current: '1.002' }] }]);
});

test('decision receipts are idempotent and concurrent replacements preserve exactly one current decision', async () => {
  version('decision','report',1,'main.md',{'main.md':'Review notes'});
  const ap = await addApproval('decision','report',{v:1,answers:{decision:'Approve'},from:'local'});
  assert.equal(decisionSource('decision','report','approval',ap.id).v,1);
  const payload = { action:'create', slug:'report', type:'approval', source:ap.id, requestId:nonce(), title:'Budget', conclusion:'Proceed', reason:'Approved.' };
  const original = await saveDecision('decision',payload);
  assert.equal((await saveDecision('decision', payload)).id,original.id);
  const replacement = { ...payload, action:'replace', id:original.id };
  const both = await Promise.allSettled([saveDecision('decision',{...replacement,requestId:nonce()}),saveDecision('decision',{...replacement,requestId:nonce()})]);
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(both.find(x=>x.status==='rejected').reason.code,'DECISION_STALE');
  assert.deepEqual(readWorkflow('decision').decisions.map(d=>d.state),['replaced','current']);
  assert.deepEqual(readWorkflow('other').decisions,[]);
});

test('handoff freezes selected context and deduplicates delivery to the confirmed session', async () => {
  version('handoff','document',1,'main.md',{'main.md':'Published text','extra.md':'Do not send document'});
  const [comment] = await addComment('handoff','document',{v:1,file:'main.md',text:'Review\n# Reference only',from:'local'});
  const sessions = [{id:'verified-claude',title:'Claude review',agent:'claude',canSend:true}];
  const card = await createHandoff('handoff',{slug:'document',v:1,files:['main.md'],comments:[comment.id],scope:'Check report',expected:'Findings',target:sessions[0].id,requestId:nonce()},sessions);
  assert.match(card.text,/> # Reference only/);
  assert.doesNotMatch(card.text,/extra.md/);
  version('handoff','document',2,'main.md',{'main.md':'Newer'});
  let deliveries=0;
  const opts = { getSessions:()=>sessions, send:async (id, {text, nonce})=>{
    assert.equal(id,sessions[0].id);
    assert.equal(text,card.text);
    assert.equal(nonce,card.id);
    deliveries++;
    return {ok:true,transport:'claude-remote',delivery:{state:'queued',label:'Queued'}};
  }};
  await assert.rejects(confirmHandoff('handoff',{id:card.id,action:'send'},{...opts,getSessions:()=>[]}),{code:'TARGET'});
  const [a,b] = await Promise.all([confirmHandoff('handoff',{id:card.id,action:'send'},opts), confirmHandoff('handoff',{id:card.id,action:'send'},opts)]);
  assert.equal(a.status,'submitted');
  assert.equal(b.receipt.state,'queued');
  assert.equal(deliveries,1);
});

test('checklists isolate concurrent items, preserve historical templates, and reset review on new versions', async () => {
  version('template','document',1,'main.md',{'main.md':'Calculation method','results.csv':'id,val\n1,2'});
  const apply = { action:'apply',slug:'document', v:1, template:'data-review',templateRevision:1,requestId:nonce() };
  const original = await saveReview('template',apply);
  const update = {slug:'document',v:1,action:'material',rev:0,passage:'',from:'local'};
  await Promise.all([
    saveReview('template',{...update,entry:'method',file:'main.md',passage:'Calculation',requestId:nonce()}),
    saveReview('template',{...update,entry:'results',file:'results.csv',requestId:nonce()}),
  ]);
  await assert.rejects(saveReview('template',{...update,entry:'method',file:'main.md',requestId:nonce()}),{code:'REVIEW_STALE'});
  await saveReview('template',{...update,action:'verify',rev:1,entry:'results',status:'passed',requestId:nonce()});
  version('template','document',2,'main.md',{'main.md':'Calculation method','results.csv':'id,val\n1,3'});
  const review = await saveReview('template',{...apply,v:2,carry:'1',requestId:nonce()});
  assert.equal(review.rows.find(r=>r.id==='results').status,'pending');
  assert.equal(review.rows.find(r=>r.id==='results').material.changed,true);
  assert.equal(review.rows.find(r=>r.id==='method').material.changed,false);
  assert.equal(readWorkflow('template').reviews[0].rows.find(r=>r.id==='results').status,'passed');
  const tpl = await saveTemplate('template',{title:'Custom',requestId:nonce(),items:[{label:'Check one',required:true}]});
  await saveTemplate('template',{id:tpl.id,revision:1,title:'Custom v2',requestId:nonce(),items:[{label:'Check one'},{label:'Check two'}]});
  assert.equal(readWorkflow('template').templates[0].revisions[0].items.length,1);
  assert.equal(original.template.items.length,4);
});

test('a recreated item never inherits a passed checklist or an old handoff', async () => {
  const project = 'recreated', slug = 'report';
  version(project, slug, 1, 'main.md', { 'main.md': 'Old scope' });
  const apply = { action: 'apply', slug, v: 1, template: 'data-review', templateRevision: 1 };
  const old = await saveReview(project, { ...apply, requestId: nonce() });
  const row = { slug, v: 1, entry: 'method', publication: old.publication };
  await saveReview(project, { ...row, action: 'material', rev: 0, file: 'main.md', requestId: nonce() });
  await saveReview(project, { ...row, action: 'verify', rev: 1, status: 'passed', requestId: nonce() });
  const card = await createHandoff(project, {
    slug, v: 1, files: ['main.md'], scope: 'Review the old scope', expected: 'Notes', requestId: nonce(),
  }, []);

  fs.rmSync(path.join(DATA_DIR, project, slug), { recursive: true });
  version(project, slug, 1, 'main.md', { 'main.md': 'New scope and different file bytes' });
  const recreated = readMeta(project, slug).versions[0];
  assert.equal(reviewMatchesVersion(old, slug, recreated), false);
  assert.equal(handoffCurrent(project, card, []), false);
  await assert.rejects(saveReview(project, { ...row, action: 'verify', rev: 2, status: 'passed', requestId: nonce() }), { code: 'SOURCE' });
  const next = await saveReview(project, { ...apply, requestId: nonce() });
  assert.equal(next.rows.find(r => r.id === 'method').status, 'pending');
  assert.deepEqual(readWorkflow(project).reviews.map(r => r.rows.find(row => row.id === 'method').status), ['passed', 'pending']);
});

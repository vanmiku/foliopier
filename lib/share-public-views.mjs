import { BRAND_NAME, WEBSITE_URL } from './brand.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sanitizeHtml from 'sanitize-html';
import { renderFile, esc } from './render.mjs';
import { fileNavigation, withoutRepeatedTitle } from './views.mjs';
import { t, lang, kindLabel } from './i18n.mjs';
import { kindOf } from './kinds.mjs';
import { shareResourcePath, shareMediaPresent, resolveShareUrl, sanitiseSharedHtml, shareFileSource, originalAllowed, PREVIEW_SHARE_KINDS, SHARE_PDF_KINDS } from './share-resources.mjs';
const APP=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cache=new Map();
let cacheBytes=0;
const MAX_CACHE_BYTES=32*1024*1024;
const data=o=>JSON.stringify(o).replace(/</g,'\\u003c');
const css=()=>['ds.css','app.css'].map(f=>fs.readFileSync(path.join(APP,'static',f),'utf8')).join('\n').replaceAll('/static/','/_share/static/');
// Theme icon for the masthead: a half-filled circle drawn like the workbench's line icons (.ic, stroke 1.8)
const THEME_ICON='<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/></svg>';
// Runs in <head> under the page nonce: the visitor's stored theme applies before first paint, code highlighting follows the
// theme (share-public.js only flips data-theme).
const HEAD_JS="(function(){var d=document.documentElement;try{var m=localStorage.getItem('mydash.share.theme');if(m==='dark'||m==='light')d.dataset.theme=m}catch(e){}"
  +"function hl(){var k=d.dataset.theme==='dark',a=document.getElementById('hl-light'),b=document.getElementById('hl-dark');if(a)a.media=k?'not all':'all';if(b)b.media=k?'all':'not all'}"
  +"hl();if(window.MutationObserver)new MutationObserver(hl).observe(d,{attributes:true,attributeFilter:['data-theme']})})();";
// The thin light masthead (docs/design/round-2.md 5.8): the mark, "Read-only document" and the expiry, nothing from the workbench.
function masthead({label=true,expiresAt=''}={}) {
  return `<header class="fp-share-mast"><a href="${WEBSITE_URL}" class="fp-share-brand" target="_blank" rel="noopener noreferrer" title="${t('Learn about FolioPier AI')}"><img src="/_share/static/icon.svg" alt="" width="24" height="24"><span>${BRAND_NAME}</span></a>${label?`<span class="fp-share-label">${t('Read-only document')}</span>`:''}${expiresAt?`<p class="fp-share-expiry">${t('Expires')} <time data-share-date data-share-expiry datetime="${esc(expiresAt)}">${esc(expiresAt)}</time><span data-share-countdown></span></p>`:''}<button type="button" class="fp-share-theme" data-share-theme aria-label="${t('Appearance')}" title="${t('Appearance')}">${THEME_ICON}</button></header>`;
}
function skeleton({title=t('Document sharing'),body,nonce,config={},mast={},page='reader'}) {
  const strings={
    'Copy code':t('Copy code@@code block'),
    'Copied':t('Copied'),
    'Select and copy the code.':t('Select and copy the code.'),
    'Enlarge image':t('Enlarge image'),
    'Time remaining':t('Time remaining'),
    'Checking connection…':t('Checking connection…'),
    'Access code is incorrect.':t('Access code is incorrect.'),
    'This share is no longer available.':t('This share is no longer available.'),
    'The document has been updated.':t('The document has been updated.'),
    'View update':t('View update'),
    'Close':t('Close'),
    'Your comment was sent.':t('Your comment was sent.'),
    'Your comment was not sent. Your text has been kept.':t('Your comment was not sent. Your text has been kept.'),
    'PDF download failed. Please try again.':t('PDF download failed. Please try again.'),
    'Preparing PDF…':t('Preparing PDF…'),
    'Download PDF':t('Download PDF'),
    'Connection unavailable. Please try again.':t('Connection unavailable. Please try again.'),
    'Too many attempts. Please try again later.':t('Too many attempts. Please try again later.'),
    'Loading PDF…':t('Loading PDF…'),
    '{n} page|{n} pages':t('{n} page|{n} pages'),
    'This page failed to render: {msg}':t('This page failed to render: {msg}')
  };
  const reading=page==='gate'?'':'<link rel="stylesheet" href="/_share/static/reading.css">';
  return `<!doctype html><html lang="${lang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>${esc(title)} · ${BRAND_NAME}</title><link rel="icon" href="/_share/static/icon.svg"><link rel="stylesheet" href="/_share/static/ds.css"><link rel="stylesheet" href="/_share/static/app.css">${reading}<link rel="stylesheet" href="/_share/static/share-public.css"><link rel="stylesheet" id="hl-light" href="/_share/vendor/hljs/github.min.css"><link rel="stylesheet" id="hl-dark" href="/_share/vendor/hljs/github-dark.min.css" media="not all"><script nonce="${nonce}">window.__SHARE=${data(config)};window.__T=${data(strings)};${HEAD_JS}</script><script src="/_share/static/file-nav.js" defer></script><script src="/_share/static/share-public.js" defer></script></head><body class="public-share share-${page}-page">${masthead(mast)}${body}<footer class="share-footer"><a href="${WEBSITE_URL}" target="_blank" rel="noopener noreferrer"><strong>${t('Shared with FolioPier AI')}</strong></a><p>${t('Read, review and share the documents your agents make.')}</p><a href="${WEBSITE_URL}" target="_blank" rel="noopener noreferrer">${t('Learn about FolioPier AI and get started')}</a></footer></body></html>`;
}
export function shareGatePage({id,nonce,unavailable=false}) {
  return skeleton({nonce,page:'gate',mast:{label:!unavailable},config:{id,gate:!unavailable},body:`<main class="share-gate"><h1>${unavailable?t('This share is no longer available.'):t('You received a document share')}</h1><p>${unavailable?t('Please contact the person who shared it.'):t('Enter the access code from the person who shared this document.')}</p>${unavailable?'':`<form data-share-unlock><label for="share-code">${t('Access code')}</label><input id="share-code" class="fp-input" name="code" type="text" inputmode="numeric" autocomplete="off" maxlength="8" pattern="[0-9]{8}" required aria-describedby="share-error"><p id="share-error" class="share-error" role="status"></p><button type="submit" class="btn">${t('View document')}</button></form>`}</main>`});
}
export async function renderSharedFile(r,file,{embed=false}={}) {
  const snapshot=r.snapshot,rel=file||snapshot.main;
  const key=[snapshot.fingerprint,r.id,r.sharePath,r.shareQuery,rel,embed,lang()].join('|');
  const info=snapshot.files.find(f=>f.path===rel),abs=info&&(shareMediaPresent(snapshot,info.path)||shareResourcePath(snapshot,shareFileSource(info)));
  if(!info||!abs)throw Object.assign(new Error('File is unavailable.'),{status:404});
  if(cache.has(key))return cache.get(key).value;
  const options={snapshot,rel,shareId:r.id,sharePath:r.sharePath,shareQuery:r.shareQuery,embed};
  let html,toc=[],needs={};
  if(info.kind==='html'){
    const raw=fs.readFileSync(abs,'utf8');
    const rewriteCss=(text,base)=>text.replace(/@import[^;]+;/gi,'').replace(/url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/gi,(_,url)=>`url("${resolveShareUrl(url,{...options,rel:base,asset:true,embed:true})}")`).replace(/</g,'\\3c ');
    let styles=[...raw.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map(m=>rewriteCss(m[1],rel)).join('\n');
    for(const m of raw.matchAll(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi)){
      try{const p=path.posix.normalize(path.posix.join(path.posix.dirname(rel),decodeURIComponent(m[1].split(/[?#]/)[0])));const f=shareResourcePath(snapshot,p);if(f&&p.endsWith('.css'))styles+='\n'+rewriteCss(fs.readFileSync(f,'utf8'),p);}catch{}
    }
    const safe=sanitizeHtml(raw,{allowedTags:sanitizeHtml.defaults.allowedTags.concat(['img','figure','figcaption','details','summary']),allowedAttributes:{'*':['class','id','style'],img:['src','alt','width','height'],a:['href','title']},allowedSchemes:['data','http','https'],allowedStyles:{'*':{'color':[/^#[\da-f]+$/i,/^[a-z]+$/i],'background-color':[/^#[\da-f]+$/i,/^[a-z]+$/i],'font-size':[/^[\d.]+(?:px|em|rem|%)$/],'text-align':[/^(?:left|right|center|justify)$/]}},transformTags:{'*':(tag,a)=>({tagName:tag,attribs:{...a,...(tag==='img'?{src:resolveShareUrl(a.src,{...options,asset:true,embed:true})}:{}),...(tag==='a'?{href:resolveShareUrl(a.href,options)}:{})}})}});
    const doc=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"><style>${styles}</style>${safe}`;
    html=`<p class="share-hint">${t('Web pages are shown as read-only previews; scripts are disabled.')}</p><iframe class="share-web-preview" sandbox title="${esc(rel)}" srcdoc="${esc(doc)}"></iframe>`;
  }else if(PREVIEW_SHARE_KINDS.has(info.kind)&&info.original){
    html=`<p class="share-hint">${t('This file has no web preview. Use Download original file to open it.')}</p>`;
  }else if(PREVIEW_SHARE_KINDS.has(info.kind)){
    html=`<div class="pdf-view" data-src="${esc((r.sharePath || `/s/${r.id}`) + `/asset?file=${encodeURIComponent(info.preview)}&v=${snapshot.version}${r.shareQuery || ''}`)}"><p class="pdf-status">${t('Loading the layout preview…')}</p></div>`;
  }else{
    const rendered=await renderFile({abs,rel,project:r.project,slug:r.slug,v:snapshot.version,fileSet:new Set(snapshot.resources)});
    html=sanitiseSharedHtml(rendered.html,options);toc=rendered.toc||[];needs=rendered.needs||{};
    if(info.kind==='pdf')html=`<div class="pdf-view" data-src="${esc((r.sharePath || `/s/${r.id}`) + `/asset?file=${encodeURIComponent(rel)}&v=${snapshot.version}${r.shareQuery || ''}`)}"><p class="pdf-status">${t('Loading PDF…')}</p></div>`;
  }
  const value={html,toc,needs,kind:info.kind,rel,original:info.original===true};
  const bytes=Buffer.byteLength(JSON.stringify(value));
  if(bytes<=8*1024*1024){
    if(cache.has(key)){cacheBytes-=cache.get(key).bytes;cache.delete(key);}
    while(cache.size&&(cache.size>=80||cacheBytes+bytes>MAX_CACHE_BYTES)){const oldest=cache.keys().next().value;cacheBytes-=cache.get(oldest).bytes;cache.delete(oldest);}
    cache.set(key,{value,bytes});cacheBytes+=bytes;
  }
  return value;
}
export async function shareReaderPage({share:r,file,nonce,csrf,pdfReady,comments=[],preview=false,navigation=''}) {
  const snapshot=r.snapshot,original=await renderSharedFile(r,file,{embed:preview});
  const shown=original.kind==='md'?withoutRepeatedTitle(original,r.title,'shared-'):original;
  const rendered=preview?{...shown,html:shown.html.replaceAll(`/s/${r.id}/asset?`,`/share-preview/${r.id}/asset?`)}:shown;
  const files=snapshot.files;
  const tabs=files.map(f=>`<a class="tab${f.path===rendered.rel?' on':''}"${f.path===rendered.rel?' aria-current="page"':''} title="${esc(f.path)}" href="${esc((r.sharePath || `/s/${r.id}`) + `?f=${encodeURIComponent(f.path)}${r.shareQuery || ''}`)}"><span class="tab-kind">${esc(kindLabel(f.kind))}</span><span class="tab-name">${esc(f.path)}</span></a>`).join('');
  const canPdf=r.allowPdf&&SHARE_PDF_KINDS.has(rendered.kind)&&!rendered.original;
  // A PDF or a layout preview is handed over as is; only rendered text needs the PDF browser.
  const pdfNow=pdfReady||rendered.kind==='pdf'||PREVIEW_SHARE_KINDS.has(rendered.kind);
  const originalHref=!preview&&originalAllowed(r,rendered)?`${r.sharePath||`/s/${r.id}`}/original?file=${encodeURIComponent(rendered.rel)}&v=${snapshot.version}${r.shareQuery||''}`:'';
  const toc=rendered.toc.map(x=>`<li class="d${x.depth}"><a href="#shared-${esc(x.id)}">${sanitizeHtml(x.text,{allowedTags:[],allowedAttributes:{}})}</a></li>`).join('');
  const config={id:r.id,file:rendered.rel,version:r.packageRevision || snapshot.version,fileVersion:snapshot.version,query:r.shareQuery,expiresAt:r.expiresAt,csrf,mermaid:Boolean(rendered.needs.mermaid),pdf:rendered.kind==='pdf'||(PREVIEW_SHARE_KINDS.has(rendered.kind)&&!rendered.original),gate:false,preview};
  const body=`<main class="share-main fp-read"><header>${navigation}<h1 class="doc-title">${esc(r.title)}</h1><p class="share-meta">${r.publisher?esc(r.publisher)+' · ':''}v${snapshot.version} · ${t('Updated')} <time data-share-date datetime="${esc(snapshot.time||r.createdAt)}">${esc(snapshot.time||r.createdAt)}</time></p><div class="share-actions">${originalHref?`<a class="act" href="${esc(originalHref)}" download>${t('Download original file')}</a>`:''}${canPdf?`<button type="button" class="act" data-share-pdf${pdfNow?'':' disabled'}>${t('Download PDF')}</button>${pdfNow?'':`<small>${t('PDF downloads are not ready on the sharing computer.')}</small>`}`:''}${r.allowComments?`<a class="act" href="#share-comment-panel">${t('Leave a private comment')}</a>`:''}</div><div class="share-update" data-share-update hidden><span>${t('The document has been updated.')}</span><button type="button" class="act" data-share-refresh>${t('View update')}</button><button type="button" class="act" data-share-dismiss>${t('Close')}</button></div><p class="share-status" data-share-status role="status"></p>${files.length>1?fileNavigation(tabs,'shared-document-files'):''}<p class="share-current">${t('File')}: ${esc(rendered.rel)}</p></header><div class="share-reading"><div class="share-document"><div class="sheet kind-${esc(rendered.kind)}">${rendered.html}</div></div>${toc?`<aside class="share-toc" aria-label="${t('Contents')}"><details open><summary>${t('Contents')}</summary><ol>${toc}</ol></details></aside>`:''}</div>${r.allowComments?`<section id="share-comment-panel"><h2>${t('Leave a private comment')}</h2><p class="share-hint">${t('Only you and the person who shared this document can see your comments. Comments do not send instructions to an agent.')}</p><form data-share-comment><label>${t('Name (optional)')}<input class="fp-input" name="nickname" maxlength="60" autocomplete="nickname"></label><label>${t('Comment@@visitor')}<textarea class="fp-input" name="text" maxlength="2000" required></textarea></label><button type="submit" class="btn">${t('Send comment')}</button></form><div class="share-comments">${comments.map(c=>`<article><strong>${esc(c.nickname||t('Anonymous visitor'))}</strong><small>${esc(c.file)} · v${c.version}</small><p>${esc(c.text)}</p></article>`).join('')}</div></section>`:''}</main>`;
  return skeleton({title:r.title,body:preview?body.replaceAll(`/s/${r.id}?`,`/share-preview/${r.id}?`):body,nonce,config,mast:{expiresAt:r.expiresAt}});
}
export async function sharePdfHtml(r,file) {
  const page=await renderSharedFile(r,file,{embed:true});
  // Paper cannot play: name the video or recording instead of printing an empty box.
  const rendered={...page,html:page.html.replace(/<(video|audio)\b[^>]*>[\s\S]*?<\/\1>/g,(all,tag)=>{
    const name=/[?&](?:amp;)?file=([^&"]+)/.exec(all)?.[1];
    return `<p>[${esc(kindLabel(tag))}${name?' · '+esc(path.posix.basename(decodeURIComponent(name))):''}]</p>`;
  })};
  const mermaid=rendered.needs.mermaid?`<script>${fs.readFileSync(path.join(APP,'node_modules','mermaid','dist','mermaid.min.js'),'utf8').replace(/<\/script/gi,'<\\/script')}</script><script>mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral'});window.__shareDiagramsReady=mermaid.run({querySelector:'.mermaid'}).catch(()=>{});</script>`:'';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>${css()}body{padding:0;color:#18191b;background:white;font-family:var(--fp-font-ui)}.sheet{border:0;box-shadow:none;padding:0}.prose{font-size:12pt}pre,table,img{max-width:100%}thead{display:table-header-group}tr,img{break-inside:avoid}.prose h1,.prose h2,.prose h3{break-after:avoid}a{color:#304be9}footer{margin-top:24pt;color:#666;font-size:9pt}</style></head><body><h1>${esc(r.title)}</h1><p>${esc(file)} · v${r.snapshot.version} · ${esc(r.snapshot.time||'')}</p>${rendered.html}<footer>${BRAND_NAME} · ${t('Shared with FolioPier AI')}</footer>${mermaid}</body></html>`;
}

export function packageReaderEntry(r, id, sharePath) {
  const entry = r.package.entries.find(e => e.id === id);
  return entry && { ...r, project: entry.snapshot.project, slug: entry.snapshot.slug, title: entry.title,
    snapshot: entry.snapshot, main: entry.snapshot.main, sharePath,
    shareQuery: `&entry=${entry.id}&rev=${r.package.revision}`, packageRevision: r.package.revision };
}

export function packageDirectory(r, { nonce, sharePath = `/s/${r.id}`, preview = false, stale = false }) {
  const href = (e, f) => esc(`${sharePath}?entry=${e.id}&rev=${r.package.revision}${f ? '&f='+encodeURIComponent(f) : ''}`);
  const changes = { added: t('Added to this package'), updated: t('Updated in this package') };
  const rows = r.package.entries.map(e => `<li><p><a href="${href(e)}">${esc(e.title)}</a><span class="share-package-meta">v${e.snapshot.version}${e.change ? ' · '+changes[e.change] : ''}</span></p><ul class="share-package-files">${e.snapshot.files.map(f => `<li><a href="${href(e, f.path)}">${esc(f.path)}</a></li>`).join('')}</ul>${preview ? `<details><summary>${t('Approved resources')}</summary><ul>${e.snapshot.resources.map(f => `<li>${esc(f)}</li>`).join('')}</ul></details>` : ''}</li>`).join('');
  const body = `<main class="share-main share-package fp-read"><header><h1 class="doc-title">${esc(r.title)}</h1><p class="share-meta">${t('Revision {n}', { n: r.package.revision })}</p>${r.description ? `<p class="share-description">${esc(r.description)}</p>` : ''}${stale ? `<p class="share-stale" role="status">${t('This package has been updated. Choose a document below to open the current revision.')}</p>` : ''}<div class="share-update" data-share-update hidden><span>${t('The document has been updated.')}</span> <a href="${esc(sharePath)}">${t('View update')}</a></div></header><ol class="package-directory">${rows}</ol>${r.package.removed.length ? `<section class="share-removed"><p>${t('Removed from this package')}</p><ul>${r.package.removed.map(s => `<li>${esc(s)}</li>`).join('')}</ul></section>` : ''}</main>`;
  return skeleton({ title: r.title, nonce, config: { id: r.id, version: r.package.revision, expiresAt: r.expiresAt, preview }, mast: { expiresAt: r.expiresAt }, body });
}

export async function packageReaderPage(r, url, { nonce, csrf = '', pdfReady = false, sharePath = `/s/${r.id}`, preview = false }) {
  const id = url.searchParams.get('entry');
  const stale = url.searchParams.has('rev') && Number(url.searchParams.get('rev')) !== r.package.revision;
  if (!id || stale) return { status: stale ? 409 : 200, html: packageDirectory(r, { nonce, sharePath, preview, stale }) };
  if (Number(url.searchParams.get('rev')) !== r.package.revision) return null;
  const entry = packageReaderEntry(r, id, sharePath);
  if (!entry) return null;
  const next = r.package.entries[r.package.entries.findIndex(e => e.id === id) + 1];
  const navigation = `<nav class="share-package-nav" aria-label="${t('Package contents')}"><a href="${esc(sharePath)}">${t('Package contents')}</a>${next ? `<a href="${esc(sharePath + '?entry=' + next.id + '&rev=' + r.package.revision)}">${t('Next document')}</a>` : ''}</nav>`;
  return { status: 200, html: await shareReaderPage({ share: entry, file: url.searchParams.get('f') || entry.main, nonce, csrf, pdfReady, preview, navigation }) };
}

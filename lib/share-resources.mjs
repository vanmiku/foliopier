// An explicit, immutable resource boundary for the public reader. Never fetch URLs.
import { formerHost } from './own-links.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { cjkFriendly } from './markdown-cjk.mjs';
import { HOME, DATA_DIR, readMeta, readConfig } from './store.mjs';
import { kindOf, mimeOf } from './kinds.mjs';
import { findSecrets } from './secrets.mjs';
import { t } from './i18n.mjs';
import { decodeText } from './text-decode.mjs';
import { publicMarkdown, FRONT_MATTER } from './share-markdown.mjs';
import { isTodoLang } from './todo.mjs';

export const SHARE_MAX_BYTES = 20 * 1024 * 1024;
// Video and audio count separately: they are streamed from disk, never held in memory.
export const SHARE_MAX_MEDIA_BYTES = 200 * 1024 * 1024;
export const MEDIA_SHARE_KINDS = new Set(['video','audio']);
export const SHARE_KINDS = new Set(['md','pdf','image','html','table','sheet','docx','json','code','text',...MEDIA_SHARE_KINDS]);
// What the asset routes may answer with. Scripts and styles from items never go out as files.
export const SHARE_ASSET_TYPE = /^(?:(?:image|font|video|audio)\/|application\/pdf$)/;
// Slides and other Office documents reach visitors as their PDF layout preview
// (`_preview/<path>.pdf`, written at publish); the original file, with its
// speaker notes and hidden slides, stays out. Without a PDF preview the owner
// can still share the original, which visitors can only download.
export const PREVIEW_SHARE_KINDS = new Set(['slides','doc']);
// Kinds a visitor may download as PDF (the reader button and the /pdf route).
export const SHARE_PDF_KINDS = new Set(['md','text','code','json','table','sheet','docx','pdf',...PREVIEW_SHARE_KINDS]);
// Only the preview publishing wrote for this very file: `_preview/<path>.pdf`,
// or the same under a `repair-<uuid>/` folder after a preview repair.
const pdfPreview = f => {
  const p = f?.preview;
  if (typeof p !== 'string' || !safeShareRel(p)) return null;
  const own = p === `_preview/${f.path}.pdf` || (p.startsWith('_preview/repair-') && /^_preview\/repair-[0-9a-f-]{36}\//.test(p) && p.slice(p.indexOf('/', 9) + 1) === `${f.path}.pdf`);
  return own ? p : null;
};
export function shareableFile(f) {
  const kind = kindOf(f.path);
  return SHARE_KINDS.has(kind) || PREVIEW_SHARE_KINDS.has(kind);
}
// An Office document without its own PDF preview: shared as the original file.
export const sharedAsOriginal = f => PREVIEW_SHARE_KINDS.has(kindOf(f.path)) && !pdfPreview(f);
// Plain-text files a visitor may download as files, when the share allows it.
// Office originals stay out: they can carry notes, comments and tracked changes.
export const SHARE_ORIGINAL_KINDS = new Set(['md','text','code','json','table']);
// What a visitor downloads, read once and checked against the snapshot.
// Markdown is cleaned to what the reader shows (lib/share-markdown.mjs).
// Whether a visitor of share r may download this file as it is.
export function originalAllowed(r, entry) {
  return (entry?.original === true && PREVIEW_SHARE_KINDS.has(entry.kind)) || (Boolean(r?.allowOriginal) && SHARE_ORIGINAL_KINDS.has(entry?.kind));
}
export function shareOriginalBytes(snapshot, entry) {
  if (entry?.original === true && PREVIEW_SHARE_KINDS.has(entry.kind)) return shareResourceBytes(snapshot, entry.path);
  if (!SHARE_ORIGINAL_KINDS.has(entry?.kind)) return null;
  const bytes = shareResourceBytes(snapshot, entry.path);
  if (!bytes || entry.kind !== 'md') return bytes;
  const keep = (url, tag, attr) => resolveShareUrl(url, { snapshot, rel: entry.path, shareId: 'download',
    ...(['video', 'audio', 'source'].includes(tag) ? { asset: true, media: attr === 'src' } : {}) }) !== '';
  return Buffer.from(publicMarkdown(decodeText(bytes), keep));
}
// The resource a visitor actually reads for a selected file.
export const shareFileSource = entry => !PREVIEW_SHARE_KINDS.has(entry.kind) || entry.original === true ? entry.path : pdfPreview(entry);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
// The hash of a video or audio file, read in pieces and remembered for exactly this file (a player asks for many ranges).
// Any write changes the identity, so a changed file is hashed again.
const mediaHashes = new Map(), mediaPending = new Map();
const mediaId = st => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
function rememberMedia(id, digest) {
  if (mediaHashes.size >= 500) mediaHashes.delete(mediaHashes.keys().next().value);
  mediaHashes.set(id, digest);
  return digest;
}
// For building a snapshot (the owner's actions, a new version).
function mediaDigest(abs) {
  const fd = fs.openSync(abs, 'r');
  try {
    const id = mediaId(fs.fstatSync(fd, { bigint: true })), known = mediaHashes.get(id);
    if (known) return known;
    const h = crypto.createHash('sha256'), chunk = Buffer.allocUnsafe(1024 * 1024);
    for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0;) h.update(chunk.subarray(0, n));
    const digest = h.digest('hex');
    return mediaId(fs.fstatSync(fd, { bigint: true })) === id ? rememberMedia(id, digest) : digest;
  } finally { fs.closeSync(fd); }
}
// For visitors: read off the main thread, one file at a time, and only once however many ranges are waiting for it.
let mediaQueue = Promise.resolve();
function handleDigest(handle, id) {
  if (mediaHashes.has(id)) return mediaHashes.get(id);
  if (mediaPending.has(id)) return mediaPending.get(id);
  const task = mediaQueue.then(async () => {
    const h = crypto.createHash('sha256'), chunk = Buffer.allocUnsafe(1024 * 1024);
    for (let at = 0, n; (n = (await handle.read(chunk, 0, chunk.length, at)).bytesRead) > 0; at += n) h.update(chunk.subarray(0, n));
    const digest = h.digest('hex');
    return mediaId(await handle.stat({ bigint: true })) === id ? rememberMedia(id, digest) : digest;
  }).finally(() => mediaPending.delete(id));
  mediaPending.set(id, task); mediaQueue = task.catch(() => {});
  return task;
}
// A shared video or audio file, opened and checked: what is streamed comes from this very file, even if another takes its place.
// The caller closes the handle (sendFile does). null when it is not in the share or has changed.
export async function openShareMedia(snapshot, rel) {
  const abs = isMedia(rel) ? resourceFile(snapshot, rel) : null;
  if (!abs) return null;
  let handle, ok = false;
  try {
    handle = await fs.promises.open(abs, 'r');
    ok = await handleDigest(handle, mediaId(await handle.stat({ bigint: true }))) === snapshot.digests[rel];
    return ok ? { abs, handle } : null;
  } catch { return null; } finally { if (!ok) await handle?.close().catch(() => {}); }
}
const isMedia = rel => MEDIA_SHARE_KINDS.has(kindOf(rel));
const fail = (code, message = code) => { throw Object.assign(new Error(message), { code, status: 400 }); };
function safePart(s) { return typeof s === 'string' && s.length > 0 && s.length <= 120 && !/[/\\:\x00-\x1f]/.test(s) && !s.startsWith('.'); }
export function safeShareRel(s) {
  return typeof s === 'string' && s.length <= 600 && s.split('/').every(safePart) && !path.posix.isAbsolute(s);
}
function sourcePath(project, slug, version, rel) {
  if (!safePart(project) || !safePart(slug) || !Number.isInteger(version) || version < 1 || !safeShareRel(rel)) return null;
  let cursor = DATA_DIR;
  try {
    for (const segment of [project, slug, `v${version}`, ...rel.split('/')]) {
      cursor = path.join(cursor, segment);
      if (fs.lstatSync(cursor).isSymbolicLink()) return null;
    }
    return fs.statSync(cursor).isFile() ? cursor : null;
  } catch { return null; }
}
function relativeResource(value, rel) {
  if (!value || /^(?:[a-z][a-z\d+.-]*:|\/|#|\\)/i.test(value)) return null;
  try {
    const decoded = decodeURIComponent(value.split(/[?#]/)[0]);
    const p = path.posix.normalize(path.posix.join(path.posix.dirname(rel), decoded));
    return safeShareRel(p) ? p : null;
  } catch { return null; }
}
// The raw HTML of a Markdown document as the page shows it: tags inside code are text there, a ```todo block is Markdown.
function rawHtml(text) {
  return new Marked(cjkFriendly(), { gfm: true, renderer: { image: () => '', code: ({ text, lang }) => isTodoLang(lang) ? rawHtml(text) : '' } }).parse(text);
}
// The videos, recordings and cover pictures a page's players use. A <source> counts only inside a player.
function playerRefs(html, rel) {
  const seen = [], refs = [];
  const clean = sanitizeHtml(html, { allowedTags: ['video', 'audio', 'source'], allowedAttributes: { '*': ['data-n'] }, selfClosing: ['source'],
    transformTags: { '*': (tag, a) => ({ tagName: tag, attribs: { 'data-n': String(seen.push({ tag, a }) - 1) } }) } });
  for (const [player] of clean.matchAll(/<(video|audio)\b[\s\S]*?<\/\1>/g)) for (const [, n] of player.matchAll(/data-n="(\d+)"/g)) {
    const { tag, a } = seen[n], src = relativeResource(a.src, rel), poster = tag === 'video' ? relativeResource(a.poster, rel) : null;
    if (src && isMedia(src)) refs.push(src);
    if (poster && kindOf(poster) === 'image') refs.push(poster);
  }
  return refs;
}
function embeddedRefs(text, rel, kind, media) {
  const refs = new Set();
  // An image tag pointing at a video shows nothing to visitors.
  const add = value => { const p=relativeResource(value,rel); if(p&&!isMedia(p))refs.add(p); };
  // 前置属性块读者看不到，里面写的图片也不该跟着分享出去
  if (kind === 'md') text = text.replace(/^\uFEFF/, '').replace(FRONT_MATTER, '');
  if (kind === 'md') {
    const marked = new Marked(cjkFriendly());
    marked.walkTokens(marked.lexer(text), token => { if(token.type==='image')add(token.href); });
    text = rawHtml(text);
    // Web pages are shown in a frame that cannot load files, so only Markdown brings its videos along.
    if (media) for (const p of playerRefs(text, rel)) refs.add(p);
  }
  if (kind === 'md' || kind === 'html') sanitizeHtml(text, {
    allowedTags: ['img','link'], allowedAttributes: { img:['src'],link:['rel','href'] },
    transformTags: {
      img: (tag, a) => { add(a.src); return {tagName:tag,attribs:a}; },
      link: (tag,a) => { if(a.rel==='stylesheet')add(a.href);return {tagName:tag,attribs:a}; },
    },
  });
  if (kind === 'css') for (const m of text.matchAll(/url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/gi)) add(m[1]);
  return [...refs];
}
// originals: the Office files the owner explicitly chose to share as originals.
// media: false leaves out the videos, recordings and cover pictures of a document's players, as shares made before they were supported did.
export function buildShareSnapshot({ project, slug, files, main, version, approvedResources, originals = [], media = true }) {
  if (!safePart(project)||!safePart(slug)) fail('INVALID_FILE');
  const meta=readMeta(project,slug);
  if(!meta?.versions?.length) fail('SOURCE_MISSING');
  const ver=meta.versions.find(v=>v.v===version);
  if(!ver)fail('SOURCE_MISSING');
  if(!Array.isArray(files)||!files.length||files.length>128||!files.includes(main))fail('INVALID_FILE');
  const byPath=new Map(ver.files.map(f=>[f.path,f]));
  const selected=[...new Set(files)];
  const resources=new Set(), digests={}, selectedFiles=[];
  const entries=[];let totalSize=0,mediaSize=0;
  // derived: a preview written next to the version's files, not listed in them
  const add=(rel,dependent=false,derived=false)=>{
    if(resources.has(rel))return;
    if(!safeShareRel(rel))fail('INVALID_FILE');
    const info=byPath.get(rel),abs=sourcePath(project,slug,version,rel);
    // 文章里引用、却没有发布进来的图片：留在外面（读者看到的和工作台一样是缺图），不让整份分享失败
    if((!info&&!derived)||!abs){if(dependent)return;fail(rel===main||derived?'FILE_MISSING':'INVALID_FILE');}
    const kind=kindOf(rel), ext=path.posix.extname(rel).toLowerCase();
    if(dependent&&MEDIA_SHARE_KINDS.has(kind)&&!media)return;
    if(dependent&&!['image',...MEDIA_SHARE_KINDS].includes(kind)&&!['.css','.woff','.woff2','.ttf','.otf'].includes(ext))return;
    if(MEDIA_SHARE_KINDS.has(kind)){
      const size=fs.statSync(abs).size;
      mediaSize+=size;
      if(mediaSize>SHARE_MAX_MEDIA_BYTES||resources.size>=256)fail('TOO_LARGE');
      resources.add(rel);digests[rel]=mediaDigest(abs);entries.push({dest:rel,content:Buffer.alloc(0)});
      return;
    }
    const b=fs.readFileSync(abs);
    totalSize+=b.length;
    if(totalSize>SHARE_MAX_BYTES||resources.size>=256)fail('TOO_LARGE');
    if(!['image','pdf','sheet','docx',...PREVIEW_SHARE_KINDS].includes(kind)&&b.length>2*1024*1024)fail('TOO_LARGE');
    resources.add(rel);digests[rel]=hash(b);entries.push({dest:rel,content:b});
    const nestedKind=ext==='.css'?'css':kind;
    if(['md','html','css'].includes(nestedKind))for(const ref of embeddedRefs(b.toString('utf8'),rel,nestedKind,media))add(ref,true);
  };
  for(const rel of selected){
    const kind=kindOf(rel);
    if(PREVIEW_SHARE_KINDS.has(kind)){
      if(!safeShareRel(rel))fail('INVALID_FILE');
      const f=byPath.get(rel);
      if(!f)fail(rel===main?'FILE_MISSING':'INVALID_FILE');
      const preview=pdfPreview(f);
      if(preview){add(preview,false,true);selectedFiles.push({path:rel,kind,size:f.size,preview});}
      else{if(!Array.isArray(originals)||!originals.includes(rel))fail('ORIGINAL_NOT_CONFIRMED');add(rel);selectedFiles.push({path:rel,kind,size:f.size,original:true});}
      continue;
    }
    if(!SHARE_KINDS.has(kind))fail('UNSUPPORTED_FILE');
    add(rel);
    const f=byPath.get(rel);
    selectedFiles.push({path:rel,kind,size:f.size});
  }
  if(approvedResources){
    // A selected file's own preview is that file, not a new resource to approve.
    // An Office original is: a deck shared as its PDF must not go out whole
    // because a later version lost its preview.
    const originals=new Set(selectedFiles.filter(f=>f.original).map(f=>f.path));
    const approved=new Set([...approvedResources,...selected.filter(p=>!originals.has(p)),...selectedFiles.map(f=>f.preview).filter(Boolean)]);
    if([...resources].some(p=>!approved.has(p)))fail('NEW_RESOURCES');
  }
  if(findSecrets(entries).length)fail('SENSITIVE_FILE');
  return {project,slug,version,main,files:selectedFiles,resources:[...resources],digests,totalSize:totalSize+mediaSize,time:ver.time,...(media?{media:true}:{}),
    fingerprint:hash(Buffer.from(JSON.stringify([version,selected,[...resources].map(p=>[p,digests[p]])])))};
}
function resourceFile(snapshot, rel) {
  if(!snapshot?.resources?.includes(rel))return null;
  return snapshot.copy
    ? (/^[a-f0-9]{32}\/[a-f0-9]{32}\/[a-f0-9]{32}$/.test(snapshot.copy) && safeShareRel(rel) ? path.join(HOME, 'state', 'packages', snapshot.copy, rel) : null)
    : sourcePath(snapshot.project,snapshot.slug,snapshot.version,rel);
}
// Where a shared file is, without checking its content: for a page that only names a video (openShareMedia checks it when it plays).
export const shareMediaPresent = (snapshot, rel) => isMedia(rel) ? resourceFile(snapshot, rel) : null;
export function shareResourcePath(snapshot, rel) {
  const abs = resourceFile(snapshot, rel);
  if(!abs)return null;
  try{return (isMedia(rel)?mediaDigest(abs):hash(fs.readFileSync(abs)))===snapshot.digests[rel]?abs:null;}catch{return null;}
}
// The bytes themselves, so nothing can change between the check and the use.
export function shareResourceBytes(snapshot, rel) {
  const abs = resourceFile(snapshot, rel);
  if(!abs)return null;
  try{const b=fs.readFileSync(abs);return hash(b)===snapshot.digests[rel]?b:null;}catch{return null;}
}
export function resolveShareUrl(value,{snapshot,rel,shareId,sharePath = `/s/${encodeURIComponent(shareId)}`,shareQuery = '',asset=false,embed=false,media=false}) {
  if(!value)return '';
  if(/^https?:\/\//i.test(value)){
    const cfg=readConfig(),hosts=new Set(['localhost','127.0.0.1',...(cfg.tailnetNames||[])]);
    for(const candidate of [cfg.baseUrl,cfg.httpsUrl,cfg.sharing?.publicUrl,...(cfg.allowedHosts||[])])try{hosts.add(new URL(candidate.includes('://')?candidate:'http://'+candidate).hostname.toLowerCase());}catch{}
    try{const u=new URL(value);if(hosts.has(u.hostname.toLowerCase())||formerHost(u.hostname,cfg)){
      if(u.pathname.startsWith('/s/'))return asset?'':u.href;
      value=u.pathname+u.search+u.hash;
    }}catch{return '';}
  }
  if(value.startsWith('#'))return asset?'':`#shared-${value.slice(1)}`;
  const prefix=`/f/${encodeURIComponent(snapshot.project)}/${encodeURIComponent(snapshot.slug)}/v${snapshot.version}/`;
  let p;
  if(value.startsWith(prefix)) { try{p=decodeURIComponent(value.slice(prefix.length).split(/[?#]/)[0]);}catch{return '';} }
  else if(value.split(/[?#]/)[0].replace(/\/$/,'')===`/p/${encodeURIComponent(snapshot.project)}/${encodeURIComponent(snapshot.slug)}`) {
    try{p=new URL(value,'http://share.invalid').searchParams.get('f')||snapshot.main;}catch{return '';}
  } else if(/^https?:\/\//i.test(value)&&!asset) {
    try{const u=new URL(value);if(/^(localhost|127\.|0\.|10\.|192\.168\.|100\.|\[|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname))return '';return u.href;}catch{return '';}
  } else if(/^mailto:/i.test(value)&&!asset)return value;
  else p=relativeResource(value,rel);
  if(!p)return '';
  // A selected file opens in the reader; slides have no resource of their own.
  if(!asset&&snapshot.files.some(f=>f.path===p))return `${sharePath}?f=${encodeURIComponent(p)}${shareQuery}`;
  if(!snapshot.resources.includes(p))return '';
  const kind=kindOf(p);
  if(asset&&(media?!MEDIA_SHARE_KINDS.has(kind):kind!=='image'&&!/\.(woff2?|ttf|otf)$/i.test(p)))return '';
  if(embed&&!media){
    // Never copy a whole video into a page: a link to one leads nowhere in a PDF.
    if(MEDIA_SHARE_KINDS.has(kind))return '';
    const abs=shareResourcePath(snapshot,p);if(!abs)return '';
    return `data:${mimeOf(p).split(';')[0]};base64,${safeAssetBytes(abs,p).toString('base64')}`;
  }
  return `${sharePath}/asset?file=${encodeURIComponent(p)}&v=${snapshot.version}${shareQuery}`;
}
export function safeAssetBytes(abs, rel) {
  const bytes=fs.readFileSync(abs);
  if(/\.svg$/i.test(rel))return Buffer.from(sanitizeHtml(bytes.toString('utf8'),{
    allowedTags:['svg','g','path','rect','circle','ellipse','line','polyline','polygon','text','tspan','defs','linearGradient','radialGradient','stop','clipPath','title','desc'],
    allowedAttributes:{'*':['viewBox','xmlns','width','height','x','y','x1','x2','y1','y2','cx','cy','r','rx','ry','d','points','fill','stroke','stroke-width','transform','opacity','offset','stop-color','font-size','font-family','text-anchor','id']},
    parser:{lowerCaseTags:false,lowerCaseAttributeNames:false},
    transformTags:{'*':(tag,a)=>({tagName:tag,attribs:{...Object.fromEntries(Object.entries(a).filter(([,v])=>!/(?:url\(|https?:|data:|javascript:)/i.test(v))),...(tag==='svg'?{xmlns:'http://www.w3.org/2000/svg'}:{})}})},
  }));
  if(kindOf(rel)==='image') {
    const good=/\.(png)$/i.test(rel)?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      :/\.jpe?g$/i.test(rel)?bytes[0]===255&&bytes[1]===216
      :/\.gif$/i.test(rel)?/^GIF8[79]a/.test(bytes.subarray(0,6).toString())
      :/\.webp$/i.test(rel)?bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'
      :/\.(avif|heic)$/i.test(rel)?bytes.subarray(4,8).toString()==='ftyp'
      :/\.bmp$/i.test(rel)?bytes.subarray(0,2).toString()==='BM'
      :/\.ico$/i.test(rel)?bytes.subarray(0,4).equals(Buffer.from([0,0,1,0])):false;
    if(!good)fail('INVALID_IMAGE');
  }
  return bytes;
}
export function sanitiseSharedHtml(html,options) {
  const allowedTags=sanitizeHtml.defaults.allowedTags.concat(['img','figure','figcaption','article','details','summary','pre','kbd','samp','input','video','audio','source']);
  const player=['src','controls','playsinline','preload','loop','muted'];
  const clean=sanitizeHtml(html,{
    selfClosing:[...sanitizeHtml.defaults.selfClosing,'source'],
    allowedTags, allowedAttributes:{video:[...player,'poster','width','height'],audio:player,source:['src','type'],'*':['class','id'],img:['src','alt','width','height','loading'],a:['href','title','rel','target','aria-hidden','tabindex'],td:['colspan','rowspan'],th:['colspan','rowspan','scope'],input:['type','checked','disabled']},
    allowedClasses:{'*':['anchor','frontmatter','prose','docx','table-wrap','cell-s','cell-m','cell-l','data','code','standalone','hljs','mermaid-wrap','mermaid','shot','trunc','media','audio-wrap','audio-name',/^hljs-/,/^language-/]},
    allowedSchemes:['http','https','mailto','data'],allowProtocolRelative:false,
    exclusiveFilter:frame=>frame.attribs.class?.split(/\s+/).includes('frontmatter'),
    transformTags:{'*':(tag,a)=>{
      const out={...a};
      if(out.id)out.id='shared-'+out.id;
      if(tag==='a'){out.href=resolveShareUrl(a.href,options);out.rel='noopener noreferrer';if(/^https?:/.test(out.href))out.target='_blank';else delete out.target;}
      if(tag==='img'){out.src=resolveShareUrl(a.src,{...options,asset:true});out.loading='lazy';}
      if(['video','audio','source'].includes(tag)){
        const src=a.src?resolveShareUrl(a.src,{...options,asset:true,media:true}):'';
        if(src)out.src=src;else delete out.src;
      }
      if(tag==='video'||tag==='audio'){out.controls='';out.preload='metadata';}
      if(tag==='video'){
        out.playsinline='';
        const poster=a.poster?resolveShareUrl(a.poster,{...options,asset:true}):'';
        if(poster)out.poster=poster;else delete out.poster;
      }
      if(tag==='input'){out.type='checkbox';out.disabled='';delete out.id;}
      return {tagName:tag,attribs:out};
    }},
  });
  // A player with nothing to play: the file was not published, sits elsewhere, or the share is older than its videos.
  // Browsers hide any other text inside a player, so it does not go out either.
  return clean.replace(/<(video|audio)\b([^>]*)>([\s\S]*?)<\/\1>/g,(all,tag,attrs,inner)=>
    /\ssrc="/.test(attrs)||/<source\b[^>]*\ssrc="/.test(inner)?`<${tag}${attrs}>${(inner.match(/<source\b[^>]*>/g)||[]).join('')}</${tag}>`:`<p class="share-hint">${tag==='video'?t('This video is not included in the share.'):t('This audio is not included in the share.')}</p>`);
}

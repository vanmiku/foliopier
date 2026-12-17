// An explicit, immutable resource boundary for the public reader. Never fetch URLs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { cjkFriendly } from './markdown-cjk.mjs';
import { HOME, DATA_DIR, readMeta, readConfig } from './store.mjs';
import { kindOf, mimeOf } from './kinds.mjs';
import { findSecrets } from './secrets.mjs';
import { decodeText } from './text-decode.mjs';
import { publicMarkdown, FRONT_MATTER } from './share-markdown.mjs';

export const SHARE_MAX_BYTES = 20 * 1024 * 1024;
export const SHARE_KINDS = new Set(['md','pdf','image','html','table','sheet','docx','json','code','text']);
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
  const keep = url => resolveShareUrl(url, { snapshot, rel: entry.path, shareId: 'download' }) !== '';
  return Buffer.from(publicMarkdown(decodeText(bytes), keep));
}
// The resource a visitor actually reads for a selected file.
export const shareFileSource = entry => !PREVIEW_SHARE_KINDS.has(entry.kind) || entry.original === true ? entry.path : pdfPreview(entry);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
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
function embeddedRefs(text, rel, kind) {
  const refs = new Set();
  const add = value => { const p=relativeResource(value,rel); if(p)refs.add(p); };
  // 前置属性块读者看不到，里面写的图片也不该跟着分享出去
  if (kind === 'md') text = text.replace(/^\uFEFF/, '').replace(FRONT_MATTER, '');
  if (kind === 'md') {
    const marked = new Marked(cjkFriendly());
    marked.walkTokens(marked.lexer(text), token => { if(token.type==='image')add(token.href); });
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
export function buildShareSnapshot({ project, slug, files, main, version, approvedResources, originals = [] }) {
  if (!safePart(project)||!safePart(slug)) fail('INVALID_FILE');
  const meta=readMeta(project,slug);
  if(!meta?.versions?.length) fail('SOURCE_MISSING');
  const ver=meta.versions.find(v=>v.v===version);
  if(!ver)fail('SOURCE_MISSING');
  if(!Array.isArray(files)||!files.length||files.length>128||!files.includes(main))fail('INVALID_FILE');
  const byPath=new Map(ver.files.map(f=>[f.path,f]));
  const selected=[...new Set(files)];
  const resources=new Set(), digests={}, selectedFiles=[];
  const entries=[];let totalSize=0;
  // derived: a preview written next to the version's files, not listed in them
  const add=(rel,dependent=false,derived=false)=>{
    if(resources.has(rel))return;
    if(!safeShareRel(rel))fail('INVALID_FILE');
    const info=byPath.get(rel),abs=sourcePath(project,slug,version,rel);
    // 文章里引用、却没有发布进来的图片：留在外面（读者看到的和工作台一样是缺图），不让整份分享失败
    if((!info&&!derived)||!abs){if(dependent)return;fail(rel===main||derived?'FILE_MISSING':'INVALID_FILE');}
    const kind=kindOf(rel), ext=path.posix.extname(rel).toLowerCase();
    if(dependent&&!['image'].includes(kind)&&!['.css','.woff','.woff2','.ttf','.otf'].includes(ext))return;
    const b=fs.readFileSync(abs);
    totalSize+=b.length;
    if(totalSize>SHARE_MAX_BYTES||resources.size>=256)fail('TOO_LARGE');
    if(!['image','pdf','sheet','docx',...PREVIEW_SHARE_KINDS].includes(kind)&&b.length>2*1024*1024)fail('TOO_LARGE');
    resources.add(rel);digests[rel]=hash(b);entries.push({dest:rel,content:b});
    const nestedKind=ext==='.css'?'css':kind;
    if(['md','html','css'].includes(nestedKind))for(const ref of embeddedRefs(b.toString('utf8'),rel,nestedKind))add(ref,true);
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
  return {project,slug,version,main,files:selectedFiles,resources:[...resources],digests,totalSize,time:ver.time,
    fingerprint:hash(Buffer.from(JSON.stringify([version,selected,[...resources].map(p=>[p,digests[p]])])))};
}
function resourceFile(snapshot, rel) {
  if(!snapshot?.resources?.includes(rel))return null;
  return snapshot.copy
    ? (/^[a-f0-9]{32}\/[a-f0-9]{32}\/[a-f0-9]{32}$/.test(snapshot.copy) && safeShareRel(rel) ? path.join(HOME, 'state', 'packages', snapshot.copy, rel) : null)
    : sourcePath(snapshot.project,snapshot.slug,snapshot.version,rel);
}
export function shareResourcePath(snapshot, rel) {
  const abs = resourceFile(snapshot, rel);
  if(!abs)return null;
  try{return hash(fs.readFileSync(abs))===snapshot.digests[rel]?abs:null;}catch{return null;}
}
// The bytes themselves, so nothing can change between the check and the use.
export function shareResourceBytes(snapshot, rel) {
  const abs = resourceFile(snapshot, rel);
  if(!abs)return null;
  try{const b=fs.readFileSync(abs);return hash(b)===snapshot.digests[rel]?b:null;}catch{return null;}
}
export function resolveShareUrl(value,{snapshot,rel,shareId,sharePath = `/s/${encodeURIComponent(shareId)}`,shareQuery = '',asset=false,embed=false}) {
  if(!value)return '';
  if(/^https?:\/\//i.test(value)){
    const cfg=readConfig(),hosts=new Set(['localhost','127.0.0.1',...(cfg.tailnetNames||[])]);
    for(const candidate of [cfg.baseUrl,cfg.httpsUrl,cfg.sharing?.publicUrl,...(cfg.allowedHosts||[])])try{hosts.add(new URL(candidate.includes('://')?candidate:'http://'+candidate).hostname.toLowerCase());}catch{}
    try{const u=new URL(value);if(hosts.has(u.hostname.toLowerCase())){
      if(u.pathname.startsWith('/s/'))return asset?'':u.href;
      value=u.pathname+u.search+u.hash;
    }}catch{return '';}
  }
  if(value.startsWith('#'))return asset?'':`#shared-${value.slice(1)}`;
  const prefix=`/f/${encodeURIComponent(snapshot.project)}/${encodeURIComponent(snapshot.slug)}/v${snapshot.version}/`;
  let p;
  if(value.startsWith(prefix)) { try{p=decodeURIComponent(value.slice(prefix.length).split(/[?#]/)[0]);}catch{return '';} }
  else if(value.startsWith(`/p/${encodeURIComponent(snapshot.project)}/${encodeURIComponent(snapshot.slug)}`)) {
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
  if(asset&&kind!=='image'&&!/\.(woff2?|ttf|otf)$/i.test(p))return '';
  if(embed){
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
  const allowedTags=sanitizeHtml.defaults.allowedTags.concat(['img','figure','figcaption','article','details','summary','pre','kbd','samp','input']);
  return sanitizeHtml(html,{
    allowedTags, allowedAttributes:{'*':['class','id'],img:['src','alt','width','height','loading'],a:['href','title','rel','target','aria-hidden','tabindex'],td:['colspan','rowspan'],th:['colspan','rowspan','scope'],input:['type','checked','disabled']},
    allowedClasses:{'*':['anchor','frontmatter','prose','docx','table-wrap','data','code','standalone','hljs','mermaid-wrap','mermaid','shot','trunc',/^hljs-/,/^language-/]},
    allowedSchemes:['http','https','mailto','data'],allowProtocolRelative:false,
    exclusiveFilter:frame=>frame.attribs.class?.split(/\s+/).includes('frontmatter'),
    transformTags:{'*':(tag,a)=>{
      const out={...a};
      if(out.id)out.id='shared-'+out.id;
      if(tag==='a'){out.href=resolveShareUrl(a.href,options);out.rel='noopener noreferrer';if(/^https?:/.test(out.href))out.target='_blank';else delete out.target;}
      if(tag==='img'){out.src=resolveShareUrl(a.src,{...options,asset:true});out.loading='lazy';}
      if(tag==='input'){out.type='checkbox';out.disabled='';delete out.id;}
      return {tagName:tag,attribs:out};
    }},
  });
}

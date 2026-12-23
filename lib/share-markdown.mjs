// The Markdown a share visitor downloads. It must not carry anything the
// public reader hides: front matter, HTML comments, link targets the reader
// drops, unused reference definitions, script-like elements and attributes
// outside the reader's allowlist. A piece that cannot be told apart for
// certain is cleaned as text, so the download may lose a little visible code
// inside a list or quote, never gain hidden content.
import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { cjkFriendly } from './markdown-cjk.mjs';
import { isTodoLang } from './todo.mjs';

// The reader's tags (sanitiseSharedHtml) and the attributes that carry content.
export const READER_TAGS = sanitizeHtml.defaults.allowedTags.concat(['img','figure','figcaption','article','details','summary','pre','kbd','samp','input','video','audio','source']);
const ATTRS = { a: ['href','title'], img: ['src','alt','width','height'], td: ['colspan','rowspan'], th: ['colspan','rowspan','scope'], input: ['type','checked','disabled'],
  video: ['src','poster','width','height','controls','loop','muted','playsinline'], audio: ['src','controls','loop','muted'], source: ['src','type'] };
export const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/; // as in render.mjs
const lexer = new Marked(cjkFriendly(), { gfm: true });
const label = s => s.trim().replace(/\s+/g, ' ').toLowerCase();

// keep(url, tag, attribute) says whether the reader keeps a target; tag and attribute are given for HTML only.
export function publicMarkdown(src, keep = () => true) {
  src = src.replace(/^﻿/, '').replace(FRONT_MATTER, '');
  const tokens = lexer.lexer(src);
  // A reference definition nothing points at is invisible on the page.
  const used = new Set();
  lexer.walkTokens(tokens, t => {
    if (t.type !== 'link' && t.type !== 'image') return;
    const m = /^!?\[([\s\S]*)\](?:\[([^\]]*)\])?$/.exec(t.raw);
    if (m) used.add(label(m[2] || m[1]));
  });
  // Top-level pieces join back into the source exactly, so code blocks keep their text.
  // Text inside a player is never shown. An HTML block can leave one open for the pieces after it.
  const state = { player: '' };
  return tokens.map(t => {
    if (state.player && t.type !== 'html') return '';
    if (t.type === 'code') return isTodoLang(t.lang) ? todoBlock(t.raw, keep) : t.raw;
    if (t.type === 'def') return used.has(label(t.tag)) && keep(t.href) ? t.raw : '';
    const out = clean(t.raw, keep, t.type !== 'html', state);
    if (t.type !== 'html') state.player = '';
    return out;
  }).join('');
}

// A ```todo block is rendered as Markdown, so its inside is cleaned like a document.
function todoBlock(raw, keep) {
  const lines = raw.split(/(?<=\n)/);
  const open = lines.shift();
  const close = lines.length && /^ {0,3}(`{3,}|~{3,})[ \t]*\n?$/.test(lines.at(-1)) ? lines.pop() : '';
  return open + publicMarkdown(lines.join(''), keep) + close;
}

const SPAN = /(?<!\\)(`+)[^\n]*?(?<!`)\1(?!`)/.source;               // 1: a code span on one line
const REST = [
  /<!--[\s\S]*?(?:-->|$)/.source,                                  // a comment, unclosed to the end
  /<(script|style|textarea|option|noscript)\b[\s\S]*?(?:<\/\2\s*>|$)/.source, // 2: content the reader drops
  /(!?)\[((?:\\.|[^\\[\]\n]|\[(?:\\.|[^\\[\]\n])*\])*)\]\(\s*(<[^>\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/.source, // 3-5: link or image
  /<(\/?)([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/.source, // 6-8: an HTML tag
];
// Inside an HTML block backticks are plain text: the first group never matches.
const PIECES = { text: new RegExp([SPAN, ...REST].join('|'), 'gi'), html: new RegExp(['((?!))', ...REST].join('|'), 'gi') };

// spans: false inside HTML blocks.
function clean(raw, keep, spans, state) {
  let out = '', at = 0;
  for (const m of raw.matchAll(spans ? PIECES.text : PIECES.html)) {
    const was = state.player, piece = cleanPiece(m, keep, spans, state);
    if (!was) out += raw.slice(at, m.index) + piece;
    else if (!state.player || /^<source\b/.test(piece)) out += piece;
    at = m.index + m[0].length;
  }
  return state.player ? out : out + raw.slice(at);
}
function cleanPiece([all, ticks, dropped, bang, words, dest, slash, tag, attrs], keep, spans, state) {
  if (ticks) return all;
  if (all.startsWith('<!--') || dropped) return '';
  if (dest !== undefined) {
    const inner = clean(words, keep, spans, state);
    if (!keep(dest.replace(/^<|>$/g, ''))) return bang ? '' : inner;
    return bang + '[' + inner + all.slice(bang.length + 1 + words.length);
  }
  const name = tag.toLowerCase();
  if (!READER_TAGS.includes(name)) return '';
  if (slash) { if (state.player === name) state.player = ''; return `</${name}>`; }
  const media = ['video', 'audio', 'source'].includes(name);
  if (!state.player && (name === 'video' || name === 'audio')) state.player = name;
  const kept = [];
  for (const [, key, value = ''] of attrs.matchAll(/([^\s=/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
    const k = key.toLowerCase(); let v = value.replace(/^["']|["']$/g, '');
    if (media && (k === 'src' || k === 'poster')) v = v.split(/[?#]/)[0]; // the reader drops these as well
    if (!ATTRS[name]?.includes(k) || ((k === 'href' || k === 'src' || k === 'poster') && !keep(v, name, k))) continue;
    kept.push(value ? `${k}="${v.replace(/"/g, '&quot;')}"` : k);
  }
  if (name === 'img' && !kept.some(a => a.startsWith('src='))) return '';
  return `<${name}${kept.length ? ' ' + kept.join(' ') : ''}${/\/\s*$/.test(attrs) ? ' /' : ''}>`;
}

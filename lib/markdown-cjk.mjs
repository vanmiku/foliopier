// Markdown 在中文旁边的两处宽容：
// 1) 强调（** * ~~）。CommonMark 靠"两侧是空格还是标点"判断一串星号能开还是能关，中文不用空格，
//    所以「清楚。**谁去接」「的**「每周野餐」**」这类写法会把星号原样显示。这里按"中日韩友好"的思路放宽：
//    全角标点算普通字，中日韩文字紧挨着的星号不再被相邻的标点拦住。
// 2) 链接地址里有空格：[书单](Reading List.pdf)。CommonMark 不认，这里当作链接。
// 只有这一段行内文字里出现中日韩字符时才走这里的算法；纯拉丁文字完全交回 marked 原来的实现，结果不变。
import { Tokenizer } from 'marked';

const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}ー０-９Ａ-Ｚａ-ｚｦ-ﾟ]/u;
// 日文、中文自己带版面的标点：CJK 符号和标点区、全角形式区（去掉上面算作文字的全角字母数字和半角假名）
const CJK_PUNCT = /[　-〿＀-／：-＠［-｀｛-･￠-￯]/;
// 中英文都用的标点：弯引号、省略号、破折号。只在紧挨着中日韩文字时才算中文标点
const AMBIGUOUS = /[‘’“”…—–]/;
const ANY_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}　-〿＀-￯]/u;
const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = /\s/;

// marked 判断星号时把 ~ 当普通字符看（~ 另有删除线规则），这里保持一致：往后找配对时前后都这样，开头那一串只有后面一个字符这样看
const isPunct = (c, tildeIsWord) => PUNCT.test(c) && !(tildeIsWord && c === '~');
const isSpace = c => !c || SPACE.test(c);
const isLetter = c => !!c && CJK_LETTER.test(c);
// 这个字符是不是中文标点；ambiguous 的（弯引号等）看它另一侧紧挨的字是不是中日韩
function isCjkPunct(c, farSide) {
  if (!c) return false;
  if (CJK_PUNCT.test(c)) return true;
  return AMBIGUOUS.test(c) && (isLetter(farSide) || (!!farSide && CJK_PUNCT.test(farSide)));
}
// 字符是不是"拦路"的标点：普通标点算，中文标点不算
const isBlockingPunct = (c, farSide, tw) => !!c && isPunct(c, tw) && !isCjkPunct(c, farSide);
const isCjkish = (c, farSide) => isLetter(c) || isCjkPunct(c, farSide);

// 分隔符前后各一个字符 a、b（空串表示开头或结尾），再各带一个更远的字符 a2、b2。
// 返回这一串能不能开、能不能关。规则是 CommonMark 的 left/right-flanking，加上中日韩放宽。
function flank(a, a2, b, b2, tildeBefore = false, tildeAfter = false) {
  const aSpace = isSpace(a), bSpace = isSpace(b);
  const aBlock = isBlockingPunct(a, a2, tildeBefore), bBlock = isBlockingPunct(b, b2, tildeAfter);
  const aPS = aSpace || (!!a && isPunct(a, tildeBefore));
  const bPS = bSpace || (!!b && isPunct(b, tildeAfter));
  // 紧挨着下划线的星号多半是通配符（reader_*），下划线算标识符的一部分，不借中日韩放宽
  const left = !bSpace && (!bBlock || aPS || (isCjkish(a, a2) && b !== '_'));
  const right = !aSpace && (!aBlock || bPS || (isCjkish(b, b2) && a !== '_'));
  return { left, right };
}

// 用 code point 取字符，避免把代理对劈开
const at = (str, i) => { const cp = str.codePointAt(i); return cp === undefined ? '' : String.fromCodePoint(cp); };
const before = (str, i) => {
  if (i <= 0) return '';
  const cp = str.codePointAt(i - 1);
  if (cp >= 0xDC00 && cp <= 0xDFFF && i >= 2) { const hi = str.charCodeAt(i - 2); if (hi >= 0xD800 && hi <= 0xDBFF) return str.slice(i - 2, i); }
  return String.fromCharCode(str.charCodeAt(i - 1));
};

// 一串同样的符号前后的字符
function around(str, start, end) {
  const a = before(str, start);
  const a2 = before(str, start - a.length);
  const b = at(str, end);
  const b2 = at(str, end + b.length);
  return { a, a2, b, b2 };
}

function makeCjkChecker(always) {
  let lastStr = null, lastResult = false;
  return str => {
    if (always) return true;
    if (str !== lastStr) { lastStr = str; lastResult = ANY_CJK.test(str); }
    return lastResult;
  };
}

// ---- * 强调（对应 marked 的 emStrong，结构一致，只换判断能开能关的那一步）----
function emStrong(src, maskedSrc, prevChar) {
  const r = '*';
  let g = 0; while (src[g] === r) g++;
  const next = at(src, g);
  if (!next || SPACE.test(next)) return;
  const o = prevChar === r;
  const i = maskedSrc.length - src.length;
  let l = i;
  while (l > 0 && maskedSrc[l - 1] === r) l--;
  const midRun = l < i;
  const u = before(maskedSrc, l);
  const u2 = before(maskedSrc, l - u.length);
  // 开头这一串能不能开：从中间接着扫（前一次已经吞掉了同样的星号）时，看整串星号前面的字符
  // 上一次文字的最后一个字符是 * 或 _ 时，marked 不把它当标点（它们另有规则）
  const prev = midRun ? u : (prevChar === '*' || prevChar === '_' ? 'a' : (prevChar || ''));
  const prev2 = midRun ? u2 : '';
  const next2 = at(src, g + next.length);
  const opener = flank(prev, prev2, next, next2, false, true);
  if (!opener.left) return;
  // 开头这一串自己同时也能关（两边都是 flanking）时，后面配对要遵守"3 的倍数"规则
  const R = flank(u, u2, next, next2, false, true).right && !!u.trim();
  const S = i - l + g;
  const rest = maskedSrc.slice(maskedSrc.length - src.length + g);
  let x = g, f = 0;
  const runs = /\*+/g;
  // marked 的一处特例：开头紧跟 __…*…__ 时，夹在两组下划线之间的那个 * 不当作配对
  const skip = /^[^_*]*?__[^_*]*?\*[^_*]*?(?=__)/.exec(rest);
  if (skip) runs.lastIndex = skip[0].length;
  let m;
  while ((m = runs.exec(rest)) !== null) {
    const b = m[0].length, j = m.index;
    const { a, a2, b: nb, b2 } = around(rest, j, j + b);
    const fl = flank(a, a2, nb, b2, true, true);
    if (!fl.left && !fl.right) continue;
    if (fl.left && !fl.right) { x += b; continue; }
    const both = fl.left && fl.right;
    if (both || R) {
      if (o && both) break;
      if (S % 3 && !((S + b) % 3)) { f += b; continue; }
    }
    x -= b;
    if (x > 0) continue;
    const bb = Math.min(b, b + x + f);
    const E = src.slice(0, g + j + bb);
    if (Math.min(g, bb) % 2) {
      const inner = E.slice(1, -1);
      return { type: 'em', raw: E, text: inner, tokens: this.lexer.inlineTokens(inner) };
    }
    const inner = E.slice(2, -2);
    return { type: 'strong', raw: E, text: inner, tokens: this.lexer.inlineTokens(inner) };
  }
}

// ---- ~~ 删除线（对应 marked 的 del）----
function del(src, maskedSrc, prevChar) {
  let o = 0; while (src[o] === '~') o++;
  if (o > 2) return;
  const next = at(src, o);
  if (!next || SPACE.test(next)) return;
  const next2 = at(src, o + next.length);
  // marked 判断删除线能不能开时，前一个字符是 * 或 _ 不算标点
  const prev = prevChar === '*' || prevChar === '_' ? 'a' : (prevChar || '');
  if (!flank(prev, '', next, next2).left) return;
  const rest = maskedSrc.slice(maskedSrc.length - src.length + o);
  let u = o;
  const runs = /~+/g;
  let m;
  while ((m = runs.exec(rest)) !== null) {
    const l = m[0].length, j = m.index;
    if (l !== o) continue;
    const { a, a2, b, b2 } = around(rest, j, j + l);
    const fl = flank(a, a2, b, b2);
    if (!fl.left && !fl.right) continue;
    if (fl.left && !fl.right) { u += l; continue; }
    u -= l;
    if (u > 0) continue;
    const E = src.slice(0, o + j + l);
    const inner = E.slice(o, -o);
    return { type: 'del', raw: E, text: inner, tokens: this.lexer.inlineTokens(inner) };
  }
}

// ---- 地址里有空格的链接：[文字](a b.pdf) ----
// 只在 marked 自己认不出时才出手；带引号的（可能是标题）和带括号的不碰
// 注意：地址部分自己就能吃空格，前面不能再放 [ \t]*，否则匹配失败时两段互相回溯，成二次方（几万个空格就卡几秒）
const SPACED_LINK = /^(!?\[(?:\\[\s\S]|[^\[\]\\])*\]\()((?:[^()<>"'\n\\]|\([^()<>"'\n\\]*\))*)\)/;
// 只有地址像文件路径（带 / 或以扩展名结尾）才兜底，免得 "See [TODO](fix later)" 这类英文散文变成链接
const PATH_LIKE = /\/|\.[A-Za-z0-9]{1,8}$/;
function spacedLink(src) {
  const m = SPACED_LINK.exec(src);
  const dest = m && m[2].trim();
  if (!dest || !/\s/.test(dest) || !PATH_LIKE.test(dest)) return false;
  if (this.rules.inline.link.exec(src)) return false;
  const tok = Tokenizer.prototype.link.call(this, `${m[1]}<${dest}>)`);
  if (!tok) return false;
  tok.raw = m[0];
  return tok;
}

// 返回可以直接交给 new Marked(...) 的扩展。always 只给测试用：让纯拉丁文字也走这里的算法，
// 用来核对它和 marked 原来的实现一致。
export function cjkFriendly({ always = false } = {}) {
  const hasCjk = makeCjkChecker(always);
  return {
    tokenizer: {
      emStrong(src, maskedSrc, prevChar = '') {
        if (src[0] !== '*' || !hasCjk(maskedSrc)) return false;
        return emStrong.call(this, src, maskedSrc, prevChar);
      },
      del(src, maskedSrc, prevChar = '') {
        if (src[0] !== '~' || !hasCjk(maskedSrc)) return false;
        return del.call(this, src, maskedSrc, prevChar);
      },
      link(src) {
        if (src[0] !== '[' && src[0] !== '!') return false;
        return spacedLink.call(this, src);
      },
    },
  };
}

// 文本解码：UTF-8 失败时按 GB18030（覆盖 GBK）解
export function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { try { s = new TextDecoder('gb18030').decode(buf); } catch { s = buf.toString('latin1'); } }
  return s.replace(/^\uFEFF/, '');
}

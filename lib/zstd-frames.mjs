// Append-only logs made of concatenated Zstandard frames (one frame per append; DeepSeek Harness writes its sessions this way).
// Node decodes only the first frame of such a file, so the frames are located first, from their block headers, and decoded one by
// one. Needs node:zlib's zstd (Node 22.15 and later); without it, or in a file that is not what it seems, nothing is read.
import zlib from 'node:zlib';

const MAGIC = 0xfd2fb528;
const FRAME_MAX = 64 * 1024 * 1024; // decoded size of a single frame: a guard against a file that blows up
export const zstdAvailable = () => typeof zlib.zstdDecompressSync === 'function';

// Complete frames as [start, end), in file order. Stops at the first thing that is not a complete frame (a write still going on)
export function frameRanges(buf) {
  const out = [];
  for (let at = 0; at + 5 <= buf.length;) {
    const start = at;
    if (buf.readUInt32LE(at) !== MAGIC) break;
    const d = buf[at + 4]; at += 5;
    const single = (d & 0x20) !== 0, size = d >>> 6, dict = d & 3;
    at += (single ? 0 : 1) + (dict === 3 ? 4 : dict) + (size ? 1 << size : single ? 1 : 0);
    for (let last = false; !last;) {
      if (at + 3 > buf.length) return out;
      const h = buf.readUIntLE(at, 3), type = (h >>> 1) & 3;
      if (type === 3) return out;
      last = (h & 1) === 1; at += 3 + (type === 1 ? 1 : h >>> 3); // type 1: one byte, repeated
    }
    if (d & 4) at += 4; // checksum
    if (at > buf.length) return out;
    out.push([start, at]);
  }
  return out;
}
const decode = (buf, [a, b]) => { try { return zlib.zstdDecompressSync(buf.subarray(a, b), { maxOutputLength: FRAME_MAX }); } catch { return null; } };
// The first (head) or last frames, whole ones, until about `bytes` of text. all: whether that was the entire file
export function readFrames(buf, bytes, { head = false } = {}) {
  if (!zstdAvailable()) return { text: '', all: false };
  const ranges = frameRanges(buf), got = [];
  let size = 0, i = 0;
  for (; i < ranges.length && size < bytes; i++) {
    const part = decode(buf, ranges[head ? i : ranges.length - 1 - i]);
    if (part) { got.push(part); size += part.length; }
  }
  return { text: Buffer.concat(head ? got : got.reverse()).toString('utf8'), all: i >= ranges.length };
}

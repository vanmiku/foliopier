// Which channel a message identifier (nonce) of one session belongs to. The App queue and the terminal channels keep their delivery
// records in different folders, so neither can see that the other already took a nonce; this one small file per nonce,
// <session deliveries folder>/<nonce>.channel, created exclusively, decides it for both. The first channel to commit a nonce owns it
// for good; any other channel is refused, whatever agent the session resolves to later. A file that cannot be read refuses everything.
import fs from 'node:fs';
import path from 'node:path';

const NONCE = /^[a-zA-Z0-9_-]{12,80}$/;
const CHANNEL = /^[a-z][a-z0-9-]{1,40}$/;
const file = (dir, nonce) => path.join(dir, nonce + '.channel');

// → the owning channel, null when nobody owns the nonce yet, undefined when it cannot be told (unreadable or malformed file)
export function channelOf(dir, nonce) {
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) return undefined;
  let text;
  try {
    text = fs.readFileSync(file(dir, nonce), 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? null : undefined;
  }
  return CHANNEL.test(text) ? text : undefined;
}

// Take the nonce for `channel`. → { ok: true, created } when it is (now) this channel's; { ok: false, owner } otherwise
// (owner undefined: the file could not be read)
export function claimChannel(dir, nonce, channel) {
  if (typeof nonce !== 'string' || !NONCE.test(nonce) || !CHANNEL.test(channel)) return { ok: false, owner: undefined };
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file(dir, nonce), channel, { flag: 'wx', mode: 0o600 });
    return { ok: true, created: true };
  } catch (e) {
    if (e?.code !== 'EEXIST') return { ok: false, owner: undefined };
  }
  const owner = channelOf(dir, nonce);
  return owner === channel ? { ok: true, created: false } : { ok: false, owner };
}

// Give a nonce back after a definite refusal, before anything of it was stored or sent: only the claim this channel made
export function releaseChannel(dir, nonce, channel) {
  if (channelOf(dir, nonce) === channel) fs.rmSync(file(dir, nonce), { force: true });
}

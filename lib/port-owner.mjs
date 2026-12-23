// Which process listens on a port of this computer, asked of the system itself. For secrets that may only go to one known process:
// a file saying "process 123 listens on port 456" can be out of date, and something else can hold the port by now.
import fs from 'node:fs';
import { execFile } from 'node:child_process';

const run = (cmd, args) => new Promise(resolve => {
  try { execFile(cmd, args, { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out) => resolve(String(out || ''))); } catch { resolve(''); }
});
// the addresses that serve a connection to host: itself, or every address of the computer
const serves = (address, host) => [host, '*', '0.0.0.0', '::'].includes(address.replace(/^\[|\]$/g, ''));
const split = s => { const i = s.lastIndexOf(':'); return [s.slice(0, i), Number(s.slice(i + 1))]; };

// lsof -Fn: one line per open file, "n127.0.0.1:49374"
export const lsofListens = (out, host, port) => out.split('\n').some(l => { if (l[0] !== 'n') return false; const [a, p] = split(l.slice(1).trim()); return p === port && serves(a, host); });
// netstat -ano: proto, local, foreign, state (in the system's language), pid. Only a listener has a foreign port 0
export const netstatListens = (out, pid, host, port) => out.split(/\r?\n/).some(l => {
  const w = l.trim().split(/\s+/); if (w.length < 5 || !/^TCP/i.test(w[0]) || Number(w.at(-1)) !== pid || split(w[2])[1] !== 0) return false;
  const [a, p] = split(w[1]); return p === port && serves(a, host);
});
// /proc/net/tcp and tcp6: the inodes of the sockets listening (state 0A) on the port. The address is hex, in the machine's byte order
export function procInodes(table, host, port) {
  const mine = { '127.0.0.1': ['0100007F', '00000000', '0'.repeat(32), '0000000000000000FFFF00000100007F'], '::1': ['00000000000000000000000001000000', '0'.repeat(32)] }[host] || [];
  return table.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(w => w[3] === '0A' && mine.includes(w[1]?.split(':')[0]) && parseInt(w[1].split(':')[1], 16) === port).map(w => w[9]);
}

// Does process pid listen on host:port (host: 127.0.0.1 or ::1)? Whatever cannot be told is a no.
export async function listensOn(pid, host, port) {
  if (process.platform === 'win32') return netstatListens(await run('netstat', ['-ano', '-p', host === '::1' ? 'TCPv6' : 'TCP']), pid, host, port);
  if (process.platform === 'linux') {
    const inodes = new Set(['tcp', 'tcp6'].flatMap(f => { try { return procInodes(fs.readFileSync('/proc/net/' + f, 'utf8'), host, port); } catch { return []; } }));
    if (!inodes.size) return false;
    try { return fs.readdirSync(`/proc/${pid}/fd`).some(fd => { try { return inodes.has(/^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]); } catch { return false; } }); } catch { return false; }
  }
  return lsofListens(await run(fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof', ['-nP', '-a', '-p', String(pid), `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn']), host, port);
}

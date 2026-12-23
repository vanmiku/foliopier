// Reading another program's SQLite database without ever writing to it or getting in its way. Used by the agents that keep their
// sessions in one (WorkBuddy's titles, Hermes, OpenClaw, Grok Build). No node:sqlite, no file, a locked or odd one: nothing found, never a throw.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// node:sqlite is experimental on Node 22 and missing on older ones; its warning must not reach a CLI's stderr
let sqlite;
function loadSqlite() {
  if (sqlite !== undefined) return sqlite;
  const emit = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    if ((warning?.name || type) === 'ExperimentalWarning' && /sqlite/i.test(String(warning?.message ?? warning))) return;
    return emit.call(this, warning, ...rest);
  };
  try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { sqlite = null; }
  finally { process.emitWarning = emit; }
  return sqlite;
}

export const canReadDb = () => Boolean(loadSqlite());

// { ok, value }: ok is false when the database could not be read (value is then undefined)
export function readDb(file, read) {
  let db;
  try {
    const mod = loadSqlite(); if (!mod) return { ok: false };
    // with no write-ahead log the program is closed: immutable keeps SQLite from creating files in its folder
    const mode = fs.existsSync(file + '-wal') ? 'mode=ro' : 'mode=ro&immutable=1';
    db = new mod.DatabaseSync(`${pathToFileURL(file).href}?${mode}`, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 300'); } catch {}
    return { ok: true, value: read(db) };
  } catch { return { ok: false }; }
  finally { try { db?.close(); } catch {} }
}
export const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name));

// The content of a database as its two files show it: new rows go to the -wal file first, the main file changes later. null: no file
export function dbStamp(file) {
  const one = f => { try { const s = fs.statSync(f, { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}`; } catch { return ''; } };
  const main = one(file);
  return main && `${main}|${one(file + '-wal')}`;
}
// read(db, file) once per content of the file. While it cannot be read (locked for a moment) the last answer stands; null: none yet
export function dbReader(read) {
  const kept = new Map();
  return file => {
    const stamp = dbStamp(file), old = kept.get(file);
    if (!stamp) { kept.delete(file); return null; }
    if (old?.stamp === stamp) return old.value;
    const got = readDb(file, db => read(db, file));
    if (!got.ok) return old?.value ?? null;
    kept.set(file, { stamp, value: got.value });
    return got.value;
  };
}

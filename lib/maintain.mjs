import { readResponses } from './responses.mjs';
import { withShareVersionReferences } from './shares.mjs';
// 维护：给已有数据去重（rebuild --dedup）、清理旧版本（prune）
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { itemDir, readMeta, writeMetaAtomic, withLock, scanAll, readConfig, sha1File, versionFile, publicationKey } from './store.mjs';
import { t } from './i18n.mjs';
import { inferCategory } from './categories.mjs';
import { commentReviewFiles } from './comment-reviews.mjs';

function* walkFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walkFiles(p); else if (e.isFile()) yield p;
  }
}

// 同一条目各个版本之间，内容相同的文件（含预览图）改成硬链接；顺便给 meta 补上 sha1
export async function dedupItems(items, { dryRun = false } = {}) {
  let bytes = 0, count = 0;
  for (const m of items) {
    const dir = itemDir(m.project, m.slug);
    await withLock(dir, async () => {
      const meta = readMeta(m.project, m.slug); if (!meta) return;
      const seen = new Map(); let changed = false;
      for (const ver of meta.versions) {
        const vd = path.join(dir, `v${ver.v}`); if (!fs.existsSync(vd)) continue;
        for (const file of walkFiles(vd)) {
          const st = fs.statSync(file);
          const key = `${st.size}:${sha1File(file)}`;
          const first = seen.get(key);
          if (!first) { seen.set(key, file); continue; }
          const st0 = fs.statSync(first);
          if (st0.ino === st.ino && st0.dev === st.dev) continue; // 已经是同一份
          if (!dryRun) { const tmp = `${file}.dedup-${process.pid}`; try { fs.linkSync(first, tmp); fs.renameSync(tmp, file); } catch { fs.rmSync(tmp, { force: true }); continue; } }
          bytes += st.size; count++;
        }
        for (const f of ver.files) {
          if (f.sha1) continue;
          try { f.sha1 = sha1File(path.join(vd, ...f.path.split('/'))); changed = true; } catch {}
        }
      }
      if (changed && !dryRun) await writeMetaAtomic(dir, meta);
    });
  }
  return { bytes, count };
}

export const pruneKey = row => JSON.stringify([row.project, row.slug, row.v, row.publication]);

// Capture the exact publications in a preview, then recheck live references under the locks before pruning.
export async function pruneItems(items, keep, { dryRun = false, protect = () => false, reviewed = null } = {}) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw new RangeError('invalid version retention');
  let versions = 0, bytes = 0, failed = 0;
  const candidates = [], protectedVersions = [];
  for (const { project, slug } of items) {
    const dir = itemDir(project, slug);
    if (!fs.existsSync(dir)) continue;
    await withLock(dir, () => withLock(dir, () => withShareVersionReferences(async shareReference => {
      const meta = readMeta(project, slug);
      if (!meta || meta.versions.length <= keep) return;
      const responses = readResponses(project, slug, { strict: true });
      const comments = new Set(responses.comments.filter(c => c.status === 'open').flatMap(c => [c.v, c.comparison?.base]));
      for (const review of responses.commentReviews) {
        if (review.status !== 'pending' || !commentReviewFiles(meta, review)) continue;
        comments.add(review.sourceVersion);
        comments.add(review.targetVersion);
      }
      const drop = [];
      for (const version of meta.versions.slice(0, -keep)) {
        const row = { project, slug, title: meta.title, v: version.v, publication: publicationKey(version) };
        if (reviewed && !reviewed.has(pruneKey(row))) continue;
        const reason = comments.has(version.v) || protect(project, slug, version.v) ? 'comment'
          : shareReference(project, slug, version.v);
        if (reason) { protectedVersions.push({ ...row, reason }); continue; }
        const folder = path.join(dir, `v${version.v}`);
        let size = 0;
        if (fs.existsSync(folder)) for (const file of walkFiles(folder)) {
          const st = fs.statSync(file);
          if (st.nlink <= 1) size += st.size;
        }
        drop.push({ ...row, bytes: size });
      }
      if (!drop.length) return;
      if (!dryRun) {
        const gone = new Set(drop.map(row => row.v));
        meta.versions = meta.versions.filter(x => !gone.has(x.v));
        await writeMetaAtomic(dir, meta);
      }
      for (const row of drop) {
        try {
          if (!dryRun) await fsp.rm(path.join(dir, `v${row.v}`), { recursive: true, force: true });
          bytes += row.bytes;
        } catch { failed++; }
        versions++;
      }
      candidates.push(...drop);
    }), { name: '.rlock' }));
  }
  return { versions, bytes, failed, candidates, protectedVersions };
}

const mb = n => (n / 1048576).toFixed(1);
const pick = target => { const [pf, sf] = String(target || '').split('/'); return scanAll().filter(m => (!pf || m.project === pf) && (!sf || m.slug === sf)); };

export async function cmdDedup(pos, opts) {
  const r = await dedupItems(pick(pos[0]), { dryRun: Boolean(opts['dry-run']) });
  process.stdout.write(t('Linked {n} duplicate files, freeing {mb} MB.', { n: r.count, mb: mb(r.bytes) }) + (opts['dry-run'] ? ' ' + t('(dry run, nothing changed)') : '') + '\n');
}

export async function cmdPrune(pos, opts, protect) {
  const keep = Number(opts.keep || readConfig().keepVersions || 5);
  const r = await pruneItems(pick(pos[0]), keep, { dryRun: Boolean(opts['dry-run']), protect });
  if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, keep, removedVersions: r.versions, freedBytes: r.bytes, dryRun: Boolean(opts['dry-run']) }) + '\n'); return; }
  process.stdout.write(t('Kept the latest {keep} versions of each item: removed {n} versions, freeing {mb} MB.', { keep, n: r.versions, mb: mb(r.bytes) }) + (opts['dry-run'] ? ' ' + t('(dry run, nothing changed)') : '') + '\n');
}

// 给没有类型的旧版本推断类型（不覆盖已有的）
export async function cmdCategories(pos, opts) {
  const tally = {}; let n = 0;
  for (const m of pick(pos[0])) {
    const dir = itemDir(m.project, m.slug);
    await withLock(dir, async () => {
      const meta = readMeta(m.project, m.slug); if (!meta) return;
      let changed = false;
      for (const ver of meta.versions) {
        if (ver.category) continue;
        let md = '';
        if (ver.kind === 'md') { try { md = fs.readFileSync(versionFile(dir, ver.v, ver.main), 'utf8'); } catch {} }
        ver.category = inferCategory({ title: ver.title, slug: m.slug, md }); ver.categorySource = 'guess'; changed = true; n++;
        tally[ver.category] = (tally[ver.category] || 0) + 1;
      }
      meta.category = meta.versions[meta.versions.length - 1].category;
      if (changed && !opts['dry-run']) await writeMetaAtomic(dir, meta);
    });
  }
  process.stdout.write(t('Guessed the type of {n} versions: {parts}', { n, parts: Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', ') || '0' }) + (opts['dry-run'] ? ' ' + t('(dry run, nothing changed)') : '') + '\n');
}

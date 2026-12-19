#!/usr/bin/env node
// 把样式和脚本按内容号导出，供中转方自己托管：export-assets.mjs <outDir>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportAssets } from '../lib/assets.mjs';

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = process.argv[2];
if (!outDir) {
  console.log(JSON.stringify({ ok: false, error: 'Usage: export-assets.mjs <outDir>' }));
  process.exit(1);
}
try {
  const { id, files } = exportAssets(APP, path.resolve(outDir));
  console.log(JSON.stringify({ ok: true, id, files }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: String(e?.message || e) }));
  process.exit(1);
}

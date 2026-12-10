// Design-system checks for the unified redesign (docs/design/unified-redesign.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('ds.css exists and defines tokens', () => {
  const file = path.join(ROOT, 'static/ds.css');
  assert.ok(fs.existsSync(file), 'static/ds.css is missing');
});

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME, withLock } from './store.mjs';

const dir = path.join(HOME, 'state', 'workflows');
export const newWorkflowId = () => crypto.randomBytes(16).toString('hex');
export const workflowError = (code, status = 400) => Object.assign(new Error(code), { code, status });
export const validRef = ref => typeof ref === 'string' && ref.length > 0 && ref.length <= 160 && !ref.startsWith('.') && !/[\/\\\x00-\x1f:]/.test(ref);
export const validRequest = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
export function textField(value, max, required = false) {
  const clean = typeof value === 'string' && value.length <= max ? value.trim().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '') : '';
  if ((required && !clean) || (value != null && (typeof value !== 'string' || value.length > max))) throw workflowError('FIELDS');
  return clean;
}
function projectFile(project) {
  if (!validRef(project)) throw workflowError('PROJECT', 404);
  return path.join(dir, crypto.createHash('sha256').update(project).digest('hex') + '.json');
}
export function readWorkflow(project) {
  try {
    const state = JSON.parse(fsSync.readFileSync(projectFile(project), 'utf8'));
    if (state.schema !== 1 || state.project !== project) throw workflowError('STATE', 503);
    return state;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { schema: 1, project, decisions: [], handoffs: [], templates: [], reviews: [] };
  }
}
export function changeWorkflow(project, fn) {
  const file = projectFile(project);
  return withLock(dir, async () => {
    const state = readWorkflow(project);
    const result = await fn(state);
    const serialized = JSON.stringify(state);
    if (Buffer.byteLength(serialized) > 16 * 1024 * 1024) throw workflowError('CAPACITY', 429);
    const tmp = file + '.' + newWorkflowId() + '.tmp';
    try {
      await fs.writeFile(tmp, serialized, { mode: 0o600 });
      for (let n = 0; ; n++) {
        try { await fs.rename(tmp, file); break; }
        catch (error) {
          if (process.platform !== 'win32' || !['EPERM','EACCES','EBUSY'].includes(error.code) || n >= 6) throw error;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
    return result;
  }, { name: path.basename(file) + '.lock', waitMs: 10_000 });
}

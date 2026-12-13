// Select a read-verified native connection before dispatch. Never retry a mutation
// through another transport: a lost receipt must remain uncertain.
import { codexApp } from './codex-app.mjs';
import { codexDaemon } from './codex-daemon.mjs';
import { codexNativeQueue } from './codex-native-queue.mjs';
const restricted = new Set(['daemon_readonly', 'app_mismatch', 'app_incompatible']);
export class CodexConnection {
  constructor({ desktop = codexApp, daemon = codexDaemon, queue = codexNativeQueue } = {}) {
    this.desktop = desktop;
    this.daemon = daemon;
    this.queue = queue;
    this.routes = new Map();
  }
  remember(id, source, view) {
    if (this.routes.size >= 100 && !this.routes.has(id)) this.routes.delete(this.routes.keys().next().value);
    this.routes.set(id, source);
    return { ...view, connectionSource: source };
  }
  // confirm: true for an action (the folders are confirmed, Git may be run); a display never waits for Git
  peek(id, cwd, options) {
    const source = this.routes.get(id);
    if (source) return { ...this[source].peek(id, cwd, options), connectionSource: source };
    return { ...this.desktop.peek(id, cwd, options), connectionSource: 'desktop' };
  }
  // confirm: false for a display (a session page refreshing): never a Git run. Actions use the default, and every action that
  // answers or sends also confirms the folder again itself at dispatch (start(), the question answer, the queue).
  async observe(id, cwd, { confirm = true } = {}) {
    const mode = { confirm };
    // A currently verified desktop route stays on its existing broker.
    if (this.routes.get(id) === 'desktop' && this.desktop.peek(id, cwd, mode).connected)
      return this.remember(id, 'desktop', await this.desktop.observe(id, cwd, mode));
    const native = await this.daemon.observe(id, cwd, mode);
    if (native.connected || restricted.has(native.reason)) return this.remember(id, 'daemon', native);
    const desktop = await this.desktop.observe(id, cwd, mode);
    if (desktop.connected) return this.remember(id, 'desktop', desktop);
    const unloaded = native.reason === 'daemon_not_loaded';
    // A thread can be unloaded here while its original desktop process owns it.
    // Use only a route that independently verifies the same thread and folder.
    if (
      (unloaded || native.reason === 'daemon_unavailable') &&
      (['app_ipc_offline', 'app_closed'].includes(desktop.reason) || (unloaded && desktop.reason === 'app_not_open'))
    ) {
      const inbox = await this.queue.observe(id, cwd, mode);
      if (inbox.connected) return this.remember(id, 'queue', inbox);
    }
    return unloaded ? this.remember(id, 'daemon', native) : this.remember(id, 'desktop', desktop);
  }
  async start(id, cwd, input) {
    const source = this.routes.get(id);
    if (!source || (input.expectedTurnId && source !== 'daemon'))
      throw Object.assign(Error('not-connected'), { uncertain: false });
    return this[source].start(id, cwd, input);
  }
}
export const codexConnection = new CodexConnection();

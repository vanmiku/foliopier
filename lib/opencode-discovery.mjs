// How OpenCode sessions are found: rows of its database, not files. There are no hooks. Whether a session works or waits for the
// user comes from the running app (lib/opencode-api.mjs, asked by the watcher); with no recent answer, from the database.
import { sessions } from './opencode-store.mjs';
import { liveState } from './opencode-api.mjs';
import { quietState } from './turn-state.mjs';

export const discoverer = agent => ({
  live: () => sessions().map(({ id, cwd, file, title, turn, at, startedAt }) => ({
    id, agent, cwd, transcript: file, at: new Date(at).toISOString(), createdAt: startedAt, state: liveState(id) || quietState(turn, at), ...(title ? { title } : {}),
  })),
  sources: [],
});

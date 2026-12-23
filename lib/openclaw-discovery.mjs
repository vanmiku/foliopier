// How OpenClaw sessions are found: its own list of conversations (lib/openclaw-store.mjs). There are no hooks; the list says whether one works.
import { sessions } from './openclaw-store.mjs';
import { quietState } from './turn-state.mjs';

export const discoverer = agent => ({
  live: () => sessions().map(({ id, cwd, file, title, turn, at, startedAt }) => ({
    id, agent, cwd, transcript: file, at: new Date(at).toISOString(), createdAt: startedAt, state: quietState(turn, at), ...(title ? { title } : {}),
  })),
  sources: [],
});

// How Grok Build conversations are found: its own lists and transcripts (lib/grok-store.mjs). No hooks; the transcript says whether a turn runs.
import { sessions } from './grok-store.mjs';
import { quietState } from './turn-state.mjs';

export const discoverer = agent => ({
  live: () => sessions().map(({ id, cwd, file, title, turn, at, startedAt }) => ({
    id, agent, cwd, transcript: file, at: new Date(at).toISOString(), createdAt: startedAt, state: quietState(turn, at), ...(title ? { title } : {}),
  })),
  sources: [],
});

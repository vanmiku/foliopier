// The agent-and-project part of a row's meta line, shared by the sessions list and the "needs you" rows: the agent's
// name in plain grey (.fp-sess-agent; its colour is on the mark), then the project: colour square and name (.fp-sess-proj), as in the arrivals list. The CSS is in static/sessions.css.
// Two functions, because the two lists put the mark in a different place: agentTile() is the tinted mark at the row's left.
import { esc } from './render.mjs';
import { agentInfo } from './agents.mjs';
import { projectChip } from './projcolor.mjs';
import { agentIcon } from './views.mjs';

// Ids that are not an agent: the generic label a prompt gets when it came through `mydash ask` with no tool named.
const NOT_AN_AGENT = new Set(['', 'cli']);

// { id, name, known, cls } for an agent id, or null when the id names no agent (so the row shows the project chip alone, with no empty slot)
export function rowAgent(id) {
  if (!id || NOT_AN_AGENT.has(id)) return null;
  const info = agentInfo(id);
  return { id, name: info?.name || id, known: Boolean(info?.known), cls: `ag-${esc(info?.known ? id : 'other')}` };
}

export const agentNameHtml = name => `<span class="fp-sess-agent">${esc(name)}</span>`;
// label: what to write when it differs from the folder name (the project's display name)
export const projectPillHtml = (project, label = project) => (project ? `<span class="fp-sess-proj" title="${esc(label)}">${projectChip(project)}<span>${esc(label)}</span></span>` : '');
// The tinted mark: the same tile the sessions list uses (.fp-session-tool)
export const agentTile = a => `<span class="fp-session-tool ${a.cls}" title="${esc(a.name)}" aria-hidden="true">${agentIcon(a.known ? a.id : '')}</span>`;

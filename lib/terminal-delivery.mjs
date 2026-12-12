// Never infer completion from an idle terminal or a progress message alone.
// How a delivered message shows up in the transcript is each agent's own business (lib/<agent>-session.mjs);
// this picks the right one. An agent nobody registered is read like the first registered one, as before.
import { agentIds } from './agents.mjs';
import { sessionAdapter } from './agent-adapters/sessions.mjs';

export function terminalDeliveryState(records, delivery, agent = agentIds()[0]) {
  return (sessionAdapter(agent) || sessionAdapter(agentIds()[0])).terminalState(records, delivery);
}

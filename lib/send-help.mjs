// Why a conversation cannot take a message right now, and the one thing that helps: used by the session page and its poll.
import { t } from './i18n.mjs';
import { agentInfo, agentCaps } from './agents.mjs';
import { sessionAdapter } from './agent-adapters/sessions.mjs';
import { isMachineAdminRequest } from './lan.mjs';

// the agent will take a message again by itself: the box stays where it is
const PASSING = new Set(['claude_busy', 'rpc_busy']);

const TEXT = {
  lan: () => t('This device can view conversations. Sending is available only on this computer or a trusted Tailscale connection.'),
  disabled: () => t('Web messaging is turned off in Settings. Conversation syncing still works.'),
  ended: () => t('This conversation has ended. Its records are still available.'),
  daemon_not_loaded: () => t('This Codex session is not loaded in the shared background service. Reopen it in the original Codex client; its records and your draft are kept.'),
  daemon_readonly: () => t('Codex does not allow direct input to this session. Continue in the original client; FolioPier AI will not change its permissions.'),
  app_history_limit: () => t('This Codex conversation is too large to sync. Select a shorter conversation to connect.'),
  app_not_open: () => t('Codex App is running, but this conversation is not connected. Open this exact conversation on the computer hosting FolioPier AI, then retry.'),
  app_closed: () => t('Start Codex App on this computer to connect this conversation.'),
  app_mismatch: () => t('The App conversation belongs to a different project folder. Select the correct conversation in Codex App.'),
  app_incompatible: () => t('This Codex App connection version is unsupported. Sending is paused to protect the conversation.'),
  app_unavailable: () => t('Codex App did not respond. Keep the App running and open this conversation, then try again.'),
  claude_busy: () => t('Claude is working or waiting for approval. Send when it is idle, or continue in Claude App.'),
  claude_login: () => t('Sign in to Claude Code on this computer, then try again. FolioPier AI uses your existing account.'),
  claude_forbidden: () => t('Claude refused access to this conversation. Check the account and connection permissions in Claude App.'),
  claude_trusted: () => t('Claude requires trusted-device verification for this conversation. Continue in Claude App; FolioPier AI cannot send to protected sessions yet.'),
  claude_offline: () => t('The original Claude session is offline. Open it and keep Remote Control connected.'),
  claude_unavailable: () => t('Claude Remote Control did not respond. Keep the original session open and try again.'),
  rpc_busy: (agent) => t('{agent} is replying. Wait for this turn to finish, then send.', { agent }),
  rpc_unreachable: (agent) => t('FolioPier cannot reach {agent} right now. Open the app and try again.', { agent }),
  rpc_unlinked: (agent, id) => t('{agent} is not connected to FolioPier yet. Run {command} in a terminal, then try again.', { agent, command: 'foliopier integrate ' + id }),
};

function reason(s, name) {
  const caps = agentCaps(s.agent), key = s.sendReason;
  if (key !== 'lan' && key !== 'disabled' && key !== 'ended' && agentInfo(s.agent)?.known && !caps.send.length) return t("You can't send to {agent} from here yet.", { agent: name });
  if (Object.hasOwn(TEXT, key || '')) return TEXT[key](name, s.agent);
  if (caps.send.includes('claude-remote')) return t('In Claude App, open this session and turn on Remote Control in its details. A running tmux session can also connect directly.');
  return t('Sending is unavailable. Check the connection or messaging settings.');
}

// { text, passing, href?, copy?, label? }, or null when a message can be sent (or the page can connect by itself)
export function sendHelp(s) {
  if (s.canSend || s.canConnect) return null;
  const help = { text: reason(s, agentInfo(s.agent)?.name || s.agent || t('Agent')), passing: PASSING.has(s.sendReason) };
  if (s.sendReason === 'disabled' && isMachineAdminRequest()) return { ...help, href: '/settings?section=sessions#terminal-sessions', label: t('Turn on web messaging') };
  if (s.sendReason === 'ended') {
    const copy = sessionAdapter(s.agent)?.resumeCommand?.(s.id);
    return copy ? { ...help, text: help.text + ' ' + t('To go on, run this in the project folder:'), copy, label: t('Copy command') } : help;
  }
  if (s.appUrl) return { ...help, href: s.appUrl, label: t('View this shared conversation in Claude App') };
  return help;
}

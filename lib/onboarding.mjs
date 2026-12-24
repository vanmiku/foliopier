import { createHash } from 'node:crypto';
import { agentInfo, agentNames, integratableAgents } from './agents.mjs';
import { adapterFor } from './agent-adapters/index.mjs';
import { integrate, status as integrationStatus } from './integrate.mjs';
import { readConfig, peekConfig, updateConfig } from './store.mjs';
import { notifySettings } from './notify.mjs';
import { subscriptions } from './webpush.mjs';
import { listTokens } from './remote.mjs';
import { t } from './i18n.mjs';

// published: something other than the welcome item is here. Whatever published it works, also a tool this list does not know,
// so a computer without any of these agents is then not asked to connect one.
export function onboardingStatus({ published = true } = {}) {
  const settings = readConfig();
  const channels = notifySettings(settings).channels.filter(channel => !channel.off).map(channel => ({
    id: channel.id,
    label: channel.name || ({
      bark: 'Bark', ntfy: 'ntfy', telegram: 'Telegram', pushover: 'Pushover',
      webhook: t('Group bot'), email: t('Email'),
    })[channel.type] || channel.type,
  }));
  if (subscriptions().length) {
    channels.push({ type: 'webpush', label: t('Web push') });
  }
  // each agent's trust is read once; the top-level count (agents still waiting for the user's trust) comes from the same reads
  let trustPending = 0;
  const agents = integratableAgents().map(id => {
    const { present, integrated, hooks } = integrationStatus(id);
    // trust: 这家的钩子要用户自己信任一次时是 'pending' | 'trusted'，没有这一步的是 null
    const adapter = adapterFor(id), pending = adapter?.trustPending?.() || 0;
    trustPending += pending;
    return { id, name: agentInfo(id).name, present, integrated, hooks, trust: adapter?.trustPending ? (pending > 0 ? 'pending' : 'trusted') : null, trustAction: adapter?.trustAction || null };
  });
  // 设置做完了：每个在场的 agent 都接好、钩子没关（对话框里显示「预览设置」的同一个条件），没有等用户信任的钩子，并且至少有一个提醒渠道。
  // 首页上的「完成设置」条据此自动收起。
  const complete = agents.filter(a => a.present).every(a => a.integrated && a.hooks !== 'off') && trustPending === 0 && channels.length > 0;
  // The home page strip asks for the main things only: one agent that is connected, its hooks allowed, somewhere to send reminders.
  // The rest stays in Settings. `missing` names what is left, in the order to do it.
  const present = agents.filter(a => a.present), connected = present.filter(a => a.integrated && a.hooks !== 'off');
  const missing = [
    ...(present.length && !connected.length ? [t('connecting {agents}', { agents: present.map(a => a.name).join(' / ') })] : []),
    ...(!present.length && !published && !listTokens().length ? [t('connecting an agent')] : []),
    ...connected.filter(a => a.trust === 'pending').map(a => t('allowing FolioPier’s hooks in {agent}', { agent: a.name })),
    ...(channels.length ? [] : [t('phone reminders')]),
  ];
  return { agents, codexTrust: trustPending, channels, complete, missing, ready: missing.length === 0 };
}

// Can anything publish here yet: an agent that is connected on this computer, or another machine with a publishing token.
export const canPublish = () => integratableAgents().some(id => { const { present, integrated } = integrationStatus(id); return present && integrated; }) || listTokens().length > 0;

// 「以后再说」存在服务器上（config.json 的 onboarding.dismissed），所有设备和浏览器一起生效。
export function setOnboardingDismissed(dismissed) {
  updateConfig(c => ({ ...c, onboarding: { ...c.onboarding, dismissed: dismissed === true } }));
}
export function onboardingDismissed() { return peekConfig().onboarding?.dismissed === true; }

export function onboardingIntegration(agent, { apply = false, revision } = {}) {
  if (!integratableAgents().includes(agent)) return { code: 400, error: t('Choose {agents}.', { agents: agentNames('or', integratableAgents()) }) };
  if (!integrationStatus(agent).present) {
    return { code: 409, error: t('Open this agent on the hosting computer, then check again.') };
  }
  const changes = integrate(agent, { dryRun: true });
  const token = createHash('sha256').update(JSON.stringify([agent, changes])).digest('hex');
  if (!apply) return { ok: true, agent, changes, revision: token };
  if (revision !== token) return { code: 409, error: t('The setup changed. Preview it again before applying.') };
  integrate(agent);
  const status = onboardingStatus();
  if (!status.agents.find(row => row.id === agent).integrated) {
    return { code: 409, status, error: t('Agent setup is incomplete. Review the remaining changes or ask your agent for help.') };
  }
  return { ok: true, status };
}

export function setupHelpMessage(status) {
  const checklist = status.agents.filter(agent => agent.present).map(agent =>
    `${agent.name}: ${agent.integrated ? t('Integrated') : t('Integration incomplete')}`
  );
  if (status.codexTrust) checklist.push(t('Codex hooks are awaiting authorization.'));
  checklist.push(status.channels.length ? t('A notification destination is configured.') : t('Phone reminders are not configured.'));
  return [t('Please help me finish FolioPier AI setup.'),
    ...checklist,
    t('Run foliopier doctor --json on the hosting computer. Explain what is missing, and help me configure the features I choose. Ask me to handle account sign-in, credentials and administrator prompts in the appropriate app or settings page. Run doctor again and tell me what works.'),
  ].join('\n');
}

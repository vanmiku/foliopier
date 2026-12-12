import { createHash } from 'node:crypto';
import { agentInfo, integratableAgents } from './agents.mjs';
import { codexTrustPending, integrate, status as integrationStatus } from './integrate.mjs';
import { readConfig } from './store.mjs';
import { notifySettings } from './notify.mjs';
import { subscriptions } from './webpush.mjs';
import { t } from './i18n.mjs';

export function onboardingStatus() {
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
  return {
    agents: integratableAgents().map(id => {
      const { present, integrated, hooks } = integrationStatus(id);
      return { id, name: agentInfo(id).name, present, integrated, hooks };
    }),
    codexTrust: codexTrustPending(),
    channels,
  };
}

export function onboardingIntegration(agent, { apply = false, revision } = {}) {
  if (!integratableAgents().includes(agent)) return { code: 400, error: t('Choose Claude Code or Codex.') };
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

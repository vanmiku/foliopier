import { readConfig } from './store.mjs';

export const EVENT_MODES = ['instant', 'summary', 'off'];
export const PROJECT_MODES = ['default', ...EVENT_MODES];
const EVENTS = ['publication', 'review', 'question'];
export const isClockTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function notificationRules(cfg = readConfig()) {
  const rules = cfg.notificationRules || {};
  return {
    ...Object.fromEntries(EVENTS.map(event => [event, EVENT_MODES.includes(rules[event]) ? rules[event] : 'instant'])),
    projects: Object.fromEntries(Object.entries(rules.projects || {}).filter(([, mode]) => EVENT_MODES.includes(mode))),
    quietStart: isClockTime(rules.quietStart) ? rules.quietStart : '',
    quietEnd: isClockTime(rules.quietEnd) ? rules.quietEnd : '',
    quietUrgent: rules.quietUrgent === true,
  };
}

export function notificationMode(rules, event, project) {
  if (rules[event] === 'off') return 'off';
  return Object.hasOwn(rules.projects, project) ? rules.projects[project] : rules[event];
}

export function maySendInstantly(event, project, { cfg = readConfig(), rules = notificationRules(cfg), now = new Date() } = {}) {
  if (notificationMode(rules, event, project) !== 'instant') return false;
  const { quietStart: start, quietEnd: end, quietUrgent } = rules;
  if (!start || !end || start === end || (quietUrgent && event !== 'publication')) return true;
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: cfg.timezone || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now);
  return start < end ? clock < start || clock >= end : clock >= end && clock < start;
}

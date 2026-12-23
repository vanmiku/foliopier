// The agents whose own window asks questions and approvals (caps 'native'): their settings (config.prompts.<id>, one normaliser each)
// and what a mirrored copy is bound to there (keys: the identity; valid: a checked binding; session: whose prompt it is).
import { promptSettings as antigravity, nativeBinding as antigravityBinding } from '../antigravity-status.mjs';
import { promptSettings as opencode, nativeBinding as opencodeBinding } from '../opencode-status.mjs';

const SETTINGS = { antigravity, opencode }, BINDINGS = { antigravity: antigravityBinding, opencode: opencodeBinding };
export const nativeSettingIds = () => Object.keys(SETTINGS);
export const nativeSettings = (id, prompts) => (Object.hasOwn(SETTINGS, id) ? SETTINGS[id] : antigravity)(prompts);
export const nativeBinding = id => (Object.hasOwn(BINDINGS, id) ? BINDINGS[id] : null);

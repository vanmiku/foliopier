// The one question on top of Settings › Sessions and questions: where are questions from agents answered? Each answer sets every
// field under Advanced (the names are the form's); fields that match none of them show as "Set per agent".
import { nativeSettings } from './agent-adapters/native-settings.mjs';

export const PROMPT_PRESETS = {
  both: { promptsOn: true, promptsMode: 'parallel', promptsRemote: 'app', promptsCodex: 'parallel', promptsAgyAsk: 'parallel', promptsAgyPerm: 'parallel', promptsOcAsk: 'parallel', promptsOcPerm: 'parallel' },
  app: { promptsOn: false },
  // an agent that never waits for this page keeps asking in its own window too
  here: { promptsOn: true, promptsMode: 'hold', promptsRemote: 'here', promptsCodex: 'hold', promptsAgyAsk: 'web', promptsAgyPerm: 'parallel', promptsOcAsk: 'parallel', promptsOcPerm: 'parallel' },
};

export function currentPreset(prompts = {}) {
  const agy = nativeSettings('antigravity', prompts), oc = nativeSettings('opencode', prompts);
  const now = {
    promptsOn: prompts.enabled !== false, promptsMode: prompts.mode || 'parallel', promptsRemote: prompts.remote === 'here' ? 'here' : 'app', promptsCodex: prompts.codexMode || 'parallel',
    promptsAgyAsk: agy.ask, promptsAgyPerm: agy.permissions, promptsOcAsk: oc.ask, promptsOcPerm: oc.permissions,
  };
  return Object.keys(PROMPT_PRESETS).find((name) => Object.entries(PROMPT_PRESETS[name]).every(([k, v]) => now[k] === v)) || 'custom';
}

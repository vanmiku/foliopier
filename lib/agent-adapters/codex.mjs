// Codex：~/.codex 下的 AGENTS.md、skills/mydash、hooks.json、rules/*.rules，以及 config.toml 里的钩子信任。
// 代码从 integrate.mjs 搬过来，行为不变。
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { t } from '../i18n.mjs';
import { ASK_TIMEOUT, stateCmd, askCmd, readText, readConfigFile, readState, isOurHook, sameHook } from './common.mjs';

// Codex 沙盒不让连 127.0.0.1：另外放行这几条（等审批答复、问用户、回答提问、勾待办）
const CODEX_HOOK_RULES = `# Written by \`mydash integrate codex\`; removed with \`mydash integrate codex --remove\`.\nprefix_rule(pattern=["mydash", ["ask", "asks", "approvals", "todos"]], decision="allow")\nprefix_rule(pattern=["foliopier", ["ask", "asks", "approvals", "todos"]], decision="allow")\n`;
const CODEX_RULES = `# Written by \`mydash integrate codex\`; remove with \`mydash integrate codex --remove\`.
# Publishing writes to ~/.mydash and checks 127.0.0.1, which the Codex sandbox blocks, so these run outside it without asking.
prefix_rule(pattern=["mydash", "publish"], decision="allow")
prefix_rule(pattern=["mydash", ["ls", "url", "doctor", "feedback"]], decision="allow")
prefix_rule(pattern=["foliopier", "publish"], decision="allow")
prefix_rule(pattern=["foliopier", ["ls", "url", "doctor", "feedback"]], decision="allow")
`;

// 第二段规则：Codex 没有后台任务，也没有 AskUserQuestion，写法和 Claude Code 不一样
const DECIDE = {
  en: `## Decisions and to-dos for the user go to FolioPier AI
- When the user has to choose or decide, do not leave it as a question at the end of your reply. Use request_user_input when available in the current mode; otherwise prefer request_user_input_async. The native card appears in Codex, with a mirror and reminders in mydash. After an asynchronous question, continue independent work if useful, then keep this turn active with short interruptible waits until the answer arrives. Do not finish the turn or re-ask the question while it is unanswered: finishing hides the App answer controls. Do not fall back just because the synchronous tool is unavailable in Default mode. Only if neither native tool is available, first show the question and choices in the conversation, then run \`foliopier ask "<question>" "<option 1>" "<option 2>" …\` (\`--multi\` for several answers): it asks in FolioPier AI, waits until the user answers and prints the answer; exit code 3 means they want to answer in the conversation. For a long write-up with several decisions, publish a FolioPier AI approval form (format: the \`foliopier\` skill) and give the user its URL; once they answer on the page, you are reminded at the start of the next message to read it: \`foliopier approvals <project/slug>\`.
- If the user answers an approval form in the conversation, close it: \`foliopier approvals close <project/slug> --note "<what was decided>"\`. After handling an answer from the page: \`foliopier approvals done <answer id>\`.
- Things only the user can do (type a password, log in, click approve in a console) go in a to-do: \`foliopier publish … --type todo\` with a \`- [ ]\` list. If a command can tell whether an item is done, end it with \`<!-- check: <command> -->\` and it ticks itself. When the user says one is done: \`foliopier todos done <project/slug> "<start of the item>"\`.
- The user can ask about an approval question or a to-do item on the page; you are reminded at the start of the next message. Answer in one or two sentences: \`foliopier asks reply <question id> "<answer>"\`.`,
  zh: `## 要用户拍板、动手的事，交给 FolioPier AI
- 要用户做选择或拍板时，不要只在回复末尾用文字问。当前模式能用 request_user_input 时用它问；否则优先用 request_user_input_async。题目在 Codex 里弹出，FolioPier AI 同时显示并提醒。异步提问后可继续独立工作，之后用短暂、可中断的等待保持本轮活跃，直到答案到达。未答时不要结束本轮或重复提问，否则 App 会收起作答控件。不要因为默认模式不能用同步工具就直接回退命令行。只有两个原生工具都不可用时，先在会话中显示问题和选项，再运行 \`foliopier ask "问题" "选项1" "选项2" …\`（可以多选加 \`--multi\`）：它在 FolioPier AI 上问，等用户答完才返回，输出就是答案，退出码 3 表示用户想在对话里答。先写了一大段内容、要连着拍好几个板的，发 FolioPier AI 审批单（写法见 FolioPier AI skill），把网址告诉用户；用户在网页上答了以后，下次对话开始时会提醒你去读：\`foliopier approvals <项目/slug>\`。
- 用户在对话里直接答了审批单，就关掉网页上那张：\`foliopier approvals close <项目/slug> --note "定了什么"\`；处理完网页上的答复：\`foliopier approvals done <答复 id>\`。
- 只有用户自己能做的事（输密码、登录网站、在后台点批准），发待办：\`foliopier publish … --type todo\`，内容写成 \`- [ ]\` 清单。能用命令判断做没做完的项，末尾加 \`<!-- check: 命令 -->\`，做完会自动勾上。用户说某项做完了：\`foliopier todos done <项目/slug> "<那一项开头几个字>"\`。
- 用户会在审批题、待办项上「问一下」，下次对话开始时会提醒你。用一两句话回答：\`foliopier asks reply <问题 id> "回答"\`。`,
};

const HOOKS = () => [
  { event: 'UserPromptSubmit', command: stateCmd('busy', 'codex'), timeout: 5 },
  { event: 'Stop', command: stateCmd('idle', 'codex'), timeout: 5 },
  // 命令行版用 request_user_input，ChatGPT 桌面版用 request_user_input_async
  { event: 'PreToolUse', matcher: '^request_user_input(_async)?$', command: askCmd('codex'), timeout: ASK_TIMEOUT, statusMessage: 'Waiting for your answer in FolioPier AI…' },
  { event: 'PermissionRequest', matcher: '.*', command: askCmd('codex'), timeout: ASK_TIMEOUT, statusMessage: 'Waiting for your answer in FolioPier AI…' },
];

const home = () => process.env.MYDASH_CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const targets = base => ({ base, doc: path.join(base, 'AGENTS.md'), skill: path.join(base, 'skills', 'mydash'), rules: path.join(base, 'rules', 'mydash.rules'), hookRules: path.join(base, 'rules', 'mydash-ask.rules'), hooks: path.join(base, 'hooks.json'), tidyDirs: [path.join(base, 'rules')] });
const currentTargets = () => targets(home());

// ---------- Codex 钩子的信任 ----------
// Codex 只运行用户信任过的钩子：config.toml 的 [hooks.state."<hooks.json>:<事件>:<组>:<条>"] 记着 trusted_hash，
// 是钩子内容的指纹（codex-rs/hooks/src/engine/discovery.rs 的 hook_hash + config/src/fingerprint.rs 的 version_for_toml：
// 事件名、匹配规则、这一条钩子，按键排序成 JSON 取 sha256）。内容一改指纹就对不上，Codex 当它没被信任。
// 用户信任过 mydash 的钩子以后，mydash 改写自己的钩子时把信任一起换成新指纹；从没信任过的，要用户在 mydash 网页上点「允许」
const snakeEv = ev => ev.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v);
export function codexHookHash(ev, matcher, h) {
  const handler = { type: h.type || 'command', command: h.command, async: Boolean(h.async) };
  for (const k of ['commandWindows', 'timeout', 'statusMessage', 'additionalContextLimit']) if (h[k] != null) handler[k] = h[k];
  const identity = { event_name: snakeEv(ev), ...(matcher != null ? { matcher } : {}), hooks: [handler] };
  return 'sha256:' + crypto.createHash('sha256').update(JSON.stringify(sortKeys(identity))).digest('hex');
}
const trustHead = (tg, key) => `[hooks.state."${`${tg.hooks}:${key}`.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
function trustBody(toml, head) {
  const at = toml.indexOf(head); if (at < 0) return null;
  return toml.slice(at + head.length).split(/\n\[/)[0];
}
// hooks.json 里我们的每一条：位置、指纹、Codex 记的信任（toml 是 config.toml 的文字）
function ourCodexHooks(tg, j, toml) {
  return Object.entries(j.hooks || {}).flatMap(([ev, groups]) => (Array.isArray(groups) ? groups : []).flatMap((g, gi) => (g.hooks || []).map((h, hi) => {
    if (!isOurHook(h)) return null;
    const key = `${snakeEv(ev)}:${gi}:${hi}`; const body = trustBody(toml, trustHead(tg, key)) || '';
    const trustedHash = (/^trusted_hash\s*=\s*"([^"]*)"/m.exec(body) || [])[1] || null;
    const hash = codexHookHash(ev, g.matcher, h);
    return { ev, key, hash, trustedHash, disabled: /^enabled\s*=\s*false/m.test(body), trusted: trustedHash === hash, expected: HOOKS().some(x => x.event === ev && sameHook(g, x)) };
  }))).filter(Boolean);
}
const codexToml = tg => path.join(tg.base, 'config.toml');
// 给这几条记上信任（只改它们自己那一节的 trusted_hash，config.toml 别的地方一字不动）
function writeCodexTrust(tg, entries) {
  if (!entries.length) return 0;
  const f = codexToml(tg); const rd = readConfigFile(f); if (rd.state === 'unreadable') return 0; let toml = rd.text || ''; // config.toml 读不了就不写（不能当成空文件覆盖掉）
  for (const e of entries) {
    const head = trustHead(tg, e.key); const line = `trusted_hash = "${e.hash}"`;
    const at = toml.indexOf(head);
    if (at < 0) { toml = `${toml.replace(/\n*$/, toml ? '\n\n' : '')}${head}\n${line}\n`; continue; }
    const start = at + head.length; const body = trustBody(toml, head);
    const next = /^trusted_hash\s*=.*$/m.test(body) ? body.replace(/^trusted_hash\s*=.*$/m, line) : `\n${line}${body}`;
    toml = toml.slice(0, start) + next + toml.slice(start + body.length);
  }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.mydash-${process.pid}.tmp`; fs.writeFileSync(tmp, toml); fs.renameSync(tmp, f);
  return entries.length;
}
// 网页上「允许」：信任 hooks.json 里 mydash 的钩子。只认内容和这个版本应有的一模一样的（命令被别人改过的不信任）；
// 用户在 Codex 里关掉（enabled = false）的不动
export function trustCodexHooks() {
  const tg = currentTargets(); let j; try { j = JSON.parse(readText(tg.hooks) || '{}'); } catch { return { ok: false, error: 'hooks.json is not valid JSON' }; }
  const todo = ourCodexHooks(tg, j, readText(codexToml(tg)) || '').filter(e => e.expected && !e.trusted && !e.disabled);
  return { ok: true, trusted: writeCodexTrust(tg, todo) };
}
// 还要用户点「允许」的有几条（接入过、装了钩子才算）
export function codexTrustPending() {
  const rec = readState().codex; if (!rec?.hooksAdded) return 0;
  const tg = currentTargets(); let j; try { j = JSON.parse(readText(tg.hooks) || '{}'); } catch { return 0; }
  return ourCodexHooks(tg, j, readText(codexToml(tg)) || '').filter(e => e.expected && !e.trusted && !e.disabled).length;
}
// 改写钩子前后各看一次：改写前用户信任过的那条（同一个事件），改写后换成新指纹
function carryCodexTrust(tg, before, after) {
  const had = new Set(before.filter(e => e.trustedHash && !e.disabled).map(e => e.ev));
  return writeCodexTrust(tg, after.filter(e => e.expected && !e.trusted && had.has(e.ev)));
}

export default {
  id: 'codex',
  home,
  targets,
  hookFile: 'codex-hooks',
  hooks: HOOKS,
  hookDetail: () => t('bring Codex questions and approval prompts to FolioPier AI, and have it re-ask questions it puts in its reply text'),
  // Codex 只运行用户信任过的钩子，这一步只能用户自己做
  // 信任这一步：onboarding 页据此显示「需要授权 / 已信任」和「允许」按钮（trustAction 是首页 data-setup 的名字）
  trustPending: codexTrustPending,
  trustAction: 'codex-trust',
  hookNote: () => t('Codex runs new hooks only after you allow them: tap Allow under Waiting on you on the FolioPier AI home page, or open Codex in a terminal and type /hooks'),
  decideText: lang => DECIDE[lang] || DECIDE.en,

  // 写 hooks.json 前后各看一次信任：用户信任过的那几条，换成新内容后信任跟着换成新指纹
  // write() 真正写文件；返回 { changes, trustPending }（refresh 用来提示要不要重新点「允许」）
  aroundHooksWrite(tg, j, write) {
    const before = ourCodexHooks(tg, j, readText(codexToml(tg)) || '');
    write();
    const carried = carryCodexTrust(tg, before, ourCodexHooks(tg, j, readText(codexToml(tg)) || ''));
    return { changes: carried ? [{ file: codexToml(tg), detail: t('kept your trust for the updated FolioPier AI hooks') }] : [], trustPending: codexTrustPending() > 0 };
  },

  // 安装：放行规则文件（沙盒外运行）。钩子装完以后写
  extraInstall(tg, rec, plan, { phase }) {
    if (phase !== 'after-hooks') return;
    if (readText(tg.hookRules) !== CODEX_HOOK_RULES) plan.push({ file: tg.hookRules, action: 'write', detail: t('let foliopier ask / asks / approvals / todos reach FolioPier AI from the Codex sandbox'), apply: () => {
      fs.mkdirSync(path.dirname(tg.hookRules), { recursive: true }); fs.writeFileSync(tg.hookRules, CODEX_HOOK_RULES);
      return () => { rec.rulesWritten = true; };
    } });
    plan.push({ file: tg.rules, action: 'write', detail: t('let foliopier publish / ls / url / doctor / feedback run outside the Codex sandbox without asking'), apply: () => {
      fs.mkdirSync(path.dirname(tg.rules), { recursive: true }); fs.writeFileSync(tg.rules, CODEX_RULES);
      return () => { rec.rulesWritten = true; };
    } });
  },
  // 撤销：只删内容和我们写的一模一样的规则文件，而且只在这份安装接入过时
  extraRemove(tg, rec, plan, { phase, known }) {
    if (phase !== 'after-hooks') return;
    delete rec.rulesWritten;
    if (known && readText(tg.rules) === CODEX_RULES) plan.push({ file: tg.rules, action: 'delete', apply: () => fs.rmSync(tg.rules, { force: true }) });
    if (known && readText(tg.hookRules) === CODEX_HOOK_RULES) plan.push({ file: tg.hookRules, action: 'delete', apply: () => fs.rmSync(tg.hookRules, { force: true }) });
  },
  extraStatus: tg => ({ rules: readText(tg.rules) === CODEX_RULES && readText(tg.hookRules) === CODEX_HOOK_RULES }),
  // 更新：给还留着的旧规则加上 foliopier 的别名（用户改过、删掉的不动）
  extraRefresh(tg, rec, done) {
    for (const [file, canonical] of [[tg.rules, CODEX_RULES], [tg.hookRules, CODEX_HOOK_RULES]]) {
      const cur = readText(file);
      if (cur == null || !cur.startsWith('# Written by `mydash integrate codex`')) continue;
      // Only alias permissions that are still present. Preserve user edits and removed files.
      const lines = canonical.split('\n').filter(line => line.startsWith('prefix_rule(pattern=["mydash",'));
      const additions = lines.filter(line => cur.split(/\r?\n/).includes(line))
        .map(line => line.replace('["mydash",', '["foliopier",'))
        .filter(line => !cur.split(/\r?\n/).includes(line));
      if (additions.length) {
        fs.writeFileSync(file, cur + (cur.endsWith('\n') ? '' : '\n') + additions.join('\n') + '\n');
        done.push({ file, detail: t('updated the sandbox rules') });
      }
    }
  },
  // doctor：Codex 里信任了几条（指纹对得上、没被关掉才算；内容改过、没重新信任的，Codex 不会运行）
  extraHealth(tg, j) {
    const untrusted = ourCodexHooks(tg, j, readText(codexToml(tg)) || '').filter(e => !e.trusted || e.disabled).length;
    return {
      untrusted,
      problems: untrusted ? [t('{n} FolioPier AI hook is not trusted in Codex yet, so it does not run|{n} FolioPier AI hooks are not trusted in Codex yet, so they do not run', { n: untrusted })] : [],
      fix: untrusted ? t('Open Codex in a terminal, type /hooks and trust the FolioPier AI hooks') : undefined,
    };
  },
};

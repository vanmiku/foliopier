// Claude Code：~/.claude 下的 CLAUDE.md、skills/mydash、settings.json（放行规则 + 钩子都写在 settings.json 里）。
// 代码从 integrate.mjs 搬过来，行为不变。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from '../i18n.mjs';
import { STATE, ASK_TIMEOUT, stateCmd, askCmd, readConfigFile, writeJsonLike } from './common.mjs';

const CLAUDE_PERMS = ['Bash(mydash publish:*)', 'Bash(mydash ls:*)', 'Bash(mydash url:*)', 'Bash(mydash doctor:*)', 'Bash(mydash feedback:*)'].flatMap(rule => [rule, rule.replace('mydash ', 'foliopier ')]);
// 另外放行：等审批答复、关单、勾待办、问用户（agent 在后台等答复时不能卡在权限确认上）
const HOOK_PERMS = ['Bash(mydash approvals:*)', 'Bash(mydash todos:*)', 'Bash(mydash asks:*)', 'Bash(mydash ask:*)'].flatMap(rule => [rule, rule.replace('mydash ', 'foliopier ')]);
const ALL_PERMS = [...CLAUDE_PERMS, ...HOOK_PERMS];
// settings.json 能不能放心改放行规则：顶层是对象，permissions（有的话）是对象，permissions.allow（有的话）是列表
const isObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const settingsShapeOk = j => isObj(j) && (j.permissions == null || (isObj(j.permissions) && (j.permissions.allow == null || Array.isArray(j.permissions.allow))));
// 解析 settings.json；不是合法 JSON 或形状不对返回 null
const parseSettings = raw => { try { const j = JSON.parse(raw); return settingsShapeOk(j) ? j : null; } catch { return null; } };

const HOOKS = () => [
  { event: 'UserPromptSubmit', command: stateCmd('busy'), timeout: 5 },
  { event: 'Stop', command: stateCmd('idle'), timeout: 5 },
  // 这一轮因为 API 出错、额度用完而结束时，不走 Stop：不记 idle 的话会话会一直显示在忙，审批答复交不过去
  { event: 'StopFailure', command: stateCmd('idle'), timeout: 5 },
  { event: 'SessionEnd', command: stateCmd('ended'), timeout: 5 },
  { event: 'PreToolUse', matcher: 'AskUserQuestion|ExitPlanMode', command: askCmd('claude'), timeout: ASK_TIMEOUT },
  { event: 'PermissionRequest', command: askCmd('claude'), timeout: ASK_TIMEOUT },
];

// 第二段规则：要用户拍板、动手的事交给 FolioPier AI。Claude Code 有 AskUserQuestion 和后台任务
const DECIDE = {
  en: `## Decisions and to-dos for the user go to FolioPier AI
- When the user has to choose or decide, do not leave it as a question at the end of your reply. For a short, single choice, use the AskUserQuestion tool: it shows in the terminal and in the user's FolioPier AI at the same time, and reaches their phone if nobody answers. For a long write-up with several decisions, publish a FolioPier AI approval form (format: the \`foliopier\` skill).
- After publishing an approval form, run \`foliopier approvals wait <project/slug>\` in the background (Bash run_in_background). When the user submits, it wakes you once you finish the current turn. If they answer in the conversation instead, close the form: \`foliopier approvals close <project/slug> --note "<what was decided>"\`. After handling an answer from the page: \`foliopier approvals done <answer id>\`.
- Things only the user can do (type a password, log in, click approve in a console) go in a to-do: \`foliopier publish … --type todo\` with a \`- [ ]\` list. If a command can tell whether an item is done, end it with \`<!-- check: <command> -->\` and it ticks itself. When the user says one is done: \`foliopier todos done <project/slug> "<start of the item>"\`. Also run \`foliopier todos wait <project/slug>\` in the background.
- The user can ask about an approval question or a to-do item on the page. When that wakes you, answer in one or two sentences: \`foliopier asks reply <question id> "<answer>"\`.`,
  zh: `## 要用户拍板、动手的事，交给 FolioPier AI
- 要用户做选择或拍板时，不要只在回复末尾用文字问。简短的、单个的选择，用 AskUserQuestion 选择题问：它会同时出现在终端和用户的 FolioPier AI 上，没人答会推送到手机。先写了一大段内容、要连着拍好几个板的，发 FolioPier AI 审批单（写法见 FolioPier AI skill）。
- 发完审批单，用 Bash 的 run_in_background 在后台跑 \`foliopier approvals wait <项目/slug>\`：用户提交后，它会等你答完手上这一轮再叫醒你。用户在对话里直接答了，就关掉网页上那张：\`foliopier approvals close <项目/slug> --note "定了什么"\`；处理完网页上的答复：\`foliopier approvals done <答复 id>\`。
- 只有用户自己能做的事（输密码、登录网站、在后台点批准），发待办：\`foliopier publish … --type todo\`，内容写成 \`- [ ]\` 清单。能用命令判断做没做完的项，末尾加 \`<!-- check: 命令 -->\`，做完会自动勾上。用户说某项做完了：\`foliopier todos done <项目/slug> "<那一项开头几个字>"\`。发完也在后台跑 \`foliopier todos wait <项目/slug>\`。
- 用户会在审批题、待办项上「问一下」。被叫醒后用一两句话回答：\`foliopier asks reply <问题 id> "回答"\`。`,
};

export default {
  id: 'claude',
  home: () => process.env.MYDASH_CLAUDE_HOME || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  // Claude Code 的放行规则和钩子都在 settings.json 里，所以 hooks 和 settings 是同一个文件
  targets(base) {
    const settings = path.join(base, 'settings.json');
    return { base, doc: path.join(base, 'CLAUDE.md'), skill: path.join(base, 'skills', 'mydash'), hooks: settings, settings };
  },
  hookFile: 'claude-settings',
  hooks: HOOKS,
  hookDetail: () => t('note whether the agent is busy or gone; bring its questions, plan approvals and permission prompts to FolioPier AI, and have it re-ask questions it puts in its reply text'),
  decideText: lang => DECIDE[lang] || DECIDE.en,

  // 安装：settings.json 里加放行规则（钩子之前）；文件不是合法 JSON 时只提示，钩子也不动它
  // ctx.io：这一次运行的读法（integrate.mjs 的 runIO）：某次读不了或者不是合法 JSON，这次运行就不再碰 settings.json（钩子那一步也不碰）
  // 每一步的 apply(io) 写成功才返回改记录的函数；读不了、坏了返回 null，记录不动
  extraInstall(tg, rec, plan, ctx) {
    if (ctx.phase !== 'before-hooks') return;
    const rd = ctx.io.read(tg.settings); const raw = rd.text ?? null;
    if (rd.state === 'unreadable') { plan.push({ file: tg.settings, action: 'skip', detail: t('could not be read; left as is') }); ctx.skipHooks = true; return; }
    let j = {}; let bad = false;
    if (raw != null) { try { j = JSON.parse(raw); } catch { bad = true; } }
    if (bad) { ctx.io.fail(tg.settings); plan.push({ file: tg.settings, action: 'skip', detail: t('not valid JSON; add these to permissions.allow by hand: {list}', { list: CLAUDE_PERMS.join(', ') }) }); ctx.skipHooks = true; return; }
    if (!settingsShapeOk(j)) { ctx.io.fail(tg.settings); plan.push({ file: tg.settings, action: 'skip', detail: t('not in the shape FolioPier AI expects; left as is') }); ctx.skipHooks = true; return; }
    const allow = j.permissions?.allow || [];
    const add = ALL_PERMS.filter(p => !allow.includes(p));
    if (add.length) plan.push({ file: tg.settings, action: 'add-permissions', detail: add.join(', '), apply: io => {
      const rd1 = io.read(tg.settings); if (rd1.state === 'unreadable') return null; // 这一步读不了就不写
      const raw1 = rd1.text ?? null;
      const cur = parseSettings(raw1 || '{}'); if (!cur) { io.fail(tg.settings); return null; }
      const created = raw1 == null;
      const createdPermissions = !rec.permissionsAdded?.length && !cur.permissions; const createdAllow = !rec.permissionsAdded?.length && Boolean(cur.permissions) && !cur.permissions.allow;
      cur.permissions = cur.permissions || {}; cur.permissions.allow = [...(cur.permissions.allow || []), ...add];
      fs.mkdirSync(path.dirname(tg.settings), { recursive: true });
      writeJsonLike(tg.settings, cur, raw1);
      return () => {
        if (created) rec.createdSettings = true;
        if (createdPermissions) rec.createdPermissions = true; else if (createdAllow) rec.createdAllow = true;
        rec.permissionsAdded = [...new Set([...(rec.permissionsAdded || []), ...add])];
      };
    } });
  },
  // 撤销：只删自己加的放行规则；settings.json 是我们建的、删完只剩空壳，整个删掉
  extraRemove(tg, rec, plan, { phase, io: planIO }) {
    if (phase === 'before-hooks' && rec.permissionsAdded?.length) {
      // 先看一眼：读不了、不是合法 JSON、放行规则那里形状不对（比如 allow 不是列表）：报出来，这次运行不再碰 settings.json（钩子也不撤），记录留着
      const rd0 = planIO.read(tg.settings);
      if (rd0.state === 'unreadable') { plan.push({ file: tg.settings, action: 'skip', detail: t('could not be read; left as is') }); return; }
      if (rd0.state === 'ok' && !parseSettings(rd0.text || '{}')) { planIO.fail(tg.settings); plan.push({ file: tg.settings, action: 'skip', detail: t('not in the shape FolioPier AI expects; left as is') }); return; }
    }
    if (phase === 'before-hooks' && rec.permissionsAdded?.length) plan.push({ file: tg.settings, action: 'remove-permissions', detail: rec.permissionsAdded.join(', '), apply: io => {
      const rd = io.read(tg.settings); if (rd.state === 'unreadable') return null; // 读不了：不写，记录留着
      const raw = rd.text ?? null; const j = parseSettings(raw || '{}'); if (!j) { io.fail(tg.settings); return null; }
      if (j.permissions?.allow) {
        j.permissions.allow = j.permissions.allow.filter(p => !rec.permissionsAdded.includes(p));
        if (!j.permissions.allow.length && (rec.createdAllow || rec.createdPermissions)) delete j.permissions.allow;
        if (!Object.keys(j.permissions).length && rec.createdPermissions) delete j.permissions;
      }
      if (raw != null) writeJsonLike(tg.settings, j, raw);
      return () => { delete rec.permissionsAdded; delete rec.createdAllow; delete rec.createdPermissions; };
    } });
    if (phase === 'after-hooks' && rec.createdSettings) plan.push({ file: tg.settings, action: 'tidy', apply: io => {
      const rd = io.read(tg.settings); if (rd.state === 'unreadable') return null;
      const j = parseSettings(rd.text || '{}'); if (!j) { io.fail(tg.settings); return null; }
      if (!j.permissions?.allow?.length) delete j.permissions; if (!Object.keys(j).length) fs.rmSync(tg.settings, { force: true });
      return () => { delete rec.createdSettings; };
    } });
  },
  extraStatus(tg) {
    const allow = parseSettings(readConfigFile(tg.settings).text || '{}')?.permissions?.allow || [];
    return { permissions: ALL_PERMS.every(p => allow.includes(p)) };
  },
  // 更新：补上这个版本新有的放行规则
  // io：这一次运行的读法；读不了、不是合法 JSON 的，这次运行里钩子那一步也不再碰 settings.json
  extraRefresh(tg, rec, done, io) {
    if (!rec.permissionsAdded?.length) return;
    try {
      const rd = io.read(tg.settings); if (rd.state === 'unreadable') return;
      const raw = rd.text ?? null; const j = parseSettings(raw || '{}'); if (!j) { io.fail(tg.settings); return; } // 不是合法 JSON、形状不对：这次运行不再碰
      const allow = j.permissions?.allow || [];
      // 只加这个版本新有的；以前加过、用户自己删掉的不加回来
      const seen = new Set([...(rec.permissionsAdded || []), ...(rec.permissionsSkipped || [])]);
      const candidates = ALL_PERMS.filter(p => !allow.includes(p) && !seen.has(p));
      const skipped = candidates.filter(p => p.startsWith('Bash(foliopier ') && !allow.includes(p.replace('foliopier ', 'mydash ')));
      const add = candidates.filter(p => !skipped.includes(p));
      if (skipped.length) {
        rec.permissionsSkipped = [...new Set([...(rec.permissionsSkipped || []), ...skipped])];
        done.push({ file: STATE, detail: t('kept your removed allow rules disabled') });
      }
      if (add.length) {
        j.permissions = { ...(j.permissions || {}), allow: [...allow, ...add] }; writeJsonLike(tg.settings, j, raw);
        rec.permissionsAdded = [...new Set([...rec.permissionsAdded, ...add])]; done.push({ file: tg.settings, detail: t('added the new allow rules: {list}', { list: add.join(', ') }) });
      }
    } catch { io.fail(tg.settings); } // 写不进：这次运行里钩子那一步也不再碰 settings.json
  },
};

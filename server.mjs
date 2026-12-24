import { pruneItems, pruneKey } from './lib/maintain.mjs';
import { officePreviewStatus } from './lib/office.mjs';
import { EVENT_MODES, PROJECT_MODES, isClockTime, maySendInstantly, notificationMode, notificationRules } from './lib/notification-rules.mjs';
import { saveTemplate, saveReview, allTemplates, reviewMatchesVersion } from './lib/review-templates.mjs';
import { sendHelp } from './lib/send-help.mjs';
import { commentRequest, requestVersion } from './lib/comment-request.mjs';
import { claimComments, settleComments, shownComments } from './lib/comment-send.mjs';
import { templatesPage, acceptancePage, templateHref, acceptanceHref } from './lib/template-views.mjs';
import { createHandoff, confirmHandoff } from './lib/handoffs.mjs';
import { handoffPage, handoffHref } from './lib/handoff-views.mjs';
import { readWorkflow, validRef } from './lib/workflow-state.mjs';
import { decisionSource, saveDecision } from './lib/project-decisions.mjs';
import { decisionsPage, decisionHref } from './lib/decision-views.mjs';
import { comparisonLink, exactFile, recordToken, reviewable, reviewFiles } from './lib/version-review.mjs';
import { comparisonPage } from './lib/version-review-views.mjs';
import { CommentReviewError, commentReviewPath, decideCommentReview, isReviewRef, isReviewVersion, requestCommentReviews, returnedCommentReview } from './lib/comment-reviews.mjs';
import { commentReviewPage } from './lib/comment-review-views.mjs';
import { packageCandidate, packageError, packageId } from './lib/package-snapshots.mjs';
import { packageOwnerPage } from './lib/workflow-views.mjs';
import { BRAND_NAME, BRAND_SHORT, THEME_COLOR, GROUND_COLOR } from './lib/brand.mjs';
import { projectConversationContext, listSessions, readSession, refreshSession, connectSession, cancelAppDelivery, uploadSessionImage, readSessionImage, sessionImageStorage, cleanSessionImages, discardSessionImage, sendSession, sessionAgent, sessionMatches, publishedBeside, publishingSession, deliveryFate, watchUnsent, sessionKnown, sessionsIndexing, replyAfter, validExpect } from './lib/sessions.mjs';
import { sessionFilter, sessionRows, sessionsListPage, messageRows, sessionPage, stateLabel } from './lib/sessionviews.mjs';
// mydash 网页服务：只监听 127.0.0.1。访问方式由安装时选：只本机，或由 tailscale serve 转发到 tailnet。
// 两个端口：PORT 是工作台；CONTENT_PORT 只提供原始文件，网页类产物在这里运行，和工作台不同源，脚本碰不到工作台的接口。
import http from 'node:http';
import { HttpsAccess } from './lib/https-access.mjs';
import { shareDefaults, createShare, publishPackage, maintainPackageCopies, listShares, getShare, currentShare, ownerShare, updateShare, resetShareCode, revokeShare, ownerShareComments, resolveShareComment } from './lib/shares.mjs';
import { shareNetworkStatus, configureSharing, shareLocalPort } from './lib/share-network.mjs';
import { createShareHandler } from './lib/share-server.mjs';
import { buildShareSnapshot, shareResourcePath, openShareMedia, safeAssetBytes, SHARE_ASSET_TYPE } from './lib/share-resources.mjs';
import { shareReaderPage, packageReaderEntry, packageReaderPage } from './lib/share-public-views.mjs';
import { findPdfBrowser } from './lib/share-pdf.mjs';
import { externalFeedbackItems, resolveExternalFeedback } from './lib/share-feedback.mjs';
import { CodexQuestions } from './lib/codex-questions.mjs';
import { spawn } from 'node:child_process';
import { which } from './lib/sys.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { inRequest } from './lib/request-scope.mjs';
import { send, sendFile, NO_GZIP } from './lib/http-send.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HOME, DATA_DIR, CONFIG_PATH, scanAll, readMeta, latest, publicationKey, samePublication, readConfig, updateConfig, baseUrl, automaticBaseUrl, localUrl, contentPort, httpsContentPort, INSTALL_ID, cleanName } from './lib/store.mjs';
import { vapidKeys, subscriptions, addSubscription, removeSubscription, sendWebPush } from './lib/webpush.mjs';
import { t, htmlLang, lang, withLang, defaultLang } from './lib/i18n.mjs';
import { vendorFiles, clientI18n, assetId } from './lib/assets.mjs';
import { kindOf, mimeOf, VIEWABLE, DIFFABLE, REVIEW_COMPARE } from './lib/kinds.mjs';
import { renderFile } from './lib/render.mjs';
import { parseView } from './lib/listview.mjs';
import { homePage, projectPage, digestPage, digestPicks, itemPage, tableFilePage, notFoundPage, loginPage, pairPage, setBuild, setAssetId, setViewTimezone, setNavSource, setReadSource, setNamesSource, setPinsSource, setResponsesSource, setTodosSource, setSessionsSource, settingsPage, channelRows, pushSummary, promptPage, sidebar, runningFragment, searchPage, dname, ACTIVE_RE } from './lib/views.mjs';
import { needsPage } from './lib/arrivals.mjs';
import { setMuted, setArchived, setArchivedMany, autoArchiveDays } from './lib/quiet.mjs';
import { needsGroups, waitingItemIds } from './lib/needs.mjs';
import { readResponses, peekResponses, addApproval, addComment, deleteComment, latestApproval, setTodo, addAsk, linkCommentSession, ASK_MAX } from './lib/responses.mjs';
import { versionTodos, todoProgress, checksAllowed } from './lib/todo.mjs';
import { approvalStatus, syncOpen } from './lib/waiting.mjs';
import { runChecks } from './lib/todocheck.mjs';
import { sourceOf, onThisComputer, reveal } from './lib/reveal.mjs';
import { createPrompt, getPrompt, allPrompts, pendingPrompts, promptVisible, cliPromptDelay, cliPromptDue, markCliPromptReady, revealCliPrompt, claimCliPromptPush, answerPrompt, validatePromptAnswer, nativeFailureReason, nativeFailureMessage, setNativeFailure, setNativeDelivery, setPromptStatus, touchPrompt, reapPrompts, promptTitle, promptsEnabled, mirroredNative, notDeliveredMessage, uncertainMessage, unreachableMessage, inFlightMessage, changedMessage, finishNativeDelivery, settleNativeRecords, missingMessage, nativeUnavailable, setNativeAvailability, dismissPrompt, isPlanReview, nativeSuspended, setNativeSuspended, suspendedMessage } from './lib/prompts.mjs';
import { planEvidence } from './lib/antigravity-plans.mjs';
import { startNativeWatches, nativeDeliver } from './lib/agent-adapters/native.mjs';
import { nativeSettings, nativeSettingIds } from './lib/agent-adapters/native-settings.mjs';
import { answerableNow, ruledOut } from './lib/antigravity-watch.mjs';
import { projectForSession, agentInfo, agentCaps, agentCan, takesExactText } from './lib/agents.mjs';
import { questionsOf, validateAnswers, summarize } from './lib/approval.mjs';
import { renderDiff } from './lib/diff.mjs';
import { search } from './lib/search.mjs';
import { createNotifier, notifySettings, sendTo, sendPush, externalCommentMessage, setLocalLinkBase, CHANNEL_TYPES, CHANNELS, badField, telegramChat, withChannels, newChannelId, publicChannel } from './lib/notify.mjs';
import { tokenName } from './lib/remote.mjs';
import { rememberNames, withOwnLinks } from './lib/own-links.mjs';
import { relayFor, relayContentOrigin, relaysVersion, listRelays, RELAY_HEADER, RELAY_CONTENT_HEADER, RESERVED_PREFIX } from './lib/relay.mjs';
import { shouldWatch, watchReply, checkReplies, hasWatches } from './lib/reply-notify.mjs';
import { commitPublish, regenerateOfficePreview } from './lib/publish.mjs';
import { readResponses as readResp, openComments as openCm, closeComments } from './lib/responses.mjs';
import os from 'node:os';
import { isMuted } from './lib/quiet.mjs';
import { CATEGORY_LABEL } from './lib/categories.mjs';
import { approvalState, approvalData, readState, PAGE_CSP } from './lib/views.mjs';
import { spriteHtml, spriteFor } from './lib/icons.mjs';
import { firstChangedFile } from './lib/articleviews.mjs';
import { readMap, markRead, markUnread, markAllRead } from './lib/readstate.mjs';
import { projectNames, setProjectName } from './lib/names.mjs';
import { loadProjectColors, assignProjectColors } from './lib/projcolor.mjs';
import { pins, setPin } from './lib/pins.mjs';
import { watchNode, watchSystem } from './lib/tailscale.mjs';
import { checkForUpdate, startUpdate, status as updateStatus, readUpdate, writeUpdate } from './lib/update.mjs';
import { setupStatus, allowCodexHooks, startBootSetup, setTailnetInfo, tailscalePlan, startTailscaleSetup, tailscaleSeen, tailscaleLater } from './lib/actions.mjs';
import { onboardingStatus, canPublish, onboardingIntegration, setupHelpMessage, setOnboardingDismissed } from './lib/onboarding.mjs';
import { classify, lanHostOk, validSession, checkCode, sessionCookie, rateLimited, noteFailure, accessCode, prettyCode, lanUrls, lanAddresses, loginUrl, qrSvg, deviceCount,
  instanceId, sessionInfo, requestDevice, pairStatus, accessDevices, approveDevice, rejectDevice, revokeDevice, resetAccess, logoutSession, clearSessionCookies, withLanRequest } from './lib/lan.mjs';

const APP = path.dirname(fileURLToPath(import.meta.url));
const cfg = readConfig();
const PORT = Number(process.env.MYDASH_PORT || cfg.port || 4870);
// 始终监听本机；开了局域网访问（config.lan）再额外监听这台机器的局域网地址。
// 不用 0.0.0.0 / '::'：tailscale serve 可能占着 tailnet 网卡上的同一个端口，监听全部网卡会冲突。
let LAN = cfg.lan === true;
const HOST = process.env.MYDASH_HOST || '127.0.0.1';
const CONTENT_PORT = contentPort();
const HTTPS_CONTENT_PORT = httpsContentPort();
const httpsAccess = new HttpsAccess({ config: readConfig, installationId: INSTALL_ID, contentPort: () => HTTPS_CONTENT_PORT });
const verifiedHttps = () => httpsAccess.peek().state === 'ready' ? httpsAccess.peek().httpsUrl : '';
const shareUrl = () => verifiedHttps() || automaticBaseUrl();
// a tailnet name is refused while this computer is signed in to a tailnet FolioPier AI was not set up for (refreshHosts)
setLocalLinkBase(shareUrl, url => { const h = new URL(url).hostname.toLowerCase(); return !tailnetAway || !(readConfig().tailnetNames || []).some(n => h === String(n).toLowerCase() || h.startsWith(String(n).toLowerCase() + '.')); });
const networkAddress = (c = readConfig()) => ({
  networkUrl: baseUrl(c),
  networkUrlLocked: Boolean(process.env.MYDASH_BASE_URL),
});
const nativeQuestions = new CodexQuestions();
const questionOwner = crypto.randomUUID();
const checkHttps = () => httpsAccess.refresh().then(() => syncAddress()).catch(() => {});
setTimeout(checkHttps, 500).unref();
setInterval(checkHttps, 15000).unref();

// 防 DNS 重绑定：只接受已知的 Host。本机地址、allowedHosts 里的名字，和这台设备在 tailnet 里现在的名字：
// 短名，或 <短名>.<tailnet 的 DNS 后缀>（后缀还不知道时，独立设备登录前，任何 *.ts.net）。
// 名字、后缀、端口变了就 refreshHosts() 重建，旧名字不再放行
const reEsc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let ALLOWED_HOSTS = new Set(), CONTENT_HOSTS = new Set(), TAILNET_MAIN = null, TAILNET_CONTENT = null;
// 这台电脑的 Tailscale 登录的是没给 FolioPier 设过的 tailnet（每分钟的检查发现的）：这期间 tailnet 名字一律不放行。
// Tailscale 按账号分别保存转发，切回以前用过的账号会把那时的转发原样带回来，检查关掉它们之前也进不来
let tailnetAway = false;
function refreshHosts(c = readConfig()) {
  // 换成只在本机用时安装会删掉 tailnetNames；没写 access 的早先配置照旧认这些名字
  const names = tailnetAway ? [] : (c.tailnetNames || []).map(n => String(n).toLowerCase());
  const away = tailnetAway ? (c.tailnetNames || []).map(n => String(n).toLowerCase()) : [];
  const isAway = h => { const n = String(h).toLowerCase().replace(/:\d+$/, ''); return away.some(a => n === a || n.startsWith(a + '.')); };
  const main = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, '127.0.0.1', 'localhost', ...(c.allowedHosts || []).filter(h => !isAway(h))]);
  // 自动地址不是 tailnet 名字时（比如 MYDASH_BASE_URL、早先手写的地址）照旧放行；tailnet 名字由下面的规则管
  try { const u = new URL(automaticBaseUrl(c)); if (!names.some(n => u.hostname === n || u.hostname.startsWith(n + '.')) && !isAway(u.host)) main.add(u.host); } catch {}
  const content = new Set([...main].flatMap(h => [CONTENT_PORT, HTTPS_CONTENT_PORT].map(p => `${h.replace(/:\d+$/, '')}:${p}`)));
  try { if (c.contentOrigin) content.add(new URL(c.contentOrigin).host); } catch {}
  ALLOWED_HOSTS = main; CONTENT_HOSTS = content;
  const TN = names.map(reEsc).join('|');
  const suffix = c.tailnetSuffix ? `\\.${reEsc(String(c.tailnetSuffix).toLowerCase())}` : '\\.[a-z0-9-]+\\.ts\\.net';
  const ports = [...new Set([80, 443, Number(c.publicPort || 80), Number(c.httpsPort || 443)])].join('|');
  TAILNET_MAIN = TN ? new RegExp(`^(${TN})(${suffix})?(:(${ports}))?$`, 'i') : null;
  TAILNET_CONTENT = TN ? new RegExp(`^(${TN})(${suffix})?:(${CONTENT_PORT}|${HTTPS_CONTENT_PORT})$`, 'i') : null;
}
refreshHosts(cfg);
const hostOk = h => ALLOWED_HOSTS.has(h) || Boolean(TAILNET_MAIN?.test(h));
const contentHostOk = h => CONTENT_HOSTS.has(h) || Boolean(TAILNET_CONTENT?.test(h));
const tsLog = m => console.log(new Date().toISOString(), m);
// 这台设备在 tailnet 里的真实名字（这台电脑，或早先的独立设备）：被占用时 Tailscale 会自动改名，用户也可能在后台改名。
// 网址和放行的主机名都跟着它走，旧名字不再放行
let tailnetUp = false;
function useNodeName(short, fqdn, suffix) {
  tailnetUp = true;
  const c = readConfig(), names = c.tailnetNames || [];
  if (names.length === 1 && names[0] === short && (!suffix || c.tailnetSuffix === suffix)) return syncAddress();
  const old = names.filter(n => n !== short).map(n => String(n).toLowerCase());
  // 旧名字连同它的完整名字（name.xxx.ts.net）一起不再放行
  const isOld = h => { const n = String(h).toLowerCase().replace(/:\d+$/, ''); return old.some(o => n === o || (n.startsWith(o + '.') && n.endsWith('.ts.net'))); };
  updateConfig(x => ({ ...rememberNames(x, old), tailnetNames: [short], ...(suffix ? { tailnetSuffix: suffix } : {}),
    allowedHosts: [...new Set([...(x.allowedHosts || []).filter(h => !isOld(h)), short])] }));
  refreshHosts();
  tsLog(`tailnet name: ${fqdn || short}`);
  syncAddress();
}
// 自动地址：tailnet 的 HTTPS 验证通过（证书、两个端口都是这台工作台）就用 HTTPS，不然用 http://短名。
// 已经在用 HTTPS 时，复查中或暂时打不开（五分钟以内）先不换回去，免得网址来回跳
let httpsBadSince = 0;
function syncAddress() {
  const c = readConfig();
  if (!tailnetUp || (c.access !== 'tailscale' && c.access !== 'tailscale-node')) return;
  const short = (c.tailnetNames || [])[0]; if (!short) return;
  const pub = Number(c.publicPort || 80), http = `http://${short}${pub === 80 ? '' : ':' + pub}`;
  const h = httpsAccess.peek();
  let want = http;
  if (h.state === 'ready') { want = h.httpsUrl; httpsBadSince = 0; }
  else if (h.httpsUrl && c.baseUrl === h.httpsUrl) {
    if (h.state === 'checking') want = c.baseUrl;
    else { httpsBadSince ||= Date.now(); if (Date.now() - httpsBadSince < 5 * 60_000) want = c.baseUrl; }
  }
  if (c.baseUrl !== want) { updateConfig(x => ({ ...x, baseUrl: want })); refreshHosts(); tsLog(`address: ${want}`); }
}

// 静态资源版本号（每次部署变化）
const BUILD = crypto.createHash('sha1').update(['static/ds.css', 'static/app.css', 'static/shell.css', 'static/arrivals.css', 'static/app.js', 'static/prompt-form.js', 'static/keyboard.js', 'static/triage.js', 'static/listview.js', 'static/file-nav.js', 'static/share-owner.js', 'static/share-owner.css', 'static/share-public.js', 'static/share-public.css', 'static/lan-auth.js', 'static/sessions.js', 'static/delivery-ui.js', 'static/workflows.js', 'static/workflows.css', 'static/article-sessions.js', 'static/reading.css', 'static/doc.css', 'static/triage.css', 'static/sessions.css', 'static/cmdk.js', 'static/cmdk.css', 'static/doc-tools.js', 'static/pages.css', 'static/pdf-view.mjs', 'static/icon.svg', 'static/favicon.ico', 'static/icon-180.png', 'static/icon-192.png', 'static/icon-512.png', 'static/icon-maskable-512.png', 'lib/locales/zh.mjs'].map(f => { try { return fs.statSync(path.join(APP, f)).mtimeMs; } catch { return 0; } }).join('|') + lang()).digest('hex').slice(0, 8);
setBuild(BUILD);
const ASSET_ID = assetId(APP);
setAssetId(ASSET_ID);
// 浏览器端用到的译文，按语言各算一份（页面语言可以按设备选，见 withLang）
const I18N_JS = {};
const i18nJs = l => (I18N_JS[l] ??= clientI18n(APP, l));

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- 索引缓存 + 变更推送 ----------
// 新鲜度不只靠 fs.watch（Linux 上递归监听新建的目录会慢一拍）：最多每秒核对一次各级目录的修改时间
let INDEX = null; let INDEX_AT = 0; let INDEX_SIG = 0; let SIG_AT = 0;
function dataSig() {
  let sig = 0;
  try {
    sig += fs.statSync(DATA_DIR).mtimeMs;
    for (const p of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
      if (!p.isDirectory() || p.name.startsWith('.')) continue;
      const pd = path.join(DATA_DIR, p.name); sig += fs.statSync(pd).mtimeMs;
      for (const sl of fs.readdirSync(pd, { withFileTypes: true })) if (sl.isDirectory() && !sl.name.startsWith('.')) sig += fs.statSync(path.join(pd, sl.name)).mtimeMs;
    }
  } catch {}
  return sig;
}
function index() {
  const now = Date.now();
  if (INDEX && now - SIG_AT > 1000) { SIG_AT = now; if (dataSig() !== INDEX_SIG) INDEX = null; }
  if (!INDEX || now - INDEX_AT > 15000) { INDEX_SIG = dataSig(); SIG_AT = now; INDEX = scanAll(); INDEX_AT = now; assignProjectColors(INDEX.map(m => m.project)); }
  return INDEX;
}
loadProjectColors(path.join(HOME, 'state', 'project-colors.json'));
setNavSource(index);
setReadSource(readMap);
setNamesSource(projectNames);
setPinsSource(pins);
setResponsesSource(peekResponses);
setTodosSource(m => versionTodos(m.project, m.slug, latest(m)));
// 项目栏的「运行中」：终端会话（会话功能关着时 listSessions 返回空）
setSessionsSource(() => listSessions());
// 条目某个版本的主文档原文（审批单要从里面读题目）
function mainText(project, slug, ver) {
  if (!ver || ver.kind !== 'md') return '';
  const abs = safeJoin(path.join(DATA_DIR, project, slug, `v${ver.v}`), ver.main);
  try { return abs ? fs.readFileSync(abs, 'utf8') : ''; } catch { return ''; }
}
const clients = new Set();
const pending = new Map();
let flushTimer = null;
// 条目有变化：清缓存，合并 250ms 内的事件推给打开的页面。来源是 fs.watch，或 CLI 发布后的通知（/api/published）
let notifier = null; // 推送通知，见下面
function noteChange(project, slug) {
  INDEX = null;
  if (notifier) { const meta = readMeta(project, slug); if (meta?.versions?.length) { meta.project = project; meta.slug = slug; notifier.onChange(meta); } }
  pending.set(project + '/' + slug, { project, slug });
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    for (const ev of pending.values()) {
      const msg = `event: change\ndata: ${JSON.stringify({ ...ev, v: latest(readMeta(ev.project, ev.slug) || { versions: [] })?.v })}\n\n`;
      for (const c of clients) c.write(msg);
    }
    pending.clear();
  }, 250);
}
// 监听出错（比如 Linux 上刚建的目录转眼就被删了）不能把服务带崩：记一笔，过一秒重新监听；这期间靠 index() 里的定时核对
function watchData() {
  try {
    const w = fs.watch(DATA_DIR, { recursive: true }, (_evt, filename) => {
      if (!filename) { INDEX = null; return; }
      const parts = filename.split(path.sep);
      if (parts.length < 2 || parts[0].startsWith('.')) return;
      const base = parts[parts.length - 1];
      if (parts.length === 3 && base === 'responses.json') { broadcast('response', { id: `${parts[0]}/${parts[1]}` }); return; }
      if (parts.length > 2 && base !== 'meta.json') return; // 其余只关心 meta.json 和整个条目被删
      noteChange(parts[0], parts[1]);
    });
    w.on('error', e => { console.error(new Date().toISOString(), 'fs.watch lost track of a folder (', e.code || e.message, '), watching again'); try { w.close(); } catch {} INDEX = null; setTimeout(watchData, 1000).unref(); });
  } catch (e) { console.error('fs.watch failed; falling back to periodic index refresh:', e.message); }
}
watchData();

setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000).unref();
// 推送：新版本发一条；每天定点一条今日摘要
notifier = createNotifier({
  items: () => index(), isMuted,
  describe: meta => {
    const l = meta.versions[meta.versions.length - 1]; const proj = projectNames()[meta.project]?.name || meta.project;
    const cat = l.category && l.category !== 'other' && Object.hasOwn(CATEGORY_LABEL, l.category) ? t(CATEGORY_LABEL[l.category]) : '';
    if (l.category === 'approval') return { title: t('Awaiting your approval: {title}', { title: l.title }), body: proj };
    if (l.category === 'todo') return { title: t('To-do for you: {title}', { title: l.title }), body: proj };
    return { title: `${proj}${cat ? ' · ' + cat : ''}${l.v > 1 ? ` · v${l.v}` : ''}`, body: l.title + (l.note ? `\n${l.note}` : '') };
  },
  log: m => console.error(new Date().toISOString(), m),
});
// 终端里的提问（lib/prompts.mjs）：等答案的进程长轮询；答了、回终端答、取消时叫醒它们
const promptWaiters = new Map();  // id → Set<resolve>
function wakePrompt(id) {
  for (const done of promptWaiters.get(id) || []) done();
  promptWaiters.delete(id);
  const p = getPrompt(id);
  if (promptVisible(p)) {
    broadcast('prompt', { id, ...(p.cliFirst ? { status: p.status } : {}) });
    broadcast('response', {});
  }
}
async function closeRejectedCodexQuestion(p) {
  if (p?.status !== 'pending' || p.nativeDelivery || p.native?.tool !== 'request_user_input_async') return false;
  if (!await nativeQuestions.rejectedAsync(p) || p.status !== 'pending' || p.nativeDelivery) return false;
  setNativeFailure(p.id, 'question_rejected');
  setPromptStatus(p.id, 'cancelled');
  wakePrompt(p.id);
  return true;
}
function pushPrompt(p) {
  if (!maySendInstantly('question', p.project) || nativeUnavailable(p) || nativeSuspended(p)) return;
  const who = agentInfo(p.tool)?.name || BRAND_NAME;
  // An agent whose own window asks (native caps): a provider's error text can echo the question or the command, so only channel
  // names and status codes are logged
  const bounded = agentCaps(p.tool).questions === 'native' || agentCaps(p.tool).permissions === 'native';
  const brief = r => (r.results || []).filter(x => !x.ok).map(x => `${/^[a-z]{2,12}$/.test(x.type) ? x.type : 'channel'}:${Number.isInteger(x.status) ? x.status : 'failed'}`).join(' ');
  sendPush({ title: t('{tool} is waiting for you · {project}', { tool: who, project: projectNames()[p.project]?.name || p.project }), body: promptTitle(p).slice(0, 200), path: `/prompts/${p.id}` })
    .then(r => { if (!r.ok && r.error !== 'not configured') console.error(new Date().toISOString(), bounded ? `prompt push failed: ${p.id} ${brief(r)}` : `prompt push failed: ${r.error}`); });
}
// 30 秒（config.prompts.pushDelay）还没人答，推送到手机。每份至多一个计时器：再排一次（比如暂停后又能答了）先清掉旧的；
// 提问总开关关着时不排
const pushTimers = new Map();
function schedulePromptPush(p) {
  const delay = Number(readConfig().prompts?.pushDelay ?? 30) * 1000;
  clearTimeout(pushTimers.get(p.id)); pushTimers.delete(p.id);
  if (delay < 0 || !promptsEnabled()) return;
  const timer = setTimeout(() => {
    pushTimers.delete(p.id);
    const cur = getPrompt(p.id); if (cur?.status === 'pending' && promptsEnabled()) pushPrompt(cur); // switched off meanwhile: none
  }, Math.max(0, delay));
  timer.unref();
  pushTimers.set(p.id, timer);
}

function openCliPrompt(p) {
  const browser = process.platform === 'darwin' ? '/usr/bin/open' : which('xdg-open');
  if (!browser) return;
  const child = spawn(browser, [`${localUrl()}/prompts/${p.id}`], { stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

async function updateCliPrompt(p, settings) {
  if (p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner === questionOwner) return;
  let result, failure;
  try { result = await nativeQuestions.cliStatus(p); }
  catch (e) { failure = nativeFailureReason(e.reason); }
  if (p.status !== 'pending' || !promptsEnabled()
    || (p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner === questionOwner)) return;
  if (result?.state === 'answered' || result?.state === 'cancelled') {
    if (result.source === 'web' && p.nativeDelivery?.candidate)
      answerPrompt(p.id, p.nativeDelivery.candidate, { by: 'web' });
    else setPromptStatus(p.id, result.state === 'answered' ? 'terminal' : 'cancelled');
    setNativeDelivery(p.id, null);
    wakePrompt(p.id);
    return;
  }
  if (result?.state === 'ready') markCliPromptReady(p);
  // A previously observed request can disappear just before its transcript
  // receipt arrives. Give that receipt a chance to close the mirror first.
  if (p.cliFirst.readyAt && failure === 'question_not_ready') return;
  if (!p.cliFirst.revealedAt && cliPromptDue(p) > Date.now()) return;
  const changed = p.nativeFailure?.reason !== failure;
  if (changed) setNativeFailure(p.id, failure);
  if (revealCliPrompt(p)) {
    wakePrompt(p.id);
    if (p.cliFirst.delayMs > 0) {
      broadcast('prompt-available', { id: p.id });
      if (settings.cliOpenBrowser === true && result?.state === 'ready') openCliPrompt(p);
    }
  } else if (changed) wakePrompt(p.id);
  if (claimCliPromptPush(p, settings.pushDelay ?? 30)) pushPrompt(p);
}

let checkingCliPrompts = false;
async function checkCliPrompts() {
  if (checkingCliPrompts) return;
  checkingCliPrompts = true;
  try {
    const settings = readConfig().prompts || {};
    const rows = pendingPrompts().filter(p => p.cliFirst && settings.enabled !== false);
    await Promise.allSettled(rows.map(p => updateCliPrompt(p, settings)));
    const active = new Set(pendingPrompts().filter(p => p.cliFirst && settings.enabled !== false).map(p => p.session));
    await Promise.all([...nativeQuestions.daemon.questionSubscriptions.keys()]
      .filter(id => !active.has(id)).map(id => nativeQuestions.daemon.unwatchQuestions(id)));
  } finally {
    checkingCliPrompts = false;
  }
}
setInterval(() => { checkCliPrompts().catch(() => {}); }, 1_000).unref();
let checkingQueuedAnswers = false;
async function checkQueuedAnswers() {
  if (checkingQueuedAnswers) return;
  checkingQueuedAnswers = true;
  try {
    // Reconcile answers saved by versions that used the Codex message queue.
    for (const p of allPrompts().filter(p => p.nativeDelivery?.transport === 'queue')) {
      const delivery = p.nativeDelivery;
      if (delivery.state === 'dispatching' && delivery.owner === questionOwner) continue;
      try {
        if (p.status !== 'pending') {
          if (await nativeQuestions.cancelQueuedAnswer(p)) setNativeDelivery(p.id, null);
          continue;
        }
        const source = await nativeQuestions.queuedOutcome(p);
        if (p.nativeDelivery !== delivery || p.status !== 'pending') continue;
        if (source === 'web') answerPrompt(p.id, delivery.candidate, { by: 'web' });
        else if (source === 'native') setPromptStatus(p.id, 'terminal');
        else continue;
        setNativeDelivery(p.id, null);
        wakePrompt(p.id);
      } catch { /* The next read can reconcile an unavailable queue. Never resend. */ }
    }
  } finally { checkingQueuedAnswers = false; }
}
setInterval(() => { checkQueuedAnswers().catch(() => {}); }, 2000).unref();
// 等答案的进程每 25 秒来问一次；45 秒没来（终端那边答了、按了 Esc，进程被结束），就算取消了
setInterval(() => { for (const p of reapPrompts()) wakePrompt(p.id); }, 10_000).unref();
// Questions and approvals an agent asks in its own window, mirrored here (lib/agent-adapters/native.mjs). The copies are kept alive by the
// watcher itself (no hook process waits on them), so the reaper above leaves them alone while the step still waits.
// copies a previous server process left half-way (delivered but not marked answered; a claim it never finished)
for (const id of settleNativeRecords(questionOwner)) wakePrompt(id);
const nativeWatches = startNativeWatches({
  owner: questionOwner,
  onChange: id => wakePrompt(id),
  onCreated: p => { schedulePromptPush(p); wakePrompt(p.id); },
  log: m => console.error(new Date().toISOString(), m),
});
process.once('exit', () => { for (const w of Object.values(nativeWatches)) w.stop(); });

// 待办的自动检测（<!-- check: 命令 -->）：每两分钟查一次；打开某份待办时也马上查它（同一份正在查时不重复，两次至少隔 5 秒）
const autoLog = m => console.log(new Date().toISOString(), m);
let checking = false;
async function autoCheck(only = null) {
  if (checking && !only) return;
  if (!only) checking = true;
  try { for (const id of await runChecks(index(), { only, log: autoLog })) { INDEX = null; broadcast('response', { id }); } }
  catch (e) { autoLog(`auto-check failed: ${e.message}`); }
  finally { if (!only) checking = false; }
}
const lastCheck = new Map(); const runningCheck = new Set();
function checkSoon(id) {
  const now = Date.now(); if (runningCheck.has(id) || now - (lastCheck.get(id) || 0) < 5_000) return;
  lastCheck.set(id, now); runningCheck.add(id); autoCheck(id).finally(() => runningCheck.delete(id));
}
setTimeout(() => autoCheck(), 20_000).unref();
setInterval(() => autoCheck(), 120_000).unref();
setInterval(() => {
  const settings = readConfig();
  const timezone = settings.timezone || undefined;
  notifier.tick(since => {
    const rules = notificationRules(settings);
    const allowed = (event, project) => !isMuted(project) && notificationMode(rules, event, project) !== 'off';
    const items = index();
    const fresh = items.filter(m => allowed(['approval', 'todo'].includes(latest(m).category) ? 'review' : 'publication', m.project) && Date.parse(m.updated) > since), n = fresh.length;
    const reviews = items.filter(m => allowed('review', m.project));
    const pend = reviews.filter(m => approvalState(m) === 'pending').length;
    // 按「份」数，和点开的那一页同一个数；只剩搁置的也照旧提醒
    const { todos: { length: open }, shelved: { length: shelved } } = needsGroups(reviews, { includeSetup: false }), todo = open + shelved;
    const questions = pendingPrompts().filter(p => promptVisible(p) && !nativeUnavailable(p) && !nativeSuspended(p) && allowed('question', p.project)).length;
    if (!n && !pend && !todo && !questions) return null;
    const body = [pend ? t('{n} awaiting your approval', { n: pend }) : '',
      open ? t('{n} to-do list open|{n} to-do lists open', { n: open }) : shelved ? t('{n} shelved', { n: shelved }) : '',
      questions ? t('{n} pending question|{n} pending questions', { n: questions }) : ''].filter(Boolean).join(' · ');
    // the first three of the page the push opens
    const first = digestPicks(fresh.filter(m => !['approval', 'todo'].includes(latest(m).category)), items).slice(0, 3).map(x => `· ${latest(x.m).title}`);
    const lines = [body, ...(first.length ? [t('Read first:'), ...first] : [])].filter(Boolean).join('\n');
    return { title: t('FolioPier AI summary: {n} new item|FolioPier AI summary: {n} new items', { n }), body: lines || t('Tap to see the summary') };
  }, timezone);
}, 30_000).unref();
// 设置页传来的渠道字段：字符串当作网址；密码类留空就沿用已保存的；主字段为空就是关掉（返回 null）
// 设置页填的值和存着的合起来：密码类、带密钥的网址留空就用存着的
// clear：用户点了「清除」的字段（比如不再用的签名密钥），不沿用存着的值
function mergeChannel(type, input, old, clear = []) {
  const f = typeof input === 'string' ? { url: input } : input && typeof input === 'object' ? input : {};
  const keep = [...(CHANNELS[type].secret || []), ...(CHANNELS[type].hide || [])];
  const drop = new Set(Array.isArray(clear) ? clear.map(String) : []);
  const ch = { type };
  for (const k of CHANNELS[type].fields) {
    const v = String(f[k] ?? '').trim().slice(0, 500);
    ch[k] = v || (keep.includes(k) && old && !drop.has(k) ? old[k] || '' : '');
  }
  return ch[CHANNELS[type].main] ? ch : null;
}
function broadcast(event, data) { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(msg); }

// 新版本：每 15 分钟看一眼，远端结果缓存 1 小时。有新版本时推送一次；自动更新仍在夜里 3–5 点。
// 自动更新完、新的服务起来以后，把结果推送给用户（手动点的在网页上就看到了）
async function updateTick() {
  const c = readConfig(); if (c.client) return;
  const path = '/settings#update';
  const last = readUpdate().last;
  if (last?.auto && !last.pushed) {
    writeUpdate(x => ({ ...x, last: { ...x.last, pushed: true } }));
    await sendPush({ title: last.ok ? t('FolioPier AI updated to {v}', { v: last.to }) : t('FolioPier AI could not update to {v}', { v: last.to }), body: (last.ok ? last.human?.[0] || '' : last.error || '').slice(0, 300), path }).catch(() => {});
  }
  const s = await checkForUpdate();
  if (s.mode === 'off' || !s.available || s.running) return;
  const v = s.latest.version;
  if (readUpdate().notified !== v) {
    writeUpdate(x => ({ ...x, notified: v }));
    await sendPush({ title: t('FolioPier AI {v} is available', { v }), body: s.mode === 'auto' ? t('It installs itself tonight.') : t('Open Settings in FolioPier AI to update.'), path }).catch(() => {});
  }
  if (s.mode !== 'auto' || !s.canUpdate || readUpdate().autoTried === v) return;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: c.timezone || undefined, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (hour >= 3 && hour < 5) { writeUpdate(x => ({ ...x, autoTried: v })); const r = startUpdate({ auto: true }); console.log(new Date().toISOString(), `automatic update to ${v}: ${r.ok ? 'started' : r.error}`); }
}
setTimeout(() => updateTick().catch(e => console.log(new Date().toISOString(), 'update check:', e.message)), 60_000).unref();
setInterval(() => updateTick().catch(e => console.log(new Date().toISOString(), 'update check:', e.message)), 15 * 60_000).unref();

// install.sh 更新代码后 touch 这个文件，服务自行退出、由 launchd 拉起新代码（系统级模式下不需要 sudo）
const RESTART_FLAG = path.join(APP, '.restart');
let restartStamp = fs.existsSync(RESTART_FLAG) ? fs.statSync(RESTART_FLAG).mtimeMs : 0;
setInterval(() => {
  try { const m = fs.statSync(RESTART_FLAG).mtimeMs; if (m !== restartStamp) { console.log(new Date().toISOString(), 'code updated, restarting'); process.exit(0); } } catch {}
}, 2000).unref();

// ---------- 工具 ----------
function safeJoin(root, rel) {
  const p = path.resolve(root, '.' + path.sep + rel);
  return p === root || p.startsWith(root + path.sep) ? p : null;
}


// 第三方前端库：白名单映射到 node_modules（与导出给中转方的清单同一份）
const VENDOR_FILES = vendorFiles(APP);

const MANIFEST = JSON.stringify({
  name: BRAND_NAME, short_name: BRAND_SHORT, start_url: '/', scope: '/', display: 'standalone',
  background_color: GROUND_COLOR, theme_color: THEME_COLOR, lang: htmlLang(),
  icons: [{ src: `/static/icon.svg?b=${BUILD}`, sizes: 'any', type: 'image/svg+xml' }, { src: `/static/icon-192.png?b=${BUILD}`, sizes: '192x192', type: 'image/png' }, { src: `/static/icon-512.png?b=${BUILD}`, sizes: '512x512', type: 'image/png' }, { src: `/static/icon-maskable-512.png?b=${BUILD}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
});

function decodeSegs(p) {
  try {
    const segs = p.split('/').filter(Boolean).map(decodeURIComponent);
    return segs.some(s => /[\/\\\0]/.test(s) || s === '.' || s === '..') ? null : segs;
  } catch { return null; }
}

// ---------- 写接口（已读/未读）----------
// 防跨站伪造：必须带自定义头（跨站请求会触发预检，而我们不放行任何跨域），Origin 若存在必须是自己
function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 路由实际看到的路径（.. 和 %2e%2e 已经消掉），放行判断必须用同一个
function routePath(u) { try { return new URL(u, 'http://local').pathname; } catch { return ''; } }

// ---------- 谁在访问：本机和 tailnet 直接放行；局域网要登录；公网拒绝 ----------
// 返回 'ok'、'login'（局域网设备还没登录），或者已经回了错误时返回 null
const lanResponses = new Map();
function closeLanResponses(id = null, except = null) {
  for (const [key, responses] of lanResponses) if (!id || key === id) {
    for (const response of responses) if (response !== except) response.destroy();
    lanResponses.delete(key);
  }
}
// 中转打开的回应（实时刷新的 /events 一直开着），按登记记下；登记被删或换了令牌，1 秒内断开
// 代理和 Tailscale 加的头：带了任何一个就不是这台电脑上的连接程序直接发来的（按前缀认，大小写由 Node 统一成小写）
const hasForwardHeader = req => Object.keys(req.headers).some(h => h === 'forwarded' || h === 'x-real-ip' || h.startsWith('x-forwarded-') || h.startsWith('tailscale-'));
// 请求头最多这么多条。Node 会悄悄丢掉超出的头，那样判断来源时可能漏看转发头，所以到了上限的请求一律拒绝（两个端口都一样）
const MAX_HEADERS = 200;
const relayResponses = new Map();
const relayKey = r => `${r.name}\n${r.created}`;
function trackRelay(relay, res) {
  const key = relayKey(relay);
  if (!relayResponses.has(key)) relayResponses.set(key, new Set());
  const tracked = relayResponses.get(key); tracked.add(res);
  res.once('close', () => { tracked.delete(res); if (!tracked.size && relayResponses.get(key) === tracked) relayResponses.delete(key); });
}
let relaysSeen = relaysVersion();
setInterval(() => {
  const v = relaysVersion(); if (v === relaysSeen) return; relaysSeen = v;
  const live = new Set(listRelays().map(relayKey));
  for (const [key, responses] of relayResponses) if (!live.has(key)) { for (const r of responses) r.destroy(); relayResponses.delete(key); }
}, 1000).unref();
function gate(req, res, port) {
  if ((req.rawHeaders?.length || 0) / 2 >= (req.socket?.server?.maxHeadersCount || MAX_HEADERS)) { send(res, 431, 'Too many headers', 'text/plain; charset=utf-8'); return null; }
  // Tailscale Funnel 把公网请求经 tailscale serve 转进来时带这个头（Tailscale 会先删掉外面伪造的同名头）。
  // 这些请求看起来来自 127.0.0.1，不拦就会被当成本机：工作台和内容端口只给本机和 tailnet，一律拒绝（公开分享走单独的端口）
  if (req.headers['tailscale-funnel-request'] !== undefined) { send(res, 403, 'Forbidden', 'text/plain; charset=utf-8'); return null; }
  // 经中转来的请求（lib/relay.mjs）：只有这台电脑上的连接程序能带令牌来。Tailscale serve 和别的代理转进来的请求也来自 127.0.0.1，
  // 但带着转发头，浏览器自己伪造的令牌头就这样挡掉（回 403，不当成中转，也不退回成 tailnet 或本机）。令牌对不上回 401
  if (req.headers[RELAY_HEADER] !== undefined) {
    if (classify(req.socket.remoteAddress) !== 'local' || hasForwardHeader(req)) { send(res, 403, 'Forbidden', 'text/plain; charset=utf-8'); return null; }
    const relay = relayFor(req.headers[RELAY_HEADER]);
    if (!relay) { send(res, 401, 'Unknown relay', 'text/plain; charset=utf-8'); return null; }
    req.mydashWhere = 'relay';
    // 网页文档的地址必须和工作台的（中转）地址分开，不然文档里的脚本就和工作台同源了
    const contentOrigin = relayContentOrigin(req.headers[RELAY_CONTENT_HEADER]);
    req.mydashRelay = { ...relay, contentOrigin: contentOrigin && contentOrigin !== relay.origin ? contentOrigin : null };
    trackRelay(relay, res);
    return 'ok';
  }
  let where = classify(req.socket.remoteAddress);
  // A company can use CGNAT addresses too. They are not proof of a Tailscale
  // identity when the connection arrives on an ordinary LAN interface.
  if (where === 'tailnet' && classify(req.socket.localAddress) === 'lan') where = 'lan';
  req.mydashWhere = where;
  if (where === 'local' || where === 'tailnet') return 'ok';
  // 别的机器带令牌来发布：tailnet 和局域网都行（令牌在 /api/remote/* 里再校验一次）
  if (where === 'lan' && port === PORT && routePath(req.url).startsWith('/api/remote/') && tokenName(req.headers.authorization)) return 'ok';
  if (where !== 'lan' || !LAN) { send(res, 403, 'Forbidden', 'text/plain; charset=utf-8'); return null; }
  if (!lanHostOk(req.headers.host, port)) { send(res, 421, 'Host not allowed', 'text/plain; charset=utf-8'); return null; }
  if (!validSession(req.headers.cookie)) return 'login';
  const session = sessionInfo(req.headers.cookie); if (!session) return 'login';
  req.mydashSession = session;
  if (!lanResponses.has(session.id)) lanResponses.set(session.id, new Set());
  const tracked = lanResponses.get(session.id); tracked.add(res);
  res.once('close', () => { tracked.delete(res); if (!tracked.size) lanResponses.delete(session.id); });
  return 'ok';
}
// 一个请求处理到一半（等别的程序答复时），它来自的设备或中转可能已经被撤掉：真正动手之前再看一次
const stillAdmitted = req => (req.mydashWhere === 'relay' ? Boolean(relayFor(req.headers[RELAY_HEADER])) : req.mydashWhere !== 'lan' || (LAN && Boolean(sessionInfo(req.headers.cookie))));
// 只跳本站：/\evil、/<Tab>/evil 在浏览器里都等于 //evil
const safeNext = n => (typeof n === 'string' && /^\/(?![\/\\])/.test(n) && !/[\0-\x1f\\]/.test(n) && !n.startsWith('/login') ? n : '/');

// 局域网设备申请：兼容旧二维码查询参数，新二维码使用片段；提交后等待批准。
async function handleLogin(req, res, url) {
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) return send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8');
  const ip = req.socket.remoteAddress;
  let code = url.searchParams.get('code'); let next = url.searchParams.get('next') || '/';
  if (req.method === 'POST') {
    try { if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, 'Origin not allowed', 'text/plain; charset=utf-8'); }
    catch { return send(res, 403, 'Origin not allowed', 'text/plain; charset=utf-8'); }
    const form = new URLSearchParams(await readBody(req).catch(() => ''));
    code = form.get('code'); next = form.get('next') || next;
    req.deviceForm = { name: form.get('device') || '', remember: form.get('remember') === 'on' };
  }
  if (req.mydashWhere !== 'lan' || validSession(req.headers.cookie)) { res.writeHead(303, { Location: safeNext(next) }); return res.end(); }
  if (pairStatus(req.headers.cookie).state === 'pending') { res.writeHead(303, { Location: `/pair?next=${encodeURIComponent(safeNext(next))}` }); return res.end(); }
  if (code == null) return send(res, 200, loginPage({ next: safeNext(next) }));
  if (rateLimited(ip)) return send(res, 429, loginPage({ next: safeNext(next), error: t('Too many wrong codes. Try again in 15 minutes.') }));
  if (!checkCode(code)) { noteFailure(ip); return send(res, 401, loginPage({ next: safeNext(next), error: t('That code is not right.') })); }
  const requested = requestDevice({ code, ...(req.deviceForm || {}), ua: req.headers['user-agent'] || '', ip });
  if (requested.error) return send(res, requested.error === 'too-many' ? 429 : 401, loginPage({ next: safeNext(next), error: requested.error === 'too-many' ? t('Too many pending requests. Try again later.') : t('That code is not right.') }));
  res.writeHead(303, { Location: `/pair?next=${encodeURIComponent(safeNext(next))}`, 'Set-Cookie': sessionCookie(requested.token, { remember: req.deviceForm?.remember === true }), 'Cache-Control': 'no-store' });
  res.end();
}

// 在其他设备上打开：只给本机和 tailnet 看（访问码不能让局域网里还没登录的人拿到）
function accessInfo() {
  const urls = LAN && lanAddresses().length ? lanUrls(PORT) : [];
  return {
    computer: os.hostname(), instance: instanceId().slice(0, 8), ...accessDevices(),
    lan: LAN, urls, code: LAN ? prettyCode(accessCode()) : null, devices: LAN ? deviceCount() : 0,
    qr: LAN && urls.length ? qrSvg(loginUrl(urls[urls.length - 1])) : null, qrUrl: LAN && urls.length ? urls[urls.length - 1] : null,
    tailnet: cfg.access && cfg.access !== 'local' ? baseUrl() + '/' : null,
    local: localUrl() + '/',
  };
}

const prunePreviews = new Map();
async function prunePost(body) {
  const now = Date.now();
  for (const [id, draft] of prunePreviews) if (draft.until <= now && (!draft.running || draft.finished)) prunePreviews.delete(id);
  if (body.action === 'apply') {
    const draft = prunePreviews.get(body.preview);
    if (!draft || draft.until <= now) return { status: 409, error: t('This cleanup preview expired. Preview the changes again.') };
    draft.running ??= pruneItems(draft.items, draft.keep, { reviewed: draft.reviewed }).then(result => {
      INDEX = null;
      return { ok: true, versions: result.versions, bytes: result.bytes, failed: result.failed, skipped: draft.reviewed.size - result.versions };
    }).finally(() => { draft.finished = true; draft.until = Date.now() + 60_000; });
    return draft.running;
  }
  const { project, slug, keep } = body;
  if (body.action !== 'preview' || !validRef(project) || (slug !== '' && !validRef(slug)) || !Number.isSafeInteger(keep) || keep < 1 || keep > 10_000) {
    return { status: 400, error: t('Choose a project and the number of recent versions to keep.') };
  }
  const items = index().filter(m => m.project === project && (!slug || m.slug === slug)).map(({ project, slug }) => ({ project, slug }));
  if (!items.length) return { status: 404, error: t('The selected item or project is unavailable.') };
  const result = await pruneItems(items, keep, { dryRun: true });
  const preview = crypto.randomUUID();
  if (prunePreviews.size >= 32) prunePreviews.delete(prunePreviews.keys().next().value);
  if (result.versions) prunePreviews.set(preview, {
    items, keep, reviewed: new Set(result.candidates.map(pruneKey)), until: Date.now() + 300_000,
  });
  const hideKeys = ({ publication, ...row }) => row;
  return { ok: true, preview, versions: result.versions, bytes: result.bytes,
    candidates: result.candidates.map(hideKeys), protectedVersions: result.protectedVersions.map(hideKeys) };
}

let clientErrWindow = [];
const sharePreviews = new Map();
const packagePreviews = new Map();
async function packagePost(body) {
  const publicUrl = readConfig().sharing?.publicUrl || '';
  const expose = result => ({ ...result, url: publicUrl + '/s/' + result.share.id });
  for (const [key, draft] of packagePreviews) if (draft.until < Date.now()) packagePreviews.delete(key);
  if (!publicUrl || readConfig().sharing.enabled !== true) throw packageError('SHARING_DISABLED', 409);
  if (body.action === 'publish') {
    const draft = packagePreviews.get(body.draft);
    if (!draft) throw packageError('PACKAGE_PREVIEW_EXPIRED', 409);
    draft.commit ??= publishPackage(draft.setup, draft.record.package).then(expose);
    try { return await draft.commit; }
    catch (error) { delete draft.commit; throw error; }
  }
  const old = body.id ? getShare(body.id) : null;
  if (body.id && (old?.project !== body.project || !old?.package)) throw packageError('SHARE_UNAVAILABLE', 410);
  if (body.action === 'reset' && old) return expose(await resetShareCode(body.id));
  if (body.action === 'revoke' && old) return { share: await revokeShare(body.id) };
  if (body.action !== 'preview' || !index().some(m => m.project === body.project)) throw packageError('PACKAGE_INVALID');
  if ((old?.package.revision || 0) !== body.revision) throw packageError('PACKAGE_REVISION', 409);
  const title = String(body.title || '').trim().slice(0, 200);
  if (!title) throw packageError('PACKAGE_TITLE');
  const pkg = packageCandidate(body.project, body.entries, old?.package);
  const id = packageId(), until = Date.now() + 10 * 60_000;
  if (packagePreviews.size >= 20) packagePreviews.delete(packagePreviews.keys().next().value);
  const expiresAt = body.expiresInHours ? new Date(Date.now() + body.expiresInHours * 3600_000).toISOString() : old?.expiresAt || new Date(Date.now()+86400_000).toISOString();
  packagePreviews.set(id, { until, setup: { ...body, draft: id }, record: { id, title, description: String(body.description || '').slice(0, 2000), package: pkg, expiresAt } });
  return { draft: id, url: '/package-preview/' + id };
}
function packageMessage(code) {
  switch (code) {
    case 'PACKAGE_COUNT': return t('Choose between 1 and 10 documents.');
    case 'PACKAGE_SIZE': return t('A delivery package can contain up to 50 MB.');
    case 'PACKAGE_PREVIEW_EXPIRED': return t('The preview expired. Preview the package again before publishing.');
    case 'PACKAGE_REVISION': return t('Someone updated this package. Reload the page before making changes.');
    case 'PACKAGE_SOURCE_CHANGED':
    case 'SOURCE_MISSING':
    case 'FILE_MISSING': return t('A source version is unavailable or has changed. Review the files and preview again.');
    case 'SENSITIVE_FILE': return t('A file appears to contain a secret. Remove it from the package and try again.');
    case 'TOO_LARGE': return t('One document exceeds the sharing size limit.');
    case 'SHARING_DISABLED': return t('Set up internet sharing before publishing a package.');
    default: return t('The package could not be saved. Check the selected files and try again.');
  }
}
// The conversation context (scope, sessions, reason) of one version of a document. Every place that decides which sessions
// belong to a document asks here, with the version being viewed (never latest(meta) unless that is the version): an old version
// connects to its own publisher, and a session is accepted for sending only if it belongs to that version's project folder.
// display: true for what is only shown (the page, its polling; folders may be provisional); the checks before an action confirm them
// ---------- a document's comments, handed to its agent in one message ----------
const commentSending = new Map(); // nonce → { key, done }: being handed over right now
const COMMENT_FATE = { fate: deliveryFate, sending: nonce => commentSending.has(nonce) };
const commentsOf = (project, slug) => shownComments(readResponses(project, slug), COMMENT_FATE);
// A second request for the same message waits for the first one and gets its answer
function sendComments(meta, cids, nonce) {
  const key = `${meta.project}/${meta.slug}\n${[...new Set(cids)].sort().join()}`, running = commentSending.get(nonce);
  if (running) return running.key === key ? running.done : Promise.resolve({ status: 409, error: t('These comments have changed. Check them and send again.') });
  const done = handComments(meta, cids, nonce).finally(() => commentSending.delete(nonce));
  commentSending.set(nonce, { key, done });
  return done;
}
async function handComments(meta, cids, nonce) {
  const { project, slug } = meta;
  // only a conversation of the folder that every commented version came from: a project name alone may belong to two folders or computers
  const build = (comments, responses) => {
    const versions = comments.map(c => meta.versions.find(v => v.v === c.v));
    const target = requestVersion({ versions: meta.versions.map(v => ({ ...v, session: publishingSession(v, project) })) }, v => sessionMatches(v.session, v.cwd, v.agent, project) && versions.every(x => publishedBeside(v.session, x, project)));
    return target && { session: target.session, text: commentRequest(meta, comments, id => returnedCommentReview(responses, id)) };
  };
  const claim = await claimComments(project, slug, { nonce, cids }, build, COMMENT_FATE);
  if (claim.refused) return {
    status: 409, code: claim.refused, ...(claim.session ? { url: '/sessions/' + encodeURIComponent(claim.session) } : {}),
    error: claim.refused === 'changed' ? t('These comments have changed. Check them and send again.')
      : claim.refused === 'sent' ? t('Some of these comments were already sent to the agent.') : t('The original local session for this document is unavailable.'),
  };
  const { session, text, state } = claim.send, url = '/sessions/' + encodeURIComponent(session);
  if (state === 'sent') return { ok: true, status: 200, url };
  if (state === 'uncertain') return { ok: false, status: 409, uncertain: true, error: t('Delivery is unconfirmed. Check the original conversation before sending again.'), url };
  const result = await sendSession(session, { text, nonce });
  await settleComments(project, slug, nonce, result.ok ? 'sent' : result.uncertain ? 'uncertain' : 'refused');
  broadcast('response', { id: `${project}/${slug}` });
  return { ...result, url };
}
// a message waiting for the Codex App was cancelled or expired: its comments can be sent again, and open pages say so
watchUnsent((session, nonce) => {
  for (const m of index()) if (peekResponses(m.project, m.slug).comments.some(c => c.agentDelivery?.nonce === nonce && c.agentDelivery.session === session)) broadcast('response', { id: `${m.project}/${m.slug}` });
});
function articleConversation(meta, ver, display = false) {
  return projectConversationContext(meta.project, index(), ver, { display });
}
function handoffSessions(project, slug, v) {
  if (!validRef(project) || !validRef(slug)) return [];
  const meta = readMeta(project, slug);
  const ver = meta?.versions.find(ver => ver.v === Number(v));
  return ver ? articleConversation(meta, ver).sessions : [];
}

function workflowMessage(code) {
  switch (code) {
    case 'TEMPLATE_ITEMS': return t('A template needs 1 to 20 requirements with distinct names.');
    case 'TEMPLATE_STALE': return t('This template was updated. Reload before editing it.');
    case 'REVIEW_EXISTS': return t('A template is already applied to this version. Reload to see it.');
    case 'REVIEW_STALE': return t('This requirement was updated. Reload to see the latest review.');
    case 'MATERIAL': return t('Choose an available file from this version. Quoted text must appear in that file.');
    case 'TARGET': return t('The selected conversation is unavailable or view-only.');
    case 'HANDOFF_LENGTH': return t('This handoff exceeds the 12,000 character message limit. Select fewer references.');
    case 'DECISION_STALE': return t('This decision has already changed. Reload to see its history.');
    case 'SOURCE': return t('The selected source has changed or is unavailable. Review your selection.');
    case 'CAPACITY': return t('This project has reached the storage limit for workflow records.');
    default: return t('Could not save this change. Check the fields and try again.');
  }
}

// 管这台电脑的事（访问方式、更新、开机启动和安装步骤、在 Finder 中显示、谁能给会话发消息）：只给本机和 tailnet，局域网设备和中转都不行
// 网页推送在哪个 HTTPS 地址上开：经中转来的就是中转的公开地址（页面不能出现 tailnet 地址）
const pushOrigin = req => (req.mydashWhere === 'relay' ? req.mydashRelay.origin : verifiedHttps());
// 回给这个请求的完整网址用哪个地址：中转来的用中转的地址，别的照旧
// 会话里这台电脑上的路径（工作文件夹、会话记录文件），经中转来的不给
const withoutLocalPaths = s => { if (s && typeof s === 'object') for (const k of ['cwd', 'transcriptCwd', 'file', 'transcript', 'transcript_path', 'workspace']) delete s[k]; return s; };
const requestOrigin = req => (req?.mydashWhere === 'relay' && req.mydashRelay?.origin ? req.mydashRelay.origin : shareUrl().replace(/\/+$/, ''));
const machineAdmin = req => req.mydashWhere === 'local' || req.mydashWhere === 'tailnet';
// 写请求的来源：中转的必须带 Origin，而且恰好是登记的公开地址；其他请求照旧（没有 Origin，或者 Origin 的 host 就是 Host）
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (req.mydashWhere === 'relay') return typeof origin === 'string' && origin === req.mydashRelay?.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

async function handlePost(req, res) {
  const json = (status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');
  if (req.headers['x-mydash'] !== '1') return json(403, { error: 'missing X-Mydash header' });
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(415, { error: 'JSON required' });
  const origin = req.headers.origin;
  const originOk = h => (req.mydashWhere === 'lan' ? lanHostOk(h, PORT) : hostOk(h));
  if (req.mydashWhere === 'relay') { if (!sameOrigin(req)) return json(403, { error: 'origin not allowed' }); }
  else if (origin) { try { if (!originOk(new URL(origin).host)) return json(403, { error: 'origin not allowed' }); } catch { return json(403, { error: 'origin not allowed' }); } }
  const url = new URL(req.url, 'http://local');
  const bodyLimit = url.pathname === '/api/sessions/images' ? 7 * 1024 * 1024 : 1024 * 1024;
  let body; try { body = JSON.parse(await readBody(req, bodyLimit) || '{}'); } catch (e) { return json(e.message === 'too large' ? 413 : 400, { error: e.message === 'too large' ? (url.pathname === '/api/sessions/images' ? t('Choose PNG, JPEG, WebP or GIF images, up to 5 MB each (4 images max).') : 'body too large (1 MB max)') : 'body is not JSON' }); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'body must be a JSON object' });
  if (url.pathname === '/api/version-cleanup') {
    if (req.mydashWhere === 'lan' || !sameOrigin(req)) return json(403, { error: 'owner only' });
    if (!body || typeof body !== 'object') return json(400, { error: t('Choose a project and the number of recent versions to keep.') });
    try {
      const result = await prunePost(body);
      return json(result.status || 200, result);
    } catch {
      return json(500, { error: t('Could not finish version cleanup. Preview the remaining versions before trying again.') });
    }
  }
  if (url.pathname === '/api/reveal') {
    // 在这台电脑的 Finder / 资源管理器里选中原文件：只听开在这台电脑上的浏览器，路径只从发布记录里取
    if (!onThisComputer(req) || !sameOrigin(req)) return json(403, { error: t('Show the source file from a browser on the computer running FolioPier AI.') });
    if (!validRef(body?.project) || !validRef(body?.slug) || !Number.isSafeInteger(body?.v) || typeof body?.file !== 'string') return json(400, { error: t('The selected file is unavailable.') });
    const ver = readMeta(body.project, body.slug)?.versions.find(x => x.v === body.v);
    if (!ver || body.publication !== publicationKey(ver)) return json(409, { error: t('The selected file is unavailable.') });
    const src = sourceOf(ver, body.file);
    if (!src) return json(404, { error: t('This file has no source file on this computer.') });
    const r = await reveal(src);
    if (r.error === 'gone') return json(410, { error: t('The source file is no longer at {path}.', { path: src.replace(os.homedir(), '~') }) });
    if (r.error) return json(501, { error: t('Could not open a file manager on this computer.') });
    return json(200, { ok: true });
  }
  if (url.pathname === '/api/office-preview') {
    if (req.mydashWhere === 'lan' || !sameOrigin(req)) return json(403, { error: 'owner only' });
    if (!validRef(body?.project) || !validRef(body?.slug) || !Number.isSafeInteger(body?.v) || typeof body?.file !== 'string') return json(400, { error: t('The selected file is unavailable.') });
    if (readConfig().office === 'no') return json(409, { error: t('Office previews are disabled on this computer.') });
    if (!readMeta(body.project, body.slug)) return json(404, { error: t('The selected file is unavailable.') });
    const result = await regenerateOfficePreview(body);
    if (result.stale) return json(409, { error: t('The selected file is unavailable.') });
    if (!result.ok) return json(422, { error: result.notes[0] || t('Could not regenerate the preview.') });
    INDEX = null;
    broadcast('item', { id: `${body.project}/${body.slug}` });
    return json(200, result);
  }
  if (url.pathname.startsWith('/api/workflow/')) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: workflowMessage('FIELDS') });
    if (!sameOrigin(req)) return json(403, { error: 'origin not allowed' });
  }
  if (url.pathname === '/api/workflow/comment-review-request') {
    if (req.mydashWhere !== 'local' || origin || req.headers['x-mydash-id'] !== INSTALL_ID) return json(403, { error: 'hosting computer only' });
    const { project, slug, ids, v } = body;
    const reply = (status, object) => send(res, status, JSON.stringify(object), 'application/json; charset=utf-8', { 'X-Mydash-Id': INSTALL_ID });
    try {
      const result = await requestCommentReviews(project, slug, v, ids);
      if (result.created) {
        broadcast('response', { id: `${project}/${slug}` });
        if (!isMuted(project)) {
          const title = readMeta(project, slug)?.versions.find(version => version.v === v)?.title || slug;
          sendPush({
            title: t('Comment review · {title} v{v}', { title, v }),
            body: t('{n} comment to review|{n} comments to review', { n: result.created }),
            path: commentReviewPath(project, slug, v),
          }).catch(() => {});
        }
      }
      return reply(200, { ok: true, ...result });
    } catch (error) {
      if (!(error instanceof CommentReviewError)) throw error;
      return reply(error.status, { ok: false, code: error.code, error: error.message });
    }
  }
  if (url.pathname === '/api/workflow/comment-review') {
    const { project, slug, review: id, decision, note } = body;
    try {
      const review = await decideCommentReview(project, slug, id, { decision, note, from: req.mydashWhere });
      broadcast('response', { id: `${project}/${slug}` });
      return json(200, { url: commentReviewPath(project, slug, review.targetVersion) + '#review-' + review.id });
    } catch (error) {
      if (!(error instanceof CommentReviewError)) throw error;
      return json(error.status, { error: error.message, code: error.code });
    }
  }
  if (['/api/workflow/template', '/api/workflow/review'].includes(url.pathname)) {
    const project = body.project;
    if (!validRef(project)) return json(400, { error: workflowMessage('FIELDS') });
    try {
      if (url.pathname.endsWith('/template')) {
        if (!index().some(m => m.project === project) && !readWorkflow(project).templates.length) return json(404, { error: workflowMessage('SOURCE') });
        const record = await saveTemplate(project, body);
        return json(200, { url: templateHref(project, record.id) });
      }
      const record = await saveReview(project, { ...body, from: req.mydashWhere });
      return json(200, { url: acceptanceHref(project, record.slug, record.v) + (body.entry ? '#requirement-' + encodeURIComponent(body.entry) : '') });
    } catch (error) { return json(error.status || 500, { error: workflowMessage(error.code), code: error.code }); }
  }
  if (['/api/workflow/handoff-preview', '/api/workflow/handoff-confirm'].includes(url.pathname)) {
    const project = body.project;
    if (!validRef(project)) return json(400, { error: workflowMessage('FIELDS') });
    if (body.action === 'send' && req.mydashWhere === 'lan') return json(403, { error: t('Only this computer or a trusted Tailscale connection can send messages.') });
    try {
      const record = url.pathname.endsWith('preview') ? await createHandoff(project, body, handoffSessions(project, body.slug, body.v))
        : await confirmHandoff(project, body, { getSessions: card => handoffSessions(project, card.slug, card.v), send: sendSession });
      return json(200, { url: handoffHref(project, record.id) });
    } catch (error) { return json(error.status || 500, { error: workflowMessage(error.code), code: error.code }); }
  }
  if (url.pathname === '/api/workflow/decision') {
    if (!validRef(body.project)) return json(400, { error: workflowMessage('FIELDS') });
    try {
      const record = await saveDecision(body.project, body);
      return json(200, { url: decisionHref(body.project, record.id) });
    } catch (error) { return json(error.status || 500, { error: workflowMessage(error.code), code: error.code }); }
  }
  if (url.pathname === '/api/workflow/review-comment') {
    const { project, slug, file, sheet, key, record, column, requestId, publication, basePublication } = body;
    const v = Number(body.v), base = Number(body.base);
    const meta = validRef(project) && validRef(slug) && readMeta(project, slug);
    const previous = meta && exactFile(project, slug, base, file, meta);
    const current = meta && exactFile(project, slug, v, file, meta);
    const message = typeof body.text === 'string' && body.text.trim();
    if (!previous || !current || v === base || !message || !/^[a-f0-9]{32}$/.test(requestId || '') || !/^[a-f0-9]{64}$/.test(record || '') || !['table','sheet'].includes(kindOf(file))) return json(400, { error: t('The selected cell or source version is unavailable.') });
    if ((publication && !samePublication(current.ver, publication)) || (basePublication && !samePublication(previous.ver, basePublication))) {
      return json(409, { error: t('The selected cell or source version is unavailable.') });
    }
    let result;
    try { result = reviewFiles(previous, current, file, { sheet, key }); }
    catch { return json(400, { error: t('The comparison could not read these files.') }); }
    const row = result.changes?.find(r => recordToken(r.id) === record);
    const cell = row?.cells.find(c => c.name === column);
    if (!cell) return json(409, { error: t('The selected cell or source version is unavailable.') });
    const comparison = { file, base, v, publication: publicationKey(current.ver), basePublication: publicationKey(previous.ver), key, sheet, record: row.id.slice(0, 1000), recordToken: record, column, old: cell.old?.slice(0, 1000) ?? null, current: cell.current?.slice(0, 1000) ?? null };
    const comment = await addComment(project, slug, { v, file, requestId, comparison, text: message,
      heading: row.id.slice(0, 120) + ' · ' + column.slice(0, 64),
      quote: (comparison.old ?? '∅') + ' → ' + (comparison.current ?? '∅'), from: req.mydashWhere });
    if (!comment) return json(409, { error: t('The selected cell or source version is unavailable.') });
    return json(200, { url: comparisonLink(project, slug, comment.comparison, comment.id) });
  }
  if (url.pathname === '/api/workflow/packages') {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only the owner can manage internet sharing.') });
    try { return json(200, await packagePost(body)); }
    catch (error) { return json(error.status || 400, { error: packageMessage(error.code), code: error.code }); }
  }
  if (url.pathname.startsWith('/api/shar')) {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only the owner can manage internet sharing.') });
    try {
      if (url.pathname === '/api/sharing/setup') {
        // 开关互联网分享会改这台电脑的 Tailscale 设置：管电脑的事
        if (!machineAdmin(req)) return json(403, { error: t('Only the owner can manage internet sharing.') });
        const status = await configureSharing(body.action, { ensureListener: syncPublicSharing });
        return json(200, status);
      }
      if (url.pathname === '/api/shares/preview') {
        const m=readMeta(body.project,body.slug),ver=m&&(body.version===undefined?latest(m):m.versions.find(v=>v.v===Number(body.version)));
        if(!ver)return json(404,{error:t('Document not found.')});
        const snapshot=buildShareSnapshot({project:body.project,slug:body.slug,files:body.files,main:body.main,version:ver.v,originals:body.originals});
        const id=crypto.randomBytes(16).toString('hex');
        for(const [key,p] of sharePreviews)if(p.until<Date.now())sharePreviews.delete(key);
        if(sharePreviews.size>=30)sharePreviews.delete(sharePreviews.keys().next().value);
        sharePreviews.set(id,{until:Date.now()+5*60_000,record:{id,project:body.project,slug:body.slug,main:body.main,title:String(body.title||ver.title).slice(0,200),publisher:String(body.publisher||'').slice(0,80),snapshot,allowComments:false,allowPdf:false,expiresAt:new Date(Date.now()+5*60_000).toISOString()}});
        return json(200,{url:`/share-preview/${id}`});
      }
      if (url.pathname === '/api/shares') {
        const result=await createShare(body);
        return json(200,{...result,url:`${readConfig().sharing?.publicUrl||''}/s/${result.share.id}`});
      }
      const match=/^\/api\/shares\/([a-f0-9]{32})(?:\/comments\/([a-f0-9]{32}))?$/.exec(url.pathname);
      if(match){
        const [,id,cid]=match;let result;
        if(cid&&body.action==='resolve')result={comment:await resolveShareComment(id,cid)};
        else if(!cid&&body.action==='revoke')result={share:await revokeShare(id)};
        else if(!cid&&body.action==='reset-code')result=await resetShareCode(id);
        else if(!cid&&body.action==='approve-version')result={share:await updateShare(id,{approveVersion:body.version ?? true,publication:body.publication})};
        else if(!cid&&body.action==='extend')result={share:await updateShare(id,{extendByDay:true})};
        else if(!cid&&body.action==='update')result={share:await updateShare(id,body)};
        else return json(400,{error:t('Invalid sharing action.')});
        return json(200,{...result,url:`${readConfig().sharing?.publicUrl||''}/s/${id}`});
      }
      return json(404,{error:t('Page not found.')});
    }catch(e){
      if (e.code === 'SHARE_APPROVAL_STALE') await currentShare(url.pathname.split('/').at(-1)).catch(() => {});
      return json(e.status||400,{error:t('Sharing could not be updated. Check the setup status and try again.'),code:e.code||'SHARING_ERROR',...(url.pathname==='/api/sharing/setup'&&e.code!=='SHARING_SETUP_BUSY'?{status:await shareNetworkStatus({refresh:true})}:{})});
    }
  }
  if (url.pathname === '/api/access') {
    if (!machineAdmin(req)) return json(403, { error: 'only on this computer or the tailnet' });
    if (body.action === 'set') {
      if (typeof body.enabled !== 'boolean') return json(400, { error: 'enabled must be boolean' });
      if (!body.enabled) { resetAccess(); closeLanResponses(); }
      else if (!LAN) resetAccess();
      else accessCode();
      updateConfig(c => ({ ...c, lan: body.enabled })); LAN = body.enabled; syncLan();
    } else if (body.action === 'reset') { resetAccess(); closeLanResponses(); }
    else if (body.action === 'approve' || body.action === 'reject' || body.action === 'revoke') {
      if (!/^[a-f0-9]{64}$/.test(String(body.id || ''))) return json(400, { error: 'invalid device' });
      const ok = body.action === 'approve' ? approveDevice(body.id) : body.action === 'reject' ? rejectDevice(body.id) : revokeDevice(body.id);
      if (!ok) return json(409, { error: 'request expired or device no longer exists' });
      if (body.action === 'revoke') closeLanResponses(body.id);
    } else return json(400, { error: 'unknown access action' });
    return json(200, accessInfo());
  }
  if (url.pathname === '/api/logout') {
    const id = req.mydashSession?.id; logoutSession(req.headers.cookie);
    res.setHeader('Set-Cookie', clearSessionCookies());
    if (id) res.once('finish', () => closeLanResponses(id, res));
    return json(200, { ok: true });
  }
  // 更新：check 马上去问远端；start 开始更新（服务会重启，页面轮询 GET /api/update 等它回来）；seen 收起上次的结果
  if (url.pathname === '/api/sessions/comment') {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only this computer or a trusted Tailscale connection can send messages.') });
    const [project, slug] = String(body.id || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    // cids: every open comment of the document in one message, with how to report back on each (lib/comment-request.mjs)
    if (body.cids !== undefined) {
      if (!Array.isArray(body.cids) || !body.cids.length || body.cids.length > 200) return json(400, { error: 'invalid comments' });
      if (!validRef(project) || !validRef(slug) || !meta) return json(404, { error: 'no such item' });
      if (typeof body.nonce !== 'string' || !/^[a-zA-Z0-9_-]{12,80}$/.test(body.nonce)) return json(400, { error: 'invalid nonce' });
      const { status, ...out } = await sendComments(meta, body.cids.map(String), body.nonce);
      return json(status, { ...out, comments: commentsOf(project, slug) });
    }
    const comment = meta && readResponses(project, slug).comments.find(c => c.id === body.cid && c.status === 'open');
    const at = comment && meta.versions.find(v => v.v === comment.v);
    const ver = at && { ...at, session: publishingSession(at, meta.project) };
    if (!ver?.session || ver.remote || !sessionMatches(ver.session, ver.cwd, ver.agent, meta.project)) return json(409, { error: t('The original local session for this document is unavailable.') });
    // a conversation reached through the agent's own interface gets the words exactly as written: no marker in the text
    const marker = takesExactText(sessionAgent(ver.session)) ? '' : `[mydash-comment:${comment.id}:${body.nonce}]`;
    const text = `${marker ? marker + '\n' : ''}${comment.quote ? '> ' + comment.quote + '\n\n' : ''}${comment.text}`;
    const result = await sendSession(ver.session, { text, nonce: body.nonce });
    if (result.ok) { await linkCommentSession(project, slug, comment.id, ver.session, marker, body.nonce); broadcast('response', { id: `${project}/${slug}` }); }
    return json(result.status, { ...result, url: '/sessions/' + encodeURIComponent(ver.session) });
  }
  if (url.pathname === '/api/session-image-storage' || url.pathname === '/api/sessions/images/discard') {
    // 清理会话图片是管这台电脑的事；丢掉自己刚上传的一张（发消息的一部分）中转也能做
    if(req.mydashWhere==='lan' || (!machineAdmin(req) && !url.pathname.endsWith('/discard')))return json(403,{error:t('Only this computer or a trusted Tailscale connection can change session access.')});
    if(url.pathname.endsWith('/discard')) {
      try { discardSessionImage(String(body.id||''),String(body.image||''));return json(200,{ok:true}); } catch { return json(400,{error:t('This image is unavailable.')}); }
    }
    if(body.action!=='clean')return json(400,{error:'invalid action'});
    try{return json(200,{ok:true,...cleanSessionImages({includeRecent:true,includeCompleted:body.includeCompleted===true})});}catch{return json(409,{error:t('Image cleanup could not finish. Try again.')});}
  }
  if (url.pathname === '/api/sessions/images') {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only this computer or a trusted Tailscale connection can send messages.') });
    try {
      const image=uploadSessionImage(String(body.id || ''),{name:body.name,data:body.data});
      return image ? json(200,{ok:true,image}) : json(403,{error:t('Images require a connected Codex App conversation.')});
    } catch (error) { return json(400,{error:error.message==='image-storage-full' ? t('Image storage is full.') : t('Choose PNG, JPEG, WebP or GIF images, up to 5 MB each (4 images max).')}); }
  }
  if (url.pathname === '/api/sessions/cancel') {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only this computer or a trusted Tailscale connection can send messages.') });
    // a nonce is a string or nothing (an array would be coerced into a valid-looking one)
    const ok = cancelAppDelivery(String(body.id || ''), typeof body.nonce === 'string' ? body.nonce : '', body.stopWaiting === true);
    return json(ok ? 200 : 409, { ok, error: ok ? null : t('This message has already been dispatched. Check Codex App.') });
  }
  if (url.pathname === '/api/sessions/connect') {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only this computer or a trusted Tailscale connection can send messages.') });
    if (body.article) {
      const [project, slug] = String(body.article.id || '').split('/');
      if (!validRef(project) || !validRef(slug)) return json(400, { error: t('Invalid document context.') });
      const meta = readMeta(project, slug);
      const ver = meta?.versions.find(v => v.v === Number(body.article.v));
      if (!ver || !ver.files.some(f => f.path === body.article.file) || !articleConversation(meta, ver).sessions.some(s => s.id === body.id))
        return json(409, { error: t('The selected session does not belong to this document’s project.') });
    }
    const result = connectSession(String(body.id || ''), { manual: body.manual === true });
    return json(result.status, result);
  }
  if (url.pathname === '/api/sessions/send') {
    if (req.mydashWhere === 'lan') return json(403, { error: t('Only this computer or a trusted Tailscale connection can send messages.') });
    // expect (optional): { agent, project, transport }, the session and channel the sender means; checked again right before sending
    if (body.expect !== undefined && !validExpect(body.expect)) return json(400, { ok: false, error: t('Invalid expected session.') });
    let text = body.text, commentLink = null;
    if (body.article) {
      const [project, slug] = String(body.article.id || '').split('/');
      if (!validRef(project) || !validRef(slug)) return json(400, { error: t('Invalid document context.') });
      const meta = readMeta(project, slug);
      const ver = meta?.versions.find(v => v.v === Number(body.article.v));
      if (!ver || !ver.files.some(f => f.path === body.article.file) || !articleConversation(meta, ver).sessions.some(s => s.id === body.id))
        return json(409, { error: t('The selected session does not belong to this document’s project.') });
      if (typeof text !== 'string' || typeof body.quote !== 'string' || body.quote.length > 3000)
        return json(400, { error: t('Invalid document context.') });
      if (body.comment) {
        const comment = readResponses(project, slug).comments.find(c => c.id === body.comment && c.status === 'open');
        if (!comment || comment.v !== ver.v || (comment.file && comment.file !== body.article.file))
          return json(409, { error: t('The original local session for this document is unavailable.') });
        commentLink = { project, slug, cid: comment.id, marker: takesExactText(sessionAgent(String(body.id || ''))) ? '' : `[mydash-comment:${comment.id}:${body.nonce}]` };
      }
      if (body.quote) text = '> ' + body.quote + '\n\n' + text;
    }
    if (commentLink?.marker) text = commentLink.marker + '\n' + text;
    const result = await sendSession(String(body.id || ''), { text, nonce: body.nonce, images: body.images ?? [], expectedTurnId: body.expectedTurnId ?? null, ...(body.expect !== undefined ? { expect: body.expect } : {}) });
    if (result.ok && shouldWatch(req.mydashWhere)) {
      const id = String(body.id || '');
      let listed = null;
      try { listed = listSessions().find(s => s.id === id) || null; } catch {}
      let agent = listed?.agent || '';
      if (!agent) { try { agent = sessionAgent(id) || ''; } catch {} }
      watchReply({ id, agent, project: listed?.project || '' });
    }
    if (result.ok && commentLink) {
      await linkCommentSession(commentLink.project, commentLink.slug, commentLink.cid, body.id, commentLink.marker, body.nonce);
      broadcast('response', { id: body.article.id });
    }
    return json(result.status, result);
  }
  if (url.pathname === '/api/update') {
    if (body.action === 'check') return json(200, await checkForUpdate({ force: true }));
    if (body.action === 'seen') { writeUpdate(x => (x.last ? { ...x, last: { ...x.last, seen: true } } : x)); return json(200, updateStatus()); }
    if (body.action === 'start') {
      if (!machineAdmin(req)) return json(403, { error: t('Only this computer or a trusted Tailscale connection can update FolioPier AI.') });
      const s = updateStatus();
      if (!s.available) return json(409, { error: 'no newer version' });
      const r = startUpdate();
      return r.ok ? json(200, updateStatus()) : json(409, r);
    }
    return json(400, { error: 'action must be check, start or seen' });
  }
  // 首页「等你处理」里的两件：允许 Codex 的钩子；开机就启动（弹 macOS 的密码框）
  if (url.pathname === '/api/setup') {
    if (!machineAdmin(req) || !sameOrigin(req)) {
      return json(403, { error: t('Open setup on the hosting computer or a trusted Tailscale connection.') });
    }
    if (body.action === 'codex-trust') { const r = allowCodexHooks(); return json(r.ok ? 200 : 500, { ...r, status: setupStatus() }); }
    if (body.action === 'boot') { const r = startBootSetup(); return json(r.ok ? 200 : 409, { ...r, status: setupStatus() }); }
    // Tailscale：搬到这台电脑的 Tailscale、在现在的 tailnet 里用（都在后台重新安装一次）；看过结果；两周后再提醒
    // tailnet：对话框里给用户看的那个 tailnet（计划里的 pin），这会儿登录的不是它就不做；nodeRemoved：独立设备没响应、用户说已经在后台删掉了
    if (body.action === 'tailscale-migrate' || body.action === 'tailscale-tailnet') { const r = await startTailscaleSetup(body.action === 'tailscale-migrate' ? 'migrate' : 'tailnet', { tailnet: body.tailnet, nodeRemoved: body.nodeRemoved === true }); return json(r.ok ? 200 : 409, { ...r, status: setupStatus() }); }
    if (body.action === 'tailscale-seen') return json(200, { ...tailscaleSeen(), status: setupStatus() });
    if (body.action === 'tailscale-later') return json(200, { ...tailscaleLater(), status: setupStatus() });
    return json(400, { error: 'action must be codex-trust, boot, tailscale-migrate, tailscale-tailnet, tailscale-seen or tailscale-later' });
  }
  if (url.pathname === '/api/onboarding') {
    if (!machineAdmin(req) || !sameOrigin(req)) {
      return json(403, { error: t('Open setup on the hosting computer or a trusted Tailscale connection.') });
    }
    if (body?.action === 'dismiss' || body?.action === 'restore') {
      setOnboardingDismissed(body.action === 'dismiss');
      return json(200, { ok: true, dismissed: body.action === 'dismiss' });
    }
    if (!['preview', 'apply'].includes(body?.action)) return json(400, { error: 'unknown setup action' });
    try {
      const result = onboardingIntegration(body.agent, { apply: body.action === 'apply', revision: body.revision });
      return json(result.code || 200, result);
    } catch {
      return json(409, { error: t('Agent setup could not finish. Review the configuration and try again.') });
    }
  }
  if (url.pathname === '/api/read') {
    const id = String(body.id || ''); const [project, slug] = id.split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    if (!meta) return json(404, { error: 'no such item' });
    let changed;
    if (body.unread) changed = markUnread(id);
    else { const vv = Math.min(Number(body.v) || latest(meta).v, latest(meta).v); changed = markRead(id, vv, meta.versions.find(x => x.v === vv)?.time); }
    if (changed) broadcast('read', { id });
    return json(200, { ok: true, changed });
  }
  if (url.pathname === '/api/pin') {
    const kind = body.kind === 'project' ? 'project' : 'item';
    const id = String(body.id || '');
    const exists = kind === 'project' ? index().some(m => m.project === id) : (() => { const [p, sl] = id.split('/'); return Boolean(p && sl && readMeta(p, sl)); })();
    if (!exists) return json(404, { error: kind === 'project' ? 'no such project' : 'no such item' });
    const changed = setPin(kind, id, Boolean(body.pinned));
    if (changed) broadcast('pin', { kind, id, pinned: Boolean(body.pinned) });
    return json(200, { ok: true, changed, pinned: Boolean(body.pinned) });
  }
  if (url.pathname === '/api/project-name') {
    const project = String(body.project || '');
    if (!index().some(m => m.project === project)) return json(404, { error: 'no such project' });
    const changed = setProjectName(project, body.name);
    const name = projectNames()[project]?.name || project;
    if (changed) broadcast('project', { project, name });
    return json(200, { ok: true, changed, name });
  }
  if (url.pathname === '/api/client-error') {
    // 浏览器端出错时回报到服务日志，方便排查具体设备上的问题
    const now = Date.now(); clientErrWindow = clientErrWindow.filter(t => now - t < 60_000);
    if (clientErrWindow.length < 30) {
      clientErrWindow.push(now);
      const clip = x => String(x ?? '').slice(0, 600);
      console.error(`${new Date().toISOString()} [client error] ${clip(body.page)} | ${clip(body.message)} | ${clip(req.headers['user-agent'])}`);
    }
    return json(200, { ok: true });
  }
  if (url.pathname === '/api/published') {
    const project = String(body.project || ''), slug = String(body.slug || '');
    if (!readMeta(project, slug)) return json(404, { error: 'no such item' });
    noteChange(project, slug);
    return json(200, { ok: true });
  }
  // 审批单：提交答复
  if (url.pathname === '/api/approval') {
    const [project, slug] = String(body.id || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    const ver = meta?.versions.find(x => x.v === Number(body.v));
    if (!ver) return json(404, { error: 'no such item or version' });
    const questions = questionsOf(mainText(project, slug, ver));
    if (!questions.length) return json(400, { error: 'this item has no approval form' });
    // 对话里定了、被取代、过期的：不再收网页上的答复
    meta.project = project; meta.slug = slug;
    const st = ver.v === latest(meta).v ? approvalStatus(meta) : null;
    if (st && ['chat', 'superseded', 'expired'].includes(st.state)) return json(409, { error: 'closed', how: st.state });
    const r = validateAnswers(questions, body.answers || {});
    if (!r.ok) return json(422, { error: 'missing answers', missing: r.errors });
    const requestId = String(body.requestId || '');
    if (requestId && !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return json(400, { error: 'invalid request ID' });
    const submission = await addApproval(project, slug, { v: ver.v, answers: r.answers, from: req.mydashWhere, requestId });
    await syncOpen(project, slug);
    broadcast('response', { id: `${project}/${slug}` });
    return json(200, { ok: true, submission, summary: summarize(ver.title, ver.v, questions, r.answers) });
  }
  // 终端里的提问：钩子（bin/agent-ask.mjs）或 mydash ask 交过来
  if (url.pathname === '/api/prompts') {
    if (!promptsEnabled()) return json(409, { error: 'prompts are turned off' });
    const tool = String(body.tool || 'cli');
    const settings = readConfig().prompts || {};
    const mode = process.env.MYDASH_PROMPT_MODE || settings.codexMode || 'parallel';
    const cliDelay = mode === 'cli-first' ? cliPromptDelay(settings.cliDelay) : mode === 'parallel' ? 0 : undefined;
    // A plan review comes from the local hook only, and only the four fields it knows; what was seen of the conversation at this
    // moment (the user-input index, the step count) is noted here, so a reply before the watcher's first look still counts
    let review = body.review;
    if (review != null) {
      if (req.mydashWhere === 'lan') return json(403, { error: 'only on this computer or the tailnet' });
      if (typeof review === 'object' && !Array.isArray(review)) {
        review = { cascadeId: review.cascadeId, path: review.path, hash: review.hash, stepIndex: review.stepIndex };
        if (typeof review.cascadeId === 'string') Object.assign(review, await planEvidence(review.cascadeId, Number.isSafeInteger(review.stepIndex) ? review.stepIndex : null));
      }
    }
    const known = body.review ? new Set(allPrompts().map(x => x.id)) : null;
    const p = createPrompt({ tool, kind: String(body.kind || ''), project: String(body.project || '') || projectForSession(tool, String(body.session || ''), String(body.cwd || '')), session: body.session, cwd: body.cwd, payload: body.payload, both: body.both === true, appOnly: body.appOnly === true, native: body.native, cliDelay, remote: typeof body.remote === 'string' ? body.remote : undefined, review, subtitle: typeof body.subtitle === 'string' ? body.subtitle : undefined });
    if (!p) return json(400, { error: 'not a prompt mydash understands' });
    // a plan review replaces the older card of the same file: the page of that one changes
    for (const x of allPrompts()) if (x.supersededBy === p.id) wakePrompt(x.id);
    if (known?.has(p.id)) return json(200, { ok: true, id: p.id, url: `${requestOrigin(req)}/prompts/${p.id}` }); // the same plan again: its card is already there
    if (!p.cliFirst) { schedulePromptPush(p); wakePrompt(p.id); }
    return json(200, { ok: true, id: p.id, url: `${requestOrigin(req)}/prompts/${p.id}` });
  }
  {
    const m = url.pathname.match(/^\/api\/prompts\/(p[0-9a-f]{10})\/(answer|reconnect|release|cancel)$/);
    if (m) {
      const [, id, action] = m;
      const pending = getPrompt(id);
      if (action !== 'cancel' && pending && !promptVisible(pending))
        return json(404, { error: 'no such prompt' });
      if (action === 'reconnect') {
        const p = getPrompt(id);
        if (!p?.native || mirroredNative(p)) return json(404, { error: 'no native question' });
        if (p.status !== 'pending') return json(409, { error: 'already handled', status: p.status });
        if (req.mydashWhere === 'lan') return json(403, { error: t('Answer this native Codex question on the hosting computer or a trusted Tailscale connection.') });
        if (p.nativeDelivery?.state === 'queued') return json(423, { error: nativeFailureMessage('legacy_queued') });
        if (p.nativeDelivery) return json(423, { error: t('This answer is already being sent or is awaiting confirmation. Check Codex before trying again.'), uncertain: true });
        if (await closeRejectedCodexQuestion(p)) return json(409, { error: nativeFailureMessage('question_rejected'), status: 'cancelled' });
        try {
          const result = await nativeQuestions.check(p, { refresh: true, recover: true, authorize: () => promptsEnabled() && getPrompt(id)?.status === 'pending' && !getPrompt(id)?.nativeDelivery });
          setNativeFailure(id, null);
          if (result.state === 'answered') { setPromptStatus(id, 'terminal'); wakePrompt(id); }
          if (result.state === 'cancelled') {
            setPromptStatus(id, 'cancelled'); wakePrompt(id);
            return json(409, { error: 'question cancelled', status: 'cancelled' });
          }
          return json(200, { ok: true, ...result });
        } catch (e) {
          const reason = nativeFailureReason(e.reason); setNativeFailure(id, reason, e);
          return json(503, { error: nativeFailureMessage(reason), ...getPrompt(id).nativeFailure });
        }
      }
      if (action === 'answer') {
        // An 'away'-mode command copy is answered here only while nobody is at the Mac (ruling P36, same rule as the watcher).
        // Read before the claim below, which then follows with no await in between.
        const p0 = getPrompt(id);
        if (p0 && mirroredNative(p0) && p0.status === 'pending' && !p0.nativeDelivery) {
          const now = await answerableNow(p0);
          if (nativeSuspended(getPrompt(id)) === now) { setNativeSuspended(id, !now); wakePrompt(id); } // the watcher's next round would say the same
          if (!now) return json(409, { error: suspendedMessage(p0.tool, !(p0.kind === 'permission' && nativeSettings(p0.tool, readConfig().prompts).permissions === 'away')), status: 'pending', suspended: true });
        }
        const p = getPrompt(id);
        if (p?.appOnly) return json(409, { error: 'answer it in the app', status: 'pending' });
        // A copy of a step the agent's own window asks at the same time (Antigravity, OpenCode): first answer wins. Claim the prompt with no
        // await between the check and the claim (two submits cannot both pass), then the agent's deliver (lib/<id>-questions.mjs) re-checks
        // that the exact step still waits and sends once. Never retried; after a send that failed, nobody knows whether it counted, and the page says so.
        if (p && mirroredNative(p)) {
          const checked = validatePromptAnswer(p, body);
          if (!checked.ok) return json(checked.code, { error: checked.error, ...(checked.question ? { question: checked.question } : {}), status: p.status });
          if (p.nativeDelivery) return json(423, { error: p.nativeDelivery.state === 'dispatching' ? inFlightMessage(p.tool) : uncertainMessage(p.tool), uncertain: true });
          const claim = { state: 'dispatching', owner: questionOwner, clientId: crypto.randomUUID(), at: Date.now(), candidate: checked.answer };
          setNativeDelivery(id, claim);
          let receipt;
          try {
            receipt = await nativeDeliver(p.tool)(p, checked.answer, { authorize: () => promptsEnabled() && stillAdmitted(req) && !ruledOut(getPrompt(id)) && getPrompt(id)?.status === 'pending' && getPrompt(id)?.nativeDelivery?.clientId === claim.clientId });
          } catch (e) {
            // the interface failed under the check or the send (any RpcError: hub_changed, refused, no_hub, timeout, http_*,
            // bad_json…; or a send that failed some other way): an outage, so no copy keeps its "seen waiting" evidence
            if (e.reason === 'native_unreachable' || e.sent) nativeWatches[p.tool].outage();
            if (!e.sent) {
              // nothing went out: free the claim; the user may try again, unless a list meanwhile found the conversation missing
              // (native.availability, recorded by the watcher during the send and left as it is here: no controls come back)
              setNativeDelivery(id, null);
              if (e.reason === 'native_unreachable') setNativeFailure(id, 'native_unreachable');
              wakePrompt(id);
              return json(503, { error: e.reason === 'native_unreachable' ? unreachableMessage(p.tool) : notDeliveredMessage(p.tool), reason: e.reason });
            }
            setNativeDelivery(id, { ...claim, state: 'uncertain', ...(e.code ? { code: String(e.code).slice(0, 20) } : {}) });
            console.error(new Date().toISOString(), `native answer ${id} not delivered: ${String(e.code || 'unknown').slice(0, 20)}`);
            wakePrompt(id);
            return json(423, { error: uncertainMessage(p.tool), uncertain: true });
          }
          if (receipt.source === 'native') {
            // the step is gone: as the agent itself says it ended, else answered in the app only if the watcher saw it waiting with no outage since (else "stopped waiting")
            const ended = receipt.ended || nativeWatches[p.tool].ending(getPrompt(id));
            setNativeDelivery(id, null); setPromptStatus(id, ended); wakePrompt(id);
            return json(409, { error: ended === 'terminal' ? 'already answered in the app' : 'no longer waiting in the app', status: ended });
          }
          if (receipt.source === 'missing') {
            // the conversation is not listed right now: nothing sent, the copy is kept (unavailable until it comes back)
            setNativeDelivery(id, null); setNativeAvailability(id, 'missing'); wakePrompt(id);
            return json(409, { error: missingMessage(p.tool), status: 'pending', reason: 'conversation_missing' });
          }
          if (receipt.source === 'changed') {
            // the step no longer asks what this page showed: nothing was sent; it is answered in the agent's window
            setNativeDelivery(id, null); setNativeFailure(id, 'native_changed'); setPromptStatus(id, 'cancelled'); wakePrompt(id);
            return json(409, { error: changedMessage(p.tool), status: 'cancelled' });
          }
          const done = finishNativeDelivery(id, body, claim); // delivered + answered, one write
          wakePrompt(id);
          return done.ok ? json(200, { ok: true, prompt: done.prompt }) : json(200, { ok: true });
        }
        if (p?.native) {
          if (req.mydashWhere === 'lan') return json(403, { error: t('Answer this native Codex question on the hosting computer or a trusted Tailscale connection.') });
          const checked = validatePromptAnswer(p, body);
          if (!checked.ok) return json(checked.code, { error: checked.error, ...(checked.question ? { question: checked.question } : {}), status: p.status });
          if (p.nativeDelivery?.state === 'queued') return json(423, { error: nativeFailureMessage('legacy_queued') });
          if (p.nativeDelivery) return json(423, { error: t('This answer is already being sent or is awaiting confirmation. Check Codex before trying again.'), uncertain: true });
          const claim = { state: 'dispatching', owner: questionOwner, clientId: crypto.randomUUID(), at: Date.now(), candidate: checked.answer };
          setNativeDelivery(id, claim);
          try {
            const receipt = await nativeQuestions.answer(p, checked.answer, {
              clientId: claim.clientId,
              authorize: () => promptsEnabled() && getPrompt(id)?.status === 'pending' && getPrompt(id)?.nativeDelivery?.clientId === claim.clientId,
            });
            if (receipt.source === 'native') {
              setNativeDelivery(id, null); setPromptStatus(id, 'terminal'); wakePrompt(id);
              return json(409, { error: 'already handled in Codex', status: 'terminal' });
            }
            setNativeFailure(id, null);
            setNativeDelivery(id, { ...claim, state: 'delivered' });
          } catch (e) {
            setNativeDelivery(id, e.uncertain ? { ...claim, state: 'uncertain' } : null);
            if (e.reason === 'question_cancelled') {
              setPromptStatus(id, 'cancelled'); wakePrompt(id);
              return json(409, { error: 'question cancelled', status: 'cancelled' });
            }
            if (e.uncertain) return json(423, { error: t('Delivery is unconfirmed. Check the native Codex question before trying again.'), uncertain: true });
            if (await closeRejectedCodexQuestion(p)) return json(409, { error: nativeFailureMessage('question_rejected'), status: 'cancelled' });
            const reason = nativeFailureReason(e.reason); setNativeFailure(id, reason, e);
            return json(503, { error: nativeFailureMessage(reason), ...getPrompt(id).nativeFailure });
          }
        }
        const r = answerPrompt(id, body, { by: 'web' });
        if (!r.ok) return json(r.code, { error: r.error, ...(r.question ? { question: r.question } : {}), ...(r.status ? { status: r.status } : {}) });
        wakePrompt(id); return json(200, { ok: true, prompt: r.prompt });
      }
      const p = getPrompt(id); if (!p) return json(404, { error: 'no such prompt' });
      if (p.cliFirst && action === 'release') return json(409, { error: 'already available in Codex', status: p.status });
      if (p.status !== 'pending') return json(409, { error: 'already ' + p.status, status: p.status });
      // The transcript watcher can see our own native response before its HTTP
      // receipt arrives. Let the in-flight sender reconcile which side won.
      if (p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner === questionOwner
        || (p.cliFirst && p.nativeDelivery?.state === 'uncertain' && body.reason === 'terminal')
        || (p.nativeDelivery?.transport === 'queue' && body.reason === 'terminal'))
        return json(200, { ok: true, prompt: p });
      // A plan review changes state only by the watcher's evidence, a newer version of the plan, or the user dismissing it here
      if (isPlanReview(p) && !(action === 'cancel' && body.reason === 'dismissed')) return json(409, { error: 'a plan review closes in the app', status: p.status });
      if (action === 'cancel' && body.reason === 'dismissed') dismissPrompt(id); // the user closed it here
      else setPromptStatus(id, action === 'release' ? 'released' : body.reason === 'terminal' ? 'terminal' : 'cancelled');
      wakePrompt(id);
      return json(200, { ok: true, prompt: getPrompt(id) });
    }
  }
  // 「问一下」：用户在某一项待办、某一道审批题上提问，等 agent 用一两句话回答
  if (url.pathname === '/api/ask') {
    const [project, slug] = String(body.id || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    const ver = meta?.versions.find(x => x.v === Number(body.v));
    if (!ver) return json(404, { error: 'no such item or version' });
    const text = String(body.text || '').trim();
    if (!text || text.length > ASK_MAX) return json(400, { error: 'question is empty or too long' });
    const kind = body.kind === 'approval' ? 'approval' : 'todo'; const key = String(body.key || '');
    let label = '';
    if (kind === 'todo') label = versionTodos(project, slug, ver).find(x => x.key === key)?.text || '';
    else {
      meta.project = project; meta.slug = slug;
      if (['chat', 'superseded', 'expired'].includes(approvalStatus(meta)?.state)) return json(409, { error: 'closed' });
      label = questionsOf(mainText(project, slug, ver)).find(q => q.id === key)?.label || '';
    }
    if (!label) return json(404, { error: 'no such item to ask about' });
    const ask = await addAsk(project, slug, { kind, key, label, v: ver.v, text, from: req.mydashWhere });
    await syncOpen(project, slug);
    broadcast('response', { id: `${project}/${slug}` });
    return json(200, { ok: true, ask });
  }
  // 命令行回答了提问（mydash asks reply）：通知打开着的页面
  if (url.pathname === '/api/responded') { broadcast('response', { id: String(body.id || '') }); return json(200, { ok: true }); }
  // 待办：勾上 / 取消
  if (url.pathname === '/api/todo') {
    const [project, slug] = String(body.id || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    const ver = meta?.versions.find(x => x.v === Number(body.v));
    if (!ver) return json(404, { error: 'no such item or version' });
    const item = versionTodos(project, slug, ver).find(x => x.key === String(body.key || ''));
    if (!item) return json(404, { error: 'no such to-do' });
    const todos = await setTodo(project, slug, item.key, { done: body.done, text: item.text, v: ver.v, from: req.mydashWhere });
    await syncOpen(project, slug);
    broadcast('response', { id: `${project}/${slug}` });
    return json(200, { ok: true, todos });
  }
  // 批注：新增 / 删除（只能删还没处理的）
  if (url.pathname === '/api/comment' || url.pathname === '/api/comment/delete') {
    const [project, slug] = String(body.id || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    if (!meta) return json(404, { error: 'no such item' });
    let comments;
    if (url.pathname === '/api/comment/delete') comments = await deleteComment(project, slug, String(body.cid || ''));
    else {
      if (!String(body.text || '').trim()) return json(400, { error: 'empty comment' });
      const v = meta.versions.some(x => x.v === Number(body.v)) ? Number(body.v) : latest(meta).v;
      comments = await addComment(project, slug, { v, publication: publicationKey(meta.versions.find(ver => ver.v === v)), file: body.file, quote: body.quote, heading: body.heading, text: body.text, from: req.mydashWhere });
    }
    if (!comments) return json(409, { error: t('The selected file is unavailable.') });
    broadcast('response', { id: `${project}/${slug}` });
    return json(200, { ok: true, comments: commentsOf(project, slug) });
  }
  // 静音项目 / 归档条目
  // 设置：自动归档天数、推送渠道、每日摘要时间。渠道：bark / ntfy 传网址字符串，其他传 { 字段 }；
  // 没传的渠道保持原样；密码类字段留空表示不改；主字段（见 notify.mjs 的 CHANNELS）为空表示关掉这个渠道
  // 设置页：改了就自动保存，每次送来改过的那几项（推送渠道走 /api/channels）
  if (url.pathname === '/api/settings') {
    const patch = {};
    if (body.timezone !== undefined) {
      if (req.mydashWhere === 'lan') return json(403, { error: 'owner only' });
      try {
        if (typeof body.timezone !== 'string' || body.timezone.length > 100) throw new Error();
        new Intl.DateTimeFormat('en', { timeZone: body.timezone || undefined });
      } catch { return json(400, { error: 'invalid time zone', field: 'timezone' }); }
      patch.timezone = body.timezone;
    }
    if (body.autoArchiveDays !== undefined) {
      const days = Number(body.autoArchiveDays);
      if (!Number.isInteger(days) || days < 0 || days > 3650) return json(400, { error: 'autoArchiveDays must be a whole number of days, 0 = never', field: 'autoArchiveDays' });
      patch.autoArchiveDays = days;
    }
    const daily = body.daily === undefined ? undefined : String(body.daily || '');
    if (daily && !/^([01]\d|2[0-3]):[0-5]\d$/.test(daily)) return json(400, { error: 'daily must be HH:MM', field: 'daily' });
    const linkBase = body.notifyLinkBase;
    if (linkBase !== undefined) {
      if (req.mydashWhere === 'lan') return json(403, { error: 'owner only' });
      if (!['auto', 'local', 'relay'].includes(linkBase)) return json(400, { error: 'notifyLinkBase must be auto, local or relay', field: 'notifyLinkBase' });
    }
    if (body.updateMode !== undefined) {
      if (!machineAdmin(req)) return json(403, { error: t('Only this computer or a trusted Tailscale connection can update FolioPier AI.') });
      if (!['notify', 'auto', 'off'].includes(body.updateMode)) return json(400, { error: 'updateMode must be notify, auto or off', field: 'updateMode' });
    }
    // 0.4.5 起地址只跟着 Tailscale 里的设备名走，不能再在设置里改（还开着的旧页面会发这个字段）
    if (body.customNetworkUrl !== undefined) return json(400, { error: t('The network address follows the device’s name in Tailscale and can no longer be changed in Settings.'), field: 'customNetworkUrl' });
    if (body.keepVersions !== undefined) {
      if (req.mydashWhere === 'lan') return json(403, { error: 'owner only' });
      if (!Number.isSafeInteger(body.keepVersions) || body.keepVersions < 1 || body.keepVersions > 10_000) {
        return json(400, { error: 'invalid retention count', field: 'keepVersions' });
      }
      patch.keepVersions = body.keepVersions;
    }
    const sharingKeys = { shareHours: 'hours', shareMode: 'mode', sharePdf: 'pdf', shareComments: 'comments' };
    const shareChanges = Object.entries(sharingKeys).filter(([name]) => body[name] !== undefined);
    if (shareChanges.length && req.mydashWhere === 'lan') return json(403, { error: 'owner only' });
    for (const [name, key] of shareChanges) {
      const value = body[name];
      const valid = key === 'hours' ? [1, 24, 168, 720].includes(value)
        : key === 'mode' ? ['latest', 'fixed'].includes(value) : typeof value === 'boolean';
      if (!valid) return json(400, { error: 'invalid sharing default', field: name });
    }
    const notificationKeys = { notifyPublication: 'publication', notifyReview: 'review', notifyQuestion: 'question',
      notifyQuietStart: 'quietStart', notifyQuietEnd: 'quietEnd', notifyQuietUrgent: 'quietUrgent' };
    const ruleChanges = Object.entries(notificationKeys).filter(([name]) => body[name] !== undefined);
    const projectRule = body.notifyProject;
    if ((ruleChanges.length || projectRule !== undefined) && req.mydashWhere === 'lan') return json(403, { error: 'owner only' });
    for (const [name, key] of ruleChanges) {
      const value = body[name];
      const valid = key === 'quietUrgent' ? typeof value === 'boolean'
        : key.startsWith('quiet') ? value === '' || isClockTime(value) : EVENT_MODES.includes(value);
      if (!valid) return json(400, { error: 'invalid notification rule', field: name });
    }
    if (projectRule !== undefined && (!projectRule || !PROJECT_MODES.includes(projectRule.mode)
      || !index().some(m => m.project === projectRule.project))) return json(400, { error: 'invalid project notification rule' });
    const sessions = body.terminalSessions;
    if (sessions !== undefined) {
      if (!machineAdmin(req)) return json(403, { error: t('Only this computer or a trusted Tailscale connection can change session access.') });
      if (!sessions || typeof sessions !== 'object' || (sessions.enabled === undefined && sessions.send === undefined)) return json(400, { error: 'invalid session settings' });
      if (sessions.enabled !== undefined && typeof sessions.enabled !== 'boolean') return json(400, { error: 'invalid session settings', field: 'sessionsOn' });
      if (sessions.send !== undefined && typeof sessions.send !== 'boolean') return json(400, { error: 'invalid session settings', field: 'sessionsSend' });
    }
    const saved = updateConfig(c => {
      if (shareChanges.length) patch.shareDefaults = { ...shareDefaults(c), ...Object.fromEntries(shareChanges.map(([name, key]) => [key, body[name]])) };
      if (ruleChanges.length || projectRule !== undefined) {
        const rules = notificationRules(c);
        for (const [name, key] of ruleChanges) rules[key] = body[name];
        if (projectRule?.mode === 'default') delete rules.projects[projectRule.project];
        else if (projectRule) rules.projects = { ...rules.projects, [projectRule.project]: projectRule.mode };
        patch.notificationRules = rules;
      }
      if (daily !== undefined || linkBase !== undefined) {
        const n = notifySettings(c);
        const day = daily !== undefined ? daily : n.daily;
        const base = linkBase === undefined ? n.linkBase : linkBase === 'auto' ? '' : linkBase;
        patch.notify = { channels: n.channels, ...(day ? { daily: day } : {}), ...(base ? { linkBase: base } : {}) };
      }
      if (body.updateMode !== undefined) patch.update = { ...c.update, mode: body.updateMode };
      if (body.prompts && typeof body.prompts === 'object') {
        const p = { ...c.prompts, ...body.prompts };
        patch.prompts = { enabled: p.enabled !== false, chat: p.chat !== false, mode: p.mode === 'hold' ? 'hold' : 'parallel', codexMode: ['hold', 'app', 'parallel', 'cli-first'].includes(p.codexMode) ? p.codexMode : 'parallel', pushDelay: [-1, 0, 30, 60].includes(Number(p.pushDelay)) ? Number(p.pushDelay) : 30,
          cliDelay: cliPromptDelay(p.cliDelay), cliOpenBrowser: p.cliOpenBrowser === true, remote: p.remote === 'here' ? 'here' : 'app' };
        // the native-question agents' groups (config.prompts.<id>): merged field by field, unknown values back to the defaults
        const own = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
        for (const id of nativeSettingIds())
          if (own(c.prompts?.[id]) || own(body.prompts[id])) patch.prompts[id] = nativeSettings(id, { [id]: { ...own(c.prompts?.[id]), ...own(body.prompts[id]) } });
      }
      if (sessions !== undefined) {
        const enabled = sessions.enabled ?? (c.terminalSessions?.enabled === true);
        const send = enabled && (sessions.send ?? (c.terminalSessions?.send === true));
        patch.terminalSessions = { enabled, send };
      }
      const next = { ...c, ...patch };
      return next;
    });
    if (patch.timezone !== undefined) setViewTimezone(saved.timezone);
    INDEX = null;
    return json(200, { ok: true, ...(patch.timezone !== undefined ? { timezone: saved.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone } : {}), ...(sessions !== undefined ? { terminalSessions: patch.terminalSessions } : {}) });
  }
  // 推送渠道：加、改、删、开关。同一种可以有好几个；回给页面新的列表（已经遮好密钥）
  if (url.pathname === '/api/channels') {
    const op = String(body.op || ''); const cur = notifySettings(); let list = cur.channels;
    const old = body.id ? list.find(c => c.id === body.id) : null;
    if (op !== 'add' && !old) return json(404, { error: 'no such channel' });
    if (op === 'remove') list = list.filter(c => c.id !== old.id);
    else if (op === 'toggle') list = list.map(c => (c.id === old.id ? { ...c, off: !body.on } : c));
    else if (op === 'add' || op === 'update') {
      const type = op === 'add' ? String(body.type || '') : old.type;
      if (!CHANNEL_TYPES.includes(type)) return json(400, { error: 'unknown channel' });
      const ch = mergeChannel(type, body.fields, old, body.clear);
      const bad = ch ? badField(ch) : CHANNELS[type].main;
      if (bad) return json(400, { error: `${bad} is missing or invalid`, field: bad });
      const main = CHANNELS[type].main;
      if (list.some(c => c.type === type && c[main] === ch[main] && c.id !== old?.id)) return json(409, { error: 'already added', field: main });
      const next = { ...ch, id: old?.id || newChannelId(), name: String(body.name ?? old?.name ?? '').trim().slice(0, 40), off: old?.off || false };
      list = op === 'add' ? [...list, next] : list.map(c => (c.id === old.id ? next : c));
    } else return json(400, { error: 'unknown op' });
    updateConfig(c => ({ ...c, notify: withChannels(cur, list) }));
    if (process.platform !== 'win32' && list.some(c => CHANNELS[c.type].secret || CHANNELS[c.type].hide)) { try { fs.chmodSync(CONFIG_PATH, 0o600); } catch {} }
    const saved = notifySettings();
    return json(200, { ok: true, channels: saved.channels.map(publicChannel), html: channelRows(saved.channels), summary: pushSummary(saved.channels, subscriptions().length) });
  }
  // 设置页上的「发一条试试」：用输入框里的值（还没保存也行；密码类留空就用已保存的）
  if (url.pathname === '/api/notify-test') {
    const type = String(body.type || '');
    if (type === 'webpush' && !subscriptions().length) return json(200, { ok: false, error: t('No device has turned on web push yet.') });
    if (type === 'webpush') { const https = verifiedHttps(); const fallback = https || baseUrl(); return json(200, await sendWebPush({ title: BRAND_NAME, body: t('Test notification'), path: '/' }, { subject: fallback, fallback })); }
    // 试已经存好的那一个（id），或者正在填的表单（type + fields；改的时候带上 id，留空的密钥用存着的）
    const saved = body.id ? notifySettings().channels.find(c => c.id === body.id) : null;
    if (body.id && !saved) return json(404, { error: 'no such channel' });
    const kind = saved?.type || type;
    if (!CHANNEL_TYPES.includes(kind)) return json(400, { error: 'unknown channel' });
    const ch = body.fields ? mergeChannel(kind, body.fields, saved, body.clear) : saved;
    const bad = ch ? badField(ch) : CHANNELS[kind].main;
    if (bad) return json(400, { error: `${bad} is missing or invalid`, field: bad });
    return json(200, await sendTo(ch, { title: BRAND_NAME, body: t('Test notification'), path: '/' }));
  }
  // 网页推送：这台设备的浏览器订阅 / 取消
  if (url.pathname === '/api/webpush/subscribe') {
    const n = addSubscription(body.subscription, { device: String(req.headers['user-agent'] || ''), relay: req.mydashWhere === 'relay' ? req.mydashRelay : null });
    return n ? json(200, { ok: true, devices: n }) : json(400, { error: 'not a valid push subscription' });
  }
  if (url.pathname === '/api/webpush/unsubscribe') return json(200, { ok: true, removed: removeSubscription(String(body.endpoint || '')), devices: subscriptions().length });
  // Telegram：找出给机器人发过消息的那个 chat
  if (url.pathname === '/api/telegram-chat') {
    const token = String(body.token || '').trim() || (body.id ? notifySettings().channels.find(c => c.type === 'telegram' && c.id === body.id)?.token : '') || '';
    if (!/^\d+:[\w-]{20,}$/.test(token)) return json(400, { error: 'bot token is missing or invalid', field: 'token' });
    return json(200, await telegramChat(token));
  }
  if (url.pathname === '/api/mute') {
    const project = String(body.project || '');
    if (!index().some(m => m.project === project)) return json(404, { error: 'no such project' });
    setMuted(project, Boolean(body.muted)); broadcast('read', { project });
    return json(200, { ok: true, muted: Boolean(body.muted) });
  }
  if (url.pathname === '/api/archive') {
    // 整个项目：{ project, archived } 对项目里每个条目归档 / 取消归档
    if (body.id === undefined && body.project !== undefined) {
      if (typeof body.project !== 'string' || typeof body.archived !== 'boolean') return json(400, { error: 'project must be a string and archived a boolean' });
      const project = body.project, all = index();
      const own = all.filter(m => m.project === project).map(m => `${m.project}/${m.slug}`);
      if (!own.length) return json(404, { error: 'no such project' });
      // 还在等用户的条目（待处理审批单、没勾完的待办、待确认的评论审阅）归档时跳过，取消归档时照旧全部恢复
      const waiting = body.archived ? waitingItemIds(all, project) : new Set();
      const ids = own.filter(id => !waiting.has(id));
      // count = items whose state this request actually changed (already archived / not archived ones are not counted)
      const stateOf = new Map(all.filter(m => m.project === project).map(m => [`${m.project}/${m.slug}`, readState(m).archived]));
      const changed = ids.filter(id => stateOf.get(id) !== body.archived).length;
      setArchivedMany(ids, body.archived);
      broadcast('read', { project });
      return json(200, { ok: true, archived: body.archived, count: changed });
    }
    const id = String(body.id || ''); const [project, slug] = id.split('/');
    if (!project || !slug || !readMeta(project, slug)) return json(404, { error: 'no such item' });
    setArchived(id, Boolean(body.archived)); broadcast('read', { id });
    return json(200, { ok: true, archived: Boolean(body.archived) });
  }
  if (url.pathname === '/api/read-all') {
    const ids = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
    const items = index().filter(m => (!body.project || m.project === body.project) && (!ids || ids.has(`${m.project}/${m.slug}`)));
    const n = markAllRead(items);
    if (n) broadcast('read', { all: true, project: body.project || null });
    return json(200, { ok: true, marked: n });
  }
  return json(404, { error: 'not found' });
}

// A file inside the owner's preview of a share; videos and audio are streamed, with ranges.
async function sendShareAsset(req, res, snapshot, rel) {
  const type = mimeOf(rel), missing = () => send(res, 404, notFoundPage());
  if (!SHARE_ASSET_TYPE.test(type)) return missing();
  const extra = { 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" };
  if (/^(?:video|audio)\//.test(type)) {
    const file = await openShareMedia(snapshot, rel);
    return file ? sendFile(req, res, file.abs, { handle: file.handle, extra }) : missing();
  }
  const abs = shareResourcePath(snapshot, rel);
  if (!abs) return missing();
  return send(res, 200, safeAssetBytes(abs, rel), type, extra);
}

// 原始文件：/f/<project>/<slug>/v<N>/<path...>
// 工作台端口上，会运行脚本的文件（网页、SVG）加 CSP sandbox：直接打开也拿不到工作台的同源权限
const SANDBOX = { 'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads' };
async function serveRaw(req, res, url, segs, isolated) {
  if (segs.length < 5 || !/^v\d+$/.test(segs[3])) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  const [, project, slug, vdir, ...rest] = segs;
  if ([project, slug, ...rest].some(x => x.startsWith('.'))) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  const root = path.join(DATA_DIR, project, slug, vdir);
  const abs = safeJoin(root, rest.join('/'));
  if (!abs || !abs.startsWith(DATA_DIR + path.sep)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  const extra = !isolated && ACTIVE_RE.test(abs) ? SANDBOX : {};
  if (kindOf(abs) === 'table') {
    extra.Vary = 'Accept, Sec-Fetch-Mode, Sec-Fetch-Dest';
    const mode = req.headers['sec-fetch-mode'], dest = req.headers['sec-fetch-dest'];
    const navigation = mode === 'navigate' && ['document', 'iframe'].includes(dest)
      || !mode && String(req.headers.accept || '').includes('text/html');
    // A browser page gets a table; fetches, downloads and range reads keep the
    // original bytes. Both listeners have already applied the same access gate.
    if (navigation && !url.searchParams.has('dl') && !req.headers.range) {
      const stat = await fsp.stat(abs).catch(() => null);
      if (!stat?.isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      const rel = rest.join('/');
      const rendered = await renderFile({ abs, rel, project, slug, v: Number(vdir.slice(1)) });
      // Preserve the origin for authorized downloads from embedded previews.
      // Scripts remain blocked by both CSP and the sandbox; the content origin
      // stays separate from the workbench and still has no workbench API.
      return send(res, 200, tableFilePage(path.basename(rel), rendered.html, url.pathname), 'text/html; charset=utf-8', {
        [NO_GZIP]: true,
        Vary: extra.Vary,
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox allow-downloads allow-same-origin",
      });
    }
  }
  return sendFile(req, res, abs, { download: url.searchParams.has('dl'), extra });
}

// 内容端口：只读文件；CSV/TSV 浏览器导航可显示不含脚本的表格，无工作台 API。
async function handleContent(req, res) {
  const g = gate(req, res, CONTENT_PORT); if (!g) return;
  if (String(req.url || '').startsWith(RESERVED_PREFIX)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  if (g === 'login') return send(res, 401, 'Log in on the workbench first', 'text/plain; charset=utf-8');
  if (req.mydashWhere !== 'lan' && !contentHostOk(req.headers.host || '') && !(LAN && lanHostOk(req.headers.host, CONTENT_PORT))) return send(res, 421, 'Host not allowed', 'text/plain; charset=utf-8');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8');
  const url = new URL(req.url, 'http://local');
  if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain; charset=utf-8', { 'X-Mydash-Id': INSTALL_ID });
  const segs = decodeSegs(url.pathname);
  if (!segs || segs[0] !== 'f') return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  return serveRaw(req, res, url, segs, true);
}

// ---------- 跨机器发布 /api/remote/*（Authorization: Bearer <令牌>）----------
const UPLOADS = path.join(DATA_DIR, '.uploads');
const okRel = p => typeof p === 'string' && p && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some(x => x === '..' || x === '' || x.startsWith('.'));
function uploadDir(id) { return /^[a-f0-9]{24}$/.test(id) ? path.join(UPLOADS, id) : null; }
async function handleRemote(req, res, url) {
  const json = (status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');
  const who = tokenName(req.headers.authorization);
  if (!who) return json(401, { error: 'invalid or missing token' });
  const segs = url.pathname.split('/').filter(Boolean); // api remote …
  if (url.pathname === '/api/remote/ping') return json(200, { ok: true, name: who, host: os.hostname(), url: baseUrl() });
  if (url.pathname === '/api/remote/items' && req.method === 'GET') {
    const proj = url.searchParams.get('project');
    return json(200, index().filter(m => !proj || m.project === proj).map(m => { const l = latest(m); return { project: m.project, slug: m.slug, title: m.title, version: l.v, updated: m.updated, url: baseUrl() + `/p/${encodeURIComponent(m.project)}/${encodeURIComponent(m.slug)}` }; }));
  }
  if (url.pathname === '/api/remote/feedback' && req.method === 'GET') {
    const proj = url.searchParams.get('project'), sl = url.searchParams.get('slug'), all = url.searchParams.has('all');
    const out = [];
    for (const m of index()) {
      if (!all && (m.project !== proj || (sl && m.slug !== sl))) continue;
      const responses = readResp(m.project, m.slug);
      for (const c of openCm(responses)) {
        const review = returnedCommentReview(responses, c.id);
        out.push({ id: c.id, item: `${m.project}/${m.slug}`, title: m.title, url: baseUrl() + (c.comparison ? comparisonLink(m.project, m.slug, c.comparison, c.id) : `/p/${encodeURIComponent(m.project)}/${encodeURIComponent(m.slug)}`), ...(c.comparison ? { comparison: c.comparison } : {}), ...(review ? { review } : {}), v: c.v, latest: latest(m).v, file: c.file, heading: c.heading, quote: c.quote, text: c.text, createdAt: c.createdAt });
      }
    }
    out.push(...externalFeedbackItems(all?{}:{project:proj,slug:sl||undefined}));
    return json(200, { ok: true, open: out });
  }
  if (url.pathname === '/api/remote/feedback/done' && req.method === 'POST') {
    let body; try { body = JSON.parse(await readBody(req, 64 * 1024) || '{}'); } catch { return json(400, { error: 'body is not JSON' }); }
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(String); let n = 0;
    for (const m of index()) n += await closeComments(m, ids, String(body.note || ''));
    n += await resolveExternalFeedback(ids);
    if (n) broadcast('response', {});
    return json(200, { ok: true, resolved: n });
  }
  if (url.pathname === '/api/remote/start' && req.method === 'POST') {
    let b; try { b = JSON.parse(await readBody(req, 2 * 1024 * 1024) || '{}'); } catch { return json(400, { error: 'body is not JSON' }); }
    const project = cleanName(b.project || ''), slug = cleanName(b.slug || '');
    const files = Array.isArray(b.files) ? b.files : [];
    if (!project || !slug || !files.length || files.length > 3000 || !files.every(f => okRel(f.path) && /^[a-f0-9]{40}$/.test(f.sha1) && Number.isFinite(f.size) && f.size >= 0)) return json(400, { error: 'bad request' });
    if (files.reduce((n, f) => n + f.size, 0) > 800 * 1024 * 1024) return json(413, { error: 'too large (800 MB max)' });
    // 上一版里已经有的内容（按 sha1）不用再传
    const meta = readMeta(project, slug); const prev = meta ? latest(meta) : null;
    const have = new Set((prev?.files || []).map(f => f.sha1).filter(Boolean));
    const id = crypto.randomBytes(12).toString('hex'); const dir = uploadDir(id);
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    // 清掉两小时前没完成的上传
    try { for (const d of fs.readdirSync(UPLOADS)) { const st = fs.statSync(path.join(UPLOADS, d)); if (Date.now() - st.mtimeMs > 2 * 3600_000) fs.rmSync(path.join(UPLOADS, d), { recursive: true, force: true }); } } catch {}
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...b, project, slug, by: who }));
    return json(200, { ok: true, uploadId: id, need: files.filter(f => !have.has(f.sha1)).map(f => f.path) });
  }
  const dir = segs[2] ? uploadDir(segs[2]) : null;
  if (!dir || !fs.existsSync(dir)) return json(404, { error: 'no such upload' });
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  if (segs[3] === 'file' && req.method === 'PUT') {
    const rel = url.searchParams.get('path') || '';
    const f = man.files.find(x => x.path === rel); if (!f || !okRel(rel)) return json(400, { error: 'unknown file' });
    const out = path.join(dir, 'files', ...rel.split('/'));
    try { fs.mkdirSync(path.dirname(out), { recursive: true }); if (fs.existsSync(out) && !fs.statSync(out).isFile()) throw new Error('not a file'); } catch { return json(400, { error: `cannot write ${rel}` }); }
    try { const now = new Date(); fs.utimesSync(dir, now, now); } catch {}
    const h = crypto.createHash('sha1'); let size = 0; const ws = fs.createWriteStream(out);
    const ok = await new Promise((resolve, reject) => {
      ws.on('error', reject);
      req.on('data', c => { size += c.length; if (size > f.size) { req.destroy(); reject(new Error('larger than announced')); return; } h.update(c); ws.write(c); });
      req.on('end', () => ws.end(() => resolve(true))); req.on('error', reject);
    }).catch(e => { ws.destroy(); try { fs.rmSync(out, { force: true }); } catch {} return e; });
    if (ok !== true) return json(400, { error: `upload failed: ${rel}: ${ok.message}` });
    if (size !== f.size || h.digest('hex') !== f.sha1) { fs.rmSync(out, { force: true }); return json(400, { error: `checksum mismatch: ${rel}` }); }
    return json(200, { ok: true });
  }
  if (segs[3] === 'finish' && req.method === 'POST') {
    // 收到的文件；没传的（上一版已有）按 sha1 从上一版找
    const meta = readMeta(man.project, man.slug); const prev = meta ? latest(meta) : null;
    const prevBySha = new Map((prev?.files || []).filter(f => f.sha1).map(f => [f.sha1, path.join(DATA_DIR, man.project, man.slug, `v${prev.v}`, ...f.path.split('/'))]));
    const entries = [];
    for (const f of man.files) {
      const staged = path.join(dir, 'files', ...f.path.split('/'));
      const src = fs.existsSync(staged) ? staged : prevBySha.get(f.sha1);
      if (!src || !fs.existsSync(src)) return json(400, { error: `missing file: ${f.path}` });
      entries.push({ src, dest: f.path });
    }
    if (!entries.some(e => e.dest === man.main)) return json(400, { error: 'main is not one of the files' });
    const mainSrc = entries.find(e => e.dest === man.main)?.src;
    let mainMd = ''; if (kindOf(man.main) === 'md' && mainSrc) { try { mainMd = fs.readFileSync(mainSrc, 'utf8'); } catch {} }
    const result = await commitPublish({ project: man.project, slug: man.slug, title: String(man.title || man.slug), titleSource: man.titleSource || 'flag', entries, main: man.main, mainMd, sources: man.sources || [], cwd: man.cwd || '', agent: man.agent || null, projectNote: man.projectNote || '', host: String(man.host || man.by).slice(0, 80), remote: true }, { note: man.opts?.note || '', type: man.opts?.type || '', resolves: man.opts?.resolves || '' });
    fs.rmSync(dir, { recursive: true, force: true });
    noteChange(man.project, man.slug);
    return json(200, result);
  }
  return json(404, { error: 'not found' });
}

// 开了 HTTPS 后：用 tailnet 的名字走 HTTP 打开网页（比如 http://mydash/），跳到 HTTPS 的同一页，这样只用记 mydash。
// 只有证书及两个来源的健康检查通过后才跳转。检查在后台缓存，页面不等待网络。
// 本机、局域网、API 和健康检查不跳。HTTPS 好了就一律跳（不再有关掉跳转的开关）。
function httpsTarget(req, url) {
  if (TAILNET_MAIN?.test(String(req.headers.host || ''))) checkHttps();
  return httpsAccess.redirect(req);
}

// ---------- 路由 ----------
async function handle(req, res) {
  const g = gate(req, res, PORT); if (!g) return;
  // 留给中转自己用的路径（账户页等）：这里永远不提供，免得和中转的页面混在一起
  if (String(req.url || '').startsWith(RESERVED_PREFIX)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  if (req.mydashWhere !== 'lan' && !hostOk(req.headers.host || '') && !(LAN && lanHostOk(req.headers.host, PORT))) return send(res, 421, 'Host not allowed', 'text/plain; charset=utf-8');
  const url = new URL(req.url, 'http://local');
  const up = httpsTarget(req, url);
  if (up) { res.writeHead(302, { Location: up, 'Cache-Control': 'no-store' }); return res.end(); }
  if (url.pathname.startsWith('/api/remote/')) return handleRemote(req, res, url);
  if (url.pathname === '/login') return handleLogin(req, res, url);
  if (['/api/pair', '/pair'].includes(url.pathname) && !['GET', 'HEAD'].includes(req.method)) return send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8');
  if (url.pathname === '/api/logout' && req.method === 'POST') return handlePost(req, res);
  if (url.pathname === '/api/pair') return send(res, 200, JSON.stringify(pairStatus(req.headers.cookie)), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/pair') return send(res, 200, pairPage({ status: pairStatus(req.headers.cookie), next: safeNext(url.searchParams.get('next')), computer: os.hostname() }));
  if (g === 'login') {
    // 还没登录的局域网设备：只给登录页要用的静态资源，其余去登录
    const open = url.pathname === '/healthz' || url.pathname === '/i18n.js' || url.pathname === '/favicon.ico' || url.pathname === '/manifest.webmanifest' || url.pathname.startsWith('/static/') || url.pathname.startsWith('/_a/');
    if (!open) {
      if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) { res.writeHead(302, { Location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` }); return res.end(); }
      return send(res, 401, 'Log in first', 'text/plain; charset=utf-8');
    }
  }
  if (req.method === 'POST') return handlePost(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8');
  if(url.pathname==='/api/sharing/status'||url.pathname==='/api/shares'){
    if(req.mydashWhere==='lan')return send(res,403,JSON.stringify({error:t('Only the owner can manage internet sharing.')}),'application/json');
    // 经中转来的只给建分享要用的几项：登录链接、端口、Tailscale 诊断这些是管这台电脑的，不给
    const pick=st=>machineAdmin(req)?st:Object.fromEntries(['enabled','cleanupPending','phase','publicUrl','pdfReady','errorCode','externalVerified','externalVerifiedAt'].filter(k=>k in st).map(k=>[k,st[k]]));
    if(url.pathname==='/api/sharing/status')return send(res,200,JSON.stringify({...pick(await shareNetworkStatus()),activeShares:[...listShares(), ...listShares({packages:true})].filter(s=>s.status==='active').length}),'application/json; charset=utf-8',{'Cache-Control':'no-store'});
    const filter={project:url.searchParams.get('project')||undefined,slug:url.searchParams.get('slug')||undefined};
    const details = url.searchParams.get('details') !== '0';
    return send(res,200,JSON.stringify({shares:listShares({...filter, includeReview:details}),comments:details?ownerShareComments(filter):[],publicUrl:readConfig().sharing?.publicUrl||''}),'application/json; charset=utf-8',{'Cache-Control':'no-store'});
  }
  if(url.pathname.startsWith('/share-preview/')){
    if(req.mydashWhere==='lan')return send(res,403,'Forbidden');
    const p=sharePreviews.get(url.pathname.split('/')[2]);if(!p||p.until<Date.now())return send(res,404,notFoundPage());
    if(url.pathname.endsWith('/asset'))return sendShareAsset(req,res,p.record.snapshot,url.searchParams.get('file')||'');
    const nonce=crypto.randomBytes(18).toString('base64');
    let html=await shareReaderPage({share:p.record,file:url.searchParams.get('f')||p.record.main,nonce,csrf:'',pdfReady:Boolean(findPdfBrowser()),preview:true});
    html=html.replaceAll('/_share/static/','/static/').replaceAll('/_share/vendor/','/vendor/').replace('window.__SHARE=','window.__SHARE_PREVIEW=true;window.__SHARE=');
    return send(res,200,html,'text/html; charset=utf-8',{'Cache-Control':'no-store','Content-Security-Policy':`default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' about:; connect-src 'self'; object-src 'none'; base-uri 'none'`});
  }
  const packagePreviewPath = /^\/package-preview\/([a-f0-9]{32})(\/asset)?$/.exec(url.pathname);
  if (packagePreviewPath) {
    if (req.mydashWhere === 'lan') return send(res, 403, 'Forbidden');
    const preview = packagePreviews.get(packagePreviewPath[1]);
    if (!preview || preview.until < Date.now()) return send(res, 404, notFoundPage());
    const nonce = crypto.randomBytes(18).toString('base64');
    const sharePath = '/package-preview/' + preview.record.id;
    if (packagePreviewPath[2]) {
      const entry = packageReaderEntry(preview.record, url.searchParams.get('entry'), sharePath);
      if (!entry || Number(url.searchParams.get('rev')) !== entry.packageRevision || Number(url.searchParams.get('v')) !== entry.snapshot.version) return send(res, 404, notFoundPage());
      return sendShareAsset(req, res, entry.snapshot, url.searchParams.get('file') || '');
    }
    const page = await packageReaderPage(preview.record, url, { nonce, sharePath, preview: true });
    if (!page) return send(res, 404, notFoundPage());
    const html = page.html.replaceAll('/_share/static/', '/static/').replaceAll('/_share/vendor/', '/vendor/');
    return send(res, page.status, html, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store', 'Content-Security-Policy': `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' about:; connect-src 'self'; object-src 'none'; base-uri 'none'` });
  }
  const segs = decodeSegs(url.pathname);
  if (!segs) return send(res, 400, 'Bad path encoding', 'text/plain; charset=utf-8');
  if (segs.length === 3 && segs[0] === 'workflow' && segs[2] === 'comment-review') {
    const project = segs[1], slug = url.searchParams.get('slug'), v = Number(url.searchParams.get('v'));
    const meta = isReviewRef(project) && isReviewRef(slug) && isReviewVersion(v) && readMeta(project, slug);
    const reviews = meta ? readResponses(project, slug).commentReviews : [];
    if (!reviews.some(review => review.targetVersion === v)) return send(res, 404, notFoundPage());
    return send(res, 200, commentReviewPage({ ...meta, project, slug }, reviews, v, url.searchParams.get('change')), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (segs.length === 3 && segs[0] === 'workflow' && ['templates','acceptance'].includes(segs[2])) {
    const project = segs[1], q = url.searchParams;
    if (!validRef(project)) return send(res, 404, notFoundPage());
    const state = readWorkflow(project);
    if (segs[2] === 'templates') {
      const template = allTemplates(state).find(t => t.id === q.get('id'));
      if ((q.has('id') && !template) || (q.has('edit') && (!template || template.id === 'data-review')) || (q.has('copy') && !template)) return send(res, 404, notFoundPage());
      return send(res, 200, templatesPage(project, state, q));
    }
    const slug = q.get('slug'), v = Number(q.get('v'));
    if (!validRef(slug) || !Number.isInteger(v)) return send(res, 404, notFoundPage());
    const version = readMeta(project, slug)?.versions.find(x => x.v === v);
    const historyId = q.get('review');
    const active = state.reviews.find(r => reviewMatchesVersion(r, slug, version));
    const historical = state.reviews.filter(r => r.slug === slug && r.v === v);
    const review = historyId ? historical.find(r => r.requestId === historyId) : active || (!version ? historical.at(-1) : null);
    if ((historyId && !review) || (!version && !review)) return send(res, 404, notFoundPage());
    return send(res, 200, acceptancePage(project, slug, v, !historyId || review === active ? version : null, state, review));
  }
  if (segs.length === 3 && segs[0] === 'workflow' && segs[2] === 'handoff') {
    const project = segs[1], q = url.searchParams;
    if (!validRef(project)) return send(res, 404, notFoundPage());
    const state = readWorkflow(project);
    const card = state.handoffs.find(h => h.id === q.get('id'));
    if (q.has('id') && !card) return send(res, 404, notFoundPage());
    const slug = card?.slug || q.get('slug'), v = card?.v || Number(q.get('v'));
    if (!validRef(slug)) return send(res, 404, notFoundPage());
    const meta = readMeta(project, slug), version = meta?.versions.find(x => x.v === v);
    const edit = q.has('edit');
    if ((!version && (!card || edit)) || (edit && !['draft','failed'].includes(card?.status))) return send(res, 404, notFoundPage());
    const sessions = version ? handoffSessions(project, slug, v) : [];
    const canSend = req.mydashWhere !== 'lan';
    const delivery = canSend && card?.target && sessions.some(s => s.id === card.target.id) ? readSession(card.target.id)?.deliveries?.find(d => d.nonce === card.id) : null;
    return send(res, 200, handoffPage({ project, meta, version, state, responses: readResponses(project, slug), sessions, card, edit, delivery, canSend }));
  }
  if (segs.length === 3 && segs[0] === 'workflow' && segs[2] === 'decisions') {
    const project = segs[1], q = url.searchParams;
    if (!validRef(project)) return send(res, 404, notFoundPage());
    const state = readWorkflow(project);
    const source = q.has('source') ? decisionSource(project, q.get('slug'), q.get('type'), q.get('source')) : null;
    if ((q.has('source') && !source) || (q.has('id') && !state.decisions.some(d => d.id === q.get('id')))) return send(res, 404, notFoundPage(t('This source or decision is unavailable.')));
    return send(res, 200, decisionsPage(project, state, q, source));
  }
  if (segs.length === 3 && segs[0] === 'workflow' && segs[2] === 'compare') {
    const project = segs[1], q = url.searchParams, slug = q.get('slug');
    const meta = validRef(project) && validRef(slug) && readMeta(project, slug);
    if (!meta) return send(res, 404, notFoundPage());
    const anchor = q.has('comment') ? readResponses(project, slug).comments.find(c => c.id === q.get('comment') && c.comparison) : null;
    const saved = anchor?.comparison;
    const v = saved?.v ?? Number(q.get('v')), base = saved?.base ?? Number(q.get('base'));
    const file = saved?.file ?? q.get('file'), key = saved?.key ?? (q.get('key') || ''), sheet = saved?.sheet ?? (q.get('sheet') || '');
    if (!file || !reviewable(file)) return send(res, 404, notFoundPage());
    let oldFile = exactFile(project, slug, base, file, meta), newFile = exactFile(project, slug, v, file, meta);
    if (saved) {
      if (!samePublication(oldFile?.ver, saved.basePublication, anchor.createdAt)) oldFile = null;
      if (!samePublication(newFile?.ver, saved.publication, anchor.createdAt)) newFile = null;
    }
    let result;
    try { result = base === v ? { code: 'missing' } : reviewFiles(oldFile, newFile, file, { sheet, key }); }
    catch { result = { code: 'unreadable' }; }
    return send(res, 200, comparisonPage({ project, slug, file, base, v, meta, sheet, key, oldFile, newFile, result, anchor, filter: q.get('filter'), search: q.get('search'), page: q.get('page') }));
  }
  if (segs.length === 3 && segs[0] === 'workflow' && segs[2] === 'packages') {
    if (req.mydashWhere === 'lan') return send(res, 403, 'Forbidden');
    const project = segs[1];
    const docs = index().filter(m => m.project === project && m.versions?.length);
    const packages = listShares({ project, packages: true });
    const id = url.searchParams.get('id');
    const current = packages.find(p => p.id === id);
    if ((!docs.length && !packages.length) || (id && !current)) return send(res, 404, notFoundPage());
    return send(res, 200, packageOwnerPage(project, docs, packages, current, readConfig().sharing, { creating: Boolean(url.searchParams.get('new')) }), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  }

  // 还在等的提问（给页面和测试用）
  if (url.pathname === '/api/prompts') {
    const list = pendingPrompts().filter(promptVisible).map(p => ({ id: p.id, kind: p.kind, tool: p.tool, project: p.project, title: promptTitle(p), at: p.at }));
    return send(res, 200, JSON.stringify({ prompts: list }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  // where an open prompt page stands (static/prompt-form.js): still pending, and is a web answer still being sent? A page that
  // shows "being sent" asks this on a timer and whenever its event stream (re)connects, and reloads once the send is over
  {
    const m = url.pathname.match(/^\/api\/prompts\/(p[0-9a-f]{10})\/state$/);
    if (m) {
      const p = getPrompt(m[1]);
      if (!promptVisible(p)) return send(res, 404, JSON.stringify({ error: 'no such prompt' }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
      return send(res, 200, JSON.stringify({ status: p.status, inFlight: p.nativeDelivery?.state === 'dispatching' }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    }
  }
  // 等答案：最多挂 25 秒，期间答了 / 回终端答 / 取消了就马上返回
  {
    const m = url.pathname.match(/^\/api\/prompts\/(p[0-9a-f]{10})\/wait$/);
    if (m) {
      const id = m[1]; const reply = () => { const p = touchPrompt(id); return send(res, p ? 200 : 404, JSON.stringify(p ? { status: p.status, answer: p.answer || null, kind: p.kind } : { error: 'no such prompt' }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' }); };
      const p = touchPrompt(id); if (!p || p.status !== 'pending') return reply();
      await new Promise(resolve => {
        const set = promptWaiters.get(id) || new Set(); promptWaiters.set(id, set); set.add(resolve);
        const timer = setTimeout(resolve, 25_000); res.on('close', () => { clearTimeout(timer); resolve(); });
      });
      if (res.writableEnded || res.destroyed) return;
      return reply();
    }
  }
  if (url.pathname.startsWith('/prompts/')) {
    const p = getPrompt(url.pathname.slice('/prompts/'.length));
    if (req.mydashWhere !== 'lan' && p?.nativeFailure) await closeRejectedCodexQuestion(p);
    return promptVisible(p) ? send(res, 200, promptPage(p, { embedded: Boolean(p.cliFirst && url.searchParams.get('embed') === '1') })) : send(res, 404, notFoundPage(t('No such question. It may have been cleared.')));
  }

  if (url.pathname === '/api/access') {
    if (!machineAdmin(req)) return send(res, 403, JSON.stringify({ error: 'only on this computer or the tailnet' }), 'application/json; charset=utf-8');
    return send(res, 200, JSON.stringify(accessInfo()), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }

  // X-Mydash-Side：内容端口回的是同一个 id，靠它分出哪个是工作台（检查网络地址用）
  if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain; charset=utf-8', { 'X-Mydash-Id': INSTALL_ID, 'X-Mydash-Side': 'workbench' });
  if (url.pathname === '/manifest.webmanifest') return send(res, 200, MANIFEST, 'application/manifest+json');
  // 浏览器默认会请求 /favicon.ico：每次都重新确认，图标换了马上生效
  if (url.pathname === '/favicon.ico') return sendFile(req, res, path.join(APP, 'static', 'favicon.ico'), { cache: 'no-cache' });

  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const ids = promptsEnabled() ? pendingPrompts().filter(p => p.cliFirst?.delayMs > 0 && promptVisible(p)).map(p => p.id) : [];
    res.write(`retry: 3000\n\nevent: prompt-sync\ndata: ${JSON.stringify(ids)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  // the same message as text, to paste into the conversation when it cannot be sent from here
  if (url.pathname === '/api/comment-request') {
    const [project, slug] = String(url.searchParams.get('id') || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    if (!meta) return send(res, 404, '{}', 'application/json; charset=utf-8');
    // cids: only these comments (the page leaves out the ones an agent already has)
    const responses = readResponses(project, slug), cids = url.searchParams.get('cids')?.split(',');
    const text = commentRequest(meta, openCm(responses).filter(c => !cids || cids.includes(c.id)), id => returnedCommentReview(responses, id));
    return send(res, 200, JSON.stringify({ text, comments: commentsOf(project, slug) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/session-comment-replies') {
    if (!readConfig().terminalSessions?.enabled) return send(res, 404, '{}', 'application/json; charset=utf-8');
    const [project, slug] = String(url.searchParams.get('id') || '').split('/');
    if (!project || !slug || !readMeta(project, slug)) return send(res, 404, '{}', 'application/json; charset=utf-8');
    const replies = readResponses(project, slug).comments.filter(c => c.agentDelivery?.marker).slice(-20).map(c => {
      const d = c.agentDelivery, session = readSession(d.session);
      return { cid: c.id, text: session ? replyAfter(session.messages, d.marker) : null };
    }).filter(r => r.text);
    return send(res, 200, JSON.stringify({ replies }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if(url.pathname==='/api/session-image-storage') {
    if(req.mydashWhere==='lan')return send(res,403,'{}','application/json; charset=utf-8');
    return send(res,200,JSON.stringify(sessionImageStorage()),'application/json; charset=utf-8',{'Cache-Control':'no-store'});
  }
  if (segs[0] === 'api' && segs[1] === 'session-images' && segs.length === 3) {
    if (req.mydashWhere === 'lan') return send(res,403,'');
    try { const image=readSessionImage(segs[2]);if(image) return send(res,200,fs.readFileSync(image.path),image.mime,{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':'sandbox'}); } catch {}
    return send(res,404,'');
  }
  if (url.pathname === '/api/article-sessions') {
    const [project, slug] = String(url.searchParams.get('id') || '').split('/');
    const meta = validRef(project) && validRef(slug) ? readMeta(project, slug) : null;
    const ver = meta?.versions.find(v => v.v === Number(url.searchParams.get('v')));
    if (!ver) return send(res, 404, '{}', 'application/json; charset=utf-8');
    const { sessions, scope, reason } = articleConversation(meta, ver, true);
    if (req.mydashWhere === 'lan') sessions.forEach(s => { s.canSend = false; s.canConnect = false; s.connection = null; s.steerTurnId = null; s.sendReason = 'lan'; });
    // The session the user picked earlier for this document: listed here, known but not part of this version's folder, still being
    // indexed, or gone (unknown and nothing left to index). Only "gone" lets the page forget the choice.
    const chosen = String(url.searchParams.get('chosen') || '');
    const chosenState = !chosen ? undefined : sessions.some(s => s.id === chosen) ? 'listed' : sessionKnown(chosen) ? 'elsewhere' : sessionsIndexing() ? 'indexing' : 'gone';
    return send(res, 200, JSON.stringify({ sessions, scope, reason, ...(chosenState ? { chosenState } : {}) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/sessions') {
    const project = url.searchParams.get('project') || '', agent = url.searchParams.get('agent') || '';
    const sessions = sessionFilter(listSessions(project), agent);
    if (req.mydashWhere === 'lan') sessions.forEach(s => { s.canSend = false; s.canConnect = false; s.connection = null; s.steerTurnId = null; s.sendReason = 'lan'; });
    // A script that does not send sprite=1 predates the icon sprite and cannot fetch one: its rows bring the symbols they use
    const rows = sessionRows(sessions, { filtered: Boolean(project || agent) });
    return send(res, 200, JSON.stringify({ sessions: req.mydashWhere === 'relay' ? sessions.map(x => withoutLocalPaths({ ...x })) : sessions, html: url.searchParams.get('sprite') === '1' ? rows : rows + spriteFor(rows) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (segs[0] === 'api' && segs[1] === 'sessions' && segs.length === 3) {
    const recheck = req.mydashWhere !== 'lan' && url.searchParams.get('recheck') === '1';
    const compact = url.searchParams.get('view') === 'status' || url.searchParams.get('view') === 'receipt';
    const nonce = url.searchParams.get('nonce') || '';
    const receipt = url.searchParams.get('view') === 'receipt' && /^[A-Za-z0-9_-]{12,80}$/.test(nonce) ? nonce : null;
    const session = await refreshSession(segs[2], { compact, receipt, waitForApp: recheck, transport: url.searchParams.get('transport') === 'claude-remote' ? 'claude-remote' : undefined });
    if (!session) return send(res, 404, '{}', 'application/json; charset=utf-8');
    // the session API's version for remote connectors (compact views, Antigravity receipt rows with final and step, pinned sends)
    session.cloudApi = 1;
    if (req.mydashWhere === 'lan') { session.canSend = false; session.canConnect = false; session.connection = null; session.steerTurnId = null; session.sendReason = 'lan'; }
    const shown = req.mydashWhere === 'relay' ? withoutLocalPaths({ ...session }) : session;
    return send(res, 200, JSON.stringify(compact ? { session: shown } : { session: shown, html: messageRows(session.messages, session.agent), stateLabel: stateLabel(session.state), help: sendHelp(session) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (segs[0] === 'sessions') {
    if (readConfig().terminalSessions?.enabled !== true) return send(res, 404, notFoundPage());
    if (segs.length === 1) {
      const project = url.searchParams.get('project') || '', agent = url.searchParams.get('agent') || '', all = listSessions();
      return send(res, 200, sessionsListPage(project ? listSessions(project) : all, { project, agent, all }));
    }
    const session = readSession(segs[1]);
    if (!session || segs.length !== 2) return send(res, 404, notFoundPage());
    if (req.mydashWhere === 'lan') { session.canSend = false; session.canConnect = false; session.connection = null; session.steerTurnId = null; session.sendReason = 'lan'; }
    return send(res, 200, sessionPage(session));
  }
  if (url.pathname === '/api/index') {
    const items = index().map(m => { const l = latest(m); return { project: m.project, slug: m.slug, title: m.title, updated: m.updated, version: l.v, kind: l.kind, url: baseUrl() + `/p/${encodeURIComponent(m.project)}/${encodeURIComponent(m.slug)}` }; });
    return send(res, 200, JSON.stringify(items), 'application/json; charset=utf-8');
  }

  // 全文搜索
  if (url.pathname === '/api/search') {
    const proj = url.searchParams.get('project') || '';
    const cat = url.searchParams.get('cat') || 'all', agent = url.searchParams.get('agent') || 'all';
    const inList = url.searchParams.get('scope') === 'list', archived = url.searchParams.has('archived');
    const hits = search(index().filter(m => {
      const l = latest(m), rs = readState(m);
      const ag = !l.agent ? '' : agentInfo(l.agent).known ? l.agent : 'other';
      return (!proj || m.project === proj) && (cat === 'all' || (l.category || m.category || 'other') === cat) &&
        (agent === 'all' || ag === agent) && (url.searchParams.get('show') !== 'unread' || rs.unread) &&
        (!inList || rs.archived === archived);
    }), url.searchParams.get('q') || '');
    return send(res, 200, JSON.stringify(hits.map(h => ({ id: `${h.m.project}/${h.m.slug}`, title: h.m.title, project: h.m.project, url: `/p/${encodeURIComponent(h.m.project)}/${encodeURIComponent(h.m.slug)}`, archived: readState(h.m).archived, hits: h.hits, snippet: h.snippet }))), 'application/json; charset=utf-8');
  }
  if (url.pathname === '/api/running') return send(res, 200, runningFragment(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  // The icon sprite alone, for a page that has none or an older one (static/app.js syncSprite, after the event stream reconnects)
  if (url.pathname === '/api/sprite') return send(res, 200, spriteHtml(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/api/sidebar') {
    const html = sidebar(url.searchParams.get('current') || '', { archived: url.searchParams.get('nav') === 'archived' });
    // A tab opened before icons moved into a sprite does not send sprite=1 and has no sprite: it gets one inside the column it swaps in
    return send(res, 200, url.searchParams.get('sprite') === '1' ? html : html.replace(/<\/aside>\s*$/, spriteHtml() + '</aside>'));
  }

  if (url.pathname === '/i18n.js') return send(res, 200, i18nJs(lang()), 'text/javascript; charset=utf-8', { 'Cache-Control': 'public, max-age=86400' });

  // 经中转的页面按内容号取样式和脚本：只有当前的资源号可用，全部长期不可变缓存
  if (segs[0] === '_a') {
    const immutable = 'public, max-age=31536000, immutable';
    if (segs[1] !== ASSET_ID) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
    const rest = segs.slice(2);
    if (rest[0] === 'static' && rest.length === 2) {
      // 只发 static 里真正的文件：符号链接不跟（登录前就能访问这里）
      const abs = safeJoin(path.join(APP, 'static'), rest[1]);
      let plain = false; try { plain = Boolean(abs) && fs.lstatSync(abs).isFile(); } catch {}
      return plain ? sendFile(req, res, abs, { cache: immutable, compress: true }) : send(res, 404, 'not found', 'text/plain; charset=utf-8');
    }
    if (rest[0] === 'vendor' && rest.length >= 2) {
      const file = VENDOR_FILES.get(rest.join('/'));
      return file ? sendFile(req, res, file, { cache: immutable, compress: true }) : send(res, 404, 'not found', 'text/plain; charset=utf-8');
    }
    if (rest[0] === 'i18n' && rest.length === 2 && /^(en|zh)\.js$/.test(rest[1])) {
      return send(res, 200, i18nJs(rest[1].slice(0, -3)), 'text/javascript; charset=utf-8', { 'Cache-Control': immutable });
    }
    return send(res, 404, 'not found', 'text/plain; charset=utf-8');
  }

  if (segs[0] === 'static' && segs.length === 2) {
    const abs = safeJoin(path.join(APP, 'static'), segs.slice(1).join('/'));
    return abs ? sendFile(req, res, abs, { cache: 'public, max-age=86400', compress: true }) : send(res, 404, 'not found');
  }

  if (segs[0] === 'vendor') {
    const rel = segs.slice(1).join('/');
    const file = VENDOR_FILES.get('vendor/' + rel);
    if (file) return sendFile(req, res, file, { cache: 'public, max-age=604800', compress: true });
    return send(res, 404, 'not found', 'text/plain; charset=utf-8');
  }

  if (segs[0] === 'f') return serveRaw(req, res, url, segs, false);

  if (url.pathname === '/' || url.pathname === '') { const items = index(); return send(res, 200, homePage(items, { showArchived: url.searchParams.has('archived'), ...parseView(url.searchParams), connect: !items.length && !canPublish() })); }
  // 需要你：所有等你处理的事（第 5.3 节），按项目和类型筛选
  if (url.pathname === '/search') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    const all = index();
    const projects = terms.length ? [...new Set(all.map(m => m.project))].filter(name => terms.every(w => `${dname(name)} ${name}`.toLowerCase().includes(w))).slice(0, 10) : [];
    return send(res, 200, searchPage(q, { hits: terms.length ? search(all, q) : [], projects }));
  }
  if (url.pathname === '/needs') return send(res, 200, needsPage(index(), { project: url.searchParams.get('project') || '', kind: url.searchParams.get('kind') || '' }));
  if (url.pathname === '/today') {
    const since = Number(url.searchParams.get('since'));
    return send(res, 200, digestPage(index(), { since: Number.isSafeInteger(since) && since > 0 && since <= Date.now() ? since : 0 }));
  }
  if (url.pathname === '/settings') {
    const configuredTimezone = readConfig().timezone || '';
    return send(res, 200, settingsPage({ section: url.searchParams.get('section'), archiveDays: autoArchiveDays(), notify: notifySettings(), configuredTimezone, timezone: configuredTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone, networkAccess: { ...httpsAccess.peek(), ...networkAddress() }, webpush: { httpsUrl: pushOrigin(req), devices: subscriptions().length }, prompts: readConfig().prompts || {}, terminalSessions: readConfig().terminalSessions || {}, sessionOwner: req.mydashWhere !== 'lan' }));
  }
  // 网页推送：service worker 要放在根路径，才能管整个网站
  if (url.pathname === '/sw.js') return send(res, 200, fs.readFileSync(path.join(APP, 'static', 'sw.js')), 'text/javascript; charset=utf-8', { 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' });
  // 某个条目上的提问和回答（agent 回答后，打开着的页面据此刷新）
  if (url.pathname === '/api/asks') {
    const [project, slug] = String(url.searchParams.get('id') || '').split('/');
    if (!project || !slug || !readMeta(project, slug)) return send(res, 404, '{}', 'application/json; charset=utf-8');
    return send(res, 200, JSON.stringify({ asks: withOwnLinks(readResponses(project, slug).asks) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/approval') {
    const [project, slug] = String(url.searchParams.get('id') || '').split('/');
    const meta = project && slug ? readMeta(project, slug) : null;
    const ver = meta?.versions.find(x => x.v === Number(url.searchParams.get('v'))) || (meta ? latest(meta) : null);
    if (!meta || !ver) return send(res, 404, '{}', 'application/json; charset=utf-8');
    meta.project = project; meta.slug = slug;
    const responses = readResponses(project, slug), sub = latestApproval(responses, ver.v);
    const summary = sub ? summarize(ver.title, ver.v, questionsOf(mainText(project, slug, ver)), sub.answers) : '';
    return send(res, 200, JSON.stringify(approvalData(meta, ver, responses, summary)), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  // 待办的勾选状态（自动检测勾上后，打开着的页面据此刷新）
  if (url.pathname === '/api/todos') {
    const [project, slug] = String(url.searchParams.get('id') || '').split('/'); const meta = project && slug ? readMeta(project, slug) : null;
    if (!meta) return send(res, 404, '{}', 'application/json; charset=utf-8');
    const st = todoProgress(versionTodos(project, slug, latest(meta)), readResponses(project, slug).todos);
    return send(res, 200, JSON.stringify({ v: latest(meta).v, done: Object.fromEntries(st.items.map(x => [x.key, x.done])) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/update') return send(res, 200, JSON.stringify(updateStatus()), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/api/setup') {
    if (!machineAdmin(req)) return send(res, 403, JSON.stringify({ error: t('Open setup on the hosting computer or a trusted Tailscale connection.') }), 'application/json; charset=utf-8');
    // ?plan=tailscale：迁移、换 tailnet 的对话框要的地址和原因（要问一下 Tailscale，只在打开对话框时算）
    return send(res, 200, JSON.stringify({ ...setupStatus(), ...(url.searchParams.get('plan') === 'tailscale' ? { plan: await tailscalePlan() } : {}) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/office-preview') {
    if (req.mydashWhere === 'lan') return send(res, 403, 'Forbidden');
    return send(res, 200, JSON.stringify(await officePreviewStatus()), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/onboarding') {
    const response = (status, body) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    if (!machineAdmin(req)) return response(403, { error: t('Open setup on the hosting computer or a trusted Tailscale connection.') });
    const settings = readConfig().terminalSessions || {};
    const summary = ({ id, agent, project, title }) => ({ id, agent, project, title });
    if (url.searchParams.has('session')) {
      if (!settings.enabled || !settings.send) return response(403, { error: t('Session messaging is turned off.') });
      const id = url.searchParams.get('session');
      const session = await refreshSession(id);
      if (!session) return response(404, { error: t('This session is not available.') });
      return response(200, { session: { ...summary(session), canSend: session.canSend, canConnect: session.canConnect, sendReason: session.sendReason } });
    }
    const status = onboardingStatus({ published: index().some(m => m.slug !== 'welcome') });
    if (url.searchParams.get('help') === '1') {
      return response(200, {
        enabled: settings.enabled === true, send: settings.send === true,
        sessions: settings.enabled && settings.send ? listSessions().filter(session => session.state !== 'ended' || session.canConnect).map(summary) : [],
        message: setupHelpMessage(status),
      });
    }
    return response(200, status);
  }
  if (url.pathname === '/api/https-access') {
    if (!machineAdmin(req)) return send(res, 403, JSON.stringify({ error: t('Only this computer or a trusted Tailscale connection can change HTTPS settings.') }), 'application/json; charset=utf-8');
    httpsAccess.refresh({ force: url.searchParams.get('refresh') === '1' }).catch(() => {});
    return send(res, 200, JSON.stringify({ ...httpsAccess.peek(), tailnet: tailnetSummary(), localUrl: localUrl(), ...networkAddress() }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/webpush') return send(res, 200, JSON.stringify({ publicKey: vapidKeys().publicKey, devices: subscriptions().length, httpsUrl: pushOrigin(req) }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

  if (segs[0] === 'p' && segs.length === 2) {
    const items = index().filter(m => m.project === segs[1]);
    if (!items.length && !listSessions(segs[1]).length) return send(res, 404, notFoundPage(t('Nothing has been published to this project yet.')));
    // 老的「记录」标签：现在是「已处理」档
    if (url.searchParams.get('tab') === 'records') { res.writeHead(302, { Location: `/p/${encodeURIComponent(segs[1])}?view=done`, 'Cache-Control': 'no-store' }); return res.end(); }
    return send(res, 200, projectPage(segs[1], items, { showArchived: url.searchParams.has('archived'), ...parseView(url.searchParams) }));
  }

  if (segs[0] === 'p' && segs.length === 3) {
    const [, project, slug] = segs;
    if (project.startsWith('.') || slug.startsWith('.')) return send(res, 404, notFoundPage());
    const meta = readMeta(project, slug);
    if (!meta || !meta.versions?.length) return send(res, 404, notFoundPage(t('No such item. It may have been deleted.')));
    meta.project = project; meta.slug = slug;
    const vq = Number(url.searchParams.get('v'));
    const exact = url.searchParams.get('exact') === '1';
    const specified = vq && meta.versions.find(x => x.v === vq);
    const publication = url.searchParams.get('publication');
    if ((exact && !specified) || (publication && (!specified || publicationKey(specified) !== publication))) return send(res, 404, notFoundPage(t('The review version is unavailable.')));
    const ver = specified || latest(meta);
    const fileSet = new Set(ver.files.map(f => f.path));
    let rel = url.searchParams.get('f');
    if (exact && !fileSet.has(rel)) return send(res, 404, notFoundPage(t('The review version is unavailable.')));
    if (!rel || !fileSet.has(rel)) rel = ver.main;
    // ?diff=N without ?f=: open the first file that changed between the two versions (docs/design/round-2.md 5.5)
    const diffFrom = !url.searchParams.get('f') ? meta.versions.find(x => x.v === Number(url.searchParams.get('diff'))) : null;
    if (diffFrom && diffFrom.v !== ver.v) {
      const [older, newer] = diffFrom.v < ver.v ? [diffFrom, ver] : [ver, diffFrom];
      // the same comparable set as the version popover: table, sheet, image and PDF files compare in the review workflow, so a bare ?diff=N goes there
      const first = firstChangedFile(older, newer, f => fileSet.has(f) && (DIFFABLE.has(kindOf(f)) || REVIEW_COMPARE.has(kindOf(f))));
      if (first && REVIEW_COMPARE.has(kindOf(first))) {
        const to = `/workflow/${encodeURIComponent(project)}/compare?${new URLSearchParams({ slug, file: first, v: newer.v, base: older.v })}`;
        res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); return res.end();
      }
      rel = first || rel;
    }
    const images = ver.files.filter(f => f.kind === 'image');
    const gallery = !url.searchParams.get('f') && images.length > 1 && images.length === ver.files.length;
    const fileEntry = ver.files.find(f => f.path === rel);
    const mode = url.searchParams.get('mode') === 'text' ? 'text' : '';
    let rendered = null;
    if (!gallery) {
      const versionDir = path.join(DATA_DIR, project, slug, `v${ver.v}`);
      const abs = safeJoin(versionDir, rel);
      if (!abs) return send(res, 404, notFoundPage());
      const previewAbs = /\.pdf$/i.test(fileEntry?.preview || '') ? safeJoin(versionDir, fileEntry.preview) : null;
      try { rendered = await renderFile({ abs, rel, project, slug, v: ver.v, fileSet, preview: fileEntry?.preview, previewAbs, pages: fileEntry?.pages, mode, todo: rel !== ver.main ? '' : ver.category === 'todo' ? 'all' : 'blocks', checks: checksAllowed(ver) }); }
      catch (e) { return send(res, 404, notFoundPage(t('The file is missing: {msg}', { msg: e.message }))); }
    }
    // ?diff=<旧版本号>：和那个版本对比（同一个文件）
    let diff = null;
    const dv = Number(url.searchParams.get('diff'));
    const fromVer = dv ? meta.versions.find(x => x.v === dv) : null;
    if (fromVer && fromVer.v !== ver.v && DIFFABLE.has(kindOf(rel))) {
      const read = v => { const abs = safeJoin(path.join(DATA_DIR, project, slug, `v${v}`), rel); try { const b = fs.readFileSync(abs); return b.length > 2 * 1024 * 1024 ? null : b.toString('utf8'); } catch { return ''; } };
      const oldT = read(fromVer.v), newT = read(ver.v);
      diff = oldT == null || newT == null ? { html: `<p class="diff-big">${t('This file is too large to compare.')}</p>`, added: 0, removed: 0, limited: true } : renderDiff(oldT, newT, { fromV: fromVer.v, toV: ver.v });
      Object.assign(diff, { fromV: fromVer.v, toV: ver.v });
    }
    if (versionTodos(project, slug, latest(meta)).some(x => x.check)) checkSoon(`${project}/${slug}`);
    const responses = readResponses(project, slug);
    const mdText = rendered?.needs?.approval ? mainText(project, slug, ver) : '';
    const sub = mdText ? latestApproval(responses, ver.v) : null;
    const approvalSummary = sub ? summarize(ver.title, ver.v, questionsOf(mdText), sub.answers) : '';
    const todos = rendered?.needs?.todo && rel === ver.main && !diff ? todoProgress(versionTodos(project, slug, ver), responses.todos) : null;
    const conversation = readConfig().terminalSessions?.enabled ? articleConversation(meta, ver, true) : null;
    return send(res, 200, itemPage(meta, ver, rel, rendered, gallery, { fileEntry, mode, responses: { ...responses, comments: commentsOf(project, slug) }, approvalSummary, mdText, diff, diffable: DIFFABLE.has(kindOf(rel)), todos, conversationScope: conversation?.scope, conversationReason:conversation?.reason, articleSessions: conversation ? conversation.sessions.map(s => ({ ...s, canSend: s.canSend && req.mydashWhere !== 'lan', canConnect: s.canConnect && req.mydashWhere !== 'lan', connection: req.mydashWhere === 'lan' ? null : s.connection, sendReason: req.mydashWhere === 'lan' ? 'lan' : s.sendReason })) : null }));
  }

  return send(res, 404, notFoundPage());
}

// 页面语言：这台设备选过的（cookie mydash_lang，设置页和顶栏的切换按钮写的；/i18n.js?l= 也算），没选过就用安装时的
const reqLang = req => (/[?&]l=(zh|en)\b/.exec(req.url || '') || /(?:^|;\s*)mydash_lang=(zh|en)\b/.exec(req.headers.cookie || '') || [])[1] || defaultLang();
const wrap = fn => (req, res) => {
  inRequest(() => withLanRequest(req, () => withLang(reqLang(req), () => fn(req, res)))).catch(e => {
    console.error(new Date().toISOString(), req.url, e);
    if (!res.headersSent) send(res, 500, 'Server error: ' + e.message, 'text/plain; charset=utf-8');
    else res.end();
  });
};
// 每个 地址:端口 一个监听。本机的两个是必需的，失败就退出（让 launchd / systemd 重启）；
// 局域网的失败只记一次日志，服务照常运行，30 秒后再试
const listeners = new Map(); const reported = new Set();
function open(handler, addr, port, required) {
  const key = `${addr}|${port}`; if (listeners.has(key)) return;
  const srv = http.createServer(wrap(handler)); srv.keepAliveTimeout = 65000; srv.maxHeadersCount = MAX_HEADERS;
  srv.on('error', e => {
    listeners.delete(key);
    if (required) { console.error(new Date().toISOString(), `cannot listen on ${addr}:${port}: ${e.code}`); process.exit(1); }
    if (!reported.has(key)) { reported.add(key); console.error(new Date().toISOString(), `LAN: cannot listen on ${addr}:${port} (${e.code}); will retry`); }
  });
  srv.on('listening', () => reported.delete(key));
  srv.listen(port, addr); listeners.set(key, srv);
}
const hasContent = CONTENT_PORT && CONTENT_PORT !== PORT;
// 跟着网络变化：换了 WiFi 或路由器重新分配地址时，补上新地址、关掉没了的
function syncLan() {
  const configured = readConfig().lan === true;
  if (LAN && !configured) closeLanResponses();
  LAN = configured;
  const want = new Set(LAN ? lanAddresses() : []);
  for (const [key, srv] of listeners) { const addr = key.split('|')[0]; if (addr !== HOST && !want.has(addr)) { srv.closeAllConnections(); srv.close(); listeners.delete(key); } }
  for (const a of want) { open(handle, a, PORT, false); if (hasContent) open(handleContent, a, CONTENT_PORT, false); }
}
open(handle, HOST, PORT, true);
if (hasContent) open(handleContent, HOST, CONTENT_PORT, true);
let publicShareServer=null,publicSharePort=null;
const shareNotified=new Set();
let publicSharingSync=Promise.resolve();
function syncPublicSharing(){
  const next=publicSharingSync.then(syncPublicSharingNow);
  publicSharingSync=next.catch(()=>{});
  return next;
}
async function syncPublicSharingNow(){
  const sharing=readConfig().sharing||{},enabled=sharing.enabled===true||sharing.cleanupPending===true,port=shareLocalPort();
  if(publicShareServer&&(!enabled||port!==publicSharePort)){
    const srv=publicShareServer;publicShareServer=null;publicSharePort=null;
    srv.closeAllConnections();await new Promise(r=>srv.close(r));
  }
  if(!enabled||publicShareServer)return;
  const srv=http.createServer(createShareHandler({onComment:async(r,c)=>{
    if(shareNotified.has(c.id))return;shareNotified.add(c.id);if(shareNotified.size>1000)shareNotified.delete(shareNotified.values().next().value);
    broadcast('share-feedback',{project:r.project,slug:r.slug});
    await sendPush(externalCommentMessage(r)).catch(()=>{});
  }}));
  srv.keepAliveTimeout=5000;srv.headersTimeout=10000;srv.requestTimeout=15000;
  await new Promise((resolve,reject)=>{srv.once('error',reject);srv.listen(port,'127.0.0.1',resolve);});
  publicShareServer=srv;publicSharePort=port;
}
syncPublicSharing().catch(e=>console.error(new Date().toISOString(),'share listener unavailable',e.code||'ERROR'));
const sweepPackages = () => maintainPackageCopies().catch(error => console.error('Package snapshot cleanup:', error.code || 'ERROR'));
sweepPackages();
setInterval(sweepPackages, 3600_000).unref();
syncLan();
setInterval(syncLan, 30_000).unref();
// 「回复完了」通知：agent 的状态文件一变就看有没有等着的登记（500 ms 防抖），另有 30 秒定时器作保底
const replyAgentsDir = path.join(HOME, 'state', 'agents');
let replyTimer = null;
const runReplyCheck = () => {
  replyTimer = null;
  if (!hasWatches()) return;
  Promise.resolve(checkReplies({ notify: sendPush })).catch(e => console.log(new Date().toISOString(), 'reply notify:', e.message));
};
const scheduleReplyCheck = () => {
  clearTimeout(replyTimer);
  replyTimer = setTimeout(runReplyCheck, 500);
  replyTimer.unref?.();
};
try { fs.mkdirSync(replyAgentsDir, { recursive: true }); } catch {}
try {
  const replyWatcher = fs.watch(replyAgentsDir, (_event, filename) => {
    if (filename && !String(filename).endsWith('.json')) return;
    scheduleReplyCheck();
  });
  replyWatcher.on('error', e => console.log(new Date().toISOString(), 'reply watch:', e.code || e.message));
} catch (e) { console.log(new Date().toISOString(), 'reply watch unavailable:', e.code || e.message); }
setInterval(() => { if (hasWatches()) scheduleReplyCheck(); }, 30_000).unref();
setInterval(() => {
  const active = new Set(accessDevices().authorized.map(x => x.id));
  for (const id of lanResponses.keys()) if (!active.has(id)) closeLanResponses(id);
}, 10_000).unref();
console.log(`${new Date().toISOString()} ${BRAND_NAME} started http://${HOST}:${PORT}  content :${CONTENT_PORT}  data ${DATA_DIR}  url ${baseUrl()}${LAN ? '  lan ' + lanUrls(PORT).join(' ') : ''}`);
// Tailscale：这台电脑的 Tailscale 连上后（或早先的独立设备登录批准后），每分钟检查一次转发、名字和 HTTPS。
// 每次现读配置：安装程序换了访问方式或端口，这个（马上要被重启的）进程就不再动转发
let tailnetState = null;
// 给设置页、首页卡片看的：tailnet 连没连上、HTTPS 有没有开（off：tailnet 没开证书；busy：HTTPS 端口都被别的服务占着）
function tailnetSummary() {
  const c = readConfig();
  if (c.access !== 'tailscale' && c.access !== 'tailscale-node') return null;
  return { access: c.access, state: tailnetState?.state || 'unknown', https: tailnetState?.https || null, name: tailnetState?.fqdn || null };
}
const tailnetWatch = {
  port: PORT, contentPort: CONTENT_PORT, httpsContentPort: HTTPS_CONTENT_PORT, log: tsLog,
  dyn: () => {
    const c = readConfig();
    return { active: c.access === cfg.access && (Boolean(process.env.MYDASH_PORT) || Number(c.port || 4870) === PORT) && contentPort() === CONTENT_PORT,
      tailnet: c.tailnet || null, publicPort: Number(c.publicPort || 80), httpsPort: Number(c.httpsPort || 443),
      tcp: c.access === 'tailscale-node' && Array.isArray(c.nodeTcp) ? c.nodeTcp : [] }; // mydash forward 22 5900
  },
  onName: useNodeName,
  onTailnet: pin => updateConfig(c => ({ ...c, tailnet: pin })),
  onHttpsPort: p => { updateConfig(c => ({ ...c, httpsPort: p })); refreshHosts(); },
  // tailnet 开了 HTTPS、两个 HTTPS 转发都在：记下 HTTPS 网址，验证通过后自动地址换成它；证书没了就清掉
  onHttps: url => { if ((readConfig().httpsUrl || '') !== url) { updateConfig(c => { const n = { ...c, httpsUrl: url }; if (!url) delete n.httpsUrl; return n; }); tsLog(url ? `https: ${url}` : 'https: off'); } checkHttps(); },
  onState: s => {
    tailnetState = { ...s, at: new Date().toISOString() };
    // Tailscale 没回话、转发读不到：不知道换没换回来，拒绝还是接受都照旧
    const away = ['unreachable', 'unreadable'].includes(s.state) ? tailnetAway : s.state === 'other-tailnet' || s.state === 'unpinned';
    if (away !== tailnetAway) { tailnetAway = away; refreshHosts(); tsLog(away ? 'tailnet names refused until FolioPier AI is set up for this tailnet' : 'tailnet names accepted again'); }
  },
};
setTailnetInfo(tailnetSummary);
if (cfg.access === 'tailscale-node') watchNode(tailnetWatch);
else if (cfg.access === 'tailscale') watchSystem(tailnetWatch);


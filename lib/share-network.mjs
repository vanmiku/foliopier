import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readConfig, updateConfig, INSTALL_ID } from './store.mjs';
import { systemCli, nodeTarget, sameTailnet } from './tailscale.mjs';
import { findPdfBrowser } from './share-pdf.mjs';
import { revokeAllShares } from './shares.mjs';
const exec = promisify(execFile);
const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
let cached=null, cachedAt=0, changing=false;
const loginLinkLifetime = 10 * 60_000;
const settings=()=>readConfig().sharing||{};
export function shareLocalPort() { const c=readConfig();return Number(c.sharing?.localPort||Number(process.env.MYDASH_PORT||c.port||4870)+3); }
function target() {
  const c=readConfig();
  // Persisted routes belong to this node, even while its daemon is unavailable.
  if((c.sharing?.target||c.access)==='tailscale-node'){
    const tg=nodeTarget();return fs.existsSync(tg.cli)?{...tg,kind:'tailscale-node'}:null;
  }
  const cli=systemCli();return cli?{cli,kind:'tailscale'}:null;
}
function authorizationUrl(text) {
  for (const raw of String(text || '').match(/https:\/\/[^\s<>"']+/g) || []) {
    try {
      const url = new URL(raw);
      if (['login.tailscale.com', 'console.tailscale.com'].includes(url.host)
        && !url.username && !url.password && url.pathname !== '/') return url.href;
    } catch {}
  }
  return '';
}
const setupError = (code, authUrl = '') => Object.assign(new Error('Sharing setup needs attention.'), { code, authUrl });
async function command(tg, args, { authorize = false } = {}) {
  let result;
  try {
    const operation = exec(tg.cli, [...(tg.socket ? [`--socket=${tg.socket}`] : []), ...args], {
      timeout: 12000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, TAILSCALE_BE_CLI: '1' },
    });
    if (authorize) {
      // Tailscale prints the URL before waiting for the user. Let the browser
      // handle that step and start a fresh command after approval.
      for (const stream of [operation.child.stdout, operation.child.stderr]) {
        let partial = '';
        stream.on('data', chunk => {
          const lines = (partial + chunk).split('\n');
          partial = lines.pop().slice(-4096);
          if (authorizationUrl(lines.join('\n'))) operation.child.kill();
        });
      }
    }
    result = await operation;
  } catch (error) {
    const output = [error.stdout, error.stderr].filter(Boolean).join('\n');
    const authUrl = authorize ? authorizationUrl(output) : '';
    if (authUrl) throw setupError('AUTHORIZATION_REQUIRED', authUrl);
    const detail = output || error.message;
    if (/HTTPS must be enabled|HTTPS cert(?:ificates| provisioning).*not enabled/i.test(detail)) throw setupError('TAILSCALE_HTTPS_REQUIRED');
    if (/funnel.*node attribute not set|not allowed for funnel|funnel is disabled/i.test(detail)) throw setupError('TAILSCALE_FUNNEL_POLICY');
    if (/not supported|unsupported|unknown flag|unknown subcommand/i.test(detail)) throw setupError('TAILSCALE_UNSUPPORTED');
    if (/permission|access denied|not permitted|operator/i.test(detail)) throw setupError('TAILSCALE_PERMISSION');
    if (/failed to connect|could not connect|daemon.*not running/i.test(detail)) throw setupError('TAILSCALE_OFFLINE');
    throw setupError('TAILSCALE_COMMAND_FAILED');
  }
  const authUrl = authorize ? authorizationUrl(`${result.stdout}\n${result.stderr}`) : '';
  if (authUrl) throw setupError('AUTHORIZATION_REQUIRED', authUrl);
  return result.stdout;
}
async function jsonCommand(tg, args) {
  const output = await command(tg, args);
  try {
    const value = JSON.parse(output);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw setupError('TAILSCALE_COMMAND_FAILED');
}
const portOf=host=>Number(host.split(':').pop());
export function ownedShareRoute(config,port,localPort,host) {
  const entries=Object.entries(config.Web||{}).filter(([host])=>portOf(host)===port);
  return entries.length===1&&(!host || entries[0][0]===host)&&Object.keys(entries[0][1]?.Handlers||{}).length===1
    &&entries[0][1].Handlers['/']?.Proxy===`http://127.0.0.1:${localPort}`;
}
function portInUse(config, port) {
  const hasPort = routes => routes?.TCP?.[port] || Object.keys(routes?.Web || {}).some(h => portOf(h) === port);
  return hasPort(config) || Object.values(config.Foreground || {}).some(hasPort);
}
export function chooseSharePort(config, preferred) {
  return [...new Set([preferred, 8443, 10000])].find(port =>
    [8443, 10000].includes(port) && !portInUse(config, port)) ?? null;
}
function recordedHost(s) {
  if (s.routeOwner !== INSTALL_ID || ![8443, 10000].includes(s.publicPort)) return '';
  const url = /^https:\/\/([a-z\d.-]+\.ts\.net):(8443|10000)$/i.exec(s.publicUrl || '');
  return url && Number(url[2]) === s.publicPort ? `${url[1]}:${url[2]}` : '';
}
// 分享开在这台设备以前的名字上（设备改了名，或者从独立设备搬到了这台电脑的 Tailscale）：旧名字已经不指向这里。
// 只认这一套装的、记得清清楚楚的入口（recordedHost），别人的或者记乱了的不算
function movedFrom(s, domain) {
  const recorded = recordedHost(s).replace(/:\d+$/, '').toLowerCase();
  return s.enabled === true && recorded && domain && recorded !== domain.toLowerCase() ? recorded : '';
}
// 换名字只在原来那个 tailnet 里换：有安装时定下的 tailnet 就对它，没有就对旧名字的 tailnet 后缀
function moveAllowed(from, domain, st, pin = readConfig().tailnet) {
  if (pin) return sameTailnet(pin, st);
  const suffix = h => String(h).toLowerCase().split('.').slice(1).join('.');
  return Boolean(suffix(from)) && suffix(from) === suffix(domain);
}
async function listenerReady(localPort) {
  try {
    const r = await fetch(`http://127.0.0.1:${localPort}/healthz`, {signal:AbortSignal.timeout(2000)});
    return r.ok && r.headers.get('x-mydash-share-id') === INSTALL_ID;
  } catch { return false; }
}
export async function shareNetworkStatus({refresh=false}={}) {
  if(!refresh&&cached&&Date.now()-cachedAt<5000)return cached;
  const s=settings(),tg=target();
  let status = null, config = {}, probeError = '';
  if (tg) {
    try {
      status = await jsonCommand(tg, ['status', '--json']);
      if (status?.BackendState === 'Running') config = await jsonCommand(tg, ['funnel', 'status', '--json']);
    } catch (error) { probeError = error.code || 'TAILSCALE_COMMAND_FAILED'; }
  }
  const domain=String(status?.Self?.DNSName||'').replace(/\.$/,'');
  const host = recordedHost(s);
  const owned=Boolean(host && host===`${domain}:${s.publicPort}` && ownedShareRoute(config,s.publicPort,shareLocalPort(),host));
  const funnel=owned&&config.AllowFunnel?.[host]===true;
  const localReady=s.enabled===true && await listenerReady(shareLocalPort());
  const loggedIn = status?.BackendState === 'Running';
  const healthy = s.enabled && funnel && localReady;
  const needsDeviceApproval = status?.BackendState === 'NeedsMachineAuth';
  const loginLinkAge = Date.now() - s.authUrlAt;
  const cachedLogin = s.errorCode === 'TAILSCALE_LOGIN' && loginLinkAge >= 0 && loginLinkAge < loginLinkLifetime
    ? authorizationUrl(s.authUrl) : '';
  const authUrl = !loggedIn && status ? cachedLogin || authorizationUrl(status.AuthURL)
    : s.errorCode === 'AUTHORIZATION_REQUIRED' ? authorizationUrl(s.authUrl) : '';
  // 换了名字：现在的 tailnet 对不上就说对不上（每次现查，不用记下的），对得上就提示换名字；
  // 上次换名字失败留下的具体原因（权限、端口……）排在「换名字」前面，不然用户只会一遍遍重试
  const from = loggedIn ? movedFrom(s, domain) : '';
  const moveCode = from ? (moveAllowed(from, domain, status) ? 'SHARE_HOST_CHANGED' : 'SHARE_OTHER_TAILNET') : '';
  const stored = ['TAILSCALE_LOGIN', 'TAILSCALE_OFFLINE', 'TAILSCALE_MISSING', 'SHARE_OTHER_TAILNET'].includes(s.errorCode) ? '' : s.errorCode || '';
  const errorCode = healthy ? '' : !tg ? 'TAILSCALE_MISSING' : probeError
    || (!loggedIn ? (needsDeviceApproval ? 'TAILSCALE_DEVICE_APPROVAL' : status?.BackendState === 'Stopped' && !authUrl ? 'TAILSCALE_OFFLINE' : 'TAILSCALE_LOGIN')
      : (moveCode === 'SHARE_OTHER_TAILNET' ? moveCode : '') || (stored !== 'SHARE_ROUTE_MISSING' ? stored : '') || moveCode || stored
        || (s.enabled ? 'SHARE_ROUTE_MISSING' : ''));
  const phase = healthy ? 'configured' : !tg ? 'not-installed' : authUrl && loggedIn ? 'authorization'
    : !loggedIn && status && (authUrl || status.BackendState !== 'Stopped') ? 'login' : errorCode ? 'error' : 'off';
  const c = readConfig();
  cached={enabled:s.enabled===true,cleanupPending:s.cleanupPending===true,phase,publicUrl:s.publicUrl||'',localPort:shareLocalPort(),publicPort:s.publicPort||null,target:tg?.kind||s.target||(c.access==='tailscale-node'?'tailscale-node':null),pdfReady:Boolean(findPdfBrowser()),
    checks:{installed:Boolean(tg),loggedIn,https:Boolean(status?.CertDomains?.length),configured:owned,funnel,localReady},
    authUrl,errorCode,canConnect:status?.BackendState==='NeedsLogin'||(status?.BackendState==='Stopped'&&!authUrl),
    canRefreshLogin:status?.BackendState==='NeedsLogin' && Boolean(authUrl || (s.errorCode==='TAILSCALE_LOGIN' && s.authUrl)),
    diagnostics:{version,platform:process.platform,clientVersion:String(status?.Version || '').match(/^\d+\.\d+\.\d+/)?.[0] || ''},
    externalVerified:Boolean(healthy&&s.externalVerifiedAt),externalVerifiedAt:healthy?s.externalVerifiedAt||null:null};
  cachedAt=Date.now();return cached;
}
export async function configureSharing(action,{ensureListener=async()=>{}}={}) {
  if(changing)throw Object.assign(setupError('SHARING_SETUP_BUSY'),{status:409});
  changing=true;
  let previous, listenerStaged = false, attemptedRoute = null;
  try{
    if(action==='check')return await shareNetworkStatus({refresh:true});
    if (action === 'connect' || action === 'refresh-login') {
      const tg = target();
      if (!tg) throw setupError('TAILSCALE_MISSING');
      const status = await jsonCommand(tg, ['status', '--json']);
      const refresh = action === 'refresh-login';
      if (refresh ? status.BackendState === 'NeedsLogin'
        : ['Stopped', 'NeedsLogin'].includes(status.BackendState) && !authorizationUrl(status.AuthURL)) {
        try {
          // Bare up reconnects the saved profile or starts the first sign-in.
          // Explicit refresh is only allowed while signed out. Never reset preferences.
          await command(tg, refresh ? ['up', '--force-reauth'] : ['up'], { authorize: true });
        } catch (error) {
          if (error.code !== 'AUTHORIZATION_REQUIRED') throw error;
          updateConfig(c => ({ ...c, sharing: { ...c.sharing, errorCode: 'TAILSCALE_LOGIN', authUrl: error.authUrl, authUrlAt: Date.now() } }));
        }
      }
      return await shareNetworkStatus({refresh:true});
    }
    if(action==='disable'){
      const old=settings();updateConfig(c=>({...c,sharing:{...c.sharing,enabled:false,epoch:crypto.randomBytes(16).toString('hex'),revocationPending:true,cleanupPending:c.sharing?.routeOwner===INSTALL_ID,externalVerifiedAt:null}}));
      await ensureListener();
      // Closing public access takes priority even if stored feedback is corrupt.
      let revocationError;
      try{await revokeAllShares();}catch(e){revocationError=e;}
      await stopOwnedRoute(old);
      updateConfig(c=>({...c,sharing:{...c.sharing,cleanupPending:false,routeOwner:null,authUrl:'',revocationPending:Boolean(revocationError),errorCode:revocationError?'SHARE_STATE_UNAVAILABLE':''}}));
      await ensureListener();
      if(revocationError)throw Object.assign(new Error('Share revocation needs attention.'),{code:'SHARE_STATE_UNAVAILABLE'});
      return await shareNetworkStatus({refresh:true});
    }
    if(action!=='enable')throw Object.assign(new Error('Invalid sharing action.'),{status:400});
    previous = settings();
    if(settings().revocationPending){await revokeAllShares();updateConfig(c=>({...c,sharing:{...c.sharing,revocationPending:false}}));}
    if (!previous.enabled && previous.cleanupPending) {
      await stopOwnedRoute(previous);
      updateConfig(c => ({ ...c, sharing: { ...c.sharing, cleanupPending: false, routeOwner: null } }));
    }
    previous = settings();
    const tg=target();if(!tg)throw Object.assign(new Error('Tailscale is not installed.'),{code:'TAILSCALE_MISSING'});
    const st=await jsonCommand(tg,['status','--json']);
    if(st.BackendState!=='Running')throw setupError(st.BackendState === 'Stopped' ? 'TAILSCALE_OFFLINE' : 'TAILSCALE_LOGIN', authorizationUrl(st.AuthURL));
    const domain=String(st.Self?.DNSName||'').replace(/\.$/,'');
    if(st.CurrentTailnet?.MagicDNSEnabled === false || !/^[a-z\d.-]+\.ts\.net$/i.test(domain))throw setupError('MAGICDNS_REQUIRED');
    const localPort=shareLocalPort();if(!Number.isInteger(localPort)||localPort<1024||localPort>65535)throw new Error('Invalid share port.');
    const config=await jsonCommand(tg,['funnel','status','--json']);
    const host = recordedHost(previous);
    if (previous.enabled && host === `${domain}:${previous.publicPort}`
      && ownedShareRoute(config, previous.publicPort, localPort, host) && config.AllowFunnel?.[host] === true) {
      await ensureListener();
      if (!await listenerReady(localPort)) throw setupError('SHARE_LISTENER_UNAVAILABLE');
      if (previous.cleanupPending) updateConfig(c => ({...c,sharing:{...c.sharing,cleanupPending:false}}));
      return await shareNetworkStatus({refresh:true});
    }
    // Under the old name, links sent before already lead nowhere: set sharing up again under this name.
    // The shares stay; their links change. Only in the tailnet chosen at install, never in another account's.
    const moved = movedFrom(previous, domain);
    if (moved && !moveAllowed(moved, domain, st)) throw setupError('SHARE_OTHER_TAILNET');
    // Repair an existing share in place so that published links keep their port.
    if (previous.enabled && !moved && host !== `${domain}:${previous.publicPort}`) throw setupError('SHARE_ROUTE_MISSING');
    const publicPort = previous.enabled && !moved
      ? (portInUse(config, previous.publicPort) ? null : previous.publicPort)
      : chooseSharePort(config, previous.publicPort);
    if(!publicPort)throw Object.assign(new Error('Dedicated sharing ports are in use.'),{code:'SHARE_PORT_BUSY'});
    const publicUrl=`https://${domain}:${publicPort}`;
    // Start the private reader before recording ownership or touching Tailscale.
    updateConfig(c=>({...c,sharing:{...c.sharing,localPort,cleanupPending:true}}));
    listenerStaged = true;
    try { await ensureListener(); }
    catch (error) { throw error.code === 'EADDRINUSE' ? setupError('SHARE_LOCAL_PORT_BUSY') : error; }
    if (!await listenerReady(localPort)) throw setupError('SHARE_LISTENER_UNAVAILABLE');
    const latestConfig = await jsonCommand(tg,['funnel','status','--json']);
    if (portInUse(latestConfig, publicPort)) throw setupError('SHARE_PORT_BUSY');
    // 最后再看一眼：准备的这段时间里 Tailscale 换了账号或者改了名字，就不在别处打开公开入口
    const now = await jsonCommand(tg, ['status', '--json']);
    if (String(now.Self?.DNSName || '').replace(/\.$/, '').toLowerCase() !== domain.toLowerCase()) throw setupError('SHARE_ROUTE_MISSING');
    if (moved && !moveAllowed(moved, domain, now)) throw setupError('SHARE_OTHER_TAILNET');
    // 换了名字，以前在旧名字上验证过的外网可达不再算数
    const candidate = { ...previous, localPort, publicPort, publicUrl, target:tg.kind, routeOwner:INSTALL_ID, cleanupPending:true,
      ...(publicUrl !== previous.publicUrl ? { externalVerifiedAt: null } : {}) };
    updateConfig(c=>({...c,sharing:candidate}));
    attemptedRoute = candidate;
    await command(tg,['funnel','--bg',`--https=${publicPort}`,`http://127.0.0.1:${localPort}`], { authorize: true });
    const applied = await jsonCommand(tg, ['funnel', 'status', '--json']);
    if (!ownedShareRoute(applied, publicPort, localPort, `${domain}:${publicPort}`) || applied.AllowFunnel?.[`${domain}:${publicPort}`] !== true) {
      throw setupError('SHARE_ROUTE_MISSING');
    }
    updateConfig(c=>({...c,sharing:{...c.sharing,enabled:true,cleanupPending:false,errorCode:'',authUrl:'',authUrlAt:null,externalVerifiedAt:null}}));
    return await shareNetworkStatus({refresh:true});
  }catch(e){
    if(previous) {
      let restore = previous;
      if (attemptedRoute) {
        try { await stopOwnedRoute(attemptedRoute); }
        catch { restore = attemptedRoute; }
      }
      const error = {cleanupPending:restore.cleanupPending===true,errorCode:e.code||'SETUP_FAILED',authUrl:e.authUrl||'',authUrlAt:e.authUrl ? Date.now() : null};
      updateConfig(c=>({...c,sharing:{...restore,...error}}));
      if (listenerStaged) await ensureListener().catch(() => {});
    }
    if(action==='disable')updateConfig(c=>({...c,sharing:{...c.sharing,enabled:false,errorCode:e.code||'FUNNEL_CLEANUP_FAILED'}}));
    cached=null;throw e;
  }finally{changing=false;}
}
async function stopOwnedRoute(old) {
  if(old.routeOwner!==INSTALL_ID)return;
  const host = recordedHost(old);
  if (!host) throw setupError('FUNNEL_CLEANUP_FAILED');
  const tg=target();if(!tg)throw Object.assign(new Error('Cannot verify Funnel cleanup.'),{code:'FUNNEL_CLEANUP_FAILED'});
  const config=await jsonCommand(tg,['funnel','status','--json']);
  if(config.AllowFunnel?.[host]!==true)return;
  if(ownedShareRoute(config,old.publicPort,old.localPort,host))await command(tg,['funnel',`--https=${old.publicPort}`,'--set-path=/','off']); // only the share's own path: another service may have paths on this port
  else if(Object.values(config.Web?.[host]?.Handlers||{}).some(h=>h.Proxy===`http://127.0.0.1:${old.localPort}`))throw setupError('FUNNEL_CLEANUP_FAILED');
}

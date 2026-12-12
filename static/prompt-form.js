// 终端里的提问：答题表单的提交逻辑。提问页（/prompts/<id>）和首页、/needs 上的原地表单共用（第 5.2 节）。
// mountPromptForm(root, data, { onSettled })
//   · 只在 root 里找题目（.pr-q）和按钮（.pr-acts [data-act]），一页上可以有好几份；
//   · 出错写进 root 里的 [data-pr-status]，没有这个元素（提问页）就弹提示；原生 Codex 的连接问题写进连接提示；选过的不清掉；
//   · 排队（202）、不确定（423）、已在别处处理（409）时，先在原地说明，再调用 onSettled(state)；答完也调用它。
//     state：'answered' | 'released' | 'handled' | 'queued' | 'uncertain' | 'reload' | 'changed'。提问页传入的就是 location.reload。
// 接口和检查全在服务端（POST /api/prompts/:id/answer|reconnect|release），这里不加任何新的放行。
(() => {
  // 译文由 /i18n.js 注入（window.__T），规则和 app.js 一样：'a|b' 单复数，'@@xx' 上下文
  const T = (key, vars) => {
    let s = (window.__T && window.__T[key]) || key;
    if (s.includes('@@')) s = s.slice(0, s.indexOf('@@'));
    if (s.includes('|')) { const [one, other] = s.split('|'); s = vars && Number(vars.n) === 1 ? one : other; }
    return vars ? s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all)) : s;
  };
  const $ = (s, el) => el.querySelector(s);
  const $$ = (s, el) => [...el.querySelectorAll(s)];
  const toast = msg => {
    if (window.mydashToast) return window.mydashToast(msg);
    const t = document.querySelector('.toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2400);
  };
  const mounted = new WeakSet();

  function mountPromptForm(root, data, { onSettled = () => location.reload() } = {}) {
    if (!root || !data || mounted.has(root)) return;
    mounted.add(root);
    const status = $('[data-pr-status]', root);
    const say = msg => { if (status) { status.textContent = msg; status.hidden = false; } else toast(msg); };
    const quiet = () => { if (status) { status.hidden = true; status.textContent = ''; } };
    const settle = (state, ms) => ms ? setTimeout(() => onSettled(state), ms) : onSettled(state);
    // 原地表单是 <form>（单选题按表单分组）：回车不提交、不跳页
    if (root.tagName === 'FORM') root.addEventListener('submit', e => e.preventDefault());
    // 没答的题：题目下面、选项上面写一行错误（和审批单同一个位置），改了就收起
    const unmark = q => { q.classList.remove('ap-missing'); $(':scope > .ap-field-error', q)?.setAttribute('hidden', ''); };
    const mark = q => {
      q.classList.add('ap-missing');
      let error = $(':scope > .ap-field-error', q);
      if (!error) { error = document.createElement('p'); error.className = 'ap-field-error'; error.textContent = T('Check this answer before submitting.'); q.insertBefore(error, $(':scope > .ap-body', q)); }
      error.hidden = false;
    };
    for (const q of $$('.pr-q', root)) q.addEventListener('change', () => unmark(q));
    // 在「其他」里打字就自动选上「其他」
    for (const ot of $$('.pr-q .ap-other-text', root)) ot.addEventListener('input', () => { const box = ot.closest('.ap-opt')?.querySelector('input[value="__other__"]'); if (box && ot.value) box.checked = true; unmark(ot.closest('.pr-q')); });
    const showConnection = (message, reason) => {
      const el = $('#pr-connection, [data-pr-connection]', root); if (el) { el.textContent = message; el.hidden = false; }
      const settings = $('[data-pr-web-first]', root); if (settings) settings.hidden = reason !== 'app_ipc_offline';
    };
    const go = async (path, body, okMsg, done = 'answered') => {
      const active = $$('.pr-acts button:not(:disabled)', root);
      for (const b of active) b.disabled = true;
      quiet();
      try {
        const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify(body) });
        const result = await r.json().catch(() => ({}));
        if (r.status === 409 && result.status !== 'pending') { say(result.status === 'cancelled' && result.error ? result.error : T('This was already handled elsewhere.')); return settle('handled', 900); }
        if (!r.ok) {
          if (data.native && result.error) showConnection(result.error, result.reason);
          else say((r.status >= 500 || result.uncertain) && result.error ? result.error : T('That did not work. Try again in a moment.'));
          if (result.uncertain) return settle('uncertain', 900);
          for (const b of active) b.disabled = false;
          return;
        }
        if (path.endsWith('/reconnect')) {
          if (result.state === 'answered') { say(T('This was already handled elsewhere.')); return settle('handled', 700); }
          if (data.cliFirst) return settle('reload');
          showConnection(T('Connected to the original Codex question. Your choice has not been submitted.'));
          for (const b of active) b.disabled = false;
          return;
        }
        toast(okMsg); settle(done, 700);
      } catch { say(T('That did not work. Try again in a moment.')); for (const b of active) b.disabled = false; }
    };
    for (const b of $$('.pr-acts [data-act]', root)) b.addEventListener('click', () => {
      const act = b.dataset.act; const base = `/api/prompts/${data.id}`;
      if (act === 'release') return go(`${base}/release`, {}, T('Handed back.'), 'released');
      if (act === 'dismiss') return go(`${base}/cancel`, { reason: 'dismissed' }, T('Dismissed.'), 'handled');
      if (act === 'reconnect') { showConnection(T('Reconnecting to the original Codex session…')); return go(`${base}/reconnect`, {}, ''); }
      if (data.kind === 'question') {
        const answers = {}; let missing = null;
        $$('.pr-q', root).forEach((fs, i) => {
          const picked = $$('input[type=radio]:checked, input[type=checkbox]:checked', fs).map(x => (x.value === '__other__' ? $('.ap-other-text', fs).value.trim() : x.value)).filter(Boolean);
          if (!picked.length) missing = missing || fs;
          answers[data.questions[i]] = fs.dataset.multi === '1' ? picked : picked[0];
        });
        if (missing) { mark(missing); missing.scrollIntoView({ behavior: 'smooth', block: 'center' }); return say(T('Answer every question first.')); }
        return go(`${base}/answer`, { answers }, T('Sent. The agent carries on now.'));
      }
      if (data.kind === 'plan') {
        const fb = $('.pr-feedback', root)?.value.trim() || '';
        if (act === 'revise' && !fb) { $('.pr-feedback', root)?.focus(); return say(T('Say what should change first.')); }
        return go(`${base}/answer`, { approve: act === 'approve', feedback: fb }, T('Sent. The agent carries on now.'));
      }
      return go(`${base}/answer`, { decision: act, message: $('.pr-reason', root)?.value.trim() || '' }, T('Sent. The agent carries on now.'));
    });
    // 终端那边取消了、或者在别的设备上答了
    const onPrompt = e => {
      if (!root.isConnected) return document.removeEventListener('mydash-prompt', onPrompt);
      if (e.detail?.id !== data.id || data.status !== 'pending') return;
      if (data.cliFirst && e.detail.status === 'pending' && $('.pr-q input:checked', root)) return;
      settle('changed');
    };
    document.addEventListener('mydash-prompt', onPrompt);
    // Drawn while a web answer is being sent (data.inFlight): the event that ends the send may come before this page's event
    // stream is connected, and then never. So check the server's state whenever the stream (re)connects and every 2 s, for at
    // most 5 minutes; once the send is over (or the prompt is closed or gone), settle, which reloads the page with the right
    // text and buttons (Dismiss, "did not reach"…).
    if (data.inFlight) {
      let timer = null, tries = 0, busy = false, over = false;
      const stop = () => { clearTimeout(timer); timer = null; document.removeEventListener('mydash-stream-open', onOpen); };
      const check = async () => {
        if (over || busy) return;
        if (!root.isConnected) return stop();
        busy = true;
        let done = false, killer = null;
        // bounded, so a stalled request cannot keep `busy` forever; an AbortController and a timer where AbortSignal.timeout is missing
        let signal;
        if (typeof AbortSignal.timeout === 'function') signal = AbortSignal.timeout(10_000);
        else if (typeof AbortController === 'function') { const ctl = new AbortController(); killer = setTimeout(() => ctl.abort(), 10_000); signal = ctl.signal; }
        try {
          const r = await fetch(`/api/prompts/${data.id}/state`, { cache: 'no-store', signal });
          if (r.status === 404) done = true;
          else if (r.ok) { const s = await r.json(); done = s.status !== 'pending' || !s.inFlight; }
        } catch {}
        clearTimeout(killer);
        busy = false;
        if (done) { over = true; stop(); return settle('changed'); }
        if (++tries < 150) { clearTimeout(timer); timer = setTimeout(check, 2000); } else stop();
      };
      const onOpen = () => { clearTimeout(timer); check(); };
      document.addEventListener('mydash-stream-open', onOpen);
      timer = setTimeout(check, 2000);
    }
  }
  window.mountPromptForm = mountPromptForm;
})();

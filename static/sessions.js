(() => {
  const T =
    window.T ||
    ((key, vars = {}) => {
      const l = window.__LANG || 'en';
      const v = l === 'en' ? key : window.__T?.[key] || key;
      return v.replace(/\{(\w+)\}/g, (_, n) => vars[n] ?? '');
    });
  // the server's registry of agents (names and what each can do), written into every page
  const agents = (() => {
    try {
      return JSON.parse(document.getElementById('agents-data')?.textContent || '{}');
    } catch {
      return {};
    }
  })();
  const newId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('.cm-agent');
    if (!b || document.getElementById('article-session-data')) return;
    b.disabled = true;
    b.dataset.nonce ||= newId();
    saveDraft();
    try {
      const r = await fetch('/api/sessions/comment', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: document.body.dataset.id,
          cid: b.dataset.comment,
          nonce: b.dataset.nonce,
        }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      location.assign(data.url);
    } catch (error) {
      const toast = document.querySelector('.toast');
      if (toast) {
        toast.textContent = error.message;
        toast.classList.add('show');
        setTimeout(() => toast.classList.remove('show'), 6000);
      }
      b.disabled = false;
    }
  });
  if (matchMedia('(max-width: 639px)').matches && document.body.dataset.nav !== 'sessions')
    document.querySelector('.session-section')?.removeAttribute('open');
  const list = document.querySelector('[data-session-list]'),
    chat = document.getElementById('session-chat');
  async function read(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw Error(r.status);
    return r.json();
  }
  const status = document.querySelector('.session-send-status');
  const form = document.getElementById('session-send'),
    text = document.getElementById('session-text'),
    steer = form?.querySelector('[data-codex-steer]');
  let last = '',
    busy = false,
    nonce = null,
    savedText = null,
    savedTurnId = null,
    activeTurn = false,
    wakeAttempted = false;
  const key = chat ? 'mydash.session.draft.' + chat.dataset.sessionId : null;
  function saveDraft() {
    try {
      sessionStorage.setItem(key, JSON.stringify({ text: text.value, nonce, savedText, savedTurnId }));
    } catch {}
  }
  try {
    if (text) {
      const raw = sessionStorage.getItem(key) || '';
      try {
        const d = JSON.parse(raw);
        text.value = typeof d.text === 'string' ? d.text : '';
        nonce = d.nonce || null;
        savedText = d.savedText || null;
        savedTurnId = d.savedTurnId || null;
      } catch {
        text.value = raw;
      }
    }
  } catch {}
  text?.addEventListener('input', () => {
    nonce = null;
    saveDraft();
  });
  async function connect(manual = false) {
    if (!chat || document.hidden || (!manual && wakeAttempted)) return;
    wakeAttempted = true;
    try {
      const r = await fetch('/api/sessions/connect', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: chat.dataset.sessionId, manual }),
      });
      const data = await r.json();
      if (!r.ok && manual) status.textContent = data.error;
    } catch {
      if (manual) status.textContent = T('The session is unavailable. Your draft is kept.');
    }
  }
  document.querySelector('[data-session-connect]')?.addEventListener('click', () => connect(true));
  // the one thing that helps when a message cannot be sent: a link, or a command to copy (lib/send-help.mjs)
  function showFix(help) {
    const box = document.querySelector('[data-session-fix]');
    const key = help?.label ? help.label + (help.copy || help.href) : '';
    if (!box || box.dataset.key === key) return;
    box.dataset.key = key;
    box.hidden = !key;
    box.replaceChildren();
    if (!key) return;
    const act = document.createElement(help.copy ? 'button' : 'a');
    act.className = 'act';
    act.textContent = help.label;
    if (help.copy) {
      const code = document.createElement('code');
      code.textContent = help.copy;
      act.type = 'button';
      act.dataset.sessionCopy = help.copy;
      box.append(code);
    } else act.href = help.href;
    box.append(act);
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-session-copy]');
    if (!b) return;
    status.textContent = (await window.__copyText(b.dataset.sessionCopy)) ? T('Copied') : T('That did not work. Try again in a moment.');
  });
  async function poll() {
    if (document.hidden || busy) return;
    try {
      if (list) {
        const query = new URLSearchParams({ sprite: '1', project: list.dataset.project, agent: list.dataset.agent || '' });
        const data = await read('/api/sessions?' + query);
        if (data.html !== last) {
          // what the user opened and the row the keyboard is on survive the new list
          const open = [...list.querySelectorAll('[data-fold][open]')].map((d) => d.dataset.fold);
          const at = list.contains(document.activeElement) ? document.activeElement : null;
          const href = at?.getAttribute('href'),
            fold = at?.closest('summary')?.parentElement.dataset.fold;
          list.innerHTML = data.html;
          for (const d of list.querySelectorAll('[data-fold]')) if (open.includes(d.dataset.fold)) d.open = true;
          const back = href
            ? [...list.querySelectorAll('a[href]')].find((a) => a.getAttribute('href') === href)
            : fold && list.querySelector(`[data-fold="${fold}"] > summary`);
          back?.focus({ preventScroll: true });
          last = data.html;
        }
      }
      if (chat) {
        const data = await read('/api/sessions/' + encodeURIComponent(chat.dataset.sessionId));
        document.querySelector('[data-session-state]').textContent = data.stateLabel;
        const box = document.getElementById('session-messages');
        if (data.html !== last) {
          const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
          box.innerHTML = data.html;
          last = data.html;
          if (atBottom) form.scrollIntoView({ block: 'end' });
        }
        window.mydashRenderDeliveries(
          document.querySelector('.session-deliveries'),
          data.session.deliveries,
          data.session.transport,
          chat.dataset.sessionId
        );
        const hint = document.querySelector('[data-session-send-hint]');
        const connecting = ['opening', 'connecting'].includes(data.session.connection?.state);
        hint.textContent = data.session.canSend
          ? data.session.transport === 'codex-app'
            ? data.session.connectionSource === 'daemon'
              ? T('Connected to the original Codex session')
              : data.session.connectionSource === 'queue'
                ? T('Codex message queue available')
                : T('Connected to Codex App')
            : data.session.transport === 'claude-remote'
              ? T('Connected to Claude Remote Control')
              : ['antigravity-rpc', 'opencode-api'].includes(data.session.transport)
                ? T('Connected to {agent}', { agent: agents[data.session.agent]?.name || '' })
                : T('Connected to the original tmux session')
          : data.session.canConnect
            ? connecting
              ? T('Connecting to Codex App…')
              : data.session.connection?.reason === 'app_login_required'
                ? T('Sign in to the Mac hosting FolioPier AI to wake Codex App. Your queued message is kept.')
                : data.session.sendReason === 'app_ipc_offline'
                  ? T(
                      'FolioPier AI cannot connect to Codex on this Mac. Your draft and queued messages are kept. You can continue in the desktop app.'
                    )
                  : data.session.connection?.state === 'failed'
                    ? T(
                        'Automatic connection did not finish. Retry connection; your draft and queued messages are kept.'
                      )
                    : T(
                        'FolioPier AI can open this original conversation on the hosting Mac without sending a message.'
                      )
            : data.help?.text || T('Sending is unavailable. Check the connection or messaging settings.');
        showFix(data.help);
        const writable = data.session.canSend || data.session.canConnect;
        const channels = agents[data.session.agent]?.caps?.send || [];
        activeTurn = data.session.canSend && ['codex-app', 'opencode-api'].some((channel) => channels.includes(channel)) &&
          ['busy', 'needs_input'].includes(data.session.state);
        window.mydashSendTiming(form, activeTurn && channels.includes('codex-app'), data.session.steerTurnId, busy);
        text.disabled = !writable;
        // no box to type into when nothing can be sent; a draft, or an agent that is only busy, keeps it
        form.querySelector('[data-session-compose]').hidden = Boolean(data.help) && !data.help.passing && !text.value.trim();
        form.querySelector('[type=submit]').disabled = !writable;
        form.querySelector('[type=submit]').textContent =
          !data.session.canSend && data.session.canConnect
            ? T('Connect and send')
            : activeTurn
              ? T('Send after this turn')
              : T('Send');
        const retry = document.querySelector('[data-session-connect]');
        retry.hidden = !data.session.canConnect || data.session.canSend || connecting;
        if (data.session.canConnect && !data.session.canSend) connect();
      }
    } catch {
      if (status) status.textContent = T('The session is unavailable. Your draft is kept.');
    }
  }
  if (document.getElementById('cm-data'))
    setInterval(async () => {
      if (document.hidden || !document.querySelector('.cm-item a[href^="/sessions/"]')) return;
      try {
        const data = await read(
          '/api/session-comment-replies?id=' + encodeURIComponent(document.body.dataset.id)
        );
        for (const reply of data.replies) {
          const card = document.getElementById('cm-' + reply.cid);
          if (!card) continue;
          let p = card.querySelector('.cm-agent-reply');
          if (!p) {
            p = document.createElement('p');
            p.className = 'cm-agent-reply';
            card.appendChild(p);
          }
          p.textContent = reply.text;
        }
      } catch {}
    }, 3000);
  if (list || chat) {
    setInterval(poll, 3000);
    poll();
  }
  document.querySelector('.session-deliveries')?.addEventListener('click', async (event) => {
    const b = event.target.closest('[data-session-cancel]');
    if (!b || b.disabled) return;
    b.disabled = true;
    try {
      const r = await fetch('/api/sessions/cancel', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: chat.dataset.sessionId,
          nonce: b.dataset.nonce,
          stopWaiting: b.dataset.stopWaiting === 'true',
        }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      await poll();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      b.disabled = false;
    }
  });
  // a message that may not have arrived, back in the box: sent again only when the user presses Send
  document.querySelector('.session-deliveries')?.addEventListener('mydash:delivery-back', (event) => {
    if (busy || text.value.trim()) {
      status.textContent = T('Your draft is kept. Clear it before putting the message back.');
      return;
    }
    event.preventDefault();
    text.value = event.detail.text;
    nonce = null;
    saveDraft();
    form.querySelector('[data-session-compose]').hidden = false;
    status.textContent = T('The message is back in the box. Check the conversation first: it may have arrived.');
    text.focus();
  });
  if (text) text.title = T('Enter to send, Shift+Enter for a new line.');
  text?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const send = form.querySelector('[type=submit]');
    if (e.repeat || busy || text.disabled || text.readOnly || send.disabled) return;
    form.requestSubmit(send);
  });
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitMessage();
  });
  steer?.addEventListener('click', () => {
    if (steer.dataset.turnId) submitMessage(steer.dataset.turnId);
  });
  async function submitMessage(expectedTurnId = null) {
    if (busy || !text.value.trim()) return;
    busy = true;
    let accepted = false;
    form.querySelector('[type=submit]').disabled = true;
    steer.disabled = true;
    if (savedText !== text.value || savedTurnId !== expectedTurnId) {
      nonce = newId();
      savedText = text.value;
      savedTurnId = expectedTurnId;
    }
    nonce ||= newId();
    saveDraft();
    try {
      const r = await fetch('/api/sessions/send', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: chat.dataset.sessionId, text: text.value, nonce, ...(expectedTurnId ? { expectedTurnId } : {}) }),
      });
      const data = await r.json();
      if (!r.ok) {
        throw Error(data.error || T('That did not work. Try again in a moment.'));
      }
      accepted = true;
      if (text.value === savedText) {
        text.value = '';
        try {
          sessionStorage.removeItem(key);
        } catch {}
      }
      nonce = null;
      savedText = null;
      savedTurnId = null;
      if (text.value) saveDraft();
      status.textContent = ['codex-app', 'claude-remote', 'antigravity-rpc', 'opencode-api'].includes(data.transport)
        ? ''
        : T('Handed to the terminal. Waiting for the conversation to update.');
    } catch (e) {
      saveDraft();
      status.textContent =
        e.message || T('Check the terminal before retrying. The previous delivery may have reached it.');
    } finally {
      busy = false;
      form.querySelector('[type=submit]').disabled = false;
      steer.disabled = !steer.dataset.turnId;
      if (accepted || expectedTurnId) poll();
    }
  }
})();

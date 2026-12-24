(() => {
  // The right pane of the document page (docs/design/round-2.md 5.5). This file owns it on every document page:
  //   · the opening and closing of the pane (inline beside the text from 1200x600, a drawer below that, a bottom sheet on phones),
  //     the toolbar's [data-tool=rail] button and the ] key, the tabs (one per agent, then 批注), and the comments list's jump to a comment;
  //   · the conversation (the publisher's session, the composer, polling) only when #article-session-data exists, i.e. the sessions
  //     feature is on. Without it the pane has the comments tab alone and everything below the marker "conversation" is skipped.
  const rail = document.getElementById('article-rail');
  if (!rail) return;
  const node = document.getElementById('article-session-data');
  const hasChat = Boolean(node);
  const data = hasChat ? JSON.parse(node.textContent) : null;
  const T = (key, vars = {}) =>
    (window.__LANG === 'en' ? key : window.__T?.[key] || key).replace(/\{(\w+)\}/g, (_, n) => vars[n] ?? '');
  const $ = (selector) => rail.querySelector(selector);
  const mobile = matchMedia('(max-width: 1199px), (max-height: 599px)');
  // <1024px the rail is a bottom sheet (ds.css .fp-sheet): the phone bar's 问 Agent opens it, on the conversation
  const phoneDoc = matchMedia('(max-width: 1023px)');
  const docRoot = document.documentElement;
  const hooks = {}; // the conversation part plugs its own behaviour into the pane here
  let inertNodes = [],
    priorOverflow = '',
    articleScroll = null,
    opener = null;
  const typing = (el) => el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
  const modalOpen = () =>
    [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].some(
      (d) => d !== rail && !d.hidden && d.getClientRects().length > 0
    );
  // without sessions the pane starts closed (the server wrote doc-rail-closed on <html>) unless it was opened on purpose
  try {
    if (localStorage.getItem('mydash.doc.rail') === 'open') docRoot.classList.remove('doc-rail-closed');
  } catch {}

  // ----- tabs: one per agent involved in this project (they share the conversation pane), then 批注 -----
  const asideTabs = [...rail.querySelectorAll('[data-aside-tab]')];
  const panes = { chat: document.getElementById('article-conversation-pane'), comments: document.getElementById('article-comments-pane') };
  const asideKey = 'mydash.doc.aside';
  let aside = '';
  function storedAside() {
    try {
      const value = sessionStorage.getItem(asideKey);
      if (panes[value]) return value;
    } catch {}
    return hasChat ? 'chat' : 'comments';
  }
  // the agent tab that is shown while the conversation is: set by the conversation part below (view.agent), '' before it has started
  const view = { agent: '' };
  // the tab that stands for the pane now: the agent's while the conversation shows, 批注 otherwise
  function syncTabs() {
    const current = aside === 'comments' ? 'comments' : view.agent;
    for (const tab of asideTabs) {
      const active = tab.dataset.asideTab === current;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    if (panes.chat && view.agent) panes.chat.setAttribute('aria-labelledby', 'aside-tab-' + view.agent);
    fitTabs();
  }
  // The tabs must never overflow or wrap, whatever the number of agents or the width of the pane. In this order, each measured before
  // the next: full names; short names (the registry's `short`); icons only on the agent tabs that are not selected (their names stay
  // for screen readers and as a tooltip); then, still as icons, agents move into 「更多」 (#article-more-agents, outside the tablist),
  // the last in the registry first; then the selected name is cut with an ellipsis; last, the
  // row scrolls inside its own box. Every agent stays one click away for as long as the icons fit: 「更多」 only takes the overflow.
  // An agent with nothing to do with this project (hooks.involved) has no tab and is not in 「更多」 either; its tab appears by itself
  // once it has a session here.
  // The selected agent's tab and the publisher's never move. data-fit on the tablist says how the names show; the CSS does the rest.
  const tablist = rail.querySelector('.fp-aside-tabs');
  const agentTabs = asideTabs.filter((tab) => tab.dataset.agentTab);
  const startHidden = new Set(agentTabs.filter((tab) => tab.hidden)); // the server's answer, until the conversation part has started
  const isInvolved = (tab) =>
    tab.dataset.agentTab === view.agent || (hooks.involved ? hooks.involved(tab.dataset.agentTab) : !startHidden.has(tab));
  const moreWrap = rail.querySelector('[data-more-agents]');
  const moreButton = moreWrap?.querySelector('[data-menu]');
  const moreMenu = moreWrap?.querySelector('.fp-menu');
  const menuOpen = () => moreButton?.getAttribute('aria-expanded') === 'true';
  function closeMore(focusButton) {
    moreButton.setAttribute('aria-expanded', 'false');
    moreMenu.hidden = true;
    if (focusButton) moreButton.focus({ preventScroll: true });
  }
  function setMore(moved) {
    if (!moreWrap) return;
    moreWrap.hidden = !moved.length;
    // the menu lists them in the registry's order, as the tabs are
    const items = agentTabs.filter((tab) => moved.includes(tab)).map((tab) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'fp-menu-item';
      item.dataset.moreAgent = tab.dataset.agentTab;
      const icon = tab.querySelector('.article-agent-icon');
      if (icon) item.append(icon.cloneNode(true));
      const name = document.createElement('span');
      name.textContent = tab.title;
      item.append(name);
      return item;
    });
    moreMenu.replaceChildren(...items);
  }
  // the publisher's agent (the conversation part knows the sessions; without it, the version's agent)
  const keptPublisher = () => (hooks.publisherAgent ? hooks.publisherAgent() : data?.publisherAgent || '');
  function arrange() {
    const here = agentTabs.filter(isInvolved);
    for (const tab of agentTabs) tab.hidden = !here.includes(tab);
    setMore([]);
    if (!tablist.clientWidth) { tablist.dataset.fit = 'full'; return; } // not shown (closed pane): measured again when it is
    const fits = () => tablist.scrollWidth <= tablist.clientWidth;
    const at = (stage) => ((tablist.dataset.fit = stage), fits());
    if (at('full') || at('short') || at('icons')) return;
    const keep = new Set([view.agent, keptPublisher()].filter(Boolean));
    const movable = here.filter((tab) => !keep.has(tab.dataset.agentTab)).reverse();
    const moved = [];
    for (const tab of movable) {
      tab.hidden = true;
      moved.push(tab);
      setMore(moved);
      if (fits()) return;
    }
    if (at('tight')) return;
    // even that is too wide (very large text, a very narrow pane): the row scrolls inside its own box, the selected tab kept in view
    at('scroll');
    tablist.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  function fitTabs() {
    if (!tablist) return;
    // a refit rebuilds 「更多」: note where the focus was in it, to put it back afterwards
    const active = document.activeElement;
    const focusIn = moreWrap?.contains(active) ? active.dataset.moreAgent || 'button' : '';
    arrange();
    if (!moreWrap) return;
    if (moreWrap.hidden) {
      if (menuOpen()) closeMore(false);
      if (focusIn) rail.querySelector('[role=tab][aria-selected=true]')?.focus({ preventScroll: true });
      return;
    }
    if (!focusIn) return;
    const same = focusIn !== 'button' && [...moreMenu.querySelectorAll('[data-more-agent]')].find((x) => x.dataset.moreAgent === focusIn);
    (same || (focusIn !== 'button' && menuOpen() && moreMenu.querySelector('[data-more-agent]')) || moreButton).focus({ preventScroll: true });
  }
  if (tablist) {
    document.fonts?.ready.then(fitTabs); // the text widths are final once the fonts are
    new ResizeObserver(fitTabs).observe(tablist);
    new MutationObserver(fitTabs).observe(tablist, { childList: true, subtree: true, characterData: true });
  }
  // choosing an agent in 「更多」 opens its tab, which then stays in the row (the selected tab never moves)
  moreMenu?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-more-agent]');
    if (!item) return;
    closeMore(false);
    setAside(item.dataset.moreAgent, { focus: true });
  });
  // Escape closes only the menu (not the drawer or sheet around it) and gives the focus back to 「更多」
  moreWrap?.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menuOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    closeMore(true);
  });
  // name: 'chat' (the conversation, whichever agent is showing), 'comments', or an agent's id (that agent's conversation)
  function setAside(name, { focus = false, remember = true } = {}) {
    const agentTab = asideTabs.find((tab) => tab.dataset.agentTab && tab.dataset.asideTab === name);
    if (agentTab) name = 'chat';
    if (!panes[name]) name = hasChat ? 'chat' : 'comments';
    const before = aside;
    if (before === 'chat' && name !== 'chat') hooks.leaveChat?.();
    aside = name;
    rail.dataset.aside = name;
    for (const [key, pane] of Object.entries(panes)) if (pane) pane.hidden = key !== name;
    const changed = agentTab && hooks.switchAgent ? hooks.switchAgent(agentTab.dataset.agentTab) : false;
    syncTabs();
    if (focus) rail.querySelector('[role=tab][aria-selected=true]')?.focus({ preventScroll: true });
    if (remember) {
      try {
        sessionStorage.setItem(asideKey, name);
      } catch {}
    }
    if (name === 'chat' && before !== 'chat' && !changed) hooks.enterChat?.(before !== '');
  }
  asideTabs.forEach((tab) => {
    tab.addEventListener('click', () => setAside(tab.dataset.asideTab));  // an agent's id or 'comments'
    tab.addEventListener('keydown', (e) => {
      const shown = asideTabs.filter((t) => t.getClientRects().length),
        index = Math.max(0, shown.indexOf(tab));
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? shown.length - 1
            : e.key === 'ArrowRight'
              ? (index + 1) % shown.length
              : e.key === 'ArrowLeft'
                ? (index + shown.length - 1) % shown.length
                : null;
      if (next === null) return;
      e.preventDefault();
      setAside(shown[next].dataset.asideTab, { focus: true });
    });
  });

  // ----- the toolbar's button -----
  const toolButton = document.querySelector('.fp-doc-tools [data-tool="rail"]');
  const shown = () =>
    mobile.matches
      ? rail.classList.contains('is-open')
      : !docRoot.classList.contains('doc-rail-closed') || rail.classList.contains('is-open');
  function syncTool() {
    const on = shown();
    if (!toolButton) return;
    const label = on ? T('Hide right pane (])') : T('Show right pane (])');
    toolButton.setAttribute('aria-expanded', String(on));
    toolButton.setAttribute('aria-label', label);
    toolButton.dataset.tip = label;
  }
  function size() {
    if (!mobile.matches && !rail.classList.contains('is-expanded'))
      rail.style.setProperty(
        '--rail-height',
        Math.max(280, innerHeight - Math.max(rail.getBoundingClientRect().top, 72) - 16) + 'px'
      );
  }
  function setRailClosed(closed) {
    docRoot.classList.toggle('doc-rail-closed', closed);
    try {
      localStorage.setItem('mydash.doc.rail', closed ? 'closed' : 'open');
    } catch {}
    document.dispatchEvent(new Event('mydash:doc-layout'));
    syncTool();
    if (!closed) {
      requestAnimationFrame(size);
      if (aside === 'chat') hooks.pollChat?.();
    }
  }
  const mask = document.querySelector('.article-rail-mask');
  function close() {
    hooks.beforeClose?.();
    rail.classList.remove('is-open', 'is-expanded', 'is-fit');
    mask.hidden = true;
    rail.removeAttribute('role');
    rail.removeAttribute('aria-modal');
    fitKeyboard();
    for (const n of inertNodes) n.inert = false;
    inertNodes = [];
    document.body.style.overflow = priorOverflow;
    document.querySelectorAll('[data-article-open]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    opener?.focus({ preventScroll: true });
    opener = null;
    size();
    syncTool();
    if (articleScroll) window.scrollTo(articleScroll.x, articleScroll.y);
    articleScroll = null;
  }
  // value: 'conversation' (the default; the 会话 tab) or 'comments'. Phones only show the conversation in the sheet.
  // value null keeps the tab that was used last. focusInput false (the toolbar button and the ] key) leaves the focus where it is:
  // a shortcut that throws the focus into the composer cannot toggle back, the next ] would be typed into the textarea
  function open(value, trigger, expanded = false, { focusInput = true } = {}) {
    const want = value === null ? aside : value === 'comments' ? 'comments' : 'chat';
    setAside(phoneDoc.matches ? (hasChat ? 'chat' : 'comments') : want);
    if (!mobile.matches && !expanded) {
      if (docRoot.classList.contains('doc-rail-closed')) setRailClosed(false);
      if (focusInput && aside === 'chat') hooks.focusComposer?.();
      else if (!focusInput && toolButton && toolButton.getClientRects().length) toolButton.focus({ preventScroll: true });
      syncTool();
      return;
    }
    if (rail.classList.contains('is-open')) return;
    opener = trigger || document.activeElement;
    priorOverflow = document.body.style.overflow;
    articleScroll = { x: window.scrollX, y: window.scrollY };
    rail.classList.add('is-open');
    if (aside === 'chat') hooks.pollChat?.();
    rail.classList.toggle('is-expanded', expanded);
    mask.hidden = false;
    rail.setAttribute('role', 'dialog');
    rail.setAttribute('aria-modal', 'true');
    document.body.style.overflow = 'hidden';
    fitKeyboard();
    inertNodes = [
      ...document.querySelectorAll('.doc-main, .side, .topbar, .tabbar, .foot, .fp-rail, .fp-phonebar, .fp-tabbar'),
    ].filter((n) => !n.inert);
    inertNodes.forEach((n) => (n.inert = true));
    document.querySelectorAll('[data-article-open]').forEach((b) => b.setAttribute('aria-expanded', 'true'));
    $('[data-article-close]').focus();
    syncTool();
  }
  // the toolbar button and the ] key: show or hide the pane (the drawer closes; the inline pane remembers its state)
  function toggle(trigger) {
    if (phoneDoc.matches) return;
    if (rail.classList.contains('is-open')) return close();
    if (shown()) {
      hooks.beforeClose?.();
      setRailClosed(true);
      (toolButton && toolButton.getClientRects().length ? toolButton : document.body).focus?.({ preventScroll: true });
    } else open(null, trigger || toolButton || undefined, false, { focusInput: false });
  }
  window.mydashRail = { open, close, toggle, setAside, shown };
  toolButton?.addEventListener('click', () => toggle(toolButton));
  document.addEventListener('keydown', (e) => {
    if (e.key !== ']' || e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (typing(document.activeElement) || modalOpen()) return;
    if (phoneDoc.matches) return;
    e.preventDefault();
    toggle(toolButton);
  });
  document
    .querySelectorAll('[data-article-open]')
    .forEach((b) => b.addEventListener('click', () => open(b.dataset.articleOpen, b)));
  $('[data-article-expand]')?.addEventListener('click', (e) => open('conversation', e.currentTarget, true));
  $('[data-article-close]').addEventListener('click', close);
  mask.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (!rail.classList.contains('is-open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
    if (e.key === 'Tab') {
      const focusable = [
        ...rail.querySelectorAll('button, input, textarea, a, [tabindex="0"], summary'),
      ].filter((n) => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length);
      const first = focusable[0],
        last = focusable.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });
  // a click on a commented sentence in the text (app.js): show the pane on 批注 and the row of that comment
  document.addEventListener('mydash:show-comment', (e) => {
    open('comments', toolButton || undefined);
    requestAnimationFrame(() => {
      const row = e.detail?.id && panes.comments.querySelector(`[data-comment-id="${CSS.escape(e.detail.id)}"]`);
      if (!row) return;
      row.scrollIntoView({ block: 'nearest' });
      row.classList.add('flash');
      setTimeout(() => row.classList.remove('flash'), 1600);
    });
  });
  mobile.addEventListener('change', () => {
    if (!mobile.matches && rail.classList.contains('is-open') && !rail.classList.contains('is-expanded')) close();
    size();
    syncTool();
  });
  // Phones: the rail is a bottom sheet. With the keyboard up (iPhone) a sheet fixed to the bottom would sit behind it: keyboard.js keeps
  // --fp-kb / --fp-vvh on <html> and doc.css lifts the sheet by them; here the sheet only learns whether the keyboard is up.
  function sheetMode() {
    rail.classList.toggle('fp-sheet', phoneDoc.matches);
    fitKeyboard();
  }
  function fitKeyboard() {
    // while typing, the picker and the send summary step aside so the composer and its buttons fit above the keyboard
    rail.classList.toggle('kb-open', phoneDoc.matches && rail.classList.contains('is-open') && (window.fpKeyboard?.height() || 0) > 0);
  }
  phoneDoc.addEventListener('change', () => {
    sheetMode();
    if (phoneDoc.matches && aside === 'comments' && hasChat) setAside('chat', { remember: false });
    syncTool();
  });
  window.fpKeyboard?.onChange(fitKeyboard);
  sheetMode();
  window.addEventListener('resize', size);
  window.addEventListener('scroll', size, { passive: true });
  setAside(phoneDoc.matches && hasChat ? 'chat' : storedAside(), { remember: false });
  syncTool();
  size();

  // ===== conversation: only with the sessions feature (#article-session-data) =====
  if (!hasChat) return;
  const select = $('#article-session'),
    picker = $('.article-session-picker'),
    popup = $('.article-session-picker-popover'),
    search = $('#article-session-search'),
    switchButton = $('[data-article-switch]'),
    input = $('#article-message'),
    box = $('.article-messages');
  const form = $('.article-compose'),
    send = form.querySelector('[type=submit]'),
    steer = form.querySelector('[data-codex-steer]');
  const status = $('.article-send-status'),
    state = $('.article-session-state');
  const prefix = 'mydash.article.' + JSON.stringify([data.id, data.v, data.file]);
  const newId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
  const load = (key) => {
    try {
      return JSON.parse(sessionStorage.getItem(key)) || {};
    } catch {
      return {};
    }
  };
  const store = (key, value) => {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {}
  };
  // The conversation connects to the session that published this version of the document. A session the user picks is remembered
  // for this document alone ({ id } under this key); nothing else ever changes the target. The older "follow the latest session"
  // choices (mydash.project-chat.*, kept per project) are gone.
  const chatKey = 'mydash.article-chat.' + data.id;
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith('mydash.project-chat.')) sessionStorage.removeItem(key);
  } catch {}
  // The agents FolioPier knows (the server's registry: name, icon, what each can do). Which channels an agent sends through,
  // and whether it takes images, come from here; nothing below names an agent.
  const registry = data.agents || {};
  const info = (which) => (Object.hasOwn(registry, which) ? registry[which] : null); // own entries only: never an inherited name
  const can = (channel, which = agent) => Boolean(info(which)?.caps?.send?.includes(channel));
  // channels that talk to the agent's own local interface
  const OWN_INTERFACE = ['antigravity-rpc', 'opencode-api'];
  const viaOwnInterface = () => OWN_INTERFACE.some((channel) => can(channel));
  // one rule for images everywhere (button, file picker, paste): the agent takes images and its connected channel is one of its own non-terminal ones
  const takesImages = () => Boolean(info(agent)?.caps?.images) && Boolean(transport) && transport !== 'tmux' && can(transport);
  let sessions = data.sessions;
  // The agents that can have a tab (the registry, in its order; the ones involved here do). `agent` is the tab that shows: the pane lists and connects
  // that agent's sessions only. tabsKey remembers, for this document, the tab last used and the session picked in each tab.
  const agents = Object.keys(registry);
  const tabsKey = 'mydash.article-tabs.' + data.id;
  let tabState = load(tabsKey);
  if (typeof tabState.picks !== 'object' || !tabState.picks) tabState.picks = {};
  const saveTabs = () => store(tabsKey, tabState);
  const hasSessions = (which) => sessions.some((s) => s.agent === which);
  // the publisher's agent: the owner of the session that published this when it is listed, else the version's agent. The tab
  // that opens by default (initialAgent) and the tab that never moves into 「更多」 both come from here
  function publisherAgent() {
    const owner = data.publisher && sessions.find((s) => s.id === data.publisher)?.agent;
    return [owner, data.publisherAgent].find((a) => agents.includes(a)) || '';
  }
  hooks.publisherAgent = publisherAgent;
  // has something to do with this project: a session here, or it published this version. Only these agents have a tab
  const involved = (which) => hasSessions(which) || which === publisherAgent();
  hooks.involved = involved;
  // A choice saved by the older single-pick storage ({ id } under chatKey) belongs to the agent that owns that session: it moves into
  // that agent's pick (unless the agent has one). One that is not listed has no known owner and is dropped: no tab may claim it.
  function migrateChoice() {
    let last = '';
    try {
      last = String(JSON.parse(sessionStorage.getItem(chatKey))?.id || '');
    } catch {}
    if (!last || Object.values(tabState.picks).includes(last)) return;
    const owner = sessions.find((s) => s.id === last)?.agent;
    if (owner && agents.includes(owner)) {
      tabState.picks[owner] ||= last;
    } else {
      try {
        sessionStorage.removeItem(chatKey);
      } catch {}
    }
    saveTabs();
  }
  // Which tab opens: the one used last on this document (while that agent is involved here, or a session was picked in it); else the one with a pick; else the publisher's agent: the owner of the session
  // that published this when it is listed, else the version's agent (an agent with no session here still gets its own, empty, tab);
  // only when the publisher is not known at all, the first agent that has a session; else the first tab.
  function initialAgent() {
    if (agents.includes(tabState.agent) && (involved(tabState.agent) || tabState.picks[tabState.agent])) return tabState.agent;
    const picked = agents.find((a) => tabState.picks[a]);
    if (picked) return picked;
    return publisherAgent() || agents.find(hasSessions) || agents[0] || data.defaultAgent;
  }
  let agent = '';
  // a pick remembered for this document that is not connected right now (see initialId); note: why the pane fell back to the publisher
  let savedChoice = '',
    savedState = '',
    note = '';
  // When the server first said the remembered pick is "gone" (and which pick it was). The server's idea of "gone" is only as good as
  // its last scan of the session folders (a restored session can be missing from it for a few seconds), so one answer is not enough
  // to forget a pick: "gone" must hold, with nothing else said in between, for GONE_CONFIRM_MS, which spans more than one scan.
  const GONE_CONFIRM_MS = 12000;
  let goneFirst = null,
    goneGen = 0; // bumped by every reset: an answer that was on the way across a reset is about the time before it, and is dropped
  function resetGone() {
    goneFirst = null;
    goneGen++;
  }
  let id = '',
    draft = {},
    pending = false,
    uploading = false,
    available = false,
    canConnect = false,
    connection = null,
    sendReason = 'not_connected',
    transport = null,
    connectionSource = null,
    activeTurn = false,
    steerTurnId = null,
    waitingForReply = false,
    generation = 0,
    lastHtml = null,
    selection = '';
  let polling = false,
    restoreScroll = true,
    loaded = false,
    composerTouched = false;
  const wakeAttempts = new Set();
  const writable = () => available || canConnect;
  const waking = () => canConnect && ['opening', 'connecting'].includes(connection?.state);
  const draftKey = () => prefix + '.' + agent + '.' + (id || 'unselected');
  function save() {
    draft.text = input.value;
    if (
      !restoreScroll &&
      !$('.article-conversation').hidden &&
      (!mobile.matches || rail.classList.contains('is-open'))
    )
      draft.scroll = box.scrollTop;
    store(draftKey(), draft);
  }
  function showQuote() {
    $('.article-quote').hidden = !draft.quote;
    $('.article-quote blockquote').textContent = draft.quote || '';
  }
  function compose(open, manual = false) {
    form.hidden = !open;
    const toggle = $('[data-article-compose-toggle]');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open
      ? T('Hide input')
      : input.value.trim() || draft.quote
        ? T('Continue question')
        : writable()
          ? T('Message {agent}', { agent: agentName() })
          : T('Record a question');
    if (manual) {
      composerTouched = true;
      draft.composeOpen = open;
      save();
    }
  }
  $('[data-article-compose-toggle]').addEventListener('click', () => {
    compose(form.hidden, true);
    if (!form.hidden) input.focus({ preventScroll: true });
  });
  $('[data-article-details]').addEventListener('click', () => {
    const detail = $('[data-article-session-detail]'),
      button = $('[data-article-details]');
    detail.hidden = !detail.hidden;
    button.setAttribute('aria-expanded', String(!detail.hidden));
  });
  function setAvailable(value, reason = sendReason, connectable = canConnect, progress = connection) {
    available = value;
    canConnect = Boolean(connectable && document.body.dataset.sessionSend === '1');
    connection = progress;
    sendReason = reason;
    if (writable() && !composerTouched) compose(true);
    else compose(!form.hidden);
    send.disabled = pending || uploading || !writable() || !id;
    // an agent reached through its own local interface: the button asks that agent; one that takes no message while replying says so and waits
    const rpcAgent = viaOwnInterface();
    send.textContent = available
      ? activeTurn
        ? T('Send after this turn')
        : rpcAgent
          ? T('Ask {agent}', { agent: agentName() })
          : T('Send')
      : rpcAgent && sendReason === 'rpc_busy'
        ? T('{agent} is replying. Wait for this turn to finish, then send.', { agent: agentName() })
        : T('Connect and send');
    window.mydashSendTiming(form, available && activeTurn && can('codex-app'), steerTurnId, pending || uploading);
    const imageButton = $('[data-article-add-image]');
    imageButton.hidden = !takesImages();
    imageButton.disabled = pending || uploading || !available || (draft.images?.length || 0) >= 4;
    $('#article-image-files').disabled = imageButton.disabled;
  }
  function agentName(which = agent) {
    return info(which)?.name || which || '';
  }
  const publisherSession = () => (data.publisher ? sessions.find((s) => s.id === data.publisher) : null);
  // the publisher counts for the tab that shows its own agent only
  const tabPublisher = () => {
    const found = publisherSession();
    return found && found.agent === agent ? found : null;
  };
  // why the pane is not connected to any session: the server's reason first (the project's folder), then what is known of the publisher
  function contextReason() {
    return data.reason === 'discovering'
      ? T('Still indexing older conversations. This list updates automatically.')
      : data.reason === 'project_ambiguous'
        ? T(
            'This project name refers to several folders. Republish this article from its correct project folder to connect safely.'
          )
        : data.reason === 'project_remote'
          ? T('This article was published from another computer. Continue its conversation on that computer.')
          : data.reason === 'project_missing'
            ? T('The project folder is unavailable. Republish this article from the current folder.')
            : null;
  }
  function missingReason() {
    const publisher = publisherSession();
    if (savedChoice)
      return savedState === 'elsewhere'
        ? T('The session you chose is not part of this version of the document. Choose another session, or open the version it belongs to.')
        : T('The session you chose is not in the list yet. It may still be indexing; this page keeps looking for it.');
    if (publisher && publisher.agent !== agent) return contextReason() || '';   // the document was published from the other tab's agent
    return (
      contextReason() ||
      (data.remote
        ? T('This article was published from another computer. Continue its conversation on that computer.')
        : !data.publisher
          ? T('This version did not record which session published it.')
          : !publisher
            ? T('The session that published this is no longer available.')
            : publisher.state === 'ended'
              ? T('The session that published this has ended. Its records are still available; choose another session to continue.')
              : '')
    );
  }
  function hint() {
    const help = $('[data-article-send-help]');
    help.textContent = !id
      ? ''
      : available
        ? transport === 'codex-app'
          ? connectionSource === 'daemon'
            ? T('Connected to the original Codex session')
            : connectionSource === 'queue'
              ? T('Codex message queue available')
              : T('Connected to Codex App')
          : transport === 'claude-remote'
            ? T('Connected to Claude Remote Control')
            : OWN_INTERFACE.includes(transport)
              ? T('Connected to {agent}', { agent: agentName() })
              : T('Connected to the original tmux session')
        : canConnect
          ? waking()
            ? T('Connecting to Codex App…')
            : sendReason === 'app_ipc_offline'
              ? T('Codex connection unavailable')
              : T('Connect automatically')
          : T('Sync only');
    help.disabled = available || !id;
    help.title = available
      ? T('Messages go to the connected session.')
      : T('Why is sending unavailable?');
    const reason =
      (!id ? missingReason() || T('Choose a session to continue.') : null) ||
      contextReason() ||
      (!waking() && sendReason === 'app_ipc_offline'
        ? T(
            'FolioPier AI cannot connect to Codex on this Mac. Your draft and queued messages are kept. You can continue in the desktop app.'
          )
        : null) ||
      (waking()
        ? T(
            'Opening this conversation on the computer hosting FolioPier AI. You can keep reading or queue a message.'
          )
        : sendReason === 'app_login_required'
          ? T('Sign in to the Mac hosting FolioPier AI to wake Codex App. Your queued message is kept.')
          : ['app_wake_timeout', 'app_wake_failed', 'app_wake_busy'].includes(sendReason)
            ? T(
                'Automatic connection did not finish. Retry connection; your draft and queued messages are kept.'
              )
            : canConnect
              ? T('FolioPier AI can open this original conversation on the hosting Mac without sending a message.')
              : sendReason === 'disabled'
                  ? T('Web messaging is turned off in Settings. Conversation syncing still works.')
                  : sendReason === 'ended'
                    ? T('This conversation has ended. Its records are still available.')
                    : sendReason === 'lan'
                      ? T(
                          'This device can view conversations. Sending is available only on this computer or a trusted Tailscale connection.'
                        )
                      : sendReason.startsWith('rpc_')
                        ? sendReason === 'rpc_busy'
                          ? T('{agent} is replying. Wait for this turn to finish, then send.', { agent: agentName() })
                          : sendReason === 'rpc_unreachable'
                            ? T('FolioPier cannot reach {agent} right now. Open the app and try again.', { agent: agentName() })
                            : sendReason === 'rpc_unlinked'
                            ? T('{agent} is not connected to FolioPier yet. Run {command} in a terminal, then try again.', { agent: agentName(), command: 'foliopier integrate ' + agent })
                            : T('{agent} has not said whether it is idle. Try again in a moment.', { agent: agentName() })
                      : can('claude-remote')
                        ? sendReason === 'claude_busy'
                          ? T(
                              'Claude is working or waiting for approval. Send when it is idle, or continue in Claude App.'
                            )
                          : sendReason === 'claude_login'
                            ? T(
                                'Sign in to Claude Code on this computer, then try again. FolioPier AI uses your existing account.'
                              )
                            : sendReason === 'claude_forbidden'
                              ? T(
                                  'Claude refused access to this conversation. Check the account and connection permissions in Claude App.'
                                )
                              : sendReason === 'claude_trusted'
                                ? T(
                                    'Claude requires trusted-device verification for this conversation. Continue in Claude App; FolioPier AI cannot send to protected sessions yet.'
                                  )
                                : sendReason === 'claude_offline'
                                  ? T(
                                      'The original Claude session is offline. Open it and keep Remote Control connected.'
                                    )
                                  : sendReason === 'claude_unavailable'
                                    ? T(
                                        'Claude Remote Control did not respond. Keep the original session open and try again.'
                                      )
                                    : T(
                                        'In Claude App, open this session and turn on Remote Control in its details. A running tmux session can also connect directly.'
                                      )
                        : !info(agent)?.caps?.send?.length
                          ? T('You can\'t send to {agent} from here yet.', { agent: agentName() })
                          : sendReason === 'daemon_not_loaded'
                          ? T(
                              'The original Codex conversation is not connected yet. Use Retry connection to check again.'
                            )
                          : sendReason === 'daemon_readonly'
                            ? T(
                                'Codex does not allow direct input to this session. Continue in the original client; FolioPier AI will not change its permissions.'
                              )
                            : sendReason === 'app_not_open'
                              ? T(
                                  'Codex App is running, but this conversation is not connected. Open this exact conversation on the computer hosting FolioPier AI, then retry.'
                                )
                              : sendReason === 'app_closed'
                                ? T('Start Codex App on this computer to connect this conversation.')
                                : sendReason === 'app_mismatch'
                                  ? T(
                                      'The App conversation belongs to a different project folder. Select the correct conversation in Codex App.'
                                    )
                                  : sendReason === 'app_incompatible'
                                    ? T(
                                        'This Codex App connection version is unsupported. Sending is paused to protect the conversation.'
                                      )
                                    : sendReason === 'app_history_limit'
                                      ? T(
                                          'This Codex conversation is too large to sync. Select a shorter conversation to connect.'
                                        )
                                      : sendReason === 'app_unavailable'
                                        ? T(
                                            'Codex App did not respond. Keep the App running and open this conversation, then try again.'
                                          )
                                        : T(
                                            'Open this conversation in Codex App on this computer. FolioPier AI will connect automatically.'
                                          ));
    const explanation = $('#article-send-reason');
    explanation.textContent = reason;
    const reasonKey = agent + ':' + sendReason + ':' + Boolean(id);
    if (available || !id) {
      // with no session the missing-session block is the one call to action; the reason is in the session details
      explanation.hidden = true;
      help.setAttribute('aria-expanded', 'false');
    } else if (
      help.dataset.reason !== reasonKey &&
      (can('claude-remote') ||
        sendReason.startsWith('app_') ||
        sendReason.startsWith('daemon_') ||
        sendReason.startsWith('rpc_') ||
        sendReason === 'ended')
    ) {
      explanation.hidden = false;
      help.setAttribute('aria-expanded', 'true');
    }
    help.dataset.reason = reasonKey;
    const canRecheck = sendReason === 'daemon_not_loaded' && document.body.dataset.sessionSend === '1';
    $('[data-article-reconnect]').hidden =
      available || !id || !can('codex-app') || waking() ||
      (!canRecheck && !canConnect && !sendReason.startsWith('app_'));
    $('[data-article-reconnect]').disabled = waking();
    $('.article-send-hint').textContent = writable()
      ? info(agent)?.caps?.images
        ? T('Only your message and the images or passages you attach will be sent.')
        : T('Only your message and any passages you attach will be sent.')
      : T('Kept on this page. Copy it and paste it into the original conversation to send.');
    form.querySelector('label').textContent = writable()
      ? T('Message {agent}', { agent: agentName() })
      : T('Question to keep for {agent}', { agent: agentName() });
    input.placeholder = T('For example: explain this paragraph or suggest a change…');
    // while an rpc agent is replying the (disabled) button stays, worded as the wait it is
    send.hidden = !writable() && !(can('antigravity-rpc') && sendReason === 'rpc_busy' && id);
    $('[data-article-copy]').hidden = writable();
    $('[data-article-quote]').textContent = writable() ? T('Attach passage') : T('Add to question');
  }
  async function connect(manual = false) {
    if (
      !id ||
      !can('codex-app') ||
      document.hidden ||
      document.body.dataset.sessionSend !== '1' ||
      $('#article-conversation-pane').hidden ||
      (mobile.matches && !rail.classList.contains('is-open'))
    )
      return;
    const token = generation,
      target = id;
    if (!manual && (!canConnect || available || wakeAttempts.has(target))) return;
    wakeAttempts.add(target);
    const button = $('[data-article-reconnect]');
    button.disabled = true;
    try {
      const response = await fetch('/api/sessions/connect', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: target, manual, article: { id: data.id, v: data.v, file: data.file } }),
      });
      const result = await response.json();
      if (token !== generation) return;
      if (!response.ok) throw Error(result.error);
      connection = result.connection;
      hint();
    } catch (error) {
      if (token === generation && manual) status.textContent = error.message;
    } finally {
      if (token === generation) button.disabled = waking();
    }
  }
  $('[data-article-reconnect]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      if (canConnect) await connect(true);
      await pollChat({ recheck: sendReason === 'daemon_not_loaded' });
    } finally {
      button.disabled = waking();
    }
  });
  $('[data-article-send-help]').addEventListener('click', () => {
    const explanation = $('#article-send-reason');
    explanation.hidden = !explanation.hidden;
    $('[data-article-send-help]').setAttribute('aria-expanded', String(!explanation.hidden));
  });
  function closePicker(restoreFocus = false) {
    popup.hidden = true;
    switchButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) switchButton.focus({ preventScroll: true });
  }
  function openPicker(keyboard = false) {
    if (pending || uploading || switchButton.disabled) return;
    search.value = '';
    delete select.dataset.signature;
    popup.hidden = false;
    renderSelect();
    switchButton.setAttribute('aria-expanded', 'true');
    if (keyboard) (select.querySelector('[aria-selected="true"]') || search).focus();
    else search.focus({ preventScroll: true });
  }
  switchButton.addEventListener('click', () => (popup.hidden ? openPicker() : closePicker()));
  switchButton.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      openPicker(true);
    }
  });
  document.addEventListener('click', (event) => {
    if (!popup.hidden && !picker.contains(event.target) && !event.target.closest('[data-article-choose]')) closePicker();
  });
  picker.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !picker.contains(event.relatedTarget)) closePicker();
  });
  picker.addEventListener('keydown', (event) => {
    if (popup.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePicker(true);
      return;
    }
    const options = [...select.querySelectorAll('[role=option]')];
    const index = options.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = Math.min(index + 1, options.length - 1);
    else if (event.key === 'ArrowUp') next = index < 0 ? options.length - 1 : Math.max(0, index - 1);
    else if (index >= 0 && event.key === 'Home') next = 0;
    else if (index >= 0 && event.key === 'End') next = options.length - 1;
    if (next !== undefined && options[next]) {
      event.preventDefault();
      options[next].focus({ preventScroll: true });
      options[next].scrollIntoView({ block: 'nearest' });
    }
  });
  search.addEventListener('input', () => {
    select.scrollTop = 0;
    renderSelect();
  });
  select.addEventListener('click', (event) => {
    const option = event.target.closest('[role=option]');
    if (!option || pending || uploading) return;
    choose(option.dataset.value, true);
    closePicker(true);
  });
  $('[data-article-choose]').addEventListener('click', () => openPicker());
  function sessionState(value) {
    return value === 'busy'
      ? T('Working')
      : value === 'idle'
        ? T('Idle')
        : value === 'ended'
          ? T('Ended')
          : value === 'needs_input'
            ? T('Needs confirmation')
            : T('Status unknown');
  }
  const sessionTime = new Intl.DateTimeFormat(window.__LANG === 'en' ? 'en' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  function updatedAt(value) {
    const time = new Date(value);
    return Number.isFinite(time.getTime())
      ? T('Updated {time}', {
          time: sessionTime.format(time),
        })
      : '';
  }
  const iconOf = (which) => {
    const icon = document.createElement('span');
    icon.className = 'article-agent-icon ag-' + (info(which) ? which : 'other');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = info(which)?.icon || data.neutralIcon || ''; // inline SVGs written by the server
    return icon;
  };
  // the header of the pane: which session is connected, and why (the publisher, or one the user chose)
  function renderTarget() {
    const target = sessions.find((s) => s.id === id);
    // the state (在忙 / Idle) sits in the small line above the title, where it is never cut off; the tool's name leads the title
    const title = target
      ? [agentName(target.agent), target.title].join(' · ')
      : id
        ? T('Session unavailable')
        : T('No session selected');
    state.textContent = target ? sessionState(target.state) : '';
    rail.dataset.session = id ? 'on' : 'none';
    $('[data-article-target-mode]').textContent = !id
      ? ''
      : id === data.publisher
        ? T('Published from this session')
        : T('Session you chose');
    $('[data-article-target-title]').textContent = title;
    $('[data-article-target-icon]').replaceChildren(...(target ? [iconOf(target.agent)] : []));
    switchButton.dataset.sessionId = id;
    switchButton.title = title;
    switchButton.setAttribute('aria-label', T('Switch session') + ': ' + [title, target ? sessionState(target.state) : ''].filter(Boolean).join(' · '));
    const mine = hasSessions(agent);
    switchButton.disabled = pending || uploading || !mine;
    $('[data-article-choose]').disabled = pending || uploading || !mine;
    $('[data-article-choose]').hidden = !mine;
    $('[data-article-missing]').hidden = Boolean(id);
    $('[data-article-missing-text]').textContent = savedChoice
      ? savedState === 'elsewhere'
        ? T('The session you chose is not available for this version.')
        : T('Looking for the session you chose…')
      : !mine && (sessions.length || !contextReason())
        ? T('No {agent} conversations in this project yet.', { agent: agentName() })
        : publisherSession() && publisherSession().agent !== agent
          ? T('Choose a session to continue.')
          : T('Can\'t find the session that published this.');
    const noteBox = $('[data-article-note]');
    noteBox.textContent = note;
    noteBox.hidden = !note || Boolean(savedChoice);
    const detail = [
      ...(id ? [] : [missingReason()]),
      T('Project: {project}', { project: data.project || data.id.split('/')[0] }),
      id || T('No session selected'),
      T('About {title}, v{v}', { title: data.title, v: data.v }),
      data.file,
    ]
      .filter(Boolean)
      .join('\n');
    const box = $('[data-article-session-detail]');
    if (box.dataset.text !== detail) {
      box.dataset.text = detail;
      box.textContent = detail; // pollChat adds the Claude App link again
    }
  }
  function renderSelect() {
    renderTarget();
    if (popup.hidden) return;
    const query = search.value.trim().toLocaleLowerCase();
    const signature = JSON.stringify([sessions, id, query, agent]);
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    const focused = select.contains(document.activeElement)
      ? document.activeElement.dataset.value
      : undefined;
    const pickerScroll = select.scrollTop;
    select.replaceChildren();
    const text = (tag, value, className = '') => {
      const n = document.createElement(tag);
      n.textContent = value;
      if (className) n.className = className;
      return n;
    };
    const option = (session) => {
      const o = document.createElement('button');
      o.type = 'button';
      o.className = 'article-session-option';
      o.dataset.value = session.id;
      o.dataset.agent = session.agent;
      o.setAttribute('role', 'option');
      o.setAttribute('aria-selected', String(session.id === id));
      o.tabIndex = -1;
      const heading = text('span', '', 'article-picker-heading');
      const name = text('strong', session.title);
      name.dataset.sessionTitle = '';
      const check = text('span', '', 'article-picker-check');
      if (session.id === id) check.innerHTML = '<svg class="ic"><use href="#fp_i_check"/></svg>';
      check.setAttribute('aria-hidden', 'true');
      heading.append(iconOf(session.agent), name, check);
      o.append(heading);
      const meta = text('span', '', 'article-picker-meta');
      const badge = text('span', sessionState(session.state), 'article-picker-state');
      badge.dataset.state = session.state;
      meta.append(badge);
      if (session.id === data.publisher) meta.append(text('span', T('Session that published this'), 'article-picker-published'));
      const time = updatedAt(session.at);
      if (time) meta.append(text('span', time));
      o.append(meta);
      if (session.preview) o.append(text('span', session.preview, 'article-picker-preview'));
      const source =
        session.transport === 'codex-app'
          ? session.connectionSource === 'daemon'
            ? 'Codex'
            : session.connectionSource === 'queue'
              ? T('Codex message queue available')
              : 'Codex App'
          : session.transport === 'claude-remote'
            ? 'Claude Remote Control'
            : session.transport === 'tmux'
              ? 'tmux'
              : OWN_INTERFACE.includes(session.transport)
                ? agentName(session.agent)
                : T('Sync only');
      o.append(text('span', source + ' · #' + session.id.slice(-12), 'article-picker-source'));
      select.append(o);
    };
    // this tab's agent's sessions of this project folder; the one that published this document leads
    const listed = sessions.filter((s) => s.agent === agent).sort((a, b) => Number(b.id === data.publisher) - Number(a.id === data.publisher));
    for (const session of listed) {
      if (
        query &&
        ![session.title, session.preview, session.id].join(' ').toLocaleLowerCase().includes(query)
      )
        continue;
      option(session);
    }
    $('.article-picker-empty').hidden = Boolean(select.children.length);
    select.scrollTop = pickerScroll;
    if (focused !== undefined && !popup.hidden) {
      const replacement = [...select.children].find((o) => o.dataset.value === focused);
      (replacement || search).focus({ preventScroll: true });
    }
  }
  // forgot: the id of a pick that is over; it is dropped from what is remembered for this document (the last pick and each tab's)
  function forgetChoice(forgot = savedChoice) {
    savedChoice = '';
    savedState = '';
    try {
      if (!forgot || JSON.parse(sessionStorage.getItem(chatKey))?.id === forgot) sessionStorage.removeItem(chatKey);
    } catch {}
    for (const key of Object.keys(tabState.picks)) if (!forgot || tabState.picks[key] === forgot) delete tabState.picks[key];
    saveTabs();
  }
  // Which session this tab connects to when it opens, in this order: the one the user picked in this tab for this document;
  // the session that published this version (when it is this tab's agent, and has not ended); none. It never falls back to another
  // session silently.
  // A remembered pick that is not in the list is NOT dropped: the list is not complete (the index may still be warming up, the session
  // may be one of the older ones, or belong to another version's folder). The pane connects to nothing, says it is looking, and the
  // poll connects the pick when it turns up. The pick is forgotten only when it is known to be over: it has ended, or the server
  // keeps saying it is gone for 12 s or more (poll, chosenState); then the pane falls back to the publisher with a visible note.
  function initialId() {
    const saved = tabState.picks[agent] || '';
    const listed = saved && sessions.find((s) => s.id === saved && s.agent === agent);
    if (listed && listed.state !== 'ended') return listed.id;
    if (listed) {
      forgetChoice(saved);
      note = T('The session you chose has ended. Showing the session that published this instead.');
    } else if (saved && !sessions.some((s) => s.id === saved)) {
      savedChoice = saved;
      return '';
    }
    const publisher = tabPublisher();
    return publisher && publisher.state !== 'ended' ? publisher.id : '';
  }
  // byUser: the user picked it from the list, so it is remembered for this document. The tool follows the session.
  // fresh: the tab changed (the draft is saved by the caller, and nothing typed in the old tab goes with the new one)
  function choose(nextId, byUser = false, fresh = false) {
    if (pending || uploading) return;
    if (loaded && !fresh) save();
    // a question typed (or a passage attached) while no session was connected goes with the session that is picked
    const carried = loaded && !fresh && !id && (draft.text || draft.quote) ? { key: draftKey(), draft: { ...draft } } : null;
    const target = sessions.find((s) => s.id === nextId);
    id = target ? target.id : '';
    if (target && target.agent !== agent && agents.includes(target.agent)) {
      agent = target.agent; // a pick that was not listed yet turned up under another agent: that tab shows it
      tabState.agent = agent;
      saveTabs();
    }
    if (byUser) note = '';
    if (id) {
      savedChoice = '';
      savedState = '';
    }
    if (byUser && id) {
      store(chatKey, { id });
      tabState.picks[agent] = id;
      saveTabs();
    }
    closePicker();
    sendReason = target?.sendReason || 'not_connected';
    generation++;
    activeTurn = false;
    steerTurnId = null;
    lastHtml = null;
    restoreScroll = true;
    draft = load(draftKey());
    if (carried && id && !draft.text && !draft.quote && !draft.images?.length) {
      draft = { ...carried.draft, nonce: null, composeOpen: true };
      try {
        sessionStorage.removeItem(carried.key);
      } catch {}
      store(draftKey(), draft);
    }
    input.value = typeof draft.text === 'string' ? draft.text : '';
    status.textContent = '';
    showQuote();
    showImages();
    composerTouched =
      typeof draft.composeOpen === 'boolean' || Boolean(input.value || draft.quote || draft.images?.length);
    compose(draft.composeOpen ?? Boolean(input.value || draft.quote || draft.images?.length));
    loaded = true;
    box.replaceChildren();
    showDelivery([]);
    const empty = document.createElement('p');
    empty.className = 'set-hint';
    empty.textContent = T('Loading conversation…');
    if (id) box.appendChild(empty); // nothing to load with no session: the missing-session block above says what to do
    rail.dataset.agent = agent;
    view.agent = agent;
    syncTabs();
    renderSelect();
    setAvailable(false, sendReason, false, null);
    hint();
    pollChat();
  }
  async function read(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw Error(r.status);
    return r.json();
  }
  function showDelivery(deliveries = []) {
    const delivery = deliveries.at(-1),
      card = $('.article-delivery');
    waitingForReply = deliveries.some((d) =>
      [
        'queued',
        'waiting_receipt',
        'waiting_connection',
        'native_queued',
        'paused',
        'dispatching',
        'working',
        'needs_input',
        'processing_failed',
        'uncertain',
      ].includes(d.state)
    );
    window.mydashRenderDeliveries(card, deliveries, transport, id);
  }
  // a message that may not have arrived, back in the box: sent again only when the user presses Send
  $('.article-delivery').addEventListener('mydash:delivery-back', (event) => {
    if (pending || input.value.trim() || draft.quote || draft.images?.length) {
      status.textContent = T('Your draft is kept. Clear it before putting the message back.');
      return;
    }
    event.preventDefault();
    input.value = event.detail.text;
    draft.nonce = null;
    compose(true, true);
    status.textContent = T('The message is back in the box. Check the conversation first: it may have arrived.');
    input.focus();
  });
  $('.article-delivery').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-article-cancel-delivery]');
    if (!button || button.disabled) return;
    const nonce = button.dataset.nonce;
    button.disabled = true;
    try {
      const response = await fetch('/api/sessions/cancel', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, nonce, stopWaiting: button.dataset.stopWaiting === 'true' }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      await pollChat();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  // A link back to this document right after the message that published it, so the conversation shows where the document came from.
  // The message is the first assistant message within 30 minutes after publishing; failing that, the last one before it
  // (the time of each message is its time[datetime]). Only in the publisher's own conversation.
  function placeDocRef() {
    box.querySelectorAll('.fp-doc-ref').forEach((n) => n.remove());
    const at = Date.parse(data.publishedAt || '');
    if (!id || id !== data.publisher || !Number.isFinite(at)) return;
    const rows = [...box.querySelectorAll('.session-message.assistant')]
      .map((el) => ({ el, at: Date.parse(el.querySelector('time[datetime]')?.getAttribute('datetime') || '') }))
      .filter((row) => Number.isFinite(row.at));
    const found =
      rows.find((row) => row.at >= at && row.at <= at + 30 * 60 * 1000) || rows.reverse().find((row) => row.at < at);
    if (!found) return;
    const link = document.createElement('a');
    link.className = 'fp-doc-ref';
    link.href = location.pathname + location.search;
    link.textContent = T('{title} · v{v} · viewing now', { title: data.title, v: data.v });
    found.el.after(link);
  }
  async function pollChat({ recheck = false } = {}) {
    if (!id || document.hidden) return;
    const token = generation,
      target = id;
    try {
      const r = await read('/api/sessions/' + encodeURIComponent(target) + (recheck ? '?recheck=1' : ''));
      if (token !== generation) return;
      const current = sessions.find((s) => s.id === target);
      if (current && r.session.state) current.state = r.session.state;
      renderSelect();
      if (lastHtml !== r.html) {
        const atBottom = box.scrollHeight - box.clientHeight - box.scrollTop < 100;
        const scroll = box.scrollTop;
        box.innerHTML = r.html || '';
        if (!r.html) {
          const p = document.createElement('p');
          p.className = 'set-hint';
          p.textContent = T('No conversation yet.');
          box.appendChild(p);
        }
        placeDocRef();
        if (!$('.article-conversation').hidden && (!mobile.matches || rail.classList.contains('is-open'))) {
          box.scrollTop = restoreScroll
            ? (draft.scroll ?? box.scrollHeight)
            : atBottom
              ? box.scrollHeight
              : scroll;
          restoreScroll = false;
        } else restoreScroll = true;
        lastHtml = r.html;
      }
      transport = r.session.transport;
      connectionSource = r.session.connectionSource;
      activeTurn = (can('codex-app') || can('opencode-api')) && ['busy', 'needs_input'].includes(r.session.state);
      steerTurnId = r.session.steerTurnId || null;
      const details = $('[data-article-session-detail]');
      let appLink = details.querySelector('a');
      if (/^claude:\/\/code\/session_[A-Za-z0-9]{8,80}$/.test(r.session.appUrl || '')) {
        if (!appLink) {
          appLink = document.createElement('a');
          details.append(document.createElement('br'), appLink);
        }
        appLink.href = r.session.appUrl;
        appLink.textContent = T('View this shared conversation in Claude App');
      } else if (appLink) appLink.remove();
      showDelivery(r.session.deliveries);
      setAvailable(
        r.session.canSend,
        r.session.sendReason || 'not_connected',
        r.session.canConnect,
        r.session.connection
      );
      hint();
      connect();
    } catch {
      if (token !== generation) return;
      setAvailable(false, sendReason, false, null);
      hint();
      state.textContent = T('Session unavailable');
      status.textContent = T('The session is unavailable. Your draft is kept.');
    }
  }
  // Is the pane (and the page) in front of the user, so that polling it makes sense?
  const inSight = () =>
    !(
      document.hidden ||
      $('#article-conversation-pane').hidden ||
      (mobile.matches && !rail.classList.contains('is-open')) ||
      (!mobile.matches && docRoot.classList.contains('doc-rail-closed') && !rail.classList.contains('is-open'))
    );
  // Whatever "gone" was seen before the page or the pane went out of sight, and after it came back, is an old observation. Browsers
  // may suspend the timers of a background page altogether, so this cannot wait for a poll to notice: the page being hidden or
  // shown again, the pane closing or opening (the pane's own classes, the page's rail class, the layout breakpoint) reset it.
  let wasInSight = true;
  function watchSight() {
    const check = () => {
      const now = inSight();
      if (now !== wasInSight) {
        wasInSight = now;
        resetGone();
      }
    };
    document.addEventListener('visibilitychange', () => {
      wasInSight = inSight();
      resetGone();
    });
    const observer = new MutationObserver(check);
    observer.observe(rail, { attributes: true, subtree: true, attributeFilter: ['class', 'hidden'] });
    observer.observe(docRoot, { attributes: true, attributeFilter: ['class'] });
    mobile.addEventListener?.('change', check);
    wasInSight = inSight();
  }
  async function poll() {
    // (a pause in polling resets the "gone" count: see watchSight below, which does not depend on a poll running while out of sight)
    if (!inSight()) {
      resetGone();
      return;
    }
    if (polling || pending) return;
    polling = true;
    // The answer is about this tab and the pick it asked after. If either moved while it was on the way, it is discarded whole:
    // it must not replace the list, the reason or the connection of what is showing now (the next poll asks again).
    const askedAgent = agent,
      askedChoice = savedChoice,
      askedGen = goneGen;
    const stale = () => agent !== askedAgent || savedChoice !== askedChoice || goneGen !== askedGen;
    try {
      const r = await read(
        '/api/article-sessions?id=' + encodeURIComponent(data.id) + '&v=' + data.v + (askedChoice ? '&chosen=' + encodeURIComponent(askedChoice) : '')
      );
      if (stale()) return;
      if (r.scope !== undefined && data.scope && r.scope !== data.scope) {
        setAvailable(false, sendReason, false, null);
        status.textContent = T('The project folder changed. Refresh to load its current conversations.');
        return;
      }
      const rowKey = () => agents.filter(hasSessions).join() + '|' + publisherAgent();
      const before = rowKey();
      sessions = r.sessions;
      if (rowKey() !== before) fitTabs(); // an agent got (or lost) its first session here, or the publishing session showed up
      data.reason = r.reason;
      if (savedChoice) {
        // a single "gone" changes nothing the user sees: the pane keeps looking for the pick
        savedState = r.chosenState === 'gone' ? savedState : r.chosenState || savedState;
        if (r.chosenState !== 'gone') goneFirst = null;
        else if (!goneFirst || goneFirst.id !== savedChoice) goneFirst = { id: savedChoice, at: Date.now() };
        const turnedUp = r.chosenState === 'listed' && sessions.find((s) => s.id === savedChoice);
        if (turnedUp && turnedUp.state === 'ended') {
          // it turned up, but it is over (as initialId() treats a listed pick that has ended): forgotten at once, in every tab,
          // with the note, whichever agent it belongs to
          goneFirst = null;
          forgetChoice(savedChoice);
          note = T('The session you chose has ended. Showing the session that published this instead.');
        } else if (turnedUp && turnedUp.agent !== agent) {
          // it belongs to another tab: remember it there and leave this tab where it is
          tabState.picks[turnedUp.agent] = turnedUp.id;
          saveTabs();
          savedChoice = '';
          savedState = '';
        } else if (turnedUp) {
          goneFirst = null;
          choose(savedChoice); // the remembered pick turned up: it wins over the publisher (and stays remembered)
          return;
        }
        if (savedChoice && r.chosenState === 'gone' && Date.now() - goneFirst.at >= GONE_CONFIRM_MS) {
          goneFirst = null;
          forgetChoice();
          note = T('The session you chose is no longer available. Showing the session that published this instead.');
        }
      } else goneFirst = null;
      renderSelect();
      // The target never moves to another session by itself: not to a newer one, not to the latest one. What can happen here is that
      // the publisher (the default) becomes connectable while nothing is connected, nothing is waiting for a remembered pick and nothing
      // is typed: it turned up in a list that was still being indexed, or its session came back to life.
      const publisher = tabPublisher();
      if (
        !id &&
        !savedChoice &&
        publisher &&
        publisher.state !== 'ended' &&
        popup.hidden &&
        !input.value.trim() &&
        !draft.quote &&
        !draft.images?.length &&
        !form.contains(document.activeElement)
      ) {
        choose(publisher.id);
        return;
      }
      if (id && !sessions.some((s) => s.id === id)) {
        setAvailable(false, sendReason, false, null);
      } else if (id) await pollChat();
    } catch {
      if (stale()) return;
      setAvailable(false, sendReason, false, null);
      status.textContent = T('The session is unavailable. Your draft is kept.');
    } finally {
      polling = false;
    }
  }
  input.addEventListener('input', () => {
    draft.nonce = null;
    composerTouched = true;
    draft.composeOpen = true;
    save();
  });
  box.addEventListener(
    'scroll',
    () => {
      if (!restoreScroll) save();
    },
    { passive: true }
  );
  window.addEventListener('pagehide', save);
  document.addEventListener('selectionchange', () => {
    const s = getSelection(),
      sheet = document.querySelector('.sheet');
    if (s && !s.isCollapsed && sheet?.contains(s.anchorNode) && sheet.contains(s.focusNode)) {
      selection = s.toString().slice(0, 3000);
      $('.article-selection').hidden = !selection.trim();
      $('.article-selection blockquote').textContent = selection;
    }
  });
  $('[data-article-clear-selection]').addEventListener('click', () => {
    selection = '';
    $('.article-selection').hidden = true;
  });
  $('[data-article-quote]').addEventListener('click', () => {
    if (pending) return;
    if (!selection) {
      status.textContent = T('Select a passage in the document first.');
      return;
    }
    compose(true, true);
    draft.quote = selection;
    selection = '';
    $('.article-selection').hidden = true;
    status.textContent = T('Article passage attached. Now write your question.');
    draft.nonce = null;
    showQuote();
    save();
    input.focus({ preventScroll: true });
  });
  $('[data-article-unquote]').addEventListener('click', () => {
    if (pending) return;
    draft.quote = '';
    draft.nonce = null;
    showQuote();
    save();
  });
  function showImages() {
    draft.images = (Array.isArray(draft.images) ? draft.images : [])
      .filter((image) => /^[a-f0-9]{40}$/.test(image.id || ''))
      .slice(0, 4);
    const preview = $('.article-image-preview');
    preview.replaceChildren();
    preview.hidden = !draft.images.length;
    for (const image of draft.images) {
      const tile = document.createElement('div'),
        img = document.createElement('img'),
        remove = document.createElement('button');
      img.src = '/api/session-images/' + image.id;
      img.alt = image.name || T('Image');
      remove.type = 'button';
      remove.className = 'act';
      remove.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#fp_i_close"/></svg>';
      remove.dataset.removeImage = image.id;
      remove.setAttribute('aria-label', T('Remove image {name}', { name: image.name || T('Image') }));
      remove.addEventListener('click', () => {
        if (pending || uploading) return;
        fetch('/api/sessions/images/discard', {
          method: 'POST',
          headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, image: image.id }),
        }).catch(() => {});
        draft.images = draft.images.filter((x) => x.id !== image.id);
        draft.nonce = null;
        showImages();
        save();
        setAvailable(available);
      });
      tile.append(img, remove);
      preview.append(tile);
    }
  }
  async function addImages(files) {
    if (pending || uploading || !available || !takesImages() || !files.length) return;
    if (files.length + (draft.images?.length || 0) > 4) {
      status.textContent = T('You can attach up to 4 images.');
      return;
    }
    if (files.some((file) => file.size > 5 * 1024 * 1024)) {
      status.textContent = T('Each image must be 5 MB or smaller.');
      return;
    }
    uploading = true;
    setAvailable(available);
    switchButton.disabled = true;
    status.textContent = T('Uploading images…');
    try {
      for (const file of files) {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(Error(T('Could not read this image.')));
          reader.readAsDataURL(file);
        });
        const response = await fetch('/api/sessions/images', {
          method: 'POST',
          headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, name: file.name, data }),
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error);
        draft.images ||= [];
        draft.images.push(result.image);
        draft.nonce = null;
        draft.composeOpen = true;
        composerTouched = true;
        showImages();
        save();
      }
      compose(true);
      status.textContent = T('Images attached. Send them with a message or on their own.');
    } catch (error) {
      status.textContent = error.message || T('Could not upload this image.');
    } finally {
      uploading = false;
      $('#article-image-files').value = '';
      renderSelect();
      setAvailable(available);
    }
  }
  $('[data-article-add-image]').addEventListener('click', () => $('#article-image-files').click());
  $('#article-image-files').addEventListener('change', (event) => addImages([...event.target.files]));
  input.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files || [])].filter((file) => file.type.startsWith('image/'));
    if (files.length && available && takesImages()) {
      event.preventDefault();
      addImages(files);
    }
  });
  $('[data-article-copy]').addEventListener('click', async () => {
    if (!input.value.trim()) {
      status.textContent = T('Write your question first.');
      input.focus({ preventScroll: true });
      return;
    }
    const question = (draft.quote ? '> ' + draft.quote + '\n\n' : '') + input.value;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(question);
      else {
        const copy = document.createElement('textarea');
        copy.value = question;
        copy.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
        rail.appendChild(copy);
        try {
          copy.select();
          if (!document.execCommand('copy')) throw Error();
        } finally {
          copy.remove();
          input.focus({ preventScroll: true });
        }
      }
      status.textContent = T('Question copied. Paste it into your original {agent} conversation to send.', {
        agent: agentName(),
      });
    } catch {
      status.textContent = T('Could not copy. Select the question and copy it manually.');
    }
  });
  input.title = T('Enter to send, Shift+Enter for a new line.');
  input.addEventListener('keydown', (e) => {
    // IME confirmation can report keyCode 229 after composition ends in Safari.
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (e.repeat || input.disabled || input.readOnly || send.disabled) return;
    form.requestSubmit(send);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitMessage();
  });
  steer.addEventListener('click', () => {
    if (available && steer.dataset.turnId) submitMessage(steer.dataset.turnId);
  });
  async function submitMessage(expectedTurnId = null) {
    if (pending || uploading || !writable() || !id || (!input.value.trim() && !draft.images?.length)) return;
    const payload = JSON.stringify({
      text: input.value,
      quote: draft.quote || '',
      comment: draft.comment || null,
      images: (draft.images || []).map((image) => image.id),
      ...(expectedTurnId ? { expectedTurnId } : {}),
    });
    if (draft.payload !== payload) {
      draft.nonce = newId();
      draft.payload = payload;
    }
    draft.nonce ||= newId();
    save();
    const text = input.value,
      quote = draft.quote || '',
      target = id;
    pending = true;
    setAvailable(available);
    switchButton.disabled = true;
    input.readOnly = true;
    status.textContent = T('Sending…');
    try {
      const r = await fetch('/api/sessions/send', {
        method: 'POST',
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: target,
          text,
          quote,
          comment: draft.comment || null,
          nonce: draft.nonce,
          images: (draft.images || []).map((image) => image.id),
          article: { id: data.id, v: data.v, file: data.file },
          ...(expectedTurnId ? { expectedTurnId } : {}),
        }),
      });
      const result = await r.json();
      if (!r.ok) throw Error(result.error || T('That did not work. Try again in a moment.'));
      input.value = '';
      draft = {};
      showQuote();
      showImages();
      save();
      status.textContent = ['codex-app', 'claude-remote', ...OWN_INTERFACE].includes(result.transport)
        ? ''
        : T('Handed to the terminal. Waiting for the conversation to update.');
      waitingForReply = true;
      await pollChat();
    } catch (error) {
      save();
      status.textContent =
        error.message || T('Check the terminal before retrying. The previous delivery may have reached it.');
    } finally {
      pending = false;
      input.readOnly = false;
      renderSelect();
      setAvailable(available);
    }
  }
  // what the pane's own tabs and buttons call into (the pane itself is above)
  function enterChat(resuming) {
    if (resuming && loaded) pollChat();
    requestAnimationFrame(() => {
      if (lastHtml !== null) {
        box.scrollTop = draft.scroll ?? box.scrollHeight;
        restoreScroll = false;
      }
    });
  }
  hooks.leaveChat = () => {
    if (loaded) save();
    closePicker();
  };
  hooks.enterChat = (resuming) => enterChat(resuming);
  // a click (or arrow key) on another agent's tab: save what is typed here, then show that agent's session. Returns whether it changed.
  hooks.switchAgent = (name) => {
    if (!agents.includes(name) || name === agent || pending || uploading) return false;
    if (loaded) save();
    closePicker();
    agent = name;
    tabState.agent = name;
    saveTabs();
    savedChoice = '';
    savedState = '';
    note = '';
    // nothing is picked for the user: an agent tab with no remembered pick (and no publisher session of its own) asks them to choose
    choose(initialId(), false, true);
    return true;
  };
  hooks.beforeClose = () => {
    closePicker();
    save();
  };
  hooks.pollChat = () => pollChat();
  hooks.focusComposer = () => {
    compose(true, true);
    input.focus({ preventScroll: true });
  };
  // "Ask <agent>" in the selection toolbar (app.js): attach the passage to the publishing agent's conversation
  document.addEventListener('mydash:ask-selection', (e) => {
    if (pending || !e.detail?.quote) return;
    // the passage goes to the conversation that is connected (the publisher's, or the one the user chose); with none connected it is kept in the question
    selection = e.detail.quote;
    $('[data-article-quote]').click();
    // the floating toolbar hides itself, so focus returns to the toolbar's rail button (the phone bar's Ask on phones) when the drawer closes
    open('conversation', (phoneDoc.matches ? document.querySelector('[data-article-open="conversation"]') : toolButton) || e.detail.trigger);
    input.focus({ preventScroll: true });
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.cm-agent');
    if (!b || pending) return;
    if (
      Number(b.dataset.commentVersion) !== data.v ||
      (b.dataset.commentFile && b.dataset.commentFile !== data.file)
    ) {
      open('conversation', b);
      status.textContent = T('Open the comment’s version and file before sending it.');
      return;
    }
    if (!sessions.some((s) => s.id === id)) {
      open('conversation', b);
      status.textContent = T('Choose a session to continue.');
      return;
    }
    const card = b.closest('.cm-item');
    if (input.value.trim()) {
      open('conversation', b);
      status.textContent = T('Your draft is kept. Clear it before adding a comment.');
      return;
    }
    input.value = card.querySelector(':scope > p')?.textContent || '';
    draft.quote = card.querySelector('blockquote')?.textContent || '';
    compose(true, true);
    draft.comment = b.dataset.comment;
    draft.nonce = null;
    showQuote();
    save();
    open('conversation', b);
    input.focus({ preventScroll: true });
  });
  migrateChoice();
  agent = initialAgent();
  choose(initialId());
  if (savedChoice) poll();
  size();
  watchSight();
  setInterval(poll, 3000);
})();

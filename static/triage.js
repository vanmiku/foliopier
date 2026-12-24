// 「需要你」的原地处理：首页横带、项目页横带和 /needs 页（docs/design/unified-redesign.md 第 5.2、5.3 节）。
//   · 展开、收起：li.fp-needs-item[data-inline] 里的 [data-expand] 控制 .fp-needs-form；第一次展开提问时 mountPromptForm（static/prompt-form.js）；
//   · 待办：勾选走 POST /api/todo（和文档页的待办一样），失败了退回去，错误写在条目里；
//   · 答完、在别处答了、排队或等确认：onSettled 拿掉这一项，再拉一次最新的列表（app.js refreshList）；
//   · 列表刷新时（SSE 推来的 response / change），展开着的提问表单整块留下（草稿、焦点都在），见 mydashTriage.collect / restore；
//   · 键盘只在首页和 /needs 上生效，焦点在输入框里时不响应：J/K 移动，⏎ 打开，A 展开并聚焦第一个选项，1–9 选第 N 个选项，Esc 收起。
(() => {
  const T = (key, vars) => {
    let s = (window.__T && window.__T[key]) || key;
    if (s.includes('@@')) s = s.slice(0, s.indexOf('@@'));
    if (s.includes('|')) { const [one, other] = s.split('|'); s = vars && Number(vars.n) === 1 ? one : other; }
    return vars ? s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all)) : s;
  };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  // 有模态层开着（<dialog>，或文档页抽屉这种 role=dialog aria-modal=true 的 div；手机项目栏弹层 #side 不算）：单键快捷键不穿过去
  const modalOpen = () => $$('dialog[open], [aria-modal="true"]:not(#side)').some(d => !d.hidden && d.getClientRects().length > 0);
  const page = document.body.className.replace(/^.*page-(\w+).*$/, '$1');
  const toast = msg => window.mydashToast?.(msg);
  const keyOf = li => li ? `${li.dataset.kind}:${li.dataset.promptId || li.dataset.todoId || li.dataset.approvalId || li.dataset.setupId || ''}` : '';
  const formOf = li => li && $(':scope > .fp-needs-form', li);
  const linkOf = li => li && $('a.fp-needs-title, a.fp-needs-link', li);
  // 展开后焦点去哪：选择题的第一个选项、待办的第一项；计划先落在计划正文上（读完再按按钮，不会一按就批准）
  const firstControl = form => form && $('.pr-q input:not([type=text]):not(:disabled), .fp-todo-row input:not(:disabled), .fp-plan-peek, .pr-acts [data-act]:not(:disabled)', form);

  function setOpen(li, open) {
    const form = formOf(li), btn = $('[data-expand]', li);
    if (!form || !btn) return;
    form.hidden = !open;
    li.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
    const label = $(':scope > span', btn);
    if (label) { btn.dataset.label ||= label.textContent; label.textContent = open ? T('Collapse@@needs') : btn.dataset.label; }
    const list = li.closest('.fp-needs-list');
    list?.classList.toggle('has-open', Boolean(list.querySelector(':scope > .fp-needs-item.is-open')));
    if (open && li.dataset.kind === 'prompt' && form.dataset.pr && window.mountPromptForm) {
      let data = null; try { data = JSON.parse(form.dataset.pr); } catch {}
      if (data) window.mountPromptForm(form, data, { onSettled: state => settled(form, state) });
    }
  }

  // 答完（或在别处处理了）：这一项马上拿掉；其余情况（排队、等确认、状态变了）交给服务端重新算这一项还能不能原地答
  function settled(form, state) {
    const li = form.closest('.fp-needs-item');
    if (li && ['answered', 'released', 'handled'].includes(state)) {
      const list = li.closest('.fp-needs-list');
      li.remove();
      list?.classList.toggle('has-open', Boolean(list.querySelector(':scope > .fp-needs-item.is-open')));
    }
    if (window.mydashRefreshList) window.mydashRefreshList().catch?.(() => {});
    else if (state !== 'answered') location.reload();
  }

  function setCurrent(li, focus = false) {
    for (const x of $$('.fp-needs-item.is-current')) if (x !== li) x.classList.remove('is-current');
    if (!li) return;
    li.classList.add('is-current');
    if (focus) {
      ($('a.fp-needs-title, a.fp-needs-link, [data-setup]', li) || li).focus?.({ preventScroll: true });
      li.scrollIntoView({ block: 'nearest' });
    }
  }

  // 展开 / 收起
  document.addEventListener('click', e => {
    const b = e.target.closest('.fp-needs-item [data-expand]'); if (!b) return;
    const li = b.closest('.fp-needs-item'), open = !li.classList.contains('is-open');
    setOpen(li, open); setCurrent(li);
    // 键盘按下按钮（不是鼠标点）时，焦点跟进表单
    if (open && e.detail === 0) firstControl(formOf(li))?.focus({ preventScroll: true });
  });
  // 原地表单是 <form>：回车不提交、不跳页（提问的表单在 mountPromptForm 里也拦了一次）
  document.addEventListener('submit', e => { if (e.target.closest?.('.fp-needs-form')) e.preventDefault(); });

  // 待办：勾上 / 取消，和文档页一样走 POST /api/todo
  document.addEventListener('change', async e => {
    const box = e.target.closest?.('.fp-needs-todo .fp-todo-row input[type=checkbox]');
    if (!box) return;
    const li = box.closest('.fp-needs-item'), form = box.closest('.fp-needs-todo'), msg = $('[data-pr-status]', form);
    const on = box.checked;
    window.mydashHoldList?.(true);
    try {
      const r = await fetch('/api/todo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify({ id: li.dataset.todoId, v: Number(form.dataset.v), key: box.dataset.k, done: on }) });
      if (!r.ok) throw new Error(String(r.status));
      if (msg) { msg.hidden = true; msg.textContent = ''; }
      if (on && !$('.fp-todo-rest', form) && $$('.fp-todo-row input', form).every(x => x.checked)) toast(T('All done'));
    } catch {
      box.checked = !on;
      if (msg) { msg.textContent = T('That did not work. Try again in a moment.'); msg.hidden = false; } else toast(T('That did not work. Try again in a moment.'));
    } finally {
      window.mydashHoldList?.(false);
      window.mydashRefreshList?.().catch?.(() => {});
    }
  });

  // /needs 的项目、/sessions 的项目和 agent 下拉框：选了就换（没有脚本时表单里有「显示」按钮）
  document.addEventListener('change', e => {
    const sel = e.target.closest?.('[data-needs-project], [data-auto-submit]'); if (!sel?.form) return;
    const q = new URLSearchParams([...new FormData(sel.form)].filter(([, v]) => v)).toString();
    location.href = `${sel.form.getAttribute('action')}${q ? `?${q}` : ''}`;
  });

  // ---------- 键盘 ----------
  const typing = el => Boolean(el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName)
    || (el.tagName === 'INPUT' && !/^(radio|checkbox|button|submit|reset)$/i.test(el.type))));
  function answer(li) {
    if (!li.hasAttribute('data-inline')) {
      const a = linkOf(li);
      if (a) location.href = a.href; else $('[data-setup]', li)?.focus({ preventScroll: true });
      return;
    }
    setOpen(li, true);
    firstControl(formOf(li))?.focus({ preventScroll: true });
    li.scrollIntoView({ block: 'nearest' });
  }
  function pick(li, n) {
    if (li.dataset.kind !== 'prompt' || !li.hasAttribute('data-inline')) return false;
    if (!li.classList.contains('is-open')) setOpen(li, true);
    const form = formOf(li), active = document.activeElement;
    const fs = (form.contains(active) && active.closest('.pr-q')) || $('.pr-q', form);
    const input = fs && $$(':scope > .ap-body > .ap-opt > input', fs)[n - 1];
    if (!input || input.disabled) return false;
    if (input.value === '__other__') {
      if (!input.checked) input.click();
      $('.ap-other-text', fs)?.focus();
      return true;
    }
    if (input.type === 'checkbox' || !input.checked) input.click();
    input.focus({ preventScroll: true });
    return true;
  }
  document.addEventListener('keydown', e => {
    if (page !== 'home' && page !== 'needs') return;
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || typing(e.target) || modalOpen()) return;
    // J/K 在「Agent 在等你」和展开了的待办之间走：折叠着的「你的待办」「搁置」里的行不算
    const folded = li => { for (let d = li.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) if (!d.open) return true; return false; };
    const list = $$('.fp-needs-item').filter(li => li.getClientRects().length && !folded(li));
    if (!list.length) return;
    const cur = list.find(li => li.classList.contains('is-current'));
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'j' || key === 'k') {
      e.preventDefault();
      const i = list.indexOf(cur);
      const next = i < 0 ? (key === 'j' ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, i + (key === 'j' ? 1 : -1)));
      setCurrent(list[next], true);
    } else if (key === 'Enter') {
      if (!cur || e.target.closest('a, button, input, select, textarea, label, summary')) return;
      const a = linkOf(cur); if (a) { e.preventDefault(); location.href = a.href; }
    } else if (key === 'a') {
      e.preventDefault();
      const li = cur || list[0]; setCurrent(li); answer(li);
    } else if (/^[1-9]$/.test(key)) {
      if (cur && pick(cur, Number(key))) e.preventDefault();
    } else if (key === 'Escape') {
      const li = e.target.closest?.('.fp-needs-item.is-open'); if (!li) return;
      e.preventDefault(); setOpen(li, false); $('[data-expand]', li)?.focus({ preventScroll: true });
    }
  });
  // Esc 在「其他」输入框、计划修改意见里也能收起（上面那个只管不在输入框里的时候）
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !typing(e.target) || $('dialog[open]')) return;
    const li = e.target.closest?.('.fp-needs-item.is-open'); if (!li) return;
    e.preventDefault(); setOpen(li, false); $('[data-expand]', li)?.focus({ preventScroll: true });
  });

  // ---------- 列表刷新（app.js refreshList 换掉 #main）前后：展开着的留着 ----------
  // 提问：整块表单节点搬回新列表（草稿、选中、事件都在）；只有服务端这次还给了原地表单（data-inline）才搬，否则以服务端为准。
  // 待办：用新列表里的（勾选状态以服务端为准），只是照旧展开，焦点回到同一项。
  window.mydashTriage = {
    collect(main) {
      const active = document.activeElement;
      const open = $$('.fp-needs-item.is-open', main).map(li => ({
        key: keyOf(li), kind: li.dataset.kind, form: formOf(li),
        focusK: li.contains(active) ? active.dataset?.k || null : null,
      }));
      return { open, current: keyOf($('.fp-needs-item.is-current', main)) };
    },
    restore(main, keep) {
      if (!keep) return;
      const find = key => $$('.fp-needs-item', main).find(li => keyOf(li) === key);
      for (const k of keep.open) {
        const li = find(k.key);
        if (!li || !li.hasAttribute('data-inline') || li.dataset.kind !== k.kind) continue;
        const fresh = formOf(li);
        if (k.kind === 'prompt' && fresh && k.form && fresh.id === k.form.id) fresh.replaceWith(k.form);
        setOpen(li, true);
        if (k.focusK) $$('.fp-todo-row input', li).find(x => x.dataset.k === k.focusK)?.focus({ preventScroll: true });
      }
      if (keep.current) setCurrent(find(keep.current));
    },
  };
})();

'use strict';

// Runs inside the existing transparent pet window.
function installDesktopReply() {
  const api = window.petDesktopReply;
  const bubble = document.getElementById('pet-bubble');
  if (!api || !bubble || window.__petOpenReply) return;
  const style = document.createElement('style');
  style.textContent = `
    #pet-reply-card { position:fixed; z-index:100001; color:#183848;
      font:14px/1.45 system-ui,"Microsoft YaHei",sans-serif; box-sizing:border-box; }
    .stage-mode body > #pet-reply-card:not([hidden]) {
      display:block; pointer-events:auto; }
    #pet-reply-card[hidden],#pet-reply-card [hidden] { display:none!important; }
    #pet-reply-card { width:min(344px,calc(100vw - 16px)); max-height:calc(100vh - 16px); overflow:auto;
      padding:12px; border-radius:12px; background:#f5fafd; box-shadow:0 5px 18px #19374d38; }
    #pet-reply-card header,#pet-reply-card .reply-row { display:flex; align-items:center; gap:8px; }
    #pet-reply-card header { justify-content:space-between; margin-bottom:8px; }
    #pet-reply-card h2 { margin:0; font-size:14px; font-weight:650; color:inherit; }
    #pet-reply-card button { color:inherit; font:inherit; border:0; border-radius:6px; padding:5px 8px;
      cursor:pointer; background:#e5f1f8; white-space:nowrap; }
    #pet-reply-card button:hover { background:#d7eaf5; }
    #pet-reply-card button:disabled { opacity:.55; cursor:default; }
    #pet-reply-card [aria-pressed=true] { background:#cbe4f2; font-weight:650; }
    #pet-reply-card button[type=submit] { background:#246681; color:#fff; min-height:34px; }
    #pet-reply-card button[type=submit]:hover { background:#1c5870; }
    #pet-reply-card .reply-mode { margin-bottom:8px; }
    #pet-reply-card input { box-sizing:border-box; flex:1; min-width:0; min-height:34px; padding:4px 8px;
      border:1px solid #9cb9c8; border-radius:6px; font:inherit; background:#fff; color:#183848; }
    #pet-reply-card input::placeholder { color:#4c6979; }
    #pet-reply-card ::selection { background:#cbe4f2; color:#183848; }
    #pet-reply-card :focus-visible { outline:2px solid #167096; outline-offset:2px; }
    #pet-reply-note { margin:6px 0 0; color:#425e6d; font-size:12px; overflow-wrap:anywhere; }
    #pet-reply-note[data-error] { color:#873621; }
  `;
  document.head.append(style);
  const card = document.createElement('form');
  card.id = 'pet-reply-card';
  card.dataset.petReply = '';
  card.setAttribute('aria-labelledby', 'pet-reply-title');
  card.hidden = true;
  card.innerHTML = '<header><h2 id="pet-reply-title">和大肥鱼说一句</h2><button id="pet-reply-close" type="button">关闭</button></header>'
    + '<div class="reply-row reply-mode" role="group" aria-label="消息发送到"><button id="pet-reply-chat" type="button" aria-pressed="true">聊一句</button>'
    + '<button id="pet-reply-screen" type="button" aria-pressed="false">问画面</button></div>'
    + '<div class="reply-row"><input id="pet-reply-input" aria-label="聊天消息" maxlength="2000" autocomplete="off" spellcheck="false">'
    + '<button id="pet-reply-send" type="submit">发送</button></div><p id="pet-reply-note" role="status"></p>';
  document.body.append(card);
  const item = id => document.getElementById('pet-reply-' + id);
  const input = item('input'), note = item('note'), modes = card.querySelector('.reply-mode');
  let watching = false, mode = 'chat', generation = 0, opening = false, pending = false, composing = false;
  let feedback = '';

  function place() {
    if (card.hidden) return;
    const rect = bubble.getBoundingClientRect();
    const bottom = innerHeight - card.offsetHeight - 10;
    const top = bubble.style.opacity === '1' ? (rect.bottom < innerHeight / 2 ? rect.bottom + 8 : rect.top - card.offsetHeight - 8) : bottom;
    card.style.left = Math.max(8, (innerWidth - card.offsetWidth) / 2) + 'px';
    card.style.top = Math.max(5, Math.min(bottom, top)) + 'px';
  }
  function paint() {
    modes.hidden = !watching && mode !== 'screen';
    item('chat').setAttribute('aria-pressed', String(mode === 'chat'));
    item('screen').setAttribute('aria-pressed', String(mode === 'screen'));
    item('chat').disabled = pending;
    item('screen').disabled = pending || !watching;
    item('send').disabled = pending || !input.value.trim() || (mode === 'screen' && !watching);
    input.readOnly = pending;
    input.placeholder = mode === 'screen' ? '想问共享画面的什么？' : watching ? '共享中，也可以直接问画面' : '想跟她说什么？';
    input.setAttribute('aria-label', mode === 'screen' ? '画面问题' : '聊天消息');
    const unavailable = mode === 'screen' && !watching;
    note.textContent = feedback || (pending ? '发送中…' : unavailable ? '共享已结束，可以切回「聊一句」。' : '回车发送 · Esc 关闭');
    note.toggleAttribute('data-error', Boolean(feedback || unavailable));
    place();
  }
  function close(notify = true) {
    if (card.hidden && !opening) return;
    generation++;
    opening = pending = composing = false;
    feedback = '';
    input.value = '';
    card.hidden = true;
    window.__petHoldBubble?.(false);
    if (notify) api.end();
    paint();
  }
  async function open() {
    if (!card.hidden) { input.focus(); return; }
    if (opening) return;
    const ticket = ++generation;
    opening = true;
    try {
      watching = (await api.begin()).watching;
      if (ticket !== generation) return;
      card.hidden = false;
      mode = 'chat';
      window.__petHoldBubble?.(true);
      paint();
      input.focus({ preventScroll: true });
    } catch { /* The stage may have closed while acquiring focus. */ }
    finally { if (ticket === generation) opening = false; }
  }
  function choose(next) { mode = next; feedback = ''; paint(); input.focus(); }
  item('close').addEventListener('click', () => close());
  item('chat').addEventListener('click', () => choose('chat'));
  item('screen').addEventListener('click', () => choose('screen'));
  input.addEventListener('input', () => { feedback = ''; paint(); });
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; });
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (composing || event.isComposing || event.keyCode === 229)) event.preventDefault();
    if (event.key === 'Escape' && !composing && !event.isComposing) { event.preventDefault(); close(); }
  });
  card.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending || composing || item('send').disabled) return;
    const ticket = generation;
    pending = true; feedback = ''; paint();
    try {
      await api.send(mode, input.value.trim());
      if (ticket !== generation) return;
      input.value = '';
      close();
    } catch (error) {
      if (ticket !== generation) return;
      pending = false;
      feedback = error.message.replace(/^Error invoking remote method 'pet:reply-send': (?:Error: )?/u, '');
      paint();
      input.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!card.hidden && event.target instanceof Element && !event.target.closest('[data-pet-reply]')) close();
  });
  window.addEventListener('resize', place);
  new ResizeObserver(place).observe(bubble);
  api.onWatch(value => { watching = value; paint(); });
  api.onDismiss(() => close(false));
  window.__petOpenReply = open;
}

module.exports = { DESKTOP_REPLY_JS: `(${installDesktopReply.toString()})()` };

'use strict';

(() => {
  const get = id => document.getElementById(id);
  const page = get('pageSchedule'), reminders = get('scheduleRemindersView'), view = get('scheduleCommissionsView');
  const remindersButton = get('scheduleRemindersTab'), commissionButton = get('scheduleCommissionsTab');
  const enabled = get('commissionEnabled'), list = get('commissionList'), filter = get('commissionFilter');
  const invoke = window.petManager.commissions;
  const fmt = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const states = { pending: '待确认', following: '跟进中', paused: '已暂停', completed: '已完成', cancelled: '已取消', expired: '已过期' };
  const deliveries = { waiting: '等待汇报', claimed: '准备汇报', displayed: '已展示', skipped: '已跳过', uncertain: '展示不确定' };
  const reasons = { expired: '已过汇报时限', deadline: '已到截止时间', stopped: '已打断', restart: '上次退出前未确认', 'not-shown': '未能显示', error: '汇报失败',
    pause: '委托已暂停', cancel: '委托已取消', complete: '事项已完成', reschedule: '跟进时间已变更', dismiss: '已撤掉汇报' };
  const results = { ended: '回合已结束，结果未确认', success: '已完成', failed: '未完成', 'needs-user': '等待主人决定' };
  const actions = { pause: '暂停', resume: '恢复', cancel: '取消委托', complete: '记为完成', dismiss: '撤掉汇报' };
  let current, revision = 0, busy = false;
  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const feedback = (text, bad = false) => {
    const el = get('commissionFeedback'); el.textContent = text; el.classList.toggle('bad', bad);
  };
  function isCurrent(item) { return ['pending', 'following', 'paused'].includes(item.state) || ['waiting', 'claimed'].includes(item.delivery); }
  function itemRow(item) {
    const row = node('li');
    row.dataset.commission = item.number;
    const head = node('div', '', 'row');
    head.append(node('strong', `${item.number}号 · ${item.target}`), node('span', states[item.state], 'commission-state'));
    row.append(head);
    const lines = [];
    if (item.followAt != null) lines.push((!item.oldDelivery && item.delivery === 'displayed' ? '跟进时间' : '约定跟进') + ' ' + fmt.format(item.followAt));
    if (item.deadlineAt != null && (item.kind === 'followup' || item.state !== 'completed')) lines.push((item.kind === 'dsh' ? '盯办到期' : '截止') + ' ' + fmt.format(item.deadlineAt));
    if (item.result) lines.push(results[item.result]);
    if (lines.length) row.append(node('p', lines.join(' · '), 'hint'));
    if (item.delivery) row.append(node('p', `${item.oldDelivery ? '上次汇报' : '汇报'}：${deliveries[item.delivery]}${reasons[item.deliveryReason] ? ' · ' + reasons[item.deliveryReason] : ''}`, 'hint'));
    else if (item.kind === 'dsh' && item.state === 'following') row.append(node('p', item.turn == null ? '等这个会话开始下一轮' : '等待该回合结束', 'hint'));
    if (item.reason === 'source-lost') row.append(node('p', '找不到原 DSH 会话。确认会话恢复后，可以重新开始盯办。', 'hint'));
    if (item.kind === 'dsh') {
      const details = node('details');
      details.append(node('summary', '查看来源'), node('p', `DSH 会话尾号 ${item.sessionCode} · ${item.turn == null ? '绑定下一轮' : '第' + item.turn + '轮'}`));
      details.dataset.source = item.number;
      row.append(details);
    }
    const allowed = item.state === 'following' ? ['pause', ...(item.kind === 'followup' ? ['complete'] : []), 'cancel']
      : item.state === 'paused' ? ['resume', ...(item.kind === 'followup' ? ['complete'] : []), 'cancel']
        : item.state === 'pending' ? ['cancel'] : item.state === 'completed' && ['waiting', 'claimed'].includes(item.delivery) ? ['dismiss'] : [];
    if (allowed.length) {
      const controls = node('div', '', 'field');
      for (const action of allowed) {
        const button = node('button', actions[action]);
        button.type = 'button'; button.dataset.action = action; button.dataset.item = item.number;
        button.setAttribute('aria-label', `${actions[action]}${item.number}号委托`);
        button.addEventListener('click', () => mutate(action, { id: item.id, revision: item.revision }, `已${actions[action]}。`));
        controls.append(button);
      }
      row.append(controls);
    }
    return row;
  }
  function render(data) {
    current = data;
    enabled.checked = data.enabled;
    enabled.disabled = !data.available;
    get('commissionDsh').textContent = data.enabled ? data.selected ? `当前可盯办：${data.selected}` : ({
      off: '需要盯 DSH 时，先在「DSH 联动」启用会话跟随。',
      unavailable: 'DSH 会话观察暂不可用，可打开「DSH 联动」检查状态。',
      choose: '有多个 DSH 主会话，请在「DSH 联动」锁定要盯的会话。',
      waiting: '尚未选中可盯办的 DSH 主会话。',
    })[data.dsh] || '' : '';
    get('commissionDshLink').hidden = !data.enabled || data.dsh === 'ready';
    const items = data.items.filter(item => isCurrent(item) === (filter.value === 'active'));
    const focus = list.contains(document.activeElement) ? document.activeElement.dataset : {};
    const openSources = new Set([...list.querySelectorAll('details[open]')].map(el => el.dataset.source));
    const message = !data.available ? '委托库暂不可用，请检查桌宠数据目录。' : filter.value === 'history' ? '还没有结束的委托。'
      : data.enabled ? '还没有委托。试试对大肥鱼说：「明天18:30问我报告进度」。' : '启用临时委托后，就可以在聊天里交代委托。';
    list.replaceChildren(...(items.length ? items.map(itemRow) : [node('li', message, 'hint')]));
    for (const el of list.querySelectorAll('details')) el.open = openSources.has(el.dataset.source);
    if (focus.item && focus.action) (list.querySelector(`[data-item="${focus.item}"][data-action="${focus.action}"]`) || filter).focus({ preventScroll: true });
  }
  async function load() {
    if (busy || view.hidden || !page.checked) return;
    const ticket = ++revision;
    try { const data = await invoke('list'); if (ticket === revision) render(data); }
    catch { if (ticket === revision) feedback('暂时读不到委托，切换到「提醒」后再打开「委托」重试。', true); }
  }
  async function mutate(action, value, success) {
    if (busy) return;
    busy = true; revision++;
    view.setAttribute('aria-busy', 'true');
    try { render(await invoke(action, value)); feedback(success); }
    catch { if (current) render(current); feedback('委托状态可能已变化，已重新核对。', true); }
    finally { busy = false; view.setAttribute('aria-busy', 'false'); void load(); }
  }
  function choose(commissions) {
    reminders.hidden = commissions; view.hidden = !commissions;
    get('scheduleAdd').hidden = commissions;
    remindersButton.setAttribute('aria-pressed', String(!commissions));
    commissionButton.setAttribute('aria-pressed', String(commissions));
    if (commissions) void load();
  }
  remindersButton.addEventListener('click', () => choose(false));
  commissionButton.addEventListener('click', () => choose(true));
  get('commissionOpenDsh').addEventListener('click', () => {
    const tab = get('pageDsh');
    tab.click();
    tab.focus();
  });
  enabled.addEventListener('change', () => mutate('enable', { enabled: enabled.checked }, enabled.checked ? '临时委托已开启。' : '临时委托已关闭。'));
  filter.addEventListener('change', () => { if (current) render(current); });
  page.addEventListener('change', load);
  window.petManager.onCommissionsChanged(load);
})();

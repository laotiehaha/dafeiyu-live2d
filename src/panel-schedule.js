(() => {
  const get = id => document.getElementById(id);
  const page = get('pageSchedule'), list = get('scheduleList'), filter = get('scheduleFilter');
  const form = get('scheduleForm'), title = get('scheduleText'), time = get('scheduleTime'), repeat = get('scheduleRepeat');
  const save = get('scheduleSave'), cancelEdit = get('scheduleEditCancel'), feedback = get('scheduleFeedback');
  const voice = get('scheduleVoice');
  const invoke = window.petManager.schedule;
  const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  let selected, alert, busy = false, voiceBusy = false, revision = 0;

  function tell(text, error = false) {
    feedback.textContent = text;
    feedback.className = error ? 'hint bad' : 'hint';
  }

  function explain(error) { tell(error.message.replace(/^Error invoking remote method '[^']+': Error: /u, ''), true); }

  function localInput(timestamp) {
    const date = new Date(timestamp);
    const pad = value => String(value).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function edit(item, focus = false) {
    selected = item;
    title.value = item?.title || '';
    time.value = localInput(item?.due_at || Date.now() + 600000);
    repeat.value = item?.repeat || 'once';
    get('scheduleEditorTitle').textContent = item ? '编辑提醒' : '新建提醒';
    save.textContent = item ? '保存修改' : '保存提醒';
    cancelEdit.hidden = !item;
    if (focus) { form.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); title.focus(); }
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function change(action, value, message, after) {
    if (busy) return;
    busy = true;
    save.disabled = true;
    try {
      await invoke(action, value);
      after?.();
      tell(message);
      await load();
    } catch (error) { explain(error); }
    finally { busy = false; save.disabled = false; }
  }

  function reviewDetails(item, available) {
    const review = item.review;
    if (!item.reviewSource && !review) return null;
    const details = document.createElement('details');
    details.open = review?.state === 'proposed';
    details.append(element('summary', details.open ? '公开时间可能有变 · 待确认' : '公开事件复核'));
    const state = {
      queued: '将在 ' + (review ? dateFormat.format(new Date(review.reviewAt)) : '') + ' 复核一次。',
      checking: '正在核对原公开来源。',
      unchanged: '复核完成，来源上的时间没有变化。',
      unavailable: '本次未能复核，请检查 DeepSeek 联网设置。',
      unverified: '原来源未能明确证实这场事件的新时间，日程仍按原时间。',
      missed: '已错过复核时机，日程仍按原时间。',
      accepted: '已按你确认的时间更新提醒。',
      dismissed: '已保留原提醒时间。',
      invalidated: '原提醒已修改或取消，这次复核已结束。',
      off: '已停止这次复核。',
    }[review?.state];
    const body = element('div', '', 'memory-entry');
    const actions = element('div', '', 'field');
    const button = (text, run) => {
      const control = element('button', text);
      control.type = 'button';
      control.addEventListener('click', run);
      actions.append(control);
    };
    if (review?.state === 'proposed') {
      body.append(element('p', `原提醒 ${dateFormat.format(new Date(review.original.dueAt))}${item.status === 'delivered' ? '（已发出）' : ''}`),
        element('p', `来源显示开始时间 ${dateFormat.format(new Date(review.candidate.eventAt))}，建议在 ${dateFormat.format(new Date(review.candidate.dueAt))} 提醒。`),
        element('p', '确认前仍按原时间。', 'hint'));
      const decision = accept => change('review-decision', { id: item.id, revision: review.revision, accept },
        accept ? '提醒已改到新时间。' : '已保留原提醒时间。');
      if (review.candidate.dueAt > Date.now()) button('确认改时', () => decision(true));
      else body.append(element('p', '建议时间已过，请重新核对。', 'hint'));
      button('保留原时间', () => decision(false));
    } else if (['queued', 'checking'].includes(review?.state)) {
      button('停止复核', () => change('review', { id: item.id, enabled: false }, '已停止复核。'));
    } else if (item.status === 'pending' && item.reviewSource) {
      if (available && item.due_at > Date.now() + 120_000) {
        body.append(element('p', '到提醒前约一小时查一次原公开来源，改时要等你确认。', 'hint'));
        button('安排一次复核', () => change('review', { id: item.id, expectedAt: item.updated_at, enabled: true }, '已安排一次复核。'));
      } else body.append(element('p', available ? '距提醒时间太近，无法安排复核。' : '先在对话连接中开启 DeepSeek 联网搜索。', 'hint'));
    }
    if (state) body.append(element('p', state, 'hint'));
    if (review?.state === 'accepted') body.append(element('p', `原提醒 ${dateFormat.format(new Date(review.original.dueAt))}`, 'hint'));
    const source = review?.state === 'proposed' ? review.candidate.source : item.reviewSource;
    if (source) {
      body.append(element('p', '来源 · ' + (source.title || new URL(source.url).hostname), 'hint'));
      button('打开公开来源', () => invoke('review-source', { id: item.id }).catch(explain));
    }
    if (actions.childElementCount) body.append(actions);
    details.append(body);
    return details;
  }

  function row(item, reviewAvailable) {
    const li = document.createElement('li');
    li.append(element('strong', item.title));
    const date = element('time', dateFormat.format(new Date(item.due_at)));
    date.dateTime = new Date(item.due_at).toISOString();
    li.append(date, element('p', [item.id + '号', { daily: '每天', weekdays: '工作日', once: '一次' }[item.repeat],
      item.delivered_at && item.repeat !== 'once' ? '上次提醒于 ' + dateFormat.format(new Date(item.delivered_at)) : '',
    ].filter(Boolean).join(' · '), 'hint'));
    if (item.output) {
      const {triggered,notification,voice,started}=item.output;
      const notices={shown:'已显示',unknown:'未确认',failed:'失败',unsupported:'系统不支持',waiting:'等待显示'};
      const voices={waiting:'排队中',playing:'播放中',completed:'播放完成',interrupted:'被打断',off:'已关闭',muted:'音量为零',failed:'播放失败',unavailable:'未能起播',unknown:'结果未确认'};
      const wait=started ? '，等待 '+((started-triggered)/1000).toFixed(1)+' 秒起播':'';
      li.append(element('p','上次触发 '+dateFormat.format(new Date(triggered))+' · 系统通知'+(notices[notification]||'未确认')+' · 语音'+(voices[voice]||'未确认')+wait,'hint'));
    }
    if (item.last_error) li.append(element('p', '提醒暂未发送，将重试。', 'hint bad'));
    if (item.status === 'pending') {
      const actions = element('div', '', 'field');
      const update = element('button', '编辑');
      update.type = 'button';
      update.setAttribute('aria-label', '编辑提醒 ' + item.title);
      update.addEventListener('click', () => { tell(''); edit(item, true); });
      const cancel = element('button', '取消提醒');
      cancel.type = 'button';
      cancel.addEventListener('click', () => change('cancel', { id: item.id }, '已取消提醒。', () => {
        if (selected?.id === item.id) edit();
      }));
      actions.append(update, cancel);
      li.append(actions);
    }
    const review = reviewDetails(item, reviewAvailable);
    if (review) li.append(review);
    return li;
  }

  async function load() {
    const ticket = ++revision;
    list.setAttribute('aria-busy', 'true');
    try {
      const { items, alert: nextAlert, voiceEnabled, reviewAvailable } = await invoke('list', { status: filter.value });
      if (ticket !== revision) return;
      alert = nextAlert;
      if (!voiceBusy) { voice.checked = voiceEnabled; voice.disabled = false; }
      get('scheduleAlert').hidden = !alert;
      get('scheduleAlertText').textContent = alert?.message || '';
      list.replaceChildren(...(items.length ? items.map(item => row(item, reviewAvailable)) : [element('li',
        filter.value === 'pending' ? '还没有待提醒的事。可以添加一条，或直接告诉大肥鱼。' : '这里还没有记录。', 'hint')]));
      save.disabled = busy;
    } catch (error) { if (ticket === revision) explain(error); }
    finally { if (ticket === revision) list.setAttribute('aria-busy', 'false'); }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const dueAt = new Date(time.value).getTime();
    if (!Number.isFinite(dueAt) || dueAt <= Date.now()) { tell('请选择未来的提醒时间。', true); time.focus(); return; }
    change('save', { id: selected?.id, expectedAt: selected?.updated_at, title: title.value, dueAt, repeat: repeat.value },
      selected ? '提醒已更新。' : '提醒已保存。', () => edit());
  });
  get('scheduleAdd').addEventListener('click', () => { tell(''); edit(undefined, true); });
  cancelEdit.addEventListener('click', () => edit());
  filter.addEventListener('change', load);
  voice.addEventListener('change', async () => {
    const enabled = voice.checked;
    voiceBusy = true;
    voice.disabled = true;
    try { voice.checked = (await invoke('voice', { enabled })).voiceEnabled; }
    catch (error) { voice.checked = !enabled; explain(error); }
    finally { voiceBusy = false; voice.disabled = false; }
  });
  get('scheduleAck').addEventListener('click', () => change('ack', {}, ''));
  get('scheduleSnooze').addEventListener('click', () => {
    if (alert) change('snooze', { id: alert.id, dueAt: alert.dueAt, delayMs: 10 * 60_000 }, '已安排稍后提醒。');
  });
  page.addEventListener('change', () => { if (page.checked) load(); });
  window.petManager.onScheduleChanged(() => { if (page.checked) load(); });
  edit();
})();

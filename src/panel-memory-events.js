'use strict';
(() => {
  const get = id => document.getElementById(id), invoke = window.petManager.memory;
  const tab = get('memoryEventsTab'), pane = get('memoryEventsPane'), list = get('memoryEventList'), editor = get('memoryEventEditor');
  const fields = get('memoryEventFields'), feedback = get('memoryEventFeedback'), more = get('memoryEventsMore');
  const topic = get('memoryEventTopic'), value = get('memoryEventValue'), state = get('memoryEventState'), date = get('memoryEventDate');
  const kinds = { event: '事件', plan: '计划', followup: '待续话题', summary: '对话摘要' };
  const states = { occurred: '自述发生', planned: '尚未完成', completed: '自述完成', open: '待续', cancelled: '已取消', expired: '已过期' };
  const actions = { completed: '主人已说明完成', created: '记录原话', corrected: '按新原话更正', 'manual-corrected': '主人手动更正', cancelled: '取消', expired: '到期' };
  const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  let selected, dirty = false, dateChanged = false, busy = false, revision = 0, detailRevision = 0, next, query = {};
  const dayText = stamp => { const d = new Date(stamp); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const isRange = record => record.end_at && record.end_at - record.event_at > 86400000;
  const timeText = record => record.event_at == null ? '时间未确认' : isRange(record) ? `${dayText(record.event_at)} 至 ${dayText(record.end_at - 1)}（范围）` : dayText(record.event_at);
  const node = (tag, text, className) => { const el = document.createElement(tag); el.textContent = text; if (className) el.className = className; return el; };
  function tell(text, bad = false) { feedback.className = bad ? 'hint bad' : 'hint'; feedback.textContent = text; }
  function errorText(error) { return error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''); }
  function closeEditor() {
    selected = undefined; dirty = false; detailRevision++; fields.hidden = true; fields.disabled = true;
    editor.classList.remove('open'); get('memoryEventEditorTitle').textContent = '记录详情';
    get('memoryEventEditorHint').textContent = '选择左侧记录，查看原话出处或更正内容。';
  }
  async function open(id) {
    if (dirty && !window.confirm('放弃尚未保存的更正，打开另一条记录？')) return;
    const ticket = ++detailRevision;
    try {
      const record = await invoke('event-details', { id }); if (ticket !== detailRevision) return;
      selected = record; dirty = dateChanged = false; fields.hidden = false; fields.disabled = false; editor.classList.add('open');
      get('memoryEventEditorTitle').textContent = `${kinds[record.kind]} · ${record.topic}`;
      get('memoryEventEditorHint').textContent = record.authority === 'user-said' ? '主人原话中的自述，未作外部核实。' : '这条记录经过主人更正，以当前内容为准。';
      topic.value = record.topic; value.value = record.value; date.value = record.event_at == null || isRange(record) ? '' : dayText(record.event_at);
      get('memoryEventDateLabel').textContent = record.kind === 'summary' ? '对话日期（按出处保存）' :
        record.kind === 'plan' ? record.state === 'completed' ? '完成日期（未确认可留空）' : '计划日期（未确认可留空）' : '发生日期（未确认可留空）';
      date.disabled = record.kind === 'summary';
      const options = record.kind === 'plan' ? ['planned','completed','cancelled','expired'] : record.kind === 'followup' ? ['open','completed','cancelled','expired'] : record.kind === 'summary' ? ['occurred'] : ['occurred','cancelled'];
      state.replaceChildren(...options.map(key => { const option = node('option', record.kind === 'summary' ? '已记录的对话' : states[key]); option.value = key; return option; }));
      state.value = record.state;
      get('memoryEventMeta').textContent = (isRange(record) ? `已知范围 ${timeText(record)}，指定日期可改为某一天。` : '') + `整理于 ${dates.format(new Date(record.recorded_at))} · 第 ${record.version} 版` +
        (record.last_mentioned_at ? ` · 最近提及 ${dates.format(new Date(record.last_mentioned_at))}` : '');
      get('memoryEventSources').replaceChildren(...record.sources.map(source => {
        const li = node('li', `聊天第 ${source.turn_id} 轮 · ${dates.format(new Date(source.at))}`);
        li.append(node('blockquote', source.quote)); return li;
      }));
      get('memoryEventAudit').replaceChildren(...record.audit.map(item => node('li', `${actions[item.action] || '记录变更'} · 第 ${item.version} 版 · ${dates.format(new Date(item.at))}${item.source_turn ? ' · 来自第 ' + item.source_turn + ' 轮' : ''}`)));
      editor.scrollIntoView({ block: 'nearest' }); topic.focus({ preventScroll: true }); tell('');
    } catch (error) { if (ticket === detailRevision) tell(errorText(error), true); }
  }
  function row(record) {
    const li = node('li', '', 'memory-fact'), body = document.createElement('div'), wrapper = node('div', '', 'field');
    body.append(node('strong', record.topic), node('p', record.value, 'memory-value'),
      node('p', `${kinds[record.kind]} · ${record.kind === 'summary' ? '聊过的原话' : states[record.state]} · ${timeText(record)}`, 'hint'));
    if (record.authority !== 'user-said') body.append(node('p', '主人已更正', 'hint'));
    const button = node('button', '详情'); button.type = 'button'; button.dataset.eventId = record.id;
    button.setAttribute('aria-label', `查看 ${record.topic} 的详情`); button.addEventListener('click', () => open(record.id));
    wrapper.append(button); li.append(body, wrapper); return li;
  }
  async function load(append = false) {
    const ticket = ++revision; list.setAttribute('aria-busy', 'true'); more.disabled = true;
    try {
      const result = await invoke('events', { ...query, before: append ? next : undefined }); if (ticket !== revision) return;
      next = result.next; more.hidden = next == null;
      const rows = result.items.map(row);
      if (append) list.append(...rows); else list.replaceChildren(...(rows.length ? rows : [node('li', '没有匹配的相处事件。完成对话后可在上方整理一批，或换一个日期与关键词。', 'hint')]));
    } catch (error) { if (ticket === revision) { tell(errorText(error), true); more.hidden = true; } }
    finally { if (ticket === revision) { list.setAttribute('aria-busy', 'false'); more.disabled = false; } }
  }
  tab.addEventListener('click', () => load());
  get('memoryEventSearch').addEventListener('submit', event => {
    event.preventDefault();
    const from = get('memoryEventFrom').value, to = get('memoryEventTo').value;
    if (from && to && from > to) { tell('起始日期不能晚于结束日期。', true); return; }
    const end = to ? new Date(to + 'T00:00:00') : null; if (end) end.setDate(end.getDate() + 1);
    query = { query: get('memoryEventQuery').value.trim(), kind: get('memoryEventKind').value,
      from: from ? +new Date(from + 'T00:00:00') : undefined, to: end ? +end : undefined };
    tell(''); load();
  });
  more.addEventListener('click', () => load(true));
  editor.addEventListener('input', () => { dirty = true; });
  date.addEventListener('input', () => { dateChanged = true; });
  state.addEventListener('change', () => {
    if (selected?.kind !== 'plan') return;
    get('memoryEventDateLabel').textContent = state.value === 'completed' ? '完成日期（未确认可留空）' : '计划日期（未确认可留空）';
    if (state.value === 'completed' && selected.state !== 'completed') { date.value = ''; dateChanged = true; }
  });
  editor.addEventListener('submit', async event => {
    event.preventDefault(); if (!selected || busy) return;
    busy = true; fields.disabled = true;
    try {
      const record = await invoke('edit-event', { id: selected.id, version: selected.version, topic: topic.value, value: value.value, state: state.value,
        eventAt: !dateChanged ? selected.event_at : date.value ? +new Date(date.value + 'T00:00:00') : null, dateConfirmed: dateChanged && Boolean(date.value) });
      dirty = false; await open(record.id); await load(); tell('更正已保存，相关旧索引和主动话题已撤下。');
    } catch (error) { tell(errorText(error) + '。请重新打开记录后核对。', true); }
    finally { busy = false; fields.disabled = false; date.disabled = selected?.kind === 'summary'; }
  });
  get('memoryEventCancel').addEventListener('click', () => {
    if (!dirty || window.confirm('放弃尚未保存的更正？')) { closeEditor(); list.querySelector('button')?.focus(); }
  });
  get('memoryEventForget').addEventListener('click', async () => {
    if (!selected || busy || !window.confirm(`忘掉「${selected.topic}」及共享这些出处的衍生摘要？相关原话会退出对话记忆，聊天存档仍保留。`)) return;
    busy = true; fields.disabled = true;
    try { await invoke('forget-event', { id: selected.id }); closeEditor(); await load(); tell('已忘掉这条及其衍生记录，待续话题和旧索引同步撤下。'); }
    catch (error) { fields.disabled = false; tell(errorText(error), true); }
    finally { busy = false; }
  });
  window.petManager.onMemoryChanged(() => { if (!pane.hidden) load(); });
  get('pageMemory').addEventListener('change', () => { if (!pane.hidden) load(); });
})();

(() => {
  const get = id => document.getElementById(id);
  const page = get('pageMemory');
  const feedback = get('memoryFeedback');
  const editor = get('memoryEditor');
  const topic = editor.elements.namedItem('topic');
  const value = editor.elements.namedItem('value');
  const tags = editor.elements.namedItem('tags');
  const save = get('memorySave');
  const cancel = get('memoryCancel');
  const forget = get('memoryForget');
  const invoke = window.petManager.memory;
  const profile = get('memoryProfile');
  const profilePreview = get('memoryProfilePreview'), profileForm = get('memoryProfileForm');
  const profileStatus = get('memoryProfileStatus'), profileEdit = get('memoryProfileEdit');
  const habitList = get('memoryHabitList'), habitStatus = get('memoryHabitStatus');
  const profileSave = get('memoryProfileSave'), profileCancel = get('memoryProfileCancel');
  const profileName = profileForm.elements.namedItem('name');
  const profilePreferences = profileForm.elements.namedItem('preferences');
  let savedProfile, profileRequest = 0, savingProfile = false;
  const auto = get('memoryAuto'), vectors = get('memoryVectors'), events = get('memoryEvents');
  const idleExtract = get('memoryIdleExtract');
  const recentTurns = get('memoryRecentTurns');
  const extract = get('memoryExtract'), install = get('memoryVectorInstall');
  const autoStatus = get('memoryAutoStatus'), vectorStatus = get('memoryVectorStatus');
  const limitForm = get('memoryLimitForm'), dailyLimit = get('memoryDailyLimit'), limitSave = get('memoryLimitSave');
  let limitDirty = false, limitSaving = false;
  const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  const tabs = [...get('memoryTabs').querySelectorAll('button[data-memory-view]')];
  const lists = {
    facts: {
      form: get('memoryFactSearch'),
      list: get('memoryFactList'), more: get('memoryFactsMore'), empty: '还没有长期记忆。可以新增一条，或在对话里让大肥鱼记住。',
    },
    archive: {
      form: get('memoryArchiveSearch'),
      list: get('memoryArchiveList'), more: get('memoryArchiveMore'), empty: '还没有聊天存档。完成一轮对话后，记录会出现在这里。',
    },
  };
  let section = 'facts';
  let selected;
  let revision = 0;
  let busy = false;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, click) {
    const wrapper = element('div', '', 'field');
    const control = element('button', label);
    control.type = 'button';
    control.addEventListener('click', click);
    wrapper.append(control);
    return wrapper;
  }

  function tell(text, isError = false) {
    feedback.className = isError ? 'hint bad' : 'hint';
    feedback.textContent = text;
  }

  function explain(error) {
    tell(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''), true);
  }

  function tellProfile(text, bad = false) {
    profileStatus.className = bad ? 'hint bad' : 'hint';
    profileStatus.textContent = text;
  }

  function showProfile(snapshot) {
    if (JSON.stringify(savedProfile?.habits) !== JSON.stringify(snapshot.habits)) showHabits(snapshot.habits);
    savedProfile = snapshot;
    get('memoryProfileName').textContent = snapshot.values.name || '按当前人设称呼';
    get('memoryProfilePreferences').textContent = snapshot.values.preferences || '未设置';
    profilePreview.hidden = false;
    profileForm.hidden = true;
  }

  function showHabits({ active, pending }) {
    const list = element('ul', '', 'memory-habit-list');
    function add(item, heading, actions) {
      const row = element('li');
      row.append(element('strong', heading));
      if (item.value && item.sources?.length===0) row.append(element('p','没有可显示的原话依据。','hint'));
      if (item.sources?.length) {
        const evidence = element('ul', '', 'hint memory-habit-evidence');
        for (const { question, at } of item.sources) {
          evidence.append(element('li', dates.format(new Date(at)) + '　「' + question + '」'));
        }
        row.append(evidence);
      }
      const controls = element('div', '', 'field memory-actions');
      for (const [action, label, status] of actions) {
        const control = element('button', label);
        control.type = 'button';
        control.dataset.habitAction = action;
        control.setAttribute('aria-label', label + ' ' + item.label);
        control.addEventListener('click', () => changeHabit(action, item, status));
        controls.append(control);
      }
      row.append(controls);
      list.append(row);
    }
    for (const item of pending) {
      add(item, '建议 · ' + item.value, [
        ['adopt', '采用', '已采用这项相处习惯。'],
        ['dismiss', '忽略', '已忽略这条建议。'],
      ]);
    }
    for (const item of active) {
      const actions = [];
      if (item.undoable) actions.push(['undo', '撤销上次修改', '已撤销上次修改。']);
      if (item.value) actions.push(['reset', '恢复默认', '已恢复这一项的默认相处方式。']);
      add(item, item.value ? '已采用 · ' + item.value : item.label + '已恢复默认', actions);
    }
    habitList.replaceChildren(list.children.length ? list : element('p', '暂无习惯建议。比如平时希望她少追问，可以在聊天时直接告诉她。', 'hint'));
  }

  async function changeHabit(action, { axis, id, revision }, status) {
    if (savingProfile) return;
    profileRequest++;
    savingProfile = true;
    const controls = [profileEdit, ...habitList.querySelectorAll('button')];
    for (const control of controls) control.disabled = true;
    habitStatus.className = 'hint';
    habitStatus.textContent = '正在保存…';
    try {
      showProfile(await invoke('habit-' + action, { axis, id, revision }));
      habitStatus.textContent = status;
      habitStatus.focus({ preventScroll: true });
    } catch (error) {
      habitStatus.className = 'hint bad';
      habitStatus.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    } finally {
      savingProfile = false;
      for (const control of controls) control.disabled = false;
      void loadProfile();
    }
  }

  async function loadProfile() {
    if (!page.checked || profile.hidden || !profileForm.hidden || savingProfile) return;
    const ticket = ++profileRequest;
    if (!savedProfile) tellProfile('正在读取档案…');
    try {
      const snapshot = await invoke('profile');
      if (ticket !== profileRequest) return;
      showProfile(snapshot);
      tellProfile('');
    } catch {
      if (ticket === profileRequest) tellProfile('暂时读不到档案。请重新点击「主人小档案」。', true);
    }
  }

  profileEdit.addEventListener('click', () => {
    profileRequest++;
    profileName.value = savedProfile.values.name;
    profilePreferences.value = savedProfile.values.preferences;
    profilePreview.hidden = true;
    profileForm.hidden = false;
    tellProfile('');
    profileName.focus();
  });
  profileCancel.addEventListener('click', () => {
    showProfile(savedProfile);
    tellProfile('');
    profileEdit.focus();
    void loadProfile();
  });
  profileForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (savingProfile) return;
    savingProfile = true;
    const controls = [profileSave, profileCancel, profileName, profilePreferences];
    const values = { name: profileName.value, preferences: profilePreferences.value };
    for (const control of controls) control.disabled = true;
    try {
      showProfile(await invoke('profile-save', { revision: savedProfile.revision, values }));
      tellProfile('档案已保存。');
      if (page.checked && !profile.hidden) profileEdit.focus();
    } catch (error) {
      tellProfile(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''), true);
    } finally {
      savingProfile = false;
      for (const control of controls) control.disabled = false;
    }
  });

  function setEditor(fact, open = false) {
    selected = fact;
    editor.reset();
    editor.classList.toggle('open', open);
    get('memoryEditorTitle').textContent = fact ? '编辑记忆' : '新增记忆';
    cancel.hidden = !open;
    forget.hidden = !fact;
    if (fact) {
      topic.value = fact.topic;
      value.value = fact.value;
      tags.value = fact.tags;
    }
    if (open) topic.focus();
  }

  function factRow(fact) {
    const row = element('li', '', 'memory-fact');
    const body = element('div');
    const source = { chat: '对话指令', auto: '自动提炼', manual: '手动保存' }[fact.source] || '手动保存';
    body.append(element('strong', fact.topic), element('p', fact.value, 'memory-value'));
    if (fact.tags) body.append(element('p', `检索词 ${fact.tags}`, 'hint'));
    body.append(element('p', `${source} · ${dates.format(new Date(fact.at))}`, 'hint'));
    const edit = button('编辑', () => { tell(''); setEditor(fact, true); });
    edit.firstChild.setAttribute('aria-label', `编辑 ${fact.topic}`);
    row.append(body, edit);
    return row;
  }

  function archiveReferences(turn) {
    const details = element('details');
    const content = element('div', '', 'memory-entry');
    content.setAttribute('aria-live', 'polite');
    details.append(element('summary', '本轮参考的相处记忆'), content);
    let revision = 0;
    details.addEventListener('toggle', async () => {
      const ticket = ++revision;
      if (!details.open) return;
      content.replaceChildren(element('p', '正在读取出处…', 'hint'));
      try {
        const records = await invoke('archive-references', { id: turn.id });
        if (ticket !== revision) return;
        content.replaceChildren(...records.map(record => {
          const entry = element('div');
          entry.append(element('strong', `${record.topic} · 第 ${record.version} 版`));
          if (record.authority === 'manual-corrected') {
            entry.append(element('p', '管理器更正：' + record.value), element('p', '更正前的原话', 'hint'));
          }
          const sources = element('ol', '', 'event-sources');
          for (const source of record.sources) {
            const line = element('li', `第 ${source.turn_id} 轮 · ${dates.format(new Date(source.at))}`);
            line.append(element('blockquote', source.quote));
            sources.append(line);
          }
          entry.append(sources);
          return entry;
        }));
        if (!records.length) content.append(element('p', '这轮已没有可查看的相处记忆出处。', 'hint'));
      } catch {
        if (ticket === revision) content.replaceChildren(element('p', '暂时读不到出处，请合上后再展开。', 'hint bad'));
      }
    });
    return details;
  }

  function archiveRow(turn) {
    const row = element('li');
    const item = element('details');
    const screenComment = !turn.question;
    const text = (screenComment ? turn.answer : turn.question).replace(/\s+/g, ' ');
    const preview = [...text].slice(0, 52).join('');
    const heading = element('summary', (screenComment ? '陪看主动接话 · ' : `第 ${turn.id} 轮 · `) + (text === preview ? preview : preview + '…'));
    const time = element('time', dates.format(new Date(turn.at)));
    time.dateTime = turn.at;
    heading.append(time);
    const body = element('div', '', 'memory-entry');
    if (!screenComment) body.append(element('p', `你　${turn.question}`));
    body.append(element('p', `大肥鱼　${turn.answer}`));
    body.append(element('p', [screenComment ? '陪看主动接话' : turn.voice ? '语音对话' : '文字对话', turn.context_ok ? '' : '仅存档'].filter(Boolean).join(' · '), 'hint'));
    if (turn.delivery && turn.delivery !== 'complete') {
      const total = turn.answer.length;
      const pos = n => [...turn.answer.slice(0,n)].length;
      body.append(element('p', (turn.delivery === 'playing' ? '播报进度' : '已中断') + ' · 已显示 ' + pos(turn.shown) + ' / ' + pos(total) + ' 字 · 已起播至 ' +
        pos(turn.started) + ' 字 · 完整播完至 ' + pos(turn.played) + ' 字 · 断点在第 ' + pos(turn.resume) + ' 字后', 'hint'));
    }
    if (turn.has_event_references) body.append(archiveReferences(turn));
    const remove = button('删除这轮', () => {
      if (window.confirm('删除这轮聊天存档？')) {
        change('delete-turn', { id: turn.id }, '已删除这轮聊天存档');
      }
    });
    remove.firstChild.className = 'memory-forget';
    body.append(remove);
    item.append(heading, body);
    row.append(item);
    return row;
  }

  async function loadList(append = false) {
    const current = section;
    const pane = lists[current];
    if (!pane) return;
    const ticket = ++revision;
    const before = append ? pane.next : undefined;
    pane.list.setAttribute('aria-busy', 'true');
    pane.more.disabled = true;
    try {
      const { items, next } = await invoke(current, { query: pane.query || '', before });
      if (ticket !== revision) return;
      pane.next = next;
      pane.more.hidden = next == null;
      const rows = items.map(current === 'facts' ? factRow : archiveRow);
      if (append) pane.list.append(...rows);
      else pane.list.replaceChildren(...(rows.length ? rows : [
        element('li', pane.query ? '没有找到匹配的记录。' : pane.empty, 'hint'),
      ]));
    } catch (error) {
      if (ticket !== revision) return;
      if (!append) pane.list.replaceChildren();
      pane.more.hidden = true;
      explain(error);
    } finally {
      if (ticket === revision || current !== section) {
        pane.list.setAttribute('aria-busy', 'false');
        pane.more.disabled = false;
      }
    }
  }

  async function change(action, data, success, done) {
    if (busy) return;
    busy = true;
    for (const control of [save, forget, cancel]) control.disabled = true;
    try {
      await invoke(action, data);
      done?.();
      tell(success);
      await loadList();
      void loadProfile();
      assistAction('assist');
    } catch (error) {
      explain(error);
    } finally {
      busy = false;
      for (const control of [save, forget, cancel]) control.disabled = false;
    }
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      section = tab.dataset.memoryView;
      revision++;
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute('aria-pressed', String(selected));
        get(item.getAttribute('aria-controls')).hidden = !selected;
      }
      tell('');
      loadList();
      void loadProfile();
    });
  }
  for (const pane of Object.values(lists)) {
    pane.form.addEventListener('submit', event => {
      event.preventDefault();
      pane.query = pane.form.elements.namedItem('query').value.trim();
      tell('');
      loadList();
    });
    pane.more.addEventListener('click', () => loadList(true));
  }
  editor.addEventListener('submit', event => {
    event.preventDefault();
    change('save', { id: selected?.id, expectedAt: selected?.at, topic: topic.value, value: value.value, tags: tags.value },
      selected ? '已更新记忆' : '已保存记忆', () => setEditor());
  });
  get('memoryAdd').addEventListener('click', () => { tell(''); setEditor(undefined, true); });
  cancel.addEventListener('click', () => {
    setEditor();
    const add = get('memoryAdd');
    if (add.getClientRects().length) add.focus();
    else topic.focus();
  });
  forget.addEventListener('click', () => {
    if (selected && window.confirm(`忘掉「${selected.topic}」？含有这条记忆的旧问答仍可在聊天存档查看。`)) {
      change('forget', { id: selected.id }, '已忘掉这条记忆', () => setEditor());
    }
  });
  function paintAssist(state) {
    if (!recentTurns.options.length) {
      for (let turns = 0; turns <= state.maxRecentTurns; turns++) {
        recentTurns.add(new Option(turns === 0 ? '0 轮（关闭）' : `${turns} 轮`, turns));
      }
    }
    recentTurns.value = state.recentTurns;
    const usage = state.recentUsage;
    get('memoryRecentUsage').textContent = '当前上限 ' + state.recentTurns + ' 轮。' + (!usage ? '尚无本次会话的回看记录。'
      : '上次聊天带入 ' + usage.count + ' / ' + usage.limit + ' 轮' + (usage.truncated ? '，受约 ' + usage.budget + ' token 预算限制。'
        : !usage.limit ? '，当时已关闭回看。' : usage.count < usage.limit ? '，可用历史不足。' : '。'));
    recentTurns.disabled = false;
    auto.disabled = false;
    auto.checked = state.autoOn;
    idleExtract.disabled = false;
    idleExtract.checked = state.idleExtractOn;
    events.disabled = false;
    events.checked = state.eventsOn;
    dailyLimit.disabled = limitSaving;
    limitSave.disabled = limitSaving;
    if (!limitDirty && !limitSaving) dailyLimit.value = state.dailyLimit;
    vectors.disabled = !state.installed || state.installing;
    vectors.checked = state.installed && state.vectorOn;
    extract.disabled = state.extracting || !state.queued || state.daily >= state.dailyLimit;
    install.disabled = state.installing || state.installed;
    install.hidden = state.installed;
    install.textContent = state.installing ? '正在安装…' : '安装本地模型';
    const last = state.last?.state === 'done' ? state.last.saved ? `上次新增 ${state.last.saved} 条` : '上次已整理，没有可保存的内容' :
      state.last?.state === 'failed' ? '上次整理未完成' : '';
    let next = '';
    if (state.autoOn && state.queued > 0 && state.daily < state.dailyLimit && !state.extracting) {
      if (state.nextAutoAt === null) next = `再攒 ${state.batch - state.queued} 轮可自动整理`;
      else if (state.autoReady) next = '桌宠空闲时会自动整理';
      else next = `最早 ${new Date(state.nextAutoAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 可自动整理`;
    }
    const report=state.report;
    get('memoryBatch').hidden=!report;
    if (report) {
      const count=items=>[...new Set(items)].map(key=>key+' '+items.filter(item=>item===key).length).join('，');
      const h=report.habits;
      const rows=[
        dates.format(new Date(report.at))+' · '+report.rows+' 轮，有效 '+report.inputs+' 轮 '+count(report.filtered),
        ({filtered:'全部过滤，未请求模型',changed:'来源变动，已放弃写入',failed:'请求失败或中止，保留待整理内容'})[report.state],
        report.state==='done' && '长期记忆 · 返回 '+report.facts.length+' 条 '+count(report.facts),
        report.state==='done' && (report.eventsOn?'相处事件 · 返回 '+report.events.length+' 条 '+count(report.events):'相处事件已关闭'),
        report.overflow>0 && '另有 '+report.overflow+' 条超出单批候选上限',
        '本地习惯 · 本批临时线索 '+h.session+' 条，长期线索 '+h.durable+' 条，整理时待确认 '+h.pending+' 项，已采用 '+h.active+' 项',
        '近 14 天习惯判断 · 重复 '+h.duplicates+' 条，已处理 '+h.resolved+' 条，证据不足 '+h.insufficient+' 项，方向冲突 '+h.conflicts+' 项，符合已采用习惯 '+h.adopted+' 项',
      ];
      get('memoryBatchDetail').replaceChildren(...rows.filter(Boolean).map(text=>element('p',text)));
    }
    autoStatus.textContent = [state.extracting ? '正在整理…' : state.extractionError || (report?.state==='filtered'?'上批全部过滤，未消耗额度':last),
      `${state.queued} 轮待整理，今日已用 ${state.daily}/${state.dailyLimit} 批`, next].filter(Boolean).join(' · ');
    vectorStatus.textContent = state.vectorError || (state.installing ? '正在下载并验证本地模型…' :
      !state.installed ? '尚未安装，当前使用关键词检索。' : !state.vectorOn ? '语义检索已关闭。' :
      `${state.indexing ? '正在更新索引 · ' : ''}已索引 ${state.indexed + (state.eventsOn ? state.eventsIndexed : 0)}/${state.total + (state.eventsOn ? state.events : 0)} 条记忆`);
  }

  async function assistAction(action, value) {
    try { paintAssist(await invoke(action, value)); }
    catch (error) {
      explain(error);
      try { paintAssist(await invoke('assist')); } catch {}
    }
  }

  auto.addEventListener('change', () => assistAction('auto', { enabled: auto.checked }));
  idleExtract.addEventListener('change', () => assistAction('idle-extract', { enabled: idleExtract.checked }));
  recentTurns.addEventListener('change', () => assistAction('recent-turns', { limit: Number(recentTurns.value) }));
  events.addEventListener('change', () => assistAction('events-toggle', { enabled: events.checked }));
  dailyLimit.addEventListener('input', () => { limitDirty = true; });
  limitForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (limitSaving || !dailyLimit.reportValidity()) return;
    limitSaving = true;
    dailyLimit.disabled = true;
    limitSave.disabled = true;
    try {
      const state = await invoke('daily-limit', { limit: dailyLimit.valueAsNumber });
      limitDirty = false;
      dailyLimit.value = state.dailyLimit;
      paintAssist(state);
      tell('每日提炼上限已保存。');
    } catch (error) { explain(error); }
    finally {
      limitSaving = false;
      dailyLimit.disabled = false;
      limitSave.disabled = false;
    }
  });
  vectors.addEventListener('change', () => assistAction('vectors', { enabled: vectors.checked }));
  extract.addEventListener('click', () => assistAction('extract'));
  install.addEventListener('click', () => assistAction('install-vectors'));
  page.addEventListener('change', () => {
    if (page.checked) { loadList(); assistAction('assist'); void loadProfile(); }
  });
  window.petManager.onMemoryChanged(() => {
    if (page.checked) { loadList(); assistAction('assist'); void loadProfile(); }
  });
  window.petManager.onMemoryAssist(state => { if (page.checked) paintAssist(state); });
})();

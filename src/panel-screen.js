(() => {
  const api = window.petManager;
  const el = id => document.getElementById('screen' + id);
  const visionTab = document.getElementById('pageVision');
  const picker = el('Window'), kind = el('Kind'), status = el('Status');
  const enabled = el('Enabled'), limit = el('Limit'), watchQuestion = el('WatchQuestion');
  const image = new Image();
  image.id = 'screenImage'; image.alt = '共享画面的预览';
  let state, frame, liveAt = 0, liveLoading = false, clock, waiting = false, chatBusy = false;
  let actionId = 0, feedback = '', voiceReady = false, toggleReady = false, logVersion = '';
  const invoke = (action, value) => api.screenObservation(action, value);
  const explanation = error => error.message.replace(/^Error invoking remote method 'manager:screen': (?:Error: )?/u, '');
  const clockTime = at => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });

  function clearFrame() {
    frame = undefined;
    liveAt = 0;
    image.remove();
    image.removeAttribute('src');
    image.classList.remove('expanded');
    el('Zoom').setAttribute('aria-pressed', 'false');
    el('Zoom').textContent = '查看原尺寸';
    el('ImageInfo').textContent = '';
    el('Question').value = '';
  }
  function showImage(url, caption) {
    image.src = url;
    if (!image.isConnected) el('ImageScroll').append(image);
    el('ImageInfo').textContent = caption;
  }
  function resetChoices() { picker.replaceChildren(new Option('选择共享来源', '')); }

  function paintWatchTime() {
    const watch = state?.watch;
    if (!watch) return;
    const seconds = Math.max(0, Math.ceil((watch.until - Date.now()) / 1000));
    const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    el('WatchStats').textContent = `剩余 ${time} · 本场已看图 ${watch.used} 次`;
  }
  async function pollLiveImage() {
    const watch = state?.watch;
    if (!watch || liveLoading || !visionTab.checked || document.hidden) return;
    liveLoading = true;
    try {
      const data = await invoke('watch-view', liveAt);
      if (!data || state.watch?.until !== watch.until) return;
      liveAt = data.at;
      showImage(data.url, `本机预览 · ${clockTime(data.at)}`);
      paint();
    } catch { /* The session state handles lost capture. */ }
    finally { liveLoading = false; }
  }
  function renderLines(lines = []) {
    const version = JSON.stringify(lines);
    if (version === logVersion) return;
    logVersion = version;
    const log = el('WatchLog');
    const entries = lines.map(line => {
      const entry = document.createElement('p');
      entry.textContent = (line.question ? '我 · ' + line.question + '\n' : '') + '大肥鱼 · ' + line.text;
      return entry;
    });
    log.replaceChildren(...entries);
    log.scrollTop = log.scrollHeight;
  }

  function paint() {
    if (!state) return;
    const { enabled: on, destination, phase, answer, error, watch, notice, quota } = state;
    const connecting = phase === 'sharing';
    const captureBusy = waiting || connecting || ['listing', 'capturing'].includes(phase);
    const hasFrame = !!frame && frame.id === state.previewId;
    const imageReady = image.complete && image.naturalWidth > 0;
    const quotaNote = !quota ? '无法读取今日看图用量。' : !quota.manualRemaining ? '今日看图总额度已用完。' : '';
    enabled.checked = on;
    enabled.disabled = false;
    const shortcut = el('Shortcut');
    shortcut.textContent = !on ? '允许看画面后，可按 Ctrl + Shift + X 共享鼠标所在的整块显示器并开启主动接话。'
      : !toggleReady ? 'Ctrl + Shift + X 注册失败，可能已被占用。可在这里或右键菜单开关共享。'
      : watch || connecting ? '按 Ctrl + Shift + X 结束当前共享。'
      : 'Ctrl + Shift + X 共享鼠标所在的整块显示器，再按结束。默认 30 分钟，开启主动接话。';
    shortcut.classList.toggle('bad', on && !toggleReady);
    el('Options').hidden = !on;
    el('Setup').hidden = !!watch;
    el('NavStatus').hidden = !watch;
    el('WatchStop').hidden = !watch && !connecting;
    el('WatchOptions').hidden = !hasFrame;
    el('Watching').hidden = !watch;
    el('Preview').hidden = !hasFrame && !(watch && liveAt);
    el('Placeholder').hidden = !el('Preview').hidden;
    el('Placeholder').textContent = watch ? '正在连接共享画面…' : on ? '选择一个来源后预览画面。' : '';
    el('Confirm').hidden = !hasFrame;
    document.getElementById('chatText').placeholder = watch ? '共享中，可以直接问「这页 PPT 讲了什么？」' : '说点什么…';
    el('Destination').textContent = !destination ? '请在「设置 → 对话模型」保存 DeepSeek 官方 deepseek-flash 和 API Key。'
      : (watch ? '共享中，画面问答在结束共享后清除。'
        : hasFrame && kind.value === 'screen' ? '共享整块显示器会包含上面打开的内容。' : '可共享单个应用窗口或整个显示器。')
        + '共享时，在聊天或语音里问画面、使用专用提问或触发主动接话，会向 DeepSeek 发送一到两帧。';
    el('Connection').textContent = destination ? `图文连接 · ${destination}` : '请在「设置 → 对话模型」保存 DeepSeek 官方 deepseek-flash 和 API Key。';
    el('Usage').textContent = quota ? `今天 ${quota.used} / ${state.limit} 次` : '用量不可用';
    el('ManualUsage').textContent = quota ? `手动看图 · 已用 ${quota.manualUsed} 次，还可用 ${quota.manualRemaining} 次` : '';
    el('AutoUsage').textContent = quota ? `主动陪看 · 已用 ${quota.automaticUsed} / ${quota.automaticLimit} 次，还可用 ${quota.automaticRemaining} 次` : '';
    el('LegacyUsage').hidden = !quota?.legacyUsed;
    el('LegacyUsage').textContent = quota?.legacyUsed ? `升级前的今日用量 ${quota.legacyUsed} 次，计入总额和主动陪看的上限。` : '';
    kind.disabled = captureBusy;
    picker.disabled = !on || !destination || captureBusy || picker.options.length <= 1;
    el('List').disabled = !on || !destination || captureBusy;
    el('Capture').disabled = !on || !destination || captureBusy || !picker.value || phase === 'responding';
    el('Send').disabled = !hasFrame || !imageReady || captureBusy || chatBusy || !!quotaNote;
    el('WatchStart').disabled = !hasFrame || !imageReady || captureBusy;
    const cannotAsk = !watch || watch.starting || captureBusy || chatBusy || !!quotaNote || watch.asking ||
      (phase === 'responding' && !state.interruptible);
    el('WatchAsk').disabled = el('WatchCompare').disabled = cannotAsk;
    el('Answer').hidden = !!watch || !answer;
    el('Answer').textContent = watch ? '' : (answer || '');
    el('CancelRow').hidden = !!watch || (!hasFrame && !captureBusy && phase !== 'responding' && !answer && !error);
    el('Cancel').textContent = hasFrame ? '丢弃预览' : '取消看图';
    renderLines(watch?.lines);
    if (watch) {
      el('WatchTitle').textContent = `共享中 · ${watch.title}`;
      el('WatchMode').checked = watch.automatic;
      el('VoiceHelp').textContent = voiceReady
        ? '可以直接聊天或语音问画面，计入手动看图。按住 Ctrl + Alt + 空格可指定问画面。'
        : '可以在这里或聊天中直接问画面，计入手动看图。画面语音快捷键未注册。';
      paintWatchTime();
    }
    const watchNote = watch && (watch.starting ? '正在启动共享…'
      : watch.asking ? '正在取当前画面…'
      : phase === 'responding' ? (state.interruptible ? '大肥鱼正在主动接话，你可以直接提问。'
        : answer ? '大肥鱼正在桌面回应…' : '大肥鱼正在看画面…')
      : quotaNote ? `${quotaNote}可继续在本机预览。`
      : chatBusy ? '当前对话结束后可以继续提问。'
      : watch.automatic && !quota.automaticRemaining ? '今日主动陪看额度已用完，你仍可提问。'
      : watch.automatic ? '共享进行中。遇到值得回应的变化时，她会主动接话。'
      : '共享进行中。她会在你提问时回应。');
    const singleNote = { sharing: '正在连接鼠标所在的显示器…', listing: '正在查找共享来源…', capturing: '正在取一帧画面…',
      preview: quotaNote ? `${quotaNote}仍可开始共享，在本机预览。` : '预览保留 90 秒，可开始共享或发送这张图。',
      responding: '大肥鱼正在看这张画面…', done: '本次看图完成。' };
    status.textContent = feedback || error || notice || watchNote || singleNote[phase] || '';
    status.classList.toggle('bad', !!(feedback || error));
  }

  function accept(next) {
    if (state && next.revision < state.revision) return;
    if (typeof next.screenToggleReady === 'boolean') toggleReady = next.screenToggleReady;
    if (typeof next.visualVoiceShortcutReady === 'boolean') voiceReady = next.visualVoiceShortcutReady;
    if (!state || next.limit !== state.limit) limit.value = next.limit;
    if (state && next.choiceRevision !== state.choiceRevision) resetChoices();
    const previousWatch = state?.watch;
    state = next;
    if (frame && frame.id !== state.previewId) clearFrame();
    if (!previousWatch && next.watch) {
      feedback = '';
      clock = setInterval(() => { paintWatchTime(); void pollLiveImage(); }, 1000);
      void pollLiveImage();
    }
    if (previousWatch && !next.watch) {
      clearInterval(clock);
      watchQuestion.value = '';
      clearFrame();
      actionId++; waiting = false; feedback = '';
    }
    if (!state.enabled || !state.destination) resetChoices();
    paint();
  }

  async function run(action, value, result) {
    const id = ++actionId;
    waiting = true; feedback = ''; paint();
    try {
      const data = await invoke(action, value);
      if (actionId === id) result?.(data);
    } catch (error) {
      if (actionId === id) feedback = explanation(error);
    } finally { if (actionId === id) { waiting = false; paint(); } }
  }
  function cancel(dropChoices = true) {
    actionId++; waiting = false; feedback = '';
    clearFrame();
    if (dropChoices) resetChoices();
    paint();
    invoke(dropChoices ? 'cancel' : 'selection').catch(() => {});
  }
  function list() {
    clearFrame(); resetChoices();
    return run('list', kind.value, choices => {
      picker.replaceChildren(new Option(choices.length ? '选择共享来源' : '没有可用来源', ''));
      for (const { id, title } of choices) picker.add(new Option(title, id));
      if (!choices.length) feedback = '没有可用的共享来源。';
    });
  }

  image.addEventListener('load', paint);
  enabled.addEventListener('change', () => {
    const on = enabled.checked;
    if (!on) { clearFrame(); resetChoices(); }
    run('settings', { enabled: on, limit: state.limit }, data => {
      accept(data);
      if (on && data.destination) void list();
    });
  });
  el('LimitSave').addEventListener('click', () => {
    if (limit.reportValidity()) run('settings', { enabled: state.enabled, limit: limit.valueAsNumber }, accept);
  });
  el('List').addEventListener('click', list);
  kind.addEventListener('change', list);
  picker.addEventListener('change', () => cancel(false));
  el('Capture').addEventListener('click', () => run('preview', picker.value, data => {
    if (!visionTab.checked) return;
    frame = { id: data.id };
    showImage(data.url, `${data.title} · ${clockTime(data.capturedAt)} · ${data.width} × ${data.height}`);
  }));
  el('Zoom').addEventListener('click', () => {
    const zoomed = image.classList.toggle('expanded');
    el('Zoom').setAttribute('aria-pressed', String(zoomed));
    el('Zoom').textContent = zoomed ? '适应预览区' : '查看原尺寸';
  });
  el('Send').addEventListener('click', () => {
    if (frame) run('send', { id: frame.id, question: el('Question').value });
  });
  el('Cancel').addEventListener('click', () => cancel(!frame));
  el('WatchStart').addEventListener('click', () => {
    if (!frame) return;
    run('watch-start', { id: frame.id, automatic: el('WatchAuto').checked, minutes: Number(el('WatchMinutes').value) },
      () => { if (state.watch) watchQuestion.focus(); });
  });
  el('WatchStop').addEventListener('click', () => { cancel(false); enabled.focus(); });
  el('WatchMode').addEventListener('change', event => run('watch-mode', event.target.checked));
  watchQuestion.addEventListener('input', () => invoke('watch-composing', !!watchQuestion.value.trim()).catch(() => {}));
  function ask(question) {
    run('watch-ask', question, () => {
      if (watchQuestion.value === question) watchQuestion.value = '';
      invoke('watch-composing', !!watchQuestion.value.trim()).catch(() => {});
    });
  }
  el('WatchForm').addEventListener('submit', event => {
    event.preventDefault();
    if (!el('WatchAsk').disabled) ask(watchQuestion.value);
  });
  el('WatchCompare').addEventListener('click', () => ask('刚才画面里发生了什么？'));
  for (const page of document.querySelectorAll('input[name=page]')) {
    page.addEventListener('change', () => {
      if (!page.checked) return;
      if (page === visionTab) {
        if (state?.watch) void pollLiveImage();
        else if (state?.enabled && state.phase !== 'sharing' && state.destination && picker.options.length <= 1) void list();
      } else if (!state?.watch && (frame || waiting)) cancel();
    });
  }
  api.onScreenObservation(accept);
  const chatState = next => { chatBusy = next.active && !['proactive', 'screen'].includes(next.origin); paint(); };
  api.onChatState(chatState);
  api.chat('get').then(data => chatState(data.state)).catch(() => {});
  invoke('get').then(accept).catch(error => { status.textContent = explanation(error); });

  function refreshAtMidnight() {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    setTimeout(() => {
      invoke('get').then(accept).catch(() => {});
      refreshAtMidnight();
    }, midnight.getTime() - Date.now() + 100);
  }
  refreshAtMidnight();
})();

// 面板交互：尺寸滑杆（实时预览，松手存盘）+ 依赖路径配置（保存后重启生效）
const r = document.getElementById('r');
const sizeVal = document.getElementById('sizeVal');
const statusEl = document.getElementById('status');
const FIELDS = ['jingyuRepo', 'modelDir', 'pythonPath', 'stagePort', 'moodPort'];
const box = (id) => document.getElementById(id);
const dshWatch = box('dshWatch');
const dshFollowMode = box('dshFollowMode');
const dshFollowProject = box('dshFollowProject');
const dshFollowSession = box('dshFollowSession');
const dshDirectory = box('dshSessionsDir');
const dshFollowFields = box('dshFollowFields');
const dshFeedback = box('dshFollowFeedback');
let dshConfig, dshStateRevision = 0;
let dshWatchState = { sessions: [], state: 'starting' };
function fillDshTargets(select, entries, placeholder) {
  const chosen = select.value;
  if (chosen && !entries.has(chosen)) entries.set(chosen, select.selectedOptions[0]?.textContent || '上次选择（暂未找到）');
  select.replaceChildren(new Option(placeholder, ''), ...[...entries].map(([value, label]) => new Option(label, value)));
  select.value = chosen;
}
function paintDshWatch() {
  const { sessions, selected, state } = dshWatchState;
  const enabled = dshWatch.checked;
  dshFollowMode.disabled = !enabled;
  dshFollowProject.disabled = dshFollowSession.disabled = !enabled;
  box('dshFollowProjectRow').hidden = dshFollowMode.value !== 'project';
  box('dshFollowSessionRow').hidden = dshFollowMode.value !== 'session';
  fillDshTargets(dshFollowProject, new Map(sessions.map(s => [s.project, s.projectLabel])), '选择项目');
  fillDshTargets(dshFollowSession, new Map(sessions.map(s => [s.id, s.label])), '选择会话');
  if (!dshConfig) return;
  const status = box('dshFollowStatus');
  const messages = { starting: '正在读取 DSH 会话…', empty: '暂未找到主会话。请核对目录，或在 DSH 打开一个主会话。',
    conflict: '另一个会话观察器正在运行。退出旧观察器后重启桌宠。',
    missing: '找不到已保存的跟随目标。可以重新选择后保存。',
    stopped: '联动暂未运行。请检查会话目录和会话表情开关。' };
  const message = !dshConfig.dshWatch ? '会话联动已关闭。' : selected ? `正在跟随 ${selected.label}` : (messages[state] || messages.stopped);
  if (status.textContent !== message) status.textContent = message;
}
function paintDshBridge() {
  if (!dshConfig) return;
  const status = box('dshBridgeStatus');
  status.className = 'hint';
  status.textContent = !box('bridge').checked ? '当前使用本机点触回话。'
    : !String(dshConfig.bridgeUrl || '').trim() ? '尚未配置桥接地址，当前使用本机点触回话。'
    : !box('interactive').checked ? '已配置桥接地址。启用分区互动后，点触才会发给 DSH。'
    : ({sending:'正在发送点触',accepted:'桥已接收，尚未确认显示',queued:'回话已排队',displayed:'桌宠已展示回话',
      refused:'未连接到桥，可由本地回应',skipped:'此次回话已跳过',expired:'回话已过期',unknown:'送达状态未知，避免重复播报'})[dshWatchState.bridgeDelivery] || '点触回话已开启，已配置桥接地址。';
}
function tellDsh(text, bad = false) {
  dshFeedback.className = bad ? 'hint bad' : 'hint';
  dshFeedback.textContent = text;
}
async function refreshDshWatch() {
  const revision = dshStateRevision;
  try {
    const state = await window.petManager.dshWatch();
    if (revision === dshStateRevision) {
      dshWatchState = state;
      paintDshWatch();paintDshBridge();
    }
  } catch {
    if (revision === dshStateRevision) box('dshFollowStatus').textContent = '暂时读不到会话状态。';
  }
}
dshWatch.addEventListener('change', paintDshWatch);
dshFollowMode.addEventListener('change', paintDshWatch);
window.petManager.onDshWatch(state => { dshStateRevision++; dshWatchState = state; paintDshWatch();paintDshBridge(); });
box('pageDsh').addEventListener('change', () => { if (box('pageDsh').checked) void refreshDshWatch(); });
box('dshOpenCommissions').addEventListener('click', () => {
  box('pageSchedule').click();
  const tab = box('scheduleCommissionsTab');
  tab.click();
  tab.focus();
});
let aspect = 380 / 680;
const ttsEngine = box('ttsEngine');
const asrEngine = box('asrEngine');
const asrModelDir = box('asrModelDir');
let shownAsrEngine = 'sensevoice';
let asrModelDrafts = { sensevoice: '', paraformer: '' };

function showAsrModelDir(engine) {
  shownAsrEngine = engine;
  asrModelDir.value = asrModelDrafts[engine];
  asrModelDir.placeholder = engine === 'sensevoice' ? '留空使用默认 SenseVoice 模型' : '请选择 Paraformer 模型目录';
  asrModelDir.required = engine === 'paraformer';
}

asrEngine.addEventListener('change', () => {
  asrModelDrafts[shownAsrEngine] = asrModelDir.value;
  showAsrModelDir(asrEngine.value);
});
const voiceVolume = box('voiceVolume');
const cosyVoicePort = box('cosyVoicePort');
const syncVoicePanels = () => {
  box('cosyVoiceOptions').hidden = ttsEngine.value !== 'cosyvoice3';
  box('dashscopeOptions').hidden = ttsEngine.value !== 'dashscope';
};

ttsEngine.addEventListener('change', syncVoicePanels);
voiceVolume.addEventListener('input', () => {
  paintRange(voiceVolume);
  box('voiceVolumeValue').textContent = voiceVolume.value + '%';
});

const petToggle = box('petToggle');
const fitControls = [...document.querySelectorAll('[data-fit]')];
const quickControls = ['smart', 'onTop', 'interactive', 'bubblePos'].map(box);
const petCursorMode = box('petCursorMode');
const petCursorMargin = box('petCursorMargin');
const petCursorRangeError = box('petCursorRangeError');
let petVisible = false;
let petBusy = false;
let refreshPending = false;
let feedbackTimer;
let selectedCursorMode = 'full';
let savedCursorMargin;

function paintRange(el) {
  el.style.setProperty('--fill', ((el.valueAsNumber - Number(el.min)) / (Number(el.max) - Number(el.min))) * 100 + '%');
}

function paintCursorMargin(value) {
  petCursorMargin.value = value;
  paintRange(petCursorMargin);
  box('petCursorMarginValue').textContent = `${value} 像素`;
}

function paintCursorMode(mode) {
  if (selectedCursorMode === 'nearby' && mode !== 'nearby') paintCursorMargin(savedCursorMargin);
  selectedCursorMode = mode;
  petCursorMode.value = mode;
  box('petCursorRange').hidden = mode !== 'nearby';
}

function paintPet(state) {
  petVisible = state.visible;
  box('petVisibility').textContent = petVisible ? '桌面显示中' : '已隐藏';
  petToggle.textContent = petVisible ? '隐藏桌宠' : '显示桌宠';
  box('petVisibility').classList.toggle('visible', petVisible);
  for (const button of fitControls) button.setAttribute('aria-pressed', String(button.dataset.fit === state.fit));
  for (const control of quickControls) {
    if (control.type === 'checkbox') control.checked = state[control.id];
    else control.value = state[control.id];
  }
  paintDshBridge();
  if (savedCursorMargin === undefined) {
    savedCursorMargin = state.cursorNearbyMargin;
    paintCursorMargin(savedCursorMargin);
    petCursorMargin.disabled = false;
  }
  paintCursorMode(state.cursorMode);
}

async function controlPet(action, value, message = '') {
  if (petBusy) {
    if (action === 'status') refreshPending = true;
    return;
  }
  petBusy = true;
  const feedback = box(['mood', 'say'].includes(action) ? 'previewFeedback' : 'petFeedback');
  const controls = [petToggle, petCursorMode, box('petTaskbar'), ...quickControls, ...fitControls];
  for (const el of controls) el.disabled = true;
  try {
    paintPet(await window.petManager.control(action, value));
    if (action !== 'status') {
      feedback.textContent = message;
      feedback.className = 'hint';
      if (feedback === box('petFeedback') && message) {
        clearTimeout(feedbackTimer);
        feedbackTimer = setTimeout(() => {
          if (feedback.textContent === message) feedback.textContent = '';
        }, 3000);
      }
    }
  } catch (error) {
    feedback.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    feedback.className = 'hint bad';
    if (action !== 'status') refreshPending = true;
  } finally {
    petBusy = false;
    for (const el of controls) el.disabled = false;
    if (refreshPending) {
      refreshPending = false;
      void controlPet('status');
    }
  }
}

petToggle.addEventListener('click', () => controlPet(petVisible ? 'hide' : 'show'));
for (const button of fitControls) button.addEventListener('click', () => {
  if (button.getAttribute('aria-pressed') !== 'true') void controlPet('fit', button.dataset.fit);
});
for (const el of quickControls) el.addEventListener('change', () => {
  void controlPet(el.id, el.type === 'checkbox' ? el.checked : el.value);
});
window.petManager.onPetChanged(() => controlPet('status'));
petCursorMode.addEventListener('change', () => controlPet('cursor-mode', petCursorMode.value, '已更新指针追踪模式'));
window.petManager.onCursorMode(paintCursorMode);
petCursorMargin.addEventListener('input', () => {
  const value = petCursorMargin.valueAsNumber;
  paintCursorMargin(value);
  petCursorRangeError.hidden = true;
  window.petManager.previewCursorMargin(value);
});
petCursorMargin.addEventListener('change', async () => {
  const value = petCursorMargin.valueAsNumber;
  try {
    const state = await window.petManager.control('cursor-margin', value);
    savedCursorMargin = state.cursorNearbyMargin;
  } catch {
    if (petCursorMargin.valueAsNumber === value) paintCursorMargin(savedCursorMargin);
    petCursorRangeError.textContent = '无法保存追踪范围，请再试一次。';
    petCursorRangeError.hidden = false;
  }
});
petCursorMargin.addEventListener('pointercancel', () => {
  window.petManager.previewCursorMargin(null);
  paintCursorMargin(savedCursorMargin);
});
box('petTaskbar').addEventListener('click', () => controlPet('taskbar', null, '已移到任务栏上方'));
box('petMoodPlay').addEventListener('click', () => controlPet('mood', box('petMood').value, '已发送表情'));
box('petSayForm').addEventListener('submit', (event) => {
  event.preventDefault();
  controlPet('say', box('petSayText').value, '已发送气泡');
});
window.addEventListener('focus', () => controlPet('status'));
window.petCfg.get().then(({ resolved }) => {
  const name = resolved.model?.split(/[\\/]/).filter(Boolean).pop();
  box('petModel').textContent = name === 'DeepSeek' ? '大肥鱼' : name || '未配置模型';
}).catch(() => {});
controlPet('status');

const chatSettings = box('chatSettings');
const chatPersonaForm = box('chatPersonaForm');
const chatPersona = box('chatPersona');
const chatPersonaFeedback = box('chatPersonaFeedback');
let defaultChatPersona = '';
const performanceSettings = box('chatPerformanceSettings');
const performanceMood = box('chatPerformanceMood');
const performancePreset = box('chatPerformancePreset');
const performanceSave = box('chatPerformanceSave');
const performanceRefresh = box('chatPerformanceRefresh');
const performanceStatus = box('chatPerformanceStatus');
let performanceBindings = {};
const touchCacheToggle = box('touchCache');
const performanceOptionsStatus = box('chatPerformanceOptionsStatus');
const afterglowPreview = box('chatAfterglowPreview');
let savedPerformanceOptions = {};

async function refreshTouchCache(clear=false) {
  const status=box('touchCacheStatus');
  try {
    const {count,bytes}=await window.petManager.performance(clear?'touch-clear':'touch-cache');
    status.textContent=count+' 条 · '+(bytes/1048576).toFixed(2)+' MB / 12 MB';
  } catch { status.textContent='点触缓存暂不可用'; }
}
box('clearTouchCache').onclick=()=>refreshTouchCache(true);
box('pageSettings')?.addEventListener('click',()=>refreshTouchCache());
void refreshTouchCache();
let lifeRevision = 0;
async function updateLife(reset = false) {
  const revision = ++lifeRevision;
  const enabled = !!savedPerformanceOptions.chatLife;
  box('lifeRow').hidden = !enabled;
  if (!enabled) return;
  try {
    const state = await window.petManager.performance(reset ? 'life-reset' : 'life-status');
    if (revision !== lifeRevision || !state) return;
    const until = new Date(state.until).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const mood = state.feeling ? state.feeling+' · '+state.source+'，剩 '+state.left+' 轮，最晚 '+until+' 回落' : '平静';
    box('lifeStatus').textContent = state.activity+' · '+state.energy+' ｜ '+mood;
  } catch { if (revision===lifeRevision) box('lifeStatus').textContent='状态暂时不可用'; }
}
box('lifeReset').onclick = () => updateLife(true);
box('chatPerformanceSettings').addEventListener('toggle',()=>updateLife());
setInterval(()=>{
  if (savedPerformanceOptions.chatLife && !document.hidden && box('chatPerformanceSettings').getClientRects().length &&
      box('chatPerformanceSettings').open) void updateLife();
},3000);
function paintPerformanceOptions(options) {
  savedPerformanceOptions = options;
  void updateLife();
  touchCacheToggle.checked = options.touchCache;
  box('afterglowHint').hidden = !options.chatAfterglow;
  if (performanceTakes[performanceMood.value]) paintTakes();
}
async function loadPerformanceOptions() {
  try {
    paintPerformanceOptions(await window.petManager.performance('options'));
    touchCacheToggle.disabled = false;
    afterglowPreview.disabled = false;
  } catch { performanceOptionsStatus.textContent = '无法读取表演选项，请重新打开管理器。'; }
}
touchCacheToggle.addEventListener('change', async () => {
  if (touchCacheToggle.disabled) return;
  touchCacheToggle.disabled = true;
  const status = box('touchCacheStatus');
  status.textContent = '正在保存…';
  try {
    paintPerformanceOptions(await window.petManager.performance('options-save', { touchCache: touchCacheToggle.checked }));
    await refreshTouchCache();
  } catch {
    touchCacheToggle.checked = savedPerformanceOptions.touchCache;
    status.textContent = '保存失败，请稍后重试。';
  } finally {
    touchCacheToggle.disabled = false;
  }
});
afterglowPreview.addEventListener('click', async () => {
  afterglowPreview.disabled = true;
  const serial = ++previewSerial;
  const emotion = performanceMood.value;
  const index = takeList.childElementCount ? lastTakeIndex ?? 1 : undefined;
  const name = performanceTakes[emotion]?.[index];
  takeStatus.textContent = name ? '正在预览「' + name + '」的余韵…' : '正在预览余韵…';
  try {
    const result = await window.petManager.performance('preview', { emotion, index });
    if (serial === previewSerial) takeStatus.textContent = !result.supported ? '这个情绪正常收尾，不保留余韵。' :
      result.status === 'completed' ? '预览已结束。' : '预览已停止。';
  } catch (error) {
    if (serial === previewSerial) takeStatus.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
  } finally { afterglowPreview.disabled = false; }
});
const addPreset = box('chatPerformanceAdd');
const presetRows = box('chatPresetRows');
const takeList = box('chatTakeList');
const takeStatus = box('chatTakeStatus');
const drafts = new Map();
let performanceCatalog = [], performanceTakes = {}, bindingsBusy = false, previewSerial = 0, lastTakeIndex;

function boundIds(mood) {
  const saved = performanceBindings[mood];
  return drafts.get(mood) || (Array.isArray(saved) ? saved : saved ? [saved] : []);
}
function selectedPresets() {
  return [...presetRows.querySelectorAll('select')].map(select => select.value).filter(Boolean);
}
async function previewOpening(index, id, name) {
  const serial = ++previewSerial;
  const mood = performanceMood.value;
  const includeAfterglow = index != null && savedPerformanceOptions.chatAfterglow;
  lastTakeIndex = index;
  takeStatus.textContent = '正在预览「' + name + '」' + (includeAfterglow ? '和余韵…' : '…');
  try {
    const result = await window.petManager.performance('preview-opening', { emotion:mood, index, id, includeAfterglow });
    if (serial === previewSerial) takeStatus.textContent = result.status === 'completed' ? '预览完成。' : '预览已停止。';
  } catch (error) {
    if (serial === previewSerial) takeStatus.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
}
function paintTakes() {
  const mood = performanceMood.value;
  const ids = selectedPresets();
  const selected = ids.map(id => performanceCatalog.find(p => p.id === id)).filter(Boolean);
  const stock = selected.find(p => p.stock === mood);
  const vary = savedPerformanceOptions.chatActingVariation;
  const hint = box('chatActingHint');
  const bindingHint = box('chatBindingHint');
  const canVary = stock || !selected.length;
  hint.textContent = !vary ? '聊天使用第一套可用预设，未绑定时使用原版内置动作。'
    : !canVary ? '自定义动作按原编排播放。绑定多套可依次轮换。'
    : mood === 'neutral' && savedPerformanceOptions.chatAfterglow ? '点击连看表演和约 3 秒的收尾。「预览余韵」可单看刚选的收尾。'
    : savedPerformanceOptions.chatAfterglow ? '下方从轻到重，点击连播表演和余韵。「预览余韵」默认看中间一套，选过后跟随选择。'
    : '下方从轻到重，点击预览主表演。「预览余韵」可单看对应收尾。';
  takeList.replaceChildren();
  if (canVary && vary) {
    for (const [index, name] of (performanceTakes[mood] || []).entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      const title = document.createElement('span'), action = document.createElement('span');
      title.textContent = name;
      action.textContent = '预览';
      button.append(title, action);
      button.addEventListener('click', () => previewOpening(index, stock?.id, name));
      takeList.append(button);
    }
  }
  const missing = ids.length !== selected.length;
  const adding = presetRows.querySelector('select[data-pending]');
  const duplicate = new Set(ids).size !== ids.length;
  bindingHint.textContent = duplicate ? '请移除重复的预设。' : missing ? '已失效的预设会跳过。全部失效时使用内置表演。'
    : ids.length > 1 ? (vary ? '按顺序轮换绑定，单轮只用一套。' : '当前配置使用第一套有效预设。')
    : stock && vary ? '新演法会沿用鲸语预设的部分身体动作。'
    : ids.length ? '可添加另一套鲸语预设参与轮换。' : '未绑定时使用内置表演。';
  addPreset.disabled = bindingsBusy || Boolean(adding) || duplicate || !ids.length || ids.length >= 8 || !performanceCatalog.some(p => !ids.includes(p.id));
  performanceSave.disabled = bindingsBusy || Boolean(adding) || duplicate;
}
function showPerformanceBinding() {
  const mood = performanceMood.value;
  const ids = boundIds(mood);
  presetRows.replaceChildren();
  const change = values => {
    drafts.set(mood, values);
    performanceStatus.textContent = '修改后请保存绑定。';
    showPerformanceBinding();
  };
  for (const [index, id] of (ids.length ? ids : ['']).entries()) {
    const row = document.createElement('div');
    row.className = 'field';
    const select = index ? document.createElement('select') : performancePreset;
    select.setAttribute('aria-label', '鲸语预设 ' + (index + 1));
    const item = performanceCatalog.find(p => p.id === id);
    if (index && !id) select.dataset.pending = 'true';
    const empty = index && !id ? '请选择另一套预设' : ids.length > 1 ? '移除此预设' : '内置表演';
    select.replaceChildren(new Option(empty, ''), ...performanceCatalog.map(p =>
      new Option(p.stock ? p.name.replace(/ [a-z]+$/u, '') : p.name, p.id)));
    if (id && !item) select.add(new Option('预设已失效', id));
    for (const option of select.options) option.disabled = option.value !== id && ids.includes(option.value);
    select.value = id;
    select.title = item?.name || select.selectedOptions[0]?.textContent || '';
    select.disabled = bindingsBusy;
    select.onchange = () => {
      change(selectedPresets());
      presetRows.querySelectorAll('select')[Math.min(index, presetRows.children.length - 1)]?.focus();
    };
    row.append(select);
    function action(label, fn) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'text-action';
      button.textContent = label;
      button.setAttribute('aria-label', label + '「' + (item?.name || '失效预设') + '」');
      button.addEventListener('click', fn);
      button.disabled = bindingsBusy;
      row.append(button);
    }
    if (item) action('预览原版', () => previewOpening(null, item.id, item.name));
    if (ids.length > 1) action(id ? '移除' : '取消', () => change(ids.filter((_, i) => i !== index)));
    presetRows.append(row);
  }
  paintTakes();
}
function setBindingBusy(busy) {
  bindingsBusy = busy;
  for (const element of [performanceMood, performanceRefresh, performanceSave, addPreset, ...presetRows.querySelectorAll('select, button')]) {
    element.disabled = busy;
  }
}
async function refreshPerformances() {
  if (bindingsBusy) return;
  setBindingBusy(true);
  performanceStatus.textContent = '正在读取鲸语预设…';
  try {
    const { presets, bindings, takes } = await window.petManager.performance('list');
    performanceBindings = bindings;
    performanceCatalog = presets;
    performanceTakes = takes;
    setBindingBusy(false);
    showPerformanceBinding();
    performanceStatus.textContent = drafts.has(performanceMood.value) ? '修改后请保存绑定。' : '';
  } catch {
    setBindingBusy(false);
    if (performanceTakes[performanceMood.value]) showPerformanceBinding();
    else performanceSave.disabled = performancePreset.disabled = addPreset.disabled = true;
    performanceStatus.textContent = '无法读取鲸语预设，请在舞台启动后刷新。';
  }
}

performanceSettings.addEventListener('toggle', () => {
  if (performanceSettings.open) refreshPerformances();
});
performanceRefresh.addEventListener('click', refreshPerformances);
performanceMood.addEventListener('change', () => {
  lastTakeIndex = null;
  previewSerial++;
  takeStatus.textContent = '';
  if (!performancePreset.disabled) {
    showPerformanceBinding();
    performanceStatus.textContent = drafts.has(performanceMood.value) ? '修改后请保存绑定。' : '';
  }
});
addPreset.addEventListener('click', () => {
  const ids = selectedPresets();
  const next = performanceCatalog.find(p => !ids.includes(p.id));
  if (!next || ids.length >= 8) return;
  drafts.set(performanceMood.value, [...ids, '']);
  showPerformanceBinding();
  presetRows.lastElementChild.querySelector('select').focus();
  performanceStatus.textContent = '请选择预设后保存绑定。';
});
box('chatPerformanceForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (performanceSave.disabled) return;
  const emotion = performanceMood.value, ids = selectedPresets();
  setBindingBusy(true);
  try {
    performanceBindings = await window.petManager.performance('save', { emotion, ids });
    drafts.delete(emotion);
    performanceStatus.textContent = '已保存，下轮对话生效。';
  } catch {
    performanceStatus.textContent = '保存绑定失败，请稍后再试。';
  } finally {
    setBindingBusy(false);
    showPerformanceBinding();
  }
});

loadPerformanceOptions();
const chatVendor = box('chatVendor');
const chatProtocol = box('chatProtocol');
const chatBase = box('chatBase');
const chatModel = box('chatModel');
const chatKey = box('chatKey');
const chatText = box('chatText');
const chatLog = box('chatLog');
const chatFeedback = box('chatFeedback');
const chatStop = box('chatStop');
const chatPhase = box('chatPhase');
const chatPerformanceInfo = box('chatPerformanceInfo');
const chatButtons = [...chatSettings.querySelectorAll('button'), ...chatPersonaForm.querySelectorAll('button'),
  box('chatSendButton'), box('chatClear')];
let chatPresets = {};
let chatPending = false;
let chatStateRevision = -1;
let chatHistoryRevision = -1;
let chatActive = false;
let chatRunning = false;
let chatTurnId;

const chatPhases = {
  idle: '可以开始对话',
  recording: '正在听，松开快捷键发送',
  transcribing: '正在识别语音…',
  thinking: '大肥鱼正在回复…',
  observing: '大肥鱼正在看这张画面…',
  searching: '正在联网搜索…',
  synthesizing: '正在准备语音…',
  playing: '正在播报',
  performing: '正在表演',
  stopped: '已打断',
  error: '对话未完成',
};
box('petMood').replaceChildren(...[...performanceMood.options].map(option => option.cloneNode(true)));
const emotionLabels = new Map([...performanceMood.options].map(option => [
  option.value, option.textContent.trim().split(/\s+/)[0],
]));

box('pageChat').addEventListener('change', () => {
  chatLog.scrollTop = chatLog.scrollHeight;
});

function paintChat(history) {
  const lines = history.flatMap(({ role, content, sources, origin }) => {
    const line = document.createElement('p');
    const name = document.createElement('strong');
    name.textContent = origin === 'screen-question' ? (role === 'user' ? '你 · 问画面　' : '大肥鱼 · 共享画面　')
      : role === 'user' ? '你　' : origin === 'screen-auto' ? '大肥鱼 · 陪看　' : '大肥鱼　';
    line.classList.toggle('outgoing', role === 'user');
    line.append(name, content);
    if (!sources) return [line];
    const details = document.createElement('details');
    const heading = document.createElement('summary');
    heading.textContent = sources.length ? `搜索结果（${sources.length} 条）` : '搜索无结果';
    details.append(heading);
    for (const { title, url } of sources) {
      const source = document.createElement('p');
      source.textContent = title + '\n' + url;
      details.append(source);
    }
    return [line, details];
  });
  box('chatEmpty').hidden = lines.length > 0;
  chatLog.replaceChildren(...lines);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function syncChatButtons() {
  chatButtons.forEach(button => { button.disabled = chatPending || (button.id === 'chatSendButton' ? chatActive : chatRunning); });
  chatStop.disabled = !chatRunning;
}

function paintChatState(state) {
  if (!state || state.revision <= chatStateRevision) return;
  chatStateRevision = state.revision;
  chatRunning = state.active;
  chatActive = state.active && !['proactive', 'screen', 'dsh', 'commission', 'touch','reminder'].includes(state.origin);
  chatTurnId = state.turnId;
  syncChatButtons();
  chatPhase.textContent = state.phase === 'recording' && state.origin === 'voice-call' ? '正在听，说完稍等一下' :
    (state.active && state.origin === 'proactive' ? '主动陪伴 · ' : '') + chatPhases[state.phase];
  const details = [];
  if (state.emotion) details.push(`情绪：${emotionLabels.get(state.emotion) || state.emotion}`);
  if (state.performance) details.push(state.performance);
  if (state.performanceNote) details.push(state.performanceNote);
  chatPerformanceInfo.textContent = details.length ? (state.active ? '正在表演 · ' : '最近一次 · ') + details.join(' · ') : '';
  chatPerformanceInfo.hidden = !details.length;
  box('chatNotice').textContent = state.notice || '';
  box('chatNotice').hidden = !state.notice;
  if (state.historyRevision !== chatHistoryRevision) {
    chatHistoryRevision = state.historyRevision;
    paintChat(state.pendingText
      ? [...state.history, { role: 'user', content: state.pendingText }]
      : state.history);
  }
}

function chooseChatVendor(config = {}) {
  const preset = chatPresets[chatVendor.value];
  const deepSeek = chatVendor.value === 'deepseek';
  box('chatWebSearchOption').hidden = !deepSeek;
  box('chatWebSearchHint').hidden = !deepSeek;
  box('legacyRoutingOption').hidden = !deepSeek || !config.webSearch;
  box('chatWebSearch').onchange = () => { box('legacyRoutingOption').hidden = !deepSeek || !box('chatWebSearch').checked; };
  box('legacyRouting').checked = deepSeek && config.legacyRouting === true;
  box('chatWebSearch').checked = deepSeek && config.webSearch === true;
  chatBase.readOnly = !!preset;
  chatProtocol.hidden = !!preset;
  chatBase.value = preset?.base || config.base || '';
  chatModel.value = config.model || preset?.model || '';
  chatProtocol.value = config.protocol === 'responses' ? 'responses' : 'chat';
  chatKey.value = '';
  chatKey.placeholder = 'API Key';
  box('chatClearKey').checked = false;
}

async function chatAction(action, value, pending, onSuccess, feedback = chatFeedback) {
  if (chatPending) return;
  chatPending = true;
  syncChatButtons();
  feedback.className = 'hint';
  feedback.textContent = pending;
  try {
    onSuccess(await window.petManager.chat(action, value));
  } catch (error) {
    feedback.className = 'hint bad';
    feedback.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
  } finally {
    chatPending = false;
    syncChatButtons();
  }
}

chatVendor.addEventListener('change', () => chooseChatVendor());
box('chatPersonaReset').addEventListener('click', () => {
  chatPersona.value = defaultChatPersona;
  chatPersonaFeedback.className = 'hint';
  chatPersonaFeedback.textContent = '已填入默认人设，保存后生效。';
});
chatPersonaForm.addEventListener('submit', event => {
  event.preventDefault();
  const draft = chatPersona.value;
  chatAction('save-persona', draft, '正在保存…', persona => {
    if (chatPersona.value === draft) chatPersona.value = persona;
    chatPersonaFeedback.textContent = '人设已保存。';
  }, chatPersonaFeedback);
});
box('chatConfig').addEventListener('submit', event => {
  event.preventDefault();
  const clearKey = box('chatClearKey').checked;
  chatAction('save', {
    vendor: chatVendor.value, protocol: chatProtocol.value, base: chatBase.value.trim(),
    model: chatModel.value.trim(), key: clearKey ? '' : chatKey.value, clearKey,
    webSearch: box('chatWebSearch').checked, legacyRouting: box('legacyRouting').checked,
  }, '正在保存…', ({ hasKey }) => {
    chatKey.value = '';
    chatKey.placeholder = hasKey ? '已保存 API Key' : 'API Key';
    box('chatClearKey').checked = false;
    box('chatSetup').hidden = true;
    box('chatConfigFeedback').textContent = '模型连接已保存。';
  }, box('chatConfigFeedback'));
});
box('chatSend').addEventListener('submit', event => {
  event.preventDefault();
  if (chatActive) return;
  const message = chatText.value;
  chatAction('send', message, '', () => {
    if (chatText.value === message) { chatText.value = ''; chatText.dispatchEvent(new Event('input')); }
  });
});
box('chatClear').addEventListener('click', () => chatAction('clear', null, '', () => {
  chatFeedback.textContent = '已开始新对话';
}));
chatStop.addEventListener('click', async () => {
  try {
    await window.petManager.chat('stop', chatTurnId);
    chatText.focus();
  } catch (error) {
    chatFeedback.className = 'hint bad';
    chatFeedback.textContent = error.message;
  }
});
const voiceCallButton = box('voiceCallButton');
const voiceCallStatus = box('voiceCallStatus');
let voiceCallState = { revision: -1 }, voiceCallBusy = false;
function paintVoiceCall(state) {
  if (state.revision < voiceCallState.revision) return;
  voiceCallState = state;
  voiceCallButton.textContent = state.active ? '结束语音通话' : '开始语音通话';
  voiceCallButton.disabled = voiceCallBusy;
  const message = state.error || {
    starting: '正在打开麦克风…', listening: '通话中，可以直接说话。',
    recording: '通话中，正在听你说话。', waiting: '通话中，处理完这轮后继续监听。',
    discarding: '已丢弃这句，等停顿后可以继续说。',
    paused: '通话中，播报结束后继续监听。',
  }[state.phase];
  voiceCallStatus.textContent = message || '';
  voiceCallStatus.hidden = !message;
  voiceCallStatus.classList.toggle('bad', Boolean(state.error));
}
window.petManager.onVoiceCall(paintVoiceCall);
window.petManager.voiceCall('get').then(paintVoiceCall).catch(() => {});
voiceCallButton.addEventListener('click', async () => {
  voiceCallBusy = true;
  voiceCallButton.disabled = true;
  try { paintVoiceCall(await window.petManager.voiceCall(voiceCallState.active ? 'stop' : 'start')); }
  catch (error) {
    voiceCallStatus.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    voiceCallStatus.hidden = false;
    voiceCallStatus.classList.add('bad');
  } finally {
    voiceCallBusy = false;
    voiceCallButton.disabled = false;
  }
});
window.petManager.onVoiceNotice(message => {
  chatFeedback.className = 'hint bad';
  chatFeedback.textContent = message;
});
window.petManager.onChatState(state => {
  if (state.active) chatFeedback.textContent = '';
  paintChatState(state);
});
chatAction('get', null, '', ({ presets, config, hasKey, state, voiceShortcutReady, persona, defaultPersona, personaMaxLength }) => {
  chatPresets = presets;
  box('chatSetup').hidden = !!config.vendor;
  chatVendor.value = config.vendor || 'deepseek';
  chooseChatVendor(config);
  if (hasKey) chatKey.placeholder = '已保存 API Key';
  defaultChatPersona = defaultPersona;
  chatPersona.maxLength = personaMaxLength;
  chatPersona.value = persona;
  chatPersona.disabled = false;
  paintChatState(state);
  if (!voiceShortcutReady) {
    box('voiceShortcut').textContent = '快捷键注册失败，请释放 Ctrl + Shift + 空格后重启桌宠。';
    box('chatEmptyHint').textContent = '输入一句话，或开启语音通话。';
  }
});

// ---- 帧率：30 / 60 / 90 预设 + 自定义（0 = 不限）----
const fpsSel = box('fps');
const fpsCustom = box('fpsCustom');
const fpsVal = box('fpsVal');

function fpsFromUi() {
  if (fpsSel.value === 'custom') {
    const n = Number(fpsCustom.value);
    return Number.isFinite(n) && n >= 0 && n <= 240 && fpsCustom.value.trim() !== '' ? Math.round(n) : null;
  }
  return Number(fpsSel.value);
}

function paintFps(n) {
  const v = Number.isFinite(n) ? Math.max(0, Math.min(240, Math.round(n))) : 60;
  fpsVal.textContent = v === 0 ? '不限' : v + ' fps';
  if (v === 30 || v === 60 || v === 90) {
    fpsSel.value = String(v);
    fpsCustom.value = '';
    fpsCustom.hidden = true;
  } else {
    fpsSel.value = 'custom';
    fpsCustom.value = String(v);
    fpsCustom.hidden = false;
  }
}

async function applyFps(n) {
  if (n === null || !Number.isFinite(n)) {
    statusEl.className = 'hint bad';
    statusEl.textContent = '帧率要填 0–240 之间的整数（0 = 不限）。';
    return;
  }
  const v = Math.max(0, Math.min(240, Math.round(n)));
  try {
    await window.petCfg.save({ stageFps: v });
    paintFps(v);
    statusEl.className = 'hint good';
    statusEl.textContent = v === 0 ? '帧率已设为不限，正在重载舞台…' : `帧率已设为 ${v} fps，正在重载舞台…`;
  } catch (e) {
    statusEl.className = 'hint bad';
    statusEl.textContent = '设置帧率失败：' + e.message;
  }
}

fpsSel.addEventListener('change', () => {
  if (fpsSel.value === 'custom') {
    fpsCustom.hidden = false;
    fpsCustom.focus();
    return;
  }
  fpsCustom.hidden = true;
  applyFps(Number(fpsSel.value));
});

fpsCustom.addEventListener('change', () => applyFps(fpsFromUi()));
fpsCustom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyFps(fpsFromUi()); } });

const readSize = () => {
  const h = Number(r.value);
  const w = Math.round(h * aspect);
  paintRange(r);
  sizeVal.textContent = w + ' × ' + h;
  return { w, h };
};

function paintStatus(res) {
  box('setupNeeded').hidden = !!res?.ok;
  if (!res) { statusEl.textContent = ''; return; }
  if (res.problems && res.problems.length) {
    statusEl.className = 'hint bad';
    statusEl.textContent = res.problems.join('\n');
  } else {
    statusEl.className = 'hint good';
    statusEl.textContent = '依赖齐全，可以启动。';
  }
}

let formLoaded;
function changedSettings(patch) {
  if (!formLoaded) throw Error('设置尚未加载，请重新打开管理器');
  const base = formLoaded;
  const previous = {};
  const fields = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'asrModelDirs') {
      const dirs = Object.entries(value).filter(([engine,dir]) => dir !== (base[key]?.[engine] || ''));
      if (dirs.length) {
        fields[key] = Object.fromEntries(dirs);
        previous[key] = Object.fromEntries(dirs.map(([engine])=>[engine,base[key]?.[engine] || '']));
      }
      continue;
    }
    const initial = key==='chatSpeech' ? base.chatSpeech !== false
      : key==='cosyVoicePrewarm' && base[key]==null ? base.ttsEngine==='cosyvoice3'
      : key==='voiceVolume' ? Math.round(base[key]*100)/100 : base[key];
    if (value === initial) continue;
    fields[key] = value;
    if (key!=='dashscopeKeyPlain') previous[key]=base[key];
  }
  return {fields,previous};
}

async function loadConfig() {
  try {
    const { cfg, resolved } = await window.petCfg.get();
    for (const id of FIELDS) {
      const v = cfg[id];
      box(id).value = v === null || v === undefined ? '' : String(v);
    }
    dshConfig = cfg;
    formLoaded = { ...cfg };
    dshWatch.checked = !!cfg.dshWatch;
    dshDirectory.value = cfg.dshSessionsDir || '';
    dshFollowMode.value = ['project', 'session'].includes(cfg.dshFollowMode) ? cfg.dshFollowMode : 'recent';
    for (const [select, value] of [[dshFollowProject, cfg.dshFollowProject], [dshFollowSession, cfg.dshFollowSession]]) {
      select.replaceChildren(new Option(value ? '上次选择（暂未找到）' : '', value || ''));
    }
    dshFollowFields.disabled = false;
    paintDshWatch();
    void refreshDshWatch();
    box('bridge').checked = cfg.bridge !== false;
    box('tickBubble').checked = cfg.tickBubble !== false;
    box('dshAutoMood').checked = cfg.autoMood !== false;
    box('bridge').disabled = box('tickBubble').disabled = box('dshAutoMood').disabled = false;
    paintDshBridge();
    paintFps(Number(cfg.stageFps));
    ttsEngine.value = ['dashscope', 'cosyvoice3', 'kokoro'].includes(cfg.ttsEngine) ? cfg.ttsEngine : 'cosyvoice3';
    syncVoicePanels();
    box('dashscopeVoice').value = cfg.dashscopeVoice || '';
    box('dashscopeModel').value = cfg.dashscopeModel || '';
    box('dashscopeHost').value = cfg.dashscopeHost || '';
    box('dashscopeKey').value = '';
    box('dashscopeKey').placeholder = cfg.dashscopeKey ? '已保存（留空不改）' : 'sk-...（也可写 data/dashscope.key）';
    box('chatSpeech').checked = cfg.chatSpeech !== false;
    voiceVolume.value = String(Math.round(100 * Number(cfg.voiceVolume)));
    voiceVolume.dispatchEvent(new Event('input'));
    box('cosyVoiceGpu').checked = cfg.cosyVoiceGpu !== false;
    box('cosyVoicePrewarm').checked = cfg.cosyVoicePrewarm === true
      || (cfg.cosyVoicePrewarm == null && ttsEngine.value === 'cosyvoice3');
    box('cosyVoiceIdleMin').value = String(Number.isFinite(Number(cfg.cosyVoiceIdleMin)) ? Number(cfg.cosyVoiceIdleMin) : 20);
    cosyVoicePort.value = cfg.cosyVoicePort;
    box('cosyVoiceRef').value = cfg.cosyVoiceRef || '';
    box('cosyVoiceRefText').value = cfg.cosyVoiceRefText || '';
    asrEngine.value = cfg.asrEngine === 'paraformer' ? 'paraformer' : 'sensevoice';
    asrModelDrafts = { sensevoice: '', paraformer: '', ...cfg.asrModelDirs };
    if (!cfg.asrModelDirs) asrModelDrafts[asrEngine.value] = cfg.asrModelDir || '';
    showAsrModelDir(asrEngine.value);
    box('asrStreamingPreview').checked = cfg.asrStreamingPreview !== false;
    box('asrThreads').value = String(Number.isFinite(Number(cfg.asrThreads)) ? Number(cfg.asrThreads) : 2);
    paintStatus(resolved);
    box('saveVoice').disabled = box('save').disabled = false;
  } catch (e) {
    statusEl.className = 'hint bad';
    statusEl.textContent = '读配置失败：' + e.message;
    box('voiceStatus').textContent = statusEl.textContent;
    box('voiceStatus').className = 'hint bad';
    box('setupNeeded').hidden = false;
  }
}

(async () => {
  try {
    const s = await window.petSize.get();
    if (s && s.h) {
      aspect = s.aspect || s.w / s.h;
      r.min = String(s.min || 420);
      r.max = String(s.max || 1400);
      r.value = String(Math.min(Number(r.max), Math.max(Number(r.min), Math.round(s.h / 10) * 10)));
    }
  } catch {}
  readSize();
  loadConfig();
})();

r.addEventListener('input', () => { const { w, h } = readSize(); window.petSize.preview(w, h); });
r.addEventListener('change', () => { const { w, h } = readSize(); window.petSize.commit(w, h); });

for (const btn of document.querySelectorAll('[data-pick]')) {
  btn.addEventListener('click', async () => {
    const id = btn.dataset.pick;
    try {
      const picked = await window.petCfg.pick(id);
      if (picked) box(id).value = picked;
    } catch {}
  });
}

for (const [id, key, label] of [['bridge', 'bridge', '点触回话'], ['tickBubble', 'tickBubble', '阶段气泡'], ['dshAutoMood', 'autoMood', '会话表情']]) {
  const control = box(id);
  control.addEventListener('change', async () => {
    if (control.disabled) return;
    const enabled = control.checked;
    control.disabled = true;
    try {
      await window.petCfg.save({ [key]: enabled });
      if (id === 'bridge') paintDshBridge();
      else tellDsh(label + (enabled ? '已开启。' : '已关闭。'));
    } catch {
      control.checked = !enabled;
      if (id === 'bridge') {
        const status = box('dshBridgeStatus');
        status.className = 'hint bad';
        status.textContent = '点触回话设置未保存，请重试。';
      } else tellDsh(label + '设置未保存，请重试。', true);
    } finally {
      control.disabled = false;
    }
  });
}

box('dshFollowForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (dshFollowFields.disabled) return;
  const patch = { dshWatch: dshWatch.checked, dshSessionsDir: dshDirectory.value.trim(), dshFollowMode: dshFollowMode.value,
    dshFollowProject: dshFollowProject.value, dshFollowSession: dshFollowSession.value };
  if (patch.dshWatch && !patch.dshSessionsDir) {
    tellDsh('请选择 DSH 主目录或 sessions 目录。', true);
    dshDirectory.focus();
    return;
  }
  const dshTarget = patch.dshFollowMode === 'project' ? dshFollowProject : patch.dshFollowMode === 'session' ? dshFollowSession : null;
  if (patch.dshWatch && dshTarget && !dshTarget.value) {
    tellDsh(dshWatchState.sessions.length ? '请选择跟随目标。' : '请先用「跟随最近活跃会话」保存，读取会话后再选择目标。', true);
    dshTarget.focus();
    return;
  }
  dshFollowFields.disabled = true;
  tellDsh('正在保存联动设置…');
  try {
    const resolved = await window.petCfg.save(patch);
    Object.assign(dshConfig, patch);
    paintDshWatch();
    paintStatus(resolved);
    tellDsh('联动设置已保存。');
    void refreshDshWatch();
  } catch {
    tellDsh('联动设置未保存，请重试。', true);
  } finally {
    dshFollowFields.disabled = false;
  }
});

function voicePatch() {
  const patch = {};
  patch.ttsEngine = ttsEngine.value;
  patch.chatSpeech = box('chatSpeech').checked;
  patch.voiceVolume = Number(voiceVolume.value) / 100;
  if (patch.ttsEngine === 'dashscope') {
    patch.dashscopeVoice = box('dashscopeVoice').value.trim();
    patch.dashscopeModel = box('dashscopeModel').value.trim();
    patch.dashscopeHost = box('dashscopeHost').value.trim();
    const key = box('dashscopeKey').value.trim();
    if (key) patch.dashscopeKeyPlain = key;
  }
  // 预热和空闲卸载跟引擎无关：用云端时也可能想留着本地兜底热着
  patch.cosyVoicePrewarm = box('cosyVoicePrewarm').checked;
  { const n = Number(box('cosyVoiceIdleMin').value); patch.cosyVoiceIdleMin = Number.isFinite(n) && n >= 0 ? Math.round(n) : 20; }
  patch.asrEngine = asrEngine.value;
  asrModelDrafts[shownAsrEngine] = asrModelDir.value.trim();
  asrModelDir.value = asrModelDrafts[shownAsrEngine];
  if (!asrModelDir.validity.valid) {
    box('asrOptions').open = true;
    asrModelDir.reportValidity();
    return;
  }
  patch.asrModelDirs = { ...asrModelDrafts };
  patch.asrStreamingPreview = box('asrStreamingPreview').checked;
  { const n = Number(box('asrThreads').value); patch.asrThreads = Number.isFinite(n) && n >= 1 ? Math.min(16, Math.round(n)) : 2; }
  if (patch.ttsEngine === 'cosyvoice3') {
    if (!cosyVoicePort.validity.valid) {
      box('cosyVoiceOptions').open = true;
      cosyVoicePort.reportValidity();
      return;
    }
    patch.cosyVoicePort = cosyVoicePort.valueAsNumber;
    patch.cosyVoiceGpu = box('cosyVoiceGpu').checked;
    patch.cosyVoiceRef = box('cosyVoiceRef').value.trim();
    patch.cosyVoiceRefText = box('cosyVoiceRefText').value.trim();
  }
  return patch;
}

function stagePatch() {
  const patch = {};
  for (const id of FIELDS) {
    const input = box(id);
    if (id === 'stagePort' || id === 'moodPort') {
      if (!input.reportValidity()) return;
      patch[id] = input.valueAsNumber;
    } else patch[id] = input.value.trim();
  }
  return patch;
}

// 右键改变了音量或自动播报时，只同步没有编辑过的字段。保留草稿并让主进程检测冲突。
window.petManager.onVoiceChanged(patch => {
  if (!formLoaded) return;
  if ('chatSpeech' in patch && box('chatSpeech').checked === (formLoaded.chatSpeech !== false)) {
    box('chatSpeech').checked = formLoaded.chatSpeech = patch.chatSpeech;
  }
  if ('voiceVolume' in patch && voiceVolume.valueAsNumber === Math.round(formLoaded.voiceVolume * 100)) {
    formLoaded.voiceVolume = patch.voiceVolume;
    voiceVolume.value = String(Math.round(patch.voiceVolume * 100));
    voiceVolume.dispatchEvent(new Event('input'));
  }
});

async function saveSettings(button, getPatch, status) {
  const patch = getPatch();
  if (!patch) return;
  button.disabled = true;
  try {
    const { fields, previous } = changedSettings(patch);
    if (!Object.keys(fields).length) {
      status.className = 'hint';
      status.textContent = button.parentElement.querySelector('[data-restart]').hidden
        ? '当前设置没有变更。' : '设置已保存，重启应用后全部生效。';
      return;
    }
    const resolved = await window.petCfg.save(fields, previous);
    if (fields.asrModelDirs) Object.assign(formLoaded.asrModelDirs, fields.asrModelDirs);
    for (const key of Object.keys(previous)) if (key !== 'asrModelDirs') formLoaded[key] = fields[key];
    if (fields.dashscopeKeyPlain && box('dashscopeKey').value.trim() === fields.dashscopeKeyPlain) {
      box('dashscopeKey').value = '';
      box('dashscopeKey').placeholder = '已保存（留空不改）';
    }
    paintStatus(resolved);
    if (!resolved.ok) {
      if (status !== statusEl) {
        status.className = 'hint bad';
        status.textContent = '语音已保存。请先补齐设置中的舞台与模型路径。';
      }
      return;
    }
    status.className = 'hint good';
    status.textContent = '已保存。重启应用后全部生效，重启前请保存其他页面的修改。';
    button.parentElement.querySelector('[data-restart]').hidden = false;
  } catch (error) {
    status.className = 'hint bad';
    status.textContent = '保存失败，' + error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
  } finally {
    button.disabled = false;
  }
}

box('saveVoice').onclick = () => saveSettings(box('saveVoice'), voicePatch, box('voiceStatus'));
box('save').onclick = () => saveSettings(box('save'), stagePatch, statusEl);
for (const button of document.querySelectorAll('[data-restart]')) {
  button.onclick = () => window.petCfg.restart();
}

box('reset').onclick = () => {
  aspect = 380 / 680;
  r.value = '680';
  const { w, h } = readSize();
  window.petSize.commit(w, h);
};
window.petSize.onChanged(({ width, height }) => {
  aspect = width / height;
  r.value = String(height);
  readSize();
});

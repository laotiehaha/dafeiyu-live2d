const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, shell, clipboard, Notification, powerMonitor, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { spawn, execFile } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

// —— 配置：所有外部依赖（鲸语仓库 / 模型 / Python / 端口 / 可选集成）都在 data/config.json ——
const runtime = require('./startup-options').consume();
const CFG = require('./config');
const localRequest = require('./local-request');
fs.mkdirSync(CFG.DATA_DIR,{recursive:true});
app.setPath('userData', CFG.DATA_DIR);
try { CFG.load(); }
catch {
  app.whenReady().then(() => {
    const choice = dialog.showMessageBoxSync({
      type:'warning', title:'大肥鱼桌宠', message:'配置无法读取，已停止启动。',
      detail:'可尝试恢复上一次保存的配置。损坏的原件会留在 data 目录，恢复成功后自动重启。',
      buttons:['退出','恢复上一版'], defaultId:0, cancelId:0,
    });
    if(choice===1) try { CFG.restore(); app.relaunch(); }
    catch { dialog.showErrorBox('无法恢复','请检查 data/config.json 和本机加密备份 config.json.bak。'); }
    app.quit();
  });
  return;
}
const chat = require('./chat');
const dashscope = require('./dashscope');
const { varyPosture, analyzeVoice, fitSpeech, speechGestures, speechHandActions, shapeChatMotion, splitChatText, TONE_STYLES, speechBeatActions, motionVocabulary } = require('./chat-choreography');
const { addFreeActions, afterglowPlan, createPerformanceCoordinator, actionResources } = require('./chat-performance');
const { takeNames, stockEmotion, bindingIds, saveBinding, createDirector, takeActions } = require('./chat-acting');
const { chatSentenceEnds, shortHead } = require('./speech-segments');
const { presentReply } = require('./reply-playback');
const { SPEECH_RENDERER_JS } = require('./speech-renderer');
const { matchOpening } = require('./take-afterglow');
const { TAKE_HANDOFF_JS } = require('./take-handoff-renderer');
const { presenceMode, PRESENCE_RENDERER_JS } = require('./presence-renderer');
const { openVoiceCallCapture } = require('./voice-call');
const { cosyProsody, addCosyPause, COSY_TONE_LINE, COSY_TONE_DEMOS } = require('./cosy-prosody');
const { createVoiceBargeProbe, playbackFloor } = require('./voice-barge');
const { createLocalAsr, ASR_LABEL, engineLabel } = require('./local-asr');
const { createStreamingAsr } = require('./streaming-asr');
const asrBubble = require('./asr-bubble');
const { DESKTOP_REPLY_JS } = require('./desktop-reply');
const { createExpressionHistory } = require('./chat-expression-history');
const { openProactive, createProactiveService } = require('./proactive');
const { createDelivery } = require('./reply-progress');
const { openMemory, recentTurnsOf, MAX_RECENT_TURNS } = require('./memory');
const { conversationContext, historyForContext } = require('./conversation-context');
const { CompanionSession } = require('./generated/session');
const companion = new CompanionSession();
const { createMemoryAssist } = require('./memory-assist');
const { formatReminderTime, openSchedule, createReminderScheduler } = require('./schedule');
const { openCommissions } = require('./commissions');
const { createOutputScheduler, admission, proactiveActivity, isBackgroundReply } = require('./companion-output');
const { createScheduleBrief, createHabitFlow, readHabit, habitAction } = require('./daily-companionship');
const { createDesktopOperations } = require('./desktop-operations');
const { createEventReminderFlow } = require('./event-reminder');
const { createEventReview } = require('./event-review');
const { createLife, lifeVoice, sensitive } = require('./companion-life');
const { routeCapability, executeCapability } = require('./chat-capabilities');
const { windowSources, captureWindow, openCapture } = require('./screen-capture');
const { screenModel, readScreen } = require('./screen-vision');
const { asksForSharedView } = require('./screen-question');
const { createTurn } = require('./turn-metrics');
const { openUsage } = require('./usage');
const { createScreenObservation, screenBudget, validLimit } = require('./screen-observation');
const { createDragMotion } = require('./drag');
const { touchEvent, createTouchReactions } = require('./pet-touch');
const { createStageOwner } = require('./stage-owner');
const { stageFiles, diagnosticSnapshot, cosyBackend } = require('./runtime-diagnostics');
const { safeStorage, net, globalShortcut } = require('electron');
const DATA = CFG.DATA_DIR;
const desktopOps = createDesktopOperations({
  file: path.join(DATA, 'desktop-access.sqlite'),
  openApp: target => shell.openPath(target),
  async approveDraft({ target, body, signal }) {
    const options = { type: 'question', title: '保存桌宠草稿', message: '确认新建这个草稿？',
      detail: `保存路径：\n${target}\n\n正文：\n${body}`, buttons: ['取消', '保存草稿'], defaultId: 0, cancelId: 0, noLink: true, signal };
    const { response } = await (panel?.isVisible() ? dialog.showMessageBox(panel, options) : dialog.showMessageBox(options));
    return response === 1;
  },
});
app.setAppUserModelId('com.whale.pet.shell');
if (!app.requestSingleInstanceLock()) app.quit();

const loadCfg = CFG.load;
const saveCfg = CFG.save;

// 运行时路径对象；改了配置就调 refreshPaths() 重新摊平
let R = CFG.resolve();
let BASE = R.repo;          // 鲸语仓库目录（含 server.py）
let MODEL = R.model;        // 模型目录
let PYTHON = R.python;      // Python 解释器
let PORT = R.stagePort;     // 鲸语舞台端口
let REPO = BASE;
let MOOD_PORT = R.moodPort; // 本壳子的控制端口（情绪 / 气泡 / 指针 / 尺寸）
const runtimeDiag = { stagePort: null, port: 'unchecked', stageReady: null, asr: null, speech: null, test: null, cosy: null };
function refreshPaths() {
  const previousPython = PYTHON;
  R = CFG.resolve();
  BASE = R.repo; MODEL = R.model; PYTHON = R.python; PORT = R.stagePort; REPO = BASE; MOOD_PORT = R.moodPort;
  if (PYTHON !== previousPython) { localAsr.stop(); stopStream(); }
  return R;
}
const stageUrl = (fit) => `http://127.0.0.1:${PORT}/?stage=1${fit === 'full' ? '&fit=full' : ''}&fps=${stageFpsOf()}`;
// 舞台帧率：高刷屏（144/165Hz）上 rAF 会跑满，Live2D 每帧要做参数求解+物理+蒙皮，白烧 CPU。
// 默认锁 60，0 = 不限。改完要重载舞台页面才生效。
const stageFpsOf = (cfg) => {
  const v = Number((cfg || loadCfg()).stageFps);
  return Number.isFinite(v) && v >= 0 ? v : 60;
};
// 存新的帧率并重载舞台（面板和 /fps 都走这里）。只重载页面，不动窗口也不重启。
function applyStageFps(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 240) return false;
  saveCfg({ stageFps: Math.round(n) });
  if (win && !win.isDestroyed()) win.loadURL(stageUrl(loadCfg().fit)).catch(() => {});
  return true;
}
const LOG_FILE = path.join(DATA, 'pet.log');
const plog = require('./runtime-log').logger(LOG_FILE);
// 本地识别引擎可换（R2-01）：默认仍是 sherpa-onnx SenseVoice 整句解码。
// 配置项 asrEngine / asrModelDir / asrThreads 变化后，下一次拉起子进程时生效。
const asrEngineName = () => String(loadCfg().asrEngine || 'sensevoice').trim() || 'sensevoice';
const asrLabel = () => engineLabel(asrEngineName());
// 本地识别进程的模型家族是 FunASR 的 SenseVoice，运行时是 sherpa-onnx（纯 ONNX）。
const localAsr = createLocalAsr({
  python: () => PYTHON,
  log: plog,
  engine: asrEngineName,
  modelDir: () => String(loadCfg().asrModelDir || '').trim(),
  threads: () => Number(loadCfg().asrThreads) || 2,
});

// 暂定文字（R2-01）：小声学模型边说边出字，只画气泡，永远不提交；
// 最终文本仍由上面的整句模型给出。
const STREAM_MODEL = 'sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01';
let streamingAsr = null, streamTurn = null, streamText = '', streamPaintedAt = 0;
let callPending = null; // 短停顿里攒着的那一句：{ turn, text, timer }

function streamingModelDir() {
  const configured = String(loadCfg().asrStreamDir || '').trim();
  return configured || path.join(DATA, 'voice-model-stream', STREAM_MODEL);
}

function streamingAsrReady() {
  if (loadCfg().asrStreamingPreview === false) return false;
  const dir = streamingModelDir();
  return fs.existsSync(path.join(dir, 'tokens.txt')) &&
    (fs.existsSync(path.join(dir, 'model.int8.onnx')) || fs.existsSync(path.join(dir, 'model.onnx')));
}

function ensureStreamingAsr() {
  if (streamingAsr) return streamingAsr;
  if (!streamingAsrReady()) return null;
  streamingAsr = createStreamingAsr({
    python: () => PYTHON,
    log: plog,
    modelDir: streamingModelDir,
    threads: () => Number(loadCfg().asrThreads) || 2,
    onPartial: paintStreamPartial,
  });
  return streamingAsr;
}

function paintStreamPartial(text) {
  const turn = streamTurn;
  if (!turn || companion.turn !== turn || turn.controller.signal.aborted) return;
  if (turn.phase !== 'recording' && turn.phase !== 'transcribing') return;
  const now = performance.now();
  if (!asrBubble.shouldPaintPartial(streamText, text, now - streamPaintedAt, 320)) return;
  streamText = text;
  streamPaintedAt = now;
  void showChatBubble(turn, asrBubble.bubbleText('partial', text), 4000);
}

function restartStream(turn) {
  streamTurn = turn;
  streamText = '';
  streamPaintedAt = 0;
  const asr = ensureStreamingAsr();
  if (asr) { void asr.warm(); asr.reset(); }
}

function feedStream(pcm) {
  ensureStreamingAsr()?.push(Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm));
}

function stopStream() {
  streamTurn = null;
  streamText = '';
  streamingAsr?.stop();
  streamingAsr = null;
}

function clearCallPending() {
  if (!callPending) return;
  clearTimeout(callPending.timer);
  callPending = null;
}

let win = null, tray = null, panel = null, serverChild = null, spawnedServer = false;
let desktopReplyContents = null;
const desktopReplyShortcut = 'Control+Shift+Z';
let drag = null, smart = true, alwaysOnTop = true, interactive = true, bridgeOn = true;
const dragSizes = new WeakMap(); // requested DIP size and last reported native size can differ by rounding
let watcherChild = null, autoMood = true, voicing = false, voicingTimer = null;
function setVoicing(on, ms = 0) {
  if (voicingTimer) { clearTimeout(voicingTimer); voicingTimer = null; }
  if (on) {
    voicing = true;
    if (ms > 0) {
      voicingTimer = setTimeout(() => { voicing = false; voicingTimer = null; voiceCallAudioEnded(); }, ms);
    }
  } else {
    voicing = false;
  }
  if (voicing) refreshVoiceCall();
  else voiceCallAudioEnded();
}
let voiceVolume = 0.5;   // 0..1，持久化在 config.json 的 voiceVolume
let lastSay = null;   // 最近一次实时合成的结果（给演示脚本判断节奏用）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 资源目录：assets 在仓库根，也就是 src 的上一层；打包后可能被搬到 resources 下，几处都试一遍。
// 以前这里少了 '..'，createFromPath 找不到文件就返回空图，托盘图标于是永远空白。
function assetPath(name) {
  const cands = [
    path.join(__dirname, '..', 'assets', name),
    path.join(__dirname, 'assets', name),
    path.join(process.resourcesPath || '', 'assets', name),
  ];
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch {} }
  return cands[0];
}

function ping() {
  return new Promise((resolve) => {
    const port = PORT;
    const finish = state => {
      if (PORT === port) { runtimeDiag.stagePort = port; runtimeDiag.port = state; }
      resolve(state === 'reachable');
    };
    if (!Number.isInteger(port) || port < 1 || port > 65535) return finish('unreachable');
    const req = http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 800 }, (res) => {
      res.resume();
      const json = /^application\/json\b/i.test(res.headers['content-type'] || '');
      finish(res.statusCode === 200 && json ? 'reachable' : 'unexpected');
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish('unreachable'));
  });
}

function startServer() {
  if (serverChild) return;
  if (!REPO || !fs.existsSync(path.join(REPO, 'server.py'))) return;
  serverChild = spawn(PYTHON, ['-u', 'server.py', '--port', String(PORT)], {
    cwd: REPO,
    windowsHide: true,
    stdio: 'ignore',
    env: { ...process.env, L2D_MODEL_DIR: MODEL, PYTHONIOENCODING: 'utf-8' },
  });
  spawnedServer = true;
  const child = serverChild;
  child.on('exit', () => { if (serverChild === child) serverChild = null; });
  child.on('error', error => {
    if (serverChild === child) serverChild = null;
    plog('鲸语启动失败：' + (error.code || error.name));
  });
}

const MOODS = {
  affectionate: [['trajectory', { at: 0, duration: 2.4, frames: [
    { time: 0.2, values: { LeanInput: 3, AngleZ: 2, AngleX: 2, ParamEyeLOpen: 0.95, ParamEyeROpen: 0.95, ParamMouthForm: 0.25 } },
    { time: 0.8, values: { LeanInput: 7, AngleZ: 6, AngleX: 4, ParamEyeLOpen: 0.78, ParamEyeROpen: 0.78, ParamMouthForm: 0.48 } },
    { time: 1.5, values: { LeanInput: 6, AngleZ: 4, AngleX: 3, ParamEyeLOpen: 0.87, ParamEyeROpen: 0.87, ParamMouthForm: 0.38 } },
    { time: 2.2, values: { LeanInput: 0, AngleZ: 0, AngleX: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamMouthForm: 0 } },
  ] }]],
  happy: [['expression', { at: 0, duration: 2.6, name: '爱心眼', strength: 0.85, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [
    { time: 0.2, values: { LeanInput: 10, AngleZ: 7, PositionX: 4, AngleY: -4, PositionY: -1 } },
    { time: 0.9, values: { LeanInput: 14, AngleZ: 9, PositionX: 6, AngleY: 3, PositionY: 3.5 } },
    { time: 1.6, values: { LeanInput: 9, AngleZ: 6, PositionX: 3, AngleY: -2, PositionY: 1.5 } },
    { time: 2.2, values: { LeanInput: 3, AngleZ: 2, PositionX: 1, AngleY: 0, PositionY: 0 } },
  ] }]],
  shy: [['expression', { at: 0, duration: 2.6, name: '脸红', strength: 0.9, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: 12, AngleZ: 9, AngleX: -12 } }, { time: 0.9, values: { LeanInput: 9, AngleZ: 7, AngleX: -9 } }, { time: 1.6, values: { LeanInput: 7, AngleZ: 5, AngleX: -6 } }, { time: 2.2, values: { LeanInput: 2, AngleZ: 2, AngleX: -2 } }] }]],
  excited: [['expression', { at: 0, duration: 2.6, name: '兔牙', strength: 0.9, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [
    { time: 0.2, values: { LeanInput: 14, AngleZ: 10, PositionX: 6, AngleY: -6, PositionY: -2 } },
    { time: 0.7, values: { LeanInput: 20, AngleZ: 13, PositionX: 9, AngleY: 5, PositionY: 5 } },
    { time: 1.4, values: { LeanInput: 13, AngleZ: 9, PositionX: 5, AngleY: -3, PositionY: 2 } },
    { time: 2.2, values: { LeanInput: 3, AngleZ: 2, PositionX: 1, AngleY: 0, PositionY: 0 } },
  ] }]],
  thinking: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.3, values: { AngleY: 9, AngleZ: 5, LeanInput: 5 } }, { time: 1.0, values: { AngleY: 7, AngleZ: 4, LeanInput: 4 } }, { time: 1.7, values: { AngleY: 6, AngleZ: 3, LeanInput: 3 } }, { time: 2.2, values: { AngleY: 2, AngleZ: 1, LeanInput: 1 } }] }]],
  sleepy: [['trajectory', { at: 0, duration: 2.6, frames: [
    { time: 0.35, values: { ParamEyeLOpen: 0.55, ParamEyeROpen: 0.55 } },
    { time: 1.10, values: { ParamEyeLOpen: 0.12, ParamEyeROpen: 0.12 } },
    { time: 1.85, values: { ParamEyeLOpen: 0.18, ParamEyeROpen: 0.18 } },
    { time: 2.35, values: { ParamEyeLOpen: 0.72, ParamEyeROpen: 0.72 } },
  ] }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: 9, AngleZ: 7, AngleY: -7, PositionY: -2 } }, { time: 0.9, values: { LeanInput: 11, AngleZ: 9, AngleY: -9, PositionY: -3 } }, { time: 1.6, values: { LeanInput: 9, AngleZ: 7, AngleY: -7, PositionY: -2 } }, { time: 2.2, values: { LeanInput: 3, AngleZ: 2, AngleY: -2, PositionY: 0 } }] }]],
  proud: [['pose', { at: 0, duration: 2.6, values: {
    ParamEyeLOpen: 0.75, ParamEyeROpen: 0.75, ParamBrowLY: 0.45, ParamBrowRY: 0.28,
    ParamMouthForm: 0.65,
  } }], ['trajectory', { at: 0, duration: 2.4, frames: [
    { time: 0.2, values: { AngleY: -4, LeanInput: 3, AngleZ: -2, PositionY: -1 } },
    { time: 0.75, values: { AngleY: -9, LeanInput: 7, AngleZ: -5, PositionY: 2 } },
    { time: 1.22, values: { AngleY: -8, LeanInput: 6, AngleZ: -4, PositionY: 2 } },
    { time: 2.2, values: { AngleY: -2, LeanInput: 1, AngleZ: -1, PositionY: 0 } },
  ] }]],
  sad: [['expression', { at: 0, duration: 2.6, name: '流泪', strength: 0.75, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleY: 9, LeanInput: -6, AngleZ: -4, PositionY: -2 } }, { time: 0.9, values: { AngleY: 10, LeanInput: -7, AngleZ: -5, PositionY: -3 } }, { time: 1.6, values: { AngleY: 8, LeanInput: -5, AngleZ: -3, PositionY: -2 } }, { time: 2.2, values: { AngleY: 2, LeanInput: -1, AngleZ: -1, PositionY: 0 } }] }]],
  annoyed: [['pose', { at: 0, duration: 2.6, values: {
    ParamEyeLOpen: 0.55, ParamEyeROpen: 0.55, ParamBrowLY: -0.5, ParamBrowRY: -0.5,
    ParamMouthForm: -0.65,
  } }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleX: 9, LeanInput: 6, AngleZ: 4 } }, { time: 0.8, values: { AngleX: -9, LeanInput: 6, AngleZ: -4 } }, { time: 1.4, values: { AngleX: 7, LeanInput: 5, AngleZ: 3 } }, { time: 2.2, values: { AngleX: 0, LeanInput: 0, AngleZ: 0 } }] }]],
  surprised: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: -9, AngleZ: -7, AngleY: -9, PositionY: 3, ParamEyeLOpen: 1.35, ParamEyeROpen: 1.35, ParamBrowLY: 0.6, ParamBrowRY: 0.6 } }, { time: 0.9, values: { LeanInput: -6, AngleZ: -5, AngleY: -6, PositionY: 2, ParamEyeLOpen: 1.3, ParamEyeROpen: 1.3, ParamBrowLY: 0.5, ParamBrowRY: 0.5 } }, { time: 1.6, values: { LeanInput: -4, AngleZ: -3, AngleY: -4, PositionY: 1, ParamEyeLOpen: 1.15, ParamEyeROpen: 1.15, ParamBrowLY: 0.3, ParamBrowRY: 0.3 } }, { time: 2.2, values: { LeanInput: 0, AngleZ: 0, AngleY: 0, PositionY: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamBrowLY: 0, ParamBrowRY: 0 } }] }]],
  greeting: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleY: -9, LeanInput: 5 } }, { time: 0.7, values: { AngleY: 7, LeanInput: 7 } }, { time: 1.3, values: { AngleY: -5, LeanInput: 5 } }, { time: 2.2, values: { AngleY: 0, LeanInput: 0 } }] }]],
  playful: [['expression', { at: 0, duration: 2.6, name: '兔牙', strength: 0.85, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleZ: 12, LeanInput: 8, AngleX: 7 } }, { time: 0.9, values: { AngleZ: 10, LeanInput: 7, AngleX: 5 } }, { time: 1.6, values: { AngleZ: 8, LeanInput: 6, AngleX: 3 } }, { time: 2.2, values: { AngleZ: 2, LeanInput: 1, AngleX: 0 } }] }]],
  neutral: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.3, values: { AngleZ: 3, LeanInput: 2 } }, { time: 1.0, values: { AngleZ: 2, LeanInput: 2 } }, { time: 1.7, values: { AngleZ: 1, LeanInput: 1 } }, { time: 2.2, values: { AngleZ: 0, LeanInput: 0 } }] }]],
  flustered: [['expression', { at: 0, duration: 2.6, name: '流冷汗', strength: 0.8, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleX: -11, LeanInput: 8 } }, { time: 0.8, values: { AngleX: 11, LeanInput: 8 } }, { time: 1.4, values: { AngleX: -7, LeanInput: 6 } }, { time: 2.2, values: { AngleX: 0, LeanInput: 0 } }] }]],
  confused: [['expression', { at: 0, duration: 2.6, name: '圈圈眼', strength: 0.85, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleZ: -12, LeanInput: 7 } }, { time: 0.9, values: { AngleZ: -10, LeanInput: 6 } }, { time: 1.6, values: { AngleZ: -8, LeanInput: 5 } }, { time: 2.2, values: { AngleZ: -2, LeanInput: 1 } }] }]],
  pout: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: -10, AngleZ: -8, AngleX: -8, ParamEyeLOpen: 0.2, ParamEyeROpen: 0.2, BrowInnerUp: 0.7, ParamMouthForm: -0.7 } }, { time: 0.9, values: { LeanInput: -8, AngleZ: -7, AngleX: -6, ParamEyeLOpen: 0.25, ParamEyeROpen: 0.25, BrowInnerUp: 0.6, ParamMouthForm: -0.6 } }, { time: 1.6, values: { LeanInput: -6, AngleZ: -5, AngleX: -4, ParamEyeLOpen: 0.4, ParamEyeROpen: 0.4, BrowInnerUp: 0.4, ParamMouthForm: -0.4 } }, { time: 2.2, values: { LeanInput: -1, AngleZ: -1, AngleX: -1, ParamEyeLOpen: 1, ParamEyeROpen: 1, BrowInnerUp: 0, ParamMouthForm: 0 } }] }]],
};

let lastInteract = Date.now(), lastMood = 0, lastTap = 0;

const MOOD_SCALE = 1.9; // 身体/头部动作统一放大倍数（调幅度就改这里）
const SCALE_KEYS = new Set(['LeanInput', 'AngleX', 'AngleY', 'AngleZ', 'PositionX', 'PositionY', 'PositionZ']);
function scaleMoodAction(kind, opt) {
  const o = { kind, ...opt };
  if (kind === 'trajectory' && Array.isArray(o.frames)) {
    o.frames = o.frames.map((f) => ({
      time: f.time,
      values: Object.fromEntries(Object.entries(f.values).map(([p, v]) => [p, SCALE_KEYS.has(p) ? Math.max(-30, Math.min(30, +(v * MOOD_SCALE).toFixed(2))) : v])),
    }));
  }
  return o;
}
function moodPlan(name, k) {
  const actions = (MOODS[name] || MOODS.neutral).map(([kind, opt]) => {
    const o = scaleMoodAction(kind, opt);
    o.strength = Math.max(0.15, Math.min(1, (opt.strength || 0.5) * k));
    return o;
  });
  const m = Object.keys(MOODS).includes(name) ? name : 'neutral';
  return { version: 1, title: `情绪 · ${m}`, intent: `情绪 · ${m}`, summary: `情绪 · ${m}`, actions };
}

function postPlan(plan, withJob = false, source, timeout = 6000) {
  return new Promise((resolve) => {
    const port = PORT;
    const body = JSON.stringify({ plan, backend: 'web', source });
    const req = http.request({ host: '127.0.0.1', port, path: '/api/execute', method: 'POST', timeout, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      const ok = res.statusCode === 200 || res.statusCode === 201;
      plog('postPlan status ' + res.statusCode + ' ' + plan.title);
      if (!withJob || !ok) {
        res.resume();
        resolve(ok);
        return;
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', () => resolve(false));
      res.on('end', () => {
        try {
          const { id, compiled } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(id ? { id, port, duration: compiled?.duration || planDuration(plan) } : false);
        } catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.write(body); req.end();
  });
}

// ---- 节律摇摆（待机时自动左右轻摆；用户动作来了让路）----
const dshOutputBusy = (includeAfterglow = true) => Boolean(companionOutputBlock('dsh', includeAfterglow));
const stageOwner = createStageOwner({
  blocked: () => !watcherChild?.connected || focusActive() || dshOutputBusy(),
  submit: (plan,source,timeout) => postPlan(plan,true,source,timeout),
  stop: stopOwnedJob, wait: ms=>sleep(ms),
});
const dshStage=stageOwner.background;
const stopChatPlan=stageOwner.cancel;
let swayEnabled = true;   // POST :61943/sway {"on":false} 可关（录制/实验用）
let swayCfg = { phys: 0, tilt: 0.6, period: 4.0, pivot: 100, mix: 0.9 };  // mix=AngleZ/AngleX 比例：0.9 抵消头部摆动，0 以头部摆为主（物理更活）  // phys=物理摆动倍率（腿/髋会跟着动），tilt=渲染层倾斜角度（度），period=周期（秒）

function planDuration(plan) {
  return Math.max(1, ...plan.actions.map((a) => Number(a.at || 0) + Number(a.duration || 2.5)));
}

async function runPlan(plan, userAction, marginMs = 900, turn = null, trackJob = false) {
  const source = isBackgroundReply(turn?.origin)
    ? {dsh:'DSH · 点触回话', commission:'委托 · 进展汇报', touch:'点触 · 本地回话'}[turn.origin]
    : undefined;
  const stamp=touchEpoch;
  const job=await stageOwner.play(plan,{
    user:Boolean(userAction || turn), margin:marginMs, signal:turn?.controller.signal,
    source, attempts:source ? 1 : undefined,
    valid:trackJob ? ()=>stamp===touchEpoch && interactive && !drag : undefined,
  });
  if(job && turn)turn.job=job;
  return turn || trackJob ? job : Boolean(job);
}

// 待机摇摆分两层，各管一段：
//   phys  —— 动作层小幅物理摆动：AngleX 带一点「头转」，但髋/腿会被物理带着真的动（主人要的腿上有动作）
//   tilt  —— 渲染层 canvas 微倾：只在需要额外幅度时补一点，纯倾斜、不会带来任何关节动作
// 标定参考（±18 单位，头/上身/腿三段质心位移）：
//   AngleX    头 22.1 / 上身 16.1 / 腿 8.0   ← 摇头也最大，所以基础幅度只给 6
//   AngleZ    头 22.0 / 上身 9.5 / 腿 −8.5   ← 歪头 + 腿反向，补一点拧身感
//   LeanInput 纵向 −16.2（前后探身）          ← 主人否掉，不用
//   PositionX 整体平移 0.9px/单位             ← 补一点重心位移
// 注：ParamBodyAngle* / HipAngle* 全是物理输出，接口直接拒（"归作者物理控制"），所以别想直接驱动身体角度。
// 关键：AngleX 与 AngleZ **同号**时头部横移互相抵消（头几乎不转），身体/腿的位移却叠加。
// 之前写成反号，头位移 16.9px、身体 9.9px，所以看着像「一直在左右摇头」。
const SWAY_BASE = { AngleX: 8, AngleZ: 7, PositionX: 3 };
const swayMix = () => (Number.isFinite(Number(swayCfg.mix)) ? Number(swayCfg.mix) : 0.9);

function swayPlan() {
  const CYCLE = Number(swayCfg.period) || 4.0;
  const CYCLES = 2;
  const N = 9 * CYCLES;
  const D = +(CYCLE * CYCLES + 0.4).toFixed(2);
  const k = Math.max(0, Number(swayCfg.phys) || 0);
  const start = 0.16;
  const step = (D - 0.34) / N;
  const frames = [];
  for (let i = 0; i <= N; i++) {
    const t = +(start + i * step).toFixed(2);
    const ph = (i / N) * Math.PI * 2 * CYCLES;
    const s = Math.sin(ph);
    frames.push({ time: t, values: {
      AngleX: +(SWAY_BASE.AngleX * k * s).toFixed(2),
      AngleZ: +(SWAY_BASE.AngleZ * k * swayMix() * s).toFixed(2),
      PositionX: +(SWAY_BASE.PositionX * k * s).toFixed(2),
    } });
  }
  return { version: 1, title: '待机 · 摇摆', intent: '待机 · 摇摆', summary: '待机 · 摇摆', actions: [{ kind: 'trajectory', at: 0, duration: D, frames }] };
}

function startSway() {
  syncSway();
  setInterval(async () => {
    if (!swayEnabled || companion.turn) return;
    if (!(Number(swayCfg.phys) > 0)) return;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    if (Date.now() < stageOwner.until + 250) return;
    if (Date.now() - stageOwner.lastUser < 1500) return;
    const ok = await runPlan(swayPlan(), false, 380).catch(() => false);
    // 渲染层倾斜跟着这一发计划重锚相位，两层才不会互相抵消
    if (ok && Number(swayCfg.tilt) > 0) syncSwayPhase();
  }, 600);
}

function syncSwayPhase() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petSwaySync && window.__petSwaySync(${Number(swayCfg.tilt) || 0}, ${Number(swayCfg.period) || 3.6}, ${Number(swayCfg.pivot) || 100})`).catch(() => {});
}

function syncSway() {
  if (!win || win.isDestroyed()) return;
  const tilt = Number(swayCfg.tilt) || 0;
  win.webContents.executeJavaScript(`window.__petSwaySet && window.__petSwaySet(${swayEnabled ? 'true' : 'false'}, ${tilt}, ${Number(swayCfg.period) || 3.6}, ${Number(swayCfg.pivot) || 100})`).catch(() => {});
}

async function sendMood(name, intensity = 0.6, manual = false) {
  if (manual && (companion.turn || voicing)) return { ok:false, reason:'busy' };
  const now = Date.now();
  if (now - lastMood < 1200) return { ok: false, reason: 'cooldown' };
  const mood = Object.prototype.hasOwnProperty.call(MOODS, name) ? name : 'neutral';
  lastMood = now; lastInteract = now;
  const turn = { emotion:mood, intensity:intensity < .5 ? 'subtle' : intensity >= .95 ? 'strong' : 'normal' };
  const choice = standaloneActing.choose(turn, [], loadCfg().chatActingVariation !== false);
  const plan = choice.index == null ? moodPlan(mood, intensity) : {
    version:1, title:'情绪 · ' + mood, intent:takeNames[mood][choice.index], summary:'手动表情',
    actions:takeActions(turn, choice.index, { seconds:3.2, manual:true }),
  };
  if (manual && choice.index != null && wantsAfterglow(turn) && win?.isVisible()) {
    const preview = { ...turn, controller:new AbortController(), contents:win.webContents, preview:true };
    // Acknowledge the click as soon as the stage accepts it. The same
    // coordinator as for chat handles interruption, pointer and completion.
    const ready = Promise.withResolvers();
    playTakePreview(preview, plan, choice.index, () => {
      standaloneActing.accepted(mood, choice);
      ready.resolve(true);
    }).then(() => ready.resolve(false), () => ready.resolve(false));
    return { ok:await ready.promise, emotion:mood };
  }
  const ok = await runPlan(plan, true);
  if (ok && choice.index != null) standaloneActing.accepted(mood, choice);
  return { ok, emotion: mood };
}

function startMoodServer() {
  const srv = http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    if (!localRequest(req)) return send(403, {ok:false, error:'Local requests only'});
    if (req.method === 'GET' && req.url === '/status') return send(200, { ok: true, moods: Object.keys(MOODS), port: MOOD_PORT, voicing: voicing || !!companion.turn, lastSay, volume: voiceVolume, interactive, bridge: bridgeOn, fps: stageFpsOf(), dock: loadCfg().dock || 'none', dockTitle: loadCfg().dockTitle || '', lastTouch: touchRing.length ? touchRing[touchRing.length - 1] : null });
    // 气泡量测：头顶 y / 气泡实际位置与高度（排查「气泡压模型」用）
    if (req.method === 'GET' && req.url === '/bubble') {
      if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
      win.webContents.executeJavaScript('window.__petBubbleInfo ? window.__petBubbleInfo() : null')
        .then((v) => send(200, { ok: !!v, ...(v || {}) }))
        .catch((e) => send(200, { ok: false, error: e.message }));
      return;
    }
    // 阶段气泡：POST /tick {"text":"看 main.js","ms":3000}
    // 给联动 watcher 用的通道——周期通信只走这里，不碰模型动作（表情走舞台的 /api/execute）。
    if (req.method === 'POST' && req.url === '/tick') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          // {"on":false} 也能当开关用（面板走 IPC，这里留给 CLI / 调试）
          if (typeof j.on === 'boolean') {
            saveCfg({ tickBubble: j.on });
            syncTickBubble();
            return send(200, { ok: true, on: tickBubbleOn() });
          }
          const r = petTick(j.text, j.ms);
          send(r ? 200 : 400, r ? { ok: true, ...r } : { ok: false, error: 'empty text' });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/tick') {
      if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
      win.webContents.executeJavaScript('window.__petTickInfo ? window.__petTickInfo() : null')
        .then((v) => send(200, { ok: !!v, on: tickBubbleOn(), last: lastTick, ...(v || {}) }))
        .catch((e) => send(200, { ok: false, error: e.message }));
      return;
    }
    // mode 优先；旧客户端仍可用 on 在全区域和关闭之间切换。
    if (req.method === 'POST' && req.url === '/cursor') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (j.mode !== undefined) setCursorMode(j.mode);
          else if (typeof j.on === 'boolean') setCursorMode(j.on ? 'full' : 'off');
          if (j.spin) spinAdvance();                                   // 调试：手动推一节（不转圈也能验）
          if (Number.isFinite(Number(j.turns))) {                       // 调试：改「一节几圈」不用重启
            spinTurns = Math.min(20, Math.max(2, Math.round(Number(j.turns))));
            saveCfg({ spinTurns });
          }
          if (j.reset) { spinStage = 0; spinClear(); spinSuspendedUntil = 0; spinCooldownUntil = 0; }
          send(200, { ok: true, ...cursorState(), spin: { stage: spinStage, suspendedMs: Math.max(0, spinSuspendedUntil - Date.now()), cooldownMs: Math.max(0, spinCooldownUntil - Date.now()) } });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/sway') return send(200, { ok: true, on: swayEnabled, ...swayCfg });
    // 指针追踪排查：窗口位置、全局指针、显示器与缩放、最近一次送出的载荷
    if (req.method === 'GET' && req.url === '/cursor') {
      if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
      const [wx, wy] = win.getPosition(); const [ww, wh] = win.getSize();
      const p = screen.getCursorScreenPoint();
      const z = spinZone(ww, wh);
      const zdx = p.x - (wx + z.cx), zdy = p.y - (wy + z.cy);
      return send(200, { ok: true, ...cursorState(), win: { x: wx, y: wy, w: ww, h: wh },
        cursor: p, lastKey: lastCursorKey,
        spinZone: { ...z, dx: zdx, dy: zdy, dist: Math.round(Math.hypot(zdx, zdy)), inZone: inSpinZone(zdx, zdy, ww, wh) },
        spin: { stage: spinStage, suspendedMs: Math.max(0, spinSuspendedUntil - Date.now()), cooldownMs: Math.max(0, spinCooldownUntil - Date.now()), hist: spinHist.length, turns: spinTurns, accum: Number(spinAccum.toFixed(3)), dir: spinDir },
        displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, work: d.workArea, scale: d.scaleFactor })) });
    }
    if (req.method === 'GET' && req.url === '/sway/plan') return send(200, swayPlan());
    // 摇摆参数：phys=物理摆动倍率（腿/髋跟着动），tilt=渲染层倾斜角度，period=周期
    if (req.method === 'POST' && req.url === '/sway') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (typeof j.on === 'boolean') swayEnabled = j.on;
          if (Number.isFinite(j.phys)) swayCfg.phys = Math.max(0, Math.min(3, j.phys));
          if (Number.isFinite(j.tilt)) swayCfg.tilt = Math.max(0, Math.min(4, j.tilt));
          if (Number.isFinite(j.amp)) swayCfg.tilt = Math.max(0, Math.min(4, j.amp)); // 兼容旧字段
          if (Number.isFinite(j.period)) swayCfg.period = Math.max(1.2, j.period);
          if (Number.isFinite(j.pivot)) swayCfg.pivot = Math.max(50, Math.min(110, j.pivot));
          if (Number.isFinite(j.mix)) swayCfg.mix = Math.max(-1.5, Math.min(1.5, j.mix));
          syncSway();
          send(200, { ok: true, on: swayEnabled, ...swayCfg });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 语音音量：0..1，立刻生效并写进 config.json
    if (req.method === 'POST' && req.url === '/volume') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const v = setVolume(Number(j.volume));
          send(200, { ok: true, volume: v });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 分区点击：外部（CLI / 调试 / 测试）也能触发一次「主人点了这里」
    if (req.method === 'POST' && req.url === '/touch') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          lastTap = 0;   // 调试入口不去抖
          const ev = handleTouch(j);
          send(200, { ok: !!ev, event: ev || null });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 最近的点触事件：主人都点了哪儿、点了几下
    if (req.method === 'GET' && req.url.startsWith('/touches')) {
      let n = 20;
      try { n = Math.max(1, Math.min(200, Number(new URL('http://x' + req.url).searchParams.get('limit')) || 20)); } catch {}
      return send(200, { ok: true, items: touchRing.slice(-n) });
    }
    // 分区标定：扫一遍透明轮廓，返回剪影包围盒 + 每行宽度 + 自动找到的脖子位置
    if (req.method === 'GET' && req.url.startsWith('/zones')) {
      const force = /scan/.test(req.url);
      const job = (force || !zoneScan) ? requestZoneScan() : Promise.resolve(zoneScan);
      job.then((r) => send(200, { ok: !!r.ok, cached: !force && !!zoneScan, zones: r })).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    if (req.method === 'POST' && req.url === '/say') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (j?.dshReplyId) { send(200, await acceptDshReply(j)); return; }
          const ms = Number(j.ms) || 6000;
          const text = String(j.text || '');
          if (companion.turn) { send(200, { ok: false, busy: true }); return; }
          if (j.voice) {
            if (voicing) { send(200, { ok: false, busy: true }); return; }
            if (!voiceEnabled() && localSpeechReady()) {
              send(200, { ok: true, queued: true });
              playChatLine(text.trim(), Object.hasOwn(MOODS, j.emotion) ? j.emotion : 'neutral');
              return;
            }
            send(200, { ok: true, queued: true, early: !!j.early });
            petWait();   // 气泡先变三个点（合成期间就是这个等待态，说好过）
            // early：表情和手势不用等合成，先把脸换过去、手抬起来，省得那几秒像块木头。
            // 正文仍然等合成好了一起出（气泡/口型/声音同帧），这点别再改。
            if (j.early) {
              const earlyMs = Math.max(4000, Math.min(12000, text.length * 280));
              const earlyActions = [];
              if (j.emotion && MOODS[j.emotion]) for (const [kind, opt] of MOODS[j.emotion]) earlyActions.push(scaleMoodAction(kind, opt));
              if (j.gesture) earlyActions.push({ kind: 'gesture', name: String(j.gesture), at: 0, duration: Math.max(1.4, Math.min(earlyMs / 1000, 2.6)) });
              if (earlyActions.length > 0) {
                runPlan({ version: 1, title: '说话-准备', intent: '说话-准备', summary: '说话-准备', actions: earlyActions }, true).catch(() => {});
              }
            }
            prepareAndSay(text, j.emotion, j.gesture);
            return;
          }
          say(text, false, ms);
          if (j.audio && win && !win.isDestroyed()) { try { win.webContents.executeJavaScript('window.__petPlay && window.__petPlay(' + JSON.stringify(String(j.audio)) + ')').catch(() => {}); } catch {} }
          runPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(ms, j.emotion, j.mouth, j.gesture) }, true).catch(() => {});
          send(200, { ok: true, mouth: ms });
        }
        catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/mood') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
      req.on('end', async () => {
        try { const j = JSON.parse(raw || '{}'); const r = await sendMood(j.emotion, j.intensity); send(200, r); }
        catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 贴窗口：POST /dock {"mode":"left|right|none","title":"DeepSeek Harness"}
    if (req.method === 'POST' && req.url === '/dock') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw || '{}');
          const r = await applyDock(j.mode || loadCfg().dock, { title: j.title });
          send(r.ok ? 200 : 404, r);
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/size') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const w = Math.max(240, Math.min(1600, Number(j.width) || 380));
          const h = Math.max(360, Math.min(2000, Number(j.height) || 680));
          setSize(w, h);
          send(200, { ok: true, width: w, height: h });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 摆位置（和拖拽一样会记住，省得改尺寸后还得手动拖回去）
    if (req.method === 'POST' && req.url === '/position') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 512) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (!win || win.isDestroyed()) return send(400, { ok: false, error: 'no window' });
          const x = Math.round(Number(j.x)), y = Math.round(Number(j.y));
          if (!Number.isFinite(x) || !Number.isFinite(y)) return send(400, { ok: false, error: 'bad x/y' });
          stopDrag();
          win.setBounds({ ...win.getBounds(), x, y });
          const [actualX, actualY] = win.getPosition();
          saveCfg({ x: actualX, y: actualY });
          send(200, { ok: true, x: actualX, y: actualY });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 分区互动总开关：GET 读、POST 设（不带 on 就是切换）
    if (req.url === '/interactive' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'GET') return send(200, { ok: true, interactive });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 256) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const on = typeof j.on === 'boolean' ? j.on : !interactive;
          send(200, { ok: true, interactive: setInteractive(on, true) });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 模型桥接开关：点触要不要叫醒 DSH 会话
    if (req.url === '/bridge' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'GET') return send(200, { ok: true, bridge: bridgeOn, url: String(loadCfg().bridgeUrl || '') });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 256) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const on = typeof j.on === 'boolean' ? j.on : !bridgeOn;
          send(200, { ok: true, bridge: setBridge(on, true) });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 舞台帧率：GET 读、POST 设（0 = 不限帧），改完重载舞台页面才生效
    if (req.url === '/fps' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'GET') return send(200, { ok: true, fps: stageFpsOf() });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 256) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const v = Number(j.fps);
          if (!applyStageFps(v)) throw new Error('fps 要在 0..240 之间（0 = 不限）');
          send(200, { ok: true, fps: stageFpsOf() });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 打开尺寸滑杆面板（托盘菜单也是走这里）
    if (req.method === 'POST' && req.url === '/panel') { createPanel(); send(200, { ok: true }); return; }
    // 全身 / 近景：换的是舞台的 fit 参数，不走窗口大小
    if (req.method === 'POST' && req.url === '/fit') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const fit = j.fit === 'portrait' ? 'portrait' : 'full';
          saveCfg({ fit });
          loadStage();
          send(200, { ok: true, fit });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    send(404, { ok: false, error: 'not found' });
  });
  srv.on('error', () => {});
  srv.listen(MOOD_PORT, '127.0.0.1');
}

function idleTick() {
  if (loadCfg().chatPresenceMotion === true) return;
  if (focusActive() || companion.turn || !win || win.isDestroyed() || !win.isVisible() || performanceCoordinator.controls(win.webContents)) return;
  if (Date.now() - lastInteract < 120000 || Date.now() - lastMood < 120000) return;
  const pick = ['sleepy', 'neutral', 'happy', 'thinking'];
  sendMood(pick[Math.floor(Math.random() * pick.length)], 0.35);
}

// ---- 被摸到会说话：台词预合成缓存（点一下立刻出声，不用等 3~10 秒）----
const TAP_LINES = [
  { e: 'shy', t: ['呀…别、别突然碰我嘛', '唔…会不好意思的', '主、主人…太近啦'] },
  { e: 'happy', t: ['嘿嘿…被主人摸到了', '嗯！再来一下嘛', '主人的手好暖…'] },
  { e: 'playful', t: ['哼哼，抓到主人了', '诶嘿～', '主人的手指，我要咬一口'] },
  { e: 'proud', t: ['主人终于想起我了？', '我在这儿站好久了哦'] },
  { e: 'sleepy', t: ['唔…让我再眯一会儿', '（蹭了蹭）困…'] },
  { e: 'neutral', t: ['嗯？主人叫我？', '在的在的～'] },
];
// ---- 分区互动：按部位选择本地反应，或交给已启用的 DSH 桥 ----
// 区域比例由当前模型的透明轮廓标定：头 10–30%、胸 33–48%、腰 48–57.5%、裙 57.5–75%、腿 75–86.5%、脚 86.5–96%。
// 换模型后要重标（截图后用 alpha 逐行量左右边界），再改 preload.js 的 zoneOf。
const TOUCH_ZONES = {
  hair:  { e: 'playful',   tone: 'teasing',  t: ['头发被揉乱了…', '发梢又翘起来了哦'] },
  head:  { e: 'happy',     tone: 'soft',     t: ['唔…主人的手好暖。', '主人发现我在偷笑了？', '再摸一下嘛。就一下。'] },
  neck:  { e: 'shy',       tone: 'hesitant', t: ['脖、脖子不行…', '那里很痒的'] },
  chest: { e: 'shy',       tone: 'hesitant', t: ['等、等一下！', '那里…不行', '主、主人太狡猾了'] },
  waist: { e: 'flustered', tone: 'hesitant', t: ['痒…别挠腰', '再闹我要生气了'] },
  skirt: { e: 'annoyed',   tone: 'firm',     t: ['裙子不行哦', '主人，眼睛往哪看呢'] },
  leg:   { e: 'annoyed',   tone: 'firm',     t: ['腿也不行', '再摸就咬主人'] },
  foot:  { e: 'surprised', tone: 'bright',   t: ['呀！脚也不放过吗'] },
  body:  { e: 'neutral',   tone: 'natural',  t: ['嗯？', '在的哦'] },
};
let touchSeq = 0;
const touchRing = [];
const touchFile = () => path.join(DATA, 'touch.jsonl');
const nextTouchReaction = runtime.touchReaction || createTouchReactions();
const {createTouchCache,fingerprint}=require('./touch-cache');
const touchCache=createTouchCache(path.join(DATA,'touch-audio'),Object.values(TOUCH_ZONES).flatMap(zone=>zone.t));
async function touchTicket(turn,text,engine) {
  const cfg=loadCfg();
  if(cfg.touchCache===false) return null;
  const cosy=engine==='cosyvoice3';
  const ref=cosy ? String(cfg.cosyVoiceRef||'').trim() : '';
  const {version,voiceKey}=await fingerprint(engine,cosy?COSY_DIR:path.join(DATA,'kokoro-multi-lang-v1_1'),ref,cosy?cfg.cosyVoiceRefText:'');
  const {emotion,tone}=turn;
  const profile=cosy?lifeVoice(cosyProsody(emotion,tone,turn.cosyVoiceProsody),turn.life,emotion,tone):TONE_STYLES[tone]?.rate;
  const ticket=touchCache.ticket({text,engine,emotion,tone,version,profile});
  if(ticket && cosy) ticket.voiceKey=voiceKey;
  return ticket;
}
let bridgeWarned = false;

// ---- 分区标定：让 preload 扫一遍画布 alpha，量出模型自己的剪影 ----
// 分区必须相对模型算，不能相对窗口：窗口拉伸、缩放、换 fit、换装都会让写死的窗口比例漂。
let zoneScan = null;
let zonePending = null;
ipcMain.on('pet:zones-result', (_e, r) => {
  zoneScan = r && r.ok ? r : { ok: false };
  const done = zonePending;
  zonePending = null;
  if (done) done(zoneScan);
});
function requestZoneScan(timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve({ ok: false, error: 'no window' }); return; }
    if (zonePending) { resolve({ ok: false, error: 'busy' }); return; }
    zonePending = resolve;
    try { win.webContents.send('pet:zones-scan'); } catch { zonePending = null; resolve({ ok: false, error: 'send failed' }); return; }
    setTimeout(() => {
      if (zonePending === resolve) { zonePending = null; resolve({ ok: false, error: 'timeout' }); }
    }, timeoutMs);
  });
}

// 事件一条一行，超过 256KB 就轮转一份，避免无限长
function appendTouch(ev) {
  touchRing.push(ev);
  if (touchRing.length > 200) touchRing.shift();
  try {
    const f = touchFile();
    let size = 0;
    try { size = fs.statSync(f).size; } catch {}
    if (size > 256 * 1024) { try { fs.renameSync(f, f + '.1'); } catch {} }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(ev) + '\n');
  } catch {}
}

let bridgeDelivery='';
function bridgeState(status) {
  bridgeDelivery=status;
  if (panel && !panel.isDestroyed()) panel.webContents.send('dsh-watch:state',{...dshWatchState,bridgeDelivery});
}
// Only a refusal before connection proves that the request never arrived.
function forwardTouch(ev) {
  if (!bridgeOn) return false;
  const url = String(loadCfg().bridgeUrl || '').trim();
  if (!url) return false;
  try {
    const u = new URL(url);
    const body = JSON.stringify(ev);
    let connected=false;
    const current=()=>ev.seq===touchSeq && bridgeOn && interactive;
    bridgeState('sending');
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: (u.pathname || '/') + (u.search || ''),
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      timeout: 1500,
    }, res => {
      let data='';
      res.on('data',chunk=>{if(data.length<4096)data+=chunk;});
      res.on('aborted',()=>{if(current())bridgeState('unknown');});
      res.on('end',()=>{
        if(!current() || bridgeDelivery!=='sending')return;
        let result;
        try { result=JSON.parse(data); } catch {}
        bridgeState(result?.skipped?'skipped':result?.ok===true?'accepted':'unknown');
      });
    });
    req.on('socket',socket=>{
      connected=!socket.connecting;
      if(!connected) socket.once('connect',()=>{connected=true;});
    });
    req.on('error', (e) => {
      if (current() && bridgeDelivery==='sending') {
        const refused=!connected && ['ECONNREFUSED','ENOTFOUND'].includes(e.code);
        bridgeState(refused?'refused':'unknown');
        if (refused && Date.now()-Date.parse(ev.ts)<1200 && !touchBlocked()) {
          touchReaction(ev,Date.now(),'tap');
        }
      }
      if (!bridgeWarned) { bridgeWarned = true; plog('bridge post failed: ' + e.message); } });
    req.on('timeout', () => {
      if (current() && bridgeDelivery==='sending') bridgeState('unknown');
      req.destroy();
    });
    req.end(body);
    return true;
  } catch { return false; }
}

let touchEpoch = 0, touchJob, pulseUntil = 0;
function stopTouchPulse() {
  touchEpoch++;
  if (touchJob) {
    if (Date.now()<stageOwner.until && stageOwner.job===touchJob) void stopChatPlan(touchJob);
    touchJob=null;
  }
  if (pulseUntil > Date.now() && win && !win.isDestroyed()) win.webContents.executeJavaScript('window.__petTouchPulse?.(0)').catch(()=>{});
  pulseUntil=0;
}
const touchBlocked = () => Boolean(companionOutputBlock('touch', true));

function touchReaction(ev, now, kind = 'tap', delegated = false) {
  const zone = TOUCH_ZONES[ev.zone] || TOUCH_ZONES.body;
  const reaction = nextTouchReaction(ev.zone, kind, now, touchBlocked(), !delegated, zone.t.length);
  if (!reaction || delegated) return;
  if (reaction.voice) {
    const line = zone.t[reaction.variant % zone.t.length];
    const stamp=++touchEpoch;
    pulseUntil=Date.now()+500;
    win.webContents.executeJavaScript('window.__petTouchPulse?.('+(reaction.head?1:-1)+')').catch(()=>{});
    void playTouchReply(line,zone,reaction,stamp).catch(()=>reaction.reject());
    return;
  }
  if (now < stageOwner.until) return;
  const action = reaction.head ? { kind: 'tilt', at: 0, duration: .52, strength: reaction.variant ? .38 : .26 }
    : { kind: 'nod', at: 0, duration: .50, strength: .22 };
  const plan = { version: 1, title: reaction.head ? '点触 · 轻歪头' : '点触 · 轻点头', actions: [action] };
  const ticket = lifeView(loadCfg());
  const stamp=++touchEpoch;
  void runPlan(plan, false, 0, null, true).then(async job => {
    if (!job) return;
    if (stamp!==touchEpoch) { await stopChatPlan(job); return; }
    touchJob=job;
    await wait(job.duration*1000 + 200);
    if (touchJob===job) touchJob=null;
    if (!ticket || stamp!==touchEpoch || !interactive || !win?.isVisible()) return;
    const status = await readStageJob(job, AbortSignal.timeout(1200));
    if (status !== 'completed' || stamp!==touchEpoch || !interactive || !win?.isVisible()) return;
    life.finish(ticket, {id:++lifeEventId,touch:true,shown:true,emotion:zone.e});
    syncPresence();
  }).catch(() => {});
}

async function playTouchReply(line, zone, reaction, stamp) {
  if (touchJob && stageOwner.job===touchJob && Date.now()<stageOwner.until) await stopChatPlan(touchJob);
  if (!await replyStageAvailable() || stamp!==touchEpoch || touchBlocked() || !reaction.accept(Date.now())) {
    reaction.reject();
    return;
  }
  const speechOn = loadCfg().chatSpeech !== false && voiceVolume > 0;
  if (speechOn && loadCfg().touchCache!==false && voiceEnabled() && !cosyVoiceReady() && !localSpeechReady() && speakCached(line, zone.e)) return;
  playChatLine(line, zone.e, zone.tone, 'touch');
}

// 分区互动总开关：关掉后点她等于点空气（不写日志、不通桥、不说话），光标回系统默认。
// 退出开关状态由 config.interactive 记住，面板 / 托盘 / CLI 都走这里，即时生效不用重启。
function setInteractive(on, save) {
  interactive = !!on;
  if (!interactive) stopTouchPulse();
  if (!interactive && companion.turn?.origin === 'touch') endChatTurn(companion.turn, 'stopped');
  if (save) saveCfg({ interactive });
  if (win && !win.isDestroyed()) { try { win.webContents.send('pet:interactive', interactive); } catch {} }
  return interactive;
}

// 模型桥接开关：关掉只断「点触 → DSH 会话」那条线，本地表情/台词/记账照做。
// 想自己逗她玩、又不想每摸一下都叫醒会话时用这个。
function setBridge(on, save) {
  if (bridgeOn !== !!on) {
    stopTouchPulse();
    if (companion.turn?.origin==='touch') endChatTurn(companion.turn,'stopped');
  }
  bridgeOn = !!on;
  bridgeDelivery='';
  bridgeWarned = false;
  if (!bridgeOn && companion.turn?.origin === 'dsh') endChatTurn(companion.turn, 'stopped');
  if (save) saveCfg({ bridge: bridgeOn });
  return bridgeOn;
}

function setAutoMood(on, save) {
  autoMood = on;
  if (save) saveCfg({ autoMood });
  if (watcherChild?.connected) watcherChild.send({ type: 'stage-effects', enabled: autoMood }, () => {});
  if (autoMood) startWatcher();
  else if (!loadCfg().commissionsEnabled) stopWatcher();
  else void dshStage.pause();
}

// 一次点击：去抖、记账、决定由谁回话。
function handleTouch(p) {
  if (!interactive || drag) return null;
  const now = Date.now();
  if (now - lastTap < 220) return null;
  lastTap = now; lastInteract = now;
  const ev = touchEvent(p, now, ++touchSeq, TOUCH_ZONES);
  appendTouch(ev);
  if (touchBlocked() || !forwardTouch(ev)) touchReaction(ev, now, 'tap');
  return ev;
}

const vcacheFile = () => path.join(DATA, 'voice-cache.json');
// 语音是可选集成：data/config.json 里给了 voicePrepare 脚本才启用，没给就纯文字气泡
const voiceScript = () => (loadCfg().voicePrepare || '').trim();
const voiceEnabled = () => { const s = voiceScript(); return !!s && fs.existsSync(s) && !!((loadCfg().voiceWavDir || '').trim()); };
function loadVCache() { try { return JSON.parse(fs.readFileSync(vcacheFile(), 'utf8').replace(/^\uFEFF/, '')) || {}; } catch { return {}; } }
function saveVCache(o) { try { fs.mkdirSync(path.dirname(vcacheFile()), { recursive: true }); fs.writeFileSync(vcacheFile(), JSON.stringify(o, null, 1)); } catch {} }
function sayPlan(ms, emotion, env, gesture) {
  return { version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(ms, emotion, env, gesture) };
}
function chatMoodActions(actions, turn) {
  const allowed = turn.allowTears ? actions : actions.filter(action => action.kind !== 'expression' || action.name !== '流泪');
  return shapeChatMotion(allowed, turn.tone, turn.intensity, turn.emotion);
}
function chatReplyPlan(ms, emotion, voice, turn) {
  const mood = Object.hasOwn(MOODS, emotion) ? emotion : 'neutral';
  const part = turn.performancePart || 0;
  const plan = sayPlan(ms, part ? undefined : mood);
  plan.title = `${part ? '聊天续段' : '聊天表演'} · ${mood}`;
  const [mouth, ...moods] = plan.actions;
  const moodActions = varyPosture(chatMoodActions(moods, turn),mood,turn.posture);
  const mouthActions = voice?.mouth || [mouth];
  const hand = part ? [] : speechHandActions(ms, voice, turn.gesture, moodActions);
  if (part || mood === 'neutral') {
    const sequence = loadCfg().chatMotionVariation === false ? 0 : turn.motionSequence + part;
    const gestures = shapeChatMotion(speechGestures(ms, voice, sequence, 0, turn.tone), turn.tone, turn.intensity, mood, turnDrive(turn));
    plan.actions = [...mouthActions, ...gestures, ...hand];
    return plan;
  }
  // 内置表情有独立的时长，口型沿用语音的实际时间。
  const duration = Math.max(3.5, Math.min(8, ms / 1000));
  plan.actions = [...mouthActions, ...moodActions.map(action => {
    const scale = duration / action.duration;
    const timed = { ...action, duration };
    if (action.frames) timed.frames = action.frames.map(frame => ({ ...frame, time: frame.time * scale }));
    return timed;
  }), ...hand];
  return plan;
}
async function stagePresetRequest(route, plan, signal) {
  const timeout = AbortSignal.timeout(2500);
  const response = await fetch(`http://127.0.0.1:${PORT}${route}`, {
    ...(plan ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan }) } : {}),
    redirect: 'error',
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!response.ok) throw new Error(`鲸语工作台返回 HTTP ${response.status}`);
  return response.json();
}

async function currentMotionVocabulary(settings, signal) {
  const contents = win?.webContents;
  const bindings = settings.chatEmotionPresets;
  if (!contents || contents.isDestroyed() || contents.isLoading()) return motionVocabulary([], bindings, [], []);
  const short = AbortSignal.any([signal, AbortSignal.timeout(450)]);
  const [body, list] = await Promise.all([
    Promise.race([
      contents.executeJavaScript(`(() => {
        const engine = window.__stageEngine;
        return engine?.params instanceof Map ? {
          writable: [...engine.params.keys()].filter(id => !engine.physicsOutputs?.has(id)),
          gestures: Object.keys(engine.profile?.gestures || {}),
        } : null;
      })()`).catch(() => null),
      wait(450, null, { signal }).catch(() => null),
    ]),
    Object.values(bindings || {}).some(Boolean) ? stagePresetRequest('/api/presets', undefined, short).catch(() => null) : null,
  ]);
  signal.throwIfAborted();
  const active = win?.webContents === contents && !contents.isLoading() ? body : null;
  return motionVocabulary(active?.writable || [], bindings, list?.presets, Object.keys(MOODS), active?.gestures);
}

const acting = createDirector();
const standaloneActing = createDirector();

function openingPlan(ms, voice, turn, choice, accents) {
  const { emotion, tone, intensity } = turn;
  const { index, preset } = choice;
  const name = takeNames[emotion][index];
  const label = preset ? preset.name + ' · ' + name : name;
  const seconds = voice ? voice.end + .35 : Math.min(5.4, Math.max(3.5, ms / 1000));
  const main = takeActions(turn, index, { seconds, voice, preset, accents });
  const mouth = voice?.mouth || sayPlan(ms).actions;
  const hand = intensity === 'subtle' || ['soft','drowsy','tearful','serious'].includes(tone)
    ? [] : speechHandActions(ms, voice, turn.gesture, main);
  const plan = { version:1, title:'聊天表演 · ' + emotion + ' · ' + label, intent:name,
    summary:'按本轮语气表演，口型跟随语音', actions:[...main, ...mouth, ...hand] };
  // Generated tracks have known ownership. Keep scripted accents ahead of
  // optional gestures and avoid a local HTTP compile round trip per pose.
  const tracks = plan.actions.flatMap(a => (actionResources(a) || []).map(id => ({ id, start:a.at || 0, duration:a.duration })));
  const sequence = loadCfg().chatMotionVariation === false ? 0 : turn.motionSequence;
  const extra = shapeChatMotion(speechGestures(ms, voice, sequence, main[0].duration),
    tone, intensity, emotion, turnDrive(turn));
  const layered = addFreeActions(plan, { tracks }, [...accents, ...varyPosture(extra, emotion, turn.posture)]);
  return { plan:layered, label, preset:Boolean(preset), choice };
}

const chatPerformance = observeSpeech('performanceStart', 'performanceDone', timedChatPerformance);
function observeSpeech(start, end, run) {
  if (!runtime.speech?.mark) return run;
  return async (...args) => {
    runtime.speech.mark(start);
    const result = await run(...args);
    runtime.speech.mark(end);
    return result;
  };
}
async function timedChatPerformance(ms, emotion, voice, turn, beats) {
  const end = turn.trace?.begin('stage');
  try { return await buildChatPerformance(ms, emotion, voice, turn, beats); }
  finally { end?.(); }
}
async function buildChatPerformance(ms, emotion, voice, turn, beats) {
  const signal = turn.controller.signal;
  const habit = turn.habitScene && readHabit(chatMemory, turn.habitScene);
  if (habit) {
    turn.habitApplied = true;
    const plan = sayPlan(ms);
    const action = !turn.performancePart && habitAction(habit, ms);
    plan.title = '相处习惯 · ' + ({ nod: '轻点头', tilt: '轻歪头', quiet: '不加动作' })[habit];
    plan.actions = [...(voice?.mouth || plan.actions), ...(action ? [action] : [])];
    return { plan, label: plan.title };
  }
  const fallback = () => chatReplyPlan(ms, emotion, voice, turn);
  turn.trace?.count('located',beats?.length || 0);
  const accents = speechBeatActions(ms, voice, beats);
  if (turn.trace && accents.length) {
    turn.accentActions ||= new WeakSet();
    for (const action of accents) turn.accentActions.add(action);
  }
  async function addBeats(plan, compiled) {
    if (!accents.length) return plan;
    try {
      compiled ||= await stagePresetRequest('/api/compile', plan, signal);
      const layered = addFreeActions(plan, compiled, accents);
      if (layered.actions.length === plan.actions.length) return plan;
      await stagePresetRequest('/api/compile', layered, signal);
      return layered;
    } catch {
      signal.throwIfAborted();
      return plan;
    }
  }
  const withBeats = async () => ({ plan:await addBeats(fallback()), label:turn.performancePart ? '说话动作' : '内置表演' });
  if (turn.performancePart) return withBeats();
  const settings = loadCfg();
  const ids = bindingIds(settings.chatEmotionPresets?.[emotion]);
  const vary = settings.chatActingVariation !== false;
  let available = [];
  if (ids.length) {
    try {
      const { presets } = await stagePresetRequest('/api/presets', undefined, signal);
      available = ids.map(id => presets.find(p => p.id === id)).filter(p => p?.plan?.actions?.length);
    } catch (error) {
      signal.throwIfAborted();
      plog('读取聊天预设失败：' + error.message);
    }
  }
  const choice = acting.choose(turn, available, vary && Object.hasOwn(takeNames, emotion));
  const { preset } = choice;
  const missing = ids.length && !preset ? '鲸语预设不可用，已回退' : undefined;
  if (choice.index != null) return { ...openingPlan(ms, voice, turn, choice, accents), note:missing };
  if (!preset) return { ...await withBeats(), note:missing };
  try {
    const actions = chatMoodActions(preset.plan.actions, turn);
    if (!actions.length) return withBeats();
    const authored = { ...preset.plan, actions, title: `聊天表演 · ${emotion} · ${preset.name}` };
    const mouth = voice?.mouth || sayPlan(ms).actions;
    async function compileWithMouth(plan) {
      let combined = { ...plan, actions: [...plan.actions, ...mouth] };
      let compiled = await stagePresetRequest('/api/compile', combined, signal);
      const sequence = loadCfg().chatMotionVariation === false ? 0 : turn.motionSequence;
      const hand = speechHandActions(ms, voice, turn.gesture, plan.actions);
      if (hand.length && combined.actions.length + hand.length <= 24) {
        const withHand = { ...combined, actions: [...combined.actions, ...hand] };
        try {
          compiled = await stagePresetRequest('/api/compile', withHand, signal);
          combined = withHand;
        } catch { signal.throwIfAborted(); }
      }
      const gestures = shapeChatMotion([
        ...speechGestures(ms, voice, sequence, 0, turn.tone),
        ...speechGestures(ms, voice, sequence, Infinity, turn.tone),
      ], turn.tone, turn.intensity, emotion, turnDrive(turn));
      const layered = addFreeActions(combined, compiled, [...accents, ...varyPosture(gestures,emotion,turn.posture)]);
      if (layered.actions.length > combined.actions.length) {
        try {
          return { plan: layered, compiled: await stagePresetRequest('/api/compile', layered, signal) };
        } catch {
          signal.throwIfAborted();
          if (accents.length) {
            const legacy = addFreeActions(combined, compiled, gestures);
            if (legacy.actions.length > combined.actions.length) {
              try { return { plan: legacy, compiled: await stagePresetRequest('/api/compile', legacy, signal) }; }
              catch { signal.throwIfAborted(); }
            }
          }
        }
      }
      return { plan: combined, compiled };
    }
    const timed = voice && fitSpeech(authored, voice, emotion);
    if (timed) {
      try {
        const { plan, compiled } = await compileWithMouth(timed);
        plog(`聊天对拍 · ${emotion} · 语音 ${voice.duration.toFixed(2)}s · 停顿 ${voice.pauses.length} 处 · 表演 ${compiled.duration}s`);
        return { plan, label: preset.name, preset: true, choice };
      } catch (error) {
        signal?.throwIfAborted();
        plog(`聊天对拍未通过编译 · ${emotion} · ${error.message}`);
      }
    }
    try {
      const { plan } = await compileWithMouth(authored);
      return { plan, label: preset.name, preset: true, choice, note: voice ? '沿用预设原节拍' : undefined };
    } catch {
      signal?.throwIfAborted();
      // 预设已有口型或动作已满时，优先保留编排。
      return { plan: authored, label: preset.name, preset: true, choice, note: '预设保留原样，未加语音口型' };
    }
  } catch (error) {
    signal?.throwIfAborted();
    plog(`聊天预设 ${preset.id} 不可用：${error.message}`);
    return { ...await withBeats(), note: '鲸语预设不可用，已回退' };
  }
}

async function stopOwnedJob(job) {
  try {
    const res = await fetch(`http://127.0.0.1:${job.port}/api/stop-job`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: job.id }), signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  } catch (error) {
    plog(`停止聊天动作 ${job.id} 失败：${error.message}`);
    throw error;
  }
}

// Keep a single accepted take for all pages, including speech that outlasts
// the opening. A failed submission must leave neither a pose nor a tail.
function wantsAfterglow(turn) {
  return !turn.screenReply && !isBackgroundReply(turn.origin) && !turn.habitApplied &&
    loadCfg().chatAfterglow !== false;
}

function setTakeHandoff(contents, spec = null) {
  if (!contents || contents.isDestroyed()) return;
  contents.executeJavaScript('window.__petTakeHandoff?.(' + JSON.stringify(spec) + ')').catch(() => {});
}

function takePart(turn, part, index) {
  return { sequence:turn.motionSequence, part, index };
}

function performOpening(turn, plan, index, accepted) {
  const tail = index != null && wantsAfterglow(turn) && afterglowPlan(turn.emotion, turn.tone, turn.intensity, index);
  if (!tail) return performanceCoordinator.perform(turn, plan, accepted);
  const desktopTake = takePart(turn, 'opening', index);
  const matched = matchOpening(plan, tail);
  return performanceCoordinator.perform(turn, { ...matched.plan, desktopTake }, job => {
    if (wantsAfterglow(turn)) {
      turn.takeTail = { ...tail, desktopTake:takePart(turn, 'tail', index) };
      setTakeHandoff(turn.contents, { job:job.id, sequence:turn.motionSequence, ...matched.bridge });
    }
    accepted?.(job);
  });
}

async function playTakePreview(preview, plan, index, accepted) {
  performanceCoordinator.begin(preview);
  const opening = await performOpening(preview, plan, index, accepted);
  const tail = await performanceCoordinator.finish(preview, preview.takeTail);
  return tail ?? opening;
}

async function runChatPerformance(turn, performance, ms, emotion, voice, cue) {
  let { plan, label, note, preset, choice } = performance;
  const accepted = () => {
    if (choice && turn.origin !== 'preview') acting.accepted(emotion, choice);
    setChatPhase(turn, turn.audioPending ? turn.phase : 'performing', {
      performance: preset ? `预设「${label}」` : label, performanceNote: note,
    });
  };
  const play = plan => {
    const scored = cue ? { ...plan, desktopChatCue:cue } : plan;
    if (!turn.performancePart) return performOpening(turn, scored, choice?.index, accepted);
    const take = turn.takeTail?.desktopTake;
    return performanceCoordinator.perform(turn, take ? { ...scored, desktopTake:{ ...take, part:'continuation' } } : scored, accepted);
  };
  if (turn.trace && turn.accentActions) turn.trace.count('compiled',new Set(plan.actions.filter(a=>turn.accentActions.has(a)).map(a=>a.at)).size);
  let result = await play(plan);
  if (!result.accepted && !turn.controller.signal.aborted && (preset || choice)) {
    turn.trace?.count('fallbacks');
    plan = chatReplyPlan(ms, emotion, voice, turn);
    label = '内置表演';
    note = '情绪表演执行失败，已回退';
    choice = null;
    preset = false;
    result = await play(plan);
  }
  if (turn.trace && result.status === 'completed' && turn.accentActions) {
    turn.trace.count('executed',new Set(plan.actions.filter(action=>turn.accentActions.has(action)).map(a=>a.at)).size);
  }
  if (result.status === 'timeout') turn.trace?.count('timeouts');
  if (!turn.controller.signal.aborted && (!result.accepted || ['error', 'timeout'].includes(result.status))) {
    setChatPhase(turn, turn.phase, { performance: '表演未能播放' });
  }
}
function playInPage(audioUrl) {
  try { if (win && !win.isDestroyed()) win.webContents.executeJavaScript('window.__petPlay && window.__petPlay(' + JSON.stringify(audioUrl) + ')').catch(() => {}); } catch {}
}
// 命中缓存 → 气泡、口型、声音同一帧出来
function speakCached(text, emotion) {
  const c = loadVCache()[text];
  if (!c || !c.job_id) return false;
  const ms = Math.round((Number(c.duration) + 0.3) * 1000);
  say(text, false, ms);
  playInPage('/audio/' + c.job_id + '.wav');
  runPlan(sayPlan(ms, emotion, c.env), true).catch(() => {});
  return true;
}
let warming = null;
function warmVoices() {
  if (warming) return warming;
  warming = (async () => {
    const cache = loadVCache();
    for (const pool of [...TAP_LINES, ...Object.values(TOUCH_ZONES)]) {
      for (const text of pool.t) {
        if (cache[text]) continue;
        try {
          await new Promise((res) => {
            const ch = spawn('node', [voiceScript()], { env: { ...process.env, SAY_TEXT: text, WHALE_PET_DATA: DATA }, windowsHide: true, stdio: 'ignore' });
            ch.on('close', res); ch.on('error', res);
          });
          const info = JSON.parse(fs.readFileSync(path.join(DATA, 'voice-job.json'), 'utf8').replace(/^\uFEFF/, ''));
          if (!info.job_id) continue;
          const wav = path.join(loadCfg().voiceWavDir || '', info.job_id + '.wav');
          const n = Math.max(4, Math.min(58, Math.round(Number(info.duration) * 8)));
          const env = wavEnvelope(wav, n);
          const audioDir = path.join(BASE, 'web', 'audio');
          fs.mkdirSync(audioDir, { recursive: true });
          fs.copyFileSync(wav, path.join(audioDir, info.job_id + '.wav'));
          cache[text] = { job_id: info.job_id, duration: info.duration, env };
          saveVCache(cache);
          plog("warm");
        } catch {}
      }
    }
    plog("warm done");
  })();
  return warming;
}

ipcMain.on('pet:interact', () => { lastInteract = Date.now(); });
ipcMain.on('pet:tap', (event, p) => {
  if (fromPetStage(event)) handleTouch(p || { zone: 'body' });
});
ipcMain.on('pet:head-stroke', event => {
  if (!fromPetStage(event) || !interactive || drag) return;
  lastInteract = Date.now();
  touchReaction({ zone: 'head' }, lastInteract, 'stroke');
});

const BUBBLE_JS = `(() => {
  if (window.__petSay) return;
  const style = document.createElement('style');
  style.textContent = '#pet-bubble{position:fixed;width:max-content;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.93);color:#2b3d3a;font:22px/1.5 system-ui,"Microsoft YaHei";box-shadow:0 6px 18px rgba(0,0,0,.18);opacity:0;transition:opacity .22s;pointer-events:none;z-index:99999;white-space:pre-wrap;word-break:break-word}' +
    '#pet-bubble.pos-bottom{left:0;right:0;bottom:14px;margin:0 auto;max-width:62%;line-height:1.45}' +
    '#pet-bubble.pos-top{left:0;right:0;top:12px;margin:0 auto;max-width:62%;line-height:1.45}' +
    '#pet-bubble.pos-left{left:12px;top:50%;transform:translateY(-50%);max-width:38%;max-height:calc(100% - 60px);writing-mode:vertical-rl;text-orientation:upright;letter-spacing:.06em}' +
    '#pet-bubble.pos-right{right:12px;left:auto;top:50%;transform:translateY(-50%);max-width:38%;max-height:calc(100% - 60px);writing-mode:vertical-rl;text-orientation:upright;letter-spacing:.06em}' +
    '#pet-bubble .dot{display:inline-block;width:5px;height:5px;margin:0 2px;border-radius:50%;background:#2b3d3a;opacity:.3;animation:petDot 1.1s infinite}' +
    '#pet-bubble .dot:nth-child(2){animation-delay:.15s}#pet-bubble .dot:nth-child(3){animation-delay:.3s}@keyframes petDot{0%,60%,100%{opacity:.25;transform:translateY(0)}30%{opacity:1;transform:translateY(-2px)}}';
  // 阶段气泡：像真气泡一样从肩边冒出来往上飘。可以同时好几颗，各自 2~4 秒飘完自己消失。
  style.textContent += '.pet-tick{position:fixed;max-width:52%;padding:5px 10px;border-radius:13px;background:rgba(236,248,255,.88);border:1px solid rgba(120,180,240,.5);color:#1f3a55;font:14px/1.3 system-ui,"Microsoft YaHei";box-shadow:0 4px 12px rgba(30,80,140,.16);pointer-events:none;z-index:99998;white-space:pre-wrap;word-break:break-word;box-sizing:border-box;will-change:transform,opacity;animation:petTickUp var(--life,3000ms) cubic-bezier(.22,.68,.3,1) forwards}' +
    '@keyframes petTickUp{0%{opacity:0;transform:translate3d(0,7px,0) scale(.68)}10%{opacity:1;transform:translate3d(0,-3px,0) scale(1)}24%{opacity:1}62%{opacity:.9;transform:translate3d(calc(var(--dx,0px) * .55),calc(var(--dy,-110px) * .5),0) scale(1)}100%{opacity:0;transform:translate3d(var(--dx,0px),var(--dy,-110px),0) scale(1.04)}}';
  style.textContent += '#pet-bubble.has-choices{box-sizing:border-box;left:8px;right:8px;bottom:12px;top:auto;transform:none;margin:0 auto;width:min(360px,calc(100% - 16px));max-width:none;max-height:calc(100% - 24px);writing-mode:horizontal-tb;text-orientation:mixed;letter-spacing:normal;padding:12px;font-size:15px;line-height:1.55;display:flex;flex-direction:column;gap:10px;pointer-events:auto}' +
    '#pet-bubble.has-choices.pos-top{top:12px;bottom:auto}#pet-bubble .pet-choice-text{overflow:auto;min-height:0;margin:0}#pet-bubble .pet-choice-row{display:flex;gap:8px;flex-wrap:wrap;white-space:normal}' +
    '#pet-bubble .pet-choice-row button{appearance:none;flex:1 1 84px;min-height:34px;padding:4px 8px;border:1px solid #c3d5d0;border-radius:7px;background:#f5f9f8;color:#2b3d3a;font:inherit;font-size:13px;line-height:1.4;cursor:pointer}' +
    '#pet-bubble .pet-choice-row button:first-child{background:#345e56;color:#fff;border-color:#345e56}#pet-bubble .pet-choice-row button:not(:disabled):hover{box-shadow:inset 0 0 0 1px currentColor}#pet-bubble .pet-choice-row button:focus-visible{outline:2px solid #2a6b61;outline-offset:2px}#pet-bubble .pet-choice-row button:disabled{opacity:.65;cursor:default}';
  document.head.appendChild(style);
  const el = document.createElement('div');
  el.id = 'pet-bubble';
  el.className = 'pos-bottom';
  document.body.appendChild(el);
  let timer = null, typer = null, pageTimer = null, displayedReply = null, bubbleOwner = null, stoppedChatId = 0;
  let hideAt = 0, heldFor = 0, holdingBubble = false;
  let choiceToken = null;
  const clearChoiceVisual = () => {
    if (!choiceToken) return;
    choiceToken = null;
    el.classList.remove('has-choices');
    delete el.dataset.petReply;
    el.replaceChildren();
  };
  const hideBubble = () => {
    clearChoiceVisual();
    clearTimeout(timer);
    clearInterval(pageTimer);
    displayedReply = null;
    hideAt = heldFor = 0;
    el.style.opacity = '0';
  };
  const scheduleBubbleHide = ms => {
    clearTimeout(timer);
    hideAt = Date.now() + ms;
    heldFor = holdingBubble ? ms : 0;
    if (!holdingBubble) timer = setTimeout(hideBubble, ms);
  };
  window.__petHoldBubble = on => {
    if (on === holdingBubble) return;
    holdingBubble = on;
    if (on && hideAt) {
      heldFor = Math.max(1, hideAt - Date.now());
      clearTimeout(timer);
    } else if (!on && heldFor) {
      scheduleBubbleHide(Math.max(1500, heldFor));
    }
  };
  let lastChatCue = null, waitingChat = null;
  window.__petChatCue = cue => {
    lastChatCue = cue;
    if (waitingChat?.cue === cue) waitingChat.release();
  };
  window.__petPlay = async (url, chatId = null, cue = null, bubble = null, playbackRate = 1, speech = null) => {
    if (chatId !== null && chatId <= stoppedChatId) return false;
    try {
      const a = new Audio(url);
      a.playbackRate = playbackRate;
      a.volume = typeof window.__petVol === 'number' ? window.__petVol : 1;
      a.petChatId = chatId;
      const stageCue = speech ? speech.stageCue : cue;
      if (stageCue && lastChatCue !== stageCue) {
        await new Promise(resolve => {
          const release = () => {
            clearTimeout(timeout);
            if (waitingChat?.release === release) waitingChat = null;
            resolve();
          };
          // 舞台尚未就绪或版本较旧时，语音仍可独立播放。
          const timeout = setTimeout(release, 1600);
          waitingChat = { cue: stageCue, chatId, release };
        });
        if (chatId <= stoppedChatId) return false;
      }
      if (chatId !== null) {
        let started = false;
        a.addEventListener('playing', () => { started = true; }, {once:true});
        const finished = () => {
          for (const event of ['ended', 'pause', 'error']) a.removeEventListener(event, finished);
          if (started || a.ended) window.petChatPlayback.finished(chatId, cue, a.ended);
        };
        for (const event of ['ended', 'pause', 'error']) a.addEventListener(event, finished);
      }
      window.__petAudio?.pause();
      window.__petAudio = a;
      if (speech) window.__petSpeechMouth?.(a, chatId, speech.mouth, playbackRate);
      await a.play();
      if (chatId !== null && chatId <= stoppedChatId) return false;
      if (bubble) window.__petSay?.(bubble.text, bubble.ms, true, chatId, bubble.append, a, cue);
      return true;
    } catch { return false; }
  };
  window.__petStopChat = id => {
    window.__petStopSpeech?.(id);
    stoppedChatId = Math.max(stoppedChatId, id);
    if (waitingChat?.chatId === id) waitingChat.release();
    const audio = window.__petAudio;
    if (audio?.petChatId === id) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      window.__petAudio = null;
    }
    if (bubbleOwner === id) {
      clearInterval(typer); clearTimeout(timer);
      hideBubble();
      bubbleOwner = null;
    }
  };
  window.__petVol = 1;
  window.__petSetVol = (v) => { const n = Math.max(0, Math.min(1, Number(v))); if (Number.isFinite(n)) window.__petVol = n; if (window.__petAudio) { try { window.__petAudio.volume = window.__petVol; } catch {} } return window.__petVol; };
  window.__petPos = (pos) => {
    const p = ['bottom', 'top', 'left', 'right'].includes(pos) ? pos : 'bottom';
    el.className = 'pos-' + p + (choiceToken ? ' has-choices' : '');
    refitBubble();
    return p;
  };
  // 顶部气泡贴模型头顶。头顶以前是写死的 168（只对 380×680 成立），换窗口大小后模型跟着缩放、
  // 168 不动 → 小尺寸时气泡压头发/脸。现在直接从 canvas 的 alpha 轮廓量头顶：
  // stage 模式给 PIXI 开了 preserveDrawingBuffer，可以把画面缩到 96 宽读像素。
  const GAP = 12, EDGE = 6, SAFETY = 6, BASE_FS = 22;
  const boxInfo = { key: '', at: 0, top: 0 };
  const measureHeadTop = (force) => {
    const c = document.getElementById('model-canvas');
    const W = window.innerWidth || 380, H = window.innerHeight || 680;
    if (!c || !c.width || !c.height) return 0;
    const key = W + 'x' + H;
    if (!force && boxInfo.key === key && performance.now() - boxInfo.at < 900) return boxInfo.top;
    try {
      const sw = 96, sh = Math.max(24, Math.round(sw * H / W));
      boxInfo.cv = boxInfo.cv || document.createElement('canvas');
      boxInfo.cv.width = sw; boxInfo.cv.height = sh;
      const ctx = boxInfo.cv.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, sw, sh);
      ctx.drawImage(c, 0, 0, sw, sh);
      const d = ctx.getImageData(0, 0, sw, sh).data;
      let t = -1;
      for (let y = 0; y < sh && t < 0; y++) {
        for (let x = 0; x < sw; x++) { if (d[(y * sw + x) * 4 + 3] > 12) { t = y; break; } }
      }
      boxInfo.top = t < 0 ? 0 : (t / sh) * H;
      boxInfo.key = key; boxInfo.at = performance.now();
      return boxInfo.top;
    } catch (e) { return boxInfo.top || 0; }
  };
  const topLimit = headTop => Math.max(EDGE + 44, headTop - SAFETY - GAP);
  const bottomHeight = () => window.innerHeight * 0.4;
  const sideBubble = bubble => bubble.classList.contains('pos-left') || bubble.classList.contains('pos-right');
  const fitTop = (force, bubble = el, wide = false) => {
    if (choiceToken && bubble === el) return;
    bubble.style.top = ''; bubble.style.fontSize = ''; bubble.style.maxWidth = ''; bubble.style.padding = ''; bubble.style.lineHeight = '';
    if (!bubble.classList.contains('pos-top')) {
      const side = sideBubble(bubble);
      const canWiden = bubble !== el || displayedReply;
      if (wide || (canWiden && (side ? bubble.scrollWidth > bubble.clientWidth + 1
        : bubble.offsetHeight > Math.min(150, bottomHeight())))) {
        // The horizontal padding sits outside max-width. Keep both edges inside the window.
        bubble.style.maxWidth = side ? 'calc(58% - 24px)' : 'calc(100% - ' + (24 + EDGE * 2) + 'px)';
        if (!side) {
          bubble.style.padding = '8px 12px';
          bubble.style.lineHeight = '1.36';
        }
      }
      return;
    }
    const H = window.innerHeight || 680;
    const headTop = measureHeadTop(!!force) || Math.round(H * 0.247);
    const avail = topLimit(headTop) - EDGE;
    let h = bubble.offsetHeight || 0;
    if (wide || h > Math.min(avail, 150)) {
      bubble.style.maxWidth = 'calc(100% - ' + (18 + EDGE * 2) + 'px)';
      bubble.style.padding = '7px 9px'; bubble.style.lineHeight = '1.32';
      let fs = BASE_FS, guard = 0;
      while ((h = bubble.offsetHeight || 0) > avail && fs > 14 && guard++ < 8) {
        fs = Math.max(14, Math.floor(fs * Math.max(0.82, avail / h)));
        bubble.style.fontSize = fs + 'px';
      }
    }
    bubble.style.top = Math.max(EDGE, topLimit(headTop) - bubble.offsetHeight) + 'px';
  };
  const chatSentenceEnds = ${chatSentenceEnds.toString()};
  const paginate = ${splitChatText.toString()};
  const withBubbleProbe = measure => {
    const probe = el.cloneNode(false);
    probe.style.visibility = 'hidden';
    document.body.appendChild(probe);
    const headTop = measureHeadTop(true) || Math.round(window.innerHeight * 0.247);
    try {
      return measure((part, wide = false) => {
        probe.textContent = part;
        fitTop(false, probe, wide);
        const rect = probe.getBoundingClientRect();
        const bottom = /pos-top/.test(probe.className)
          ? topLimit(headTop) : window.innerHeight - EDGE;
        return (!probe.classList.contains('pos-bottom') || rect.height <= bottomHeight() + 1) &&
          rect.top >= EDGE - 1 && rect.bottom <= bottom + 1 && rect.left >= EDGE - 1 &&
          rect.right <= window.innerWidth - EDGE + 1 && probe.scrollWidth <= probe.clientWidth + 1 &&
          probe.scrollHeight <= probe.clientHeight + 1;
      });
    } finally { probe.remove(); }
  };
  window.__petBubblePages = text => withBubbleProbe(fits => paginate(text, fits));
  // Display pages are only needed when a single spoken sentence exceeds the viewport.
  const displayPages = text => withBubbleProbe(fits => {
    if (fits(text)) return { pages: [text], wide: false };
    const chars = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(value => value.segment);
    const pages = [];
    for (let start = 0; start < chars.length;) {
      let low = start + 1, high = chars.length, end = low;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (fits(chars.slice(start, mid).join(''), true)) { end = mid; low = mid + 1; }
        else high = mid - 1;
      }
      if (end < chars.length) {
        const minimum = start + Math.ceil((end - start) * 0.6);
        let boundary = end;
        while (boundary > minimum && !/[。！？；，、!?;,\s]/u.test(chars[boundary - 1])) boundary--;
        if (boundary > minimum) end = boundary;
      }
      pages.push(chars.slice(start, end).join(''));
      start = end;
    }
    return { pages, wide: true };
  });
  const refitBubble = () => {
    clearInterval(pageTimer);
    const reply = displayedReply;
    if (!reply) { fitTop(); return; }
    const { text, before, audio, started, readMs } = reply;
    const { pages, wide } = displayPages(text);
    let end = 0;
    const ends = pages.map(page => end += page.length);
    // A delayed timer must still paint each new page in order. Resize keeps the
    // previous reading position, and an appended clip starts at its own text.
    const first = ends.findIndex(boundary => boundary > (reply.pageOffset ?? before));
    let shown = -1;
    const paint = () => {
      const progress = audio?.duration > 0 ? audio.currentTime / audio.duration : (performance.now() - started) / readMs;
      const offset = before + (text.length - before) * Math.min(1, progress);
      const next = ends.findIndex(boundary => boundary > offset);
      const target = next < 0 ? pages.length - 1 : next;
      const index = shown<0 ? Math.max(0,first) : Math.min(shown+1,Math.max(shown,target));
      if (index !== shown) {
        reply.pageOffset = Math.max(before,index ? ends[index-1] : 0);
        el.textContent = pages[index];
        if (reply.token && ends[index] > before) window.petChatPlayback.shown(reply.chatId, reply.token, ends[index] - before);
        fitTop(false, el, wide);
        shown = index;
      }
      if (index === pages.length - 1) clearInterval(pageTimer);
    };
    if (pages.length > 1) pageTimer = setInterval(paint, 40);
    paint();
  };
  window.addEventListener('resize', () => { refitBubble(); setTimeout(refitBubble, 400); setTimeout(refitBubble, 1200); });
  // 量出来的东西给外面看（排查用）
  window.__petBubbleInfo = () => ({
    pos: String(el.className || '').replace(/^pos-/, ''),
    headTop: Math.round(measureHeadTop(true) * 10) / 10,
    top: el.style.top || null, height: el.offsetHeight || 0,
    gap: GAP, fontSize: el.style.fontSize || null, maxWidth: el.style.maxWidth || null,
    winW: window.innerWidth, winH: window.innerHeight, opacity: el.style.opacity || null, text: String(el.textContent || '').slice(0, 80),
  });
  window.__petSay = (text, ms, immediate = false, chatId = null, append = false, audio = null, token = null) => {
    if (chatId !== null && chatId <= stoppedChatId) return;
    clearChoiceVisual();
    const previous = append && bubbleOwner === chatId ? displayedReply?.text || el.textContent : '';
    bubbleOwner = chatId;
    const full = previous + String(text || '');
    clearInterval(typer); clearInterval(pageTimer); clearTimeout(timer);
    displayedReply = null;
    if (immediate) {
      el.style.opacity = '1';
      if (chatId !== null) {
        displayedReply = { chatId, token, text: full, before: previous.length, audio, started: performance.now(), readMs: Math.max(1, (Number(ms) || 6000) - 300) };
        refitBubble();
      } else {
        el.textContent = full;
        fitTop(true);
      }
      scheduleBubbleHide(Number(ms) || 6000);
      return;
    }
    el.textContent = '';
    el.style.opacity = '1';
    let i = 0;
    const step = () => {
      i++;
      el.textContent = full.slice(0, i);
      fitTop(i === 1);
      if (i >= full.length) { clearInterval(typer); typer = null; }
    };
    typer = setInterval(step, 34);
    step();
    scheduleBubbleHide(Math.max(Number(ms) || 6000, full.length * 34 + 1400));
  };
  window.__petWait = (label) => {
    clearChoiceVisual();
    bubbleOwner = null;
    displayedReply = null;
    clearInterval(typer); clearInterval(pageTimer); typer = null;
    clearTimeout(timer);
    hideAt = heldFor = 0;
    const txt = document.createElement('span');
    txt.textContent = label ? String(label) + ' ' : '';
    el.textContent = '';
    if (label) el.appendChild(txt);
    for (let i = 0; i < 3; i++) { const d = document.createElement('span'); d.className = 'dot'; el.appendChild(d); }
    el.style.opacity = '1';
    fitTop(true);
  };
  window.__petShowChoices = ({ token, text, labels }) => {
    clearInterval(typer); clearInterval(pageTimer); clearTimeout(timer);
    displayedReply = null; hideAt = heldFor = 0; bubbleOwner = null;
    el.removeAttribute('style');
    choiceToken = token;
    el.dataset.petReply = '';
    el.classList.add('has-choices');
    const prompt = document.createElement('p');
    prompt.className = 'pet-choice-text'; prompt.textContent = text;
    const row = document.createElement('div');
    row.className = 'pet-choice-row'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', '请选择');
    for (const action of ['accept', 'decline']) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = labels[action];
      button.addEventListener('click', async () => {
        if (choiceToken !== token) return;
        for (const control of row.children) control.disabled = true;
        const accepted = await window.petChatPlayback.choose(token, action).catch(() => false);
        if (!accepted && choiceToken === token) {
          hideBubble(); window.__petSay('主人，这个选项已经失效了。', 2600, true);
        }
      });
      row.append(button);
    }
    el.replaceChildren(prompt, row);
    el.style.opacity = '1';
    return true;
  };
  window.__petDismissChoices = token => { if (choiceToken === token) hideBubble(); };
  // ---- 阶段气泡：思考 / 跑命令 / 读文件这些过程提示，像气泡一样往上飘 ----
  // 每颗都是独立元素：出生在她右肩外侧，随机散开，边飘边淡，单颗 2~4 秒；
  // 最多同时挂 5 颗，再多的把最老的挤掉。位置不写死——先量剪影，换窗口/换 fit 都不用改。
  const tickBox = { key: '', at: 0, top: 0, bottom: 0, left: 0, right: 0, shoulder: 0 };
  const measureBox = (force) => {
    const c = document.getElementById('model-canvas');
    const W = window.innerWidth || 380, H = window.innerHeight || 680;
    if (!c || !c.width || !c.height) return null;
    const key = W + 'x' + H;
    if (!force && tickBox.key === key && performance.now() - tickBox.at < 700) return tickBox.key === key ? tickBox : null;
    try {
      const sw = 96, sh = Math.max(24, Math.round(sw * H / W));
      tickBox.cv = tickBox.cv || document.createElement('canvas');
      tickBox.cv.width = sw; tickBox.cv.height = sh;
      const ctx = tickBox.cv.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, sw, sh);
      ctx.drawImage(c, 0, 0, sw, sh);
      const d = ctx.getImageData(0, 0, sw, sh).data;
      let top = -1, bottom = -1, left = sw, right = -1;
      const rights = new Int16Array(sh).fill(-1);
      const lefts = new Int16Array(sh).fill(sw);
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          if (d[(y * sw + x) * 4 + 3] <= 12) continue;
          if (top < 0) top = y;
          bottom = y;
          if (x < left) left = x;
          if (x > right) right = x;
          if (x > rights[y]) rights[y] = x;
          if (x < lefts[y]) lefts[y] = x;
        }
      }
      // 肩线：只看「头到肩」这一小段的外沿（不含尾巴和裙摆，尾巴会把整条横幅推歪）
      let shoulder = right, shoulderL = left;
      if (top >= 0) {
        const band = Math.max(1, Math.round((bottom - top) * 0.22));
        shoulder = -1; shoulderL = sw;
        for (let y = top; y <= Math.min(bottom, top + band); y++) {
          if (rights[y] > shoulder) shoulder = rights[y];
          if (lefts[y] < shoulderL) shoulderL = lefts[y];
        }
        if (shoulder < 0) shoulder = right;
        if (shoulderL >= sw) shoulderL = left;
      }
      tickBox.top = top < 0 ? 0 : top * (H / sh);
      tickBox.bottom = bottom < 0 ? H : bottom * (H / sh);
      tickBox.left = left >= sw ? 0 : left * (W / sw);
      tickBox.right = right < 0 ? W : (right + 1) * (W / sw);
      tickBox.shoulder = shoulder < 0 ? W : (shoulder + 1) * (W / sw);
      tickBox.shoulderL = shoulderL >= sw ? 0 : shoulderL * (W / sw);
      tickBox.key = key; tickBox.at = performance.now();
    } catch (e) { tickBox.key = ''; }
    return tickBox.key === key ? tickBox : null;
  };
  // 出生点：肩线高度，5 条「车道」左右轮着走，几颗一起出也不会叠成一柱
  // dy 是相对胸口的上下错位、side 是左右肩、dx 是飘出去的方向和距离
  const TICK_LANES = [
    { side: 1, dy: -48, dx: 28 },
    { side: -1, dy: 4, dx: 26 },
    { side: 1, dy: 30, dx: 36 },
    { side: -1, dy: -32, dx: 32 },
    { side: 1, dy: -4, dx: 22 },
  ];
  let tickLane = 0;
  const tickAnchor = () => {
    const W = window.innerWidth || 380, H = window.innerHeight || 680;
    const b = measureBox(true);
    if (b) {
      const d = Math.max(1, b.bottom - b.top);
      return { R: b.shoulder || b.right, L: b.shoulderL || b.left, y: b.top + d * 0.30, W, H };
    }
    return { R: W, L: 0, y: H * 0.30, W, H };   // 量不到轮廓时的退路：两侧、胸口高度
  };
  const MAX_TICK = 5;
  const tickPool = [];
  let tickOn = true;
  window.__petTickSet = (on) => {
    tickOn = on !== false;
    if (!tickOn) for (const el of tickPool.splice(0)) el.remove();
    return tickOn;
  };
  window.__petTick = (text, ms) => {
    if (!tickOn) return null;
    const full = String(text == null ? '' : text).replace(/\\s+/g, ' ').trim().slice(0, 40);
    if (!full) return null;
    const a = tickAnchor();
    const el = document.createElement('div');
    el.className = 'pet-tick';
    el.textContent = full;
    el.style.visibility = 'hidden';
    document.body.appendChild(el);
    const w = el.offsetWidth || 120, h = el.offsetHeight || 28;
    const lane = TICK_LANES[tickLane++ % TICK_LANES.length];
    const side = lane.side;
    const baseX = side > 0 ? a.R - w * 0.55 : a.L - w * 0.45;
    const x = baseX + (Math.random() - 0.5) * w * 0.35;
    const y = a.y - h * 0.5 + lane.dy + (Math.random() - 0.5) * 12;
    el.dataset.dbg = JSON.stringify({ w, h, R: Math.round(a.R), L: Math.round(a.L), x: Math.round(x), y: Math.round(y) });
    el.style.left = Math.round(Math.max(4, Math.min(a.W - w - 4, x))) + 'px';
    el.style.top = Math.round(Math.max(4, Math.min(a.H - h - 4, y))) + 'px';
    const life = Math.max(2000, Math.min(4000, Number(ms) || 3000));   // 单颗 2~4 秒
    el.style.setProperty('--life', life + 'ms');
    el.style.setProperty('--dx', Math.round(side * lane.dx) + 'px');
    el.style.setProperty('--dy', '-' + Math.round(70 + Math.random() * 55) + 'px');
    el.style.visibility = '';
    tickPool.push(el);
    while (tickPool.length > MAX_TICK) { const old = tickPool.shift(); if (old) old.remove(); }
    el.addEventListener('animationend', () => { el.remove(); const i = tickPool.indexOf(el); if (i >= 0) tickPool.splice(i, 1); });
    return { text: full, ms: life, count: tickPool.length };
  };
  window.__petTickInfo = () => ({
    on: tickOn, count: tickPool.length,
    items: tickPool.map((el) => ({ text: String(el.textContent || '').slice(0, 24), left: el.style.left, top: el.style.top, opacity: getComputedStyle(el).opacity, dbg: el.dataset.dbg || '' })),
    box: { top: Math.round(tickBox.top), bottom: Math.round(tickBox.bottom), left: Math.round(tickBox.left), right: Math.round(tickBox.right), shoulder: Math.round(tickBox.shoulder) },
    winW: window.innerWidth, winH: window.innerHeight,
  });

  // ---- 待机摇摆：整幅画面以脚为支点微倾 ----
  // 为什么不用动作接口：模型的身体角度是物理输出（ParamBodyAngle* / HipAngle*），
  // 语义接口只放 AngleX(摇头)/AngleZ(歪头)/AngleY/LeanInput(前后)/PositionX 几个输入，
  // 做不出「头不动的侧腰」，所以改在渲染层给 canvas 加一点点旋转，视觉上就是身体轻轻左右摆。
  window.__petSway = { on: true, amp: 0, period: 3.6, pivot: 100 };
  let swayT0 = performance.now();
  window.__petSwaySet = (on, amp, period, pivot) => {
    if (typeof on === 'boolean') window.__petSway.on = on;
    if (Number.isFinite(amp)) window.__petSway.amp = Math.max(0, Math.min(4, amp));
    if (Number.isFinite(period)) window.__petSway.period = Math.max(1.2, period);
    if (Number.isFinite(pivot)) window.__petSway.pivot = Math.max(50, Math.min(110, pivot));
    return window.__petSway;
  };
  // 让渲染层倾斜的相位跟动作层计划对齐（每发一次摇摆计划就重锚一次）
  window.__petSwaySync = (amp, period, pivot) => {
    if (Number.isFinite(amp)) window.__petSway.amp = Math.max(0, Math.min(4, amp));
    if (Number.isFinite(period)) window.__petSway.period = Math.max(1.2, period);
    if (Number.isFinite(pivot)) window.__petSway.pivot = Math.max(50, Math.min(110, pivot));
    swayT0 = performance.now();
    return window.__petSway;
  };
  (() => {
    const frame = (now) => {
      const s = window.__petSway;
      const c = document.getElementById('model-canvas');
      if (c) {
        if (s.on && s.amp > 0) {
          const a = s.amp * Math.sin(((now - swayT0) / 1000 / s.period) * Math.PI * 2);
          c.style.transformOrigin = '50% ' + s.pivot + '%';
          c.style.transform = 'rotate(' + a.toFixed(3) + 'deg)';
        } else if (c.style.transform) {
          c.style.transform = '';
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })();
})()`;
// 气泡走紧凑排版：段间空行压成一个换行（2026-11-01 主人：一整行空的太松散）。
// 只影响显示，语音那边照旧用原文。
function compactBubble(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
function say(text, voice, ms) {
  if (!win || win.isDestroyed()) return;
  const t = compactBubble(text).slice(0, 300);
  win.webContents.executeJavaScript(`window.__petSay && window.__petSay(${JSON.stringify(t)}, ${Number(ms) || 6000})`).catch(() => {});
  if (voice) {
    try { spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', loadCfg().notifyVoice, '-Text', t], { windowsHide: true, stdio: 'ignore' }); } catch {}
  }
}
function petWait() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript('window.__petWait && window.__petWait()').catch(() => {});
}
// 阶段气泡（周期通信专用）：往上飘的小气泡，不动模型、不压说话气泡，单颗 2~4 秒
// 面板 / 托盘能关（config.tickBubble）；关掉后 /tick 只回 ok:true + off:true，不再画
let lastTick = null;
const tickBubbleOn = () => loadCfg().tickBubble !== false;
function syncTickBubble() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petTickSet && window.__petTickSet(${tickBubbleOn() ? 'true' : 'false'})`).catch(() => {});
}
function petTick(text, ms) {
  if (!win || win.isDestroyed()) return null;
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!t) return null;
  const dur = Math.max(2000, Math.min(4000, Number(ms) || 3000));
  lastTick = { text: t, ms: dur, at: new Date().toISOString() };
  if (!tickBubbleOn()) return { ...lastTick, off: true };
  try {
    win.webContents.executeJavaScript(`window.__petTick && window.__petTick(${JSON.stringify(t)}, ${dur})`).catch(() => {});
  } catch {}
  return lastTick;
}
function applyBubblePos(pos) {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petPos && window.__petPos(${JSON.stringify(pos)})`).catch(() => {});
}
// 音量只作用于页面内的 Web Audio（实时语音 + 预合成台词都走这条）
function syncVolume() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petSetVol && window.__petSetVol(${Number(voiceVolume) || 0})`).catch(() => {});
}
function setVolume(v) {
  const n = Math.max(0, Math.min(1, Number(v)));
  if (!Number.isFinite(n)) return voiceVolume;
  voiceVolume = n;
  saveCfg({ voiceVolume: n });
  panel?.webContents.send('manager:voice-changed', { voiceVolume: n });
  syncVolume();
  return n;
}
function sayActions(ms, emotion, env, gesture) {
  const dur = Math.min(20, Math.max(1, Number(ms) / 1000));
  const frames = [];
  if (Array.isArray(env) && env.length >= 2) {
    const n = Math.min(58, env.length);
    const span = Math.max(0.24, dur - 0.34);
    const step = span / (n - 1);
    for (let i = 0; i < n; i++) frames.push({ time: +(0.15 + i * step).toFixed(2), values: { ParamMouthOpenY: Math.max(0.05, Math.min(1, Number(env[i]) || 0)) } });
  } else {
    for (let t = 0.15, k = 0; t <= dur - 0.15 && frames.length < 58; t += 0.12, k++) frames.push({ time: +t.toFixed(2), values: { ParamMouthOpenY: k % 2 === 0 ? 0.95 : 0.1 } });
  }
  const actions = [{ kind: 'trajectory', at: 0, duration: dur, frames }];
  if (emotion && MOODS[emotion]) for (const [kind, opt] of MOODS[emotion]) actions.push(scaleMoodAction(kind, opt));
  // 手势和口型可以同帧下发（不同参数），这样「说话时手放胸前」不需要排队等半天
  if (gesture) actions.push({ kind: 'gesture', name: String(gesture), at: 0, duration: Math.max(1.4, Math.min(dur, 2.6)) });
  return actions;
}
// 从合成出来的 WAV 算音量包络（每窗 RMS → 0.05..0.95），给口型用
function wavEnvelope(file, n) {
  const buf = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  let pos = 12, bits = 16, dataOff = 0, dataSize = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') bits = buf.readUInt16LE(pos + 22);
    if (id === 'data') { dataOff = pos + 8; dataSize = size; break; }
    pos += 8 + size + (size % 2);
  }
  const step = bits / 8;
  const total = Math.floor(dataSize / step);
  const win = Math.max(1, Math.floor(total / n));
  const rms = [];
  for (let i = 0; i < n; i++) {
    let sum = 0, cnt = 0;
    for (let j = i * win; j < Math.min(total, (i + 1) * win); j++) {
      const v = bits === 16 ? buf.readInt16LE(dataOff + j * 2) / 32768 : buf[dataOff + j] / 128;
      sum += v * v; cnt++;
    }
    rms.push(Math.sqrt(sum / Math.max(1, cnt)));
  }
  const sm = rms.map((v, i) => (rms[i - 1] ?? v) * 0.25 + v * 0.5 + (rms[i + 1] ?? v) * 0.25);
  const mx = Math.max(...sm, 1e-4);
  return sm.map((v) => +(0.05 + Math.min(1, Math.pow(v / mx, 0.75)) * 0.9).toFixed(3));
}

// 实时链路：现场合成 → 包络口型 → 页面内 Web Audio 播放 + 气泡 + 口型同帧
// 旧实现用 SoundPlayer（启动偏 1~2s）且口型恒定开合，主人要的是真实效果，所以全换掉。
// 合成期间气泡停在省略号（/say 里先调 petWait），别先漏正文——这是说好的。
function prepareAndSay(text, emotion, gesture) {
  if (!voiceEnabled()) {   // 没配 TTS 就只出气泡，不要把 /say 变成报错
    say(text, false, Math.max(2500, Math.min(9000, text.length * 260)));
    return;
  }
  setVoicing(true, 30000);   // 合成中先锁定 voicing（带 30s 兜底防泄露）
  const t0 = Date.now();
  const child = spawn('node', [voiceScript()], { env: { ...process.env, SAY_TEXT: text, WHALE_PET_DATA: DATA }, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', async () => {
    const synthMs = Date.now() - t0;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(DATA, 'voice-job.json'), 'utf8').replace(/^\uFEFF/, ''));
      if (!info.job_id) throw new Error(info.error || 'prepare failed');
      const wav = path.join(loadCfg().voiceWavDir || '', info.job_id + '.wav');
      const dur = Math.min(20, Math.max(1, Number(info.duration) + 0.35));
      const ms = Math.round(dur * 1000);
      const n = Math.max(4, Math.min(58, Math.round(dur * 8)));
      let env = null;
      try { env = wavEnvelope(wav, n); } catch {}
      // 放进页面能取的目录，用 Web Audio 播（延迟 ~80ms，而不是 SoundPlayer 的 1~2s）
      // 注意：BASE 已经是 ...\tools\jingyu，所以这里**不能**再拼 '..'，否则会落到
      //      ...\tools\jingyu-live2d-agent-main\web\audio（页面取不到的错目录）→ 404 静音。
      const audioDir = path.join(BASE, 'web', 'audio');
      const audioUrl = '/audio/' + info.job_id + '.wav';
      let audioReady = false;
      try {
        fs.mkdirSync(audioDir, { recursive: true });
        fs.copyFileSync(wav, path.join(audioDir, info.job_id + '.wav'));
        audioReady = true;
      } catch (e) {
        plog("audio-copy-fail");
      }
      say(text, false, ms);
      if (audioReady) {
        if (win && !win.isDestroyed()) {
          try { win.webContents.executeJavaScript('window.__petPlay && window.__petPlay(' + JSON.stringify(audioUrl) + ')').catch(() => {}); } catch {}
        }
      } else {
        // 兜底：页面取不到文件时用系统播放器，慢一点但保证有声音
        try { spawn('powershell', ['-NoProfile', '-Command', `(New-Object System.Media.SoundPlayer '${wav}').PlaySync()`], { windowsHide: true, stdio: 'ignore' }); } catch {}
      }
      lastSay = { text, jobId: info.job_id, synthMs, dur: +dur.toFixed(2), mouth: env ? env.length : 0, at: Date.now() };
      // 保持 voicing 锁定直到音频真正播放完毕（dur * 1000 + 400ms 缓冲）
      setVoicing(true, ms + 400);
      await runPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(ms, emotion, env, gesture) }, true);
      plog("realtime say synth="+synthMs+"ms");
    } catch (e) {
      plog("prep-error");
      say(text, false, 6000);
      setVoicing(false);
      void runPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(6000, emotion) },false);
    }
  });
}
let dshWatchState = { sessions: [], selected: null, state: 'stopped' };
let commissionSelection = null, commissionWatchKey = '', watcherDraining = null;
function syncCommissionWatch(enabled = loadCfg().commissionsEnabled === true) {
  const child = watcherChild;
  if (!child?.connected) return;
  const scopes = enabled ? (commissionStore?.scopes() || []).map(row => ({
    id: row.id, revision: row.revision, sessionId: row.session_id, turn: row.turn_key,
    afterSeq: row.turn_key === null ? row.start_after : row.last_seq, afterAt: row.updated_at,
  })) : [];
  const key = JSON.stringify([enabled, scopes]);
  if (key === commissionWatchKey) return;
  commissionWatchKey = key;
  child.send({ type: 'commission-scopes', enabled, scopes }, error => {
    if (error && child === watcherChild && commissionWatchKey === key) commissionWatchKey = '';
  });
}

function observeCommissionEvents(message) {
  if (!commissionStore || loadCfg().commissionsEnabled !== true || !Array.isArray(message.events)) return;
  try {
    for (const event of message.events.slice(0, 2)) commissionStore.observe(message.id, message.revision, event);
    commissionChanged();
  } catch (error) { plog('委托事件未能处理：' + (error.code || error.name)); }
}

function publishDshWatch(snapshot) {
  const changedChoice = (dshWatchState.sessions.length === 1) !== (snapshot.sessions.length === 1);
  dshWatchState = snapshot;
  if (panel && !panel.isDestroyed()) panel.webContents.send('dsh-watch:state', {...snapshot,bridgeDelivery});
  if (changedChoice && loadCfg().commissionsEnabled) commissionChanged(true);
}

function selectedCommissionSource(cfg) {
  if (!watcherChild?.connected || !commissionSelection) return null;
  const id = commissionSelection.sessionId;
  const fixed = cfg.dshFollowMode === 'session' && cfg.dshFollowSession === id;
  const unique = dshWatchState.sessions.length === 1 && dshWatchState.sessions[0].id === id;
  return fixed || unique ? commissionSelection : null;
}

function dshCapabilitySnapshot(cfg) {
  if (!cfg.dshWatch) return { state: 'link-off' };
  if (!R.sessions) return { state: 'no-directory' };
  if (watcherDraining || dshWatchState.state === 'starting') return { state: 'starting' };
  if (!watcherChild?.connected) return { state: 'disconnected' };
  const scope = selectedCommissionSource(cfg);
  if (scope) return { state: scope.round ? 'active' : 'idle', scope };
  return { state: commissionSelection || (cfg.dshFollowMode !== 'session' && dshWatchState.sessions.length > 1) ? 'choose' : 'no-session' };
}

async function watcherAction(message) {
  if (!loadCfg().dshWatch || !autoMood) return 'off';
  if (message.action === 'release') { await dshStage.pause(); return 'applied'; }
  if (focusActive() || dshOutputBusy()) return 'busy';
  if (message.action === 'bubble') return petTick(message.text, message.ms) ? 'applied' : 'busy';
  if (message.action === 'plan' && Array.isArray(message.plan?.actions)) return dshStage.play(message.plan, message.replace === true);
  if (message.action === 'mood' && Object.hasOwn(MOODS, message.emotion)) {
    const plan = moodPlan(message.emotion, Math.max(0.15, Math.min(0.9, Number(message.intensity) || 0.6)));
    plan.title = '联动 · 心情';
    return dshStage.play(plan, true);
  }
  return 'invalid';
}

// Older releases launched this watcher as a detached Node child. Replace only
// that exact project watcher on upgrade, and never use the PID file alone.
function retireLegacyWatcher(pid, script) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return false;
  try { if (Number(fs.readFileSync(path.join(DATA, 'watch.pid'), 'utf8')) !== pid) return false; }
  catch { return false; }
  return new Promise(resolve => {
    const command = String.raw`
      $watch = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $env:WHALE_PET_LEGACY_WATCH_PID) -ErrorAction Stop
      $script = [regex]::Escape($env:WHALE_PET_LEGACY_WATCH_SCRIPT)
      $pattern = '^\s*(?:"[^"]+"|\S+)\s+"?' + $script + '"?(?:\s|$)'
      if ($watch.Name -ne 'node.exe' -or $watch.CommandLine -notmatch $pattern) { exit 3 }
      Stop-Process -Id $watch.ProcessId -ErrorAction Stop
      Wait-Process -Id $watch.ProcessId -Timeout 2 -ErrorAction SilentlyContinue
    `;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 5000,
      env: { ...process.env, WHALE_PET_LEGACY_WATCH_PID: String(pid), WHALE_PET_LEGACY_WATCH_SCRIPT: script } }, error => resolve(!error));
  });
}

function startWatcher(retryLegacy = true) {
  if (watcherChild) return;
  if (watcherDraining) {
    void watcherDraining.then(() => { if (!scheduleStopping && (autoMood || loadCfg().commissionsEnabled)) startWatcher(retryLegacy); });
    return;
  }
  const cfg = loadCfg();
  if (!cfg.dshWatch || !R.sessions) return;
  publishDshWatch({ sessions: [], selected: null, state: 'starting' });
  try {
    const script = path.join(__dirname, '..', 'integ', 'dsh-watch.mjs');
    let conflict = false;
    let handoff;
    const child = watcherChild = spawn(process.execPath, [script], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        DSH_SESSIONS_DIR: R.sessions,
        WHALE_PET_DATA: DATA,
        WHALE_PET_MOOD: (cfg.moodJson || '').trim(),
        WHALE_PET_DSH_MODE: cfg.dshFollowMode || 'recent',
        WHALE_PET_DSH_PROJECT: cfg.dshFollowProject || '',
        WHALE_PET_DSH_SESSION: cfg.dshFollowSession || '',
        WHALE_PET_DSH_EFFECTS: autoMood ? '1' : '0',
      },
    });
    child.on('message', message => {
      if (child !== watcherChild || !message) return;
      if (message.type === 'watch-conflict') {
        conflict = true;
        if (retryLegacy) handoff = Promise.resolve(retireLegacyWatcher(message.pid, script));
      }
      if (message.type === 'snapshot') publishDshWatch(message.snapshot);
      if (message.type === 'commission-selection') {
        const previousLabel = commissionSelection?.label;
        commissionSelection = message.selection;
        if (previousLabel !== commissionSelection?.label) commissionChanged(true);
      }
      if (message.type === 'commission-events') observeCommissionEvents(message);
      if (message.type !== 'request') return;
      void watcherAction(message).then(result => {
        if (child.connected) child.send({ id: message.id, result }, () => {});
      }).catch(() => { if (child.connected) child.send({ id: message.id, result: 'busy' }, () => {}); });
    });
    const exited = () => {
      if (child !== watcherChild) return;
      watcherChild = null;
      commissionSelection = null;
      commissionWatchKey = '';
      void dshStage.pause();
      publishDshWatch({ ...dshWatchState, selected: null, state: conflict ? 'conflict' : 'stopped' });
      commissionChanged(true);
      if (handoff) void handoff.then(replaced => { if (replaced && (autoMood || loadCfg().commissionsEnabled)) startWatcher(false); });
    };
    child.once('exit', exited);
    child.once('error', exited);
    syncCommissionWatch(cfg.commissionsEnabled === true);
  } catch { publishDshWatch({ sessions: [], selected: null, state: 'stopped' }); }
}
function stopWatcher() {
  const child = watcherChild;
  watcherChild = null;
  commissionSelection = null;
  commissionWatchKey = '';
  if (child?.connected) {
    watcherDraining = new Promise(resolve => {
      const done = () => { child.removeListener('exit', done); child.removeListener('error', done); watcherDraining = null; resolve(); };
      child.once('exit', done);
      child.once('error', done);
    });
    child.disconnect();
  }
  void dshStage.pause();
  publishDshWatch({ ...dshWatchState, selected: null, state: 'stopped' });
  commissionChanged(true);
}
async function ensureServerThenLoad() {
  runtimeDiag.stagePort = PORT;
  runtimeDiag.port = 'pending';
  if (!(await ping()) && runtimeDiag.port !== 'unexpected') {
    startServer();
    for (let i = 0; i < 40 && !(await ping()); i++) await sleep(500);
  }
  loadStage();
}

let loadAttempts = 0;
function loadStage() {
  if (!win || win.isDestroyed()) return;
  loadAttempts++;
  win.loadURL(stageUrl(loadCfg().fit)).catch(() => {
    if (loadAttempts < 60) setTimeout(loadStage, 1500);
  });
}

// ---- 贴窗口：启动时把自己摆到目标窗口旁边（默认找 DSH 那个浏览器窗口）----
// 窗口矩形靠 scripts/find-window.ps1 枚举顶层窗口拿到（纯 ASCII JSON，不碰编码）。
function findDockTarget(title) {
  return new Promise((resolve) => {
    const script = path.join(__dirname, '..', 'scripts', 'find-window.ps1');
    if (!fs.existsSync(script) || !title) return resolve(null);
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Title', title],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
          const j = JSON.parse(line);
          if (!j || j.ok === false || !Number.isFinite(j.w) || j.w < 100) return resolve(null);
          resolve(j);
        } catch { resolve(null); }
      });
  });
}

// 贴着目标窗口外侧放：right = 它的右边，left = 它的左边；垂直居中对齐
function dockRect(t, mode) {
  const [ww, wh] = win.getSize();
  const gap = Math.max(0, Math.min(80, Number(loadCfg().dockGap ?? 8)));
  let x = mode === 'left' ? t.x - ww - gap : t.x + t.w + gap;
  let y = t.y + Math.round((t.h - wh) / 2);
  const pt = { x: Math.max(t.x, Math.min(t.x + t.w, x + Math.round(ww / 2))), y: y + Math.round(wh / 2) };
  const d = screen.getDisplayNearestPoint(pt).workArea;
  x = Math.max(d.x - Math.round(ww * 0.25), Math.min(x, d.x + d.width - Math.round(ww * 0.75)));
  y = Math.max(d.y, Math.min(y, d.y + d.height - wh));
  return { x: Math.round(x), y: Math.round(y) };
}

// 返回 {ok, x, y, title?}；找不到窗口就保持原位（别把她甩到屏幕外）
async function applyDock(mode, opts = {}) {
  const m = mode === 'left' || mode === 'right' ? mode : 'none';
  if (opts.persist !== false) saveCfg({ dock: m });
  if (!win || win.isDestroyed() || m === 'none') return { ok: true, dock: m, moved: false };
  // 目标窗口名一定来自配置（或这次调用传的），代码里不写死任何人的窗口
  const title = String(opts.title || loadCfg().dockTitle || '').trim();
  if (!title) return { ok: false, dock: m, moved: false, error: '还没设 dockTitle：要贴哪个窗口，填它标题里的一段' };
  const t = await findDockTarget(title);
  if (!t) return { ok: false, dock: m, error: `没找到标题含「${title}」的窗口`, moved: false };
  stopDrag();
  const p = dockRect(t, m);
  win.setPosition(p.x, p.y);
  saveCfg({ x: p.x, y: p.y });
  return { ok: true, dock: m, moved: true, x: p.x, y: p.y, target: { x: t.x, y: t.y, w: t.w, h: t.h } };
}

function createWindow() {
  const cfg = loadCfg();
  const area = screen.getPrimaryDisplay().workArea;
  const width = cfg.width || 380, height = cfg.height || 680;
  const x = Number.isFinite(cfg.x) ? cfg.x : area.x + area.width - width - 40;
  const bottomGap = cfg.fit === 'full' ? 40 : 0;
  const y = Number.isFinite(cfg.y) ? cfg.y : area.y + area.height - height - bottomGap;
  smart = cfg.smart !== false; alwaysOnTop = cfg.onTop !== false;

  win = new BrowserWindow({
    x, y, width, height, show: false, transparent: true, frame: false, hasShadow: false,
    resizable: true, movable: true, minimizable: true, maximizable: false, skipTaskbar: true,
    alwaysOnTop: true, roundedCorners: false, backgroundColor: '#00000000',
    icon: assetPath('icon-256.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  if (!Number.isFinite(cfg.y) && cfg.fit !== 'full') {
    const bounds = win.getBounds();
    win.setBounds({ ...bounds, y: area.y + area.height - bounds.height - 1 });
  }
  win.setAlwaysOnTop(alwaysOnTop, 'screen-saver');
  const stageContents = win.webContents;
  let stageLoad = 0;
  let stageLoadAt = performance.now();
  stageContents.on('did-start-loading', () => {
    clearChatChoices();
    stageLoad++; stageLoadAt = performance.now(); runtimeDiag.stageReady = null;
  });
  stageContents.on('media-started-playing', () => {
    if (win?.webContents !== stageContents) return;
    playbackContents = stageContents;
    stageContents.send('pet:cursor', null);
    refreshVoiceCall();
  });
  const resumeTracking = () => {
    if (playbackContents !== stageContents) return;
    playbackContents = null;
    lastCursorKey = '';
    voiceCallAudioEnded();
  };
  stageContents.on('media-paused', resumeTracking);
  const stagePlaybackLost = () => {
    if (!win || win.isDestroyed() || win.webContents===stageContents) stageOwner.reset();
    if (drag?.contents === stageContents) stopDrag();
    stopVoiceCall();
    releaseDesktopReply(stageContents, true);
    proactiveStageReady = false;
    proactiveService?.interrupt('stage-lost');
    resumeTracking();
    const turn = companion.turn;
    if (turn?.contents === stageContents) endChatTurn(turn, 'stopped');
    if (performanceCoordinator.controls(stageContents)) performanceCoordinator.cancel();
  };
  stageContents.on('did-start-loading', stagePlaybackLost);
  stageContents.on('render-process-gone', stagePlaybackLost);
  stageContents.on('destroyed', stagePlaybackLost);
  win.webContents.on('did-finish-load', async () => {
    loadAttempts = 0;
    const load = stageLoad;
    stageContents.executeJavaScript(`new Promise(resolve => {
      const deadline = Date.now() + 25000;
      const check = () => {
        if (document.querySelector('#scene')?.dataset.runtime === 'ready') resolve(true);
        else if (Date.now() >= deadline) resolve(false);
        else setTimeout(check, 80);
      };
      check();
    })`).then(ready => {
      if (ready && stageLoad === load && win?.webContents === stageContents) runtimeDiag.stageReady = performance.now() - stageLoadAt;
    }).catch(() => {});
    stageContents.executeJavaScript([BUBBLE_JS, SPEECH_RENDERER_JS, DESKTOP_REPLY_JS, PRESENCE_RENDERER_JS, TAKE_HANDOFF_JS].join(';\n')).then(() => {
      applyBubblePos(loadCfg().bubblePos || 'bottom'); syncSway(); syncVolume(); syncTickBubble();
      syncPresence(stageContents, true);
    }).catch(() => {});
    // 第一次露脸前先贴到目标窗口旁边（设置里的 dock），找不到就还按上次的坐标站
    const dm = loadCfg().dock;
    if ((dm === 'left' || dm === 'right') && !win.isVisible()) {
      try { await applyDock(dm, { persist: false }); } catch {}
    }
    if (!win.isVisible()) win.show();
    // 页面刚加载时模型还没画出来，等它站稳再量剪影，这样第一次点击就不用现场扫
    setTimeout(() => { try { win.webContents.send('pet:zones-reset'); } catch {} }, 2500);
  });
  win.webContents.on('context-menu', () => popupTrayMenu());
  const petWindow = win;
  let boundsTimer = null;
  const saveBounds = () => {
    if (drag?.window === petWindow) return;
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (petWindow.isDestroyed() || drag?.window === petWindow) return;
      saveCfg(dragBounds(petWindow));
    }, 400);
  };
  win.on('moved', saveBounds);
  win.on('resized', saveBounds);
  win.on('blur', () => {
    stopDrag();
    releaseDesktopReply(stageContents, true);
  });
  win.on('minimize', () => { clearChatChoices(); stopDrag(); });
  const notifyVisibility = () => {
    if (!scheduleStopping && panel && !panel.isDestroyed()) panel.webContents.send('manager:pet-changed');
  };
  win.on('show', notifyVisibility);
  win.on('hide', () => {
    notifyVisibility();
    stopTouchPulse();
    if(companion.turn?.origin==='touch') endChatTurn(companion.turn,'stopped');
    clearChatChoices();
    stopDrag();
    stopVoiceCall();
    if (companion.turn?.origin === 'commission') endChatTurn(companion.turn, 'stopped');
    releaseDesktopReply(stageContents, true);
    proactiveService?.interrupt('pet-hidden');
    observation.cancelAutomatic();
  });
  win.on('closed', () => {
    clearChatChoices();
    stopDrag(); clearTimeout(boundsTimer); win = null;
    notifyVisibility();
    if (companion.turn?.origin === 'commission') endChatTurn(companion.turn, 'stopped');
  });
  ensureServerThenLoad();
}

function moveDrag(point) {
  const current = drag;
  const bounds = current.move(point);
  if (!bounds) return;
  current.bounds = bounds;
  current.window.setBounds(bounds);
}

function dragBounds(petWindow) {
  const native = petWindow.getBounds();
  const previous = dragSizes.get(petWindow);
  if (!previous || native.width !== previous.nativeWidth || native.height !== previous.nativeHeight) return native;
  return { ...native, width: previous.width, height: previous.height };
}

function stopDrag(flush = false) {
  if (!drag) return;
  const current = drag;
  const { window: petWindow, contents, startBounds } = current;
  clearInterval(current.timer);
  if (flush && !petWindow.isDestroyed()) moveDrag(screen.getCursorScreenPoint());
  if (drag !== current) return;
  drag = null;
  if (petWindow.isDestroyed() || contents.isDestroyed()) return;
  const point = screen.getCursorScreenPoint();
  const bounds = petWindow.getBounds();
  if (current.bounds) {
    const { width, height } = current.bounds;
    dragSizes.set(petWindow, { width, height, nativeWidth: bounds.width, nativeHeight: bounds.height });
    saveCfg({ ...bounds, width, height });
  }
  try {
    contents.send('pet:drag-finished', { x: point.x - bounds.x, y: point.y - bounds.y });
    if (startBounds.width !== bounds.width || startBounds.height !== bounds.height) contents.send('pet:zones-reset');
  } catch { /* The window may be reloading. */ }
}

function openDesktopReply() {
  if (!win || win.isDestroyed() || win.webContents.isLoading()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.webContents.executeJavaScript('window.__petOpenReply?.()').catch(() => {});
}

function releaseDesktopReply(contents, dismiss = false) {
  if (desktopReplyContents !== contents) return;
  desktopReplyContents = null;
  if (!win || win.isDestroyed() || win.webContents !== contents || contents.isDestroyed()) return;
  const point = screen.getCursorScreenPoint(), bounds = win.getBounds();
  win.setIgnoreMouseEvents(smart, { forward: true });
  try {
    if (dismiss) contents.send('pet:reply-dismiss');
    contents.send('pet:reply-input', false, { x: point.x - bounds.x, y: point.y - bounds.y });
  } catch { /* A reloading stage initializes its own hit testing. */ }
}

function fromPetStage(event) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    return url.origin === `http://127.0.0.1:${PORT}` && url.pathname === '/' && url.searchParams.get('stage') === '1';
  } catch { return false; }
}

ipcMain.handle('pet:reply-begin', event => {
  if (!fromPetStage(event) || !win.isVisible()) throw Error('桌宠窗口暂不可用。');
  desktopReplyContents = event.sender;
  if (companion.turn?.origin === 'commission') endChatTurn(companion.turn, 'stopped');
  stopDrag();
  win.setIgnoreMouseEvents(false);
  win.focus();
  event.sender.send('pet:reply-input', true);
  proactiveService?.activity();
  return { watching: observation.watching };
});
ipcMain.on('pet:reply-end', event => {
  if (fromPetStage(event)) releaseDesktopReply(event.sender);
});
ipcMain.handle('pet:reply-send', (event, mode, value) => {
  if (!fromPetStage(event) || desktopReplyContents !== event.sender) throw Error('请先打开桌面回复卡。');
  if (typeof value !== 'string' || !value.trim()) throw Error('请先输入一句话。');
  if (mode === 'chat') return sendUserText(value, true);
  if (mode === 'screen') return observation.watchAsk(value, { fromDesktop: true });
  throw Error('请选择聊天或问画面。');
});

ipcMain.on('pet:ignore', (event, ignore) => {
  if (!drag && win && !win.isDestroyed() && event.sender === win.webContents && desktopReplyContents !== event.sender) {
    win.setIgnoreMouseEvents(!!ignore, { forward: true });
  }
});
ipcMain.on('pet:drag-start', (event) => {
  if (!fromPetStage(event) || drag) return;
  if (!win.isVisible() || desktopReplyContents === event.sender) {
    event.sender.send('pet:drag-finished');
    return;
  }
  const startBounds = dragBounds(win);
  const identity = value => value;
  const coordinates = process.platform === 'win32' ? {
    pointToPixels: point => screen.dipToScreenPoint(point),
    rectToPixels: bounds => screen.dipToScreenRect(win, bounds),
    rectToDip: bounds => screen.screenToDipRect(null, bounds),
    scaleAt: bounds => screen.getDisplayMatching(bounds).scaleFactor,
  } : { pointToPixels: identity, rectToPixels: identity, rectToDip: identity, scaleAt: () => 1 };
  const move = createDragMotion(startBounds, screen.getCursorScreenPoint(), coordinates);
  const current = { window: win, contents: event.sender, startBounds, move, bounds: null };
  stopTouchPulse();
  if (companion.turn?.origin==='touch') endChatTurn(companion.turn,'stopped');
  drag = current;
  // Keep mouse capture stable until release; transparent pixels will be checked again then.
  win.setIgnoreMouseEvents(false);
  event.sender.send('pet:cursor', null);
  lastCursorKey = '';
  spinClear();
  if (drag === current) current.timer = setInterval(() => moveDrag(screen.getCursorScreenPoint()), 16);
});
ipcMain.on('pet:drag-end', (event, flush) => {
  if (drag?.contents === event.sender) stopDrag(flush === true);
});
ipcMain.on('pet:need-smart', (e) => {
  try {
    e.sender.send('pet:smart', smart);
    e.sender.send('pet:interactive', interactive);
  } catch {}
});

// ---- 指针追踪：主进程轮询全局鼠标，窗口穿透也照样能看 ----
// 归一化到桌宠窗口：x/y ∈ -1..1（右/上为正）；指针离开桌宠所在屏幕时送 null，模型自然回到待机
const CURSOR_MODES = { nearby: '桌宠附近', full: '全区域', off: '关闭' };
const CURSOR_MARGIN_MAX = 600; // 与 Electron 的窗口位置使用相同的逻辑像素
const CURSOR_MARGIN_STEP = 10;
let cursorNearbyMargin = CFG.DEFAULTS.cursorNearbyMargin;
let cursorMarginPreview = null;
let cursorMode = 'full', cursorTimer = null, lastCursorKey = '', lastCursorSentAt = 0;
let playbackContents = null;

function isCursorMargin(value) {
  return Number.isInteger(value) && value >= 0 && value <= CURSOR_MARGIN_MAX && value % CURSOR_MARGIN_STEP === 0;
}

function cursorState() {
  return { mode: cursorMode, track: cursorMode !== 'off', nearbyMargin: cursorMarginPreview ?? cursorNearbyMargin };
}

function setCursorMode(mode) {
  if (typeof mode !== 'string' || !Object.hasOwn(CURSOR_MODES, mode)) throw new Error('请选择有效的指针追踪模式');
  if (mode === cursorMode) return;
  saveCfg({ cursorMode: mode, cursorTrack: mode !== 'off' });
  cursorMode = mode;
  cursorMarginPreview = null;
  lastCursorKey = '';
  spinClear();
  if (mode === 'off' && win && !win.isDestroyed()) {
    try { win.webContents.send('pet:cursor', null); } catch {}
  }
  panel?.webContents.send('manager:cursor-mode', mode);
}

function cursorIsNearby(point, x, y, width, height) {
  const dx = Math.max(0, x - point.x, point.x - (x + width));
  const dy = Math.max(0, y - point.y, point.y - (y + height));
  return Math.hypot(dx, dy) <= (cursorMarginPreview ?? cursorNearbyMargin);
}

// 绕着她转圈 → 眩晕 → 嫌弃 → 黑脸生气 → 冷却（2026-11-01 主人点的玩法）
// 判据：以**头部**为圆心（不是模型中心：头在窗口约 22% 高处），指针到头的半径 > 55px 时累计有向转角。
// 2026-11-01 主人反馈「两圈太灵敏」→ 一节改成攒满 turnsPerStage 圈（默认 6，config.spinTurns 可调 2~20），
// 不再用「时间窗内凑够一圈」那种判法：手一停（gapMs）、离开调戏区、或明确反向就清零重来。
const SPIN = { gapMs: 700, minR: 55, headX: 0.503, headY: 0.22, zoneR: 0.27, stageGap: 900, turnsPerStage: 6 };
let spinHist = [], spinStage = 0, spinSuspendedUntil = 0, spinCooldownUntil = 0, spinLastStageAt = 0;
let spinAccum = 0, spinDir = 0, spinLastA = null, spinAccumAt = 0;
let spinTurns = SPIN.turnsPerStage;   // 一节要转几圈：启动时从 config.spinTurns 读（2~20）
const COOLDOWN_MS = 26000;

function exprPlan(name, secs, strength) {
  return { version: 1, title: 'pet · ' + name, intent: 'pet · ' + name, summary: 'pet · ' + name,
    actions: [{ kind: 'expression', name, strength: Number.isFinite(strength) ? strength : 1, layer: 'exclusive', at: 0.12, duration: secs }] };
}

// 第三节用的一套：黑脸 + 手放胸前（模型自带 hand_on_chest 手势）
function angerPlan() {
  return { version: 1, title: 'pet · 生气', intent: 'pet · 生气', summary: 'pet · 生气',
    actions: [
      { kind: 'expression', name: '黑脸', strength: 1, layer: 'exclusive', at: 0.12, duration: 5 },
      { kind: 'gesture', name: 'hand_on_chest', at: 0.3, duration: 4.6 },
    ] };
}

function pushPetPlan(plan, ms) {
  return stageOwner.play(plan,{user:true,hold:Math.max(1200,Number(ms)||3000),attempts:6,delay:280})
    .catch(()=>false);
}

function spinAdvance() {
  const now = Date.now();
  if (now < spinCooldownUntil || now - spinLastStageAt < SPIN.stageGap) return;
  spinLastStageAt = now; spinStage++; spinClear();
  if (spinStage === 1) {
    // 第一节：转晕了，眼睛成漩涡，暂时不理鼠标
    spinSuspendedUntil = now + 3600;
    pushPetPlan(exprPlan('圈圈眼', 3.2), 3800);
  } else if (spinStage === 2) {
    // 第二节：嫌弃（整身预设），被围着转已经开始不耐烦
    spinSuspendedUntil = now + 4000;
    sendMood('annoyed', 0.8).catch(() => {});
  } else {
    // 第三节：真生气了——黑脸 + 手放胸前，彻底不看鼠标，进冷却；冷却结束才恢复
    spinSuspendedUntil = now + COOLDOWN_MS;
    spinCooldownUntil = now + COOLDOWN_MS;
    pushPetPlan(angerPlan(), 6200);
  }
}

// 调戏区：以头部为圆心的圆（跟着窗口尺寸缩放）
function spinZone(ww, wh) {
  return {
    cx: Math.round(ww * SPIN.headX),
    cy: Math.round(wh * SPIN.headY),
    r: Math.max(120, Math.round(wh * SPIN.zoneR)),
  };
}
function inSpinZone(dx, dy, ww, wh) {
  return Math.hypot(dx, dy) <= spinZone(ww, wh).r;
}

function spinClear() { spinAccum = 0; spinDir = 0; spinLastA = null; spinHist = []; }

function spinDetect(p, wx, wy, ww, wh) {
  const now = Date.now();
  if (spinStage >= 3 && now >= spinCooldownUntil) { spinStage = 0; spinClear(); }
  if (now < spinCooldownUntil || now < spinSuspendedUntil) { spinClear(); return; }
  const z = spinZone(ww, wh);
  const dx = p.x - (wx + z.cx), dy = p.y - (wy + z.cy);   // 相对头部，不是窗口中心
  const dist = Math.hypot(dx, dy);
  if (dist < SPIN.minR || dist > z.r) { spinClear(); return; }   // 手离开调戏区：之前的都不算
  // 手停了：断档超过 gapMs 就作废，别让好几段零碎的转合成一节
  if (now - spinAccumAt > SPIN.gapMs) { spinAccum = 0; spinDir = 0; spinLastA = null; }
  const a = Math.atan2(dy, dx);
  spinHist.push({ t: now, a });
  if (spinHist.length > 240) spinHist.shift();   // 只留作调试回看
  if (spinLastA === null) { spinLastA = a; spinAccumAt = now; return; }
  let d = a - spinLastA;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  spinLastA = a;
  if (Math.abs(d) < 0.002) return;   // 抖动/停手不算转角，也不刷新断档计时
  spinAccumAt = now;
  const dir = d > 0 ? 1 : -1;
  if (spinDir === 0) { spinDir = dir; spinAccum = 0; }
  else if (dir !== spinDir && Math.abs(d) > 0.35) { spinDir = dir; spinAccum = 0; }   // 明确反手：重新数
  spinAccum += d;
  const need = Math.PI * 2 * spinTurns;
  if (Math.abs(spinAccum) >= need) spinAdvance();
}

function startCursorTrack() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (drag || !win || win.isDestroyed() || !win.isVisible() || cursorMode === 'off' || playbackContents === win.webContents || performanceCoordinator.controls(win.webContents)) return;
    const p = screen.getCursorScreenPoint();
    const [wx, wy] = win.getPosition();
    const [ww, wh] = win.getSize();
    const display = screen.getDisplayNearestPoint(p);
    const petDisplay = screen.getDisplayNearestPoint({ x: wx + Math.round(ww / 2), y: wy + Math.round(wh / 2) });
    let payload = null;
    if (display.id === petDisplay.id && (cursorMode === 'full' || cursorIsNearby(p, wx, wy, ww, wh))) {
      const cx = (p.x - wx) / Math.max(1, ww), cy = (p.y - wy) / Math.max(1, wh);
      let x = Math.max(-1, Math.min(1, cx * 2 - 1));
      let y = Math.max(-1, Math.min(1, 1 - cy * 2));
      if (Math.abs(x) < 0.04 && Math.abs(y) < 0.04) { x = 0; y = 0; }   // 死区，正中间不抖
      payload = { x: +x.toFixed(3), y: +y.toFixed(3), inside: cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1 };
      spinDetect(p, wx, wy, ww, wh);
      if (Date.now() < spinSuspendedUntil) payload = null;   // 生气/发晕期间不看鼠标
    } else spinClear();
    const key = payload ? `${payload.x},${payload.y}` : 'null';
    if (key !== lastCursorKey || Date.now() - lastCursorSentAt > 400) {
      lastCursorKey = key; lastCursorSentAt = Date.now();
      try { win.webContents.send('pet:cursor', payload); } catch {}
    }
  }, 33);
}

// ---- 尺寸面板 ----
ipcMain.handle('size:get', () => {
  const [w, h] = win && !win.isDestroyed() ? win.getSize() : [380, 680];
  return { w, h, min: SIZE_MIN, max: SIZE_MAX, aspect: w / Math.max(1, h) };
});

// ---- 配置面板：路径 / 端口 / 可选集成 ----
ipcMain.handle('cfg:get', () => ({ cfg: loadCfg(), resolved: R }));
ipcMain.handle('manager:dsh-watch', event => {
  if (event.sender !== panel?.webContents) throw Error('管理窗口不可用');
  return {...dshWatchState,bridgeDelivery};
});
ipcMain.handle('cfg:save', (event, patch, expected) => {
  if (event.sender !== panel?.webContents) throw Error('管理窗口不可用');
  const next = { ...(patch || {}) };
  if (expected) {
    const current = loadCfg();
    for (const [key, prior] of Object.entries(expected)) {
      const conflict = key==='asrModelDirs'
        ? Object.keys(prior).some(engine=>current[key]?.[engine]!==prior[engine] && current[key]?.[engine]!==next[key]?.[engine])
        : current[key]!==prior && current[key]!==next[key];
      if (conflict) throw Error('同一项已被其他窗口修改，请重新打开管理器核对后再保存');
    }
  }
  const dshKeys = ['dshWatch', 'dshSessionsDir', 'dshFollowMode', 'dshFollowProject', 'dshFollowSession', 'moodJson'];
  const previous = dshKeys.some(key => Object.hasOwn(next, key)) ? loadCfg() : null;
  const oldSessions = R.sessions;
  if ((next.ttsEngine === 'dashscope' || Object.hasOwn(next, 'dashscopeHost') || next.dashscopeKeyPlain)
      && !dashscope.validHost(next.dashscopeHost ?? loadCfg().dashscopeHost)) {
    throw Error('请在语音设置中填写自己的百炼业务空间域名，不含协议和路径');
  }
  // 面板只传明文 Key，落盘前换成 safeStorage 密文，日志里也不留明文
  if (typeof next.dashscopeKeyPlain === 'string') {
    const plain = next.dashscopeKeyPlain.trim();
    delete next.dashscopeKeyPlain;
    if (plain) {
      try { next.dashscopeKey = safeStorage.encryptString(plain).toString('base64'); }
      catch { throw Error('百炼 Key 加密失败，未保存本次更改'); }
    }
  }
  saveCfg(next);
  if (typeof next.voiceVolume === 'number') {
    voiceVolume = next.voiceVolume;
    syncVolume();
  }
  if (next.asrStreamingPreview === false) stopStream();
  if (next && typeof next.interactive === 'boolean') setInteractive(next.interactive, false);   // 存过了，只广播
  if (next && typeof next.bridge === 'boolean') setBridge(next.bridge, false);
  if (next && typeof next.tickBubble === 'boolean') syncTickBubble();
  // 帧率改了要重载舞台才生效（只重载页面，不动窗口）
  if (next && next.stageFps !== undefined) applyStageFps(next.stageFps);
  const r = refreshPaths();
  if (typeof next.autoMood === 'boolean' && next.autoMood !== autoMood) setAutoMood(next.autoMood, false);
  if (previous && dshKeys.some(key => Object.hasOwn(next, key) && next[key] !== previous[key])) {
    if (oldSessions !== r.sessions || next.dshWatch === false) {
      for (const scope of commissionStore?.scopes() || []) {
        commissionStore.observe(scope.id, scope.revision, { type: 'source-lost', sessionId: scope.session_id });
      }
    }
    if (watcherChild?.connected && oldSessions === r.sessions && !['dshWatch', 'moodJson'].some(key => Object.hasOwn(next, key) && next[key] !== previous[key])) {
      commissionSelection = null;
      const cfg = loadCfg();
      watcherChild.send({ type: 'follow-config', mode: cfg.dshFollowMode || 'recent', project: cfg.dshFollowProject || '', session: cfg.dshFollowSession || '' }, () => {});
      commissionChanged(true);
    } else {
      stopWatcher();
      if (autoMood || previous.commissionsEnabled) startWatcher();
    }
  }
  plog('config saved');
  return r;
});
ipcMain.handle('cfg:pick', async (_e, kind) => {
  const { dialog } = require('electron');
  const wantWav = kind === 'cosyVoiceRef';
  const wantFile = wantWav || kind === 'pythonPath';
  const res = await dialog.showOpenDialog(panel && !panel.isDestroyed() ? panel : undefined, {
    title: wantWav ? '选择参考录音' : wantFile ? '选择 Python 解释器' : '选择目录',
    properties: wantFile ? ['openFile'] : ['openDirectory'],
    filters: wantFile ? [wantWav ? { name: 'WAV', extensions: ['wav'] } : { name: 'Python', extensions: ['exe'] }] : undefined,
  });
  return res.canceled || !res.filePaths.length ? '' : res.filePaths[0];
});
let restarting = false;
function restartApp() {
  if (restarting) return;
  restarting = true;
  app.relaunch();
  app.quit();
}
ipcMain.handle('cfg:restart', restartApp);

const speechReadyFor = engine => engine === 'dashscope' ? dashscopeReady(true) : engine === 'cosyvoice3' ? cosyVoiceReady() : localSpeechReady();

async function readRuntimeDiagnostics() {
  const cfg = loadCfg();
  const selected = speechEngine(true);
  const contents = win && !win.isDestroyed() ? win.webContents : null;
  const ready = contents && !contents.isDestroyed() && !contents.isLoading() && contents.getURL().startsWith(`http://127.0.0.1:${PORT}/`) &&
    await Promise.race([
      contents.executeJavaScript("Boolean(window.__stageModel && document.querySelector('#scene')?.dataset.runtime === 'ready')").catch(() => false),
      wait(800, false, { ref: false }),
    ]);
  const features = app.getGPUFeatureStatus();
  const gl = features.webgl;
  const webgl = gl?.startsWith('enabled') ? 'hardware' : gl?.includes('software') ? 'software' : gl ? 'unavailable' : null;
  return diagnosticSnapshot({ version: app.getVersion(), files: stageFiles(REPO, MODEL),
    port: runtimeDiag.stagePort === PORT ? runtimeDiag.port : 'unchecked',
    runtime: { state: ready ? 'ready' : contents && !contents.isCrashed() ? 'loading' : 'unavailable', webgl },
    displays: screen.getAllDisplays().map(display => display.scaleFactor), commissions: commissionDiagnostics(cfg),
    session: companion.diagnostics(),
    asr: { engine: asrEngineName(), model: localAsrModelInstalled(), runtime: localAsrRuntimeInstalled(),
      vad: fs.existsSync(path.join(DATA, 'voice-model', 'silero_vad.onnx')), callActive: Boolean(voiceCall?.ready),
      preview: cfg.asrStreamingPreview === false ? 'off' : streamingAsrReady() ? 'installed' : 'missing', recent: runtimeDiag.asr },
    tts: { configured: cfg.ttsEngine, selected, enabled: cfg.chatSpeech !== false, muted: voiceVolume <= 0,
      ready: speechReadyFor(selected), cosyInstalled: cosyVoiceReady(), cosy: runtimeDiag.cosy?.port === cosyPort() ? runtimeDiag.cosy : null,
      sample: runtimeDiag.speech, test: runtimeDiag.test }, timing: runtimeDiag,
  });
}

let testingSpeech = false;
ipcMain.handle('manager:diagnostics', async (event, action) => {
  if (event.sender !== panel?.webContents || event.senderFrame !== panel.webContents.mainFrame) throw new Error('管理窗口不可用');
  if (action === 'port') await ping();
  else if (action === 'speech') {
    const cfg = loadCfg();
    const engine = speechEngine();
    if (cfg.chatSpeech === false || voiceVolume <= 0) return { note: '请先打开聊天语音播报并调高音量。', data: await readRuntimeDiagnostics() };
    if (!speechReadyFor(engine)) return { note: '当前没有可用的播报引擎，请先安装模型或检查语音设置。', data: await readRuntimeDiagnostics() };
    if (testingSpeech || companion.turn || voicing || voiceCall) return { note: '请在桌宠空闲、语音通话结束后再测试。', data: await readRuntimeDiagnostics() };
    testingSpeech = true;
    runtimeDiag.test = null;
    try {
      const signal = AbortSignal.timeout(45000);
      const said = await synthesizeSpeech('主人，语音测试完成。', 'neutral', 'natural', engine, signal, false, false, true);
      analyzeVoice(said.wav, said.playbackRate);
      // Older resident services may not send the backend header. This explicit test may query health.
      if (said.engine === 'cosyvoice3' && !said.reportedBackend) await cosyHealth();
    } catch {
      if (runtimeDiag.test) runtimeDiag.test.actual = null;
      return { note: '未能生成有效音频，请检查语音模型和回退状态。', data: await readRuntimeDiagnostics() };
    } finally { testingSpeech = false; }
  } else if (action !== 'read' && action !== 'copy') throw new Error('不支持的诊断操作');
  const data = await readRuntimeDiagnostics();
  if (action === 'copy') clipboard.writeText(JSON.stringify(data, null, 2));
  return { data };
});
ipcMain.on('size:preview', (_e, p) => { if (p) applySize(p.w, p.h, false); });
ipcMain.on('size:commit', (_e, p) => {
  if (!p) return;
  applySize(p.w, p.h, true);
});
ipcMain.on('size:close', () => { if (panel && !panel.isDestroyed()) panel.close(); });
// Ctrl + 滚轮：每档 40px（按高度），比例保持
ipcMain.on('pet:wheel-resize', (_e, dir) => {
  if (drag || !win || win.isDestroyed()) return;
  const [w, h] = win.getSize();
  const nh = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(h + (Number(dir) > 0 ? 40 : -40))));
  applySize(Math.round(nh * (w / Math.max(1, h))), nh, true);
});

function trayIcon() {
  const p = assetPath('icon-32.png');
  const img = nativeImage.createFromPath(p);
  // 加载不到只会得到空图、托盘一片空白，而且不报错，所以留一行日志方便排查
  if (img.isEmpty()) plog('tray icon EMPTY: ' + p);
  else plog('tray icon ok: ' + p + ' ' + JSON.stringify(img.getSize()));
  return img;
}

function popupTrayMenu() {
  if (!tray) return;
  tray.popUpContextMenu(buildMenu());
}

function shortcutFile() {
  if (runtime.startupLink) return runtime.startupLink;
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', '大肥鱼桌宠.lnk');
}
function autostartOn() { return fs.existsSync(shortcutFile()); }
function setAutostart(on) {
  if (on) {
    shell.writeShortcutLink(shortcutFile(), 'create', { target: process.execPath, args: app.isPackaged ? '' : `"${CFG.APP_ROOT}"`, cwd: CFG.APP_ROOT, icon: assetPath('icon-256.png'), description: '大肥鱼桌宠' });
  } else if (fs.existsSync(shortcutFile())) fs.unlinkSync(shortcutFile());
}

// 尺寸：滑杆按「高度」调，宽度跟着当前比例走；脚底为锚，往上长
const SIZE_MIN = 420, SIZE_MAX = 1400;
function applySize(w, h, save) {
  if (!win || win.isDestroyed()) return null;
  stopDrag();
  const W = Math.max(240, Math.min(1600, Math.round(Number(w) || 380)));
  const H = Math.max(360, Math.min(2000, Math.round(Number(h) || 680)));
  const [ox, oy] = win.getPosition();
  const [ow, oh] = win.getSize();
  const d = screen.getDisplayNearestPoint({ x: ox + Math.round(ow / 2), y: oy + Math.round(oh / 2) }).workArea;
  win.setSize(W, H);
  let nx = Math.round(ox + ow / 2 - W / 2);
  let ny = Math.round(oy + oh - H);
  nx = Math.min(Math.max(nx, d.x - Math.round(W * 0.3)), d.x + d.width - Math.round(W * 0.7));
  ny = Math.min(Math.max(ny, d.y), d.y + d.height - 80);
  win.setPosition(nx, ny);
  if (save) {
    saveCfg({ width: W, height: H });
    panel?.webContents.send('size:changed', { width: W, height: H });
  }
  // 剪影缓存在 preload 里，尺寸一变就得重扫，不然点哪儿都会跟着旧比例漂
  try { win.webContents.send('pet:zones-reset'); } catch {}
  return { width: W, height: H };
}
function setSize(w, h) { return applySize(w, h, true) || { width: w, height: h }; }

let chatHistory = [];
let chatMemory;
let usageStore;

function startMetrics(turn, input, start) {
  if (!turn.trace) {
    try { turn.usageId = usageStore?.startTurn(); } catch { /* diagnostics must not block chat */ }
  }
  runtimeDiag.reply = runtimeDiag.firstPlaying = null;
  runtimeDiag.trace = turn.trace = createTurn(input,start);
}

function usageFor(source,turn) {
  const report = entry => {
    try {
      if (!usageStore) return;
      const kind = entry.toolCount !== undefined ? 'web' : ['summary','classify','web'].includes(entry.phase) ? entry.phase : source;
      usageStore.record({ ...entry, source: kind, turnId:turn?.usageId });
      panel?.webContents.send('usage:changed');
    } catch (error) { plog('用量记录写入失败：' + (error.code || error.name)); }
  };
  report.begin = turn?.trace?.begin;
  return report;
}

ipcMain.handle('manager:usage', (event, action, value = {}) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  if (!usageStore) throw new Error('本机用量记录无法打开');
  const saved = loadCfg().chatConnection;
  let current;
  try { if (saved) current = chat.connection(saved); } catch {}
  if (action === 'summary') return usageStore.summarize(value.days, current);
  if (action === 'rate') {
    usageStore.setRate(value, current);
    return;
  }
  throw new Error('未知的用量操作');
});
let scheduleStore, reminderScheduler, scheduleTimer, eventReminderFlow, eventReview, eventReviewTimer;
let commissionStore, scheduleBriefFlow, habitFlow, scheduleStopping = false;
let commissionChanges = -1;
let commissionQuestion = null;
const focusActive = () => commissionStore?.focusActive() === true;
function focusChanged(state) {
  syncPresence();
  if (state === 'started') {
    proactiveService?.interrupt('focus-started');
    observation.cancelAutomatic();
    void dshStage.pause();
  }
}
let proactiveStore, proactiveService, proactiveTimer;
let proactiveLocked = false, proactiveSuspended = false, proactiveComposing = false, proactiveStageReady = false;
const proactiveStartedAt = Date.now();
let scheduleAlert = null, scheduleFocus = null;
const reminderNotifications = new Set();
let memoryAssist;

let chatChoice = null;

function refreshChoiceHitTest(contents) {
  if (desktopReplyContents || !win || win.isDestroyed() || win.webContents !== contents || contents.isDestroyed() || drag) return;
  const point = screen.getCursorScreenPoint(), bounds = win.getBounds();
  contents.send('pet:reply-input', false, { x: point.x - bounds.x, y: point.y - bounds.y });
}

function clearChatChoices() {
  const choice = chatChoice;
  if (!choice) return;
  chatChoice = null;
  clearTimeout(choice.timer);
  if (choice.contents.isDestroyed()) return;
  void choice.contents.executeJavaScript(`window.__petDismissChoices?.(${JSON.stringify(choice.token)})`)
    .then(() => refreshChoiceHitTest(choice.contents)).catch(() => {});
}

function showChatChoices(turn, choices, text) {
  if (!choices || companion.turn || companion.lastId !== turn.id || proactiveLocked || proactiveSuspended || !win?.isVisible() ||
      !choices.valid() || choices.expiresAt <= Date.now()) return;
  const contents = win.webContents, token = randomUUID();
  const timer = setTimeout(clearChatChoices, Math.min(120_000, choices.expiresAt - Date.now()));
  chatChoice = { token, contents, timer, choices };
  const payload = { token, text, labels: { accept: choices.accept.label, decline: choices.decline.label } };
  void contents.executeJavaScript(`window.__petShowChoices?.(${JSON.stringify(payload)})`).then(shown => {
    if (chatChoice?.token !== token) return;
    if (shown) refreshChoiceHitTest(contents);
    else clearChatChoices();
  }).catch(() => { if (chatChoice?.token === token) clearChatChoices(); });
}

ipcMain.handle('pet:chat-choice', (event, token, action) => {
  const offer = chatChoice;
  if (!fromPetStage(event) || !offer || event.sender !== offer.contents || token !== offer.token ||
      !['accept', 'decline'].includes(action) || companion.turn || !win.isVisible() || proactiveLocked || proactiveSuspended) return false;
  const { choices } = offer;
  if (choices.expiresAt <= Date.now() || !choices.valid()) { clearChatChoices(); return false; }
  const { label, command } = choices[action];
  clearChatChoices();
  if (choices.id === 'dshWatch') commissionQuestion = null;
  sendChatMessage(label, undefined, true, { id: choices.id, command });
  return true;
});
let chatState = { phase: 'idle' };
let chatRevision = 0;
const presenceSynced = new WeakMap();
let chatHistoryRevision = 0;
let voiceWindow;
let voiceKeyWatcher;
let voiceShortcutReady = false;
let voiceCall = null;
let voiceCallState = { active: false, phase: 'off', revision: 0 };
const expressionHistory = createExpressionHistory();
const life = createLife(runtime.lifeClock);
let lifeEventId = 0, lifeTimer;
function scheduleLife(enabled) {
  clearInterval(lifeTimer);
  if (enabled) lifeTimer = setInterval(() => syncPresence(), 10000).unref();
}
function lifeView(settings, text, habits, task = false) {
  if (settings.chatLife !== true) return null;
  if (!habits) {
    try { habits = chatMemory?.companionship(''); } catch { /* usable without memory */ }
  }
  return life.view({ habits, task, dnd: settings.proactiveDnd || proactiveLocked || proactiveSuspended,
    focus: focusActive(), listening: ['recording','transcribing'].includes(companion.turn?.phase),
    watching: observation.watching }, text);
}
function resetLife() {
  life.reset();
  if (companion.turn) companion.turn.life = null;
}
function lifeStatus() {
  const current = lifeView(loadCfg());
  if (!current) return null;
  const state = companion.turn?.life?.blocked && !current.blocked ? companion.turn.life : current;
  const { activity,energy,feeling,source,left,until } = state;
  return { activity,energy,feeling,source,left,until };
}
function turnDrive(turn) {
  return sensitive(turn.emotion,turn.tone) ? 0 : turn.life?.drive || 0;
}

async function readStageJob(job, signal) {
  const res = await fetch(`http://127.0.0.1:${job.port}/api/job?id=${encodeURIComponent(job.id)}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(1200)]),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return (await res.json()).status;
}
const performanceCoordinator = createPerformanceCoordinator({
  play: (plan, turn) => runPlan(plan, true, 900, turn),
  stop: stopChatPlan,
  read: readStageJob,
  release: stageOwner.release,
  changed: () => {
    lastCursorKey = '';
    const contents = win?.webContents;
    if (contents && !contents.isDestroyed() && performanceCoordinator.controls(contents)) contents.send('pet:cursor', null);
    else setTakeHandoff(contents);
    syncPresence(contents);
  },
});

function syncPresence(contents = win?.webContents, force = false) {
  if (!contents || contents.isDestroyed()) return;
  const settings = loadCfg();
  const state = lifeView(settings);
  if (state?.blocked && companion.turn?.life && !companion.turn.life.blocked) companion.turn.life = state;
  const owned = performanceCoordinator.controls(contents);
  const mode = presenceMode(settings.chatPresenceMotion === true, companion.turn, owned);
  const drive = state?.blocked ? 0 : Math.round((companion.turn?.life?.drive ?? state?.drive ?? 0)*20)/20;
  const pose = mode==='off' && !owned && !companion.turn && drive ? 'life' : mode;
  const key = pose + ':' + drive;
  if (!force && presenceSynced.get(contents) === key) return;
  presenceSynced.set(contents, key);
  contents.executeJavaScript(`window.__petPresenceSet?.(${JSON.stringify(pose)},${drive})`).catch(() => {});
}

function chatSnapshot() {
  return {
    ...chatState, active: !!companion.turn, turnId: companion.turn?.id, revision: chatRevision,
    history: chatHistory, historyRevision: chatHistoryRevision, pendingText: companion.turn?.pendingText, origin: companion.turn?.origin,
  };
}

function publishChat(state) {
  chatState = state;
  chatRevision++;
  syncPresence();
  refreshVoiceCall();
  panel?.webContents.send('chat:state', chatSnapshot());
}

function beginChatTurn(phase, origin = 'user') {
  if (origin!=='touch') stopTouchPulse();
  clearChatChoices();
  if (origin === 'user' || origin === 'voice-call') {
    if (observation.sharing) observation.cancelReply();
    else observation.revoke();
  }
  if (origin !== 'proactive') proactiveService?.interrupt('user-turn');
  if (phase==='recording' || origin==='user') companion.userInput();
  const turn = companion.begin(origin,phase==='recording');
  if (turn.voice) {
    // A transcript must never select a share that began after recording.
    turn.watchAtStart = observation.watchId;
    warmLocalAsr();
  }
  const settings = loadCfg();
  turn.previousMood = settings.chatAfterglow !== false ? performanceCoordinator.context() : null;
  if (origin === 'touch') turn.life = lifeView(settings);
  turn.cosyVoiceProsody = settings.cosyVoiceProsody === true;
  performanceCoordinator.begin(turn);
  turn.posture = settings.chatMotionVariation===false ? 0 : turn.motionSequence % 3;
  if (dshStage.active()) void dshStage.pause();
  setChatPhase(turn, phase);
  return turn;
}

function setChatPhase(turn, phase, details) {
  if (companion.turn !== turn) return;
  Object.assign(turn, { phase }, details);
  const { emotion, performance, speechNote, performanceNote, memoryNote } = turn;
  publishChat({ phase, emotion, performance, performanceNote,
    notice: [speechNote, memoryNote].filter(Boolean).join(' · '),
    note: [speechNote, performanceNote, memoryNote].filter(Boolean).join(' · ') });
}

function trackReply(turn,draft,prior) {
  turn.presentation=createDelivery(draft,{prior,save:(delta,state)=>savePresented(turn,delta,state)});
  return turn.delivery=turn.presentation.progress;
}
function savePresented(turn, {visible,start,added}, state) {
  const p = turn.delivery;
  if (!p || companion.turn !== turn) return;
  if (added) {
    if (turn.eventRefs?.length) try { chatMemory?.mentionEvents(turn.eventRefs,visible); }
    catch (error) { plog('事件提及记录失败 ' + (error.code || error.name)); }
    if (turn.recordExpression && loadCfg().chatExpressionHints !== false) expressionHistory.record(turn.id, start, added);
  }
  if (p.entry && p.entry.content !== visible) {
    p.entry.content = visible;
    chatHistoryRevision++;
    if (state === 'playing') publishChat({ ...chatState });
  }
  if (p.id) try {
    chatMemory.progress(p.id,p,state);
  } catch (error) {
    turn.memoryNote = '未能保存本轮播报进度';
    plog('播报进度写入失败 ' + (error.code || error.name));
  }
}

function commitChatReply(turn) {
  if (companion.turn !== turn || !turn.replyHistory) return;
  const { question, answer, sources, recalled, command, eventHandled, storedTurn, localOnly } = turn.replyHistory;
  if (!localOnly) try {
    const stored = storedTurn ?? chatMemory?.record(question, answer, sources, { voice: turn.voice, recalled, history: turn.contextHistory, delivery: turn.delivery, recalledEvents: turn.eventRefs, command, interlude:command && !eventHandled, eventHandled });
    if (turn.delivery) turn.delivery.id = stored;
    proactiveService?.refreshSources();
    if (!command && loadCfg().memoryEvents === false) proactiveService?.observe(question, stored);
  } catch (error) {
    plog('聊天存档写入失败：' + (error.code || error.name));
    turn.memoryNote = '这轮对话未能保存到本机';
  }
  const origin = localOnly ? 'desktop-local' : undefined;
  const entry = { role: 'assistant', content: answer, sources, origin };
  if (turn.delivery) {
    const p = turn.delivery;
    p.entry = entry;
    entry.deliveryId = p.id;
    entry.content = turn.presentation.visible;
  }
  const user = {role:'user', content:question, origin};
  if (!chatMemory) companion.remember(user,entry,command===false && !localOnly);
  chatHistory = [...chatHistory, user, entry].slice(-120);
  turn.replyHistory = undefined;
  turn.pendingText = undefined;
  chatHistoryRevision++;
  if (!localOnly) {
    panel?.webContents.send('memory:changed');
    memoryAssist?.schedule();
  }
}

function endChatTurn(turn, phase = 'idle', error) {
  if (companion.turn !== turn) return;
  if (callPending?.turn === turn) clearCallPending();
  if (streamTurn === turn) streamTurn = null;
  if (voiceCall && phase !== 'idle' && turn.origin === 'voice-call' && turn.phase === 'recording') {
    voiceCall.discarding = true;
  }
  turn.speechPreview?.controller.abort();
  if (turn.origin==='touch') stopTouchPulse();
  if (turn.reminderItem && turn.reminderVoice) {
    const state=phase==='stopped'?'interrupted':phase==='error'||turn.speechNote||turn.reminderFailed?'failed':
      turn.reminderEnded?'completed':turn.reminderStarted?'unknown':'unavailable';
    markReminder(turn.reminderItem,'voice',state);
  }
  if (turn.dshReceipt) {
    clearTimeout(turn.dshReceipt.timer);
    settleBridge(turn.dshReceipt,'skipped');
  }
  if (turn.commissionReceipt) {
    clearTimeout(turn.commissionExpiry);
    if (!turn.commissionShown) {
      const { id, expires_at } = turn.commissionReceipt;
      try { commissionStore?.skip(id, expires_at <= Date.now() ? 'expired' : phase === 'idle' ? 'not-shown' : phase); }
      catch (error) { plog('委托展示状态写入失败：' + (error.code || error.name)); }
    }
    commissionChanged();
  }
  if (turn.delivery && turn.replyHistory) commitChatReply(turn);
  turn.presentation?.close();
  if (turn.delivery) {
    if (turn.noResume || recentTurnsOf(loadCfg().memoryRecentTurns)===0) {
      try { chatMemory?.dismissResume(); } catch { turn.memoryNote='续读已关闭'; }
    }
    panel?.webContents.send('memory:changed');
  }
  if (turn.life) {
    life.finish(turn.life, {id:turn.lifeId ??= ++lifeEventId, emotion:turn.emotion, tone:turn.tone, touch:turn.origin==='touch',
      shown:turn.delivery ? turn.delivery.observed > 0 : !!turn.lifeShown,
      cancelled:phase!=='idle' || turn.controller.signal.aborted});
  }
  if (turn.trace) {
    const report = turn.trace.finish(phase==='idle'?'done':phase==='error'?'error':'cancelled');
    try {
      if (turn.usageId) usageStore?.finishTurn(turn.usageId,report);
      panel?.webContents.send('usage:changed');
    } catch (error) { plog('回合统计写入失败 ' + (error.code || error.name)); }
  }
  companion.finish(turn);
  if (turn.pendingText) chatHistoryRevision++;
  if (phase !== 'idle') {
    try { turn.cancelCapabilityProposal?.(); } catch (error) { plog('待确认日程清理失败：' + (error.code || error.name)); }
    if (turn.screenReply && phase === 'stopped') observation.cancelReply();
    performanceCoordinator.cancel();
    turn.controller.abort();
    voiceWindow?.destroy();
    turn.finishAudio?.();
    if (turn.contents && !turn.contents.isDestroyed()) {
      turn.contents.executeJavaScript(`window.__petStopChat?.(${turn.id})`).then(() => {
        if (turn.bargedAt != null) {
          runtimeDiag.stopAck = performance.now() - turn.bargedAt;
          plog(`通话插话 · 播放器停声确认=${Math.round(runtimeDiag.stopAck)}ms`);
        }
      }).catch(() => {});
    }
    if (error && turn.voice) say(error, false, 3500);
  } else {
    const plan = wantsAfterglow(turn) ? turn.takeTail ?? afterglowPlan(turn.emotion, turn.tone, turn.intensity) : null;
    performanceCoordinator.finish(turn, plan).catch(error => plog('情绪余韵未播放：' + error.message));
  }
  publishChat({ ...chatState, phase, notice: error || chatState.notice, note: error || chatState.note });
  if (!turn.screenReply && !isBackgroundReply(turn.origin)) memoryAssist?.schedule();
}

function voiceNotice(message) {
  say(message, false, 3500);
  panel?.webContents.send('voice:notice', message);
}

function localAsrModelDir() {
  const { asrEngine, asrModelDir } = loadCfg();
  return asrModelDir || (asrEngine === 'sensevoice' ? path.join(DATA, 'voice-model') : '');
}

function localAsrModelInstalled() {
  const dir = localAsrModelDir();
  return Boolean(dir) && (fs.existsSync(path.join(dir, 'model.int8.onnx')) || fs.existsSync(path.join(dir, 'model.onnx'))) &&
    fs.existsSync(path.join(dir, 'tokens.txt'));
}
const localAsrRuntimeInstalled = () => fs.existsSync(path.join(DATA, 'voice-runtime', 'sherpa_onnx'));
const localAsrReady = () => localAsrModelInstalled() && localAsrRuntimeInstalled();

function warmLocalAsr() {
  if (localAsrReady()) localAsr.prewarm().catch(() => {});
  // 流式通道也提前拉起：首次说话时 1.8 s 的模型加载会拖到用户已经说完之后。
  if (streamingAsrReady()) void ensureStreamingAsr()?.warm();
}

function publishVoiceCall(phase, error = '') {
  if (voiceCallState.phase === phase && (voiceCallState.error || '') === error) return;
  const active = Boolean(voiceCall);
  if (voiceCallState.active !== active) {
    updateTrayStatus(active);
  }
  voiceCallState = { active, phase, error, revision: voiceCallState.revision + 1 };
  panel?.webContents.send('voice-call:state', voiceCallState);
}

function updateVoiceBargeTarget(call, speaking) {
  const target = companion.turn;
  const ref = target?.playbackReference;
  const available = call.barge && call.echoCancellation && !call.takeover && !call.discarding && target &&
    ['user', 'voice-call', 'proactive'].includes(target.origin) &&
    (speaking ? !call.tail && !voicing && playbackContents === target.contents && ref?.startedAt != null
      : !ref && ['thinking', 'synthesizing'].includes(target.phase));
  const next = available ? target : null;
  const reference = available ? ref : null;
  if (next !== call.bargeTarget || reference !== call.bargeReference) {
    call.barge?.reset();
    call.bargeTarget = next;
    call.bargeReference = reference;
  }
  return next;
}

function refreshVoiceCall() {
  const call = voiceCall;
  if (!call?.ready) return;
  const speaking = Boolean(voicing || playbackContents || call.tail);
  if (!speaking) call.takeover = false;
  const own = companion.turn?.origin === 'voice-call';
  const recording = own && companion.turn.phase === 'recording';
  if (recording && speaking && !call.takeover) {
    // The unfinished buffer becomes invalid once any pet audio takes over.
    call.capture.setListening(false);
    endChatTurn(companion.turn, 'stopped');
    return;
  }
  // Keep receiving audio during a short gap and while the previous segment decodes.
  const probing = updateVoiceBargeTarget(call, speaking);
  const continuing = !companion.turn || recording || (own && companion.turn.phase === 'transcribing' && !companion.turn.voiceSubmitted);
  const listening = Boolean(probing) || (continuing && (!speaking || call.takeover));
  if (!listening) { call.discarding = false; call.inSpeech = false; }
  call.capture.setListening(listening);
  publishVoiceCall(recording ? 'recording' : call.discarding ? 'discarding' : probing ? 'waiting' : listening ? 'listening' : speaking ? 'paused' : 'waiting');
}

function voiceCallAudioEnded() {
  const call = voiceCall;
  if (!call) return;
  clearTimeout(call.tail);
  call.tail = setTimeout(() => {
    call.tail = null;
    if (voiceCall === call) refreshVoiceCall();
  }, 450);
  refreshVoiceCall();
}

function stopVoiceCall(error = '') {
  const call = voiceCall;
  if (!call) return;
  voiceCall = null;
  clearTimeout(call.tail);
  clearCallPending();
  call.capture?.close();
  if (companion.turn?.origin === 'voice-call') endChatTurn(companion.turn, 'stopped');
  publishVoiceCall(error ? 'error' : 'off', error);
}

function startVoiceCall() {
  if (voiceCall) return;
  if (!win?.isVisible() || win.webContents.isLoading()) throw Error('请先显示桌宠并等待舞台就绪。');
  if (!localAsrReady()) throw Error(`本地 ${asrLabel()} 尚未安装完成。`);
  if (!fs.existsSync(path.join(DATA, 'voice-model', 'silero_vad.onnx'))) throw Error('缺少本地语音检测模型，请将 silero_vad.onnx 放入 data/voice-model。');
  warmLocalAsr();
  proactiveService?.interrupt('voice-call');
  const call = voiceCall = { ready: false, capture: null, tail: null, inSpeech: false };
  if (isBackgroundReply(companion.turn?.origin)) endChatTurn(companion.turn, 'stopped');
  if (dshStage.active()) void dshStage.pause();
  // Keep opt-in local until microphone/room acceptance is complete.
  if (loadCfg().voiceCallBargeIn === true) call.barge = createVoiceBargeProbe();
  publishVoiceCall('starting');
  function current() { return voiceCall === call; }
  function takeTurn() {
    if (!current() || call.discarding || (!call.takeover && (voicing || playbackContents || call.tail))) return null;
    if (companion.turn) {
      if (companion.turn.origin !== 'voice-call') return null;
      if (companion.turn.phase === 'recording') return companion.turn;
      // 短停顿里又开口了：把上一段留在 pending 里，接着攒，别提前提交。
      if (companion.turn.phase === 'transcribing' && !companion.turn.voiceSubmitted) {
        if (callPending?.turn === companion.turn) clearTimeout(callPending.timer);
        setChatPhase(companion.turn, 'recording');
        return companion.turn;
      }
      return null;
    }
    const turn = beginChatTurn('recording', 'voice-call');
    showChatBubble(turn, '正在听，说完稍等一下', 3000);
    restartStream(turn);
    return turn;
  }
  function tryBarge() {
    const target = call.bargeTarget;
    if (!target || companion.turn !== target || !call.barge.ready()) return;
    call.takeover = true;
    target.bargedAt = performance.now();
    endChatTurn(target, 'stopped');
    if (takeTurn()) call.inSpeech = true;
  }
  try {
    call.capture = openVoiceCallCapture({
      python: PYTHON, log: plog,
      onReady({ echoCancellation }) {
        if (!current()) return;
        call.echoCancellation = echoCancellation;
        call.ready = true;
        refreshVoiceCall();
      },
      onSpeech() {
        if (call.bargeTarget) { call.barge.speech(); tryBarge(); return; }
        const turn = takeTurn();
        if (!turn) return;
        call.inSpeech = true;
        if (callPending?.turn === turn) clearTimeout(callPending.timer);
        else restartStream(turn);
      },
      onFrame(pcm) {
        if (call.bargeTarget) {
          call.barge.frame(audioRms(pcm), playbackFloor(call.bargeReference, performance.now(), voiceVolume));
          tryBarge();
        }
        if (current() && streamTurn) feedStream(pcm);
      },
      onSegment(audio,lastSpeechAt) {
        call.inSpeech = false;
        if (call.bargeTarget) { call.barge.reset(); return; }
        if (current() && call.discarding) {
          call.discarding = false;
          call.capture.setListening(false);
          refreshVoiceCall();
          return;
        }
        const turn = takeTurn();
        if (!turn) return;
        startMetrics(turn,'call',lastSpeechAt);
        turn.trace.begin('tail',lastSpeechAt)();
        turn.voiceDecodes = (turn.voiceDecodes || 0) + 1;
        setChatPhase(turn, 'transcribing');
        void finishVoiceInput(turn, audio, undefined, { merge: true }).finally(() => {
          turn.voiceDecodes--;
          armCallPending(turn);
        });
      },
      onError(error) {
        if (!current()) return;
        stopVoiceCall(error);
        voiceNotice(error);
      },
    });
  } catch {
    stopVoiceCall('语音通话未能启动，请重新试一次。');
    throw Error(voiceCallState.error);
  }
}

ipcMain.on('voice-call:capture', (event, type, value) => voiceCall?.capture?.handle(event.sender, type, value));
ipcMain.handle('manager:voice-call', (event, action) => {
  if (event.sender !== panel?.webContents) throw Error('管理窗口不可用');
  if (action === 'start') startVoiceCall();
  else if (action === 'stop') stopVoiceCall();
  else if (action !== 'get') throw Error('未知的语音通话操作');
  return voiceCallState;
});

function beginVoiceRecording(visual=false) {
  if (companion.turn) endChatTurn(companion.turn,'stopped');
  return beginChatTurn('recording', visual ? 'screen-voice' : 'user');
}

function startVoiceChat(visual = false) {
  if (voiceWindow) return;
  if (visual && !observation.watching) return voiceNotice('请先在「屏幕陪看」页开始陪看');
  if (visual && !canScreenReply(false)) return panel?.webContents.send('voice:notice', '请先等当前对话结束，或点击打断。');
  proactiveService?.noteUser();
  if (!localAsrReady()) return voiceNotice(`本地 ${asrLabel()} 尚未安装完成`);
  if (observation.sharing) observation.cancelReply();
  else observation.revoke();
  const turn = beginVoiceRecording(visual);
  const recorder = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'pet-voice', preload: path.join(__dirname, 'voice-preload.js'), backgroundThrottling: false },
  });
  voiceWindow = recorder;
  const recordingSession = recorder.webContents.session;
  recordingSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(!recorder.isDestroyed() && contents === recorder.webContents && permission === 'media' &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio');
  });
  recorder.on('closed', () => {
    if (voiceWindow === recorder) voiceWindow = null;
    watcher.kill();
    if (voiceKeyWatcher === watcher) voiceKeyWatcher = null;
    if (companion.turn === turn && turn.phase === 'recording') endChatTurn(turn, 'error', '录音已结束，请重新按住快捷键');
  });
  let released = false;
  const stopOnRelease = () => {
    released = true;
    turn.voiceReleasedAt = performance.now();
    if (companion.turn === turn && !visual) startMetrics(turn,'key',turn.voiceReleasedAt);
    if (!recorder.isDestroyed() && !recorder.webContents.isLoading()) recorder.webContents.send('voice:stop');
  };
  const watcher = voiceKeyWatcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, '..', 'scripts', 'wait-voice-release.ps1'), ...(visual ? ['-Visual'] : [])], { windowsHide: true, stdio: 'ignore' });
  voiceKeyWatcher.once('exit', code => {
    if (recorder.isDestroyed()) return;
    if (code === 0) stopOnRelease();
    else endChatTurn(turn, 'error', '无法检测快捷键松开，请检查 PowerShell 脚本权限');
  });
  voiceKeyWatcher.once('error', () => {
    endChatTurn(turn, 'error', '无法启动快捷键监听');
  });
  recorder.loadFile(path.join(__dirname, 'voice.html')).then(() => {
    if (!recorder.isDestroyed()) recorder.webContents.send(released ? 'voice:stop' : 'voice:start');
  }).catch(() => { if (!recorder.isDestroyed()) recorder.destroy(); });
}

ipcMain.on('voice:recording', event => {
  if (event.sender === voiceWindow?.webContents && companion.turn) {
    plog('语音输入：开始采集');
    showChatBubble(companion.turn, '正在听，松开快捷键发送', 5000);
    restartStream(companion.turn);
  }
});

// 采集失败时把真实原因（设备、权限、采样率）写进日志，别只留一句「无法使用麦克风」。
ipcMain.on('voice:debug', (event, message) => {
  if (event.sender === voiceWindow?.webContents) plog('语音输入失败：' + String(message).slice(0, 300));
});

// 按键录音的实时帧：只用来画暂定气泡，不参与提交。
ipcMain.on('voice:frame', (event, pcm) => {
  const turn = companion.turn;
  if (event.sender !== voiceWindow?.webContents || !turn || turn.phase !== 'recording') return;
  if (turn.origin === 'voice-call') return;
  if (streamTurn !== turn) restartStream(turn);
  feedStream(pcm);
});

// 取整段 PCM 的均方根，用来挡「全程静音」的误提交（整句识别对静音也会编出文字）。
function audioRms(audio) {
  const buffer = Buffer.isBuffer(audio) ? audio : Buffer.from(audio);
  const samples = Math.floor(buffer.byteLength / 4);
  if (!samples) return 0;
  let sum = 0;
  const stride = Math.max(1, Math.floor(samples / 8000));
  let count = 0;
  for (let i = 0; i < samples; i += stride) {
    const value = buffer.readFloatLE(i * 4);
    sum += value * value;
    count += 1;
  }
  return Math.sqrt(sum / Math.max(1, count));
}

async function finishVoiceInput(turn, audio, error, options = {}) {
  const merge = options.merge === true && turn.origin === 'voice-call';
  try {
    if (error) throw new Error(error);
    if (!(audio instanceof ArrayBuffer || Buffer.isBuffer(audio)) || audio.byteLength < 512 || audio.byteLength > 5_000_000 || audio.byteLength % 4) {
      throw new Error(turn.origin === 'voice-call' ? '没有收到完整语音，请再说一次' : '录音无效，请按住快捷键说话');
    }
    // 快捷键路径：不足 0.3 秒基本是误触或环境噪声，别让两个音节硬挤出一句回复。
    if (turn.origin !== 'voice-call' && audio.byteLength < 16000 * 4 * 0.3) {
      throw new Error('录音太短，请按住快捷键把话说完');
    }
    // 全程接近静音时不要让整句识别去猜（它会编出一句话）：按 RMS 先挡一次。
    // 参考：正常说话 rms≈0.13，麦克风底噪 rms≈0.005，取 0.02 当门槛。
    if (turn.origin !== 'voice-call') {
      const rms = audioRms(audio);
      plog(`语音输入电平：rms=${rms.toFixed(4)}`);
      if (rms < 0.02) throw new Error('没有听清，请按住快捷键再说一次');
    }
    showChatBubble(turn, '正在识别语音…', 5000);
    const started = performance.now();
    if (turn.voiceReleasedAt && turn.trace) turn.trace.begin('tail',turn.voiceReleasedAt)();
    const decoded = turn.trace?.begin('asr');
    const { text: transcript, hot, decodeMs } = await localAsr.transcribe(audio, turn.controller.signal)
      .then(result => { decoded?.(); return result; }, error => {
        decoded?.(turn.controller.signal.aborted ? 'cancelled' : error.name==='TimeoutError' ? 'timeout' : 'failed');
        throw error;
      });
    if (companion.turn !== turn) return;
    const releaseMs = turn.voiceReleasedAt == null ? null : started - turn.voiceReleasedAt;
    runtimeDiag.asr = { elapsedMs: performance.now() - started, decodeMs, releaseMs, hot };
    const captureMs = releaseMs == null ? '' : ` 松键后收尾=${Math.round(releaseMs)}ms`;
    const mode = turn.origin === 'voice-call' ? '通话' : turn.origin === 'screen-voice' ? '视觉快捷键' : '快捷键';
    plog(`${asrLabel()} ${mode} · ${hot ? '热' : '冷'} · 识别=${Math.round(performance.now() - started)}ms 解码=${decodeMs}ms${captureMs}`);
    if (merge) {
      if (!transcript) {
        // 这一段没解出字：把之前攒着的先交出去，别把整句吞了。
        if (callPending?.turn !== turn && !voiceCall?.inSpeech && turn.voiceDecodes <= 1) {
          throw new Error('没有识别到语音，请再试一次');
        }
        return;
      }
      queueCallSegment(turn, transcript);
      return;
    }
    if (!transcript) throw new Error('没有识别到语音，请再试一次');
    if (turn.origin !== 'screen-voice') return sendChatMessage(transcript, turn);
    await showChatBubble(turn, '识别到：' + transcript, 3500);
    turn.controller.signal.throwIfAborted();
    endChatTurn(turn);
    await observation.watchAsk(transcript);
  } catch (error) {
    if (callPending?.turn === turn) clearCallPending();
    if (companion.turn === turn) endChatTurn(turn, 'error', error.message);
    else if (turn.origin === 'screen-voice' && observation.watching && !turn.controller.signal.aborted) voiceNotice(error.message);
  }
}

// 通话里的短停顿：先把这一段攒住，等一下再说就拼起来；说完（带标点）只等 GAP，
// 明显没说完（逗号/顿号/半句）再多等一会儿，避免把一句话劈成两轮。
function queueCallSegment(turn, text) {
  const pending = callPending?.turn === turn ? callPending : (callPending = { turn, text: '', timer: null });
  pending.text = asrBubble.mergeSegment(pending.text, text);
  if (!voiceCall?.inSpeech) {
    setChatPhase(turn, 'transcribing');
    void showChatBubble(turn, asrBubble.bubbleText('partial', pending.text), 4000);
  }
}

function armCallPending(turn) {
  const pending = callPending;
  if (companion.turn !== turn || pending?.turn !== turn || voiceCall?.inSpeech || turn.voiceDecodes) return;
  clearTimeout(pending.timer);
  const complete = asrBubble.endsSentence(pending.text);
  const delay = complete ? asrBubble.GAP_MS : Math.max(asrBubble.GAP_MS, asrBubble.IDLE_MS);
  turn.endGap = turn.trace?.begin('gap');
  pending.branch = complete ? '句尾' : '长静默兜底';
  pending.timer = setTimeout(() => flushCallPending(turn), delay);
}

function flushCallPending(turn) {
  const pending = callPending;
  if (!pending || (turn && pending.turn !== turn)) return;
  callPending = null;
  clearTimeout(pending.timer);
  const target = pending.turn;
  const text = pending.text.trim();
  if (!text) return;
  if (companion.turn !== target || target.controller.signal.aborted) return;
  target.endGap?.();
  plog(`通话合并提交（${pending.branch || '句尾'}）`);
  if (streamTurn === target) streamTurn = null;
  try { void sendChatMessage(text, target); }
  catch (error) { endChatTurn(target, 'error', error.message); }
}

ipcMain.on('voice:result', (event, audio, error) => {
  const turn = companion.turn;
  if (!turn || event.sender !== voiceWindow?.webContents) return;
  plog(`语音输入：${audio ? (audio.byteLength / 64000).toFixed(2) + ' 秒音频' : '无音频'}${error ? ' · ' + error : ''}`);
  setChatPhase(turn, 'transcribing');
  voiceWindow.destroy();
  void finishVoiceInput(turn, audio, error);
});

ipcMain.on('pet:chat-shown', (event,id,token,length) => {
  const turn = companion.turn;
  if (!turn || turn.id!==id || event.sender!==turn.contents) return;
  turn.presentation?.receive(token,'shown',length);
});

ipcMain.on('pet:chat-audio-finished', (event, id, cue, ended) => {
  const turn = companion.settleClip(id, cue, event.sender, ended === true ? 'ended' : 'paused');
  if (!turn) return;
  if (turn.reminderItem) {
    turn.reminderEnded=ended===true;
    if (!turn.reminderEnded) turn.reminderFailed=true;
  }
  if (ended !== true) {
    endChatTurn(turn,'stopped');
    return;
  }
  turn.presentation?.receive(cue,'ended');
  turn.finishAudio?.();
});

ipcMain.handle('manager:chat', async (event, action, value) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  const settings = loadCfg();
  const saved = settings.chatConnection;
  if (action === 'get') {
    const { encryptedKey, ...config } = saved || {};
    return { presets: chat.presets, config, hasKey: !!encryptedKey, state: chatSnapshot(),
      persona: chat.personaText(settings.chatPersona), defaultPersona: chat.DEFAULT_PERSONA,
      personaMaxLength: chat.PERSONA_MAX_LENGTH,
      voiceShortcutReady };
  }
  if (action === 'stop') {
    proactiveService?.interrupt('user-stop');
    if (companion.turn && companion.turn.id === value) endChatTurn(companion.turn, 'stopped');
    return;
  }
  if (action === 'send') return sendUserText(value);
  if (companion.turn) throw new Error('语音或对话正在处理，请稍等');
  if (action === 'save-persona') {
    const persona = typeof value === 'string' ? value.trim() : null;
    if (persona === null || persona.length > chat.PERSONA_MAX_LENGTH) {
      throw new Error(`人设最多可填写 ${chat.PERSONA_MAX_LENGTH} 个字符`);
    }
    saveCfg({ chatPersona: persona === chat.DEFAULT_PERSONA ? '' : persona });
    return chat.personaText(persona);
  }
  if (action === 'clear') {
    clearChatChoices();
    observation.revoke();
    eventReminderFlow?.clear();
    scheduleBriefFlow?.clear();
    habitFlow?.clear();
    desktopOps.clear();
    commissionQuestion = null;
    scheduleFocus = null;
    proactiveService?.clear();
    resetLife();
    expressionHistory.clear();
    performanceCoordinator.cancel();
    chatMemory?.startConversation();
    companion.resetConversation();
    chatHistory = [];
    chatHistoryRevision++;
    publishChat({ phase: 'idle' });
    return;
  }
  if (action === 'save') {
    const config = chat.connection(value);
    proactiveService?.interrupt('connection-changed');
    const key = String(value.key || '').trim();
    if (key) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用');
      config.encryptedKey = safeStorage.encryptString(key).toString('base64');
    } else if (saved?.base === config.base && saved?.vendor === config.vendor && !value.clearKey) {
      config.encryptedKey = saved.encryptedKey;
    }
    saveCfg({ chatConnection: config });
    eventReminderFlow?.clear();
    eventReview?.interrupt();
    observation.revoke();
    observation.publish();
    return { hasKey: !!config.encryptedKey };
  }
  throw new Error('未知的聊天操作');
});

let visualVoiceShortcutReady = false;
let sharingScreen = false;
const visualVoiceShortcut = 'Control+Alt+Space';
const screenToggleShortcut = 'Control+Shift+X';
let screenToggleReady = false;
let lastToggleKey = -Infinity;

function updateTrayStatus(call = Boolean(voiceCall)) {
  if (!tray || tray.isDestroyed()) return;
  const active = [sharingScreen && '正在陪看', call && '语音通话已开启'].filter(Boolean);
  tray.setToolTip(active.length ? '大肥鱼 · ' + active.join(' · ') + '，右键可结束' : '桌宠 · 右键菜单');
}

function screenNotice(message) {
  if (proactiveLocked || proactiveSuspended) return;
  if (win && !win.isDestroyed() && win.isVisible() && !companion.turn && !voicing) return say(message, false, 4000);
  if (Notification.isSupported()) {
    try { new Notification({ title: '大肥鱼 · 屏幕共享', body: message, silent: true }).show(); }
    catch { /* Sharing state remains visible in the tray and manager. */ }
  }
}

function stopScreenShare() {
  if (!observation.sharing) return;
  observation.revoke();
  screenNotice('已结束画面共享。');
}

async function startScreenShare({ automatic }) {
  if (observation.sharing || proactiveLocked || proactiveSuspended) return;
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    proactiveService?.interrupt('watch-started');
    proactiveService?.noteUser();
    if (await observation.startDisplay(display.id, { automatic })) {
      const watch = observation.state().watch;
      if (watch) screenNotice(`正在共享${watch.title}，30 分钟。${watch.automatic ? '主动接话已开启。' : '提问时才发图。'}`);
    }
  } catch (error) {
    screenNotice(/^(?:请先|无法确定当前显示器|正在回复)/u.test(error.message) ? error.message : '无法共享当前屏幕，请在「屏幕陪看」页选择来源。');
  }
}

function syncScreenToggle(enabled) {
  if (!enabled) {
    if (screenToggleReady) globalShortcut.unregister(screenToggleShortcut);
    screenToggleReady = false;
    return;
  }
  if (screenToggleReady) return;
  lastToggleKey = -Infinity;
  screenToggleReady = globalShortcut.register(screenToggleShortcut, () => {
    // Ignore key auto-repeat while the combination is held down.
    const now = performance.now(), repeat = now - lastToggleKey < 600;
    lastToggleKey = now;
    if (repeat) return;
    if (observation.sharing) stopScreenShare();
    else void startScreenShare({ automatic: true });
  });
  if (!screenToggleReady) plog('屏幕共享快捷键 Ctrl + Shift + X 注册失败');
}

const observation = createScreenObservation({
  list: windowSources, capture: captureWindow, open: openCapture, budget: screenBudget(path.join(DATA, 'screen-usage.json')),
  canWatchReply: canScreenReply,
  prepareWatchReply: prepareScreenReply,
  settings() {
    const cfg = loadCfg(), connection = screenModel(cfg.chatConnection);
    return { enabled: cfg.screenEnabled === true, limit: cfg.screenDailyLimit,
      destination: cfg.chatConnection?.encryptedKey ? connection?.name : undefined };
  },
  changed(state) {
    const sharing = Boolean(state.watch);
    if (sharing !== sharingScreen) {
      sharingScreen = sharing;
      if (sharing) visualVoiceShortcutReady = globalShortcut.register(visualVoiceShortcut, () => startVoiceChat(true));
      else {
        if (visualVoiceShortcutReady) globalShortcut.unregister(visualVoiceShortcut);
        visualVoiceShortcutReady = false;
        if (companion.turn?.origin === 'screen-voice' || companion.turn?.screenReply) endChatTurn(companion.turn, 'stopped');
        // Only the user-visible thread holds manual screen exchanges.
        const keep = chatHistory.filter(message => message.origin !== 'screen-question');
        if (keep.length !== chatHistory.length) {
          chatHistory = keep;
          chatHistoryRevision++;
          publishChat(chatState);
        }
      }
      updateTrayStatus();
      if (!sharing && state.notice) screenNotice(state.notice);
      if (desktopReplyContents && !desktopReplyContents.isDestroyed()) {
        desktopReplyContents.send('pet:reply-watch', sharing);
      }
    }
    if (panel && !panel.isDestroyed() && !panel.webContents.isDestroyed()) {
      panel.webContents.send('screen:state', { ...state, visualVoiceShortcutReady, screenToggleReady });
    }
  },
});
const managerPageUrl = pathToFileURL(path.join(__dirname, 'panel.html')).href;

ipcMain.handle('manager:screen', async (event, action, value) => {
  if (event.sender !== panel?.webContents || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== managerPageUrl) {
    throw Error('管理窗口不可用');
  }
  if (action === 'get') return { ...observation.state(), visualVoiceShortcutReady, screenToggleReady };
  if (action === 'cancel' || action === 'selection') { observation.revoke(action === 'cancel'); return; }
  if (action === 'settings') {
    const { enabled, limit } = value || {};
    if (typeof enabled !== 'boolean' || !validLimit(limit)) throw Error('每日上限须为 1–50 次。');
    saveCfg({ screenEnabled: enabled, screenDailyLimit: limit });
    syncScreenToggle(enabled);
    if (!enabled) observation.revoke();
    observation.publish();
    return observation.state();
  }
  if (action === 'list') return observation.refresh(value);
  if (action === 'preview') return observation.preview(value);
  if (action === 'watch-start') {
    proactiveService?.interrupt('watch-started');
    proactiveService?.noteUser();
    return observation.watchStart(value?.id, value?.automatic, value?.minutes);
  }
  if (action === 'watch-ask') return observation.watchAsk(value);
  if (action === 'watch-composing') { observation.watchComposing(value); return; }
  if (action === 'watch-mode') return observation.watchMode(value);
  if (action === 'watch-view') return observation.watchView(value);
  if (action !== 'send') throw Error('未知的看图操作。');
  const launch = prepareScreenReply(false);
  launch(observation.consume(value?.id, value?.question));
});

function canScreenReply(automatic, owner) {
  if (owner) return !automatic && owner === companion.turn && !owner.controller.signal.aborted && owner.screenReply === true;
  if (!automatic) return !companion.turn || companion.turn.origin === 'proactive' || isBackgroundReply(companion.turn.origin) || companion.turn.screenAutomatic;
  return canAutomaticScreen();
}

function canAutomaticScreen(turn) {
  return !companionOutputBlock('screen-auto',false,turn);
}

function prepareScreenReply(automatic, owner) {
  if (!canScreenReply(automatic, owner)) throw Error('请先等当前对话结束，或点击打断。');
  const cfg = loadCfg(), connection = screenModel(cfg.chatConnection);
  if (!connection) throw Error('请先保存支持看图的 DeepSeek 连接。');
  const key = modelKey(cfg.chatConnection);
  return payload => launchScreenReply(payload, connection, key, cfg);
}

function launchScreenReply({ task, owner, image, question, watching, automatic, earlier, currentAt, context, events, reaction, change }, connection, key, cfg) {
  if (!owner && companion.turn) endChatTurn(companion.turn, 'stopped');
  const turn = owner || beginChatTurn('observing', 'screen');
  turn.screenReply = true;
  turn.screenChat = Boolean(owner);
  turn.screenAutomatic = automatic === true;
  if (!automatic && !owner) proactiveService?.noteUser();
  turn.contents = win?.webContents;
  const localEngine = ['cosyvoice3', 'kokoro'].includes(cfg.ttsEngine);
  const useCosy = cfg.ttsEngine === 'cosyvoice3' || (watching && !localEngine);
  turn.localSpeechEngine = useCosy && cosyVoiceReady() ? 'cosyvoice3' : 'kokoro';
  turn.silent = !watching && !localEngine;
  task.controller.signal.addEventListener('abort', () => {
    if (companion.turn === turn) endChatTurn(turn, 'stopped');
    else if (turn.contents && !turn.contents.isDestroyed()) {
      turn.contents.executeJavaScript(`window.__petStopChat?.(${turn.id})`).catch(() => {});
    }
  }, { once: true });
  void presentScreenReply(turn, task, connection, key, image, question, cfg.chatPersona, { watching, automatic, earlier, currentAt, context, events, reaction, change });
}

async function presentScreenReply(turn, task, connection, key, image, question, persona, { watching, automatic, earlier, currentAt, context, events, reaction, change }) {
  const signal = AbortSignal.any([task.controller.signal, turn.controller.signal]);
  let reply;
  const finishReading = turn.trace?.begin('main');
  try {
    const reading = readScreen(connection, key, image, question, { signal, fetcher: (...args) => net.fetch(...args),
      persona, automatic, earlier, currentAt, context, events, reaction, change, moods: Object.keys(MOODS),
      onUsage: usageFor(automatic ? 'screen-auto' : 'screen',turn) });
    image = question = earlier = context = events = undefined;
    reply = await reading;
    signal.throwIfAborted();
    finishReading?.();
    turn.trace?.elapsed('replyMs');
    await turn.screenTranscript;
    signal.throwIfAborted();
  } catch (error) {
    finishReading?.(signal.aborted ? 'cancelled' : 'failed');
    if (!signal.aborted && companion.turn === turn) {
      const message = /^(看图请求未成功|没有收到完整的看图回复)/u.test(error.message)
        ? error.message : '这次没能完成看图，请检查连接后' + (watching ? '再问。' : '重新预览。');
      observation.finish(task, message);
      // Preserve this transient error in the manager while releasing the dialogue turn.
      if (turn.screenChat) endChatTurn(turn, 'error', message);
      else endChatTurn(turn);
      if (task.fromDesktop) say(message, false, 4500);
    }
    return;
  }
  if (companion.turn !== turn || !observation.isCurrent(task)) return;
  const { text, emotion, tone, intensity } = reply;
  if (automatic && (!text || !canAutomaticScreen(turn) || !observation.acceptScene(task, reply.scene, emotion))) {
    observation.finish(task);
    endChatTurn(turn);
    return;
  }
  Object.assign(turn, { emotion, tone, intensity, allowTears: false });
  let entry, archiveId;
  if (automatic) turn.canDeliver=()=>{
    if (!observation.isCurrent(task)) return false;
    if (task.presented || canAutomaticScreen(turn)) return true;
    observation.finish(task);
    return false;
  };
  if (!automatic) turn.onDelivered=()=>{
    if (!observation.isCurrent(task)) return;
    turn.onDelivered=undefined;
    observation.deliver(task,text);
    if (turn.screenChat) {
      const origin = 'screen-question';
      chatHistory = [...chatHistory, {role:'user',content:task.watch.question,origin},
        {role:'assistant',content:text,origin}].slice(-120);
      turn.pendingText = undefined;
      chatHistoryRevision++;
      publishChat(chatState);
    }
  };
  else turn.presentation=createDelivery(text,{screen:true,save:({visible})=>{
    if (!observation.isCurrent(task)) return;
    if (!entry) {
      entry = { role: 'assistant', content: '', origin: 'screen-auto' };
      chatHistory = [...chatHistory, entry].slice(-120);
    }
    entry.content = visible;
    observation.deliver(task,entry.content);
    try {
      if (chatMemory) {
        archiveId = chatMemory.recordScreenComment(entry.content, archiveId);
        panel?.webContents.send('memory:changed');
      }
    } catch (error) {
      plog('陪看接话存档写入失败：' + (error.code || error.name));
      turn.memoryNote = '这条陪看接话未能完整保存到本机';
    }
    chatHistoryRevision++;
    setChatPhase(turn, turn.phase);
  }});
  try { await speakChatReply(turn, text); } catch { /* The manager can still show the reply if the stage failed. */ }
  if (signal.aborted || companion.turn !== turn) return;
  if (!automatic && turn.onDelivered) turn.onDelivered();
  observation.finish(task);
  endChatTurn(turn);
}

ipcMain.handle('manager:memory', async (event, action, value = {}) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  if (!chatMemory) throw new Error('本地记忆无法打开，请检查桌宠数据目录');
  const before = Number.isSafeInteger(value.before) && value.before > 0 ? value.before : undefined;
  if (action === 'facts') return chatMemory.facts(value.query, before);
  if (action === 'events') return chatMemory.events({ query: value.query, before, kind: value.kind,
    from: Number.isSafeInteger(value.from) ? value.from : undefined, to: Number.isSafeInteger(value.to) ? value.to : undefined });
  if (action === 'event-details') return chatMemory.eventDetails(value.id);
  if (action === 'archive') return chatMemory.archive(value.query, before);
  if (action === 'archive-references') return chatMemory.archiveReferences(value.id);
  if (action === 'profile') return chatMemory.profile();
  if (action === 'assist') return memoryAssist.status();
  if (action === 'recent-turns') {
    if (!Number.isInteger(value.limit) || value.limit < 0 || value.limit > MAX_RECENT_TURNS) {
      throw new Error(`对话上下文轮数须为 0–${MAX_RECENT_TURNS} 的整数`);
    }
    saveCfg({ memoryRecentTurns: value.limit });
    if (!value.limit) {
      if (companion.turn) companion.turn.noResume=true;
      chatMemory.dismissResume();
      companion.resetConversation();
      expressionHistory.clear();
      proactiveService?.clearContext();
    }
    return memoryAssist.status();
  }
  const switches = { auto: 'memoryAuto', 'idle-extract': 'memoryIdleExtract', vectors: 'memoryVectors', 'events-toggle': 'memoryEvents' };
  if (Object.hasOwn(switches, action)) {
    if (typeof value.enabled !== 'boolean') throw new Error('记忆开关状态无效');
    saveCfg({ [switches[action]]: value.enabled });
    memoryAssist.configChanged(action === 'events-toggle' ? 'events' : action);
    if (action === 'events-toggle') proactiveService?.refreshSources();
    return memoryAssist.status();
  }
  if (action === 'daily-limit') {
    if (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 100) {
      throw new Error('每日提炼上限须为 1–100 批的整数');
    }
    saveCfg({ memoryDailyLimit: value.limit });
    memoryAssist.configChanged(action);
    return memoryAssist.status();
  }
  if (action === 'install-vectors') {
    await memoryAssist.install();
    return memoryAssist.status();
  }
  if (companion.turn) throw new Error('请先结束当前对话，再修改记忆');
  if (action === 'profile-save') {
    const { changed, removed, ...profile } = chatMemory.saveProfile(value);
    if (changed) {
      proactiveService?.clearContext();
      for (const topic of removed) proactiveService?.drop(topic);
      proactiveService?.refreshSources();
      expressionHistory.clear();
      memoryAssist.schedule();
      panel?.webContents.send('memory:changed');
    }
    return profile;
  }
  if (['habit-adopt', 'habit-dismiss', 'habit-undo', 'habit-reset'].includes(action)) {
    const profile = chatMemory.changeHabit(action.slice('habit-'.length), value);
    if (chatMemory.companionship().quiet) proactiveService?.interrupt('companionship-quiet');
    proactiveService?.refreshSources();
    panel?.webContents.send('memory:changed');
    return profile;
  }
  if (action === 'edit-event' || action === 'forget-event') {
    const sourceTurns = chatMemory.eventDetails(value.id).sources.map(source => source.turn_id);
    const result = action === 'edit-event' ? chatMemory.editEvent(value) : chatMemory.forgetEvent(value.id);
    proactiveService?.clearContext();
    for (const id of sourceTurns) proactiveService?.forget(id);
    proactiveService?.refreshSources();
    expressionHistory.clear();
    panel?.webContents.send('memory:changed');
    memoryAssist.schedule();
    return result;
  }
  if (action === 'extract') {
    await memoryAssist.runExtraction(true);
    return memoryAssist.status();
  }
  if (action === 'save') {
    const fact = chatMemory.saveFact(value);
    proactiveService?.clearContext();
    expressionHistory.clear();
    memoryAssist.schedule();
    return fact;
  }
  if (action === 'forget') { const fact = chatMemory.forgetFact(value.id); proactiveService?.clearContext(); proactiveService?.drop(fact.topic); expressionHistory.clear(); return; }
  if (action === 'delete-turn') {
    proactiveService?.clearContext();
    proactiveService?.forget(value.id);
    expressionHistory.clear();
    chatMemory.deleteTurn(value.id);
    proactiveService?.refreshSources();
    chatHistory = chatMemory.current();
    chatHistoryRevision++;
    publishChat(chatState);
    return;
  }
  throw new Error('未知的记忆操作');
});

function reminderCurrent(item) {
  if (!item.lease_until) return true; // non-persistent preview
  try { return scheduleStore.currentOccurrence(item); }
  catch (error) { plog('日程核对失败 ' + error.name); return false; }
}
function discardOldReminders() {
  companion.withdraw(reminderCurrent,item=>markReminder(item,'voice','interrupted'));
  const current=companion.turn;
  if (current?.reminderItem && !reminderCurrent(current.reminderItem)) endChatTurn(current,'stopped');
}
function scheduleChanged() {
  discardOldReminders();
  companion.reviewAlerts(({id,dueAt})=>{
    const item=scheduleStore?.get(id);
    return !item || (item.status!=='cancelled' && (item.last_due_at===dueAt || item.due_at===dueAt));
  });
  scheduleBriefFlow?.clear();
  panel?.webContents.send('schedule:changed');
}

function commissionChanged(force = false) {
  const version = commissionStore?.changes() ?? -1;
  if (!force && commissionChanges === version) { if (!commissionWatchKey && watcherChild?.connected) syncCommissionWatch(); return; }
  commissionChanges = version;
  syncCommissionWatch();
  if (panel && !panel.isDestroyed()) panel.webContents.send('commissions:changed');
}

function commissionView(cfg = loadCfg()) {
  const enabled = cfg.commissionsEnabled === true;
  const selected = enabled ? selectedCommissionSource(cfg) : null;
  return {
    enabled, available: Boolean(commissionStore),
    dsh: !cfg.dshWatch || !R.sessions ? 'off' : !watcherChild?.connected ? 'unavailable'
      : selected ? 'ready' : commissionSelection ? 'choose' : 'waiting',
    selected: selected?.label || null,
    items: (commissionStore?.list() || []).map(row => ({
      id: row.id, number: row.number, revision: row.revision, kind: row.kind, target: row.target, state: row.state, reason: row.reason,
      followAt: row.follow_at, deadlineAt: row.deadline_at, sessionCode: row.session_id?.slice(-10), turn: row.turn_key, result: row.result,
      delivery: row.delivery, deliveryReason: row.delivery_reason, oldDelivery: row.delivery_revision !== row.revision,
    })),
  };
}

function commissionDiagnostics(cfg) {
  const rows = commissionStore?.list() || [];
  const enabled = cfg.commissionsEnabled === true;
  const waiting = rows.filter(row => ['waiting', 'claimed'].includes(row.delivery));
  const gate = enabled && waiting.length ? companionOutputBlock('commission', true) : null;
  return { enabled, waiting: waiting.length, sources: rows.filter(row => row.delivery || row.reason === 'source-lost').slice(0, 8).map(row => ({
    kind: row.kind, state: row.state, delivery: row.delivery,
    reason: row.delivery_reason || row.reason || (row.delivery === 'waiting' ? gate : null),
    waitMs: row.queued_at === null ? null : Math.max(0, (row.delivery === 'waiting' ? Date.now() : row.delivery_at) - row.queued_at),
  })) };
}

ipcMain.handle('manager:commissions', (event, action, value = {}) => {
  if (event.sender !== panel?.webContents || event.senderFrame !== panel.webContents.mainFrame) throw Error('管理窗口不可用');
  if (action === 'list') return commissionView();
  if (!commissionStore) throw Error('委托暂不可用，请检查桌宠数据目录。');
  if (action === 'enable' && typeof value.enabled === 'boolean') {
    saveCfg({ commissionsEnabled: value.enabled });
    if (value.enabled) startWatcher();
    else {
      commissionSelection = null;
      commissionQuestion = null;
      if (!autoMood) stopWatcher();
      if (companion.turn?.origin === 'commission' && companion.turn.commissionReceipt?.kind !== 'focus') endChatTurn(companion.turn, 'stopped');
    }
    commissionChanged(true);
    return commissionView();
  }
  if (!['pause', 'resume', 'cancel', 'complete', 'dismiss'].includes(action) || typeof value.id !== 'string' ||
      !Number.isSafeInteger(value.revision)) throw Error('无效的委托操作。');
  if (!commissionStore.change(value.id, value.revision, action)) throw Error('委托状态已有变化，请刷新后再试。');
  if (companion.turn?.commissionReceipt?.commission_id === value.id && !canContinueCommission(companion.turn)) endChatTurn(companion.turn, 'stopped');
  commissionChanged();
  return commissionView();
});

function rememberScheduleItem(item) {
  scheduleFocus = item ? { id: item.id, updatedAt: item.updated_at, expiresAt: Date.now() + 15 * 60_000 } : null;
}
function clearScheduleAlert(id, dueAt) {
  companion.resolveAlert({id,dueAt});
  if (scheduleAlert?.id === id && scheduleAlert.dueAt === dueAt) scheduleAlert = null;
}
function eventReviewAvailable() {
  const connection = loadCfg().chatConnection;
  return connection?.vendor === 'deepseek' && connection.webSearch === true && Boolean(connection.encryptedKey);
}

ipcMain.handle('manager:schedule', (event, action, value = {}) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  if (!scheduleStore) throw new Error('日程无法打开，请检查桌宠数据目录');
  if (action === 'list') {
    const items = scheduleStore.list(value.status);
    if (!value.status || value.status === 'pending') items.push(...scheduleStore.deliveredProposals());
    return { items: items.map(item => ({ ...item, output:scheduleStore.output(item.id), reviewSource: scheduleStore.reviewSource(item), review: scheduleStore.reviewStatus(item.id) })),
      alert: scheduleAlert, voiceEnabled: loadCfg().scheduleVoice !== false, reviewAvailable: eventReviewAvailable() };
  }
  if (action === 'voice') {
    if (typeof value.enabled !== 'boolean') throw new Error('语音播报设置无效');
    saveCfg({ scheduleVoice: value.enabled });
    if (!value.enabled && companion.turn?.origin === 'reminder' && companion.turn.reminderVoice) endChatTurn(companion.turn, 'stopped');
    scheduleChanged();
    return { voiceEnabled: value.enabled };
  }
  if (action === 'save') {
    const item = scheduleStore.save(value);
    if (value.id != null) eventReview?.interrupt(value.id);
    scheduleChanged();
    return item;
  }
  if (action === 'cancel') {
    scheduleStore.cancel(value.id);
    eventReview?.interrupt(value.id);
    scheduleChanged();
    return;
  }
  if (action === 'snooze') {
    const item = scheduleStore.snooze(value.id, value.dueAt, value.delayMs);
    clearScheduleAlert(value.id, value.dueAt);
    scheduleChanged();
    return item;
  }
  if (action === 'review') {
    if (!Number.isSafeInteger(value.id) || value.id < 1 || typeof value.enabled !== 'boolean') throw Error('复核设置无效');
    if (value.enabled && !eventReviewAvailable()) throw Error('请先在对话连接中开启 DeepSeek 联网搜索并保存 API Key。');
    const review = scheduleStore.setReview(value.id, value.enabled, value.expectedAt);
    if (!value.enabled) eventReview?.interrupt(value.id);
    scheduleChanged();
    return review;
  }
  if (action === 'review-decision') {
    if (!Number.isSafeInteger(value.id) || value.id < 1 || typeof value.accept !== 'boolean' || typeof value.revision !== 'string') throw Error('复核确认无效');
    const item = scheduleStore.decideReview(value.id, value.revision, value.accept);
    if (value.accept && scheduleAlert?.id === item.id) clearScheduleAlert(item.id, scheduleAlert.dueAt);
    scheduleChanged();
    return item;
  }
  if (action === 'review-source') {
    if (!Number.isSafeInteger(value.id) || value.id < 1) throw Error('提醒编号无效');
    const source = scheduleStore.reviewSource(scheduleStore.get(value.id));
    if (!source) throw Error('这条提醒没有可打开的公开来源');
    return shell.openExternal(source.url);
  }
  if (action === 'ack') { scheduleAlert = null; scheduleChanged(); return; }
  throw new Error('未知的日程操作');
});

function focusSchedule() {
  openManagerPage('pageSchedule');
}

function markReminder(item,channel,state) {
  if (!item || scheduleStopping) return;
  try {
    if (scheduleStore?.markOutput(item,channel,state) && panel && !panel.isDestroyed()) panel.webContents.send('schedule:changed');
  } catch(error) { plog('日程状态未能保存 '+error.name); }
}
function notifyScheduleDesktop(title, body, item) {
  const note=state=>markReminder(item,'notification',state);
  if (Notification.isSupported()) {
    const notification = new Notification({ title, body, icon: assetPath('icon-256.png') });
    reminderNotifications.add(notification);
    const fallback = setTimeout(()=>{note('unknown');focusSchedule();}, 2000);
    notification.once('show', () => {clearTimeout(fallback);note('shown');});
    notification.once('failed', () => { note('failed');clearTimeout(fallback); reminderNotifications.delete(notification); focusSchedule(); });
    notification.once('close', () => { note('unknown');clearTimeout(fallback); reminderNotifications.delete(notification); });
    notification.once('click', focusSchedule);
    try { notification.show(); }
    catch { note('failed');clearTimeout(fallback); reminderNotifications.delete(notification); focusSchedule(); }
  } else {note('unsupported');focusSchedule();}
}

function deliverReminder(item) {
  proactiveService?.interrupt('reminder-due');
  if (companion.turn?.screenAutomatic) observation.cancelAutomatic();
  if (isBackgroundReply(companion.turn?.origin)) endChatTurn(companion.turn, 'stopped');
  const late = Date.now() - item.due_at >= 60000;
  const review = item.event_json && scheduleStore.reviewStatus(item.id);
  const changed = review?.state === 'proposed' && review.candidate.dueAt > Date.now();
  const message = changed
    ? `主人，这是${item.title}的原提醒。公开来源显示开始时间可能改到${formatReminderTime(review.candidate.eventAt)}，等你在日程里确认。`
    : late ? `主人，${formatReminderTime(item.due_at)}的提醒补上啦。记得${item.title}。`
      : `主人，到提醒时间啦。记得${item.title}。`;
  if (item.lease_until && !scheduleStore.trigger(item)) return;
  scheduleAlert = { id: item.id, title: item.title, dueAt: item.due_at, message };
  companion.alert({id:item.id, dueAt:item.due_at});
  rememberScheduleItem(item);
  scheduleChanged();
  try { notifyScheduleDesktop('大肥鱼提醒你', changed ? message : item.title,item); }
  catch { markReminder(item,'notification','failed'); }
  companion.enqueue(item,message);
  flushReminderVoice();
  plog(`日程提醒已触发 id=${item.id}`);
}

// Capture only the facts this source needs. In particular, proactive.status()
// asks for its own environment, so it must never be called from that path.
function outputActivity(source, own, includeAfterglow=false) {
  const screen=source==='screen-auto', commission=source==='commission', proactive=source==='proactive';
  const occupied=Boolean(companion.turn && companion.turn!==own);
  const state={turn:occupied,listening:companion.listening,voicing:Boolean(voicing),playing:Boolean(playbackContents && playbackContents!==own?.contents)};
  if(source==='reminder')return state;
  const visible=Boolean(win && !win.isDestroyed() && win.isVisible());
  const stage=visible && !win.webContents.isLoading();
  return {...state,visible,stage,stagePage:commission && stage && win.webContents.getURL().includes('stage=1'),
    call:Boolean(voiceCall),card:Boolean(desktopReplyContents),typing:proactiveComposing,
    drag:Boolean(drag),interactive,choice:Boolean(chatChoice),pending:!own && stageOwner.pending,busy:!own && stageOwner.busy(),
    reminder:companion.reminderPending,glow:stage && includeAfterglow && performanceCoordinator.controls(win.webContents),
    locked:proactiveLocked,suspended:proactiveSuspended,quiet:(commission || screen) && loadCfg().proactiveDnd,
    focused:(screen || proactive || commission) && focusActive(),
    watching:(commission || proactive) && observation.watching,
    paused:screen && proactiveService?.status().paused,
    quietMemory:(screen || proactive) && chatMemory?.companionship().quiet,
    extracting:proactive && memoryAssist?.status().extracting};
}

function companionOutputBlock(source, includeAfterglow=false, own) {
  return admission(source,outputActivity(source,own,includeAfterglow),includeAfterglow);
}

function flushReminderVoice() {
  if (!companion.reminderPending || proactiveLocked || proactiveSuspended) return;
  const ready=companion.takeReminder(Boolean(companionOutputBlock('reminder')),reminderCurrent,
    item=>markReminder(item,'voice','interrupted'));
  if (!ready) return;
  const {text,item} = ready;
  const reminderVoice = loadCfg().scheduleVoice !== false && voiceVolume > 0;
  if (!reminderVoice) markReminder(item,'voice',voiceVolume>0?'off':'muted');
  if (!win?.isVisible() && !reminderVoice) return;
  const stageReady = win && !win.isDestroyed() && !win.webContents.isLoading() && win.webContents.getURL().includes('stage=1');
  if (!stageReady && !reminderVoice) return;
  const turn = beginChatTurn('synthesizing', 'reminder');
  Object.assign(turn, { emotion: 'greeting', tone: 'bright', reminderVoice, reminderItem:item, canDeliver:()=>reminderCurrent(item) });
  const speaking = stageReady ? speakChatReply(turn, text) : speakReminderWithoutStage(turn, text);
  void speaking.then(() => endChatTurn(turn), error => {
    if (turn.controller.signal.aborted) return;
    markReminder(item,'voice','failed');
    plog('日程语音播报失败：' + error.message);
    endChatTurn(turn, 'error', '语音提醒未能播放，请查看日程通知');
  });
}

function flushCommissionOutput() {
  if (!commissionStore) return;
  if (companion.turn?.commissionReceipt && !canContinueCommission(companion.turn)) {
    endChatTurn(companion.turn, 'stopped');
  }
  const includeCommissions = loadCfg().commissionsEnabled === true && !focusActive();
  const receipt = commissionStore.claim(() => !companionOutputBlock('commission', true), { includeCommissions });
  if (!receipt) return;
  const turn = beginChatTurn('synthesizing', 'commission');
  Object.assign(turn, { emotion: 'neutral', tone: receipt.kind === 'focus' ? 'soft' : 'natural',
    habitScene: receipt.kind === 'focus' ? 'focus' : undefined, commissionReceipt: receipt, silent: !receipt.allow_voice });
  turn.canDeliver=()=>canContinueCommission(turn) &&
    (turn.commissionShown || !companionOutputBlock('commission',false,turn));
  turn.commissionExpiry = setTimeout(() => {
    if (!turn.commissionShown) endChatTurn(turn, 'stopped');
  }, Math.max(0, receipt.expires_at - Date.now()));
  turn.onDelivered = () => {
    if (turn.commissionShown) return;
    try { turn.commissionShown = commissionStore?.shown(receipt.id); }
    catch (error) { plog('委托展示状态写入失败：' + (error.code || error.name)); }
    if (turn.commissionShown) clearTimeout(turn.commissionExpiry);
    else endChatTurn(turn, 'stopped');
    commissionChanged();
  };
  void speakChatReply(turn, receipt.text).then(() => endChatTurn(turn), () => endChatTurn(turn, 'error', '委托汇报未能显示'));
}

function canContinueCommission(turn) {
  const cfg = loadCfg();
  return (turn.commissionReceipt.kind === 'focus' || cfg.commissionsEnabled === true) && !focusActive() &&
    !proactiveLocked && !proactiveSuspended && !observation.watching && !cfg.proactiveDnd &&
    commissionStore?.playable(turn.commissionReceipt.id);
}

const tickScheduleOutput = createOutputScheduler({
  stopping: () => scheduleStopping,
  tick: () => reminderScheduler?.tick(),
  flush() {
    flushReminderVoice();
    flushCommissionOutput();
    commissionChanged();
  },
  failed: error => plog('委托调度检查失败：' + (error.code || error.name)),
});

// A due reminder can arrive before the Live2D stage has loaded or while it is unavailable.
async function speakReminderWithoutStage(turn, text) {
  const { signal } = turn.controller;
  const said = await synthesizeSpeech(text, turn.emotion, turn.tone, speechEngine(), signal, false, turn.cosyVoiceProsody);
  signal.throwIfAborted();
  const rate = said.playbackRate || 1;
  const timeout = Math.ceil(analyzeVoice(said.wav, rate).duration * 1000) + 5000;
  const player = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
  } });
  const close = () => { if (!player.isDestroyed()) player.destroy(); };
  signal.addEventListener('abort', close, { once: true });
  try {
    await player.loadURL('about:blank');
    signal.throwIfAborted();
    if (!turn.canDeliver()) { endChatTurn(turn,'stopped'); return; }
    const source = 'data:audio/wav;base64,' + said.wav.toString('base64');
    setChatPhase(turn, 'playing');
    await player.webContents.executeJavaScript(`new Promise((started, failed) => {
      window.finished = new Promise((resolve, reject) => {
      const audio = new Audio(${JSON.stringify(source)});
      audio.volume = ${voiceVolume};
      audio.playbackRate = ${rate};
      const fail = () => { clearTimeout(timer); reject(new Error('reminder audio failed')); };
      const timer = setTimeout(fail, ${timeout});
      audio.addEventListener('ended', () => { clearTimeout(timer); resolve(); }, { once: true });
      audio.addEventListener('error', fail, { once: true });
      audio.addEventListener('playing', () => started(true), {once:true});
      audio.play().catch(fail);
      });
      window.finished.catch(failed);
    })`);
    signal.throwIfAborted();
    turn.reminderStarted=true;
    markReminder(turn.reminderItem,'voice','playing');
    await player.webContents.executeJavaScript('window.finished');
    turn.reminderEnded=true;
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

function localSpeechReady() {
  return fs.existsSync(path.join(DATA, 'kokoro-multi-lang-v1_1', 'model.onnx'));
}

function synthesizeLocal(text, signal) {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, '..', 'scripts', 'synthesize-local.py');
    const worker = execFile(PYTHON, [script], { windowsHide: true, timeout: 30000, encoding: 'buffer', maxBuffer: 4_000_000, signal },
      (error, wav) => error ? reject(error) : resolve(wav));
    worker.stdin.on('error', () => {});
    worker.stdin.end(text, 'utf8');
  });
}

// —— CosyVoice 3 播报（可选引擎）：真正的推理在常驻服务 scripts/cosyvoice-server.mjs ——
// 模型加载一次约 12 秒、热合成约 3 秒/句；进程没了或超时就回落 Kokoro。
const COSY_DIR = runtime.cosyDirectory ?? path.join(DATA, 'cosyvoice-runtime');
let cosyChild = null, cosyStarting = null, cosyState = 'idle';

function cosyVoiceReady() {
  if (!fs.existsSync(path.join(COSY_DIR, 'node_modules', '@qvac', 'sdk'))) return false;
  const sets = path.join(COSY_DIR, 'models', 'sets');
  try {
    return fs.readdirSync(sets).some((set) => {
      let files = [];
      try { files = fs.readdirSync(path.join(sets, set)).map((f) => f.toLowerCase()); } catch {}
      return ['cosyvoice3-llm', 'cosyvoice3-flow', 'cosyvoice3-hift'].every((part) => files.some((f) => f.includes(part)));
    });
  } catch { return false; }
}

const cosyPort = () => Number(loadCfg().cosyVoicePort) || 61945;

function cosyRequest(route, body, timeoutMs = 2000, signal) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1', port: cosyPort(), path: route, method: body ? 'POST' : 'GET', timeout: timeoutMs, signal,
      headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), voiceKey:res.headers['x-cosy-voice'], backend: res.headers['x-cosy-backend'] }));
    });
    req.on('timeout', () => req.destroy(new Error('CosyVoice 连接超时')));
    req.on('error', reject);
    req.end(payload || undefined);
  });
}

async function cosyHealth() {
  const port = cosyPort();
  try {
    const res = await cosyRequest('/health', null, 900);
    const health = res.status === 200 ? JSON.parse(res.body.toString('utf8')) : null;
    if (cosyPort() === port) runtimeDiag.cosy = health?.ok === true ? { port, ready: health.ready,
      loadMs: health.modelLoadMs, gpuRequested: health.gpu, backend: cosyBackend(health.last) } : null;
    return health;
  } catch {
    if (cosyPort() === port) runtimeDiag.cosy = null;
    return null;
  }
}

function cosyLabel() {
  if (cosyStarting) return '加载中…';
  if (cosyChild) return cosyState === 'ready' ? '已就绪' : '启动中';
  return cosyState === 'idle' ? '未启动' : '已停止';
}

// 优先系统 node；没有就用 Electron 自带的 node（ELECTRON_RUN_AS_NODE），免得让人额外装 Node。
async function startCosyProcess(env) {
  const script = path.join(__dirname, '..', 'scripts', 'cosyvoice-server.mjs');
  const attempts = [
    { cmd: process.env.WHALE_PET_NODE || 'node', env },
    { cmd: process.execPath, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } },
  ];
  for (const attempt of attempts) {
    const child = spawn(attempt.cmd, [script], { windowsHide: true, stdio: 'ignore', env: attempt.env });
    const failed = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1500);
      child.once('error', (error) => { clearTimeout(timer); resolve(error); });
      child.once('exit', (code) => { clearTimeout(timer); resolve(new Error('退出码 ' + code)); });
    });
    if (!failed) return child;
    plog(`CosyVoice 启动失败（${attempt.cmd}）：${failed.message}`);
  }
  return null;
}

async function ensureCosy() {
  const up = await cosyHealth();
  if (up) { cosyState = up.ready ? 'ready' : 'loading'; return up; }
  if (!cosyStarting) {
    cosyState = 'loading';
    cosyStarting = (async () => {
      const cfg = loadCfg();
      const idleMin = Number(cfg.cosyVoiceIdleMin);
      const child = await startCosyProcess({
        ...process.env,
        COSY_PORT: String(cosyPort()),
        COSY_RUNTIME: COSY_DIR,
        COSY_PARENT_PID: String(process.pid),
        COSY_GPU: cfg.cosyVoiceGpu === false ? '0' : '1',
        // 0 = 永不卸载（预热后模型常驻）；不填按 20 分钟
        COSY_IDLE_MS: String(Number.isFinite(idleMin) ? Math.max(0, Math.round(idleMin * 60000)) : 20 * 60000),
      });
      if (!child) throw new Error('CosyVoice 服务起不来，看 data/cosyvoice-server.log');
      cosyChild = child;
      child.on('exit', () => { cosyChild = null; if (cosyState !== 'idle') cosyState = 'stopped'; });
      const deadline = Date.now() + 150000;
      while (Date.now() < deadline) {
        await sleep(500);
        const health = await cosyHealth();
        if (health) { cosyState = health.ready ? 'ready' : 'loading'; return health; }
        if (!cosyChild) throw new Error('CosyVoice 服务提前退出，见 data/cosyvoice-server.log');
      }
      throw new Error('CosyVoice 服务启动超时');
    })().finally(() => { cosyStarting = null; });
  }
  return cosyStarting;
}

async function synthesizeCosy(text, emotion, signal, privateReply = false) {
  const port = cosyPort();
  await ensureCosy();
  signal?.throwIfAborted();
  runtime.onSynthesis?.();
  const res = await cosyRequest('/tts', { text, emotion, privateReply }, 180000, signal);
  if (res.status !== 200) throw new Error('CosyVoice ' + res.status + '：' + res.body.toString('utf8').slice(0, 200));
  const backend = cosyBackend({ backendId: res.backend });
  if (backend && cosyPort() === port) {
    const known = runtimeDiag.cosy?.port === port ? runtimeDiag.cosy : null;
    runtimeDiag.cosy = { ...known, port, ready: true, backend };
  }
  return { wav: res.body, voiceKey:res.voiceKey, reportedBackend: Boolean(backend) };
}

// 启动即预热：把服务拉起来、模型加载进显存，第一次说话就不用再等十几秒
function cosyPrewarmWanted() {
  const cfg = loadCfg();
  if (cfg.cosyVoicePrewarm === true) return true;
  if (cfg.cosyVoicePrewarm === false) return false;
  return cfg.ttsEngine === 'cosyvoice3';   // 默认：选了本地引擎才自动预热
}

async function waitCosyReady(deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await cosyHealth();
    if (last?.ready) return last;
    if (!cosyChild && !last) throw new Error('CosyVoice 服务没起来，看 data/cosyvoice-server.log');
    await sleep(400);
  }
  return last;
}

let prewarming = null;
function prewarmCosy(reason = 'startup') {
  if (!cosyVoiceReady()) return Promise.resolve(null);
  if (!cosyPrewarmWanted()) return Promise.resolve(null);
  if (prewarming) return prewarming;
  const t0 = Date.now();
  prewarming = (async () => {
    await ensureCosy();
    const health = await waitCosyReady(180000);
    if (!health?.ready) throw new Error('模型没在超时内加载完');
    // 再合成一个极短的词，把第一次推理的那点额外开销也提前吃掉（结果直接丢掉）
    try { await cosyRequest('/tts', { text: '嗯', emotion: 'neutral' }, 60000); await cosyHealth(); } catch {}
    plog(`CosyVoice 预热完成（${reason}）：模型加载 ${health.modelLoadMs ?? '?'} ms，总用时 ${Date.now() - t0} ms`);
    return health;
  })().catch((error) => { plog('CosyVoice 预热失败：' + (error?.message || error)); return null; })
    .finally(() => { prewarming = null; });
  return prewarming;
}

// —— 百炼（MaaS）CosyVoice：不占本地 GPU，首包几百毫秒 ——
// Key 来源优先级：config.dashscopeKey（safeStorage 加密）> 环境变量 DASHSCOPE_API_KEY > data/dashscope.key
function dashscopeKey(quiet = false) {
  const cfg = loadCfg();
  if (cfg.dashscopeKey) {
    try {
      const plain = safeStorage.decryptString(Buffer.from(cfg.dashscopeKey, 'base64'));
      if (plain) return plain.trim();
    } catch (error) {
      if (!quiet) plog('百炼 Key 解密失败：' + error.message);
    }
  }
  if (process.env.DASHSCOPE_API_KEY) return process.env.DASHSCOPE_API_KEY.trim();
  try {
    const raw = fs.readFileSync(path.join(DATA, 'dashscope.key'), 'utf8').trim();
    if (raw) return raw;
  } catch {}
  return '';
}

function dashscopeReady(quiet = false) {
  return dashscope.validHost(loadCfg().dashscopeHost) && dashscope.wsAvailable() && !!dashscopeKey(quiet);
}

function dashscopeVoice(emotion) {
  const cfg = loadCfg();
  const byEmotion = cfg.dashscopeVoices && cfg.dashscopeVoices[emotion];
  return byEmotion || cfg.dashscopeVoice || dashscope.DEFAULT_VOICE;
}

let lastDash = null;

async function synthesizeDash(text, emotion, style, signal) {
  const cfg = loadCfg();
  const voice = dashscopeVoice(emotion);
  const model = cfg.dashscopeModel || dashscope.DEFAULT_MODEL;
  const canInstruct = /^cosyvoice-(?:v3-flash|v3\.5-(?:flash|plus))$/u.test(model) &&
    typeof voice === 'string' && voice.startsWith(model + '-');
  const result = await dashscope.synthesize({
    apiKey: dashscopeKey(),
    text,
    host: cfg.dashscopeHost || dashscope.DEFAULT_HOST,
    model,
    voice,
    rate: style.rate,
    pitch: style.pitch,
    instruction: canInstruct ? style.instruction : undefined,
    signal,
  });
  lastDash = { voice, model: cfg.dashscopeModel || dashscope.DEFAULT_MODEL, firstChunkMs: result.firstChunkMs, connectMs: result.connectMs, ms: result.ms };
  return dashscope.pcmToWav(result.pcm, result.sampleRate);
}

function speechEngine(quiet = false) {
  const cfg = loadCfg();
  if (cfg.ttsEngine === 'dashscope' && dashscopeReady(quiet)) return 'dashscope';
  if ((cfg.ttsEngine === 'dashscope' || cfg.ttsEngine === 'cosyvoice3') && cosyVoiceReady()) return 'cosyvoice3';
  return 'kokoro';
}

async function synthesizeSpeech(text, emotion, tone, engine, signal, privateReply = false, calibrated = false, diagnostic = false, state = null) {
  const started = performance.now();
  const reasons = [];
  const record = (result) => {
    if (!privateReply && !signal.aborted) runtimeDiag[diagnostic ? 'test' : 'speech'] = { requested: engine,
      actual: result?.engine, elapsedMs: performance.now() - started, firstChunkMs: result?.detail?.firstChunkMs, reasons };
    return result;
  };
  const style = TONE_STYLES[tone] ?? TONE_STYLES.natural;
  if (privateReply && engine === 'dashscope') throw Error('看图回复只支持本地播报');
  if (runtime.speech && !privateReply && !diagnostic) {
    return record(await runtime.speech.synthesize({text, emotion, tone, engine, signal}));
  }
  if (engine === 'dashscope') {
    try {
      const wav = await synthesizeDash(text, emotion, style, signal);
      return record({ wav, engine: 'dashscope', detail: lastDash });
    } catch (error) {
      signal.throwIfAborted();
      reasons.push('dashscope-failed');
      plog('百炼语音合成失败，回落 CosyVoice：' + error.message);
    }
  }
  if (engine === 'dashscope' || engine === 'cosyvoice3') {
    try {
      const profile = lifeVoice(cosyProsody(emotion, tone, calibrated),state,emotion,tone);
      const { wav, reportedBackend, voiceKey } = await synthesizeCosy(text, profile.conditioning, signal, privateReply);
      return record({ wav: addCosyPause(wav, profile), engine: 'cosyvoice3', playbackRate: profile.rate, reportedBackend, voiceKey });
    } catch (error) {
      signal.throwIfAborted();
      reasons.push('cosyvoice3-failed');
      if (!privateReply) plog('CosyVoice 合成失败，回落 Kokoro：' + error.message);
    }
  }
  try { return record({ wav: await synthesizeLocal(text, signal), engine: 'kokoro', playbackRate: style.rate }); }
  catch (error) { reasons.push('kokoro-failed'); record(null); throw error; }
}

function showChatBubble(turn, text, ms, reply = false, append = false) {
  if (turn.canDeliver && !canPresentReply(turn)) return Promise.resolve(false);
  if (companion.turn !== turn || !win || win.isDestroyed() || !win.isVisible()) return Promise.resolve(false);
  const contents = turn.contents = win.webContents;
  const token = reply && turn.presentation ? randomUUID() : null;
  if (token) turn.presentation.part(text,token,false);
  return contents.executeJavaScript(
    `Boolean(window.__petSay) && (window.__petSay(${JSON.stringify(text)}, ${ms}, true, ${turn.id}, ${append}, null, ${JSON.stringify(token)}), true)`
  ).catch(() => false);
}

const startChatAudio = observeSpeech('audioCall', 'playPromise', startPlayback);
async function startPlayback(turn, wav, ms, cue, bubble, playbackRate = 1, speech = null, voice = null) {
  if (turn.canDeliver && !canPresentReply(turn)) throw new Error('主动接话条件已变化');
  const { signal } = turn.controller;
  signal.throwIfAborted();
  const contents = turn.contents = win.webContents;
  const uri = 'data:audio/wav;base64,' + wav.toString('base64');
  turn.presentation?.part(bubble.text,cue,true);
  companion.openClip(turn, cue, contents);
  if (voiceCall?.barge && voice?.levels?.length) {
    turn.playbackReference = { startedAt: null, levels: voice.levels, step: voice.levelStep };
    refreshVoiceCall();
  }
  const played = turn.trace?.begin('playback');
  let timer;
  const done = new Promise(resolve => {
    turn.audioPending = true;
    turn.finishAudio = () => {
      clearTimeout(timer);
      turn.finishAudio = null;
      turn.audioPending = false;
      turn.playbackReference = null;
      if (turn.job) setChatPhase(turn, 'performing');
      resolve();
    };
    timer = setTimeout(()=>{
      if (!companion.settleClip(turn.id, cue, contents, 'timeout')) return;
      turn.trace?.count('timeouts');
      endChatTurn(turn,'stopped');
    }, ms + 4000);
  });
  try {
    const playing = await contents.executeJavaScript(
      `window.__petPlay?.(${JSON.stringify(uri)}, ${turn.id}, ${JSON.stringify(cue)}, ${JSON.stringify(bubble)}, ${playbackRate}, ${JSON.stringify(speech)})`
    );
    signal.throwIfAborted();
    if (!playing) throw new Error('audio playback failed');
    if (turn.reminderItem) {
      turn.reminderStarted=true;
      markReminder(turn.reminderItem,'voice','playing');
    }
    played?.();
    turn.trace?.elapsed('firstPlayingMs');
    turn.trace?.count('plays');
    turn.presentation?.receive(cue,'started');
    if (turn.diagnosticAt != null && !turn.diagnosticPlayed) {
      turn.diagnosticPlayed = true;
      runtimeDiag.firstPlaying = turn.trace.snapshot().firstPlayingMs;
    }
    if (turn.playbackReference) {
      turn.playbackReference.startedAt = performance.now();
      refreshVoiceCall();
    }
    return { done };
  } catch (error) {
    played?.('failed');
    if (companion.settleClip(turn.id, cue, contents, 'failed')) {
      turn.presentation?.failed(cue);
      turn.finishAudio?.();
    }
    throw error;
  }
}

async function preparePart(turn, text, engine, signal) {
  const started = Date.now();
  const ticket = turn.origin === 'touch' ? await touchTicket(turn, text, engine).catch(() => null) : null;
  if (ticket) {
    const hit = await touchCache.read(ticket);
    signal.throwIfAborted();
    if (hit) return { started, ...hit };
  }
  const said = await timedSynthesis(turn, text, turn.emotion, turn.tone, engine, signal);
  signal.throwIfAborted();
  const voice = analyzeVoice(said.wav, said.playbackRate);
  if (ticket && ticket.voiceKey === said.voiceKey) void touchCache.write(ticket, said, voice).catch(() => plog('点触缓存写入失败'));
  return { started, said, voice };
}

function reportPlaying(turn, part, { started, said, voice }, segmented) {
  const synthMs = Date.now() - started;
  const mouth = voice.mouth.reduce((sum, a) => sum + (a.frames?.length || 1), 0);
  if (!turn.screenReply) lastSay = { text: part.text, engine: said.engine, synthMs, dur: voice.duration, mouth,
    at: Date.now(), ...(segmented ? { segment: part.index } : {}) };
  const extra = said.engine === 'dashscope' && said.detail
    ? ` 首包=${said.detail.firstChunkMs}ms 连接=${said.detail.connectMs}ms 音色=${said.detail.voice}`
    : '';
  plog(`chat speech ${said.engine} ${synthMs} ms${extra}${segmented ? ' · 片段 ' + (part.index + 1) : ''}`);
}

async function timedSynthesis(turn, text, emotion, tone, engine, signal) {
  const end = turn.trace?.begin('synthesis');
  try {
    const result = await synthesizeSpeech(text,emotion,tone,engine,signal,turn.screenReply === true,turn.cosyVoiceProsody,false,turn.life);
    if (result.engine !== engine) turn.trace?.count('fallbacks');
    end?.();
    return result;
  } catch (error) {
    end?.(signal.aborted ? 'cancelled' : error.name==='TimeoutError' ? 'timeout' : 'failed');
    if (!signal.aborted) turn.trace?.count('fallbacks');
    throw error;
  }
}

function prepareChatSpeechPreview(turn, text, tags) {
  const settings = loadCfg();
  if (turn.speechPreview || settings.chatSpeechSegments === false || settings.chatSpeechIncremental === false ||
      settings.chatSpeech === false || turn.silent || voiceVolume <= 0 || !win?.isVisible()) return;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, turn.controller.signal]);
  const engine = speechEngine();
  turn.trace?.mark('preview','pending');
  const preview = turn.speechPreview = { text, tags, controller, engine };
  preview.promise = (async () => {
    // A narrow viewport may require a smaller page than this preview. Do not
    // synthesize a prefix which the final visual pagination cannot reuse.
    const pages = await win.webContents.executeJavaScript(`window.__petBubblePages?.(${JSON.stringify(text)})`);
    signal.throwIfAborted();
    if (pages?.length !== 1 || pages[0] !== text.trim()) return null;
    if (!await win.webContents.executeJavaScript('Boolean(window.__petSpeechReady?.())')) return null;
    const started = Date.now();
    const said = await timedSynthesis(turn,text,tags.emotion,tags.tone,engine,signal);
    signal.throwIfAborted();
    return { started, said, voice: analyzeVoice(said.wav, said.playbackRate) };
  })().catch(error => ({ error }));
}

function canPresentReply(turn) {
  if (turn.canDeliver && !turn.canDeliver()) {
    if (companion.turn===turn) endChatTurn(turn,'stopped');
    return false;
  }
  return win && !win.isDestroyed() && (win.isVisible() || turn.reminderVoice) &&
    (!turn.commissionReceipt || canContinueCommission(turn));
}

const playback = {
  available: canPresentReply, prepare: preparePart, plan: chatPerformance, perform: runChatPerformance,
  start: startChatAudio, playing: reportPlaying, show: showChatBubble, expressed: recordChatExpression,
  commit: commitChatReply, phase: setChatPhase, log: plog,
};

async function speakChatReply(turn, bubble, transcriptRead = Promise.resolve()) {
  const { signal } = turn.controller;
  if (!bubble || !canPresentReply(turn)) {
    if (turn.speechPreview) turn.trace?.mark('preview','disabled');
    commitChatReply(turn);
    setChatPhase(turn, 'idle');
    return;
  }
  const contents = turn.contents = win.webContents;
  const pages = await contents.executeJavaScript(
    `window.__petBubblePages?.(${JSON.stringify(bubble)})`
  ).catch(() => null) || splitChatText(bubble);
  signal.throwIfAborted();
  const engine = turn.localSpeechEngine || speechEngine();
  const ready = engine === 'dashscope' ? dashscopeReady() : engine === 'cosyvoice3' ? cosyVoiceReady() : localSpeechReady();
  const settings = loadCfg();
  const speech = ready && (turn.origin === 'reminder' ? turn.reminderVoice : settings.chatSpeech !== false) && voiceVolume > 0 && !turn.silent;
  const quick = engine==='cosyvoice3' && turn.trace?.snapshot().route==='direct' && settings.chatSpeechIncremental !== false;
  const segmented = Boolean(speech && settings.chatSpeechSegments !== false &&
    ([...bubble].length >= 64 || (quick && (turn.speechPreview || shortHead(bubble)))) &&
    await contents.executeJavaScript('Boolean(window.__petSpeechReady?.())').catch(() => false));
  return presentReply(turn, { text: bubble, pages, speech, segmented, quick, engine, transcript: transcriptRead }, playback);
}

function recordChatExpression(turn, text) {
  if (turn.delivery) return; // Ordinary replies use actual display and completion callbacks.
  if (companion.turn===turn && turn.life && text && !turn.controller.signal.aborted) turn.lifeShown = true;
  const deliveryIndex = turn.speechIndex ?? turn.pageIndex;
  if (companion.turn === turn && !turn.controller.signal.aborted && turn.eventRefs?.length) chatMemory?.mentionEvents(turn.eventRefs, text);
  if (companion.turn === turn && !turn.controller.signal.aborted && turn.onDelivered) {
    turn.deliveredPages ||= new Set();
    if (!turn.deliveredPages.has(deliveryIndex)) { turn.deliveredPages.add(deliveryIndex); turn.onDelivered(text); }
  }
  if (companion.turn === turn && !turn.controller.signal.aborted && turn.recordExpression && loadCfg().chatExpressionHints !== false) {
    expressionHistory.record(turn.id, deliveryIndex, text);
  }
}

async function showVoiceTranscript(turn, content) {
  const readMs = Math.min(2500, Math.max(900, [...content].length * 65));
  const shown = await showChatBubble(turn, '识别到：' + content, 3500);
  // The reply can replace the transcript after its brief reading window.
  if (shown) await wait(readMs, undefined, { signal: turn.controller.signal }).catch(() => {});
}

function modelKey(saved) {
  if (!saved) throw new Error('请先保存模型连接');
  const key = saved.encryptedKey ? safeStorage.decryptString(Buffer.from(saved.encryptedKey, 'base64')) : '';
  if (!key && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(saved.base).hostname)) {
    throw new Error('请先保存该服务的 API Key');
  }
  return key;
}

function visionCapabilityStatus() {
  const screen = observation.state();
  let vision = 'off';
  if (screen.enabled) {
    if (!screen.destination) vision = 'setup';
    else if (!screen.quota) vision = 'unavailable';
    else if (!screen.quota.manualRemaining) vision = 'limit';
    else if (screen.watch) vision = screen.watch.starting ? 'starting' : 'watching';
    else vision = 'ready';
  }
  return vision;
}

function proactiveCapabilityStatus() {
  const status = proactiveService?.status();
  if (!status) return 'unavailable';
  if (!status.enabled) return 'off';
  if (status.paused || status.dnd) return 'paused';
  return status.used >= status.dailyLimit ? 'limit' : 'on';
}

function audioCapabilityStatus(settings) {
  let audio = 'off';
  if (settings.chatSpeech !== false) {
    if (voiceVolume <= 0) audio = 'muted';
    else audio = speechEngine() !== 'kokoro' || localSpeechReady() ? 'ready' : 'setup';
  }
  return audio;
}

function capabilityServices(settings) {
  return { settings, schedule: scheduleStore, eventReminders: eventReminderFlow, memory: chatMemory, now: Date.now,
    desktopOps, dshStatus: () => dshCapabilitySnapshot(settings),
    focus: { store: commissionStore, now: runtime.commissionClock ?? Date.now, changed: focusChanged }, scheduleBrief: scheduleBriefFlow, habitFlow,
    commissions: { store: commissionStore, selected: () => selectedCommissionSource(settings),
      now: Date.now, allowVoice: true, changed: commissionChanged,
      takeQuestion() { const question = commissionQuestion; commissionQuestion = null; return question; },
      rememberQuestion(question) { commissionQuestion = { ...question, expiresAt: Date.now() + 120_000 }; },
    },
    proactiveStatus: proactiveCapabilityStatus, visionStatus: visionCapabilityStatus,
    audioStatus: () => audioCapabilityStatus(settings),
    voiceStatus: () => ({ voiceInput: localAsrReady(), voiceLabel: asrLabel(), voiceShortcut: voiceShortcutReady,
      voiceCall: fs.existsSync(path.join(DATA, 'voice-model', 'silero_vad.onnx')), voiceCallActive: Boolean(voiceCall?.ready) }),
    changeProactive: proactiveCommandReply, changed: scheduleChanged, log: plog,
    rememberReminder: rememberScheduleItem,
    reminderFocus: () => scheduleFocus?.expiresAt > Date.now() ? scheduleFocus : null,
    reminderAlert: () => companion.reminderTarget(),
    clearReminderAlert: clearScheduleAlert,
  };
}

function proactiveEnvironment(ownReply=false) {
  let idleSeconds = 0, systemUnavailable = false, connected = false, idleLocked = false;
  try { idleSeconds = powerMonitor.getSystemIdleTime(); idleLocked = powerMonitor.getSystemIdleState(600) === 'locked'; } catch { systemUnavailable = true; }
  try { modelKey(loadCfg().chatConnection); connected = true; } catch {}
  const activity=outputActivity('proactive',ownReply && companion.turn?.origin==='proactive' ? companion.turn : undefined);
  return { idleSeconds, systemUnavailable, connected, locked: activity.locked || idleLocked, suspended: activity.suspended,
    companionshipQuiet: activity.quietMemory,
    resting: ['夜间放松','轻柔'].includes(lifeView(loadCfg())?.energy),
    visible: activity.visible, ready: proactiveStageReady,
    ...proactiveActivity(activity), startedAt: proactiveStartedAt };
}

async function playProactiveReply(result, signal, delivered, canDeliver) {
  signal.throwIfAborted();
  if (companion.turn || !win?.isVisible()) return;
  const turn = beginChatTurn('synthesizing', 'proactive');
  turn.canDeliver=canDeliver;
  Object.assign(turn, result, { allowTears: false, recordExpression: true });
  let entry;
  turn.onDelivered = text => {
    delivered(text);
    if (!entry) { entry = { role: 'assistant', content: '', origin: 'proactive' }; chatHistory = [...chatHistory, entry].slice(-120); }
    entry.content += text;
    chatHistoryRevision++;
    publishChat({ ...chatState });
  };
  const abort = () => { if (companion.turn === turn) endChatTurn(turn, 'stopped'); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    await speakChatReply(turn, result.text);
    if (companion.turn === turn) endChatTurn(turn);
  } finally {
    signal.removeEventListener('abort', abort);
    if (companion.turn === turn) endChatTurn(turn, 'stopped');
  }
}

function proactiveCommandReply(command) {
  if (!proactiveService) throw new Error('主动陪伴无法打开，请检查桌宠数据目录');
  if (command.action === 'enable' || command.action === 'disable') {
    saveCfg({ proactiveEnabled: command.action === 'enable' });
    proactiveService.configure();
    if (command.action === 'enable') {
      proactiveService.resume();
      return '好，主人，主动陪伴开了。有合适的话题、也不打扰你的时候，我再找你聊。';
    }
    return '好，主人，主动陪伴关掉了。想聊的时候叫我就好。';
  }
  if (command.action==='pause' && command.untilTomorrow) {
    proactiveService.pauseToday();
    return '嗯，主人，今天我先不主动搭话，日程提醒照常。';
  }
  if (command.action === 'pause') { proactiveService.pause(-1); return '嗯，主人，你先忙。我先安静待着，日程提醒照常。'; }
  if (command.action === 'drop') { proactiveService.drop(command.query); return '知道啦，主人，这个话题先放下。'; }
  proactiveService.resume();
  return loadCfg().proactiveEnabled ? '好，主人，我在。合适的时候再接话。' : '暂停已解除，主动陪伴还是关闭的。要我主动找你，可以说“开启主动陪伴”。';
}

ipcMain.handle('manager:proactive', (event, action, value = {}) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  if (!proactiveService) throw new Error('主动陪伴无法打开，请检查桌宠数据目录');
  if (action === 'save') {
    const patch = {};
    for (const key of ['proactiveEnabled', 'proactiveDnd']) if (Object.hasOwn(value, key)) {
      if (typeof value[key] !== 'boolean') throw new Error('开关状态无效');
      patch[key] = value[key];
    }
    for (const [key, min, max] of [['proactiveDailyLimit', 0, 20], ['proactiveCooldownMin', 15, 240]]) if (Object.hasOwn(value, key)) {
      if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw new Error('主动陪伴数值超出范围');
      patch[key] = value[key];
    }
    saveCfg(patch);
    proactiveService.configure();
    if (patch.proactiveDnd) observation.cancelAutomatic();
    if (Object.hasOwn(patch,'proactiveDnd')) syncPresence();
  } else if (action === 'pause') {
    proactiveService.pause(60);
    observation.cancelAutomatic();
  } else if (action === 'resume') proactiveService.resume();
  else if (action === 'clear') proactiveService.clear();
  else if (action !== 'get') throw new Error('未知的主动陪伴操作');
  return proactiveService.status();
});

ipcMain.on('manager:proactive-activity', (event, composing) => {
  if (event.sender !== panel?.webContents || typeof composing !== 'boolean') return;
  proactiveComposing = composing;
  if (composing && companion.turn?.origin === 'commission') endChatTurn(companion.turn, 'stopped');
  if (composing) proactiveService?.activity();
});

function sendUserText(value, fromDesktop = false) {
  if (typeof value!=='string' || !value.trim() || value.trim().length>2000) throw Error('请输入 1–2000 个字符');
  if (['proactive', 'screen', 'reminder'].includes(companion.turn?.origin) || isBackgroundReply(companion.turn?.origin)) endChatTurn(companion.turn, 'stopped');
  if (companion.turn) throw Error('语音或对话正在处理，请稍等。');
  return sendChatMessage(value, undefined, fromDesktop);
}

const isToolTableRequest = route => route?.id === 'overview' && route.command.action === 'table';

function askFromChat(content, voiceTurn, fromDesktop, submitted) {
  const turn = voiceTurn || beginChatTurn('observing');
  turn.screenReply = true;
  if (!turn.trace) startMetrics(turn, turn.origin === 'voice-call' ? 'call' : voiceTurn ? 'key' : 'text', submitted);
  turn.trace.mark('route', 'screen');
  turn.pendingText = content;
  chatHistoryRevision++;
  setChatPhase(turn, 'observing');
  proactiveService?.noteUser();
  scheduleFocus = null;
  if (voiceTurn) turn.screenTranscript = showVoiceTranscript(turn, content);
  // Keep the original turn while waiting for a fresh frame. Local commands,
  // ASR partials and visual replies never enter the ordinary model request.
  const ask = async () => {
    if (voiceTurn && turn.watchAtStart !== observation.watchId) throw Error('共享来源已变化，请对当前画面重新提问。');
    await observation.watchAsk(content, { owner: turn, fromDesktop });
  };
  void ask().catch(error => {
    if (companion.turn !== turn) return;
    const message = /(?:共享|陪看|看图|上限|画面|打断)/u.test(error.message) ? error.message : '这次没有取到共享画面，请重新提问。';
    endChatTurn(turn, 'error', message);
    if (fromDesktop) say(message, false, 4500);
  });
}

function sendChatMessage(value, voiceTurn, fromDesktop = false, choiceRoute) {
  const submitted = performance.now();
  const content = typeof value === 'string' ? value.trim() : '';
  if (!content || content.length > 2000) throw new Error('请输入 1–2000 个字符');
  if (voiceTurn) {
    if (!companion.acceptTranscript(voiceTurn)) return;
    if (voiceTurn.origin==='voice-call') refreshVoiceCall();
  }
  const settings = loadCfg(), services = capabilityServices(settings);
  const limit = recentTurnsOf(settings.memoryRecentTurns);
  const recent = historyForContext(companion, chatMemory, limit);
  clearChatChoices();
  const route = choiceRoute || routeCapability(content, services, recent);
  if (!route && (observation.sharing || voiceTurn?.watchAtStart) && asksForSharedView(content, observation.recentQuestion)) {
    return askFromChat(content, voiceTurn, fromDesktop, submitted);
  }
  if (observation.watching) observation.changeTopic();
  proactiveService?.noteUser(route?.id === 'desktopOps' ? undefined : content);
  services.desktopInput = voiceTurn ? 'voice' : 'text';
  if (route?.id !== 'schedule' && route?.id !== 'eventReminders' && !isToolTableRequest(route)) scheduleFocus = null;
  let resume;
  try {
    resume = companion.continuation(chatMemory,chatHistory,content,limit,Boolean(route));
  } catch (error) { plog('续读进度不可用 ' + (error.code || error.name)); }
  const key = route || resume ? null : modelKey(settings.chatConnection);
  const turn = voiceTurn || beginChatTurn('thinking');
  if (!turn.trace) startMetrics(turn, voiceTurn?'key':'text',submitted);
  turn.diagnosticAt = submitted;
  if (resume) turn.trace.mark('route','resume');
  turn.pendingText = content;
  chatHistoryRevision++;
  setChatPhase(turn, 'thinking');
  const transcriptDone = voiceTurn && turn.trace.begin('transcript');
  const transcriptRead = voiceTurn ? showVoiceTranscript(turn, content).finally(()=>transcriptDone()) : undefined;
  completeChatMessage(turn, services, key, content, transcriptRead, route, resume).catch(async error => {
    await transcriptRead;
    if (companion.turn !== turn) return;
    if (turn.appliedCapability) {
      setChatPhase(turn, 'performing', { speechNote: '操作已完成，桌面播报未完成，可在管理器查看' });
      endChatTurn(turn);
      return;
    }
    endChatTurn(turn, 'error', error.message);
    if (fromDesktop) say('这句没能回复，请稍后再试。', false, 4000);
  });
}

function applyChatMemoryCommand(command, turn, content) {
  if (command.event) {
    if (!command.event.action) return { text: command.event.answer, status: 'clarify' };
    const saved = chatMemory.recordEventAction(command.event, content, turn.voice);
    chatMemory.dismissResume();
    try {
      expressionHistory.clear();
      proactiveService?.clearContext();
      for (const id of saved.affected) proactiveService?.forget(id);
      proactiveService?.drop(command.event.event.topic);
    } catch (error) { plog('记忆已写入，待续话题刷新失败：' + (error.code || error.name)); }
    return { text: saved.answer, storedTurn: saved.id, status: 'applied' };
  }
  const changed = command.action === 'remember' || chatMemory.hasTopic(command.topic);
  const text = chatMemory.command(command);
  try {
    if (changed && ['remember','forget','update'].includes(command.action)) {
      expressionHistory.clear();
      proactiveService?.clearContext();
      if (command.action !== 'remember') proactiveService?.drop(command.topic);
    }
    panel?.webContents.send('memory:changed');
    memoryAssist?.schedule();
  } catch (error) { plog('记忆已处理，刷新失败：' + (error.code || error.name)); }
  return { text, status: changed ? 'applied' : 'unchanged' };
}

function fetchForChatTurn(turn, url, options) {
  const signal = turn.controller.signal;
  signal.throwIfAborted();
  const searching = url === 'https://api.deepseek.com/v1/tools/search';
  if (searching) setChatPhase(turn, 'searching');
  return net.fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) })
    .finally(() => { if (searching) setChatPhase(turn, 'thinking'); });
}

async function resumeReply(turn,resume,transcriptRead) {
    companion.note('resumed');
    const p = trackReply(turn,resume.draft,resume);
    p.entry = resume.entry;
    turn.pendingText = undefined;
    chatHistoryRevision++;
    Object.assign(turn,{ emotion:'neutral', tone:'natural', intensity:'subtle', performancePart:1, recordExpression:true });
    await speakChatReply(turn,p.draft.slice(p.resume),transcriptRead);
    endChatTurn(turn);
}

async function listenAfterAction(turn,answer,confirmed,transcriptRead) {
  await transcriptRead;
  if (companion.turn!==turn) return;
  commitChatReply(turn);
  companion.listen();
  setChatPhase(turn,'performing',{performance:'静默确认 · 等主人接话'});
  const shown=await showChatBubble(turn,answer,3500);
  if (shown && confirmed && !stageOwner.busy() && companion.turn===turn && !drag) {
    // A courtesy nod never waits for or displaces an existing performance.
    const title='倾听 · 确认';
    await stageOwner.play({version:1,title,intent:title,summary:title,actions:[{kind:'nod',at:0,duration:.5,strength:.22}]},
      {attempts:1,margin:100,signal:turn.controller.signal,valid:()=>companion.turn===turn && !drag}).catch(()=>{});
  }
  endChatTurn(turn);
}

async function completeChatMessage(turn, services, key, content, transcriptRead, route, resume) {
  if (resume) return resumeReply(turn,resume,transcriptRead);
  const { settings } = services;
  const signal = turn.controller.signal;
  let result, recalled = [];
  let shownChoiceText = '';
  const toolTable = isToolTableRequest(route);
  const fetcher = (url, options) => fetchForChatTurn(turn, url, options);
  if (route) {
    turn.life = lifeView(settings,content,null,true);
    if (route.id === 'proactive' || route.id === 'desktopOps' || toolTable) turn.silent = true;
    const reply = await executeCapability(route, { ...services, input: content, signal,
      changeMemory: command => applyChatMemoryCommand(command, turn, content),
      propose: input => chat.proposeOperation(settings.chatConnection, modelKey(settings.chatConnection), input, fetcher, usageFor('schedule',turn)),
    });
    turn.onDelivered = reply.choices ? part => { shownChoiceText += part; reply.onDelivered?.(part); } : reply.onDelivered;
    turn.cancelCapabilityProposal = reply.onAborted;
    result = { ...reply, emotion: reply.created ? 'happy' : reply.status === 'confirmation' ? 'thinking' : 'neutral',
      tone: route.id === 'proactive' || route.id === 'focus' ? 'soft' : 'natural', intensity: 'subtle', emotionSource: route.id };
  } else {
    const prepared = turn.trace.begin('context',turn.diagnosticAt);
    const request = await conversationContext({
      companion, turn, content, services, currentSettings: loadCfg, motion: currentMotionVocabulary,
      vector: async (text, signal) => memoryAssist?.query(text, signal),
      expression: text => expressionHistory.hint(text), proactive: () => proactiveService?.context(),
      life: lifeView, onUsage: usageFor('chat', turn), log: plog,
    });
    const { messages, context } = request;
    recalled = request.recalled;
    turn.eventRefs = request.eventRefs;
    turn.contextHistory = request.history;
    if (turn.life) syncPresence();
    signal.throwIfAborted();
    if (settings.chatSpeechSegments !== false && settings.chatSpeechIncremental !== false && settings.chatSpeech !== false && !turn.silent && voiceVolume > 0) {
      context.onSpeech = (text, tags, short) => {
        if (!short || speechEngine() === 'cosyvoice3') prepareChatSpeechPreview(turn, text, tags);
      };
      context.onRevision = () => {
        if (!turn.speechPreview) return;
        turn.speechPreview.controller.abort();
        turn.speechPreview = null;
        turn.trace.mark('preview','text');
      };
    }
    prepared();
    result = await chat.reply(settings.chatConnection, key, messages, fetcher, Object.keys(MOODS), context);
    if (!signal.aborted) {
      turn.trace.elapsed('replyMs');
      turn.trace.count('beats',result.beats?.length || 0);
      if (result.emotionSource==='search') turn.trace.mark('tags','local');
      runtimeDiag.reply = performance.now() - turn.diagnosticAt;
    }
  }
  const { text: answer, emotion, emotionSource, rawEmotion, sources, toolLeak, tone, intensity, allowTears, gesture } = result;
  signal.throwIfAborted();
  plog(`chat emotion raw=${rawEmotion || '(none)'} src=${emotionSource} -> ${emotion} tone=${tone ?? 'natural'} intensity=${intensity ?? 'normal'}${toolLeak ? ' · 已剔除工具标记' : ''}`);
  turn.replyHistory = { question: content, answer, sources, recalled, storedTurn: result.storedTurn,
    eventHandled: Boolean(route?.command.event), command: Boolean(route), localOnly: route?.id === 'desktopOps' || toolTable };
  if (result.status === 'applied') {
    turn.appliedCapability = true;
    commitChatReply(turn);
  }
  const response=companion.afterAction(Boolean(turn.appliedCapability),route?.command?.response,
    chatMemory,chatHistory,recentTurnsOf(settings.memoryRecentTurns));
  if (route?.id==='listen' || response.action==='listen') {
    if (route.command.quiet) {
      resetLife();
      performanceCoordinator.cancel();
    }
    return listenAfterAction(turn,answer,route.id==='listen' || turn.appliedCapability,transcriptRead);
  }
  if (response.action==='resume' || response.action==='clarify') {
    if (response.action==='resume') {
      await transcriptRead;
      signal.throwIfAborted();
      setChatPhase(turn,'performing');
      await showChatBubble(turn,answer,1600);
      await wait(1000,undefined,{signal});
      return resumeReply(turn,response.prior);
    }
    // Never repeat the write or guess which item was meant.
    turn.silent=true;
    await transcriptRead;
    signal.throwIfAborted();
    setChatPhase(turn,'performing');
    await showChatBubble(turn,answer+' 刚才要接哪一段，主人再提示我一下？',5000);
    return endChatTurn(turn);
  }
  turn.emotion = emotion;
  turn.tone = tone;
  turn.intensity = intensity;
  turn.allowTears = allowTears;
  turn.gesture = gesture;
  turn.beats = result.beats;
  turn.habitScene = result.habitScene;
  turn.recordExpression = !route;
  if (!route && canPresentReply(turn)) trackReply(turn,answer);
  await speakChatReply(turn, toolTable ? '主人，工具表在管理器的「对话」页。' : answer, transcriptRead);
  if (companion.turn !== turn || signal.aborted) return;
  result.onComplete?.();
  endChatTurn(turn);
  if (result.choices && shownChoiceText.replace(/\s/gu, '') === answer.replace(/\s/gu, '')) showChatChoices(turn, result.choices, answer);
}

let dshReceipts;
function settleBridge(receipt,status) {
  if (receipt.delivery!=='queued') return;
  receipt.delivery=status;
  try { dshReceipts?.finish(receipt.id,status); } catch { status='unknown'; }
  bridgeState(status);
}
const DSH_REPLY_BUSY = { ok: false, busy: true, delivery: 'busy' };
const STAGE_BUSY = new Set(['queued', 'compiling', 'deploying', 'playing', 'stopping']);

async function replyStageAvailable() {
  const planBeforeCheck = stageOwner.revision;
  const stage = await stagePresetRequest('/api/state', undefined, AbortSignal.timeout(1000)).catch(() => null);
  const job = stage?.activeJob;
  return Boolean(stage && (!job || !STAGE_BUSY.has(job.status) || dshStage.owns(job.id)) &&
    stageOwner.revision === planBeforeCheck && !stageOwner.pending);
}

function dshReplyRefusal(dshReplyId, expiresAt) {
  if (!dshReceipts) return {ok:true,delivery:'unknown'};
  const previous = dshReceipts.get(dshReplyId);
  if (previous) return { ok: true, delivery: previous };
  const now = Date.now();
  if (!bridgeOn || proactiveLocked || proactiveSuspended) return { ok: true, delivery: 'skipped' };
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + 60_000) return { ok: true, delivery: 'expired' };
  if (dshOutputBusy(false) || stageOwner.pending) return DSH_REPLY_BUSY;
}

async function acceptDshReply({ dshReplyId, expiresAt, text, emotion, gesture, voice, revoke }) {
  if (typeof dshReplyId !== 'string' || !/^[\w-]{8,100}$/.test(dshReplyId)) return { ok: false, delivery: 'skipped' };
  if (revoke===true) {
    if (!dshReceipts) return {ok:true,delivery:'unknown'};
    const turn=companion.turn;
    if (turn?.dshReceipt?.id===dshReplyId && turn.dshReceipt.delivery==='queued') endChatTurn(turn,'stopped');
    // A revoke racing with the stage readiness check wins even if it arrives first.
    if (!dshReceipts.get(dshReplyId) && dshReceipts.claim(dshReplyId)) dshReceipts.finish(dshReplyId,'skipped');
    return {ok:true,delivery:dshReceipts.get(dshReplyId)||'unknown'};
  }
  const refusal = dshReplyRefusal(dshReplyId, expiresAt);
  if (refusal) return refusal;
  const line = typeof text === 'string' ? compactBubble(text).slice(0, 300) : '';
  if (!line) return { ok: false, delivery: 'skipped' };
  // A local touch or workbench job can outlive the HTTP call that queued it.
  // Let the bridge retry the entire reply while that job owns the stage.
  const available = await replyStageAvailable();
  const updatedRefusal = dshReplyRefusal(dshReplyId, expiresAt);
  if (updatedRefusal) return updatedRefusal;
  if (!available) return DSH_REPLY_BUSY;
  if (!dshReceipts.claim(dshReplyId)) return {ok:true,delivery:dshReceipts.get(dshReplyId)||'unknown'};
  const receipt = { id:dshReplyId, delivery: 'queued' };
  bridgeState('queued');
  const turn = beginChatTurn('synthesizing', 'dsh');
  turn.dshReceipt = receipt;
  turn.canDeliver=()=>{
    if(receipt.delivery==='displayed')return true;
    if(Date.now()>=expiresAt){settleBridge(receipt,'expired');return false;}
    return receipt.delivery==='queued' && bridgeOn && !proactiveLocked && !proactiveSuspended &&
      !companionOutputBlock('dsh',false,turn);
  };
  turn.emotion = Object.hasOwn(MOODS, emotion) ? emotion : 'neutral';
  turn.tone = 'natural';
  turn.gesture = ['hand_on_chest', 'point', 'grass'].includes(gesture) ? gesture : undefined;
  turn.silent = voice !== true;
  receipt.timer = setTimeout(() => {
    if (companion.turn !== turn || receipt.delivery !== 'queued') return;
    settleBridge(receipt,'expired');
    endChatTurn(turn, 'stopped');
  }, expiresAt - Date.now());
  turn.onDelivered = () => { clearTimeout(receipt.timer); settleBridge(receipt,'displayed'); };
  void speakChatReply(turn, line).then(() => endChatTurn(turn), () => endChatTurn(turn, 'error', 'DSH 回话未能显示'));
  return { ok: true, delivery: receipt.delivery };
}

function playChatLine(text, emotion, tone = 'natural', origin = 'user') {
  if (companion.turn) return;
  const turn = beginChatTurn('synthesizing', origin);
  turn.emotion = emotion;
  turn.tone = tone;
  turn.allowTears = emotion === 'sad';
  if (origin === 'touch') {
    const stamp=touchEpoch;
    turn.canDeliver=()=>Boolean(turn.deliveredPages?.size) ||
      (stamp===touchEpoch && !companionOutputBlock('touch',false,turn));
    turn.localSpeechEngine = loadCfg().ttsEngine !== 'kokoro' && cosyVoiceReady() ? 'cosyvoice3' : 'kokoro';
  }
  speakChatReply(turn, text)
    .then(() => endChatTurn(turn), error => endChatTurn(turn, 'error', error.message));
}

let previewRequest = 0;
ipcMain.handle('manager:performance', async (event, action, value) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  const keys = ['chatAfterglow', 'chatMotionVariation', 'chatActingVariation', 'chatExpressionHints', 'chatCadence', 'chatLife', 'chatPresenceMotion', 'chatExpressiveBeats', 'touchCache'];
  const options = () => {
    const settings = loadCfg();
    return Object.fromEntries(keys.map(key => [key, settings[key] === true]));
  };
  if (action==='touch-cache' || action==='touch-clear') {
    if (action==='touch-clear') await touchCache.clear();
    return touchCache.stats();
  }
  if (action === 'life-status') return lifeStatus();
  if (action === 'life-reset') { resetLife(); syncPresence(); return lifeStatus(); }
  if (action === 'options') return options();
  if (action === 'options-save') {
    if (!value || Object.keys(value).some(key => !keys.includes(key) || typeof value[key] !== 'boolean')) throw new Error('表演选项无效');
    saveCfg(value);
    if (value.chatExpressionHints === false) expressionHistory.clear();
    if (value.chatAfterglow === false) {
      previewRequest++;
      if (!companion.turn) performanceCoordinator.cancel();
      else setTakeHandoff(companion.turn.contents);
    }
    if (Object.hasOwn(value,'chatLife')) { resetLife(); scheduleLife(value.chatLife); }
    if (Object.hasOwn(value, 'chatPresenceMotion') || Object.hasOwn(value,'chatLife')) syncPresence();
    return options();
  }
  if (action === 'preview' || action === 'preview-opening') {
    const mood = value?.emotion;
    if (typeof mood !== 'string' || !Object.hasOwn(MOODS, mood)) return { playing: false };
    const canPreview = () => {
      if (companion.turn || voicing) throw new Error('请等当前对话或播报结束后再预览');
      if (!win?.isVisible() || win.webContents.isLoading()) throw new Error('请先显示桌宠并等待舞台就绪');
    };
    canPreview();
    const request = ++previewRequest;
    const contents = win.webContents;
    const intensity = ['subtle','normal','strong'][value.index];
    const preview = { controller:new AbortController(), contents, emotion:mood, intensity, tone:'natural', preview:true };
    let plan;
    if (action === 'preview') plan = afterglowPlan(mood, preview.tone, intensity, value.index);
    else {
      let preset;
      if (value.id) {
        if (!bindingIds(value.id).includes(value.id)) throw new Error('预设编号无效');
        const { presets } = await stagePresetRequest('/api/presets');
        if (request !== previewRequest) return { supported:true, status:'interrupted' };
        preset = presets.find(p => p.id === value.id);
        if (!preset) throw new Error('预设已删除，请刷新预设');
        canPreview();
        if (contents !== win.webContents) throw new Error('舞台已切换，请重新预览');
      }
      if (value.index == null && preset) plan = preset.plan;
      else {
        const { index } = value;
        if (!Number.isInteger(index) || !takeNames[mood][index]) throw new Error('请选择演法');
        if (preset && stockEmotion(preset) !== mood) throw new Error('请刷新预设后重试');
        const name = takeNames[mood][index];
        plan = { version:1, title:'表演预览 · ' + name, intent:name, summary:'预览表演',
          actions:takeActions(preview, index, { preset, seconds:4, manual:true }) };
      }
    }
    if (!plan) return { supported:false };
    let result;
    if (action === 'preview-opening' && value.index != null && value.includeAfterglow === true) {
      result = await playTakePreview(preview, plan, value.index);
    } else {
      performanceCoordinator.begin(preview);
      preview.performanceCompleted = true;
      result = await performanceCoordinator.finish(preview, plan);
    }
    if (preview.controller.signal.aborted) return { supported:true, status:'interrupted' };
    if (!result?.accepted || ['error', 'timeout'].includes(result.status)) throw new Error('未能播放，请检查鲸语舞台后重试');
    return { supported:true, status:result.status };
  }
  if (action === 'list') {
    const { presets } = await stagePresetRequest('/api/presets');
    return { presets:presets.map(p => ({ id:p.id, name:p.name, stock:stockEmotion(p) })),
      bindings:loadCfg().chatEmotionPresets || {}, takes:takeNames };
  }
  if (action !== 'save') throw new Error('表演操作无效');
  const bindings = saveBinding(loadCfg().chatEmotionPresets, value);
  saveCfg({ chatEmotionPresets: bindings });
  return bindings;
});

ipcMain.on('manager:cursor-margin-preview', (event, value) => {
  if (event.sender !== panel?.webContents || cursorMode !== 'nearby') return;
  if (value === null || isCursorMargin(value)) cursorMarginPreview = value;
});

const BUBBLE_POSITIONS = { top: '顶部', bottom: '底部', left: '左侧竖排', right: '右侧竖排' };

function updatePetOption(key, value) {
  switch (key) {
    case 'fit':
      if (!['portrait', 'full'].includes(value)) throw Error('请选择有效的视角');
      saveCfg({ fit: value });
      loadStage();
      break;
    case 'bubblePos':
      if (typeof value !== 'string' || !Object.hasOwn(BUBBLE_POSITIONS, value)) throw Error('请选择有效的气泡位置');
      saveCfg({ bubblePos: value });
      applyBubblePos(value);
      break;
    case 'onTop':
    case 'smart':
    case 'interactive':
      if (typeof value !== 'boolean') throw Error('开关值无效');
      saveCfg({ [key]: value });
      if (key === 'onTop') {
        alwaysOnTop = value;
        win?.setAlwaysOnTop(value, 'screen-saver');
      } else if (key === 'smart') {
        smart = value;
        win?.webContents.send('pet:smart', value);
      } else setInteractive(value, false);
      break;
    default: throw Error('未知的外观或互动设置');
  }
  panel?.webContents.send('manager:pet-changed');
}

function alignPetToTaskbar() {
  if (!win || win.isDestroyed()) return;
  stopDrag();
  const bounds = win.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  win.setPosition(bounds.x, Math.max(workArea.y, workArea.y + workArea.height - bounds.height - 1));
  const [x, y] = win.getPosition();
  saveCfg({ x, y });
}

ipcMain.handle('manager:control', async (event, action, value) => {
  if (event.sender !== panel?.webContents) throw new Error('管理窗口不可用');
  const state = () => {
    const { fit, bubblePos } = loadCfg();
    return { visible: !!win?.isVisible(), fit, bubblePos, onTop: alwaysOnTop, smart, interactive, cursorMode, cursorNearbyMargin };
  };
  if (['fit', 'bubblePos', 'onTop', 'smart', 'interactive'].includes(action)) {
    updatePetOption(action, value);
    return state();
  }
  if (action === 'cursor-mode') { setCursorMode(value); return state(); }
  if (action === 'cursor-margin') {
    cursorMarginPreview = null;
    if (!isCursorMargin(value)) throw new Error('请选择有效的追踪范围');
    if (value !== cursorNearbyMargin) {
      saveCfg({ cursorNearbyMargin: value });
      cursorNearbyMargin = value;
    }
    return state();
  }
  if (action === 'show' && (!win || win.isDestroyed()) && R.ok) createWindow();
  if (action === 'status') return state();
  if (!win || win.isDestroyed()) throw new Error('请先检查模型配置并启动桌宠');
  switch (action) {
    case 'show': win.show(); break;
    case 'hide': win.hide(); break;
    case 'taskbar': alignPetToTaskbar(); break;
    case 'mood': {
      if (!Object.hasOwn(MOODS, value)) throw new Error('请选择有效的表情');
      const result = await sendMood(value, 1, true);
      if (result.reason === 'busy') throw new Error('请等当前对话或播报结束后再预览');
      if (!result.ok) throw new Error(result.reason === 'cooldown' ? '请稍等片刻再试' : '舞台未接收表情，请稍后重试');
      break;
    }
    case 'say': {
      const text = typeof value === 'string' ? value.trim() : '';
      if (!text || text.length > 120) throw new Error('请输入 1–120 个字符');
      await win.webContents.executeJavaScript(`window.__petSay(${JSON.stringify(text)}, 6000)`);
      break;
    }
    default: throw new Error('未知的管理操作');
  }
  return state();
});

function createPanel() {
  if (panel && !panel.isDestroyed()) {
    if (panel.isMinimized()) panel.restore();
    panel.show();
    panel.focus();
    return panel;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const PW = Math.min(1080, area.width);
  const PH = Math.min(760, area.height);
  panel = new BrowserWindow({
    width: PW, height: PH,
    minWidth: Math.min(640, PW), minHeight: Math.min(460, PH),
    x: area.x + Math.round((area.width - PW) / 2), y: area.y + Math.round((area.height - PH) / 2),
    title: 'Live2D 桌宠管理器', show: false, backgroundColor: '#f0f7ff',
    icon: assetPath('icon-256.png'),
    webPreferences: { preload: path.join(__dirname, 'panel-preload.js'), contextIsolation: true, sandbox: false, spellcheck: false },
  });
  const managerWindow = panel;
  // Opening the manager for a shortcut-started share must not revoke it.
  managerWindow.webContents.once('did-finish-load', () => {
    managerWindow.webContents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) observation.revoke();
    });
  });
  managerWindow.webContents.on('render-process-gone', () => observation.revoke());
  managerWindow.on('minimize', () => { if (!observation.sharing) observation.revoke(); });
  managerWindow.removeMenu();
  managerWindow.loadFile(path.join(__dirname, 'panel.html')).then(() => {
    if (!managerWindow.isDestroyed()) { managerWindow.show(); managerWindow.focus(); }
  }).catch((error) => plog(`manager load failed: ${error.message}`));
  panel.on('closed', () => { panel = null; observation.revoke(); cursorMarginPreview = null; proactiveComposing = false; });
  return panel;
}

let choosingDesktopScope = false;
function desktopScopeAction(run) {
  return async () => {
    if (choosingDesktopScope) return;
    choosingDesktopScope = true;
    try { await run(); }
    catch {
      await dialog.showMessageBox({ type: 'warning', title: '桌面操作', message: '没有更改授权。',
        detail: '请选择本机的普通目录或实际的 .exe 文件。名称重复时，请先撤销原应用；最多保留 6 个应用。' }).catch(() => {});
    } finally {
      choosingDesktopScope = false;
    }
  };
}
function desktopOpsMenu() {
  const scope = desktopOps.read();
  const choose = kind => desktopScopeAction(async () => {
    const application = kind === 'app';
    const titles = { app: '选择允许打开的应用（仅此 .exe 文件）', search: '选择允许查找文件名的目录', drafts: '选择允许新建草稿的目录' };
    const options = { title: titles[kind], buttonLabel: '授权此目标', properties: [application ? 'openFile' : 'openDirectory'],
      ...(application ? { filters: [{ name: 'Windows 应用', extensions: ['exe'] }] } : {}) };
    const result = await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return;
    if (application) desktopOps.addApp(result.filePaths[0]); else desktopOps.setDirectory(kind, result.filePaths[0]);
  });
  return { label: '桌面操作', submenu: [
    { label: '开启受限桌面操作', type: 'checkbox', checked: scope.enabled, click: item => desktopScopeAction(() => desktopOps.setEnabled(item.checked))() },
    { type: 'separator' },
    { label: '授权一个应用…', click: choose('app') },
    { label: '授权查找目录…', click: choose('search') },
    { label: '授权草稿目录…', click: choose('drafts') },
    { label: '查看当前授权…', click: desktopScopeAction(() => dialog.showMessageBox({
      title: '桌面操作', message: scope.enabled ? '桌面操作已开启' : '桌面操作已关闭',
      detail: ['应用：', ...(scope.apps.length ? scope.apps.map(entry => entry.path) : ['未授权']),
        '', '查找目录：' + (scope.search?.path || '未授权'), '草稿目录：' + (scope.drafts?.path || '未授权')].join('\n'),
    })) },
    { type: 'separator' },
    { label: '撤销应用授权', enabled: scope.apps.length > 0, submenu: scope.apps.map(entry => ({
      label: path.basename(entry.path), click: desktopScopeAction(() => desktopOps.removeApp(entry.path)),
    })) },
    { label: '撤销查找授权', enabled: !!scope.search, click: desktopScopeAction(() => desktopOps.setDirectory('search', null)) },
    { label: '撤销草稿授权', enabled: !!scope.drafts, click: desktopScopeAction(() => desktopOps.setDirectory('drafts', null)) },
  ] };
}

function openManagerPage(page, section) {
  const manager = createPanel();
  const show = () => {
    if (manager.isDestroyed()) return;
    manager.webContents.send('manager:navigate', page, section);
    if (page === 'pageSchedule') manager.webContents.send('schedule:changed');
  };
  if (manager.webContents.isLoadingMainFrame() || !manager.webContents.getURL()) manager.webContents.once('did-finish-load', show);
  else show();
}

function voiceMenu() {
  const settings = loadCfg();
  const available = localSpeechReady() || cosyVoiceReady() || dashscopeReady();
  const canPreview = !companion.turn && !voicing && settings.chatSpeech !== false;
  return { label: '语音播报', submenu: [
    { label: '聊天回复自动播报', type: 'checkbox', checked: settings.chatSpeech !== false,
      click: item => {
        saveCfg({ chatSpeech: item.checked });
        panel?.webContents.send('manager:voice-changed', { chatSpeech: item.checked });
      } },
    { label: '音量（' + Math.round(voiceVolume * 100) + '%）', submenu: [100, 70, 55, 40, 25, 10, 0].map(level => ({
      label: level + '%', type: 'radio', checked: Math.round(voiceVolume * 100) === level, click: () => setVolume(level / 100),
    })) },
    ...(available ? [
      { label: speechEngine() === 'dashscope' ? '试听大肥鱼（云端）' : '试听大肥鱼', enabled: canPreview,
        click: () => playChatLine('你好呀，我是大肥鱼。今天想聊些什么？', 'happy') },
    ] : []),
    ...(cosyVoiceReady() ? [
      ...(settings.cosyVoiceProsody === true && speechEngine() === 'cosyvoice3' ? [{
        label: '试听四种语气', enabled: canPreview,
        submenu: Object.values(COSY_TONE_DEMOS).map(({ label, emotion, tone }) => ({
          label, click: () => playChatLine(COSY_TONE_LINE, emotion, tone, 'preview'),
        })),
      }] : []),
      { type: 'separator' },
      { label: '本地 CosyVoice · ' + cosyLabel(), enabled: false },
      { label: '立即预热', enabled: !cosyStarting, click: () => prewarmCosy('menu').then(() => {}).catch((e) => plog('CosyVoice warm failed: ' + e.message)) },
      { label: '卸载模型（释放显存）', enabled: cosyState === 'ready', click: () => cosyRequest('/unload', {}).then((r) => { cosyState = 'idle'; plog('CosyVoice 模型已卸载：' + r.body.toString('utf8').slice(0, 120)); }).catch((e) => plog('CosyVoice unload failed: ' + e.message)) },
    ] : []),
    { type: 'separator' },
    { label: '语音设置…', click: () => openManagerPage('pageVoice') },
  ] };
}

function buildMenu() {
  const cfg = loadCfg();
  const dockNow = cfg.dock || 'none';
  const dockClick = (mode) => { applyDock(mode).then((r) => { if (!r.ok) say(r.error || '没找到窗口', false, 4000); }).catch(() => {}); };
  const quick = (label, action, value) => ({
    label, type: 'checkbox', checked: value, click: item => updatePetOption(action, item.checked),
  });
  const fit = cfg.fit === 'full' ? 'full' : 'portrait';
  return Menu.buildFromTemplate([
    { label: '桌宠管理器…', click: () => openManagerPage('pagePet') },
    { label: '打开对话页…', click: () => openManagerPage('pageChat') },
    { label: '桌面快速对话…', enabled: !!win && !win.isDestroyed() && !win.webContents.isLoading(),
      accelerator: globalShortcut.isRegistered(desktopReplyShortcut) ? desktopReplyShortcut : undefined,
      registerAccelerator: false, click: openDesktopReply },
    { label: voiceCall ? '结束语音通话' : '开始语音通话', enabled: Boolean(voiceCall || win?.isVisible()), click: () => {
      if (voiceCall) stopVoiceCall();
      else {
        try { startVoiceCall(); }
        catch (error) { voiceNotice(error.message); }
      }
    } },
    ...(observation.sharing || cfg.screenEnabled ? [{
      label: observation.sharing ? '结束画面共享' : '共享鼠标所在屏幕',
      accelerator: screenToggleReady ? screenToggleShortcut : undefined, registerAccelerator: false,
      click: observation.sharing ? stopScreenShare : () => startScreenShare({ automatic: false }),
    }] : [{ label: '屏幕陪看设置…', click: () => openManagerPage('pageVision') }]),
    { type: 'separator' },
    { label: win?.isVisible() ? '隐藏桌宠' : '显示桌宠', enabled: !!win || R.ok, click: () => {
      if (!win) createWindow();
      else if (win.isVisible()) win.hide();
      else win.show();
    } },
    { label: '外观与互动', submenu: [
      quick('窗口置顶', 'onTop', alwaysOnTop),
      quick('智能穿透', 'smart', smart),
      quick('分区互动', 'interactive', interactive),
      { label: '指针追踪', submenu: Object.entries(CURSOR_MODES).map(([mode, label]) => ({
        label, type: 'radio', checked: cursorMode === mode, click: () => setCursorMode(mode),
      })) },
      { type: 'separator' },
      ...[['portrait', '近景'], ['full', '全身']].map(([mode, label]) => ({
        label, type: 'radio', checked: fit === mode, click: () => updatePetOption('fit', mode),
      })),
      { label: '尺寸', submenu: [
        { label: '小（300 × 520）', click: () => setSize(300, 520) },
        { label: '中（380 × 680）', click: () => setSize(380, 680) },
        { label: '大（480 × 860）', click: () => setSize(480, 860) },
        { type: 'separator' },
        { label: '滑杆微调…', click: () => openManagerPage('pagePet') },
        { label: '也可 Ctrl + 滚轮（角色身上）', enabled: false },
      ] },
      { label: '气泡位置', submenu: Object.entries(BUBBLE_POSITIONS).map(([pos, label]) => ({
        label, type: 'radio', checked: (cfg.bubblePos || 'bottom') === pos, click: () => updatePetOption('bubblePos', pos),
      })) },
      { label: '贴到任务栏上方', enabled: !!win, click: alignPetToTaskbar },
      { label: '贴窗口（启动时）', submenu: [
        { label: '贴在它左边', type: 'radio', checked: dockNow === 'left', click: () => dockClick('left') },
        { label: '贴在它右边', type: 'radio', checked: dockNow === 'right', click: () => dockClick('right') },
        { label: '不贴（记住上次位置）', type: 'radio', checked: dockNow === 'none', click: () => dockClick('none') },
        { type: 'separator' },
        { label: '现在就贴一次', click: () => dockClick(dockNow === 'none' ? 'right' : dockNow) },
        { label: `目标窗口：${cfg.dockTitle || '（没设，改 config.json 的 dockTitle）'}`, enabled: false },
      ] },
    ] },
    voiceMenu(),
    { label: '情绪表演', submenu: [
      ...[['happy','开心'],['shy','害羞'],['excited','兴奋'],['thinking','思考'],['sleepy','困'],['proud','得意'],['annoyed','嫌弃'],['surprised','吃惊'],
        ['affectionate','撒娇'],['playful','调皮'],['greeting','问候'],['flustered','慌张'],['confused','困惑'],['pout','闹别扭'],['sad','难过'],['neutral','平静']].map(([e, label]) => ({ label, click: () => sendMood(e, 0.7, true) })),
      { type: 'separator' },
      { label: '随机来一个', click: () => { const ks = Object.keys(MOODS); sendMood(ks[Math.floor(Math.random() * ks.length)], 0.7, true); } },
      { label: '对话表演与余韵…', click: () => openManagerPage('pagePerformance', 'actingSetup') },
    ] },
    { type: 'separator' },
    { label: '设置与工具', submenu: [
      { label: '应用设置…', click: () => openManagerPage('pageSettings', 'modelSetup') },
      { label: 'DSH 联动…', click: () => openManagerPage('pageDsh') },
      { label: '运行诊断…', click: () => openManagerPage('pageSettings', 'diagnosticsSetup') },
      { type: 'separator' },
      { label: '重新载入舞台', click: () => loadStage() },
      { label: '打开鲸语工作台', click: () => shell.openExternal(`http://127.0.0.1:${PORT}/`) },
      desktopOpsMenu(),
      { label: '复制舞台地址（OBS 用）', click: () => clipboard.writeText(stageUrl('portrait')) },
      { type: 'separator' },
      { label: '开机自启', type: 'checkbox', checked: autostartOn(), click: (item) => setAutostart(item.checked) },
    ] },
    { type: 'separator' },
    { label: '重启应用', click: restartApp },
    { label: '退出', click: () => app.quit() },
  ]);
}

app.on('second-instance', (_event, argv) => {
  if (argv.includes('--manager')) { app.whenReady().then(createPanel); return; }
  if (win) { win.show(); win.focus(); }
});
app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => {
  desktopOps.close();
  stopWatcher();
  stopVoiceCall();
  localAsr.stop();
  stopStream();
  observation.revoke();
  clearInterval(proactiveTimer);
  proactiveService?.stop();
  proactiveStore?.close();
  performanceCoordinator.cancel();
  clearInterval(lifeTimer);
  clearInterval(scheduleTimer);
  scheduleStopping = true;
  reminderScheduler?.stop();
  if (companion.turn?.origin === 'commission') endChatTurn(companion.turn, 'stopped');
  commissionStore?.close();
  commissionStore = undefined;
  clearInterval(eventReviewTimer);
  eventReview?.stop();
  for (const notification of reminderNotifications) notification.close();
  dshReceipts?.close();
  dshReceipts=undefined;
  scheduleStore?.close();
  scheduleStore = undefined;
  memoryAssist?.stop();
  chatMemory?.close();
  chatMemory = undefined;
  usageStore?.close();
  usageStore = undefined;
  globalShortcut.unregisterAll();
  voiceKeyWatcher?.kill();
  stopDrag();
  if (serverChild) {
    try { spawn('taskkill', ['/PID', String(serverChild.pid), '/T', '/F'], { windowsHide: true }); } catch {}
  }
  if (cosyChild) {
    try { cosyRequest('/quit', {}, 800).catch(() => {}); } catch {}
    try { spawn('taskkill', ['/PID', String(cosyChild.pid), '/T', '/F'], { windowsHide: true }); } catch {}
  }
});

app.whenReady().then(() => {
  try { fs.mkdirSync(DATA,{recursive:true}); dshReceipts=require('./dsh-receipts').openDshReceipts(path.join(DATA,'dsh-receipts.sqlite')); }
  catch(error) { plog('DSH 回执不可用 '+error.name); }
  try { usageStore = openUsage(path.join(DATA, 'usage.sqlite')); }
  catch (error) { plog('用量记录无法打开：' + (error.code || error.name)); }
  for (const [event, locked, active] of [['lock-screen', true, true], ['unlock-screen', true, false], ['suspend', false, true], ['resume', false, false]]) {
    powerMonitor.on(event, () => {
      if (locked) proactiveLocked = active; else proactiveSuspended = active;
      if (active) resetLife();
      if (active) {
        clearChatChoices();
        desktopOps.clear();
        commissionQuestion = null;
        stopVoiceCall();
        observation.revoke();
        if (isBackgroundReply(companion.turn?.origin) || companion.turn?.origin==='reminder') endChatTurn(companion.turn, 'stopped');
        proactiveService?.interrupt(event);
      } else if (!proactiveLocked && !proactiveSuspended) void tickScheduleOutput();
      proactiveService?.tick().catch(error => plog('主动陪伴状态检查失败：' + error.name));
    });
  }
  try { commissionStore = openCommissions(path.join(DATA, 'commissions.sqlite'), {now: runtime.commissionClock}); }
  catch (error) { plog('委托记录无法打开：' + (error.code || error.name)); }
  try {
    scheduleStore = openSchedule(path.join(DATA, 'schedule.sqlite'));
    scheduleStore.recoverOutput();
    scheduleBriefFlow = createScheduleBrief({ store: scheduleStore, changed: item => { rememberScheduleItem(item); scheduleChanged(); } });
    const resolve = (request, { signal, now, timeZone }) => {
      signal.throwIfAborted();
      const connection = loadCfg().chatConnection;
      const turn = request.reviewOnly ? null : companion.turn;
      return chat.resolveEventTime(connection, modelKey(connection), request, (url, options) => {
        signal.throwIfAborted();
        if (turn && url === 'https://api.deepseek.com/v1/tools/search') setChatPhase(turn, 'searching');
        return net.fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) });
      }, { now, timeZone, onUsage: usageFor('schedule',turn) });
    };
    eventReminderFlow = createEventReminderFlow({ store: scheduleStore, resolve });
    reminderScheduler = createReminderScheduler({ store: scheduleStore, deliver: deliverReminder, changed: scheduleChanged, log: plog });
    eventReview = createEventReview({ store: scheduleStore, now: runtime.reviewClock, resolve, available: eventReviewAvailable, changed: scheduleChanged, log: plog,
      proposed: (_id, value) => notifyScheduleDesktop('公开事件时间可能有变',
        `${value.title} · 建议改为${formatReminderTime(value.dueAt)}提醒。请在日程中核对来源和时间。`) });
  } catch (error) { plog('日程无法打开：' + (error.code || error.name)); }
  try {
    chatMemory = openMemory(path.join(DATA, 'memory.sqlite'), { clock: runtime.memoryClock, eventsEnabled: () => loadCfg().memoryEvents !== false });
    if (chatMemory.migrationBackup) plog('记忆升级完成，已保留备份 ' + JSON.stringify(chatMemory.migrationReport));
    habitFlow = createHabitFlow({ memory: chatMemory, changed: () => panel?.webContents.send('memory:changed') });
    chatHistory = chatMemory.current();
    memoryAssist = createMemoryAssist({
      store: chatMemory, config: loadCfg, python: () => PYTHON, directory: path.join(DATA, 'memory-embedding'),
      isBusy: () => Boolean(companion.turn || proactiveService?.running),
      extract(inputs, signal, options) {
        const saved = loadCfg().chatConnection;
        return chat.extractMemory(saved, modelKey(saved), inputs, (url, options) =>
          net.fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) }), { ...options, onUsage: usageFor('memory') });
      },
      notify: state => panel?.webContents.send('memory:assist', state),
      changed: () => { panel?.webContents.send('memory:changed'); proactiveService?.refreshSources(); },
      log: plog,
    });
    memoryAssist.start();
  } catch (error) {
    memoryAssist?.stop();
    chatMemory?.close();
    chatMemory = undefined;
    habitFlow = undefined;
    plog('本地记忆未能打开：' + (error.code || error.name));
  }
  syncScreenToggle(loadCfg().screenEnabled === true);
  screen.on('display-removed', (_event, display) => observation.displayRemoved(display.id));
  voiceShortcutReady = globalShortcut.register('Control+Shift+Space', () => startVoiceChat());
  if (!globalShortcut.register(desktopReplyShortcut, openDesktopReply)) plog(`桌面回复快捷键 ${desktopReplyShortcut} 注册失败`);
  refreshPaths();   // 先摊平配置，才知道鲸语在哪、模型在哪
  smart = loadCfg().smart !== false;
  alwaysOnTop = loadCfg().onTop !== false;
  interactive = loadCfg().interactive !== false;
  bridgeOn = loadCfg().bridge !== false;
  autoMood = loadCfg().autoMood !== false;
  const { cursorMode: savedCursorMode, cursorTrack: legacyCursorTrack, cursorNearbyMargin: savedCursorMargin } = loadCfg();
  cursorMode = typeof savedCursorMode === 'string' && Object.hasOwn(CURSOR_MODES, savedCursorMode)
    ? savedCursorMode : legacyCursorTrack === false ? 'off' : 'full';
  if (isCursorMargin(savedCursorMargin)) cursorNearbyMargin = savedCursorMargin;
  { const st = Number(loadCfg().spinTurns); spinTurns = Number.isFinite(st) ? Math.min(20, Math.max(2, Math.round(st))) : SPIN.turnsPerStage; }
  const vv = Number(loadCfg().voiceVolume);
  voiceVolume = Number.isFinite(vv) ? Math.max(0, Math.min(1, vv)) : 0.5;
  try { saveCfg({ autoMood, voiceVolume }); }
  catch {
    dialog.showErrorBox('无法保存配置','请检查 data 目录的写入权限、本机加密服务及配置文件。原配置已保留。');
    app.quit();
    return;
  }
  startMoodServer();   // 控制端口先起：配置没填好也能用面板改
  if (R.ok) {
    createWindow();
  } else {
    // 第一次跑 / 配置不完整：直接开设置面板，让人填鲸语和模型目录
    plog('config incomplete: ' + R.problems.join(' | '));
    openManagerPage('pageSettings', 'stageSetup');
  }
  tray = new Tray(trayIcon());
  if (process.argv.includes('--manager')) createPanel();
  tray.setToolTip('桌宠 · 右键菜单');
  tray.on('right-click', popupTrayMenu);
  if (R.ok) {
    startSway();
    startCursorTrack();
    if (autoMood || loadCfg().commissionsEnabled) startWatcher();
    setTimeout(warmLocalAsr, 1800);
    setTimeout(() => { if (cosyPrewarmWanted()) prewarmCosy('startup').catch(() => {}); }, 2500);
    setTimeout(() => { if (loadCfg().touchCache!==false && voiceEnabled()) warmVoices().catch(() => {}); }, 9000);   // 舞台起来后再预合成台词
    setInterval(idleTick, 45000);
  }
  else if (loadCfg().commissionsEnabled) startWatcher();
  scheduleLife(loadCfg().chatLife === true);
  scheduleTimer = setInterval(tickScheduleOutput, 1000);
  eventReviewTimer = setInterval(() => { if (!companion.turn && !voiceCall) eventReview?.tick(); }, 30_000);
  void tickScheduleOutput();
  try {
    proactiveStore = openProactive(path.join(DATA, 'proactive.sqlite'));
    proactiveService = createProactiveService({ store: proactiveStore, config: loadCfg, now: runtime.proactiveClock,
      getEnvironment: runtime.activity ? own => ({ ...proactiveEnvironment(own), ...runtime.activity() }) : proactiveEnvironment,
      loadCandidates: () => chatMemory?.proactiveCandidates() || [],
      validateCandidate: candidate => chatMemory ? chatMemory.proactiveValid(candidate) : !candidate.source_turn,
      claimCandidate: candidate => chatMemory?.claimProactive(candidate),
      generate(candidate, signal) {
        const settings = loadCfg(), saved = settings.chatConnection;
        const limit = recentTurnsOf(settings.memoryRecentTurns);
        const recent = historyForContext(companion, chatMemory, limit);
        const context = limit && proactiveService.context();
        if (context) recent.push({ role: 'assistant', content: context.text });
        return chat.proactiveReply(saved, modelKey(saved), { ...candidate, relatedEvents: chatMemory?.proactiveEvidence(candidate) }, recent, chat.personaText(settings.chatPersona), (url, options) =>
          net.fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) }), Object.keys(MOODS), chatMemory?.companionship(), usageFor('proactive'));
      },
      play: playProactiveReply,
      repeat(text) {
        if (expressionHistory.repetition(text).score >= .6) return true;
        const context = proactiveService.context();
        if (!context) return false;
        const previous = createExpressionHistory();
        previous.record(0, 0, context.text);
        return previous.repetition(text).score >= .6 || context.text === text;
      },
      cancelPlayback() { if (companion.turn?.origin === 'proactive') endChatTurn(companion.turn, 'stopped'); },
      notify: state => panel?.webContents.send('proactive:changed', state), log: plog,
    });
    proactiveTimer = setInterval(async () => {
      try {
        if (loadCfg().proactiveEnabled && win && !win.isDestroyed()) {
          proactiveStageReady = await win.webContents.executeJavaScript("document.querySelector('#scene')?.dataset.runtime === 'ready'").catch(() => false);
        }
        await proactiveService.tick();
      } catch (error) { plog('主动陪伴状态检查失败：' + error.name); }
    }, runtime.proactiveInterval ?? 15000);
  } catch (error) {
    proactiveStore?.close(); proactiveStore = undefined;
    plog('主动陪伴无法打开：' + (error.code || error.name));
  }
});

// Optional in-process host. Keep references lazy until the app is ready.
runtime.connect?.({
  get tray() { return tray; }, get commissions() { return commissionStore; },
  get memory() { return chatMemory; }, get assist() { return memoryAssist; },
  get proactive() { return proactiveService; }, get proactiveStore() { return proactiveStore; },
  desktopOpsMenu, setAutostart, shortcutFile, proactiveEnvironment, canAutomaticScreen,
  beginVoiceRecording, beginChatTurn, setChatPhase, sendChatMessage, startVoiceChat, finishVoiceInput,
  startMetrics, deliverReminder, review: () => eventReview.tick(),
  setInteractive, touchReaction, handleTouch, chatReplyPlan,
  whileDragging(fn) {
    const previous = drag;
    drag = {};
    try { return fn(); } finally { drag = previous; }
  },
  loadCfg, modelKey, MOODS, TOUCH_ZONES, lifeVoice, cosyProsody, synthesizeCosy, addCosyPause,
  cosyHealth, ensureCosy, waitCosyReady,
});

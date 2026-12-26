'use strict';
// 配置层：所有路径都不写死在代码里，全部来自 data/config.json。
// 这个文件是所有"别人装得上"的前提：壳子只负责窗口、托盘、穿透、面板和玩法，
// 鲸语、模型、TTS 全是外部依赖，缺了就要能跑（或者能明确告诉人缺什么）。
const fs = require('node:fs');
const path = require('node:path');

const APP_ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(APP_ROOT, 'data');
const CFG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULTS = {
  // —— 必需：鲸语仓库（含 server.py / launch.py 的那个目录）——
  jingyuRepo: '',
  // —— 必需：模型目录（含 *.model3.json、moc3、贴图、physics）——
  modelDir: '',
  // —— 可选：Python 解释器；留空自动探测 python / py -3 ——
  pythonPath: '',
  // —— 端口 ——
  stagePort: 61942,
  moodPort: 61943,
  // —— 可选集成：默认全关 ——
  dshWatch: false,          // DSH 会话联动（需要 DSH 的会话目录）
  dshFollowMode: 'recent',  // recent | project | session
  dshFollowProject: '',
  dshFollowSession: '',
  dshSessionsDir: '',
  moodJson: '',             // 可选：外部心情文件（DSH 的 mood.json），没有就跳过
  voicePrepare: '',         // 外部 TTS 桥脚本，给了才有语音
  voiceWavDir: '',          // TTS 输出目录
  notifyVoice: '',          // 一次性播报脚本（可留空）
  bridgeUrl: '',            // 反向桥：把「主人点了哪里」POST 给它（DSH 侧的 dsh-pet-bridge）
  // —— 运行状态（程序自己写回）——
  x: null, y: null, width: 531, height: 950,
  fit: 'portrait',
  smart: true,
  onTop: true,
  cursorTrack: true,
  cursorNearbyMargin: 160,
  autoMood: true,
  bridge: false,            // 默认由桌宠本机回话；开启后可将点击交给 DSH
  interactive: true,        // 分区互动总开关
  tickBubble: true,         // 阶段气泡：联动上报进度时从肩边冒出上浮小气泡（可同时 3~5 颗）
  spinTurns: 6,             // 绕她转几圈才算一节（2~20）：晕 → 嫌弃 → 生气
  stageFps: 60,             // 舞台帧率上限（0 = 不限）：高刷屏满帧会白烧 CPU
  dock: 'none',             // 启动时贴到某个窗口旁：none | left | right（默认关，谁想用谁自己开）
  dockTitle: '',            // 目标窗口标题里的一段（留空 = 不贴）。各人用自己的窗口名，别写死在代码里
  dockGap: 8,               // 和目标窗口留多少像素
  memoryDailyLimit: 2,      // 每日记忆提炼上限（1–100 批，自动与手动整理共用）
  memoryIdleExtract: true, // 约 5 分钟没续聊时允许自动整理未满 20 轮的批次
  memoryEvents: true,      // 相处事件与原提炼合用请求和额度，可独立关闭
  chatAfterglow: true,
  chatMotionVariation: true,
  chatActingVariation: true, // 每轮从当前情绪的演法和可用预设中选一次
  chatExpressiveBeats: true,
  chatPresenceMotion: true, // 待机、倾听和思考时的轻动作
  chatExpressionHints: true,
  touchCache: true,
  chatLife: true, // 短时心情只存在当前进程
  chatCadence: true, // 聊天节奏随话题变化，保留显式配置
  chatSpeechSegments: true, // 首段 WAV 与最多一段预取；关闭可回到原整页播报
  scheduleVoice: true,
  commissionsEnabled: false,
  chatSpeechIncremental: true, // 无工具 DeepSeek SSE 中提前准备首段，最终校验后才播放
  screenEnabled: false,    // 屏幕陪看页与当前显示器共享快捷键共用的总开关
  screenDailyLimit: 20,
  proactiveEnabled: false,
  proactiveDnd: false,
  proactiveDailyLimit: 3,
  proactiveCooldownMin: 30,
  voiceVolume: 0.5,
  asrEngine: 'sensevoice',  // 本地识别引擎：sensevoice（默认，FunASR 家族模型）/ paraformer（需自备模型目录）
  asrStreamingPreview: true,
  voiceCallBargeIn: false,
  asrModelDir: '',          // 当前引擎的路径，保留供旧版本读取；留空时 SenseVoice 使用 data/voice-model
  asrThreads: 2,            // 本地 ONNX 解码线程数；CPU 够可以调 4
  asrStreamDir: '',         // 流式模型目录（只用于「暂定」气泡）；空 = data/voice-model-stream 里的默认模型
  ttsEngine: 'cosyvoice3',  // 可选 dashscope（阿里云百炼）/ cosyvoice3（本地 GPU）/ kokoro，失败自动回落下一级
  dashscopeHost: '', // 由使用者填写自己的百炼业务空间域名
  dashscopeModel: 'cosyvoice-v3-flash',
  dashscopeVoice: 'longxiaochun',   // 音色；复刻音色注册后把 id 填这里
  dashscopeVoices: {},              // 按情绪覆盖音色：{"happy":"xxx"}
  dashscopeKey: '',                 // safeStorage 加密后的 Key（data/dashscope.key 也可以）
  cosyVoicePort: 61945,     // CosyVoice 常驻服务端口（scripts/cosyvoice-server.mjs）
  cosyVoiceGpu: true,       // false = 强制 CPU（Windows 上 GPU 后端是 Vulkan）
  cosyVoiceProsody: true,   // 本地播报随台词调整语气和停顿
  cosyVoicePrewarm: null,   // true = 启动即预热模型；false = 第一次说话才加载；null = 只有选了 cosyvoice3 引擎才预热
  cosyVoiceIdleMin: 20,     // 多久没说话就卸载模型放显存（分钟），0 = 永不卸载
  cosyVoiceRef: '',         // 音色克隆的参考录音（wav 绝对路径），空 = 用模型内置音色
  cosyVoiceRefText: '',     // 参考录音的原文；填了走 zero-shot（更像），留空只取音色
  bubblePos: 'bottom',
};

const asrEngineOf = value => value === 'paraformer' ? 'paraformer' : 'sensevoice';
const asrDirOf = value => typeof value === 'string' ? value.trim() : '';

function bundledAsrFamily(dir) {
  if (!dir) return null;
  const absolute = path.resolve(APP_ROOT, dir);
  for (const [engine, name] of [['sensevoice', 'voice-model'], ['paraformer', 'voice-model-paraformer']]) {
    const relative = path.relative(path.join(DATA_DIR, name), absolute);
    if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) return engine;
  }
  return null;
}

function withAsrSettings(cfg) {
  const asrEngine = asrEngineOf(cfg.asrEngine);
  const stored = cfg.asrModelDirs;
  const asrModelDirs = { sensevoice: asrDirOf(stored?.sensevoice), paraformer: asrDirOf(stored?.paraformer) };
  if (stored == null) {
    const legacy = asrDirOf(cfg.asrModelDir);
    // The old panel reused this field when switching engines. Recover known
    // bundled paths for their original engine; leave custom paths where they were.
    asrModelDirs[bundledAsrFamily(legacy) || asrEngine] = legacy;
  }
  return { ...cfg, asrEngine, asrModelDirs, asrModelDir: asrModelDirs[asrEngine] };
}

const store = require('./config-store').createStore(CFG_FILE, require('electron').safeStorage);
function load() {
  const raw = store.current();
  return withAsrSettings({ ...DEFAULTS, ...raw });
}

function save(patch) {
  const current = load();
  const modelDirs = { ...current.asrModelDirs };
  const engine = asrEngineOf(patch.asrEngine ?? current.asrEngine);
  const updates = { ...(patch.asrModelDirs || {}) };
  if (Object.hasOwn(patch, 'asrModelDir') && !Object.hasOwn(updates, engine)) updates[engine] = patch.asrModelDir;
  for (const key of ['sensevoice', 'paraformer']) {
    if (!Object.hasOwn(updates, key)) continue;
    const dir = asrDirOf(updates[key]);
    const family = bundledAsrFamily(dir);
    if (family && family !== key) throw Error('识别引擎和模型目录不匹配。SenseVoice 留空可用默认模型，Paraformer 请选自己的模型目录。');
    modelDirs[key] = dir;
  }
  const next = withAsrSettings({ ...current, ...patch, asrModelDirs: modelDirs });
  store.save(next);
  return next;
}

const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };

// 把配置摊平成运行时用的路径对象，同时收集"缺什么"
function resolve(cfg = load()) {
  const repo = (cfg.jingyuRepo || '').trim();
  const model = ((cfg.modelDir || '').trim()) || (repo ? path.join(repo, 'model', 'DeepSeek') : '');
  const python = (cfg.pythonPath || '').trim() || process.env.WHALE_PET_PYTHON || 'python';
  const sessions = (cfg.dshSessionsDir || '').trim();

  const problems = [];
  if (!repo) problems.push('还没填鲸语目录（含 server.py 的文件夹）');
  else if (!exists(path.join(repo, 'server.py'))) problems.push(`鲸语目录里找不到 server.py：${repo}`);
  if (!model) problems.push('还没填模型目录');
  else if (!exists(model)) problems.push(`模型目录不存在：${model}`);
  else {
    let hasModel3 = false;
    try { hasModel3 = fs.readdirSync(model).some((f) => f.toLowerCase().endsWith('.model3.json')); } catch {}
    if (!hasModel3) problems.push(`模型目录里没有 *.model3.json：${model}`);
  }
  if (cfg.dshWatch && !sessions) problems.push('开了 DSH 联动但没填会话目录');

  return {
    appRoot: APP_ROOT,
    dataDir: DATA_DIR,
    cfgFile: CFG_FILE,
    repo, model, python, sessions,
    stagePort: Number(cfg.stagePort) || 61942,
    moodPort: Number(cfg.moodPort) || 61943,
    voiceReady: !!(cfg.voicePrepare && cfg.voiceWavDir),
    problems,
    ok: problems.length === 0,
  };
}

module.exports = { APP_ROOT, DATA_DIR, CFG_FILE, DEFAULTS, load, save, resolve, restore:store.restore };

// CosyVoice 3 本地播报服务：常驻进程，只加载一次模型，HTTP 吐出 24 kHz 单声道 WAV。
// 由桌宠壳子（src/main.js 的 ensureCosy）拉起；也能单独跑：
//   node scripts/cosyvoice-server.mjs              # GPU（Windows 上是 Vulkan）
//   COSY_GPU=0 node scripts/cosyvoice-server.mjs   # CPU 基线
// 环境变量：COSY_PORT（默认 61945）、COSY_RUNTIME（默认 data/cosyvoice-runtime）、
//           COSY_IDLE_MS（默认 20 分钟没请求就卸载模型放显存）、COSY_PARENT_PID（父进程没了就自己退）。
//           COSY_QVAC_CONFIG 可给隔离验收指定单独的 SDK 配置文件。
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import runtimeLog from '../src/runtime-log.js';
import localRequest from '../src/local-request.js';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import diagnostics from '../src/runtime-diagnostics.js';

const APP_ROOT = path.resolve(import.meta.dirname, '..');
const RUNTIME = process.env.COSY_RUNTIME || path.join(APP_ROOT, 'data', 'cosyvoice-runtime');
const PORT = Number(process.env.COSY_PORT) || 61945;
const GPU = process.env.COSY_GPU !== '0';
// COSY_IDLE_MS=0 表示永不自动卸载（预热后常驻显存）
const IDLE_MS = process.env.COSY_IDLE_MS === undefined
  ? 20 * 60 * 1000
  : Math.max(0, Number(process.env.COSY_IDLE_MS) || 0);
const PARENT = Number(process.env.COSY_PARENT_PID) || 0;
const LOG = path.join(APP_ROOT, 'data', 'cosyvoice-server.log');
const log=runtimeLog.logger(LOG);
const CONFIG_FILE = path.join(APP_ROOT, 'data', 'config.json');

// 音色克隆：参考录音和原文从桌宠配置里读（每次加载模型时读一次，
// 所以改完 config.json 调一次 POST /reload 就能换音色，不用重启服务）。
function appConfig() {
  try { return JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}

function resolveSetDir() {
  const root = path.join(RUNTIME, 'models', 'sets');
  try {
    for (const name of readdirSync(root)) {
      const dir = path.join(root, name);
      if (existsSync(dir) && readdirSync(dir).some(f => /^cosyvoice3-llm-.*\.gguf$/.test(f))) return dir;
    }
  } catch {}
  return null;
}

function voiceOptions() {
  const cfg = appConfig();
  const ref = String(process.env.COSY_REF ?? cfg.cosyVoiceRef ?? '').trim();
  const refText = String(process.env.COSY_REF_TEXT ?? cfg.cosyVoiceRefText ?? '').trim();
  if (!ref) return { clone: null };
  if (!existsSync(ref)) {
    log('参考录音不存在，回落内置音色：' + ref);
    return { clone: null };
  }
  const setDir = resolveSetDir();
  if (!setDir) return { clone: null };
  const names = readdirSync(setDir);
  const s3tok = names.find(f => f.startsWith('cosyvoice3-s3tok-') && f.endsWith('.gguf'));
  const campplus = names.find(f => f.startsWith('cosyvoice3-campplus-') && f.endsWith('.gguf'));
  if (!s3tok || !campplus) {
    log('模型目录缺少 cosyvoice3-s3tok/campplus，回落内置音色');
    return { clone: null };
  }
  return {
    clone: {
      mode: refText ? 'zero-shot' : 'cross-lingual',
      ref,
      text: refText,
      options: {
        referenceAudioSrc: ref,
        ...(refText ? { promptText: refText } : {}),
        cosyvoice3S3tokModelSrc: path.join(setDir, s3tok),
        cosyvoice3CampplusModelSrc: path.join(setDir, campplus),
      },
    },
  };
}


process.env.QVAC_CONFIG_PATH = process.env.COSY_QVAC_CONFIG || path.join(RUNTIME, 'trial-config.json');
writeFileSync(process.env.QVAC_CONFIG_PATH, JSON.stringify({
  cacheDirectory: path.join(RUNTIME, 'models') + path.sep,
  loggerLevel: 'warn',
}));

const require_ = createRequire(pathToFileURL(path.join(RUNTIME, 'package.json')));
let sdk;
try {
  sdk = await import(pathToFileURL(require_.resolve('@qvac/sdk')).href);
} catch (err) {
  log('SDK 加载失败（请按 README 的回复播报说明，在 data/cosyvoice-runtime 安装 @qvac/sdk）：' + (err?.stack || err));
  process.exit(1);
}
const { loadModel, textToSpeech, unloadModel, cancel, TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0 } = sdk;

let model = null;      // { id, loadMs }
let loadingModel = null;
let last = null;       // 最近一次合成结果
let lastCancellation = null;
let lastUsed = Date.now();

function toWav(samples, rate) {
  const pcm = Int16Array.from(samples);
  const wav = Buffer.alloc(44 + pcm.byteLength);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.byteLength, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(wav, 44);
  return wav;
}

function voiceKey(voice) {
  const hash=createHash('sha256');
  if(voice.clone) hash.update(readFileSync(voice.clone.ref));
  return hash.update(JSON.stringify(voice.clone?.text || '')).digest('hex');
}

async function ensureModel() {
  if (model) return model;
  // 启动时的预加载和第一条请求会同时进来：单飞，别让同一个模型 ID 注册两遍
  if (loadingModel) return loadingModel;
  loadingModel = (async () => {
    const t0 = performance.now();
    const voice = voiceOptions();
    const key=voiceKey(voice);
    if (voice.clone) log('加载本地参考音色');
    const modelId = await loadModel({
      modelSrc: TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0,
      modelType: 'tts',
      modelConfig: {
        ttsEngine: 'cosyvoice3',
        seed: 42,
        ...(GPU ? { useGPU: true, nGpuLayers: 99 } : { useGPU: false }),
        ...(voice.clone?.options ?? {}),
      },
    });
    model = {
      id: modelId, voiceKey:key,
      loadMs: Math.round(performance.now() - t0),
      voice: voice.clone
        ? { mode: voice.clone.mode, ref: path.basename(voice.clone.ref), text: voice.clone.text }
        : { mode: 'baked' },
    };
    log(`模型已加载 ${model.loadMs} ms（gpu=${GPU}，音色=${voice.clone ? '克隆/' + voice.clone.mode + '/' + path.basename(voice.clone.ref) : '内置'}）`);
    return model;
  })().finally(() => { loadingModel = null; });
  return loadingModel;
}

async function dropModel(reason) {
  if (!model) return;
  const m = model;
  model = null;
  try { await unloadModel({ modelId: m.id }); } catch (err) { log('卸载模型失败：' + (err?.message || err)); }
  log('模型已卸载（' + reason + '）');
}

// One running synthesis and one waiting synthesis. Maintenance uses the same lane.
const jobs = [];
let active = null;
function runNext() {
  if (active || !jobs.length) return;
  const job = active = jobs.shift();
  job.signal?.removeEventListener('abort', job.discard);
  Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
    active = null;
    runNext();
  });
}

function enqueue(run, signal) {
  if (signal?.aborted) return Promise.resolve(null);
  if (signal && jobs.some(job => job.signal)) return Promise.reject(Object.assign(new Error('语音合成队列已满'), { statusCode: 429 }));
  return new Promise((resolve, reject) => {
    const job = { run, signal, resolve, reject, discard() {
      const index = jobs.indexOf(job);
      if (index >= 0) jobs.splice(index, 1);
      resolve(null);
    } };
    signal?.addEventListener('abort', job.discard, { once: true });
    jobs.push(job);
    runNext();
  });
}

async function synth(text, emotion, signal) {
  let m = await ensureModel();
  if (m.voiceKey!==voiceKey(voiceOptions())) {
    await dropModel('参考音色已改变');
    m=await ensureModel();
  }
  if (signal.aborted) return null;
  const t0 = performance.now();
  const speech = textToSpeech({ modelId: m.id, text, inputType: 'text', stream: false, emotion });
  let cancelledAt;
  const stop = () => {
    cancelledAt = performance.now();
    if (typeof cancel === 'function' && speech.requestId) {
      void cancel({ requestId: speech.requestId }).catch(() => log('SDK 未确认取消，继续等待当前合成结束'));
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const samples = await speech.buffer;
    if (signal.aborted) return null;
    if (!samples?.length) throw new Error('CosyVoice 没有产出音频');
    const rate = (await speech.sampleRate) ?? 24000;
    const stats = (await speech.stats) ?? null;
    const wav = toWav(samples, rate);
    last = {
      ms: Math.round(performance.now() - t0), seconds: +(samples.length / rate).toFixed(2),
      backendId: stats?.backendId ?? null, backendDevice: stats?.backendDevice ?? null,
      rtf: stats?.realTimeFactor ?? null,
    };
    return { wav, ...last };
  } catch (error) {
    if (!signal.aborted) throw error;
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    lastUsed = Date.now();
    if (cancelledAt != null) {
      // The cancel acknowledgement alone cannot release the native synthesis lane.
      const reason = (await speech.stopReason) ?? null;
      lastCancellation = { waitMs: Math.round(performance.now() - cancelledAt), reason };
      log(`取消合成后等到结束 ${lastCancellation.waitMs} ms（${reason || '无终止原因'}）`);
    }
  }
}

const health = () => ({
  ok: true,
  ready: !!model,
  gpu: GPU,
  port: PORT,
  pid: process.pid,
  modelLoadMs: model?.loadMs ?? null,
  voice: model?.voice ?? { mode: 'idle', configured: !!voiceOptions().clone },
  queue: { synthesizing: Boolean(active?.signal), waiting: jobs.filter(job => job.signal).length },
  lastCancellation,
  last,
});

function sendJson(res, code, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length });
  res.end(buf);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (!localRequest(req)) return sendJson(res, 403, {error:'Local requests only'});
  let privateReply = false;
  try {
    if (req.method === 'GET' && req.url === '/health') return sendJson(res, 200, health());
    if (req.method === 'POST' && req.url === '/unload') {
      await enqueue(() => dropModel('HTTP /unload'));
      return sendJson(res, 200, health());
    }
    if (req.method === 'POST' && req.url === '/reload') {
      // 改完 config.json 的音色后调它：放掉模型，下一次请求按新配置重载
      await enqueue(() => dropModel('HTTP /reload'));
      return sendJson(res, 200, health());
    }
    if (req.method === 'POST' && req.url === '/quit') {
      sendJson(res, 200, { ok: true });
      setTimeout(() => shutdown('HTTP /quit'), 50);
      return;
    }
    if (req.method === 'POST' && req.url === '/tts') {
      const body = JSON.parse((await readBody(req, 1 << 20)) || '{}');
      const { text, emotion } = body;
      privateReply = body.privateReply === true;
      if (typeof text !== 'string' || !text.trim()) return sendJson(res, 400, { error: 'text 不能为空' });
      const controller = new AbortController();
      const disconnect = () => { if (!res.writableFinished) controller.abort(); };
      res.once('close', disconnect);
      if (res.destroyed) disconnect();
      const result = await enqueue(() => controller.signal.aborted ? null
        : synth([...text.trim()].slice(0, 400).join(''), typeof emotion === 'string' ? emotion : 'neutral', controller.signal), controller.signal)
        .finally(() => res.removeListener('close', disconnect));
      if (!result || controller.signal.aborted || res.destroyed) return;
      log(`合成 ${result.seconds}s 音频用了 ${result.ms} ms（backendId=${result.backendId}）`);
      const backend = diagnostics.cosyBackend(result);
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': result.wav.length,
        ...(model?.voiceKey ? {'x-cosy-voice':model.voiceKey} : {}),
        ...(backend ? { 'x-cosy-backend': backend } : {}) });
      res.end(result.wav);
      return;
    }
    sendJson(res, 404, { error: 'unknown route' });
  } catch (err) {
    const message = privateReply ? '本地看图播报未完成' : String(err?.message || err);
    log('请求失败：' + (privateReply ? message : err?.stack || err));
    if (res.destroyed) return;
    if (!res.headersSent) sendJson(res, err.statusCode === 429 ? 429 : 500, { error: message });
    else res.destroy();
  }
});

let quitting = false;
async function shutdown(reason) {
  if (quitting) return;
  quitting = true;
  log('退出：' + reason);
  try { server.close(); } catch {}
  await enqueue(() => dropModel('shutdown')).catch(() => {});
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// 父进程没了就别继续占显存
if (PARENT) {
  setInterval(() => {
    try { process.kill(PARENT, 0); } catch { shutdown('父进程已退出'); }
  }, 5000).unref();
}

// 长时间没人说话就把模型放掉，显存还给别的程序（COSY_IDLE_MS=0 时下面这段不生效）
setInterval(() => {
  if (IDLE_MS > 0 && model && Date.now() - lastUsed > IDLE_MS) enqueue(() => dropModel('空闲超时')).catch(() => {});
}, 30000).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log(`端口 ${PORT} 已被占用，已有实例在跑，本进程退出`);
    process.exit(0);
  }
  log('HTTP 服务出错：' + (err?.stack || err));
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  log(`监听 127.0.0.1:${PORT}（gpu=${GPU}，空闲卸载=${IDLE_MS > 0 ? Math.round(IDLE_MS / 60000) + ' 分钟' : '关闭'}），开始加载模型`);
  ensureModel().catch((err) => {
    log('模型加载失败：' + (err?.stack || err));
    model = null;
  });
});

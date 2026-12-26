'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

function untilAbort(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener('abort', aborted, { once: true });
    const clear = () => signal.removeEventListener('abort', aborted);
    promise.then(value => { clear(); resolve(value); }, error => { clear(); reject(error); });
  });
}

// 本地识别进程的模型家族是 FunASR 的 SenseVoice，运行时是 sherpa-onnx（纯 ONNX，无 torch）。
// 日志与界面统一显示 ASR_LABEL，避免把「FunASR（家族）」当成「正在运行的引擎」。
// 可用引擎：sensevoice（默认，整句解码）/ paraformer（整句，需自备模型目录）。
const ASR_LABEL = 'sherpa-onnx SenseVoice';
const PARA_LABEL = 'sherpa-onnx Paraformer';
const ENGINES = { sensevoice: ASR_LABEL, paraformer: PARA_LABEL };

function engineLabel(engine) {
  return ENGINES[engine] || ASR_LABEL;
}

function createLocalAsr({ python, log = () => {}, idleMs = 300000, engine = 'sensevoice', modelDir = '', threads = 2 }) {
  let worker, idle, serial = 0;
  const opt = { engine, modelDir, threads };
  const valueOf = (name) => (typeof opt[name] === 'function' ? opt[name]() : opt[name]);
  // 配置可能随面板改动而变化，所以每次拉起子进程时再解析一次。
  function resolved() {
    const eng = String(valueOf('engine') || 'sensevoice');
    const dir = String(valueOf('modelDir') || '');
    const thr = Number(valueOf('threads'));
    return { eng, dir, thr: Number.isFinite(thr) && thr > 0 ? Math.round(thr) : 2, label: engineLabel(eng) };
  }
  const failed = () => Error(`本地 ${resolved().label} 识别失败，请检查模型和运行库`);

  function keepWarm(session) {
    if (worker !== session || session.task) return;
    clearTimeout(idle);
    idle = setTimeout(() => end(session, Error('本地识别已空闲')), idleMs);
    idle.unref();
  }

  function finish(session, message, error) {
    const task = session.task;
    if (!task) return;
    session.task = null;
    clearTimeout(task.timer);
    if (error) task.reject(error);
    else task.resolve({ text: message.text.trim(), decodeMs: message.decodeMs });
    task.drained();
    keepWarm(session);
  }

  function end(session, error) {
    if (worker !== session) return;
    worker = null;
    clearTimeout(idle);
    clearTimeout(session.startup);
    session.rejectReady(error);
    finish(session, null, error);
    session.lines.close();
    session.child.stdin.destroy();
    session.child.kill();
  }

  function ensure() {
    const r = resolved();
    const executable = python();
    const key = JSON.stringify([executable, r.eng, r.dir, r.thr]);
    if (worker?.key === key) return worker;
    if (worker) end(worker, Error('本地识别设置已更改'));
    const args = ['-B', path.join(__dirname, '..', 'scripts', 'transcribe-local.py'), '--serve', '--engine', r.eng, '--threads', String(r.thr)];
    if (r.dir) args.push('--model-dir', r.dir);
    const child = spawn(executable, args, {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const session = worker = { child, lines, loaded: false, task: null, label: r.label, key };
    session.ready = new Promise((resolve, reject) => { session.resolveReady = resolve; session.rejectReady = reject; });
    session.startup = setTimeout(() => end(session, Error(`本地 ${r.label} 加载超时`)), 15000);
    lines.on('line', line => {
      if (worker !== session) return;
      let message;
      try { message = JSON.parse(line); } catch { return end(session, failed()); }
      if (message.type === 'ready' && !session.loaded) {
        session.loaded = true;
        clearTimeout(session.startup);
        session.resolveReady();
        keepWarm(session);
        if (Number.isFinite(message.loadMs)) log(`${session.label} 本地模型加载 ${message.loadMs} ms`);
        return;
      }
      if (session.task?.id !== message.id || !session.task) return;
      if (message.type === 'result' && typeof message.text === 'string') finish(session, message);
      else finish(session, null, failed());
    });
    child.on('error', () => end(session, failed()));
    child.on('exit', () => end(session, failed()));
    child.stdin.on('error', () => end(session, failed()));
    child.stderr.on('data', chunk => { if (worker === session) log(`${session.label}: ` + String(chunk).trim().slice(0, 400)); });
    return session;
  }

  return {
    async prewarm() {
      const session = ensure();
      await session.ready;
      keepWarm(session);
    },
    stop() { if (worker) end(worker, Error('本地识别已停止')); },
    async transcribe(pcm, signal) {
      const audio = Buffer.from(pcm);
      if (audio.length < 512 || audio.length > 5_000_000 || audio.length % 4) throw failed();
      signal.throwIfAborted();
      const session = ensure(), hot = session.loaded;
      await untilAbort(session.ready, signal);
      // An interrupted consumer stops immediately. Allow the one local decode
      // to drain before sending newer audio, and never reuse its result.
      while (session.task) await untilAbort(session.task.done, signal);
      signal.throwIfAborted();
      if (worker !== session) throw failed();
      clearTimeout(idle);
      const id = serial = serial % 0xffffffff + 1;
      const task = session.task = { id };
      task.done = new Promise(resolve => { task.drained = resolve; });
      const response = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
      task.timer = setTimeout(() => end(session, Error(`本地 ${session.label} 转写超时`)), 30000);
      const header = Buffer.alloc(8);
      header.writeUInt32LE(id); header.writeUInt32LE(audio.length, 4);
      const result = untilAbort(response, signal);
      session.child.stdin.write(header);
      session.child.stdin.write(audio);
      return { ...await result, hot };
    },
  };
}

module.exports = { createLocalAsr, ASR_LABEL, ENGINES, engineLabel };

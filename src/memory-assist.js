'use strict';

const { spawn, execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');
const { isBriefSocial, recentTurnsOf, MAX_RECENT_TURNS } = require('./memory');

function createEncoder(python, directory, log) {
  const script = join(__dirname, '..', 'scripts', 'memory-embedding.py');
  let worker, idle;
  let sequence = 0;
  const installed = () => ['ready-v1', 'model_int8.onnx', 'tokenizer.json', 'runtime/onnxruntime', 'runtime/tokenizers']
    .every(name => existsSync(join(directory, name)));

  function stop() {
    clearTimeout(idle);
    worker?.end(new Error('本地向量进程已关闭'));
  }

  function start() {
    if (worker) return worker;
    const child = spawn(python(), ['-B', '-u', script, 'serve', directory], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const session = worker = { child };
    const output = createInterface({ input: child.stdout });
    const timer = setTimeout(() => session.end(new Error('本地向量模型加载超时')), 12000);
    session.ready = new Promise((resolve, reject) => {
      session.end = error => {
        if (worker === session) worker = undefined;
        clearTimeout(timer);
        session.pending?.reject(error);
        reject(error);
        output.close();
        if (!child.killed) child.kill();
      };
      output.on('line', line => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.ready) { session.loaded = true; clearTimeout(timer); resolve(); return; }
        if (message.id !== session.pending?.id) return;
        if (Array.isArray(message.vectors)) session.pending.resolve(message.vectors);
        else session.pending.reject(new Error('本地向量计算失败'));
      });
      child.once('error', session.end);
      child.once('exit', () => session.end(new Error('本地向量进程退出')));
      child.stdin.on('error', session.end);
    });
    return session;
  }

  async function encode(texts, query) {
    if (!installed()) return null;
    const session = start();
    if (session.busy) return null;
    session.busy = true;
    clearTimeout(idle);
    let timeout;
    try {
      await session.ready;
      if (worker !== session) return null;
      return await new Promise((resolve, reject) => {
        const id = ++sequence;
        session.pending = { id, resolve, reject };
        timeout = setTimeout(() => session.end(new Error('本地向量计算超时')), 8000);
        session.child.stdin.write(JSON.stringify({ id, texts, query }) + '\n');
      });
    } finally {
      clearTimeout(timeout);
      session.pending = undefined;
      session.busy = false;
      if (worker === session) idle = setTimeout(stop, 120000);
    }
  }

  return {
    installed,
    warm: () => Boolean(worker?.loaded),
    stop,
    encode,
    install() {
      stop();
      return new Promise((resolve, reject) => {
        execFile(python(), ['-B', script, 'install', directory], { windowsHide: true, timeout: 540000 }, error => {
          if (error) {
            log('本地向量模型安装失败：' + (error.code || error.name));
            reject(new Error('模型安装失败，请检查 Python 和网络后重试'));
          } else resolve();
        });
      });
    },
  };
}

function createMemoryAssist({ store, config, python, directory, isBusy, extract, notify, changed, log }) {
  const encoder = createEncoder(python, directory, log);
  let installing = false, indexing = false, extraction, closed = false, kickTimer, periodic;
  let vectorError = '', extractionError = '', vectorRetryAfter = 0;
  const vectorOn = () => config().memoryVectors !== false;
  const autoOn = () => config().memoryAuto === true;

  function status() {
    const settings = config();
    const idleExtractOn = settings.memoryIdleExtract !== false;
    return {
      ...store.assistStatus(settings.memoryDailyLimit, idleExtractOn), idleExtractOn,
      recentUsage: store.recentUsage?.(), recentTurns: recentTurnsOf(settings.memoryRecentTurns), maxRecentTurns: MAX_RECENT_TURNS,
      vectorOn: vectorOn(), autoOn: autoOn(), installed: encoder.installed(),
      installing, indexing, extracting: Boolean(extraction), vectorError, extractionError,
    };
  }

  function update() { if (!closed) notify(status()); }

  async function index() {
    if (indexing || installing || Date.now() < vectorRetryAfter || !vectorOn() || !encoder.installed()) return;
    const facts = store.pendingVectors();
    if (!facts.length) return;
    indexing = true;
    update();
    try {
      const vectors = await encoder.encode(facts.map(fact => [fact.topic, fact.value, fact.tags].filter(Boolean).join('。')), false);
      if (!closed && vectorOn() && vectors) {
        store.saveVectors(facts, vectors);
        vectorError = '';
      }
    } catch (error) {
      vectorRetryAfter = Date.now() + 60000;
      vectorError = '向量索引暂时无法更新，仍可按关键词查找。';
      log('向量索引失败：' + (error.code || error.message));
    } finally {
      indexing = false;
      update();
      if (!closed && vectorOn() && store.pendingVectors().length) schedule();
    }
  }

  async function runExtraction(manual = false) {
    if (closed || extraction || isBusy() || (!manual && !autoOn())) return false;
    const settings = config();
    const allowPartial = settings.memoryIdleExtract !== false;
    const state = store.assistStatus(settings.memoryDailyLimit, allowPartial);
    if (!state.queued || state.daily >= state.dailyLimit || (!manual && !state.autoReady)) return false;
    if (!settings.chatConnection) {
      extractionError = '请先在「设置 → 对话模型」保存连接。';
      update();
      return false;
    }
    const job = store.reserveExtraction(manual, state.dailyLimit, allowPartial);
    if (!job) { extractionError = ''; update(); return false; }
    const controller = extraction = new AbortController();
    extractionError = '';
    update();
    try {
      const facts = await extract(job.inputs, controller.signal, { events: job.events });
      if (closed) return false;
      const saved = store.finishExtraction(job, controller.signal.aborted ? null : facts);
      if (saved) { changed(); schedule(); }
      return !controller.signal.aborted;
    } catch (error) {
      if (!closed) store.finishExtraction(job, null);
      if (!controller.signal.aborted) {
        extractionError = '整理未完成，请检查聊天模型连接。';
        log('记忆整理失败：' + (error.code || error.name));
      }
      return false;
    } finally {
      extraction = undefined;
      update();
    }
  }

  function tick() {
    if (closed || isBusy()) return;
    index().catch(error => log('向量任务失败：' + (error.code || error.name)));
    runExtraction().catch(error => log('整理任务失败：' + (error.code || error.name)));
  }

  function schedule() {
    if (closed || kickTimer) return;
    kickTimer = setTimeout(() => { kickTimer = undefined; tick(); }, 1600);
  }

  return {
    status,
    schedule,
    start() { schedule(); periodic = setInterval(tick, 30000); },
    stop() {
      closed = true;
      clearTimeout(kickTimer);
      clearInterval(periodic);
      extraction?.abort();
      encoder.stop();
    },
    configChanged(setting) {
      if (setting === 'events') extraction?.abort();
      if (setting === 'auto' && !autoOn()) extraction?.abort();
      if (setting === 'vectors' && !vectorOn()) encoder.stop();
      update();
      schedule();
    },
    async install() {
      if (installing || encoder.installed()) return;
      installing = true;
      vectorError = '';
      update();
      try {
        await encoder.install();
        vectorRetryAfter = 0;
      } catch (error) {
        vectorError = error.message;
        throw error;
      } finally {
        installing = false;
        update();
        schedule();
      }
    },
    runExtraction,
    async query(input, signal) {
      if (!vectorOn() || !encoder.installed() || indexing || Date.now() < vectorRetryAfter ||
          input.trim().length < 3 || isBriefSocial(input) ||
          !store.hasVectors()) return null;
      const budget = encoder.warm() ? 220 : 950;
      const task = encoder.encode([input], true).then(result => result?.[0] || null).catch(() => {
        vectorRetryAfter = Date.now() + 60000;
        return null;
      });
      return Promise.race([task, wait(budget, null, { signal }).catch(() => null)]);
    },
  };
}

module.exports = { createMemoryAssist };

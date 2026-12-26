'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { createScreenWatch, DURATIONS } = require('./screen-watch');

const PREVIEW_MS = 90_000;
const RESULT_MS = 300_000;
const GAP_MS = 8_000;
const MANUAL_WATCH_GAP_MS = 2000;
const DEFAULT_LIMIT = 20;
const localDay = time => {
  const d = new Date(time);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
};
const validLimit = n => Number.isInteger(n) && n >= 1 && n <= 50;

function quotaStatus(usage, limit) {
  const { count: used = 0, manual: manualUsed = 0, automatic: automaticUsed = 0 } = usage || {};
  const legacyUsed = used - manualUsed - automaticUsed;
  const automaticLimit = Math.floor(limit / 2);
  const manualRemaining = Math.max(0, limit - used);
  // Older records only store the total. Treat the unknown requests as automatic
  // when enforcing its cap, while keeping all remaining requests available to the user.
  const automaticRemaining = Math.max(0, Math.min(manualRemaining, automaticLimit - automaticUsed - legacyUsed));
  return { used, manualUsed, automaticUsed, legacyUsed, automaticLimit, manualRemaining, automaticRemaining };
}

function screenBudget(file, now = Date.now) {
  function read() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const saved = JSON.parse(raw);
    if (!Number.isSafeInteger(saved?.lastAt) || saved.lastAt < 0 ||
        !Number.isSafeInteger(saved.count) || saved.count < 1 || saved.count > 50) throw Error('invalid usage');
    if (Object.hasOwn(saved, 'manual') || Object.hasOwn(saved, 'automatic')) {
      const { manual, automatic } = saved;
      if (!Number.isSafeInteger(manual) || manual < 0 || !Number.isSafeInteger(automatic) || automatic < 0 ||
          manual + automatic > saved.count) throw Error('invalid usage');
    }
    return saved;
  }
  const today = (saved, time) => saved && localDay(saved.lastAt) === localDay(time) ? saved : null;
  return {
    status(limit) { try { return quotaStatus(today(read(), now()), limit); } catch { return null; } },
    remainingGap(gap) {
      try {
        const saved = read();
        return saved ? Math.min(gap, Math.max(0, gap - (now() - saved.lastAt))) : 0;
      } catch { throw Error('无法读取看图用量，请检查桌宠数据目录。'); }
    },
    reserve(limit, { automatic = false, gap = GAP_MS } = {}) {
      const time = now();
      let saved;
      try { saved = read(); } catch { throw Error('无法读取看图用量，请检查桌宠数据目录。'); }
      const quota = quotaStatus(today(saved, time), limit);
      if (!quota.manualRemaining) throw Error('已到今日看图上限。');
      if (automatic && !quota.automaticRemaining) throw Error('已到今日主动陪看上限。');
      if (saved && time - saved.lastAt < gap) throw Error(`两次看图至少间隔 ${gap / 1000} 秒，请稍等再发。`);
      const temp = file + '.tmp';
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(temp, JSON.stringify({ lastAt: time, count: quota.used + 1,
          manual: quota.manualUsed + (automatic ? 0 : 1), automatic: quota.automaticUsed + (automatic ? 1 : 0) }));
        fs.renameSync(temp, file);
      } catch {
        try { fs.unlinkSync(temp); } catch {}
        throw Error('无法保存看图用量，本次未发送。');
      }
    },
  };
}

function createScreenObservation({ settings, budget, list, capture, open, changed, canWatchReply, prepareWatchReply, now = Date.now }) {
  let choices = new Map(), choiceRevision = 0, revision = 0, timer, pending, preview, active, completed, answer = '', error = '', notice = '';
  const options = () => {
    const { enabled, limit, destination } = settings();
    return { enabled, limit: validLimit(limit) ? limit : DEFAULT_LIMIT, destination };
  };
  const sharing = () => watcher.running || pending?.phase === 'sharing';
  const state = () => {
    const opts = options();
    return { ...opts, revision, choiceRevision, quota: budget.status(opts.limit),
      phase: pending?.phase || (active ? 'responding' : preview ? 'preview' : answer ? 'done' : 'idle'),
      previewId: preview?.id, answer, error, notice, interruptible: active?.watch?.automatic === true, watch: watcher.state() };
  };
  const publish = () => { revision++; changed(state()); };
  const clearTimer = () => { clearTimeout(timer); timer = undefined; };
  const watcher = createScreenWatch({
    list, open, now, update: publish, end: note => revoke(false, note),
    ready(automatic, owner) {
      if ((active && (automatic || !active.watch?.automatic)) || !canWatchReply?.(automatic, owner)) return false;
      if (!automatic) return true;
      const { enabled, destination, limit } = options();
      // An early dispatch would fail the shared request gap and consume the
      // longer commentary cooldown even though no request was sent.
      return enabled && !!destination && budget.status(limit)?.automaticRemaining > 0 &&
        budget.remainingGap(GAP_MS) === 0;
    },
    async waitToAsk(signal) {
      const remaining = budget.remainingGap(MANUAL_WATCH_GAP_MS);
      if (remaining) await wait(remaining, undefined, { signal });
    },
    submit(frame, question, { sessionId, automatic, earlier, context, contextAt, events, reaction, change, fromDesktop, owner }) {
      const { limit } = enabled();
      const launch = prepareWatchReply(automatic, owner);
      budget.reserve(limit, { automatic, gap: automatic ? GAP_MS : MANUAL_WATCH_GAP_MS });
      const task = beginReply();
      task.watch = { sessionId, question, automatic, at: frame.at, contextAt };
      task.fromDesktop = fromDesktop;
      launch({ task, owner, image: frame.url, question, automatic, watching: true, earlier, currentAt: frame.at, context, events, reaction, change });
    },
  });
  function revoke(dropChoices = true, note = '') {
    const watched = watcher.stop();
    const before = watched || pending || preview || active || completed || notice || note || (dropChoices && choices.size);
    const abort = [pending?.controller, active?.controller, completed?.controller];
    if (dropChoices && choices.size) { choices = new Map(); choiceRevision++; }
    pending = preview = active = completed = undefined; answer = error = '';
    notice = note;
    clearTimer();
    if (before) publish();
    for (const controller of abort) controller?.abort();
  }
  function enabled() {
    const opts = options();
    if (!opts.enabled) throw Error('请先开启看一眼。');
    if (!opts.destination) throw Error('请先保存支持看图的 DeepSeek 连接。');
    return opts;
  }
  function start(phase, dropChoices) {
    enabled();
    if (active) throw Error('正在回复上一张画面。');
    revoke(dropChoices);
    const work = pending = { phase, controller: new AbortController() };
    publish();
    return work;
  }
  async function process(phase, dropChoices, run) {
    const work = start(phase, dropChoices);
    try { return await run(work); }
    finally { if (pending === work) { pending = undefined; publish(); } }
  }
  function current(work) {
    if (pending !== work) throw Error('这次取画面已取消。');
    enabled();
  }
  function approved(id) {
    if (!preview || preview.id !== id || preview.expires <= now()) throw Error('预览已失效，请重新预览。');
    return preview;
  }
  function readQuestion(input) {
    if (typeof input !== 'string' || input.length > 500) throw Error('看图问题最多可填 500 个字符。');
    return input.trim() || '主人想请你看看，这一帧里有什么值得注意的？';
  }
  function beginReply() {
    completed?.controller.abort();
    completed = undefined; answer = error = '';
    clearTimer();
    return active = { controller: new AbortController() };
  }
  function cancelReply() {
    const running = active, done = completed;
    if (!running && !done) return;
    active = completed = undefined;
    answer = error = '';
    clearTimer();
    publish();
    running?.controller.abort();
    done?.controller.abort();
  }
  function isCurrent(task) {
    return active === task && !task.controller.signal.aborted && (!task.watch || watcher.isCurrent(task.watch.sessionId));
  }
  function cancelAutomatic() {
    if (active?.watch?.automatic) cancelReply();
  }
  return {
    state, publish, revoke, cancelReply, cancelAutomatic, isCurrent,
    changeTopic: watcher.changeTopic,
    get watchId() { return watcher.id; },
    get recentQuestion() { return watcher.recentQuestion; },
    get watching() { return watcher.running; },
    get sharing() { return sharing(); },
    displayRemoved(id) {
      if (String(id) === (watcher.displayId || pending?.displayId)) revoke(true, '共享的显示器已断开。');
    },
    async startDisplay(id, { automatic = false } = {}) {
      if (sharing()) throw Error('正在共享，请先结束当前共享。');
      if (!Number.isInteger(id) || id === -1 || id === -10) throw Error('无法确定当前显示器，请在「屏幕陪看」页手动选择。');
      const work = start('sharing', true);
      work.displayId = String(id);
      try {
        const screens = await list('screen');
        if (pending !== work) return false;
        current(work);
        const matches = screens.filter(item => item.display_id === work.displayId);
        if (matches.length !== 1) throw Error('无法确定当前显示器，请在「屏幕陪看」页手动选择。');
        const source = matches[0];
        const title = `显示器 ${screens.indexOf(source) + 1} · ${source.name}`;
        pending = undefined;
        return watcher.start({ id: source.id, name: source.name, title, kind: 'screen', displayId: work.displayId },
          null, now(), { automatic, minutes: 30 });
      } catch (error) {
        if (pending !== work) return false;
        throw error;
      } finally {
        if (pending === work) { pending = undefined; publish(); }
      }
    },
    refresh(kind = 'window') {
      if (!['window', 'screen'].includes(kind)) throw Error('请选择窗口或显示器。');
      return process('listing', true, async work => {
        const sources = await list(kind);
        current(work);
        return sources.slice(0, 120).map((source, i) => {
          const id = randomUUID();
          const title = kind === 'screen' ? `显示器 ${i + 1} · ${source.name}` : source.name;
          choices.set(id, { id: source.id, name: source.name, title, kind,
            displayId: kind === 'screen' ? source.display_id : undefined });
          return { id, title: title.slice(0, 180) };
        });
      });
    },
    preview(choiceId) {
      const choice = choices.get(choiceId);
      if (!choice) throw Error('请刷新窗口列表并重新选择。');
      return process('capturing', false, async work => {
        const image = await capture(choice, work.controller.signal);
        current(work);
        const id = randomUUID(), capturedAt = now();
        preview = { id, image, source: choice, capturedAt, expires: capturedAt + PREVIEW_MS };
        timer = setTimeout(() => { if (preview?.id === id) revoke(false); }, PREVIEW_MS);
        timer.unref?.();
        return { id, url: image.url, width: image.width, height: image.height, bytes: image.bytes,
          title: choice.title.slice(0, 180), capturedAt };
      });
    },
    consume(id, input) {
      const { limit } = enabled();
      const { image } = approved(id);
      const question = readQuestion(input);
      budget.reserve(limit);
      preview = undefined;
      const task = beginReply();
      publish();
      return { task, image: image.url, question };
    },
    watchStart(id, automatic, minutes) {
      enabled();
      if (typeof automatic !== 'boolean' || !DURATIONS.includes(minutes)) throw Error('请选择陪看方式与时长。');
      const { image, source, capturedAt } = approved(id);
      preview = undefined;
      clearTimer();
      return watcher.start(source, image, capturedAt, { automatic, minutes });
    },
    watchAsk(input, options) {
      const { limit } = enabled();
      const question = readQuestion(input);
      if (!watcher.running) throw Error(pending?.phase === 'sharing' ? '共享画面尚未就绪，请稍后再问。' : '请先开始陪看。');
      const quota = budget.status(limit);
      if (!quota) throw Error('无法读取看图用量，请检查桌宠数据目录。');
      if (!quota.manualRemaining) throw Error('已到今日看图上限。');
      return watcher.ask(question, { ...options, onStart() { if (active?.watch?.automatic || completed) cancelReply(); } });
    },
    watchComposing(value) { watcher.composing(value === true); },
    watchMode(value) {
      if (typeof value !== 'boolean') return;
      watcher.setAutomatic(value);
      if (!value) cancelAutomatic();
    },
    watchView(since) { return watcher.latest(Number.isFinite(since) ? since : 0); },
    acceptScene(task, scene, emotion) {
      return isCurrent(task) && task.watch?.automatic && watcher.acceptScene(task.watch.sessionId, scene, task.watch.at, emotion);
    },
    deliver(task, text) {
      if (!isCurrent(task)) return;
      answer = text;
      if (task.watch) watcher.record(task.watch.sessionId, task.watch.question, text, task.watch.automatic, task.watch.contextAt, task.presented===true);
      task.presented=true;
      publish();
    },
    finish(task, message = '') {
      if (active !== task) return;
      active = undefined;
      completed = task;
      error = message;
      timer = setTimeout(cancelReply, RESULT_MS);
      timer.unref?.();
      publish();
    },
  };
}

module.exports = { createScreenObservation, screenBudget, validLimit, DEFAULT_LIMIT, PREVIEW_MS };

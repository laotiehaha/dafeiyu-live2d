'use strict';

const { randomUUID } = require('node:crypto');
const { distinctScene, observeScene } = require('./screen-scenes');
const SAMPLE_MS = 1000;
const HISTORY_MS = 90_000;
const REACTION_MS = 40_000;
const COMMENT_GAP_MS = 30_000;
const DURATIONS = [15, 30, 60];
const AUTO_QUESTION = '和主人一起看画面。先核对当前画面的证据，再决定要不要接话。';
const COMPARE = /刚才|刚刚|变化|发生|之前|对比|怎么变|变成|上一|那[一两]?[把局幕轮]|前后|回放|earlier|what changed/iu;

function createScreenWatch({ list, open, ready, submit, waitToAsk, update, end, now = Date.now, interval = SAMPLE_MS }) {
  let session;

  function stop() {
    if (!session) return false;
    const old = session;
    session = undefined;
    clearTimeout(old.tick);
    clearTimeout(old.expiry);
    old.controller.abort();
    old.reader?.close();
    old.frames.length=old.reviewed.length=old.lines.length=old.events.length=0;
    old.spokenScenes.clear();
    old.baseline=old.previousSample=undefined;
    return true;
  }

  function current(watch) {
    if (session !== watch) return false;
    if (now() < watch.until) return true;
    end('陪看时间到了。');
    return false;
  }

  function schedule(watch) {
    watch.tick = setTimeout(() => { watch.sampling = sample(watch); }, watch.delay || interval);
    watch.delay=interval;
    watch.tick.unref?.();
  }

  function remember(watch, frame) {
    const at = now();
    const previous = watch.frames.at(-1);
    if (!previous || distinctScene(previous.sample, frame.sample) || at - previous.at >= 15_000) {
      watch.frames = [...watch.frames.filter(item => item.at >= at - HISTORY_MS), { ...frame, at }].slice(-5);
    }
    return { ...frame, at };
  }

  function earlierFrame(watch, latest) {
    const recent = watch.frames.filter(frame => frame.at < latest.at && frame.at >= latest.at - HISTORY_MS);
    return recent.findLast(frame => distinctScene(frame.sample, latest.sample));
  }

  function dispatch(watch, frame, question, { automatic = false, earlier, change, fromDesktop, owner } = {}) {
    const lookingBack = !automatic && COMPARE.test(question);
    const events = lookingBack ? recentEvents(watch, frame.at) : [];
    const latestEvent = events.at(-1);
    if (lookingBack) earlier = earlierFrame(watch, frame);
    const reaction = latestEvent && !latestEvent.reacted && frame.at - latestEvent.at <= REACTION_MS
      ? latestEvent.reaction : undefined;
    const context = watch.lines.filter(line => line.question && frame.at - line.contextAt <= HISTORY_MS).slice(-2);
    const contextAt = Math.min(frame.at, earlier?.at ?? frame.at, events[0]?.at ?? frame.at,
      ...context.map(line => line.contextAt));
    submit(frame, question, { sessionId: watch.id, automatic, earlier, change, fromDesktop, owner, context, contextAt, reaction,
      events: events.map(({ kind, evidence, at }) => ({ kind, evidence, at })) });
    if (!automatic) dismissReaction();
    watch.used++;
    if (automatic) {
      watch.lastAutoAt = now();
      watch.reviewed = [...watch.reviewed, { at: frame.at, sample: frame.sample }].slice(-4);
    }
    watch.baseline = frame.sample;
    watch.previousSample = undefined;
    update();
  }

  function recentEvents(watch, at) {
    watch.events = watch.events.filter(event => at - event.at <= HISTORY_MS);
    return watch.events;
  }

  function isCurrent(id) {
    return !!session && session.id === id && current(session);
  }

  function dismissReaction() {
    for (const event of session?.events || []) event.reacted = true;
  }

  async function sample(watch) {
    if (!current(watch)) return;
    recentEvents(watch, now());
    if (watch.asking) { schedule(watch); return; }
    try {
      if (now() >= watch.nextProbe) {
        watch.nextProbe = now() + 5000;
        const sources = await list(watch.source.kind);
        if (!current(watch)) return;
        const source = sources.find(item => item.id === watch.source.id &&
          (!watch.source.displayId || item.display_id === watch.source.displayId));
        if (!source) { end('共享来源已关闭或断开。'); return; }
        if (source.name !== watch.source.name) { watch.source = { ...watch.source, name: source.name }; update(); }
      }
      const low = await watch.reader.read(true);
      if (!current(watch)) return;
      const change=observeScene(watch,low.sample,now(),interval);
      const checkpoint = watch.frames.at(-1);
      const changed = !checkpoint || distinctScene(checkpoint.sample, low.sample);
      const alreadyReviewed = watch.reviewed.some(frame => now() - frame.at < HISTORY_MS && !distinctScene(frame.sample, low.sample));
      const commentary = change && !alreadyReviewed && watch.automatic && !watch.composing && !watch.asking &&
        now() - watch.lastAutoAt >= COMMENT_GAP_MS && ready(true);
      const briefScene=change && changed && checkpoint && !distinctScene(checkpoint.sample,watch.baseline);
      if (!briefScene && !commentary && (!changed || (checkpoint && now() - checkpoint.at < 1900)) &&
          checkpoint && now() - checkpoint.at < 15_000) { watch.failures = 0; return; }
      const frame = await watch.reader.read();
      if (!current(watch)) return;
      watch.failures = 0;
      const earlier = earlierFrame(watch, { ...frame, at: now() });
      const latest = remember(watch, frame);
      if (commentary && earlier && !distinctScene(low.sample, frame.sample) &&
          watch.automatic && !watch.asking && !watch.composing && ready(true)) {
        try { dispatch(watch, latest, AUTO_QUESTION, { automatic: true, earlier, change }); }
        catch { watch.lastAutoAt = now(); }
      }
    } catch {
      if (current(watch) && ++watch.failures >= 3) end('共享画面已中断，请重新选择来源。');
    } finally {
      if (session === watch) schedule(watch);
    }
  }

  return {
    get running() { return Boolean(session); },
    get id() { return session?.id; },
    get displayId() { return session?.source.displayId; },
    get recentQuestion() {
      return session?.questionAt != null && now() - session.questionAt <= HISTORY_MS;
    },
    changeTopic() {
      if (session) session.questionAt = undefined;
      dismissReaction();
    },
    state() {
      if (!session) return undefined;
      const { source, until, used, automatic, asking, reader, lines } = session;
      const title = source.kind === 'screen' && source.title ? source.title : source.name;
      return { title: title.slice(0, 180), kind: source.kind, until, used, automatic, asking,
        starting: !reader, lines: lines.map(({ question, text, at }) => ({ question, text, at })) };
    },
    async start(source, image, at, { automatic, minutes }) {
      stop();
      const duration = minutes * 60_000;
      const watch = session = { id: randomUUID(), source, baseline: image?.sample, automatic, used: 0, lastAutoAt: -Infinity,
        controller: new AbortController(), until: now() + duration, nextProbe: now() + 5000,
        frames: image ? [{ ...image, at }] : [], lines: [], events: [], reviewed: [], spokenScenes: new Set(), failures: 0 };
      watch.expiry = setTimeout(() => { if (session === watch) end('陪看时间到了。'); }, duration);
      watch.expiry.unref?.();
      update();
      // The display shortcut opens only one live stream. Seed it locally before
      // marking it ready, without publishing a sendable single-frame preview.
      let reader;
      try {
        reader = await open(source, watch.controller.signal);
        if (!current(watch)) return false;
        if (!image) {
          const first = await reader.read();
          if (!current(watch)) return false;
          watch.baseline = first.sample;
          remember(watch, first);
        }
        watch.reader = reader;
        schedule(watch);
        update();
        return true;
      } catch {
        if (current(watch)) end('无法开始共享，请重新预览来源。');
        return false;
      } finally {
        if (reader && !watch.reader) reader.close();
      }
    },
    stop,
    isCurrent,
    dismissReaction,
    composing(value) { if (session) session.composing = value; },
    setAutomatic(value) {
      if (!session) throw Error('请先开始陪看。');
      session.automatic = value;
      session.previousSample = undefined;
      update();
    },
    latest(since) {
      const frame = session?.frames.at(-1);
      if (!frame || frame.at <= since) return undefined;
      return { url: frame.url, at: frame.at };
    },
    record(id, question, text, automatic, contextAt = now(), replace=false) {
      if (!isCurrent(id)) return;
      if (!automatic) session.questionAt = now();
      if (replace && automatic && session.lines.at(-1)?.question==='') session.lines.pop();
      session.lines = [...session.lines, { question: automatic ? '' : question, text, at: now(), contextAt }].slice(-6);
    },
    acceptScene(id, scene, at, emotion) {
      if (!isCurrent(id) || !scene?.evidence || session.spokenScenes.has(scene.key)) return false;
      session.spokenScenes.add(scene.key);
      const reaction = ['happy', 'excited', 'proud', 'playful'].includes(emotion) ? 'bright'
        : ['sad', 'concerned'].includes(emotion) || scene.kind === 'warning' ? 'care' : undefined;
      const { kind, evidence } = scene;
      session.events = [...recentEvents(session, now()), { kind, evidence, at, reaction }].slice(-3);
      return true;
    },
    async ask(question, { fromDesktop, onStart, owner } = {}) {
      const watch = session;
      if (!watch || !current(watch) || !watch.reader) throw Error('共享画面尚未就绪。');
      if (watch.asking) throw Error('正在取当前画面，请稍等。');
      const signal = owner ? AbortSignal.any([owner.controller.signal, watch.controller.signal]) : watch.controller.signal;
      const check = () => {
        if (!current(watch)) throw Error('陪看已结束。');
        signal.throwIfAborted();
        if (!ready(false, owner)) throw Error('请先等当前对话结束，或点击打断。');
      };
      check();
      watch.asking = true;
      update();
      try {
        onStart?.();
        await watch.sampling;
        check();
        await waitToAsk?.(signal);
        check();
        const frame = await watch.reader.read();
        check();
        dispatch(watch, remember(watch, frame), question, { fromDesktop, owner });
      } catch (error) {
        if (watch.controller.signal.aborted) throw Error('陪看已结束。');
        throw error;
      } finally {
        if (session === watch) { watch.asking = false; update(); }
      }
    },
  };
}

module.exports = { createScreenWatch, DURATIONS };

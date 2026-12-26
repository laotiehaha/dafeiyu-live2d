'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { takeAfterglow, trajectory } = require('./take-afterglow');

const SEMANTIC_RESOURCES = {
  blink: ['ParamEyeLOpen', 'ParamEyeROpen'],
  nod: ['AngleY', 'PositionY'], shake_head: ['AngleX', 'PositionX'],
  tilt: ['AngleZ', 'PositionZ'],
  smile: ['ParamMouthForm', 'EyeSmile', 'MouthSmile_L', 'MouthSmile_R'],
  talk: ['ParamMouthOpenY'],
};

function actionResources(action) {
  if (action.kind === 'trajectory') return [...new Set((action.frames || []).flatMap(frame => Object.keys(frame.values || {})))];
  if (action.kind === 'pose') return Object.keys(action.values || {});
  if (action.kind === 'look') return ['up', 'down'].includes(action.direction)
    ? ['ParamEyeBallY', 'AngleY'] : ['ParamEyeBallX', 'AngleX', 'PositionX'];
  return SEMANTIC_RESOURCES[action.kind] || null;
}

// The real compiler's tracks are authoritative. Unknown/native actions are not
// guessed here; they must pass through the existing compiler/fallback path.
function addFreeActions(plan, compiled, additions) {
  const occupied = compiled.tracks.map(track => ({ id: track.id, start: track.start, end: track.start + track.duration }));
  const actions = [...plan.actions];
  for (const action of additions) {
    if (actions.length >= 24) break;
    const ids = actionResources(action);
    const start = action.at ?? 0, end = start + action.duration;
    if (!ids?.length || !Number.isFinite(end) || end > 59.2) continue;
    if (occupied.some(track => ids.includes(track.id) && Math.min(track.end, end) - Math.max(track.start, start) > 0.015)) continue;
    actions.push(action);
    for (const id of ids) occupied.push({ id, start, end });
  }
  return { ...plan, actions };
}

// All profiles start with a readable expression. The gaze moves first, then
// the head follows and the mouth relaxes last. Angles use Jingyu's +Y = up.
const AFTERGLOW = {
  happy: { label: '眼睛笑弯，轻轻点头', eyes: 0.2, blink: 1.85, gaze: [0, 0.12], reopen: 0.72,
    face: { ParamMouthForm: 0.86, EyeSmile: 0.89, MouthSmile_L: 0.72, MouthSmile_R: 0.72, ParamBrowLY: 0.18, ParamBrowRY: 0.18 },
    body: { AngleZ: -7, AngleY: 3, PositionY: 1 }, settleBody: { AngleY: -3 } },
  excited: { label: '眼睛一亮，迎上来又笑开', eyes: 1.2, blink: 1.46, gaze: [0, 0.21],
    face: { ParamMouthForm: 0.72, EyeSmile: 0.22, MouthSmile_L: 0.5, MouthSmile_R: 0.5, ParamBrowLY: 0.46, ParamBrowRY: 0.46 },
    settleFace: { EyeSmile: 0.58, ParamMouthForm: 0.7 }, reopen: 0.78,
    body: { LeanInput: -8, AngleY: 4, PositionY: 3 }, settleBody: { PositionY: -1 } },
  proud: { label: '挑眉抬下巴，嘴角还翘着', eyes: 0.71, blink: 2.24, gaze: [0.16, -0.28],
    face: { ParamMouthForm: 0.55, MouthSmile_L: 0.8, MouthSmile_R: 0.08, MouthX: -0.16, ParamBrowLY: 0.6, ParamBrowRY: 0.08 },
    settleFace: { ParamBrowLY: 0.18, MouthSmile_L: 0.58 },
    body: { AngleY: 10, AngleX: -5, AngleZ: -3 } },
  shy: { label: '脸红低头，悄悄抬眼看回来', eyes: 0.7, blink: 1.95, gaze: [-0.45, -0.43], glance: [0.22, 0.36], blush: 0.6,
    face: { ParamMouthForm: 0.16, EyeSmile: 0.16, ParamBrowLY: 0.1, ParamBrowRY: 0.1, BrowInnerUp: 0.28 },
    settleFace: { ParamMouthForm: 0.38, EyeSmile: 0.28 }, reopen: 0.91,
    body: { AngleY: -9, AngleX: -8, AngleZ: 6, LeanInput: 3 }, settleBody: { AngleY: -5, AngleX: -3 } },
  affectionate: { label: '歪头抬眼，靠近一点眯眼笑', eyes: 0.85, blink: 2.15, gaze: [-0.12, 0.39], glance: [0, 0.16], blush: 0.32,
    face: { ParamMouthForm: 0.4, EyeSmile: 0.34, MouthSmile_L: 0.28, MouthSmile_R: 0.28, BrowInnerUp: 0.38 },
    settleFace: { EyeSmile: 0.54, ParamMouthForm: 0.51 }, reopen: 0.7,
    body: { AngleZ: -12, AngleY: -4, AngleX: 4, LeanInput: -7 }, settleBody: { LeanInput: -6 } },
  playful: { label: '偏头偷瞄，转回来看你时藏不住笑', eyes: 0.85, blink: 1.66, gaze: [0.52, 0.12], glance: [-0.08, 0.05],
    face: { ParamMouthForm: 0.5, EyeSmile: 0.17, MouthSmile_L: 0.12, MouthSmile_R: 0.74, MouthX: 0.18, ParamBrowLY: 0.28, ParamBrowRY: 0.18 },
    settleFace: { ParamMouthForm: 0.71, EyeSmile: 0.54, MouthX: 0, MouthSmile_L: 0.46, MouthSmile_R: 0.54 }, reopen: 0.72,
    body: { AngleZ: 9, AngleX: -4, PositionX: 2 }, settleBody: { AngleZ: 3, AngleX: 2 } },
  greeting: { label: '温和地看过来，轻点一下头', eyes: 1, blink: 1.62, gaze: [0, 0.04],
    face: { ParamMouthForm: 0.4, EyeSmile: 0.2, MouthSmile_L: 0.3, MouthSmile_R: 0.3, ParamBrowLY: 0.14, ParamBrowRY: 0.14 },
    body: { AngleY: 2, LeanInput: -3 }, settleBody: { AngleY: -3 } },
  annoyed: { label: '蹙眉抿嘴，斜瞥后收回视线', eyes: 0.55, blink: 2.32, gaze: [0.65, 0.16], glance: [0.07, -0.16],
    face: { ParamMouthForm: -0.7, ParamBrowLY: -0.56, ParamBrowRY: -0.56, MouthX: -0.15 },
    body: { AngleX: -7, AngleZ: -5, AngleY: 3 } },
  sleepy: { label: '眼皮慢慢合上，脑袋一点再睁眼', eyes: 0.32, blink: 1.82, gaze: [0, -0.21], reopen: 0.44,
    face: { ParamMouthForm: 0.02, ParamBrowLY: -0.12, ParamBrowRY: -0.12 },
    body: { AngleY: -8, AngleZ: 5, PositionY: -2 }, settleBody: { AngleY: -13, PositionY: -3 } },
  surprised: { label: '睁圆眼，缓过神来微微歪头', eyes: 1.3, blink: 1.37, gaze: [0, 0.05],
    face: { ParamMouthForm: -0.06, Mouthpucker: 0.26, ParamBrowLY: 0.74, ParamBrowRY: 0.74, BrowInnerUp: 0.45 },
    settleFace: { ParamBrowLY: 0.25, ParamBrowRY: 0.25, Mouthpucker: 0.02 }, reopen: 1.04,
    body: { AngleY: 6, AngleZ: 0, LeanInput: 7, PositionY: 2 }, settleBody: { AngleZ: 5, LeanInput: 0 } },
  sad: { label: '收起笑意，低着头慢慢垂眼', eyes: 0.66, blink: 2.12, gaze: [-0.24, -0.58], glance: [0, -0.33],
    face: { ParamMouthForm: -0.8, ParamBrowLY: 0.13, ParamBrowRY: 0.13, BrowInnerUp: 0.87 },
    body: { AngleY: -12, PositionY: -2, AngleZ: -6 }, settleBody: { AngleY: -7 } },
  flustered: { label: '匆忙瞥向两边，慢慢定下神来', eyes: 1.14, blink: 1.42, gaze: [-0.52, 0.1], glance: [0.4, -0.12],
    face: { ParamMouthForm: -0.16, ParamBrowLY: 0.48, ParamBrowRY: 0.1, BrowInnerUp: 0.4 },
    body: { AngleZ: 7, AngleX: -4, LeanInput: 4 }, settleBody: { AngleZ: -3, AngleX: 3 } },
  confused: { label: '歪头挑眉，目光转回来等你解释', eyes: 0.97, blink: 2.06, gaze: [-0.32, 0.2],
    face: { ParamMouthForm: -0.12, Mouthpucker: 0.22, ParamBrowLY: 0.62, ParamBrowRY: -0.14 },
    body: { AngleZ: -13, AngleX: -3, PositionZ: 2 }, settleBody: { AngleZ: -9 } },
  thinking: { label: '蹙眉望向斜上方，想了想又看回来', eyes: 0.77, blink: 2.3, gaze: [0.46, 0.51], glance: [-0.14, 0.29],
    face: { ParamMouthForm: -0.08, Mouthpucker: 0.23, ParamBrowLY: -0.23, ParamBrowRY: -0.23 },
    body: { AngleZ: 8, AngleY: 4, AngleX: 4 } },
  pout: { label: '鼓腮别过头，偷偷看回来再松口气', eyes: 0.79, blink: 1.94, gaze: [-0.46, -0.14], glance: [0.28, 0.08],
    face: { ParamMouthForm: -0.55, Mouthpucker: 0.62, CheeckPuff: 0.81, ParamBrowLY: -0.32, ParamBrowRY: -0.32 },
    settleFace: { CheeckPuff: 0.13, Mouthpucker: 0.15 },
    body: { AngleX: -11, AngleZ: 4, LeanInput: 2 }, settleBody: { AngleX: -7 } },
  neutral: { label: '轻轻抬眼，等你接话', eyes: .89, reopen: .98, blink: 1.23, gaze: [0, .16],
    face: { ParamMouthForm: 0, EyeSmile: 0, ParamBrowLY: .09, ParamBrowRY: .09 },
    body: { AngleY: -1.8, AngleZ: -2.2, LeanInput: -3.1 }, settleBody: { AngleY: .7 } },
};

const WARM_MOODS = new Set(['happy', 'excited', 'proud', 'shy', 'affectionate', 'playful', 'greeting']);

function lingeringPose(profile, part, duration, strength) {
  const isFace = part === 'face';
  const { blink, label } = profile;
  const peak = isFace ? profile.face : profile.body;
  const settle = isFace ? profile.settleFace : profile.settleBody;
  // The second pose can change direction. Never return to the first pose
  // after the blink, or the smile and head turn will appear to start twice.
  const sample = (amount, overrides) => Object.fromEntries(Object.entries(peak).map(([id, value]) =>
    [id, strength * (overrides?.[id] ?? amount * value)]));
  return trajectory((isFace ? '眉眼与嘴角 · ' : '姿态 · ') + label, duration, [
    [0.25, sample(isFace ? 0.55 : 0.32)], [0.75, sample(1)],
    [blink - 0.15, sample(0.94)], [blink + (isFace ? 0.44 : 0.72), sample(0.62, settle)],
    [duration - (isFace ? 0.2 : 0.6), sample(0)],
  ]);
}

function lingeringGaze({ gaze, glance = [0, 0], blink }, duration, strength) {
  const look = ([x, y], scale = 1) => ({ ParamEyeBallX: x * scale * strength, ParamEyeBallY: y * scale * strength });
  return trajectory('视线先行，回望后放松', duration, [
    [0.21, look(gaze, 0.72)], [0.44, look(gaze)], [0.75, look(gaze)],
    [blink, look(gaze, 0.92)], [blink + 0.22, look(glance)], [blink + 0.85, look(glance, 0.93)],
    [duration - 1.25, look([0, 0])],
  ]);
}

function lingeringEyes({ eyes, reopen, blink }, duration, strength, slow) {
  // The model rests at 1. Keep a full, symmetric blink even on subtle turns.
  const lids = open => ({ ParamEyeLOpen: open, ParamEyeROpen: open });
  const shape = open => lids(1 + (open - 1) * strength);
  const [close, hold, finish] = slow ? [0.29, 0.61, 1.02] : [0.12, 0.21, 0.4];
  return trajectory('同步眨眼，睁眼时放松', duration, [
    [0.22, shape(1 + (eyes - 1) * 0.47)], [0.75, shape(eyes)], [blink, shape(eyes)],
    [blink + close, lids(0.025)], [blink + hold, lids(0.025)],
    [blink + finish, shape(reopen ?? 1 + (eyes - 1) * 0.55)], [duration - 0.86, lids(1)],
  ]);
}

function afterglowPlan(emotion, tone, intensity, index) {
  if (typeof emotion !== 'string' || !Object.hasOwn(AFTERGLOW, emotion)) return null;
  if (WARM_MOODS.has(emotion) && ['serious', 'firm', 'tearful', 'drowsy'].includes(tone)) return null;
  const profile = AFTERGLOW[emotion];
  if (index != null) return takeAfterglow({ emotion, tone, intensity }, index, profile.blink);
  const strength = intensity === 'subtle' ? 0.76 : intensity === 'strong' ? 1.1 : 1;
  const duration = emotion === 'neutral' ? 3.5 : intensity === 'subtle' ? 4.9 : intensity === 'strong' ? 5.9 : 5.5;
  const actions = [
    lingeringPose(profile, 'face', duration, strength),
    lingeringPose(profile, 'body', duration, strength),
    lingeringGaze(profile, duration, strength),
    lingeringEyes(profile, duration, strength, emotion === 'sleepy'),
  ];
  // Author effects such as tears, props or clothing must not carry over.
  if (profile.blush) actions.push({ kind: 'expression', name: '脸红', at: 0.1, duration: +(duration - 0.65).toFixed(2),
    strength: profile.blush * strength, layer: 'exclusive' });
  return { version: 1, title: '情绪余韵 · ' + emotion, intent: profile.label + '，自然回落', summary: '可辨认的轻量情绪，不重播完整预设', actions };
}

function createPerformanceCoordinator({ play, stop, read, release = () => {}, changed = () => {}, now = Date.now, pollMs = 250 }) {
  let owner = null, sequence = 0, tailSequence = 0, mood = null;
  const stopping = new WeakMap();
  const current = turn => owner === turn && !turn.controller.signal.aborted;
  const stopOnce = job => {
    if (!stopping.has(job)) stopping.set(job, Promise.resolve().then(() => stop(job)).catch(() => {}));
    return stopping.get(job);
  };
  function cancel() {
    const old = owner;
    owner = null;
    mood = null;
    if (old) {
      old.controller.abort();
      if (old.job) void stopOnce(old.job);
    }
    changed();
  }
  function begin(turn) {
    cancel();
    turn.performancePart = 0;
    turn.motionSequence = sequence++;
    turn.performanceCompleted = false;
    owner = turn;
  }
  async function perform(turn, plan, onAccepted = () => {}) {
    if (!current(turn)) return { accepted: false, status: 'interrupted' };
    turn.performanceActive = true;
    changed();
    let job;
    try { job = await play(plan, turn); }
    catch { turn.performanceCompleted = false; return { accepted: false, status: current(turn) ? 'error' : 'interrupted' }; }
    if (!current(turn)) {
      if (job) { await stopOnce(job); release(job); }
      return { accepted: false, status: 'interrupted' };
    }
    if (!job) { turn.performanceCompleted = false; return { accepted: false, status: 'error' }; }
    turn.job = job;
    turn.performancePart++;
    turn.performanceCompleted = false;
    const signal = turn.controller.signal;
    const deadline = now() + job.duration * 1000 + 4000;
    let status = 'timeout';
    try {
      onAccepted(job);
      while (current(turn) && now() < deadline) {
        await wait(pollMs, undefined, { signal });
        try { status = await read(job, signal); } catch { signal.throwIfAborted(); continue; }
        if (['completed', 'interrupted', 'error'].includes(status)) break;
      }
      if (!current(turn)) status = 'interrupted';
      if (!['completed', 'interrupted', 'error'].includes(status)) status = 'timeout';
    } catch { status = current(turn) ? 'error' : 'interrupted'; }
    finally {
      if (status !== 'completed') await stopOnce(job);
      release(job);
      if (turn.job === job) turn.job = null;
    }
    turn.performanceCompleted = status === 'completed';
    return { accepted: true, status };
  }
  async function finish(turn, plan = null) {
    if (!current(turn)) return;
    if (!plan || !turn.performanceCompleted || !turn.contents || turn.contents.isDestroyed()) {
      owner = null; changed(); return;
    }
    const tail = { id: `afterglow-${++tailSequence}`, controller: new AbortController(), contents: turn.contents,
      performancePart: 0, performanceActive: true };
    owner = tail;
    changed();
    try {
      return await perform(tail, plan, job => {
        // A listening pose should never bias the next reply towards neutral.
        if (!turn.preview && turn.emotion !== 'neutral') {
          mood = { emotion: turn.emotion, tone: turn.tone, until: now() + job.duration * 1000 };
        }
      });
    } finally {
      if (owner === tail) { owner = null; mood = null; changed(); }
    }
  }
  return {
    begin, perform, finish, cancel,
    controls: contents => Boolean(owner?.performanceActive && owner.contents === contents && !owner.controller.signal.aborted),
    context: () => mood && mood.until > now() ? { ...mood } : null,
  };
}

module.exports = { actionResources, addFreeActions, afterglowPlan, createPerformanceCoordinator };

'use strict';

const { createHash } = require('node:crypto');
const { TAKES, calm, actingStrength } = require('./emotion-takes');
const { SPEECH_HAND_DURATION } = require('./chat-choreography');
const { actionResources } = require('./chat-performance');

// Only adapt the original 15 shipped scores. A changed frame, a renamed role
// or a different score in the same slot must keep its own choreography.
const ORIGINAL = {
  neutral: '456198286c193405ed34ca6f', pout: '1519ecbb30e4a8e3efc01ee2',
  thinking: 'aeb5aa4c8ba7d57dba313c57', confused: 'ea3166a33005cc5eba069108',
  flustered: '9ccfd4e72be6926412838bee', playful: 'da956eb343cce624d96ffa80',
  greeting: '36c051c39f19732afddf3299', sad: '1fb3806cb5ad381dabe464b4',
  surprised: '801bcf315a08323fee73081c', sleepy: 'ee113bb8a1a926c965d116d9',
  annoyed: '1d8bc07a983b090326e213d4', proud: '1d83ea3ec363c348f77b62aa',
  shy: '3fa254d22b8e5825ad1bfc39', excited: 'c116f6a907de1571b47c57d5',
  happy: 'c857bd062fd888567fd2e992',
};

function stockEmotion(preset) {
  if (typeof preset?.name !== 'string') return null;
  const mood = preset.name.match(/^情绪 · \S+ ([a-z]+)$/u)?.[1];
  if (preset.plan?.title !== preset.name.replace(/ ([a-z]+)$/u, ' ($1)')) return null;
  if (!Object.hasOwn(ORIGINAL, mood) || !Array.isArray(preset.plan?.actions)) return null;
  const json = JSON.stringify(preset.plan.actions, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
  return createHash('sha256').update(json).digest('hex').startsWith(ORIGINAL[mood]) ? mood : null;
}

const takeNames = Object.fromEntries(Object.entries(TAKES).map(([key, takes]) => [key, takes.map(t => t.name)]));
function bindingIds(value) {
  return [...new Set((Array.isArray(value) ? value : [value]).filter(id => typeof id === 'string' && /^[a-f0-9]{12}$/.test(id)))];
}

function saveBinding(bindings, value) {
  const mood = value?.emotion;
  const ids = value?.ids ?? (value?.id === '' ? [] : [value?.id]);
  if (typeof mood !== 'string' || !Object.hasOwn(TAKES, mood) || !Array.isArray(ids) || ids.length > 8 || bindingIds(ids).length !== ids.length) {
    throw new Error('请选择不同的鲸语预设，每种情绪最多绑定 8 套');
  }
  const next = { ...bindings };
  if (ids.length) next[mood] = ids.length === 1 ? ids[0] : [...ids];
  else delete next[mood];
  return next;
}

function orderFor(turn) {
  if (turn.allowTears && turn.emotion === 'sad') return [2, 1];
  if (turn.intensity === 'subtle' || calm(turn)) return [0, 1];
  if (turn.intensity === 'strong' || turn.tone === 'bright') return [2, 1, 0];
  return turn.tone === 'teasing' ? [1, 2, 0] : [1, 0, 2];
}

// A new turn may be planned, interrupted or retried before the stage accepts it.
// Keep both choices stable and advance only when an opening actually starts.
function createDirector() {
  const recent = new Map();
  function choose(turn, presets = [], vary = true) {
    const { emotion } = turn;
    const last = recent.get(emotion);
    const previous = presets.findIndex(p => p.id === last?.id);
    const preset = vary && presets.length ? presets[(previous + 1) % presets.length] : presets[0];
    if (!vary || (preset && stockEmotion(preset) !== emotion)) return { preset, index: null };
    const order = orderFor(turn);
    // With a new delivery, prefer the best matching take even if it was
    // heard two turns ago. Within a steady mood, use all eligible takes.
    const delivery = [turn.tone || 'natural', turn.intensity || 'normal', Boolean(turn.allowTears)].join('/');
    const eligible = order.filter(i => i !== last?.index);
    const index = delivery === last?.delivery ? eligible.find(i => i !== last.prior) ?? eligible[0] : eligible[0];
    return { preset, index, delivery };
  }
  function accepted(emotion, choice) {
    const previous = recent.get(emotion);
    const { preset, index, delivery } = choice;
    // A custom score has its own rotation and does not erase take history.
    recent.set(emotion, index == null ? { ...previous, id:preset?.id }
      : { id:preset?.id, index, prior:previous?.index, delivery });
  }
  return { choose, accepted };
}

const round = n => +n.toFixed(4);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
function timing(duration, take, voice) {
  const peak = Math.min(.82, duration * .25);
  const desired = duration * (take.beat ?? .47);
  const pause = voice?.pauses?.find(p => Math.abs(p.end - desired) < .32);
  const blink = clamp(pause ? pause.end - .15 : desired, peak + .42, duration - 1.15);
  return { peak, blink, second: blink + (take.sleepy ? .65 : .5) };
}

// The speech engine owns mouth opening. A scripted mid-sentence cue can take
// individual channels without losing the rest of the face or the whole pose.
function takeActions(turn, index, { seconds = 4.5, voice, preset, accents = [], manual = false } = {}) {
  const { emotion, tone, intensity, allowTears } = turn;
  const take = typeof emotion === 'string' && Object.hasOwn(TAKES, emotion) && Number.isInteger(index) && TAKES[emotion][index];
  if (!take) throw new Error('没有这套情绪表演');
  const subtle = intensity === 'subtle';
  const strength = actingStrength(turn);
  const hand = !subtle && !calm(turn) ? take.hand : undefined;
  const gestureTime = SPEECH_HAND_DURATION[hand] ?? 0;
  const duration = round(clamp(seconds, Math.max(2.6, gestureTime + .4), 7.6));
  const { peak, blink, second } = timing(duration, take, voice);
  const reserved = new Set(accents.flatMap(a => actionResources(a) || []));
  const actions = [];
  function track(label, frames) {
    const ids = [...new Set(frames.flatMap(([, values]) => Object.keys(values)))].filter(id => !reserved.has(id));
    if (!ids.length) return;
    actions.push({ kind:'trajectory', at:0, duration, label, frames:frames.map(([time, values, amount = 1]) => ({
      time:round(time), values:Object.fromEntries(ids.map(id => [id, round((values[id] ?? 0) * amount)])),
    })) });
  }
  const { first, next, from, to } = take;
  track(take.name + ' · 眉眼和嘴角', [
    [.22,first.face,strength * .42], [peak,first.face,strength],
    [blink - .12,first.face,strength * .95], [second - .09,next.face,strength],
    [duration - .41,next.face,strength * .56], [duration - .16,{}],
  ]);
  track('移开视线再回望', [
    [.19,first.gaze,strength * .75], [peak - .15,first.gaze,strength],
    [blink,first.gaze,strength * .87], [blink + .24,next.gaze,strength],
    [duration - .56,next.gaze,strength * .45], [duration - .24,{}],
  ]);
  const lids = (open, amount = strength) => {
    const value = clamp(1 + (open - 1) * amount, 0, 1.5);
    return { ParamEyeLOpen:value, ParamEyeROpen:value };
  };
  const closed = lids(.02, 1);
  track('双眼同步', [
    [.23,lids(first.open, strength * .4)], [peak,lids(first.open)], [blink,lids(first.open)],
    [blink + (take.sleepy ? .19 : .12),closed], [blink + (take.sleepy ? .34 : .22),closed],
    [second - .08,lids(next.open)], [duration - .42,lids(next.open, strength * .64)], [duration - .17,lids(1)],
  ]);
  // Keep the characteristic rhythm of the original body, including its
  // intermediate bounces. Directions are defined by the new performance.
  const body = preset?.plan.actions[0];
  const poses = [[.25,from,.32], [peak + .11,from,1], [blink - .1,from,.88], [second,to,1],
    [duration - .39,to,.46], [duration - .17,{},0]];
  if (body) {
    for (const frame of body.frames) {
      const time = frame.time * duration / body.duration;
      if (time < .4 || time > duration - .5 || poses.some(([t]) => Math.abs(t - time) < .14)) continue;
      const [a, b] = time < peak ? [{}, from] : time < second ? [from, to] : [to, {}];
      const progress = time < peak ? time / peak : time < second ? (time-peak)/(second-peak) : (time-second)/(duration-second);
      const values = Object.fromEntries(Object.keys(from).map(id => {
        const target = (a[id] || 0) * (1 - progress) + (b[id] || 0) * progress;
        const accent = (frame.values[id] || 0) * (index === 1 ? .23 : .1);
        return [id, target + accent];
      }));
      poses.push([time, values, 1]);
    }
    poses.sort(([a], [b]) => a - b);
  }
  track('转身与重心 · ' + take.name, poses.map(([t, v, w]) => [t, v, w * strength]));
  if (hand) actions.push({ kind:'gesture', name:hand, at:round((duration - gestureTime) * .4), duration:gestureTime });
  const dramatic = !calm(turn) && intensity === 'strong';
  const effect = emotion === 'sad' && allowTears ? '流泪' : take.blush ? '脸红' : dramatic ? take.effect : null;
  if (effect) {
    const lasting = effect === '脸红' || effect === '流泪';
    actions.push({ kind:'expression', name:effect, at:.21, duration:round(lasting ? duration - .48 : Math.min(1.45, blink)),
      strength:round(take.blush ? take.blush * strength : .93), layer:'exclusive' });
  }
  if (take.yawn) {
    const gap = voice?.pauses?.find(p => p.end - p.start >= .56 && p.start < duration - .6);
    if (gap || manual) actions.push({ kind:'pose', at:round(gap ? gap.start + .04 : blink - .12),
      duration:gap ? round(Math.min(.8,gap.end - gap.start - .08)) : .77, values:{ JawOpen:.52 }, label:'轻轻打哈欠' });
  }
  return actions;
}

module.exports = { takeNames, stockEmotion, bindingIds, saveBinding, createDirector, takeActions };

'use strict';

const { chatSentenceEnds } = require('./speech-segments');

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const roundTime = value => Number(value.toFixed(4));
// 鲸语在最后一条轨道后留 0.7 秒收尾，整份计划最多 60 秒。
const STAGE_END = 59.2;

const TONE_STYLES = {
  natural:  { rate: 1, pitch: 1, motion: 1, instruction: '像对熟人随口说话，按句意停顿，陈述句自然收尾。' },
  soft:     { rate: 0.92, pitch: 0.98, motion: 0.78, instruction: '像坐在身边陪人说话，声音轻些，尾音轻轻落下。' },
  bright:   { rate: 1.10, pitch: 1.06, motion: 1, instruction: '语调轻快，有一点笑意。', voiceEmotion: 'happy' },
  teasing:  { rate: 1.04, pitch: 1.04, motion: 0.96, instruction: '像对熟人逗一句，开头一本正经，末尾漏一点笑意。', voiceEmotion: 'happy' },
  hesitant: { rate: 0.90, pitch: 1.02, motion: 0.80, instruction: '有点犹豫，短暂停顿后再接下去。' },
  serious:  { rate: 0.97, pitch: 0.96, motion: 0.76, instruction: '认真平稳，重点读清楚。' },
  firm:     { rate: 1.02, pitch: 0.94, motion: 0.94, instruction: '语气笃定，干脆地收句。' },
  drowsy:   { rate: 0.85, pitch: 0.95, motion: 0.62, instruction: '有些困倦，声音松弛，尾音轻一点。' },
  tearful:  { rate: 0.89, pitch: 0.99, motion: 0.84, instruction: '有一点哽咽，带轻微颤音，字句保持清晰。' },
};
const INTENSITY_SCALE = { subtle: 0.68, normal: 0.94, strong: 1.25 };

const BEAT_POSES = {
  shy: [{ ParamEyeBallX: -0.35, ParamEyeBallY: -0.25 }, { AngleZ: -4, AngleY: 3 }],
  teasing: [{ ParamBrowLY: 0.42, ParamBrowRY: 0.07 }, { EyeSmile: 0.34, MouthSmile_L: 0.38, MouthSmile_R: 0.16 }],
  reassuring: [{ ParamBrowLY: 0.15, ParamBrowRY: 0.15 }, { AngleY: 4, LeanInput: -4 }],
  glance_aside: [{ ParamEyeBallX: -.40, ParamEyeBallY: -.16 }],
  small_nod: [{ AngleY: -4 }],
  head_tilt: [{ AngleZ: -4.5 }],
};
const BEAT_LABELS = { shy: '被说中后害羞躲视线', teasing: '逗完人后忍笑', reassuring: '安慰时轻轻前倾',
  glance_aside: '嘴硬后移开视线', small_nod: '认同或应承时轻点头', head_tilt: '好奇或不解时轻歪头' };
const LEGACY_BEATS = ['shy', 'teasing', 'reassuring'];

function motionVocabulary(writable, bindings, presets, moods, gestures = []) {
  const ids = new Set(writable);
  const presetIds = new Set(Array.isArray(presets) ? presets.filter(preset => Array.isArray(preset?.plan?.actions) && preset.plan.actions.length).map(preset => preset.id) : []);
  return {
    accents: Object.entries(BEAT_POSES).filter(([, poses]) => poses.every(pose => Object.keys(pose).every(id => ids.has(id))))
      .map(([kind]) => ({ kind, description: BEAT_LABELS[kind] })),
    openings: ids.size ? moods.filter(mood => [bindings?.[mood]].flat().some(id => presetIds.has(id))) : [],
    gestures: ids.size ? Object.keys(SPEECH_HAND_DURATION).filter(name => gestures.includes(name)) : [],
  };
}

function speechBeats(text, values, allowed = LEGACY_BEATS, limit = 2) {
  if (!Array.isArray(values) || values.length > limit) return [];
  const beats = [];
  for (const item of values) {
    const anchor = typeof item?.anchor === 'string' ? item.anchor.trim() : '';
    const kind = item?.kind;
    if (anchor.length < 4 || anchor.length > 32 || typeof kind !== 'string' || !allowed.includes(kind) || !Object.hasOwn(BEAT_POSES, kind)) continue;
    const offset = text.indexOf(anchor);
    // Require a distinctive verbatim phrase after the opening.
    if (offset < 4 || offset !== text.lastIndexOf(anchor) || beats.some(beat => Math.abs(beat.offset - offset) < 4)) continue;
    beats.push({ offset, kind });
  }
  return beats.sort((a, b) => a.offset - b.offset);
}

function beatsByPart(text, parts, beats) {
  let offset = 0;
  return parts.map(part => {
    if (!beats?.length) return [];
    const first = text.indexOf(part, offset);
    if (first < 0) return [];
    offset = first + part.length;
    return beats.filter(beat => beat.offset >= first && beat.offset < offset)
      .map(beat => ({ kind: beat.kind, progress: (beat.offset - first) / part.length }));
  });
}

function speechBeatActions(ms, voice, beats = []) {
  const start = voice?.start ?? 0;
  const end = Math.min(STAGE_END, voice?.end ?? ms / 1000);
  return beats.flatMap(({ kind, progress }) => {
    if (end - start < 0.9) return [];
    const duration = 0.85;
    const cue = start + (end - start) * progress;
    const pause = voice?.pauses?.find(p => Math.abs(p.end - cue) < 0.28);
    const at = Math.round(Math.max(start, Math.min(pause?.end ?? cue, end - duration)) * 1000) / 1000;
    return (Object.hasOwn(BEAT_POSES, kind) ? BEAT_POSES[kind] : []).map(values => ({ kind: 'trajectory', at, duration, frames: [
      { time: 0.25, values }, { time: 0.6, values },
    ] }));
  });
}
// 作者动作的进入、停留、收手合计时长。鲸语还会留 0.12 秒回到待机。
const SPEECH_HAND_DURATION = { point: 3.3, hand_on_chest: 2.65 };
const BODY_PARAMETERS = new Set(['LeanInput', 'AngleZ', 'PositionX', 'PositionY', 'PositionZ']);
const BODY_ACCENT_EMOTIONS = new Set(['neutral', 'proud', 'playful', 'happy', 'excited']);
const MOTION_PARAMETERS = new Set([
  'AngleX', 'AngleY', 'ParamEyeBallX', 'ParamEyeBallY', 'ParamMouthForm',
]);
const SCALABLE_ACTIONS = new Set(['expression', 'look', 'nod', 'shake_head', 'tilt', 'smile']);

function splitChatText(text, fits = () => true) {
  const full = String(text || '').trim();
  const ends = new Set(chatSentenceEnds(full));
  const sentences = [];
  let start = 0, length = 0, clause = 0;
  for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(full)) {
    const size = [...segment].length;
    // CosyVoice accepts up to 400 characters. Split oversized input at a
    // clause when possible, without dropping any of the original text.
    if (length + size > 400 && index > start) {
      const end = clause || index;
      sentences.push(full.slice(start, end));
      start = end;
      length = [...full.slice(start, index)].length;
      clause = 0;
    }
    length += size;
    const end = index + segment.length;
    if (ends.has(end)) {
      sentences.push(full.slice(start, end));
      start = end;
      length = clause = 0;
    } else if (length >= 200 && /[，、；;\n]/u.test(segment)) clause = end;
  }
  if (start < full.length) sentences.push(full.slice(start));

  const pages = [];
  let page = '';
  for (const sentence of sentences) {
    const combined = page + sentence;
    if (page && ([...combined].length > 100 || !fits(combined))) {
      pages.push(page);
      page = sentence;
    } else page = combined;
  }
  if (page) pages.push(page);
  return pages;
}

// Only generated body curves. Hand-authored tracks, gaze, expressions and mouth stay untouched.
function varyPosture(actions,emotion,variant) {
  if (!variant || !['happy','playful','shy','proud','affectionate','excited'].includes(emotion)) return actions;
  const shape=values=>Object.fromEntries(Object.entries(values).map(([id,value])=>{
    if (['PositionX','AngleZ','AngleX'].includes(id)) return [id,roundTime(value*(variant===1?-.85:.72))];
    if (id==='LeanInput') return [id,roundTime(clamp(value*(variant===1 ? .88 : 1.08),-30,30))];
    return [id,value];
  }));
  return actions.map(action=>action.kind==='pose'?{...action,values:shape(action.values)}:
    action.kind==='trajectory'?{...action,frames:action.frames.map(f=>({...f,values:shape(f.values)}))}:action);
}

function shapeChatMotion(actions, tone, intensity, emotion, drive = 0) {
  const style = TONE_STYLES[tone] ?? TONE_STYLES.natural;
  const scale = Math.min(1, style.motion * (INTENSITY_SCALE[intensity] ?? 1));
  const accent = BODY_ACCENT_EMOTIONS.has(emotion);
  if (scale === 1 && !accent && !drive) return actions;
  const bodyScale = scale * (accent ? 1.15 : 1) * (1 + .14 * drive);
  const shape = values => Object.fromEntries(Object.entries(values).map(([key, value]) => {
    if (BODY_PARAMETERS.has(key)) return [key, roundTime(clamp(value * bodyScale, -30, 30))];
    return [key, MOTION_PARAMETERS.has(key) ? roundTime(value * scale) : value];
  }));
  return actions.map(action => {
    if (scale !== 1 && SCALABLE_ACTIONS.has(action.kind)) return { ...action, strength: roundTime((action.strength ?? 0.6) * scale) };
    if (action.kind === 'pose') return { ...action, values: shape(action.values) };
    if (action.kind === 'trajectory') return {
      ...action, frames: action.frames.map(frame => ({ ...frame, values: shape(frame.values) })),
    };
    return action;
  });
}

function analyzeVoice(wav, playbackRate = 1) {
  let format, pcm;
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('语音不是 WAV 格式');
  }
  for (let offset = 12; offset + 8 <= wav.length;) {
    const type = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > wav.length) throw new Error('WAV 数据不完整');
    if (type === 'fmt ') format = wav.subarray(start, start + size);
    if (type === 'data') pcm = wav.subarray(start, start + size);
    if (format && pcm) break;
    offset = start + size + (size % 2);
  }
  if (!pcm || !format || format.length < 16 || format.readUInt16LE(0) !== 1 || format.readUInt16LE(14) !== 16) {
    throw new Error('语音不是 16 位 PCM');
  }
  const sampleRate = format.readUInt32LE(4);
  const channels = format.readUInt16LE(2);
  const frameBytes = channels * 2;
  const sampleCount = Math.floor(pcm.length / frameBytes);
  if (!sampleRate || !channels || !sampleCount) throw new Error('无效的 WAV 时长');
  const duration = sampleCount / sampleRate / playbackRate;
  const windowSize = Math.max(1, Math.round(sampleRate * playbackRate * 0.04));
  const bins = [];
  for (let start = 0; start < sampleCount; start += windowSize) {
    const end = Math.min(sampleCount, start + windowSize);
    let sum = 0;
    for (let frame = start; frame < end; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        const sample = pcm.readInt16LE(frame * frameBytes + channel * 2) / 32768;
        sum += sample * sample;
      }
    }
    bins.push(Math.sqrt(sum / ((end - start) * channels)));
  }
  const peak = bins.reduce((max, value) => Math.max(max, value), 0);
  const quiet = Math.max(0.002, peak * 0.09);
  const step = windowSize / sampleRate / playbackRate;
  const first = bins.findIndex(value => value >= quiet);
  const last = bins.findLastIndex(value => value >= quiet);
  const pauses = [];
  for (let i = first + 1; first >= 0 && i < last;) {
    if (bins[i] >= quiet) { i++; continue; }
    const start = i;
    while (i < last && bins[i] < quiet) i++;
    if ((i - start) * step >= 0.18) pauses.push({ start: start * step, end: i * step });
  }
  const voice = {
    duration, pauses, start: first < 0 ? 0 : first * step,
    end: last < 0 ? duration : Math.min(duration, (last + 1) * step),
    levels: bins, levelStep: step,
  };
  // 收嘴跟随安静窗，音量取相邻窗平滑，避免单个样本把下巴拉满。
  voice.mouth = buildMouthActions(voice, time => {
    const i = Math.min(bins.length - 1, Math.floor(time / step));
    const level = ((bins[i - 1] ?? bins[i]) + bins[i] * 2 + (bins[i + 1] ?? bins[i])) / 4;
    return level < quiet ? 0 : 0.95 * Math.pow(level / peak, 0.75);
  });
  return voice;
}

function buildMouthActions(voice, opening) {
  const end = Math.min(voice.duration, STAGE_END);
  if (end < 0.39) {
    return [{ kind: 'pose', at: 0, duration: Math.max(0.2, end), values: { ParamMouthOpenY: opening(end / 2) } }];
  }
  const actions = [];
  let at = 0;
  while (at < end) {
    let to = end;
    if (end - at > 20) {
      const split = Math.min(at + 19.8, end - 0.5);
      const pause = voice.pauses.findLast(p => p.end <= split && p.start >= split - 2 && p.end - p.start >= 0.3);
      to = pause ? (pause.start + pause.end) / 2 : split;
    }
    const duration = roundTime(to - at);
    const span = duration - 0.302;
    const count = clamp(Math.floor(span / 0.12) + 1, 2, 60);
    const frames = Array.from({ length: count }, (_, i) => {
      const time = roundTime(0.151 + i * span / (count - 1));
      return { time, values: { ParamMouthOpenY: Number(opening(at + time).toFixed(3)) } };
    });
    actions.push({ kind: 'trajectory', at: roundTime(at), duration, frames });
    at = to;
  }
  return actions;
}

function speechGestures(ms, voice, sequence, authoredUntil = 0, tone) {
  const gentle = tone === 'soft';
  const duration = gentle ? 1.35 : 1.15;
  const end = Math.min(STAGE_END, voice?.end ?? ms / 1000);
  const last = Math.max(0, end - duration);
  const first = Math.min(last, (voice?.start ?? 0) + 0.22);
  const beats = [first];
  for (let target = first + 3.8; target < last - 1.65; target += 3.8) {
    // 让动作峰值落在停顿结束、下一句话开始的附近。
    let beat = target;
    let distance = 0.85;
    for (const pause of voice?.pauses || []) {
      const candidate = pause.end - 0.32;
      const offset = Math.abs(candidate - target);
      if (offset < distance && candidate - beats.at(-1) > 1.5 && last - candidate > 1.5) {
        beat = candidate;
        distance = offset;
      }
    }
    beats.push(beat);
  }
  if (last - beats.at(-1) >= 1.65) beats.push(last);
  return beats.map((beat, index) => {
    const at = roundTime(beat);
    const variation = (sequence + index) % 3;
    // 预设控制身体时只补眼神。预设结束后，让身体和视线一起变化。
    const eyesOnly = at < authoredUntil;
    const closing = index > 0 && index === beats.length - 1;
    if (eyesOnly && (variation === 0 || closing)) return { kind: 'blink', at, duration: 0.38 };
    if (closing) return { kind: 'nod', at, duration, strength: 0.29 };
    const direction = Math.floor((sequence + index) / 3) % 2 === 0 ? 1 : -1;
    const gaze = variation === 1 ? { ParamEyeBallY: 0.2 } : { ParamEyeBallX: 0.24 * direction };
    const bodies = [
      { LeanInput: 6, AngleY: -3.5 },
      { PositionX: 3.5 * direction, AngleZ: 4 * direction, LeanInput: 2 },
      { ...gaze, AngleX: 4 * direction, PositionX: 2.5 * direction },
    ];
    const firstBody = !eyesOnly && (index === 0 || roundTime(beats[index - 1]) < authoredUntil);
    const bodyVariation = gentle && firstBody ? 0 : variation;
    const peak = eyesOnly ? gaze : bodies[bodyVariation];
    const label = eyesOnly ? '轻轻移开视线再看回来' : ['轻轻前倾', '换一下重心', '侧身回看'][bodyVariation];
    const half = Object.fromEntries(Object.entries(peak).map(([parameter, value]) => [parameter, value / 2]));
    const center = Object.fromEntries(Object.keys(peak).map(parameter => [parameter, 0]));
    return {
      kind: 'trajectory', label, at, duration, frames: [
        { time: gentle ? 0.3 : 0.23, values: half },
        { time: gentle ? 0.65 : 0.52, values: peak },
        { time: gentle ? 1.13 : 0.94, values: center },
      ],
    };
  });
}

function speechHandActions(ms, voice, gesture, actions) {
  if (!Object.hasOwn(SPEECH_HAND_DURATION, gesture) || actions.some(action => action.kind === 'gesture')) return [];
  const duration = SPEECH_HAND_DURATION[gesture];
  const start = voice?.start ?? 0;
  const end = Math.min(STAGE_END, voice?.end ?? ms / 1000);
  const lastStart = end - duration - 0.12;
  if (lastStart < start + 0.18) return [];
  const pause = voice?.pauses.find(item => item.end >= start + 1.2 && item.end <= lastStart + 0.9);
  const desired = gesture === 'point' && pause ? pause.end - 0.9 : start + 0.24;
  const at = roundTime(clamp(desired, start + 0.18, lastStart));
  return [{ kind: 'gesture', name: gesture, at, duration }];
}

function fitSpeech(plan, voice, emotion) {
  const ends = plan.actions.map(action => (action.at ?? 0) + (action.duration ?? 2.5));
  const length = Math.max(...ends);
  if (!Number.isFinite(length) || length < 1.2) return null;
  const gestureLength = Math.max(0, ...plan.actions.filter(a => a.kind === 'gesture').map(a => a.duration ?? 2.5));
  const minimum = Math.max(2.4, Math.min(4, length * 0.45), gestureLength + 0.25);
  // 长句的平静预设保留原来接近的动作速度，后半段由说话小动作接续。
  const limit = emotion === 'neutral' ? Math.min(18, Math.max(minimum, length + 0.6)) : 18;
  const target = clamp(voice.end + 0.35, minimum, limit);
  if (target < gestureLength) return null;

  const happy = emotion === 'happy';
  const opening = happy ? Math.min(length * 0.22, 0.9) : length * 0.2;
  const turn = happy ? Math.min(length * 0.52, 2.3) : length * 0.48;
  const first = clamp(voice.start + opening * Math.min(1, target / length), opening * 0.48, target * 0.33);
  const expected = target * (happy ? 0.38 : 0.48);
  const early = Math.max(first + (turn - opening) * 0.40, expected - 1.2);
  const late = Math.min(target - (length - turn) * 0.39, expected + 1.2);
  const boundaries = voice.pauses.map(p => p.end).filter(time => time >= early && time <= late);
  const nextPhrase = boundaries.reduce((best, time) =>
    Math.abs(time - expected) < Math.abs(best - expected) ? time : best, Infinity);
  const middle = Number.isFinite(nextPhrase) ? nextPhrase : clamp(expected, first + 0.16, target - 0.16);
  const anchors = [[0, 0], [opening, first], [turn, middle], [length, target]];
  const mapTime = time => {
    const index = anchors.findIndex(([x]) => time <= x);
    const right = index < 0 ? anchors.length - 1 : Math.max(1, index);
    const [x, y] = anchors[right];
    const [prevX, prevY] = anchors[right - 1];
    return prevY + (y - prevY) * (time - prevX) / (x - prevX);
  };

  const actions = plan.actions.map((action, i) => {
    const start = action.at ?? 0;
    const span = action.duration ?? 2.5;
    if (action.kind === 'gesture') {
      const center = mapTime(start + span / 2);
      return { ...action, at: roundTime(clamp(center - span / 2, 0, target - span)) };
    }
    const at = roundTime(mapTime(start));
    const duration = roundTime(mapTime(ends[i]) - at);
    const retimed = { ...action, at, duration };
    if (action.kind === 'trajectory' && Array.isArray(action.frames)) {
      let previous = 0.071;
      retimed.frames = action.frames.map((frame, index) => {
        const remaining = action.frames.length - index - 1;
        const time = roundTime(clamp(mapTime(start + frame.time) - at, previous + 0.08, duration - 0.151 - remaining * 0.08));
        previous = time;
        return { ...frame, time };
      });
    }
    return retimed;
  });

  if (emotion === 'sleepy') {
    placeYawns(actions, voice);
  } else if (emotion !== 'neutral' && voice.end > target + 2) {
    // 很长的播报，中段保留自然待机；最后一个短表情留到结尾。
    const closing = actions.filter(a => a.kind === 'pose' || a.kind === 'expression')
      .reduce((last, a) => !last || a.at > last.at ? a : last, null);
    if (closing && closing.at > target * 0.4) {
      closing.duration = roundTime(clamp(closing.duration, 0.65, 1.4));
      closing.at = roundTime(Math.min(STAGE_END, voice.end + 0.35) - closing.duration);
    }
  }
  return { ...plan, actions };
}

function placeYawns(actions, voice) {
  const yawns = actions.filter(a => a.kind === 'pose' && a.values?.JawOpen > 0).sort((a, b) => a.at - b.at);
  if (!yawns.length || voice.end + yawns.length * 1.1 > STAGE_END) return;
  let next = 0;
  for (const [index, yawn] of yawns.entries()) {
    const desired = voice.start + (voice.end - voice.start) * (index + 1) / (yawns.length + 1);
    const last = index === yawns.length - 1;
    // 前一个哈欠可以是短促的预兆，最后一个需要更长的停顿才插进台词。
    const pause = voice.pauses.find(p => {
      const start = Math.max(next, p.start);
      return p.end - start >= (last ? 0.48 : 0.34) && start >= desired - 1.5 &&
        (last || start < voice.start + (voice.end - voice.start) * 0.7);
    });
    yawn.at = roundTime(pause ? Math.max(next, pause.start) + 0.04 : Math.max(next, voice.end + 0.06));
    yawn.duration = roundTime(pause ? Math.min(0.9, pause.end - yawn.at - 0.04) : 0.72);
    next = yawn.at + yawn.duration + 0.14;
  }
}

module.exports = {
  varyPosture, analyzeVoice, fitSpeech, speechGestures, speechHandActions, shapeChatMotion, splitChatText,
  speechBeats, beatsByPart, speechBeatActions, motionVocabulary, BEAT_KINDS: LEGACY_BEATS, BEAT_LABELS,
  TONE_STYLES, INTENSITY_SCALE, SPEECH_HAND_DURATION,
};

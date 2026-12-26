'use strict';

const { TAKES, actingStrength } = require('./emotion-takes');

// Ordered like TAKES. Only the small movement *after* the last look is authored
// here. The initial values always come from the very same take as the opening.
const settle = (label, x, y, open, body, face = {}) => ({ label, gaze:{ ParamEyeBallX:x, ParamEyeBallY:y }, open, body, face });
const RELEASES = {
  neutral: [
    // Hold eye contact while leaning in. The blink comes after the shift.
    { ...settle('稍稍前倾，等你接话', .03,.18,.91, { AngleY:-2.6, AngleZ:-3.4, LeanInput:-4.8 },
      { ParamBrowLY:.13, ParamBrowRY:.13 }), blink:1.49, settleAt:1.26 },
    // The nod already happened in the opening. Raise the chin just once.
    { ...settle('点完头，抬眼看你', 0,.22,.98, { AngleY:2.6, AngleZ:.3, LeanInput:-.7 },
      { ParamMouthForm:.13, EyeSmile:.09 }), blink:1.04, settleAt:1.52 },
    // Return the gaze before straightening the head.
    { ...settle('视线先回，歪头多留一拍', .29,.04,1, { AngleX:-2.7, AngleY:.7, AngleZ:5.6, LeanInput:-2.6 },
      { ParamBrowLY:.12, ParamBrowRY:.12 }), blink:1.24, settleAt:1.71 },
  ],
  happy: [
    settle('抿着笑偷瞄回来', -.21,.09,.73, { AngleZ:-3 }, { EyeSmile:.41 }),
    settle('点完头抬眼看你', 0,.21,.94, { AngleY:1.7 }, { ParamMouthForm:.34 }),
    settle('欢呼后笑着缓口气', .1,.04,.57, { AngleZ:-5, LeanInput:1.4 }, { EyeSmile:.52 }),
  ],
  excited: [
    settle('眼睛亮着等你接话', .14,.18,1.08, { LeanInput:-4 }, { ParamBrowLY:.22, ParamBrowRY:.22 }),
    settle('放下手指看你的反应', -.24,.1,.89, { AngleX:2, AngleZ:4 }),
    settle('从前倾中弹回一点', 0,.12,.75, { AngleY:1, LeanInput:2.2, PositionY:-1.6 }, { EyeSmile:.37 }),
  ],
  shy: [
    settle('被发现又垂下眼', -.17,-.34,.72, { AngleY:-5.2, AngleZ:2 }),
    settle('低着头悄悄抬眼', .28,.29,.82, { AngleY:-5, AngleX:3 }),
    settle('忍住笑把脸偏开', .34,-.17,.61, { AngleZ:4, AngleX:5 }, { EyeSmile:.46 }),
  ],
  affectionate: [
    settle('贴近一点继续听', 0,.16,.85, { LeanInput:-5.5, AngleZ:-2 }),
    settle('歪着头等你的夸奖', .08,.25,.92, { AngleY:1.8, AngleZ:4 }, { BrowInnerUp:.19 }),
    settle('蹭完慢慢坐好', -.12,.1,.64, { LeanInput:-1, AngleZ:-5 }, { EyeSmile:.41 }),
  ],
  proud: [
    settle('抿着嘴角低眼笑', -.13,-.15,.75, { AngleY:2.8 }, { MouthSmile_R:.37 }),
    settle('慢慢放松肩膀', .19,-.11,.86, { AngleY:2, LeanInput:-1.5 }, { ParamBrowLY:.26 }),
    settle('下巴还抬着，偷看你一眼', -.37,-.08,.8, { AngleY:4.1, AngleZ:3 }, { ParamBrowRY:.31 }),
  ],
  annoyed: [
    settle('余光再看你一下', .34,.04,.79, { AngleX:-2.8 }),
    settle('别着脸先松开嘴角', .29,.09,.73, { AngleX:-6, AngleZ:-3 }, { MouthX:-.04 }),
    settle('收回指尖，眉头慢慢松开', 0,-.08,.95, { LeanInput:-1.5, AngleY:-2.8 }),
  ],
  sleepy: [
    settle('脑袋还在往下沉', 0,-.21,.48, { AngleY:-8, PositionY:-1 }),
    settle('打完哈欠懒懒垂头', -.14,-.09,.53, { AngleY:-3, AngleZ:-4 }),
    settle('撑了一下又犯困了', 0,-.14,.61, { AngleY:-5, LeanInput:-2 }),
  ],
  surprised: [
    settle('歪着头再确认一眼', -.2,.08,.99, { AngleZ:-4.7 }, { ParamBrowLY:.24 }),
    settle('稳住身子缓过神', 0,.12,.9, { AngleY:1.4, LeanInput:-2.5 }),
    settle('顺着指尖看回你', .24,.11,1.04, { AngleX:1, AngleZ:3 }, { ParamBrowRY:.29 }),
  ],
  sad: [
    settle('抬眼陪着你', 0,.17,.87, { AngleY:-2, LeanInput:-2.6 }),
    settle('低头慢慢呼气', .09,-.27,.71, { AngleY:-6.9, PositionY:-1.9 }, { BrowInnerUp:.34 }),
    settle('把委屈咽回去', -.12,-.18,.8, { AngleY:-4.5 }, { Mouthpucker:0, BrowInnerUp:.37 }),
  ],
  greeting: [
    settle('点完头温柔地看你', 0,.09,.93, { AngleY:.8 }),
    settle('行礼后站稳', 0,.03,.97, { AngleY:1.7, AngleZ:.6 }),
    settle('带着笑歪头等你', .1,.06,.66, { AngleZ:4.2, LeanInput:-2.3 }, { EyeSmile:.43 }),
  ],
  playful: [
    settle('余光还在偷看', .35,.1,.86, { AngleZ:2.8 }, { MouthSmile_R:.3 }),
    settle('收起坏笑，装作若无其事', 0,.04,.85, { AngleZ:5, AngleX:-1.6 }, { MouthX:0, MouthSmile_L:.2, MouthSmile_R:.27, ParamBrowRY:.12 }),
    settle('探回身子还在笑', -.12,.12,.63, { AngleX:-1, AngleZ:2.8, LeanInput:.7 }, { EyeSmile:.45 }),
  ],
  flustered: [
    settle('避开一眼才看回来', -.29,-.11,.91, { AngleX:-2.7 }),
    settle('目光从旁边落回来', .14,-.13,.9, { AngleZ:-3.4, AngleY:-1 }),
    settle('尴尬地抿住笑', -.21,.04,.77, { AngleX:-2.5, AngleZ:-5 }, { ParamMouthForm:.14 }),
  ],
  confused: [
    settle('眉梢还悬着', -.16,.15,1.04, { AngleZ:-2.8 }, { ParamBrowLY:.29 }),
    settle('保持歪头，身子稍退', 0,.12,.91, { AngleZ:7.8, LeanInput:-1.2 }),
    settle('偏过头再想一下', .27,.12,.98, { AngleZ:4.3, AngleY:1.8 }, { Mouthpucker:.1 }),
  ],
  thinking: [
    settle('目光又落低了一点', .16,-.26,.83, { AngleY:-2.2 }),
    settle('视线从上方落回来', .19,.24,.86, { AngleY:1.5, AngleZ:2.6 }),
    settle('想通后含笑点头', 0,.04,.92, { AngleY:-2, LeanInput:-2 }, { ParamMouthForm:.25 }),
  ],
  pout: [
    settle('撇着嘴偷瞄', .26,.1,.86, { AngleX:-2.9 }, { Mouthpucker:.12 }),
    settle('鼓起的脸颊慢慢松开', -.28,.15,.88, { AngleX:3.7 }, { CheeckPuff:.06 }),
    settle('哼完把嘴收回来', .16,-.08,.79, { AngleY:-3, AngleX:-2.3 }, { Mouthpucker:.06 }),
  ],
};

function trajectory(label, duration, frames) {
  return { kind: 'trajectory', at: 0, duration, label, frames: frames.map(([time, values]) => ({
    time: +time.toFixed(3),
    values: Object.fromEntries(Object.entries(values).map(([id, value]) => [id, +value.toFixed(4)])),
  })) };
}

const scaled = (values, k) => Object.fromEntries(Object.entries(values).map(([id, x]) => [id, x * k]));
const lid = open => ({ ParamEyeLOpen:open, ParamEyeROpen:open });
const JOIN = .23;

function takeAfterglow(turn, index, blinkAt) {
  const { emotion, intensity } = turn;
  const release = Number.isInteger(index) && Object.hasOwn(RELEASES, emotion) && RELEASES[emotion][index];
  if (!release) return null;
  const { name, next, to, blush, sleepy } = TAKES[emotion][index];
  const strength = actingStrength(turn);
  const quiet = emotion === 'neutral';
  const duration = quiet ? (intensity === 'subtle' ? 2.7 : intensity === 'strong' ? 3.2 : 2.95)
    : (intensity === 'subtle' ? 4.55 : intensity === 'strong' ? 5.65 : 5.05) + (sleepy ? .45 : 0);
  const blink = release.blink ?? blinkAt + [.18, .02, -.16][index];
  const eye = open => lid(1 + (open - 1) * strength);
  const startEyes = 1 + (next.open - 1) * .73;
  const [close, hold, reopen] = sleepy ? [.28,.54,.96] : quiet && index === 0 ? [.17,.28,.53] : [.13,.23,.43];
  // First hold the end of the second look. Eyes settle first, then the
  // shoulders. Keep the mouth corner until the very end, with no second peak.
  function relax(label, pose, overrides, gain, settleAt, finish) {
    const start = { ...scaled(overrides, 0), ...scaled(pose, gain) };
    const settled = { ...scaled(start, .57), ...overrides };
    return trajectory(label, duration, [
      [JOIN, scaled(start, strength)], [settleAt, scaled(settled, strength)],
      [finish, scaled(start, 0)],
    ]);
  }
  const actions = [
    relax('嘴角慢慢放松', next.face, release.face, .72, blink + reopen, duration - .19),
    relax('顺着重心收势', to, release.body, .56, release.settleAt ?? blink + (sleepy ? .54 : .29), duration - (quiet ? .36 : .66)),
    trajectory('余光回到主人身上', duration, [
      [JOIN, scaled(next.gaze, .64 * strength)], [blink - .34, scaled(release.gaze, strength)],
      [blink + hold, scaled(release.gaze, (quiet ? .14 : .5) * strength)],
      [duration - (quiet ? .75 : 1.33), scaled(release.gaze, 0)],
    ]),
    trajectory('双眼同步放松', duration, [
      [JOIN, eye(startEyes)], [blink, eye(.42 * startEyes + .58 * release.open)],
      [blink + close, lid(.025)], [blink + hold, lid(.025)],
      [blink + reopen, eye(release.open)], [duration - (quiet ? .53 : .94), lid(1)],
    ]),
  ];
  // key7 is this model's blush. No props, tears, hands or speech opening.
  if (blush) actions.push({ kind:'expression', name:'脸红', at:0, duration:duration - 1.25,
    strength:+(blush * strength * .53).toFixed(4), layer:'exclusive' });
  return { version:1, title:'情绪余韵 · ' + emotion + ' · ' + name, intent:release.label, summary:name + '，' + release.label, actions };
}

// Only computed locally from the matched tail, never from an external score.
function handoffPose(tail) {
  const values = {};
  for (const action of tail.actions) {
    if (action.kind === 'trajectory') Object.assign(values, action.frames[0].values);
    if (action.name === '脸红') values.key7 = action.strength;
  }
  return { values, join:JOIN };
}

// Generated openings put their full-length tracks first. Bring their last
// expressive keyframe to the join pose before the compiler's return to rest.
// Preserve the original objects for word accents and speech tracking.
function matchOpening(plan, tail) {
  const { values, join } = handoffPose(tail);
  const duration = plan.actions[0].duration;
  const authored = [];
  const actions = plan.actions.map(action => {
    if (action.name === '脸红') authored.push('key7');
    if (action.kind !== 'trajectory' || action.at !== 0 || action.duration !== duration) return action;
    const ids = Object.keys(action.frames[0].values);
    if (!ids.some(id => Object.hasOwn(values, id))) return action;
    authored.push(...ids);
    const frames = [...action.frames];
    const last = frames.at(-2);
    frames[frames.length - 2] = { ...last, values:Object.fromEntries(ids.map(id => [id, values[id] ?? 0])) };
    return { ...action, frames };
  });
  return { plan:{ ...plan, actions }, bridge:{ duration, authored, values, join } };
}

module.exports = { takeAfterglow, matchOpening, trajectory };

'use strict';

// Each take has a first look and a response. Gaze, eyelids and head change
// independently. Positive AngleY lifts the chin on this rig.
const smile = (amount, curve = amount * 0.7, brow = 0.16) => ({
  ParamMouthForm: amount, EyeSmile: curve, MouthSmile_L: amount * 0.7, MouthSmile_R: amount * 0.7,
  ParamBrowLY: brow, ParamBrowRY: brow,
});
const frown = (amount, brow, inner = 0) => ({
  ParamMouthForm: -amount, ParamBrowLY: brow, ParamBrowRY: brow, BrowInnerUp: inner,
});
function look(open, x, y, face) { return { open, gaze: { ParamEyeBallX: x, ParamEyeBallY: y }, face }; }
function pose(x, y, tilt, lean = 0, shift = 0, lift = 0) {
  return { AngleX: x, AngleY: y, AngleZ: tilt, LeanInput: lean, PositionX: shift, PositionY: lift };
}

// Reserved roles stay within the chosen emotion: close, conversational, emphatic.
// A gesture is an authored Jingyu entrance/hold/exit, never a raw arm parameter.
const TAKES = {
  happy: [
    { name: '抿嘴偷笑', first: look(.82,-.32,.05,smile(.38)), next: look(.48,.08,.14,smile(.72,.8)),
      from: pose(-6,-4,5), to: pose(2,3,-4,-3), blush: .22 },
    { name: '笑弯眼睛点点头', first: look(.22,0,.13,smile(.89,.92)), next: look(.8,0,.05,smile(.66,.46)),
      from: pose(3,4,-9,-6,2,3), to: pose(-2,-6,3,-2), beat: .41 },
    { name: '探身欢呼', first: look(1.19,0,.2,smile(.7,.16,.54)), next: look(.32,0,.05,smile(.91,.9)),
      from: pose(4,7,6,-12,3,6), to: pose(-6,-3,-10,-4,-3,1), hand: 'hand_on_chest', effect: '爱心眼' },
  ],
  excited: [
    { name: '眼睛一亮', first: look(1.22,.28,.18,smile(.42,.12,.5)), next: look(.97,0,.06,smile(.71,.34)),
      from: pose(5,4,3,-4), to: pose(0,-2,-4,-8), beat: .37 },
    { name: '竖指说重点', first: look(1.14,0,.19,smile(.72,.23,.52)), next: look(.66,-.18,.06,smile(.84,.72)),
      from: pose(-5,5,-9,-11,-3,5), to: pose(5,-2,7,-5,4,1), hand: 'point' },
    { name: '笑着扑过来', first: look(.31,0,0,smile(.9,.94)), next: look(1.22,0,.21,smile(.85,.25,.59)),
      from: pose(-6,-5,11,4,-4), to: pose(1,6,-5,-16,2,7), beat: .36, effect: '兔牙' },
  ],
  shy: [
    { name: '垂眼偷看', first: look(.63,-.46,-.52,{...smile(.16),BrowInnerUp:.48}), next: look(.93,.28,.42,smile(.39)),
      from: pose(-10,-12,7,4), to: pose(-5,-6,3), blush: .68, beat: .58 },
    { name: '捂心躲开', first: look(.84,.52,-.21,smile(.43)), next: look(.34,-.08,-.36,smile(.55,.6)),
      from: pose(11,-5,-11,6,3), to: pose(4,-13,4,5,-2), hand:'hand_on_chest', blush: .82 },
    { name: '被夸得笑出声', first: look(1.15,-.13,.13,{...smile(.21,.08,.58),BrowInnerUp:.43}), next: look(.22,.19,-.11,smile(.81,.88)),
      from: pose(-4,3,4,8), to: pose(9,-10,12,-4,3), blush: .91, beat: .35 },
  ],
  affectionate: [
    { name: '靠近听你说', first: look(.86,.16,.32,{...smile(.33),BrowInnerUp:.44}), next: look(.68,0,.22,smile(.51,.55)),
      from: pose(-4,-5,-10,-5), to: pose(0,-2,-5,-10), blush: .29 },
    { name: '歪头讨夸', first: look(.99,-.18,.48,{...smile(.2),BrowInnerUp:.55}), next: look(.55,.08,.12,smile(.76,.74)),
      from: pose(7,-8,14,-9,4), to: pose(0,3,6,-3), blush: .45, hand:'hand_on_chest' },
    { name: '鼓腮蹭过来', first: look(.75,.28,.15,{...frown(.19,-.16),CheeckPuff:.67,Mouthpucker:.4}), next: look(.33,0,.22,smile(.73,.87)),
      from: pose(-8,-3,6,2,-5), to: pose(4,-5,-14,-13,5), blush: .49, beat: .39 },
  ],
  proud: [
    { name: '忍不住嘴角上扬', first: look(.78,-.21,-.16,{...smile(.36),MouthSmile_R:.61}), next: look(.55,0,-.12,smile(.7,.58)),
      from: pose(3,6,-3), to: pose(-3,8,5,2) },
    { name: '挑眉挺胸', first: look(.68,.22,-.33,{...smile(.63,.2),ParamBrowLY:.79,MouthSmile_L:.8,MouthSmile_R:.17}), next: look(.85,0,-.12,smile(.51,.24)),
      from: pose(-10,13,5,7), to: pose(-3,6,2,3), hand:'hand_on_chest', beat: .56 },
    { name: '扬下巴等夸', first: look(.31,0,-.12,smile(.81,.68,.32)), next: look(.83,-.43,-.18,{...smile(.62),ParamBrowRY:.71}),
      from: pose(6,15,-9,7,3,4), to: pose(8,8,8,-6), effect: '单片眼镜' },
  ],
  annoyed: [
    { name: '无声侧瞥', first: look(.58,.69,.13,frown(.47,-.38)), next: look(.74,.18,-.07,frown(.28,-.24)),
      from: pose(-7,3,-4), to: pose(-4,1,1), beat:.59 },
    { name: '抿嘴别过脸', first: look(.72,-.21,-.12,frown(.71,-.59)), next: look(.43,.49,.18,{...frown(.56,-.43),MouthX:-.22}),
      from: pose(4,-4,6,-4), to: pose(-14,6,-7,4,-4) },
    { name: '眯眼认真警告', first: look(.49,0,.02,frown(.85,-.75)), next: look(.86,0,-.13,frown(.66,-.54)),
      from: pose(0,5,-6,5), to: pose(1,-7,2,-12), hand:'point', effect:'黑脸' },
  ],
  sleepy: [
    { name: '眼皮打架', first: look(.34,0,-.29,frown(.02,-.14)), next: look(.56,.11,-.11,smile(.13,.05,0)),
      from: pose(3,-6,5), to: pose(1,-11,3,-4), sleepy:true },
    { name: '打个哈欠', first: look(.47,-.18,-.12,frown(.03,-.18)), next: look(.22,0,-.08,{...frown(.09,.05,.46),Mouthpucker:.24}),
      from: pose(-6,-7,-7), to: pose(-3,6,-11,4), sleepy:true, yawn:true },
    { name: '点头惊醒', first: look(.21,0,-.32,frown(.12,-.21)), next: look(1.14,.09,.21,frown(.07,.62,.32)),
      from: pose(5,-15,11,-6,1,-4), to: pose(-2,6,-3,5,0,3), sleepy:true, beat:.56 },
  ],
  surprised: [
    { name: '抬眉确认', first: look(1.19,.12,.07,frown(.05,.66,.33)), next: look(.99,0,0,{...smile(.2),ParamBrowLY:.58}),
      from: pose(2,4,2,4), to: pose(-2,-2,-8,-4), beat:.35 },
    { name: '睁圆眼后仰', first: look(1.32,0,.12,{...frown(.06,.78,.63),Mouthpucker:.38}), next: look(1.07,0,.06,frown(.12,.3)),
      from: pose(0,7,3,11,0,4), to: pose(2,-3,-6,-3), beat:.36 },
    { name: '愣住再指给你看', first: look(1.35,-.51,.02,frown(.23,.85,.52)), next: look(1.14,.33,.18,{...smile(.31),ParamBrowRY:.64}),
      from: pose(-10,8,-12,9,-4), to: pose(5,-4,6,-9,4), hand:'point', beat:.38 },
  ],
  sad: [
    { name: '低头安静陪着', first: look(.72,-.15,-.39,frown(.48,.09,.62)), next: look(.86,.04,.15,frown(.24,.1,.42)),
      from: pose(-4,-9,-3), to: pose(0,-4,4,-4), beat:.57 },
    { name: '垂眼轻叹', first: look(.61,.24,-.55,frown(.76,.18,.83)), next: look(.53,0,-.32,frown(.61,.05,.7)),
      from: pose(4,-10,5), to: pose(0,-14,-4,-4,0,-3), hand:'hand_on_chest' },
    { name: '忍着委屈抬眼', first: look(.44,-.18,-.5,frown(.82,.08,.9)), next: look(.98,0,.4,{...frown(.65,.28,.84),Mouthpucker:.25}),
      from: pose(-7,-14,-8,4), to: pose(0,-6,3,-5), beat:.58 },
  ],
  greeting: [
    { name: '笑着轻点头', first: look(.96,0,.06,smile(.48)), next: look(.73,0,.14,smile(.61,.6)),
      from: pose(0,2,2,-2), to: pose(0,-6,0,-5), beat:.38 },
    { name: '抚胸行礼', first: look(.76,0,.11,smile(.62)), next: look(.97,0,.05,smile(.52)),
      from: pose(-1,-11,-3,-9), to: pose(0,4,3), hand:'hand_on_chest' },
    { name: '歪头迎上来', first: look(1.12,-.12,.22,smile(.74,.27,.41)), next: look(.28,0,0,smile(.86,.9)),
      from: pose(-4,4,-10,-12,-4,5), to: pose(4,1,8,-7,3,1), blush:.21 },
  ],
  playful: [
    { name: '偷偷瞄一眼', first: look(.88,.63,.17,{...smile(.21,.1),MouthX:.19}), next: look(.66,-.11,.12,smile(.61,.45)),
      from: pose(-8,0,7), to: pose(2,-3,4,-4), beat:.56 },
    { name: '装乖后坏笑', first: look(1.09,0,.21,{...smile(.09,.08),BrowInnerUp:.48}), next: look(.59,.19,.07,{...smile(.72,.34),ParamBrowRY:.63,MouthSmile_R:.85,MouthSmile_L:.14,MouthX:.15}),
      from: pose(0,-4,-3,-3), to: pose(-5,5,12,-8,3), beat:.42 },
    { name: '探头逗你', first: look(.61,-.39,.17,{...smile(.7,.27),ParamBrowLY:.52}), next: look(.26,.12,.07,smile(.89,.93)),
      from: pose(7,4,-14,-11,-4), to: pose(-6,-4,9,-6,4), hand:'point', effect:'兔牙' },
  ],
  flustered: [
    { name: '移开视线', first: look(1.04,.44,-.16,frown(.16,.3,.34)), next: look(.8,-.24,.11,smile(.21,.15,.04)),
      from: pose(7,-2,-4,3), to: pose(-3,-5,3), blush:.28, beat:.4 },
    { name: '左右找补', first: look(1.15,-.52,.14,{...frown(.27,.22,.35),ParamBrowLY:.61}), next: look(.95,.5,-.09,frown(.12,.02,.5)),
      from: pose(-9,4,9,6,-4), to: pose(9,-6,-8,-3,4), hand:'hand_on_chest', beat:.36 },
    { name: '一怔后干笑', first: look(1.31,0,.12,frown(.39,.74,.6)), next: look(.51,-.38,.04,smile(.47,.13,-.19)),
      from: pose(2,8,4,12,0,3), to: pose(-7,-5,-13,4,-4), effect:'流冷汗', beat:.35 },
  ],
  confused: [
    { name: '挑眉等解释', first: look(.95,-.22,.09,{...frown(.1,0,.15),ParamBrowLY:.63}), next: look(1.04,.07,0,frown(.12,.23,.35)),
      from: pose(-4,-2,-8), to: pose(1,2,-4,-3) },
    { name: '歪头凑近看', first: look(1.08,.37,.21,{...frown(.16,-.1),ParamBrowRY:.65,Mouthpucker:.27}), next: look(.83,0,0,frown(.29,.1,.31)),
      from: pose(5,3,13), to: pose(-3,-6,18,-10,3) },
    { name: '愣住换边想', first: look(.68,-.44,.18,frown(.28,-.38,.09)), next: look(1.23,.11,.02,{...frown(.17,.52,.63),Mouthpucker:.3}),
      from: pose(-8,-4,-14,-3), to: pose(4,6,10,8), beat:.39, effect:'圈圈眼' },
  ],
  thinking: [
    { name: '垂眸斟酌', first: look(.74,.24,-.41,frown(.1,-.18)), next: look(.9,-.07,.03,frown(.04,.09)),
      from: pose(6,-7,-3), to: pose(0,-2,3,-3), beat:.6 },
    { name: '看向斜上方', first: look(.89,.52,.62,{...frown(.14,-.25),Mouthpucker:.27}), next: look(.75,.12,.31,frown(.13,-.1)),
      from: pose(7,7,9), to: pose(2,4,4,-3), beat:.59 },
    { name: '想通了竖起手指', first: look(.54,-.38,.35,frown(.28,-.41)), next: look(1.19,0,.11,smile(.49,.13,.54)),
      from: pose(-6,2,-11,4), to: pose(0,6,4,-8,2,5), hand:'point', beat:.39 },
  ],
  pout: [
    { name: '抿嘴闹别扭', first: look(.8,-.4,-.09,{...frown(.36,-.24),Mouthpucker:.39}), next: look(.9,.26,.15,frown(.18,-.14,.19)),
      from: pose(-8,-4,4,3), to: pose(-4,-2,-3), blush:.26 },
    { name: '鼓腮偷看', first: look(.66,.39,-.1,{...frown(.54,-.36),CheeckPuff:.88,Mouthpucker:.62}), next: look(.93,-.37,.23,{...frown(.31,-.2),CheeckPuff:.4}),
      from: pose(13,-5,-8,5,4), to: pose(7,0,-4,2), blush:.39, beat:.55 },
    { name: '扭过头再哼一声', first: look(.4,-.51,.09,{...frown(.74,-.51),CheeckPuff:.9}), next: look(.73,.31,-.23,{...frown(.45,-.4),Mouthpucker:.61}),
      from: pose(-15,7,11,6,-5), to: pose(-6,-9,-3,-7), effect:'＞＜' },
  ],
  neutral: [
    { name: '静静听着', first: look(.97,0,-.07,smile(.08,.03,.04)), next: look(1,0,.05,smile(.14,.08,.08)),
      from: pose(0,-2,2,-2), to: pose(0,1,0) },
    { name: '轻声应答', first: look(1,.08,.06,smile(.21,.1,.14)), next: look(.89,0,.08,smile(.25,.18,.04)),
      from: pose(2,2,-3,-2), to: pose(0,-4,1,-3), beat:.39 },
    { name: '侧头再看回来', first: look(.92,-.28,.14,frown(.05,-.08)), next: look(1.04,.07,.03,smile(.17,.07,.18)),
      from: pose(-4,1,-6), to: pose(1,1,2,-4) },
  ],
};

function calm(turn) {
  return ['soft', 'hesitant', 'serious', 'firm', 'drowsy', 'tearful'].includes(turn.tone);
}

function actingStrength(turn) {
  const base = turn.intensity === 'subtle' ? .76 : turn.intensity === 'strong' ? 1.06 : 1;
  return base * (calm(turn) ? .88 : 1);
}

module.exports = { TAKES, calm, actingStrength };

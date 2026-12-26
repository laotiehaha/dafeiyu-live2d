'use strict';

// Only short-lived, local signals. No transcript, persistent counter or model calls.
const {speakingContext}=require('./generated/intent');
const TTL = 10 * 60_000;
const praise = /^(?:真棒|好棒|真厉害|真靠谱|真可爱)[！!。呀啊哦~～]*$|你.{0,6}(?:真棒|好棒|真厉害|真靠谱|真可爱|真能干|太棒了)|多亏你|夸夸你|干得漂亮|真棒呀/u;
const serious = /好累|有点累|失落|低落|烦死|心烦|委屈|认真|正事|严肃|出事|难受|伤心|生病|去世|焦虑|崩溃|不舒服|求助|帮我|报错|错误|怎么办|怎么做|怎么解决|解释|翻译|查一下|提醒|日程|详细|换个?话题|不聊这个|别闹|别得意|别开玩笑|说重点|只说|原样|逐字/u;
const hush = /安静|别说了|别吵|不用说话|别问|别打扰|不要打扰|陪我坐|让我静静|小声点/u;
const softMoods = new Map([
  ['happy','开心'], ['excited','开心'], ['playful','俏皮'], ['proud','小得意'],
  ['shy','害羞'], ['affectionate','亲近'], ['sleepy','困倦'],
]);
const sensitive = (emotion,tone) => ['sad','angry','anger','annoyed','flustered','pout'].includes(emotion) ||
  ['serious','firm'].includes(tone);

function createLife(now = Date.now) {
  let mood, epoch = 0, lastTime = now(), lastId = 0;
  function reset() { mood = null; epoch++; }
  function clock() {
    const time = now();
    if (time < lastTime || time - lastTime >= TTL) reset();
    if (mood && time >= mood.until) mood = null;
    lastTime = time;
    return time;
  }
  function view(env = {}, text = '') {
    const time = clock(), hour = new Date(time).getHours();
    const night = hour >= 23 || hour < 6;
    const prefs = {...env.habits?.active,...env.habits?.session,...env.habits?.immediate};
    const quiet = env.dnd || env.habits?.quiet || hush.test(text);
    const context = speakingContext(text);
    const business = env.task || context.serious || serious.test(text);
    const activity = quiet ? '安静' : env.focus ? '专注' : business ? '正事' :
      env.listening ? '倾听' : env.watching ? '陪看' : '日常';
    const blocked = !!(quiet || env.focus || business);
    const gentle = prefs.tone === 'soft' || env.watching || env.listening;
    const energy = blocked ? '收敛' : night ? '夜间放松' : gentle ? '轻柔' : prefs.tone==='lively' ? '活跃' : '平常';
    const weight = mood && !blocked ? Math.min(mood.left/3,(mood.until-time)/TTL) : 0;
    const feeling = weight ? mood.label : '';
    const mellow = ['害羞','亲近','困倦'].includes(feeling);
    const lift = blocked ? 0 : night || gentle ? -.7 : (prefs.tone==='lively' ? .25 : 0);
    const drive = Math.max(-1, Math.min(1, lift + weight * (mellow ? -.45 : lift < 0 ? .15 : 1)));
    const hint = blocked || (!feeling && !lift) ? '' :
      '此刻状态（只影响口吻，不复述）：'+activity+'，精力'+energy+'。'+
      (feeling ? '还有'+(weight>.6?'一点':'很淡的')+feeling+'，可以自然带过。' : '')+
      '服从当前话题和人设，不捏造经历，不要求主人休息，不沿用强表情。';
    return {epoch,activity,energy,blocked,drive,hint,feeling,source:feeling?mood.source:'',
      left:feeling?mood.left:0,until:feeling?mood.until:0,
      praised:!blocked && praise.test(text) && !/不是|不觉得|哪有|才不/u.test(text)};
  }
  function finish(ticket,{id,shown,cancelled,emotion,tone,touch=false}) {
    const time = clock();
    if (!ticket || ticket.epoch!==epoch || !Number.isSafeInteger(id) || id<=lastId) return;
    lastId=id;
    if (!shown || cancelled) return;
    if (ticket.blocked || sensitive(emotion,tone)) { mood=null; return; }
    const label = softMoods.get(emotion) || (ticket.praised ? '小得意' : '');
    if (label && (ticket.praised || touch || !mood || mood.label!==label)) {
      mood={label,left:3,until:time+TTL,source:touch?'本地点触':ticket.praised?'主人夸奖':'已呈现的回复'};
    } else if (mood && --mood.left<=0) mood=null;
  }
  return {view,finish,reset};
}

function lifeVoice(profile,state,emotion,tone) {
  if (!state?.drive || sensitive(emotion,tone)) return profile;
  const delta = state.drive * .035;
  const result = {...profile, rate:+(profile.rate*(1+delta)).toFixed(4)};
  if (profile.pauseMs) result.pauseMs = Math.round(profile.pauseMs-25*state.drive);
  else if (state.drive<-.3) Object.assign(result,{pauseMs:Math.round(-65*state.drive), at:.48});
  return result;
}

module.exports={createLife,lifeVoice,sensitive};

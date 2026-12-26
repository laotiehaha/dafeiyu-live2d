'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { Notification, powerMonitor } = require('electron');

module.exports = async function run({ root, panel, stage, read, until, report, state, send, submitted, capture, requests }) {
  const qa = global.__qaDaily, store = qa.store;
  await read(panel, 'window.petCfg.save({chatSpeech:false,chatAfterglow:false,scheduleVoice:false})');
  const ask = async input => {
    await until(() => read(panel, "!document.getElementById('chatSendButton').disabled"), 'chat is ready');
    const before = (await state()).historyRevision;
    await send(input);
    return until(async () => {
      const s = await state();
      return !s.active && s.historyRevision > before && s.history.at(-2)?.content === input ? s.history.at(-1).content : null;
    }, 'local chat receipt: ' + input, 40000);
  };
  const schedule = (action, input) => read(panel, `window.petManager.schedule(${JSON.stringify(action)},${JSON.stringify(input)})`);
  const items = async () => (await schedule('list')).items;
  const pages = () => read(stage, 'window.qaPages');
  const atTomorrow = (h, m) => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); return +d; };
  const modelStart = requests();
  const choose = async (index, label, screenshot) => {
    const selector = `#pet-bubble.has-choices button:nth-child(${index})`;
    await until(() => read(stage, `document.querySelector(${JSON.stringify(selector)})?.textContent === ${JSON.stringify(label)}`), 'bubble option ' + label);
    const fits = await read(stage, `(() => { const el = document.querySelector('#pet-bubble.has-choices'); const r = el.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && getComputedStyle(el).pointerEvents === 'auto'; })()`);
    assert(fits, 'choice bubble stays inside the visible stage and receives input');
    if (screenshot) await capture(stage, path.join(root, screenshot));
    await read(stage, `document.querySelector(${JSON.stringify(selector)}).click();void 0`);
    return until(async () => {
      const s = await state(); return !s.active && s.history.at(-2)?.content === label ? s.history.at(-1).content : null;
    }, 'clicked option receipt ' + label, 40000);
  };

  assert.equal((await read(panel, "window.petManager.commissions('list')")).enabled, false);
  assert.match(await ask('陪我专注1分钟'), /1 分钟/);
  const first = store.focusStatus();
  assert(store.focusActive());
  assert.equal(qa.proactiveEnvironment().busy, true);
  assert.equal(qa.canAutomaticScreen(), false);
  assert.match(await ask('现在几点'), /现在是/);
  assert.match(await ask('陪我专注1分钟'), /这轮还在走/);
  assert.equal(store.focusStatus().id, first.id);
  assert.match(await ask('延长专注1分钟'), /再加 1 分钟/);
  const extended = store.focusStatus();
  assert.equal(extended.deadline_at, first.deadline_at + 60_000);
  global.__qaDailyOffset = first.deadline_at + 100 - Date.now();
  assert(store.focusActive());
  assert.equal(store.receipts(first.id).length, 0);

  let notices = 0;
  const show = Notification.prototype.show;
  Notification.prototype.show = function () { notices++; this.emit('show'); };
  try {
    powerMonitor.emit('lock-screen');
    powerMonitor.emit('suspend');
    global.__qaDailyOffset = extended.deadline_at + 100 - Date.now();
    await until(() => store.receipts(first.id)[0]?.delivery === 'waiting', 'focus ended while locked');
    assert(!(await pages()).some(text => text.includes('专注时间到啦')));
    powerMonitor.emit('resume');
    await schedule('save', { title: '专注期间的普通日程', dueAt: Date.now() + 1500, repeat: 'once' });
    await until(() => notices === 1, 'ordinary notification during lock');
    assert.equal(store.receipts(first.id)[0].delivery, 'waiting');
    powerMonitor.emit('unlock-screen');
    await until(() => store.receipts(first.id)[0].delivery === 'displayed', 'focus end visibly acknowledged after unlock');
    await until(async () => !(await state()).active, 'focus reply has finished');
    assert.equal((await pages()).filter(text => text.includes('专注时间到啦')).length, 1);
  } finally { Notification.prototype.show = show; }
  assert.match(await ask('再来一轮'), /25 分钟/);
  const second = store.focusStatus();
  assert.notEqual(second.id, first.id);
  assert.match(await ask('提前结束专注'), /这轮就到这儿/);
  assert.equal(store.focusStatus().result, 'early');
  assert.deepEqual(store.receipts(second.id), []);
  report('PASS one focus deadline survives extension, lock/suspend/resume and manual interruption; ordinary reminder still delivers; finish only once');

  await schedule('save', { title: '收快递', dueAt: atTomorrow(18, 0), repeat: 'once' });
  await schedule('save', { title: '回电话', dueAt: atTomorrow(18, 5), repeat: 'once' });
  const call = (await items()).find(row => row.title === '回电话');
  assert.match(await ask('明天日程简报'), /2 条提醒[\s\S]+收快递[\s\S]+回电话/);
  assert.match(await ask('看看明天的日程冲突'), /18:20[\s\S]+确认改期/);
  assert.equal((await items()).find(row => row.id === call.id).due_at, atTomorrow(18, 5));
  await schedule('save', { title: '后来新增的提醒', dueAt: atTomorrow(20, 0), repeat: 'once' });
  assert.match(await ask('确认改期'), /没改日程/);
  await read(panel, 'window.petCfg.save({chatSpeech:true,chatSpeechSegments:true})');
  await read(stage, `window.qaDailyAudio=0;const AudioBeforeDaily=window.Audio;
    window.Audio=function(...args){const audio=new AudioBeforeDaily(...args);
      audio.addEventListener('playing',()=>window.qaDailyAudio++,{once:true});return audio};
    window.Audio.prototype=AudioBeforeDaily.prototype;void 0`);
  assert.match(await ask('看看明天的日程冲突'), /确认改期/);
  assert(await read(stage, 'window.qaDailyAudio > 0'), 'the full proposal passes through actual playback');
  assert.match(await choose(1, '确认改期', 'choice-bubble.png'), /现在是明天18:20/);
  assert.equal((await items()).find(row => row.id === call.id).due_at, atTomorrow(18, 20));
  assert.equal((await items()).find(row => row.title === '收快递').due_at, atTomorrow(18, 0));
  report('PASS bounded brief stays read-only; changing the schedule invalidates the offer; only explicit confirmation moves the selected item');

  await read(panel, 'window.petCfg.save({chatSpeech:false})');
  assert.match(await ask('记住我的相处偏好：打招呼时轻轻歪头'), /确认相处偏好/);
  assert.match(await choose(2, '暂不记住'), /先不记/);
  assert.equal(qa.memory.getFact('相处习惯·招呼'), undefined);
  assert.match(await ask('记住我的相处偏好：打招呼时轻轻点头'), /确认相处偏好/);
  assert.equal(qa.memory.getFact('相处习惯·招呼'), undefined);
  assert.match(await choose(1, '记住偏好'), /轻轻点头/);
  assert.equal(qa.memory.getFact('相处习惯·招呼').value, '轻轻点头');
  const motionStart = submitted.length;
  assert.match(await ask('你好'), /主人/);
  const plans = submitted.slice(motionStart).filter(plan => plan.title === '相处习惯 · 轻点头');
  assert.equal(plans.length, 1);
  assert(plans[0].actions.some(action => action.kind === 'nod' && action.duration < 1));
  assert.doesNotMatch((await state()).note || '', /表演未能播放/);
  assert.match(await ask('撤销招呼习惯'), /恢复原来的动作/);
  assert.equal(qa.memory.getFact('相处习惯·招呼'), undefined);
  assert.match(await ask('查看相处偏好'), /没有额外/);
  assert.equal(requests(), modelStart);
  report('PASS confirmed local preference plays a single small motion through the actual stage; revocation removes the same memory; model requests=0');
};

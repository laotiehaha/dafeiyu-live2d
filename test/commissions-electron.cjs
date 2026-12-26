'use strict';
const assert = require('node:assert/strict');
const { powerMonitor, Notification } = require('electron');
const { REPORT_WINDOW } = require('./src/commissions');

module.exports = async function run({ panel, stage, read, until, report, state, send, requests }) {
  const store = global.__qaCommissions();
  assert(store);
  await read(panel, "window.petCfg.save({chatSpeech:false,chatAfterglow:false,scheduleVoice:false}).then(()=>window.petManager.commissions('enable',{enabled:true}))");
  const follow = (requestKey, target, followAt = Date.now(), allowVoice = false) => {
    const row = store.create({ kind: 'followup', requestKey, target, followAt, allowVoice });
    return store.change(row.id, row.revision, 'confirm');
  };
  const delivery = row => store.receipts(row.id)[0]?.delivery;
  const inactive = () => until(async () => !(await state()).active, 'output idle');
  const pages = () => read(stage, 'window.qaPages');
  const modelStart = requests();

  powerMonitor.emit('lock-screen');
  const locked = follow('locked', '锁屏队列');
  const stale = follow('stale', '过期内容', Date.now() - REPORT_WINDOW - 1000);
  await until(() => delivery(locked) === 'waiting' && delivery(stale) === 'skipped', 'locked receipt states');
  assert.equal((await state()).active, false);
  assert(!(await pages()).length);
  powerMonitor.emit('unlock-screen');
  await until(() => delivery(locked) === 'displayed', 'unlock stage acknowledgment');
  assert((await pages()).some(text => text.includes('锁屏队列')));
  await inactive();
  assert(!(await pages()).some(text => text.includes('过期内容')));
  assert.equal(requests(), modelStart);
  report('PASS screen lock defers output, unlock displays only the fresh commission; model requests=0');

  // Hold the actual renderer's pagination promise so a user can interrupt before the first page.
  await read(stage, `const originalPages=window.__petBubblePages;
    window.__petBubblePages=(text)=>text.includes('可打断')?new Promise(resolve=>{
      window.qaReleaseCommission=()=>resolve(originalPages(text));
    }):originalPages(text);void 0`);
  const interrupted = follow('interrupt', '可打断');
  await until(() => read(stage, 'typeof window.qaReleaseCommission==="function"'), 'commission waits before presentation');
  assert.equal(delivery(interrupted), 'claimed');
  await until(() => read(panel, '!document.querySelector("#chatSendButton").disabled'), 'user can submit during background output');
  await send('calm');
  await until(async () => delivery(interrupted) === 'skipped' && (await state()).origin === 'user', 'user input preempts commission');
  await read(stage, 'window.qaReleaseCommission();void 0');
  await inactive();
  assert(!(await pages()).some(text => text.includes('可打断')));
  assert.equal(requests(), modelStart + 1);
  report('PASS manager input interrupts a claimed report before rendering; late renderer callback cannot acknowledge');

  await read(stage, 'delete window.qaReleaseCommission;void 0');
  const quiet = follow('dnd-in-flight', '勿扰时可打断');
  await until(() => read(stage, 'typeof window.qaReleaseCommission==="function"'), 'commission waits while DND changes');
  await read(panel, "window.petManager.proactive('save',{proactiveDnd:true})");
  await until(() => delivery(quiet) === 'skipped', 'DND interrupts undelivered report');
  await read(stage, 'window.qaReleaseCommission();void 0');
  assert(!(await pages()).some(text => text.includes('勿扰时可打断')));
  await read(panel, "window.petManager.proactive('save',{proactiveDnd:false})");
  report('PASS enabling do-not-disturb cancels a report still waiting to render');

  const notifications = [];
  const notify = Notification.prototype.show;
  Notification.prototype.show = function () { notifications.push(this.body); this.emit('show'); };
  try {
    const dueAt = Date.now() + 1800;
    await read(panel, `window.petManager.schedule('save',{title:'优先日程',dueAt:${dueAt},repeat:'once'})`);
    const secondary = follow('lower-priority', '稍后跟进', dueAt);
    await until(() => notifications.includes('优先日程'), 'ordinary reminder notified');
    assert.notEqual(delivery(secondary), 'displayed');
    await until(() => delivery(secondary) === 'displayed', 'commission after reminder');
    const visible = await pages();
    const reminder = visible.findIndex(text => text.includes('优先日程'));
    assert(reminder >= 0 && reminder < visible.findIndex(text => text.includes('稍后跟进')));
    assert.equal(requests(), modelStart + 1);
    report('PASS simultaneous ordinary reminder and commission: notification and reminder bubble first; model requests=0');
  } finally { Notification.prototype.show = notify; }
  await inactive();

  await read(panel, 'window.petCfg.save({chatSpeech:true})');
  await read(stage, `window.qaCommissionAudio=0;const AudioBeforeCommission=window.Audio;
    window.Audio=function(...args){const audio=new AudioBeforeCommission(...args);
      audio.addEventListener('playing',()=>window.qaCommissionAudio++,{once:true});return audio};
    window.Audio.prototype=AudioBeforeCommission.prototype;void 0`);
  const silent = follow('no-voice-permission', '静音许可测试');
  await until(() => delivery(silent) === 'displayed', 'silent commission acknowledgment');
  assert.equal(await read(stage, 'window.qaCommissionAudio'), 0);
  await inactive();
  const voiced = follow('voice-permission', '语音许可测试', Date.now(), true);
  await until(() => delivery(voiced) === 'displayed', 'voiced commission acknowledgment');
  assert.equal(await read(stage, 'window.qaCommissionAudio'), 1);
  assert.equal(requests(), modelStart + 1);
  report('PASS commission voice requires permission and uses the existing audio start acknowledgment; model requests=0');
};

'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { app, Notification, safeStorage } = require('electron');
let lookups = 0, startAt, evidence;
let proposals = 0;
function install(root) {
  const memory = require('./src/memory').openMemory(path.join(root, 'data/memory.sqlite'));
  try { memory.record('就看刚才那场球吧。', '就这一场：01:30，曼联主场对测试队。'); }
  finally { memory.close(); }
  startAt = Math.ceil((Date.now() + 36 * 3600000) / 3600000) * 3600000;
  const fixture = stamp => {
    const d = new Date(stamp), dateQuote = `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`, timeQuote = `${String(d.getUTCHours()).padStart(2,'0')}:00`;
    return { sources: [{ title: '模拟官方赛程', url: 'https://example.org/fixture', summary: `${dateQuote} ${timeQuote} UTC，曼联男足 vs 测试队。` }], data: { status: 'found', candidates: [{ eventName: '曼联男足 vs 测试队', startAt: d.toISOString().replace('.000Z','Z'), timeZone: 'UTC', sourceIndex: 0, dateQuote, timeQuote, zoneQuote: 'UTC' }] } };
  };
  evidence = fixture(startAt);
  const chat = require('./src/chat');
  chat.resolveEventTime = async (_config, _key, request) => {
    lookups++;
    if (request.reviewOnly) {
      assert.equal(request.sourceUrl, evidence.sources[0].url);
      return fixture(startAt + 2 * 3600_000);
    }
    if (/利物浦/u.test(request.event)) await new Promise(r => setTimeout(r, 600));
    if (/女足/u.test(request.event) && !request.sourceUrl) return { sources: [], data: { status: 'uncertain', candidates: [] } };
    const value = structuredClone(evidence);
    if (request.sourceUrl) value.sources[0].url = request.sourceUrl;
    if (/女足/u.test(request.event)) { value.sources[0].summary = value.sources[0].summary.replace('男足', '女足'); value.data.candidates[0].eventName = value.data.candidates[0].eventName.replace('男足', '女足'); }
    return value;
  };
  chat.proposeOperation = async (_config, _key, input) => {
    proposals++;
    if (input.includes('跑步')) await new Promise(resolve => setTimeout(resolve, 600));
    const title = input.includes('喝水') ? '喝水' : input.includes('跑步') ? '跑步' : '起床';
    return { operation: 'reminder.create', when: input.includes('喝水') ? '八点' : '明天上午八点', title };
  };
}
async function run({ root, panel, stage, read, until, delay, report, capture, state, send, requests }) {
  const cfgPath = path.join(root, 'data/config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath)), chatAfterglow: false, chatSpeechSegments: true }));
  const list = () => read(panel, 'window.petManager.schedule("list").then(v=>v.items)');
  const ask = async text => {
    await send(text); await until(async () => !(await state()).active, 'reminder chat complete', 35000);
    const s = await state(); assert.notEqual(s.phase, 'error', s.note);
    return s.history.at(-1)?.content;
  };
  const choose = async (index, label) => {
    const selector = `#pet-bubble.has-choices button:nth-child(${index})`;
    await until(() => read(stage, `document.querySelector(${JSON.stringify(selector)})?.textContent === ${JSON.stringify(label)}`), 'event bubble choice ' + label);
    await read(stage, `document.querySelector(${JSON.stringify(selector)}).click();void 0`);
    await until(async () => { const s = await state(); return !s.active && s.history.at(-2)?.content === label; }, 'event choice receipt', 35000);
  };
  const proposal = await ask('你提前5分钟跟我说一下。');
  assert.match(proposal, /北京时间/u); assert.match(proposal, /按这个时间设吗/u);
  assert.match(proposal, /提前5分钟/u);
  assert.equal((await list()).length, 0); assert.equal(lookups, 1);
  const explain = await ask('是北京时间吗？'); assert.match(explain, /北京时间/u); assert.equal(lookups, 1);
  await ask('改成提前一小时吧'); assert.equal((await list()).length, 0); assert.equal(lookups, 1);
  await choose(1, '设置提醒');
  let items = await list(); assert.equal(items.length, 1); assert.equal(items[0].due_at, startAt - 3600000);
  const id = items[0].id; assert.equal(JSON.parse(items[0].event_json).source.url, 'https://example.org/fixture');
  await ask('确认'); assert.equal((await list()).length, 1); assert.equal(lookups, 1);
  report('PASS colloquial five-minute follow-up -> sourced time -> edit and confirm: one reminder, no repeated lookup');
  await ask('提前20分钟吧'); await ask('按这个时间来吧');
  items = await list(); assert.equal(items.length, 1); assert.equal(items[0].id, id); assert.equal(items[0].due_at, startAt - 1200000);
  report('PASS confirmed reminder modification retains original id');
  await ask('曼联下一场比赛前半小时提醒我'); await choose(2, '暂不设置'); assert.equal((await list()).length, 1);
  await ask('明天18:30提醒我点外卖'); assert.equal((await list()).length, 2);
  const before = lookups;
  await ask('曼联下一场比赛前半小时提醒我');
  await ask('calm');
  // A later unrelated acknowledgement cannot confirm the abandoned proposal.
  await ask('可以'); assert.equal((await list()).length, 2); assert.equal(lookups, before + 1);
  report('PASS abandoned proposal and direct local reminder stay separate');
  await ask('曼联女足下一场比赛前半小时提醒我');
  const unresolvedAt = lookups;
  await ask('可以'); assert.equal(lookups, unresolvedAt); assert.equal((await list()).length, 2);
  await ask('https://example.org/women-fixture'); assert.equal(lookups, unresolvedAt + 1); assert.equal((await list()).length, 2);
  await ask('不用了');
  report('PASS unresolved event accepts an official URL and proposes again without premature creation');
  await send('利物浦下一场比赛前半小时提醒我'); await delay(120);
  const active = await state(); await read(panel, `window.petManager.chat('stop',${active.turnId})`);
  await delay(900);
  const store = require('./src/schedule').openSchedule(path.join(root, 'data/schedule.sqlite'));
  try { assert.equal(store.eventDraft(), null); } finally { store.close(); }
  assert.equal((await list()).length, 2);
  report('PASS stopped lookup cannot leave a confirmable draft or create a reminder');

  const absent = await ask('帮我设个闹钟');
  assert.match(absent, /还没设置/u);
  assert.equal(proposals, 0);
  assert.match(await ask('帮我设个闹钟，明天上午八点喝水'), /还没设置/u);
  assert.equal((await list()).length, 2);
  assert.match(await ask('帮我设个闹钟，明天上午八点起床'), /确认后我再设置/u);
  assert.equal((await list()).length, 2);
  assert.match(await ask('确认'), /已.*记进日程/u);
  assert.match(await ask('确认'), /不会重复/u);
  assert.equal((await list()).length, 3);
  const wakeUp = (await list()).find(item => item.title === '起床');
  assert.equal(wakeUp.event_json, '');
  await send('帮我设个闹钟，明天上午八点跑步');
  await until(() => proposals === 3, 'candidate parser in flight');
  await read(panel, `window.petManager.chat('stop',${(await state()).turnId})`);
  await delay(720);
  const schedule = require('./src/schedule').openSchedule(path.join(root, 'data/schedule.sqlite'));
  try { assert.equal(schedule.eventDraft(), null); } finally { schedule.close(); }
  assert.equal((await list()).length, 3);
  report('PASS capability proposal rejects inferred parameters, requires confirmation, and ignores a stale model callback');

  const direct = '十分钟后提醒我检查执行结果';
  await send(direct);
  await until(async () => (await list()).some(item => item.title === '检查执行结果') && (await state()).active,
    'direct write has committed before speech ends');
  await read(panel, `window.petManager.chat('stop',${(await state()).turnId})`);
  assert.match((await state()).history.at(-1).content, /已记进日程/u);
  const written = (await list()).find(item => item.title === '检查执行结果');
  await delay(1050);
  await ask(direct);
  assert.deepEqual((await list()).filter(item => item.title === written.title).map(({ id, due_at }) => ({ id, due_at })),
    [{ id: written.id, due_at: written.due_at }]);
  report('PASS interruption preserves the committed receipt; repeating a relative reminder reuses its original time');
  assert.match(await ask('这条晚十分钟'), /已改到/u);
  assert.equal((await list()).find(item => item.id === written.id).due_at, written.due_at + 600_000);
  await ask('工作日早上八点提醒我签到');
  assert.equal((await list()).find(item => item.title === '签到').repeat, 'weekdays');
  report('PASS contextual edit retains its id and weekday recurrence is persisted');

  const invoke = (action, value) => read(panel, `window.petManager.schedule(${JSON.stringify(action)},${JSON.stringify(value)})`);
  const tracked = (await list()).find(item => item.id === id);
  await assert.rejects(invoke('review', { id, enabled: true, expectedAt: tracked.updated_at }), /开启 DeepSeek 联网/u);
  const settings = JSON.parse(fs.readFileSync(cfgPath));
  const show = Notification.prototype.show;
  let reviewNotices = 0;
  try {
    Notification.prototype.show = function () { reviewNotices++; this.emit('show'); };
    fs.writeFileSync(cfgPath, JSON.stringify({ ...settings, chatConnection: { vendor: 'deepseek', webSearch: true,
      encryptedKey: safeStorage.encryptString('synthetic-qa-key').toString('base64') } }));
    await read(panel, 'document.getElementById("pageSchedule").click();void 0');
    const click = label => read(panel, `[...document.querySelectorAll('#scheduleList button')].find(el=>el.textContent===${JSON.stringify(label)}).click();void 0`);
    await until(() => read(panel, '[...document.querySelectorAll("#scheduleList button")].some(el=>el.textContent==="安排一次复核")'), 'review option available');
    await read(panel, 'document.querySelector("#scheduleList details").open=true;void 0');
    await click('安排一次复核');
    await until(async () => (await list()).find(item => item.id === id).review?.state === 'queued', 'review queued by manager');
    global.__qaEventReviewOffset = tracked.due_at - 30 * 60_000 - Date.now();
    await global.__qaEventReviewTick();
    const pending = (await list()).find(item => item.id === id);
    assert.equal(pending.review.state, 'proposed');
    assert.equal(pending.due_at, tracked.due_at);
    assert.equal(reviewNotices, 1);
    for (const width of [1080, 640]) {
      panel.setSize(width, 780); await delay(220);
      await read(panel, `document.querySelector('#scheduleList details[open]').scrollIntoView({block:'center',behavior:'instant'});void 0`);
      await delay(100);
      await capture(panel, path.join(root, 'schedule-review-' + width + '.png'));
      assert(await read(panel, 'document.getElementById("schedulePage").scrollWidth<=document.getElementById("schedulePage").clientWidth+1'));
    }
    await click('确认改时');
    await until(async () => (await list()).find(item => item.id === id).due_at === tracked.due_at + 2 * 3600_000, 'explicit review acceptance');
    assert.equal((await list()).find(item => item.id === id).review.original.dueAt, tracked.due_at);
  } finally {
    Notification.prototype.show = show;
    global.__qaEventReviewOffset = 0;
    fs.writeFileSync(cfgPath, JSON.stringify(settings));
  }
  report('PASS opt-in review suggests a sourced change and only confirmation moves the existing reminder');
  await read(panel, 'window.petManager.chat("clear")');
  report('PASS original reminder notifications and storage remain on the existing schedule path');
  await checkReminderSpeech({ panel, stage, read, until, report, state, send, requests });
}

async function checkReminderSpeech({ panel, stage, read, until, report, state, send, requests }) {
  let notices = 0, backgroundAudio = 0;
  let noticeAt;
  const show = Notification.prototype.show;
  Notification.prototype.show = function () { notices++; noticeAt = Date.now(); this.emit('show'); };
  const observeAudio = (_event, window) => {
    const contents = window.webContents;
    contents.on('media-started-playing', () => {
      if (contents.getURL() === 'about:blank' && !window.isVisible()) backgroundAudio++;
    });
  };
  app.on('browser-window-created', observeAudio);
  try {
    await read(panel, 'window.petCfg.save({chatSpeech:false})');
    await read(panel, 'document.getElementById("pageSchedule").click();void 0');
    await until(() => read(panel, 'document.getElementById("scheduleVoice").checked && !document.getElementById("scheduleVoice").disabled'), 'default reminder voice enabled');
    await read(stage, `window.qaReminderAudio=0;const AudioBeforeReminder=window.Audio;
      window.Audio=function(...args){const audio=new AudioBeforeReminder(...args);audio.addEventListener('playing',()=>{window.qaReminderAudio++;window.qaReminderAudioAt=Date.now()},{once:true});return audio};
      window.Audio.prototype=AudioBeforeReminder.prototype;void 0`);
    const output=title=>read(panel,`window.petManager.schedule("list",{status:"delivered"}).then(v=>v.items.find(i=>i.title===${JSON.stringify(title)})?.output)`);
    const audioCount = () => read(stage, 'window.qaReminderAudio');
    const active = async origin => (await state()).origin === origin && (await state()).active;
    const create = title => read(panel, `window.petManager.schedule('save',{title:${JSON.stringify(title)},dueAt:Date.now()+1200,repeat:'once'})`);
    const toggle = enabled => read(panel, 'document.getElementById("scheduleVoice").click();void 0').then(() => until(
      () => read(panel, `window.petManager.schedule('list').then(v=>v.voiceEnabled===${enabled})`), 'reminder switch saved'));

    const requestStart = requests?.();
    await create('测试语音点外卖');
    await send('calm');
    await until(() => notices === 1, 'notice while chat is active');
    assert(await active('user'));
    const queued=await output('测试语音点外卖');
    assert.equal(queued.notification,'shown');assert.equal(queued.voice,'waiting');
    assert.equal(await audioCount(), 0);
    await until(async () => (await audioCount()) === 1 && await active('reminder'), 'voice reminder independent of chat speech');
    const lag = (await read(stage, 'window.qaReminderAudioAt')) - noticeAt;
    assert(lag >= 0);
    if (requests) {
      assert.equal(requests() - requestStart, 1);
      report(`METRIC normal chat model requests=1; notification show -> reminder audio playing=${lag}ms`);
    }
    await until(async () => !(await state()).active, 'first reminder complete');
    const completed=await output('测试语音点外卖');
    assert.equal(completed.voice,'completed');assert(completed.started>=completed.triggered && completed.finished>=completed.started);
    await read(panel, 'document.getElementById("scheduleSnooze").click();void 0');
    await until(() => read(panel, 'window.petManager.schedule("list").then(v=>v.items.some(x=>x.title==="测试语音点外卖"))'), 'alert snooze saved');
    assert.equal(await read(panel, 'window.petManager.schedule("list").then(v=>v.alert)'), null);
    report('PASS due notice is immediate and voice waits for chat, even with chat speech disabled');

    await toggle(false);
    await create('测试静音提醒');
    await until(() => read(stage, 'window.qaPages.some(text=>text.includes("测试静音提醒"))'), 'disabled voice still shows bubble');
    assert.equal(notices, 2);
    assert.equal(await audioCount(), 1);
    await until(async () => !(await state()).active, 'silent reminder complete');
    report('PASS independent reminder switch preserves notice and bubble');

    await toggle(true);
    stage.hide();
    await create('测试隐藏播报');
    await until(async () => (await audioCount()) === 2, 'hidden stage plays reminder');
    assert.equal(stage.isVisible(), false);
    await until(async () => !(await state()).active, 'hidden reminder complete');
    assert.equal(notices, 3);
    stage.destroy();
    await create('测试无舞台播报');
    await until(() => backgroundAudio === 1, 'background player works without stage');
    await until(async () => !(await state()).active, 'background reminder complete');
    assert.equal(notices, 4);
    assert.equal((await output('测试静音提醒')).voice,'off');
    assert.equal((await output('测试无舞台播报')).voice,'completed');
    report('PASS reminders speak with stage hidden and with stage unavailable');
  } finally {
    app.off('browser-window-created', observeAudio);
    Notification.prototype.show = show;
  }
}
module.exports = { install, run };

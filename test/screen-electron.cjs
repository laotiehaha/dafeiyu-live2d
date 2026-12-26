'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { globalShortcut, nativeImage, safeStorage } = require('electron');
const requests = [], captures = [];
let lists = 0, image, latest, ordinary, usageOffset = 0, pixel = 40, sourceGone = false, title = '测试窗口 · 港口';
let closedReaders = 0, watchOffset = 0;
let openWithShortcut;
const answer = '主人，蓝色港口窗口里的测试编号是 HARBOR-72。';

function install(root) {
  const register = globalShortcut.register.bind(globalShortcut);
  globalShortcut.register = (accelerator, callback) => {
    // Exercise the handler even when a running desktop pet owns the Windows shortcut.
    if (accelerator === 'Control+Shift+Z') openWithShortcut = callback;
    return register(accelerator, callback);
  };
  const config = path.join(root, 'data', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(config, 'utf8'));
  ordinary = cfg.chatConnection;
  cfg.chatConnection = { vendor: 'deepseek', protocol: 'responses', model: 'deepseek-flash', base: 'https://api.deepseek.com',
    encryptedKey: safeStorage.encryptString('synthetic-qa-key').toString('base64') };
  fs.writeFileSync(config, JSON.stringify(cfg));
  const png = nativeImage.createFromBitmap(Buffer.from(Array.from({ length: 540 * 220 }, (_, i) => {
    const x = i % 540, y = Math.floor(i / 540);
    return x < 28 || x > 511 || y < 24 || y > 195 ? [83, 54, 28, 255]
      : y < 62 || (y > 98 && y % 28 < 7 && x < 402 - (y % 35) * 2) ? [220, 190, 140, 255] : [120, 88, 52, 255];
  }).flat()), { width: 540, height: 220 }).toPNG();
  image = { url: 'data:image/png;base64,' + png.toString('base64'), width: 540, height: 220, bytes: png.length };
  const changed = nativeImage.createFromBuffer(png).toBitmap();
  for (let i = 0; i < changed.length; i += 4) [changed[i], changed[i + 2]] = [changed[i + 2], changed[i]];
  latest = { ...image, url: nativeImage.createFromBitmap(changed, { width: 540, height: 220 }).toDataURL() };
  const frame = (source, sampleOnly) => {
    captures.push(source.id);
    const sample = new Uint8ClampedArray(32 * 18 * 4).fill(pixel);
    return sampleOnly ? { sample } : { ...(pixel === 40 ? image : latest), sample };
  };
  Object.assign(require('./src/screen-capture'), {
    windowSources: async kind => {
      lists++;
      if (kind === 'screen') return sourceGone ? [] : [{ id: 'screen:4:0', name: '测试显示器' }];
      return [{ id: 'window:1:0', name: '测试窗口 · 船坞' }, ...(sourceGone ? [] : [{ id: 'window:2:0', name: title }])];
    },
    captureWindow: async source => frame(source, false),
    openCapture: async source => ({ close() { closedReaders++; }, read: async sampleOnly => frame(source, sampleOnly) }),
  });
  require('./src/screen-vision').readScreen = (connection, key, url, question, { signal, automatic, earlier, context, events, reaction, change }) => new Promise((resolve, reject) => {
    requests.push({ connection, key, url, question, signal, automatic, earlier, context, events, reaction, change, resolve, reject });
  });
  const watch = require('./src/screen-watch');
  const createWatch = watch.createScreenWatch;
  watch.createScreenWatch = options => createWatch({ ...options, interval: 220, now: () => Date.now() + watchOffset });
  const observation = require('./src/screen-observation');
  const budget = observation.screenBudget;
  observation.screenBudget = file => budget(file, () => new Date(2026, 10, 7, 10).getTime() + usageOffset);
}

async function run({ root, panel, stage, read, until, delay, report, capture, state, send, submitted }) {
  const phases = [];
  const sendEvent = panel.webContents.send.bind(panel.webContents);
  panel.webContents.send = (channel, ...args) => {
    if (channel === 'chat:state' && args[0]?.origin === 'screen') phases.push(args[0].phase);
    return sendEvent(channel, ...args);
  };
  const api = (action, value) => read(panel, `window.petManager.screenObservation(${JSON.stringify(action)},${JSON.stringify(value)})`);
  const js = code => read(panel, code);
  const desktop = code => read(stage, code);
  const ignores = [];
  const setIgnore = stage.setIgnoreMouseEvents.bind(stage);
  stage.setIgnoreMouseEvents = (value, options) => { ignores.push(value); return setIgnore(value, options); };
  const openCard = async () => {
    await desktop('window.__petOpenReply()');
    try {
      await until(() => desktop('!document.querySelector("#pet-reply-card").hidden&&document.activeElement.id==="pet-reply-input"'), 'desktop editor focused', 2500);
    } catch (error) {
      const details = await desktop('({url:location.href,focused:document.hasFocus(),hidden:document.querySelector("#pet-reply-card").hidden,active:document.activeElement.id})');
      const ipc = await desktop('window.petDesktopReply.begin().then(data=>{window.petDesktopReply.end();return data},error=>error.message)');
      throw new Error(error.message + ' ' + JSON.stringify({ details, ipc, nativeFocus: stage.isFocused() }));
    }
  };
  const draft = value => desktop(`{const input=document.querySelector("#pet-reply-input");input.value=${JSON.stringify(value)};input.dispatchEvent(new Event("input",{bubbles:true}));}void 0`);
  const submitCard = () => desktop('document.querySelector("#pet-reply-card").requestSubmit();void 0');
  const click = name => js(`document.getElementById("screen${name}").click();void 0`);
  const open = () => js('document.querySelector("#pageVision").click();void 0;');
  const preview = async (kind = 'window') => {
    await until(() => js('!document.querySelector("#screenList").disabled'), 'list button ready');
    await js(`document.querySelector("#screenKind").value=${JSON.stringify(kind)};void 0`);
    await click('List');
    const index = kind === 'window' ? 2 : 1;
    await until(() => js(`document.querySelector("#screenWindow").options.length===${index + 1}`), 'populated choices');
    await js(`{const p=document.querySelector("#screenWindow");p.selectedIndex=${index};p.dispatchEvent(new Event("change"));}void 0`);
    await click('Capture');
    await until(() => js('!document.querySelector("#screenConfirm").hidden&&!document.querySelector("#screenSend").disabled'), 'preview visible');
    assert.equal(await js('document.querySelector("#screenImage").src'), pixel === 40 ? image.url : latest.url);
    assert.equal(captures.at(-1), kind === 'window' ? 'window:2:0' : 'screen:4:0');
    assert.equal((await api('get')).phase, 'preview');
  };
  assert.equal((await api('get')).enabled, false);
  await assert.rejects(api('list'), /开启看一眼/u);
  assert.equal(lists, 0);
  await open();
  await click('Enabled');
  await until(async () => (await api('get')).enabled, 'enabled');
  await preview();
  assert.equal(requests.length, 0);
  for (const [width, height] of [[1080, 760], [640, 460]]) {
    panel.setSize(width, height);
    await delay(300);
    await js('document.querySelector("#visionPage").scrollTop=0;void 0');
    assert(await js('document.querySelector("#screenBody").scrollWidth<=document.querySelector("#screenBody").clientWidth+1'));
    await capture(panel, path.join(root, `screen-manager-${width}.png`));
  }
  panel.setSize(1080, 760);
  await js('document.querySelector("#screenQuestion").value="港口编号是什么？";void 0');
  const id = (await api('get')).previewId;
  await click('Send');
  await until(() => requests.length === 1, 'one paid call after confirm');
  const first = requests[0];
  assert.equal(first.url, image.url);
  assert.equal(first.question, '港口编号是什么？');
  await assert.rejects(api('send', { id, question: '' }));
  assert.equal(requests.length, 1);
  assert.equal(await js('document.querySelector("#screenImage")===null'), true);
  first.resolve({ text: answer, emotion: 'excited', tone: 'bright', intensity: 'normal' });
  await until(async () => (await api('get')).answer === answer, 'transient answer');
  await until(() => read(stage, 'window.qaPages.length>0'), 'stage bubble');
  assert((await read(stage, 'window.qaPages.join("")')).includes('HARBOR-72'));
  await until(async () => !(await state()).active, 'local speech completed');
  assert(phases.includes('playing'));
  assert(submitted.some(p => p.title.startsWith('聊天表演')));
  assert(!(await state()).history.some(m => m.content.includes('HARBOR-72')));
  assert(!fs.readFileSync(path.join(root, 'data', 'pet.log'), 'utf8').includes('HARBOR-72'));
  for (const name of fs.readdirSync(path.join(root, 'data')).filter(file => /^memory\.sqlite/u.test(file))) {
    assert(!fs.readFileSync(path.join(root, 'data', name)).includes('HARBOR-72'));
  }
  const quota = JSON.parse(fs.readFileSync(path.join(root, 'data', 'screen-usage.json'), 'utf8'));
  assert.deepEqual(quota, { lastAt: new Date(2026, 10, 7, 10).getTime(), count: 1, manual: 1, automatic: 0 });
  report('PASS preview bytes equal confirmed image; one selected window, one call; local speech, bubble and performance; no history or text logs');
  usageOffset += 10_000;
  await preview();
  await click('Send');
  await until(() => requests.length === 2, 'cancellation fixture in flight');
  await click('Cancel');
  await until(() => requests[1].signal.aborted, 'cancel propagated');
  requests[1].resolve({ text: 'LATE-CANCELLED', emotion: 'excited' });
  await delay(250);
  assert.equal((await api('get')).answer, '');
  assert(!(await read(stage, 'window.qaPages.join("")')).includes('LATE-CANCELLED'));
  await preview();
  const revoked = (await api('get')).previewId;
  panel.webContents.reload();
  await until(async () => !panel.webContents.isLoading() && (await api('get')).phase === 'idle', 'reload revokes preview');
  await assert.rejects(api('send', { id: revoked, question: '' }), /预览已失效/u);
  assert.equal(requests.length, 2);
  report('PASS cancelled late response ignored; manager reload invalidates preview and prevents send');
  const cfg = require('./src/config');
  cfg.save({ ttsEngine: 'dashscope' });
  usageOffset += 10_000;
  phases.length = 0;
  await open();
  await preview();
  await click('Send');
  await until(() => requests.length === 3, 'cloud TTS mode observation in flight');
  requests[2].resolve({ text: '主人，我看见港口了。', emotion: 'happy', tone: 'natural', intensity: 'subtle' });
  await until(async () => (await api('get')).phase === 'done', 'text reply under cloud TTS setting');
  assert(!phases.some(phase => ['synthesizing', 'playing'].includes(phase)));
  await click('Enabled');
  await until(async () => !(await api('get')).enabled, 'disabled again');
  assert.equal((await api('get')).answer, '');
  report('PASS cloud TTS setting stays silent; disabling clears the transient answer');
  cfg.save({ ttsEngine: 'kokoro' });
  await click('Enabled');
  await until(async () => (await api('get')).enabled, 'enabled again');
  usageOffset += 10_000;
  await preview();
  await click('Send');
  await until(() => requests.length === 4, 'transport failure fixture in flight');
  requests[3].reject(new Error('synthetic offline'));
  await until(async () => /检查连接/u.test((await api('get')).error), 'failure offers a new preview');
  assert.equal((await api('get')).answer, '');
  assert.equal((await state()).active, false);
  report('PASS transport failure offers recovery; no late or fabricated answer and no retry');
  await open();
  await preview();
  await js('document.querySelector("#pageSchedule").click();void 0');
  await until(async () => !(await api('get')).previewId, 'leaving Vision revokes preview');
  const startWatch = async (automatic, kind = 'window') => {
    await open();
    await preview(kind);
    await js(`document.querySelector("#screenWatchAuto").checked=${automatic};void 0`);
    await click('WatchStart');
    await until(async () => { const view = (await api('get')).watch; return view?.automatic === automatic && !view.starting; }, 'watch starts');
    assert.equal((await api('get')).watch.kind, kind);
  };
  usageOffset += 10_000;
  await startWatch(false);
  await global.qaSample?.('watch');
  const previousCaptures = captures.length;
  pixel = 180;
  await delay(700);
  assert.equal(requests.length, 4);
  assert(captures.length > previousCaptures);
  await js('document.querySelector("#pageSchedule").click();void 0');
  assert((await api('get')).watch);
  await open();
  await until(() => js('document.querySelector("#screenImage")?.naturalWidth===540'), 'live local preview');
  for (const [width, height] of [[1080, 760], [640, 460]]) {
    panel.setSize(width, height);
    await delay(200);
    assert(await js('document.querySelector("#screenBody").scrollWidth<=document.querySelector("#screenBody").clientWidth+1'));
    await capture(panel, path.join(root, `watch-manager-${width}.png`));
  }
  panel.setSize(1080, 760);
  title = '测试窗口 · 进度更新';
  watchOffset += 6000;
  await until(async () => (await api('get')).watch?.title === title, 'title changes on the same window');
  await click('WatchCompare');
  await until(() => requests.length === 5, 'manual watch ask');
  assert.equal(requests[4].url, latest.url);
  assert.match(requests[4].question, /刚才/u);
  assert.equal(requests[4].earlier.url, image.url);
  requests[4].resolve({ text: '主人，当前的编号是 WATCH-FRESH。', emotion: 'happy', tone: 'natural' });
  await until(async () => (await api('get')).answer.includes('WATCH-FRESH') && !(await state()).active, 'watch reply completed');
  assert.equal((await api('get')).watch.used, 1);
  assert((await read(stage, 'window.qaPages.join("")')).includes('WATCH-FRESH'));
  assert(!(await state()).history.some(message => message.content.includes('WATCH-FRESH')));
  usageOffset += 10_000;
  pixel = 40;
  await openCard();
  await desktop('document.querySelector("#pet-reply-screen").click();void 0');
  await draft('桌面追问现在的画面');
  for (const [width, height] of [[380, 680], [244, 440]]) {
    stage.setSize(width, height);
    await delay(200);
    assert(await desktop('(()=>{const r=document.querySelector("#pet-reply-card").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;})()'));
    await capture(stage, path.join(root, `desktop-reply-${width}.png`));
  }
  stage.setSize(380, 680);
  await submitCard();
  await until(() => requests.length === 6, 'second manual watch ask');
  assert.equal(requests[5].url, image.url);
  assert.equal(requests[5].question, '桌面追问现在的画面');
  assert(requests[5].context.some(line => line.text.includes('WATCH-FRESH')));
  await until(() => desktop('document.querySelector("#pet-reply-card").hidden'), 'successful send closes desktop editor');
  await click('WatchStop');
  await until(() => requests[5].signal.aborted, 'stop watch aborts request');
  requests[5].resolve({ text: 'WATCH-LATE' });
  await delay(200);
  assert.equal((await api('get')).watch, undefined);
  assert.equal((await api('get')).visualVoiceShortcutReady, false);
  assert.equal(closedReaders, 1);
  assert(!(await read(stage, 'window.qaPages.join("")')).includes('WATCH-LATE'));
  report('PASS quiet watch buffers local frames; manager compares and desktop followup uses the same visual session');

  usageOffset += 86_400_000;
  await api('settings', { enabled: true, limit: 7 });
  assert.equal((await api('get')).quota.used, 0);
  pixel = 40;
  cfg.save({ proactiveDnd: true });
  await startWatch(true, 'screen');
  pixel = 180;
  await delay(700);
  assert.equal(requests.length, 6);
  cfg.save({ proactiveDnd: false });
  await until(() => requests.length === 7, 'stable automatic watch image');
  assert.equal(requests[6].url, latest.url);
  assert.equal(requests[6].automatic, true);
  assert.equal(requests[6].earlier.url, image.url);
  assert.equal(requests[6].change, 'scene');
  const defeat = { key: '结算显示战败比分02', kind: 'result', evidence: '结算显示战败，比分 0:2' };
  const commentary = '哎，这局结算是战败，比分 0:2。';
  requests[6].resolve({ text: commentary, emotion: 'sad', tone: 'soft', scene: defeat });
  await until(async () => (await api('get')).answer === commentary && !(await state()).active, 'confirmed automatic reply');
  const archive = query => js(`window.petManager.memory('archive', { query: ${JSON.stringify(query)} })`);
  const comments = (await state()).history.filter(entry => entry.origin === 'screen-auto');
  assert.deepEqual(comments, [{ role: 'assistant', content: commentary, origin: 'screen-auto' }]);
  assert.match(await js('document.querySelector("#chatLog").textContent'), /大肥鱼 · 陪看.*比分 0:2/u);
  const rows = (await archive('比分 0:2')).items;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].question, '');
  assert.equal(rows[0].context_ok, 0);
  pixel = 40;
  await delay(700);
  assert.equal(requests.length, 7);
  usageOffset += 35_000;
  watchOffset += 35_000;
  await until(() => requests.length === 8, 'second automatic interaction after cooldown');
  assert.equal(requests[7].url, image.url);
  requests[7].resolve({ text: 'DUPLICATE-RESULT', scene: defeat });
  await until(async () => !(await state()).active && (await api('get')).watch?.used === 2, 'duplicate scene stays quiet');
  assert(!(await desktop('window.qaPages.join("")')).includes('DUPLICATE-RESULT'));
  assert.equal((await archive('DUPLICATE-RESULT')).items.length, 0);
  pixel = 110;
  usageOffset += 35_000;
  watchOffset += 35_000;
  await until(() => requests.length === 9, 'new scene after cooldown');
  await until(() => js('!document.querySelector("#screenWatchAsk").disabled'), 'manual input stays enabled during automatic reply');
  await js('document.querySelector("#screenWatchQuestion").value="刚才那局怎么输的？";void 0');
  usageOffset += 500;
  await click('WatchAsk');
  await until(() => requests[8].signal.aborted, 'user followup preempts pending automatic reply');
  assert.equal(requests.length, 9, 'followup still waits for the shared gap');
  usageOffset += 2000;
  requests[8].resolve({ text: 'AUTO-LATE', scene: { key: 'late', kind: 'warning', evidence: '迟到的提示' } });
  await until(() => requests.length === 10, 'manual game followup after the gap');
  assert.equal(requests[9].question, '刚才那局怎么输的？');
  assert.equal(requests[9].automatic, false);
  assert.deepEqual(requests[9].events.map(({ kind, evidence }) => ({ kind, evidence })), [{ kind: 'result', evidence: defeat.evidence }]);
  assert(requests[9].earlier);
  assert.equal(requests[9].reaction, undefined, 'the brief emotional cue has expired');
  assert.equal(await js('document.querySelector("#screenWatchAsk").disabled'), true, 'a second visual question cannot stomp the first');
  await assert.rejects(api('watch-ask', '重复提问'), /请先等/u);
  assert.equal(requests[9].signal.aborted, false);
  requests[9].resolve({ text: '结算确实是 0:2，输掉的过程我没看到。', emotion: 'neutral', tone: 'natural' });
  await until(async () => !(await state()).active, 'manual followup finishes');
  await until(() => js('document.querySelector("#screenStatus").textContent.includes("你仍可提问")'), 'automatic quota exhausted in manager');
  assert.equal(await js('document.querySelector("#screenWatchAsk").disabled'), false);
  assert.match(await js('document.querySelector("#screenAutoUsage").textContent'), /3 \/ 3 次，还可用 0 次/u);
  assert.match(await js('document.querySelector("#screenManualUsage").textContent'), /已用 1 次，还可用 3 次/u);
  pixel = 240;
  usageOffset += 35_000;
  watchOffset += 35_000;
  await delay(850);
  assert.equal(requests.length, 10);
  await api('watch-ask', '主动额度用完后，画面里是什么？');
  await until(() => requests.length === 11, 'manual request uses reserved quota');
  assert.equal(requests[10].automatic, false);
  assert.deepEqual(requests[10].events, []);
  assert.deepEqual((await api('get')).quota, { used: 5, manualUsed: 2, automaticUsed: 3, legacyUsed: 0,
    automaticLimit: 3, manualRemaining: 2, automaticRemaining: 0 });
  sourceGone = true;
  watchOffset += 6000;
  await until(async () => /来源已关闭或断开/u.test((await api('get')).notice), 'disconnected display stops watch');
  assert.equal(requests[10].signal.aborted, true);
  assert.equal((await api('get')).quota.used, 5);
  sourceGone = false;
  assert.equal((await archive('AUTO-LATE')).items.length, 0);
  assert.equal((await archive('比分 0:2')).items.length, 1);
  report('PASS user followup preempts automatic commentary, keeps the request gap and recalls prior game evidence');
  report('PASS delivered automatic commentary appears once in chat and the archive; rejected or stopped commentary is absent');
  report('PASS display share waits for stable evidence, speaks once for a confirmed scene, suppresses duplicates and respects do-not-disturb');
  report('PASS automatic quota exhaustion preserves manual questions, local preview and cancellation accounting');
  await js(`window.petManager.chat('save',${JSON.stringify(ordinary)})`);
  await js('document.querySelector("#pageChat").click();void 0');
  await assert.rejects(desktop('window.petDesktopReply.send("chat","not open")'), /先打开/u);
  await desktop('window.__petSay("桌面气泡保留测试",450,true);void 0');
  assert.equal(await desktop('document.querySelector("#pet-reply-button") === null'), true);
  assert.equal(typeof openWithShortcut, 'function', 'global desktop reply shortcut has a handler');
  openWithShortcut();
  await until(() => desktop('!document.querySelector("#pet-reply-card").hidden'), 'shortcut opens card while bubble is visible');
  assert.equal(ignores.at(-1), false);
  await delay(600);
  assert.equal(await desktop('document.querySelector("#pet-bubble").style.opacity'), '1');
  await desktop('document.querySelector("#pet-reply-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));void 0');
  await until(() => desktop('document.querySelector("#pet-reply-card").hidden'), 'escape closes reply card');
  await until(() => ignores.at(-1) === true, 'click-through restored');
  assert.equal(await desktop('document.querySelector("#pet-bubble").style.opacity'), '1');
  stage.hide();
  openWithShortcut();
  await until(async () => stage.isVisible() && await desktop('document.activeElement.id==="pet-reply-input"'), 'shortcut shows pet and focuses reply');
  await draft('calm');
  openWithShortcut();
  assert.equal(await desktop('document.querySelector("#pet-reply-input").value'), 'calm');
  assert.equal(await desktop('document.querySelector("#pet-reply-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true,cancelable:true}))'), false);
  assert(!(await state()).active);
  await submitCard();
  await until(async () => (await state()).history.some(m => m.content === 'calm'), 'ordinary chat after screen');
  await until(async () => !(await state()).active, 'ordinary chat finished');
  await send('一分钟后提醒我点外卖');
  await until(async () => (await state()).history.some(m => m.role === 'assistant' && m.content.includes('点外卖')), 'ordinary reminder');
  assert.equal(requests.length, 11);
  report('PASS desktop shortcut shows the pet and focuses the card, preserves a draft on repeat, and sends chat through the existing route');
  report('PASS desktop card protects IME input and preserves the bubble on Escape; ordinary reminders work');
}

module.exports = { install, run };

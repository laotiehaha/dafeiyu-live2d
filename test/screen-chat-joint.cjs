'use strict';
const { net, nativeImage, globalShortcut, screen, app, BrowserWindow, powerMonitor } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const asked = [], ordinary = [];
const bindings = new Map(), key = 'Control+Shift+X';
let blocked = false, changedScene = false;
let host, frame = 0, external = 0, release, holdCapture;
exports.connect = h => { host = h; };
exports.install = root => {
  // The visual suite freezes the daily counter. This scenario exercises real
  // request spacing across chat and voice, so keep the ordinary clock.
  const observation = require('./src/screen-observation');
  const budget = observation.screenBudget;
  const vision = require('./src/screen-vision');
  const readScreen = vision.readScreen;
  require('./screen-electron.cjs').install(root);
  observation.screenBudget = budget;
  // Exercise the production hotkey callback without registering a real shortcut.
  globalShortcut.register = (name, fn) => {
    if (bindings.has(name) || (name === key && blocked)) return false;
    bindings.set(name,fn);
    return true;
  };
  globalShortcut.unregister = name => bindings.delete(name);
  // Keep the real Responses encoder. Replace only the network boundary.
  vision.readScreen = readScreen;
  const file = path.join(root, 'data/config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...cfg, chatAfterglow: false, chatSpeech: true }));
  net.fetch = async (endpoint, options) => {
    if (endpoint !== 'https://api.deepseek.com/responses') {
      external++;
      throw Error('External requests disabled in this test');
    }
    const body = JSON.parse(options.body);
    const parts = body.input[0].content;
    const images = parts.filter(p => p.type === 'input_image');
    const context = parts.slice(1).filter(p => p.type === 'input_text').map(p => p.text).join('\n');
    return new Promise((finish, reject) => asked.push({
      url: images.at(-1)?.image_url, question: parts[0].text, context, count: images.length,
      signal: options.signal, store: body.store, tools: body.tools,
      resolve: reply => finish({ ok: true, json: async () => ({ status: 'completed', output_text: JSON.stringify(reply) }) }),
      reject,
    }));
  };
  const capture = require('./src/screen-capture');
  const list = capture.windowSources;
  capture.windowSources = async kind => (await list(kind)).map(source =>
    kind === 'screen' ? { ...source, display_id: String(screen.getPrimaryDisplay().id) } : source);
  const open = capture.openCapture;
  capture.openCapture = async (...args) => {
    const reader = await open(...args), read = reader.read;
    reader.read = async sample => {
      const image = await read(sample);
      if (changedScene) image.sample.fill(190);
      if (sample) return image;
      if (holdCapture) { holdCapture = false; await new Promise(resolve => { release = resolve; }); }
      const pixels = nativeImage.createFromDataURL(image.url).toBitmap();
      pixels[0] = ++frame;
      return { ...image, url: nativeImage.createFromBitmap(pixels, { width: image.width, height: image.height }).toDataURL() };
    };
    return reader;
  };
  require('./src/chat').reply = async (_config, _key, messages) => {
    ordinary.push(messages);
    return { text: '我在听呢。', emotion: 'neutral', tone: 'natural', intensity: 'normal' };
  };
};

exports.run = async ({ panel, stage, read, until, state, send, report, delay }) => {
  const vision = (action, value) => read(panel, `window.petManager.screenObservation(${JSON.stringify(action)},${JSON.stringify(value)})`);
  const start = async kind => {
    const [source] = await vision('list', kind);
    const preview = await vision('preview', source.id);
    await vision('watch-start', { id: preview.id, automatic: false, minutes: 15 });
    await until(async () => (await vision('get')).watch?.starting === false, 'share ready');
  };
  const idle = async () => !(await state()).active;
  const answer = async (i,text) => {
    asked[i].resolve({ text, emotion: 'happy', tone: 'natural', intensity: 'normal' });
    await until(idle,'visual turn complete',25000);
    assert((await state()).history.some(m => m.origin === 'screen-question' && m.content === text));
    assert(await read(panel, `document.getElementById('chatLog').textContent.includes(${JSON.stringify(text)})`));
  };
  await vision('settings', { enabled: true, limit: 12 });
  assert.equal(typeof bindings.get(key),'function');
  assert(!bindings.has('Control+Alt+S'));
  assert.equal((await vision('get')).screenToggleReady,true);
  assert.match(await read(panel, 'document.getElementById("screenShortcut").textContent'), /Ctrl \+ Shift \+ X.*主动接话/);
  const press = () => bindings.get(key)();
  const shareMenu = () => {
    const tray = host.tray, popup = tray.popUpContextMenu;
    let item;
    tray.popUpContextMenu = menu => { item = menu.items.find(entry => /共享鼠标所在屏幕|结束画面共享/.test(entry.label)); };
    try { tray.emit('right-click'); return item; } finally { tray.popUpContextMenu = popup; }
  };
  assert.equal(shareMenu().accelerator, key);
  press();
  press();
  await until(async () => (await vision('get')).watch?.starting === false, 'display shortcut started');
  const initial = await vision('get');
  const endItem = shareMenu();
  assert.equal(endItem.label, '结束画面共享');
  assert.equal(initial.watch.kind,'screen');
  assert.equal(initial.watch.automatic,true);
  assert.equal(initial.quota.automaticUsed,0);
  await until(() => read(panel, 'document.getElementById("screenWatchMode").checked'), 'active commentary switch');
  await read(panel, 'document.getElementById("screenWatchMode").click();void 0');
  await until(async () => (await vision('get')).watch.automatic === false, 'commentary off for this share');
  assert.equal(initial.quota.manualUsed,0);
  assert.equal(asked.length,0);
  assert.equal(frame,1);
  assert.equal(typeof bindings.get('Control+Alt+Space'),'function');
  report('PASS new shortcut enables commentary without an initial upload, allows manual opt-out and keeps visual voice ready');
  await read(panel, 'document.querySelector("#pageChat").click();void 0');
  assert.match(await read(panel,'document.querySelector("#chatText").placeholder'),/共享中/);
  await send('你看PPT，可靠有保障');
  await until(() => asked.length || ordinary.length, 'route from chat');
  assert.equal(asked.length,1,'ordinary chat did not send the shared slide to screen vision');
  assert.equal(ordinary.length,0);
  assert.equal(asked[0].question,'你看PPT，可靠有保障');
  assert.equal(asked[0].count,1);
  assert.equal(nativeImage.createFromDataURL(asked[0].url).toBitmap()[0],2);
  assert.equal(asked[0].store,false);
  assert.equal(asked[0].tools,undefined);
  await answer(0,'看到了，标题是 SLIDE-451。');
  assert.equal((await vision('get')).watch.lines.length,1);
  assert((await read(stage,'window.qaPages.join("")')).includes('SLIDE-451'));
  assert.equal((await state()).history.filter(m=>m.content.includes('SLIDE-451')).length,1);
  assert.match(await read(panel,'document.querySelector("#chatLog").textContent'),/你 · 问画面.*大肥鱼 · 共享画面/u);
  assert.equal(host.memory.archive('SLIDE-451').items.length,0);
  assert.equal(host.memory.current().length,0);
  report('PASS shared display question from the chat form uses one fresh PNG in the Responses request, temporary answer and no archive');

  for (const [i, origin, text] of [[1,'user','那这一页呢'],[2,'voice-call','现在屏幕上写的是什么']]) {
    const turn = host.beginChatTurn('recording', origin);
    host.setChatPhase(turn,'transcribing');
    host.sendChatMessage(text,turn);
    host.sendChatMessage(text,turn);
    await until(async()=>asked.length===i+1 || await idle(),'visual request after final transcript');
    assert.equal(asked.length,i+1,(await state()).note || origin);
    assert.equal((await state()).turnId,turn.id);
    assert.equal(asked[i].question,text);
    assert.notEqual(asked[i].url,asked[i-1].url);
    assert.equal(asked[i].count,1);
    assert.match(asked[i].context,/SLIDE-/);
    assert((await read(stage,'window.qaPages.join("")')).includes('识别到：'+text));
    await answer(i,'这一页是 SLIDE-'+(451+i)+'。');
  }
  assert.equal(ordinary.length,0);
  assert.equal((await vision('get')).quota.manualUsed,3);
  report('PASS hotkey and hands-free final transcripts share visual context, one request each');

  await send('帮我写一份PPT大纲');
  await until(async()=>ordinary.length===1 && await idle(),'ordinary topic',20000);
  assert(!JSON.stringify(ordinary[0]).includes('SLIDE-'));
  await send('十分钟后提醒我检查屏幕');
  await until(async()=>await idle() && (await state()).history.at(-1)?.content.includes('检查屏幕'),'local reminder',20000);
  assert.equal(asked.length,3);
  assert.equal((await vision('get')).quota.manualUsed,3);
  report('PASS ordinary topic and local reminder use no frames and receive no visual history');

  holdCapture = true;
  await send('帮我看看屏幕');
  await until(()=>Boolean(release),'frame read started');
  await read(panel,`window.petManager.chat('stop',${(await state()).turnId})`);
  release();
  await delay(450);
  assert.equal(asked.length,3);
  assert.equal((await vision('get')).quota.manualUsed,3);
  await read(stage, 'window.__petOpenReply()');
  await until(() => read(stage, '!document.querySelector("#pet-reply-card").hidden'), 'desktop chat ready');
  assert.equal(await read(stage, 'document.querySelector("#pet-reply-chat").getAttribute("aria-pressed")'),'true');
  await read(stage, `{
    const input = document.querySelector('#pet-reply-input');
    input.value = '看下我当前的屏幕';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form.requestSubmit();
  } void 0`);
  await until(()=>asked.length===4,'desktop chat sends a visual request');
  assert.equal(asked[3].question, '看下我当前的屏幕');
  assert.equal(asked[3].count,1);
  assert.equal(ordinary.length,1);
  report('PASS default desktop chat mode sends a current screen question without switching tabs');
  press();
  await until(idle,'share ended');
  assert.equal((await vision('get')).watch,undefined);
  assert(!bindings.has('Control+Alt+Space'));
  endItem.click();
  await delay(120);
  assert.equal((await vision('get')).watch,undefined);
  assert(asked[3].signal.aborted);
  asked[3].resolve({text:'LATE-FRAME',emotion:'happy'});
  await delay(400);
  assert(!JSON.stringify((await state()).history).includes('SLIDE-'));
  assert(!JSON.stringify((await state()).history).includes('LATE-FRAME'));
  assert(!(await read(panel,'document.querySelector("#chatLog").textContent.includes("SLIDE-")')));
  assert((await state()).history.some(m=>m.content.includes('检查屏幕')));
  report('PASS cancellation during capture and inference drops stale work and clears only temporary questions');

  await start('screen');
  const old = host.beginChatTurn('recording','user');
  host.setChatPhase(old,'transcribing');
  await vision('cancel');
  await start('window');
  host.sendChatMessage('你看看屏幕',old);
  await until(idle,'old voice transcript rejected');
  assert.match((await state()).note,/来源已变化/u);
  assert.equal(asked.length,4);
  assert.equal(ordinary.length,1);
  report('PASS a voice transcript cannot switch to a new source');

  await send('看下现在的窗口');
  await until(()=>asked.length===5,'fresh window share');
  assert.equal(asked[4].context.length,0);
  asked[4].reject(Error('offline'));
  await until(idle,'vision error');
  assert.match((await state()).note,/看图|画面/u);
  assert.equal(ordinary.length,1);
  await vision('settings',{enabled:true,limit:5});
  await send('你看看这个报错');
  await until(async()=>/上限/.test((await state()).note || '') && await idle(),'quota surfaced to chat');
  assert.equal(asked.length,5);
  assert.equal(ordinary.length,1);
  await vision('cancel');
  assert.doesNotMatch(await read(panel,'document.querySelector("#chatText").placeholder'),/共享中/);
  await send('看下我的屏幕');
  await until(async()=>ordinary.length===2 && await idle(),'no share',20000);
  assert.equal(asked.length,5);
  assert.equal(external,0);
  report('PASS new window isolation, failure, quota and no sharing never resend an image');

  await start('window');
  assert.equal((await vision('get')).watch.automatic,false);
  press();
  await until(async () => !(await vision('get')).watch, 'same key ends a manager window share');
  await vision('settings',{ enabled:false, limit:12 });
  assert(!bindings.has(key));
  assert.equal(shareMenu(),undefined);
  blocked = true;
  await vision('settings',{ enabled:true, limit:12 });
  assert.equal((await vision('get')).screenToggleReady,false);
  await until(() => read(panel,'document.getElementById("screenShortcut").textContent.includes("注册失败")'), 'shortcut collision shown');
  const startItem = shareMenu();
  assert.equal(startItem.label,'共享鼠标所在屏幕');
  startItem.click();
  await until(async () => (await vision('get')).watch?.starting === false, 'menu works despite conflict');
  assert.equal((await vision('get')).watch.automatic,false);
  shareMenu().click();
  await until(async () => !(await vision('get')).watch, 'menu stops when shortcut unavailable');
  blocked = false;
  await vision('settings',{ enabled:true, limit:12 });
  assert(bindings.has(key));
  report('PASS same key stops a manually selected window, disabled vision releases it and conflicts are visible');

  panel.close();
  await until(() => panel.isDestroyed(),'manager closed');
  await delay(650);
  press();
  await until(() => bindings.has('Control+Alt+Space'), 'share without the manager');
  app.emit('second-instance', {}, ['--manager']);
  const manager = await until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('panel.html') && !w.webContents.isLoading()), 'reopen manager');
  const shared = () => read(manager, 'window.petManager.screenObservation("get").then(s => s.watch?.kind)');
  await until(async () => await shared() === 'screen', 'initial navigation preserves existing share');
  await read(manager,'document.getElementById("pageVision").click(); void 0');
  await until(() => read(manager,'!document.getElementById("screenWatchStop").hidden'), 'stop control available');
  assert.equal(await shared(),'screen');
  const currentShare = () => read(manager, 'window.petManager.screenObservation("get")');
  await until(async () => (await currentShare()).watch?.starting === false, 'shortcut reader ready');
  assert.equal((await currentShare()).watch.automatic,true);
  assert.equal(asked.length,5);
  changedScene = true;
  await until(() => asked.length === 6, 'stable scene triggers automatic commentary after hotkey restart',15000);
  assert.equal(asked[5].count,2);
  assert.equal((await currentShare()).quota.automaticUsed,1);
  asked[5].resolve({ text:'看到比分变成三比二啦！', emotion:'happy', sceneKind:'result', sceneEvidence:'比分 3:2' });
  await until(async () => (await currentShare()).watch.lines.some(line => !line.question && line.text.includes('三比二')), 'automatic response shown');
  report('PASS fresh shortcut share restores automatic mode and a stable scene elicits a visible response');
  powerMonitor.emit('lock-screen');
  await until(async () => !(await shared()), 'lock revokes shortcut share');
  assert(!bindings.has('Control+Alt+Space'));
  powerMonitor.emit('unlock-screen');
  assert.equal(await shared(),undefined);
  assert.equal(asked.length,6);
  assert.equal(external,0);
  report('PASS shortcut works with closed manager, reopening preserves sharing, lock ends it without resume');
};

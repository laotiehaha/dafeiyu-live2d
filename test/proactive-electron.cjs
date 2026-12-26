'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { Notification } = require('electron');

module.exports = async ({ root, panel, stage, read, until, delay, report, capture, modelServer, state, send, submitted }) => {
  const qa = global.__qaProactive;
  await until(() => qa.service, 'proactive service');
  global.__qaProactiveOffset = new Date(2026, 10, 6, 9).getTime() - Date.now();
  const now = () => Date.now() + (global.__qaProactiveOffset || 0);
  const advance = minutes => { global.__qaProactiveOffset = (global.__qaProactiveOffset || 0) + minutes * 60000; };
  global.__qaProactiveEnvironment = { idleSeconds: 30, startedAt: now() - 360000, ready: true, locked: false };
  const command = (action, value) => read(panel, `window.petManager.proactive(${JSON.stringify(action)},${JSON.stringify(value)})`);
  const calls = [];
  let mode = 'speak', pendingResponse, line = 0, nextText;
  modelServer.removeAllListeners('request');
  modelServer.on('request', async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks)); calls.push(body);
    const active = body.messages?.[0]?.content.includes('低频主动接话');
    const result = active ? { speak: mode !== 'pass', text: nextText || '主人，稿子聊到哪了？我搬好小板凳啦。' + (++line), emotion: 'happy', tone: 'bright', intensity: 'subtle' } :
      { text: '嗯，主人，我听着呢。', emotion: 'neutral', tone: 'soft', intensity: 'subtle' };
    const respond = () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] })); };
    if (active && mode === 'hold') pendingResponse = respond; else respond();
  });
  // 后续门控场景用允许无对话来源的“离开后返回”，真实待续话题必须能回查到原始许可。
  const add = key => assert(qa.store.add({ kind: 'return', title: '离开后返回', evidence: '刚刚恢复操作', key,
    dueAt: now(), expiresAt: now() + 4 * 3600000 }, now()), key);
  const quiet = async () => { await until(async () => !(await state()).active && !qa.service.running, 'turn ended', 25000); };
  const pages = () => read(stage, 'window.qaPages');

  assert.equal((await command('get')).enabled, false);
  add('default-off'); await qa.service.tick(); assert.equal(calls.length, 0);
  await read(panel, 'document.getElementById("pagePersona").click();document.querySelector("[aria-controls=proactiveSetup]").click();document.getElementById("proactiveEnabled").click();void 0');
  await until(async () => (await command('get')).enabled, 'enabled in UI');
  await command('clear'); await qa.service.tick(); assert.equal(calls.length, 0, 'no candidate');
  add('gates');
  for (const [reason, env, cfg] of [
    ['busy', { busy: true }, {}], ['busy', { composing: true }, {}], ['locked', { locked: true }, {}],
    ['hidden', { visible: false }, {}], ['dnd', {}, { proactiveDnd: true }], ['budget', {}, { proactiveDailyLimit: 0 }],
  ]) {
    global.__qaProactiveEnvironment = { ...global.__qaProactiveEnvironment, ...env };
    await command('save', cfg); await qa.service.tick(); assert.equal(calls.length, 0, reason); assert.equal((await command('get')).reason, reason);
    for (const key of Object.keys(env)) delete global.__qaProactiveEnvironment[key];
    await command('save', { proactiveDnd: false, proactiveDailyLimit: 3 });
  }
  await command('pause'); await qa.service.tick(); assert.equal(calls.length, 0); assert.equal((await command('get')).reason, 'paused');
  await panel.webContents.reload(); await until(() => read(panel, '!document.getElementById("proactiveEnabled").disabled'), 'manager reload');
  assert.equal((await command('get')).reason, 'paused'); await command('resume'); await command('clear');
  report('PASS B1: default off, no topic, busy/composing/locked/hidden/DND/zero budget/pause make zero requests; pause survives reload');

  await send('我先去开个会，等会儿再聊稿子。'); await quiet();
  assert.equal(calls.length, 1); assert.equal((await command('get')).pending.length, 1);
  assert((await command('get')).pending[0].source_turn > 0, 'real archive source');
  advance(16);
  const beforePages = (await pages()).length, plansBefore = submitted.length;
  await qa.service.tick(); await quiet();
  assert.equal(calls.length, 2); assert.equal((await command('get')).last.status, 'delivered');
  assert.equal((await command('get')).used, 1); assert.equal((await command('get')).unanswered, 1);
  assert.equal((await state()).history.at(-1).origin, 'proactive');
  assert.equal((await state()).history.filter(m => m.role === 'user').length, 1, 'no fake user event');
  assert((await pages()).length > beforePages); assert(submitted.length > plansBefore, 'real stage performance');
  assert.equal(calls.at(-1).tools, undefined);
  report('PASS source-to-delivery: archived explicit permission -> one short model call -> real bubble/audio/performance, actual-only ledger, no fake user');

  advance(65);
  assert(qa.store.add({kind:'followup',title:'晚点接着聊稿子',evidence:'晚点再聊稿子',key:'missing-source',
    dueAt:now(),expiresAt:now()+3600000},now()));
  await qa.service.tick();
  assert.equal(calls.length,2,'no permission record means no followup');
  assert.equal((await command('get')).used,1);
  add('second-unanswered'); await qa.service.tick(); await quiet();
  // Deliberately similar text is suppressed by the actual expression-history guard.
  assert.equal((await command('get')).last.status, 'skipped');
  assert.equal((await command('get')).unanswered, 1); assert.equal((await command('get')).used, 2);
  report('PASS repeated proactive draft is discarded after one charged call, without claiming delivery');

  await command('save', { proactiveDailyLimit: 10 });
  advance(65); add('second-real-delivery'); nextText = '唔，忙完就歇一小会儿吧。我把小板凳挪过来了。';
  await qa.service.tick(); await quiet();
  assert.equal((await command('get')).unanswered, 2);
  const unansweredCalls = calls.length;
  advance(65); add('must-wait-for-user'); await qa.service.tick();
  assert.equal(calls.length, unansweredCalls); assert.equal((await command('get')).reason, 'unanswered');
  await panel.webContents.reload(); await until(() => read(panel, '!document.getElementById("proactiveEnabled").disabled'), 'unanswered reload');
  assert.equal((await command('get')).reason, 'unanswered');
  report('PASS B3: two distinct actual deliveries without a user response halt proactive calls; manager reload cannot bypass');
  nextText = undefined;
  await command('resume');
  mode = 'hold'; advance(6); add('interrupt-send');
  const requestStart = calls.length, oldPages = (await pages()).length;
  const delayed = qa.service.tick();
  await until(() => pendingResponse, 'held generation');
  assert.equal((await command('get')).reason, 'generating');
  await read(panel, 'document.getElementById("chatText").value="先聊别的";window.petManager.proactiveActivity(true);void 0');
  await until(() => qa.service.status().last.status === 'aborted', 'typing preempts generation');
  pendingResponse(); pendingResponse = undefined; await delayed;
  assert.equal((await pages()).length, oldPages); assert.equal(calls.length, requestStart + 1);
  await read(panel, 'window.petManager.proactiveActivity(false);void 0');
  await send('先聊别的'); await quiet();
  assert.equal((await state()).history.at(-1).content, '嗯，主人，我听着呢。');
  assert(calls.at(-1).messages[0].content.includes('最近实际展示过的主动话语'), 'normal chat receives delivered context');
  report('PASS B2 text: manager typing cancels generating request; late result cannot show; normal conversation wins');

  advance(65); add('interrupt-voice'); const recording = qa.service.tick();
  await until(() => pendingResponse, 'held before recording');
  qa.startVoiceChat();
  await until(() => qa.service.status().last.status === 'aborted', 'recording entry interrupts');
  pendingResponse(); pendingResponse = undefined; await recording;
  report('PASS B2 voice: real shortcut entry cancels active generation before ASR availability check (no microphone fixture)');

  await read(panel, 'window.petManager.memory("recent-turns",{limit:0})');
  mode = 'pass'; advance(65); add('pass'); const passBefore = calls.length;
  await qa.service.tick(); assert.equal(calls.length, passBefore + 1); assert.equal(qa.service.status().last.status, 'pass');
  assert.deepEqual(JSON.parse(calls.at(-1).messages.at(-1).content).recent,[]);
  await read(panel, 'window.petManager.memory("recent-turns",{limit:6})');
  report('PASS R4 zero history excludes ordinary chat and proactive lines from proactive requests');
  await qa.service.tick(); assert.equal(calls.length, passBefore + 1);
  report('PASS explicit silence consumes one request and never auto-retries');

  mode = 'speak'; advance(65); await command('resume'); add('reminder-priority');
  // Use a different short line to avoid the intentional repetition guard.
  line = 99;
  const previousHandler = modelServer.listeners('request')[0];
  modelServer.removeAllListeners('request');
  modelServer.on('request', async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ speak: true, text: '嘿，主人。想听点轻松的小故事吗？', emotion: 'playful', tone: 'teasing', intensity: 'subtle' }) } }] }));
  });
  const active = qa.service.tick();
  await until(async () => (await state()).active && (await state()).origin === 'proactive', 'proactive playing');
  assert.equal(await read(panel, 'document.getElementById("chatSendButton").disabled'), false, 'send remains available');
  let notification = false;
  const originalShow = Notification.prototype.show;
  Notification.prototype.show = function () { notification = true; this.emit('show'); };
  try { qa.deliverReminder({ id: 7001, title: '测试点外卖', due_at: Date.now() }); }
  finally { Notification.prototype.show = originalShow; }
  await active;
  assert(notification, 'notification not gated by proactive budget');
  await until(async () => (await pages()).some(p => p.includes('测试点外卖')), 'reminder bubble', 15000);
  assert.equal((await state()).origin === 'proactive' && (await state()).active, false);
  report('PASS B4: due reminder aborts proactive playback, notifies immediately and speaks through existing serial path');
  modelServer.removeAllListeners('request'); modelServer.on('request', previousHandler);

  const beforeCommand = calls.length;
  await until(async () => !(await state()).active, 'reminder finishes');
  await send('先别说话'); await quiet(); assert.equal((await command('get')).pauseUntil, -1);
  await send('可以说话了'); await quiet(); assert.equal((await command('get')).pauseUntil, 0);
  await send('这个别再问了'); await quiet(); assert.equal(calls.length, beforeCommand);
  report('PASS pause/resume/topic refusal are local text-only commands, with zero model requests');

  await command('save', { proactiveDnd: false, proactiveDailyLimit: 3, proactiveCooldownMin: 30 });
  await command('clear');
  await read(panel, 'document.getElementById("pagePersona").click();document.querySelector("[aria-controls=proactiveSetup]").click();void 0');
  panel.focus(); panel.webContents.focus(); await delay(200);
  await read(panel, 'document.getElementById("proactiveDnd").focus();void 0');
  for (const expected of [true, false]) {
    await until(() => read(panel, 'document.hasFocus() && document.activeElement.id === "proactiveDnd" && !document.activeElement.disabled'), 'checkbox focus restored');
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    panel.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await until(async () => (await command('get')).dnd === expected, 'keyboard checkbox');
  }
  report('PASS keyboard: focused DND checkbox toggles and saves with Space');
  for (const width of [1080, 640]) {
    panel.setSize(width, 780); await delay(250);
    await read(panel, 'document.getElementById("proactiveSettings").scrollIntoView({block:"start"});void 0');
    await delay(200);
    await capture(panel, path.join(root, 'proactive-manager-' + width + '.png'));
    assert(await read(panel, 'document.documentElement.scrollWidth<=innerWidth && document.getElementById("proactiveSettings").scrollWidth<=document.getElementById("proactiveSettings").clientWidth'), 'no overflow');
  }
  await read(panel, 'document.getElementById("proactiveDailyLimit").value="7";document.getElementById("proactiveDailyLimit").dispatchEvent(new Event("input"));void 0');
  await qa.service.tick(); assert.equal(await read(panel, 'document.getElementById("proactiveDailyLimit").value'), '7', 'background updates preserve draft');
  await read(panel, 'document.getElementById("proactiveBudgetForm").requestSubmit();void 0');
  await until(async () => (await command('get')).dailyLimit === 7, 'budget saved');
  await panel.webContents.reload(); await until(() => read(panel, '!document.getElementById("proactiveEnabled").disabled'), 'settings reload');
  assert.equal(await read(panel, 'document.getElementById("proactiveDailyLimit").value'), '7');
  report('PASS manager: normal/compact layout, preserved numeric draft, saved frequency and reload');
  assert((await command('get')).used >= 7);
  report('PASS requests remain charged across failed, cancelled, skipped and silent attempts');
};

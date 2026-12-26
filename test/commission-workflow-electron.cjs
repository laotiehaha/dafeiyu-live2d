'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { zstdCompressSync } = require('node:zlib');
const { Notification, net } = require('electron');
const dir = root => path.join(root, 'dsh-commissions-fixture');
const file = (root, key) => path.join(dir(root), 'fixture-project', 'session-r3-' + key, 'session.v4.jsonl.zstd');
const append = (root, key, ...rows) => fs.appendFileSync(file(root, key), zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join(''))));
const event = (type, seq, turn) => ({ type: 'turn/' + type, seq, time: Date.now(), data: { turn, reason: 'completed', text: 'PRIVATE_FIXTURE_BODY' } });
let externalCalls = 0;
exports.install = root => {
  require('./screen-electron.cjs').install(root);
  const fetch = net.fetch.bind(net);
  net.fetch = (url, ...args) => {
    if (!String(url).startsWith('http://127.0.0.1:')) { externalCalls++; throw Error('External network disabled for joint QA'); }
    return fetch(url, ...args);
  };
};

exports.setup = root => {
  for (const [key, depth, preset] of [['a', 0, 'default'], ['b', 0, 'default'], ['child', 1, 'default'], ['pet', 0, 'bigfish-pet']]) {
    fs.mkdirSync(path.dirname(file(root, key)), { recursive: true });
    append(root, key, { type: 'session', id: 'session-r3-' + key, cwd: 'D:/fixture/工单-' + key, createdAt: new Date().toISOString(), delegationDepth: depth, agentPreset: preset },
      event('start', 1, 1));
  }
  return { dshWatch: true, dshSessionsDir: dir(root), dshFollowMode: 'session', dshFollowSession: 'session-r3-a',
    chatSpeech: false, chatAfterglow: false, scheduleVoice: false };
};

exports.run = async ({ root, panel, stage, read, until, delay, report, capture, state, send, requests }) => {
  const view = () => read(panel, "window.petManager.commissions('list')");
  const by = async number => (await view()).items.find(row => row.number === number);
  const from = async code => (await view()).items.find(row => row.sessionCode?.endsWith(code));
  const pages = () => read(stage, 'window.qaPages');
  const configure = config => read(panel, `window.petCfg.save(${JSON.stringify(config)})`);
  const quiet = enabled => read(panel, `window.petManager.proactive('save',{proactiveDnd:${enabled}})`);
  const openCommissions = () => read(panel, "document.getElementById('pageSchedule').click();document.getElementById('scheduleCommissionsTab').click();void 0");
  const ask = async input => {
    await read(panel, "document.getElementById('pageChat').click();void 0");
    await until(() => read(panel, "!document.getElementById('chatSendButton').disabled"), 'manager chat ready');
    const before = (await state()).historyRevision;
    await send(input);
    return until(async () => {
      const s = await state();
      return !s.active && s.historyRevision > before && s.history.at(-2)?.content === input ? s.history.at(-1).content : null;
    }, 'chat receipt ' + input, 25000);
  };
  const start = requests();
  assert.equal((await view()).enabled, false);
  assert.match(await ask('工具表'), /DSH 单回合盯办能力 · 本地对话 · .*启用临时委托/);
  assert.equal(requests(), start);
  assert.match(await ask('你能盯着 DSH 会话吗？'), /可以盯住指定的 DSH[\s\S]+启用临时委托/);
  assert.match(await ask('帮我盯一下这次 DSH 任务'), /启用临时委托/);
  assert.equal((await view()).items.length, 0);
  await openCommissions();
  await until(() => read(panel, "!document.getElementById('commissionEnabled').disabled"), 'trial control ready');
  await read(panel, "document.getElementById('commissionEnabled').click();void 0");
  await until(async () => (await view()).selected?.startsWith('工单-a'), 'watcher selection A');
  await configure({ dshFollowMode: 'recent' });
  await until(async () => (await view()).dsh === 'choose', 'multiple recent sessions require an explicit lock');
  assert.match(await ask('帮我看着 DSH 会话，结束了跟我说一声'), /先锁定要盯的会话/);
  assert.equal((await view()).items.length, 0);
  await configure({ dshFollowMode: 'session', dshFollowSession: 'session-r3-a' });
  await until(async () => (await view()).selected?.startsWith('工单-a'), 'explicit selection restored');

  assert.match(await ask('大肥鱼，能不能帮我盯着 DSH 会话，跑完了告诉我？'), /工单-a.*第1轮/);
  const a = await from('-a');
  assert(a);
  await configure({ dshFollowSession: 'session-r3-b' });
  await until(async () => (await view()).selected?.startsWith('工单-b'), 'watcher selection B');
  append(root, 'b', event('end', 2, 1));
  append(root, 'child', event('end', 2, 1));
  append(root, 'pet', event('end', 2, 1));
  append(root, 'a', event('end', 2, 2));
  await delay(1800);
  assert.equal((await by(a.number)).state, 'following');

  assert.match(await ask('明天18:30问我验收报告进度'), /明天18:30/);
  const personal = (await view()).items.find(row => row.target === '验收报告');
  await quiet(true);
  append(root, 'a', event('end', 3, 1), event('end', 3, 1));
  await until(async () => (await by(a.number)).delivery === 'waiting', 'A waiting behind DND');
  assert.equal((await by(a.number)).result, 'ended');
  await openCommissions();
  const selector = `#commissionList [data-commission="${a.number}"]`;
  await until(() => read(panel, `document.querySelector('${selector}')?.innerText.includes('等待汇报')`), 'manager waiting state rendered');
  assert.match(await read(panel, `document.querySelector('${selector}').innerText`), /已完成[\s\S]+结果未确认[\s\S]+等待汇报/);
  for (const width of [1080, 640]) {
    panel.setContentSize(width, 740);
    await delay(160);
    assert(await read(panel, "(() => { const p=document.getElementById('schedulePage'); return p.scrollWidth <= p.clientWidth; })()"));
    await capture(panel, path.join(root, 'commission-manager-' + width + '.png'));
  }
  const diag = await read(panel, "window.petManager.diagnostics('read').then(result=>result.data.commissions)");
  assert.equal(diag.waiting, 1);
  assert(diag.sources.some(row => row.kind === 'dsh' && row.reason === 'quiet' && row.waitMs >= 0));
  assert(!/工单|报告|session-r3|PRIVATE_FIXTURE_BODY/.test(JSON.stringify(diag)));
  await quiet(false);
  await until(async () => (await by(a.number)).delivery === 'displayed', 'A rendered once');
  assert.equal((await pages()).filter(text => text.includes('工单-a') && text.includes('结果还没确认')).length, 1);
  report('PASS pinned A ignores B, child, pet, wrong turn and duplicates; actual renderer displays one factual end; wide/compact and sanitized diagnostics');

  assert.match(await ask('DSH 跑完告诉我'), /要我盯它的下一轮吗/);
  await until(() => read(stage, "document.querySelector('#pet-bubble.has-choices button')?.textContent === '盯下一轮'"), 'DSH bubble choice');
  await read(stage, "document.querySelector('#pet-bubble.has-choices button').click();void 0");
  assert.match(await until(async () => {
    const s = await state(); return !s.active && s.history.at(-2)?.content === '盯下一轮' ? s.history.at(-1).content : null;
  }, 'DSH bubble choice receipt', 25000), /工单-b.*下一轮/);
  const b = await from('-b');
  assert.equal(b.turn, null);
  append(root, 'b', event('start', 3, 3), event('end', 4, 3), event('start', 5, 4), event('end', 6, 4));
  await until(async () => (await by(b.number)).delivery === 'displayed', 'first next round rendered');
  assert.equal((await by(b.number)).turn, '3');
  assert.equal((await by(b.number)).result, 'ended');
  assert.match(await ask('帮我盯下一轮 DSH'), /下一轮/);
  const lost = (await view()).items.find(row => row.kind === 'dsh' && row.state === 'following');
  fs.unlinkSync(file(root, 'b'));
  await until(async () => (await by(lost.number)).reason === 'source-lost', 'removed session paused', 15000);
  assert.equal((await by(lost.number)).state, 'paused');
  assert.equal((await by(lost.number)).delivery, null);
  report('PASS next-round binds to the first new start even when two rounds arrive in one frame; removed source pauses without a false report');

  await openCommissions();
  const click = async (number, action) => {
    const selector = `[data-item="${number}"][data-action="${action}"]`;
    await until(() => read(panel, `Boolean(document.querySelector('${selector}'))`), 'manager ' + action);
    await read(panel, `document.querySelector('${selector}').click();void 0`);
  };
  await click(personal.number, 'pause');
  await until(async () => (await by(personal.number)).state === 'paused', 'manager pause');
  await click(personal.number, 'resume');
  await until(async () => (await by(personal.number)).state === 'following', 'manager resume');
  assert.match(await ask(`把${personal.number}号委托改到明天19:30`), /明天19:30/);
  assert.match(await ask('验收报告写完了'), /记为完成/);
  assert.equal((await by(personal.number)).state, 'completed');
  assert.equal((await by(personal.number)).delivery, null);
  await openCommissions();
  await click(lost.number, 'cancel');
  await until(async () => (await by(lost.number)).state === 'cancelled', 'manager cancel');
  report('PASS manager pause/resume/cancel and chat reschedule/exact completion share one record');

  await configure({ dshFollowSession: 'session-r3-a' });
  await until(async () => (await view()).selected?.startsWith('工单-a'), 'return to A');
  assert.match(await ask('帮我盯下一轮 DSH'), /工单-a.*下一轮/);
  const jointDsh = (await view()).items.find(row => row.kind === 'dsh' && row.state === 'following');
  const vision = (action, value) => read(panel, `window.petManager.screenObservation(${JSON.stringify(action)},${JSON.stringify(value)})`);
  await vision('settings', { enabled: true, limit: 4 });
  const [screenChoice] = await vision('list', 'screen');
  const preview = await vision('preview', screenChoice.id);
  await vision('watch-start', { id: preview.id, automatic: false, minutes: 15 });
  await until(async () => { const watch = (await vision('get')).watch; return watch && !watch.starting; }, 'quiet screen share');
  const qa = global.__qaCommissionProactive;
  global.__qaCommissionEnvironment = { idleSeconds: 30, ready: true, startedAt: Date.now() - 120_000, locked: false, connected: true, systemUnavailable: false };
  const notices = [];
  const show = Notification.prototype.show;
  Notification.prototype.show = function () { notices.push(this.body); this.emit('show'); };
  try {
    assert.match(await ask('10秒后问我取件进度'), /取件/);
    assert((await vision('get')).watch, 'chat does not end active screen sharing');
    const due = (await view()).items.find(row => row.target === '取件');
    await read(panel, `window.petManager.schedule('save',{title:'普通日程优先',dueAt:${due.followAt},repeat:'once'})`);
    assert(qa.store.add({ kind: 'return', title: '测试主动陪伴', evidence: '刚刚恢复操作', key: 'commission-joint',
      dueAt: Date.now(), expiresAt: Date.now() + 3600_000 }, Date.now()));
    await read(panel, "window.petManager.proactive('save',{proactiveEnabled:true})");
    const recording=qa.record();
    append(root, 'a', event('start', 4, 7), event('end', 5, 7));
    await until(async () => (await by(due.number)).delivery === 'waiting' && (await by(jointDsh.number)).delivery === 'waiting' &&
      notices.includes('普通日程优先'), 'both commission sources wait behind watch, reminder reaches desktop');
    assert.equal((await state()).phase,'recording');
    assert.equal(notices.filter(text=>text==='普通日程优先').length,1);
    assert(!(await pages()).some(text=>text.includes('普通日程优先')));
    await read(panel,"window.petManager.chat('stop',"+recording+")");
    await until(async () => (await pages()).some(text=>text.includes('普通日程优先')) && !(await state()).active, 'ordinary reminder completes during the share');
    await qa.service.tick();
    const active = qa.service.status();
    assert.equal(active.reason, 'busy');
    assert.equal(active.used, 0);
    assert(active.pending.some(row => row.title === '测试主动陪伴'));
    await read(panel, "window.petManager.proactive('save',{proactiveEnabled:false})");
    qa.lock(true);
    await until(async()=>!(await vision('get')).watch,'lock revokes share');
    await delay(1100);
    assert.equal((await by(due.number)).delivery,'waiting');
    qa.lock(false);
    await until(async () => (await by(due.number)).delivery === 'displayed', 'personal followup renderer receipt', 25000);
    assert.equal((await by(jointDsh.number)).delivery, 'displayed');
    assert.equal((await by(due.number)).state, 'following');
    const visible = await pages();
    assert.equal(visible.filter(text=>text.includes('普通日程优先')).length,1);
    report('PASS recording holds reminder speech, lock clears share, unlock resumes both bound commissions');
    const notice = visible.findIndex(text => text.includes('普通日程优先'));
    assert(notice >= 0 && notice < visible.findIndex(text => text.includes('取件') && text.includes('进展')));
  } finally { Notification.prototype.show = show; }
  assert.equal(requests(), start);
  assert.equal(externalCalls, 0);
  report('PASS screen share and its proactive candidate defer background speech, ordinary reminder arrives first, then both commissions show once; model calls=0');
};

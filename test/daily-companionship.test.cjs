'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openCommissions, REPORT_WINDOW } = require('../src/commissions');
const { openSchedule } = require('../src/schedule');
const { openMemory } = require('../src/memory');
const { routeCapability, executeCapability } = require('../src/chat-capabilities');
const { parseFocus, focusReply, parseScheduleBrief, createScheduleBrief, parseHabit, createHabitFlow, readHabit, habitAction } = require('../src/daily-companionship');
const M = 60_000;
const START = +new Date(2026, 10, 9, 17, 0); // Monday, in the machine's local time.
const display = reply => reply.onDelivered(reply.text);

test('focus keeps a single deadline across restart and queues one finish after the extended deadline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-focus-'));
  const file = path.join(dir, 'commissions.sqlite');
  let at = START, store;
  const open = () => openCommissions(file, { now: () => at });
  try {
    store = open();
    const services = { store, now: () => at };
    const start = focusReply(parseFocus('陪我专注'), services);
    assert.equal(start.habitScene, 'focus');
    const row = store.focusStatus();
    assert.equal(row.deadline_at, START + 25 * M);
    assert.equal(store.focus('start', 5).state, 'running');
    assert.equal(store.focusStatus().id, row.id);
    assert.equal(focusReply(parseFocus('延长专注10分钟'), services).status, 'applied');
    assert.equal(store.focusStatus().deadline_at, START + 35 * M);
    assert.equal(store.list().length, 0);
    store.close(); store = undefined;
    at += 25 * M;
    store = open();
    assert(store.focusActive());
    assert.equal(store.claim(), null);
    at += 10 * M;
    assert.equal(store.claim(() => false, { includeCommissions: false }), null); // Locked.
    assert.equal(store.focusStatus().state, 'completed');
    assert.equal(store.receipts(row.id)[0].delivery, 'waiting');
    store.close(); store = undefined;
    store = open();
    const receipt = store.claim(undefined, { includeCommissions: false });
    assert.equal(receipt.kind, 'focus');
    assert(store.shown(receipt.id));
    assert.equal(store.claim(), null);
    const again = store.focus('continue');
    assert.equal(again.state, 'started');
    assert.notEqual(again.row.id, row.id);
  } finally {
    store?.close();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});

test('early finish, a new round, and stale reports never create a second finish', t => {
  let at = START;
  const store = openCommissions(':memory:', { now: () => at });
  t.after(() => store.close());
  const active = store.focus('start', 5).row;
  assert.equal(store.focus('extend', 180).state, 'limit');
  assert.equal(store.focus('finish').state, 'finished');
  assert.equal(store.focus('finish').state, 'idle');
  at += 5 * M;
  assert.equal(store.claim(), null);
  assert.deepEqual(store.receipts(active.id), []);
  const old = store.focus('start', 1).row;
  at += M;
  const claimed = store.claim();
  assert(claimed);
  store.focus('start', 1);
  assert.equal(store.playable(claimed.id), false);
  assert.equal(store.shown(claimed.id), false);
  assert.equal(store.receipts(old.id)[0].delivery, 'skipped');
  at += M + REPORT_WINDOW;
  assert.equal(store.claim(), null);
  assert.equal(store.focus('continue').state, 'started'); // Exact end of the allowed continuation window.
  assert.equal(parseFocus('再来一轮'), null);
  assert.equal(parseFocus('再来一轮', () => true).action, 'continue');
  assert.equal(parseFocus('不要开始专注'), null);
});

test('focus end can be delivered with commission trial off without stealing an ordinary commission', t => {
  let at = START;
  const store = openCommissions(':memory:', { now: () => at });
  t.after(() => store.close());
  const row = store.create({ requestKey: 'other', kind: 'followup', target: '报告', followAt: at });
  store.change(row.id, row.revision, 'confirm');
  store.focus('start', 1);
  assert.equal(store.claim(undefined, { includeCommissions: false }), null);
  at += M;
  assert.equal(store.claim(undefined, { includeCommissions: false }).kind, 'focus');
  assert.equal(store.receipts(row.id)[0].delivery, 'waiting');
  assert.equal(store.claim().kind, 'followup');
});

test('schedule brief is bounded and includes local daily and weekday occurrences', t => {
  const schedule = openSchedule(':memory:');
  t.after(() => schedule.close());
  for (let i = 1; i <= 7; i++) schedule.save({ title: '事项' + i, dueAt: START + i * 30 * M, repeat: i === 1 ? 'daily' : i === 2 ? 'weekdays' : 'once' }, START);
  const flow = createScheduleBrief({ store: schedule, now: () => START });
  const today = flow.run(parseScheduleBrief('今天的日程简报')).text;
  assert.match(today, /7 条提醒/);
  assert.match(today, /事项5/);
  assert.doesNotMatch(today, /事项6|事项7/);
  assert.match(flow.run(parseScheduleBrief('明天日程简报')).text, /2 条提醒[\s\S]+事项1[\s\S]+事项2/);
  assert.equal(schedule.list().length, 7);
});

test('a conflict never writes until its shown proposal is confirmed, and only moves the disclosed reminder', t => {
  const schedule = openSchedule(':memory:');
  t.after(() => schedule.close());
  const before = schedule.save({ title: '收快递', dueAt: START + 30 * M, repeat: 'once' }, START);
  const after = schedule.save({ title: '电话', dueAt: START + 36 * M, repeat: 'once' }, START);
  let notification;
  const flow = createScheduleBrief({ store: schedule, now: () => START, changed: row => { notification = row.id; } });
  const ask = input => flow.run(parseScheduleBrief(input));
  const partial = ask('看看今天的日程冲突');
  assert.equal(partial.status, 'confirmation');
  partial.onDelivered(partial.text.slice(0, 12));
  assert.equal(ask('确认改期').status, 'clarify');
  assert.equal(schedule.target(String(after.id)).due_at, after.due_at);
  const proposal = ask('看看今天的日程冲突');
  assert.match(proposal.text, /电话[\s\S]+收快递[\s\S]+17:51/);
  proposal.onDelivered(proposal.text.slice(0, 12));
  proposal.onDelivered(proposal.text.slice(12));
  assert.equal(ask('确认改期？').status, 'read');
  assert.equal(schedule.target(String(after.id)).due_at, after.due_at);
  assert.equal(ask('确认改期').status, 'applied');
  assert.equal(notification, after.id);
  assert.equal(schedule.target(String(before.id)).due_at, before.due_at);
  assert.equal(schedule.target(String(after.id)).due_at, START + 51 * M);
  assert.equal(ask('确认改期').status, 'clarify');
});

test('cancelled, expired, or changed schedules fence proposals, and repeating reminders are not silently moved', t => {
  let at = START;
  const schedule = openSchedule(':memory:');
  t.after(() => schedule.close());
  schedule.save({ title: '一', dueAt: START + 30 * M, repeat: 'once' }, at);
  const row = schedule.save({ title: '二', dueAt: START + 36 * M, repeat: 'once' }, at);
  const flow = createScheduleBrief({ store: schedule, now: () => at });
  const run = action => flow.run({ action });
  const cancelled = run('conflicts');
  display(cancelled);
  run('cancel');
  display(cancelled);
  assert.equal(run('confirm').status, 'clarify');
  display(run('conflicts'));
  schedule.save({ title: '新事项', dueAt: START + 180 * M, repeat: 'once' }, at);
  assert.equal(run('confirm').status, 'clarify');
  display(run('conflicts'));
  at += 2 * M;
  assert.equal(run('confirm').status, 'clarify');
  const unwritten = run('conflicts');
  unwritten.onAborted();
  display(unwritten);
  assert.equal(run('confirm').status, 'clarify');
  schedule.save({ id: row.id, expectedAt: row.updated_at, title: row.title, dueAt: row.due_at, repeat: 'daily' }, at);
  assert.equal(run('conflicts').status, 'read');
});

test('only a delivered and confirmed habit runs, and forgetting the original memory removes it immediately', t => {
  const memory = openMemory(':memory:');
  t.after(() => memory.close());
  memory.saveFact({ topic: '相处习惯·招呼', value: '轻轻点头' }, 'auto');
  assert.equal(readHabit(memory, 'greeting'), null);
  const flow = createHabitFlow({ memory, now: () => START });
  const ask = input => flow.run(parseHabit(input));
  const offer = '记住我的相处偏好：打招呼时轻轻点头';
  assert.equal(ask(offer).status, 'confirmation');
  assert.equal(ask('确认相处偏好').status, 'clarify');
  display(ask(offer));
  assert.equal(ask('确认相处偏好？').status, 'read');
  assert.equal(readHabit(memory, 'greeting'), null);
  assert.equal(ask('确认相处偏好').status, 'applied');
  assert.equal(readHabit(memory, 'greeting'), 'nod');
  assert.equal(habitAction('nod', 1200).kind, 'nod');
  assert.equal(habitAction('quiet', 1200), null);
  memory.forgetFact(memory.getFact('相处习惯·招呼').id);
  assert.equal(readHabit(memory, 'greeting'), null);
  display(ask('相处偏好：专注时不加动作'));
  assert.equal(ask('确认相处偏好').status, 'applied');
  assert.equal(readHabit(memory, 'focus'), 'quiet');
  assert.equal(ask('撤销专注习惯').status, 'applied');
  assert.equal(readHabit(memory, 'focus'), null);
});

test('daily capabilities are local and do not let an old habit offer overwrite a changed fact', async t => {
  const store = openCommissions(':memory:', { now: () => START });
  const memory = openMemory(':memory:');
  t.after(() => { store.close(); memory.close(); });
  const habitFlow = createHabitFlow({ memory, now: () => START });
  const services = { settings: {}, now: () => START, signal: new AbortController().signal, habitFlow, memory,
    focus: { store, now: () => START }, propose: () => assert.fail('a local route must not ask a model') };
  const ask = text => executeCapability(routeCapability(text, services), services);
  assert.equal((await ask('陪我专注二十五分钟')).status, 'applied');
  assert.equal(store.focusStatus().deadline_at, START + 25 * M);
  const offer = await ask('相处偏好：招呼时歪头');
  display(offer);
  memory.saveFact({ topic: '相处习惯·招呼', value: '临时手工内容' });
  assert.equal((await ask('确认相处偏好')).status, 'clarify');
  assert.equal(memory.getFact('相处习惯·招呼').value, '临时手工内容');
  assert.equal(routeCapability('你好', services), null);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { openSchedule, parseReminderCommand, parseReminderEdit, createReminderScheduler } = require('../src/schedule');
const { parseEventReminder, validateEventTime, createEventReminderFlow, parseInstant, proposalText } = require('../src/event-reminder');
const chat = require('../src/chat');
const { routeCapability, executeCapability } = require('../src/chat-capabilities');
const { createEventReview } = require('../src/event-review');
const NOW = Date.parse('2026-11-07T03:00:00Z'), START = Date.parse('2026-11-08T13:00:00Z');
const request = { action: 'event-lookup', event: '曼联下一场比赛', offsetMs: 1800000, title: '' };
const sources = [{ title: 'Manchester United fixtures', url: 'https://example.org/fixtures', summary: '曼联男足 vs 测试队. 8 November 2026, 13:00 GMT.' }];
const candidate = { eventName: '英超 曼联男足 vs 测试队', startAt: '2026-11-08T13:00:00Z', timeZone: 'UTC', sourceIndex: 0, dateQuote: '8 November 2026', timeQuote: '13:00', zoneQuote: 'GMT' };
const found = () => ({ sources, data: { status: 'found', candidates: [{ ...candidate }] } });
function setup() {
  const store = openSchedule(':memory:'); let at = NOW, calls = 0;
  const flow = createEventReminderFlow({ store, resolve: async () => { calls++; return found(); }, now: () => at, timeZone: 'Asia/Shanghai' });
  return { store, flow, get calls() { return calls; }, set time(value) { at = value; } };
}

test('contextual edits resolve one pending reminder and preserve the result on retry across midnight', async () => {
  const store = openSchedule(':memory:'), at = +new Date(2026, 10, 6, 23, 40);
  let focus;
  const services = { settings: {}, schedule: store, now: () => at, signal: new AbortController().signal,
    reminderFocus: () => focus, rememberReminder: item => { focus = item && { id: item.id, updatedAt: item.updated_at }; } };
  const run = input => executeCapability(routeCapability(input, services, []), { ...services, input });
  try {
    assert.deepEqual(parseReminderEdit('这条晚十分钟'), { action: 'move', query: '', deltaMs: 600_000 });
    assert.equal(parseReminderEdit('十分钟后提醒我喝水'), null);
    assert.equal((await run('这条晚十分钟')).status, 'failed');
    await run('23:55提醒我关灯');
    const id = store.list()[0].id;
    const moved = await run('这条晚十分钟');
    assert.match(moved.text, /明天00:05/u);
    const due = store.get(id).due_at;
    assert.equal(due, +new Date(2026, 10, 7, 0, 5));
    await run('这条晚十分钟');
    assert.equal(store.get(id).due_at, due);
    await run(id + '号提醒改到明早八点');
    assert.equal(store.get(id).due_at, +new Date(2026, 10, 7, 8));
    assert.match((await run(id + '号提醒改到周日早上八点')).text, /08:00/u);
    assert.equal(store.get(id).due_at, +new Date(2026, 10, 8, 8));
    store.save({ title: '去关灯', dueAt: at + 60_000, repeat: 'once' }, at);
    assert.match((await run('关灯的提醒晚十分钟')).text, /多条/u);
  } finally { store.close(); }
});

test('weekday reminders resume after a weekend without a catch-up notification on Saturday', async () => {
  const store = openSchedule(':memory:');
  const friday = +new Date(2026, 10, 6, 8), monday = +new Date(2026, 10, 9, 8);
  let clock = friday - 3600_000;
  const command = parseReminderCommand('每周一到周五早上八点提醒我签到', clock);
  assert.equal(command.repeat, 'weekdays');
  assert.equal(command.dueAt, friday);
  const weekday = store.save(command, clock);
  const saturday = +new Date(2026, 10, 7, 8);
  const daily = store.save({ title: '每天', dueAt: saturday, repeat: 'daily' }, clock);
  const delivered = [];
  const scheduler = createReminderScheduler({ store, now: () => clock, deliver: item => delivered.push(item.id), changed() {}, log() {} });
  try {
    clock = saturday;
    await scheduler.tick();
    assert.deepEqual(delivered, [daily.id]);
    assert.equal(store.get(weekday.id).due_at, monday);
    clock = monday;
    await scheduler.tick();
    assert.equal(delivered.filter(id => id === weekday.id).length, 1);
    assert.equal(store.get(weekday.id).due_at, +new Date(2026, 10, 10, 8));
  } finally { scheduler.stop(); store.close(); }
});

test('snoozing a delivered occurrence is idempotent and does not shift the recurring time', async () => {
  const store = openSchedule(':memory:'), friday = +new Date(2026, 10, 6, 8);
  const parent = store.save({ title: '签到', dueAt: friday, repeat: 'weekdays' }, friday - 3600_000);
  const claimed = store.claim(friday);
  store.complete(claimed, friday);
  const services = { settings: {}, schedule: store, now: () => friday, signal: new AbortController().signal,
    reminderAlert: () => ({ id: parent.id, dueAt: friday }) };
  const run = input => executeCapability(routeCapability(input, services, []), { ...services, input });
  try {
    assert.deepEqual(parseReminderEdit('十分钟后再提醒我'), { action: 'snooze', query: '', delayMs: 600_000 });
    await run('稍后提醒我');
    const child = store.list().find(item => item.id !== parent.id);
    assert.equal(child.due_at, friday + 600_000);
    assert.equal(child.repeat, 'once');
    await run('十分钟后再提醒我');
    assert.equal(store.list().length, 2);
    assert.equal(store.get(parent.id).due_at, +new Date(2026, 10, 9, 8));
    store.cancel(parent.id, friday + 1000);
    assert.equal(store.get(child.id).status, 'cancelled');
    assert.equal(store.list().length, 0);
  } finally { store.close(); }
});

function reviewFixture() {
  const { store } = setup();
  const value = validateEventTime(found().data, sources, request, NOW);
  const draft = store.saveEventDraft(request, value, NOW);
  store.offerEventDraft(draft.id, NOW);
  const item = store.confirmEventDraft(draft.id, NOW);
  const shifted = '2026-11-08T15:00:00Z';
  const updated = { sources: [{ ...sources[0], summary: '曼联男足 vs 测试队. 8 November 2026, 15:00 GMT.' }],
    data: { status: 'found', candidates: [{ ...candidate, startAt: shifted, timeQuote: '15:00' }] } };
  return { store, item, updated, expected: Date.parse(shifted) - request.offsetMs };
}

test('opted-in review checks the original source once and keeps the old alert until an explicit decision', async () => {
  const { store, item, updated, expected } = reviewFixture();
  let at = NOW, calls = 0, suggestions = 0;
  const service = createEventReview({ store, now: () => at, available: () => true, changed() {}, proposed() { suggestions++; },
    resolve: async task => { calls++; assert.equal(task.sourceUrl, sources[0].url); assert.equal(task.reviewOnly, true); return updated; } });
  try {
    const privateItem = store.save({ title: '私人事项', dueAt: item.due_at, repeat: 'once' }, NOW);
    assert.throws(() => store.setReview(privateItem.id, true, privateItem.updated_at, NOW), /公开来源/u);
    at = item.due_at - 60 * 60_000;
    await service.tick();
    assert.equal(calls, 0);
    store.setReview(item.id, true, item.updated_at, NOW);
    await service.tick();
    await service.tick();
    const proposal = store.reviewStatus(item.id);
    assert.equal(proposal.state, 'proposed');
    assert.equal(proposal.candidate.dueAt, expected);
    assert.equal(calls, 1);
    assert.equal(suggestions, 1);
    assert.equal(store.get(item.id).due_at, item.due_at);
    assert.throws(() => store.decideReview(item.id, 'old', true, at), /已变动/u);
    at = item.due_at;
    store.complete(store.claim(at), at);
    assert.equal(store.get(item.id).status, 'delivered');
    assert.equal(store.deliveredProposals()[0].id, item.id);
    const accepted = store.decideReview(item.id, proposal.revision, true, at);
    assert.equal(accepted.id, item.id);
    assert.equal(accepted.due_at, expected);
    assert.equal(accepted.last_due_at, item.due_at);
    assert.equal(store.reviewStatus(item.id).original.dueAt, item.due_at);
    assert.throws(() => store.decideReview(item.id, proposal.revision, true, at), /已变动/u);
  } finally { service.stop(); store.close(); }
});

test('a cancelled review or a response for a different event cannot move the reminder', async () => {
  const { store, item, updated } = reviewFixture();
  const at = item.due_at - 60 * 60_000;
  let release;
  const service = createEventReview({ store, now: () => at, available: () => true, changed() {},
    resolve: () => new Promise(resolve => { release = resolve; }) });
  try {
    store.setReview(item.id, true, item.updated_at, NOW);
    const first = service.tick();
    store.setReview(item.id, false, item.updated_at, at);
    service.interrupt(item.id);
    release(updated);
    await first;
    assert.equal(store.reviewStatus(item.id).state, 'off');
    store.setReview(item.id, true, item.updated_at, NOW);
    const second = service.tick();
    const other = structuredClone(updated);
    other.data.candidates[0].eventName = '另一场比赛';
    release(other);
    await second;
    assert.equal(store.reviewStatus(item.id).state, 'unverified');
    assert.equal(store.get(item.id).due_at, item.due_at);
  } finally { service.stop(); store.close(); }
});

test('review does not call the provider when search is unavailable or the original alert is due', async () => {
  const { store, item } = reviewFixture();
  let at = item.due_at - 60 * 60_000, online = false, calls = 0;
  const service = createEventReview({ store, now: () => at, available: () => online, changed() {},
    resolve: async () => { calls++; return found(); } });
  try {
    store.setReview(item.id, true, item.updated_at, NOW);
    await service.tick();
    assert.equal(store.reviewStatus(item.id).state, 'unavailable');
    store.setReview(item.id, true, item.updated_at, NOW);
    online = true;
    at = item.due_at;
    await service.tick();
    assert.equal(store.reviewStatus(item.id).state, 'missed');
    assert.equal(calls, 0);
  } finally { service.stop(); store.close(); }
});

test('registered local capabilities distinguish missing parameters and unavailable storage', async () => {
  let proposals = 0;
  const services = { settings: {}, now: () => NOW, signal: new AbortController().signal, propose: () => { proposals++; } };
  const run = input => executeCapability(routeCapability(input, services, []), { ...services, input });
  assert.equal((await run('现在几点')).status, 'read');
  assert.equal((await run('记住：称呼=小蓝')).status, 'unavailable');
  assert.match((await run('十分钟后提醒我喝水')).text, /本机日程暂不可用/u);
  assert.match((await run('帮我设个闹钟')).text, /还没设置/u);
  assert.match((await run('明早帮我把开会这件事加进日程')).text, /没有更改日程/u);
  assert.equal(proposals, 0);
});

test('model candidates must keep the original date and title, and only a fully delivered offer can be confirmed', async () => {
  const { store, flow } = setup();
  const input = '帮我设个闹钟，明天上午八点起床';
  const valid = { operation: 'reminder.create', when: '明天上午八点', title: '起床' };
  const services = { settings: {}, schedule: store, eventReminders: flow, input, now: () => NOW, signal: new AbortController().signal };
  const run = candidate => executeCapability(routeCapability(input, services, []), { ...services, propose: async () => candidate });
  try {
    for (const candidate of [{ ...valid, when: '上午八点' }, { ...valid, title: '服药' }, { ...valid, operation: 'reminder.cancel' }]) {
      assert.equal((await run(candidate)).status, 'clarify');
      assert.equal(store.eventDraft(), null);
    }
    let release;
    const controller = new AbortController();
    const pending = executeCapability(routeCapability(input, services, []), { ...services, signal: controller.signal,
      propose: () => new Promise(resolve => { release = resolve; }) });
    controller.abort();
    release(valid);
    await assert.rejects(pending, /abort/i);
    assert.equal(store.eventDraft(), null);
    const aborted = await run(valid);
    aborted.onAborted();
    aborted.onDelivered(aborted.text);
    aborted.onComplete();
    assert.equal(flow.route('确认'), null);
    const proposal = await run(valid);
    assert.equal(proposal.status, 'confirmation');
    assert.match(proposal.text, /确认后我再设置/u);
    proposal.onDelivered(proposal.text.slice(0, -1));
    proposal.onComplete();
    assert.equal((await flow.handle(flow.route('确认'))).created, undefined);
    assert.equal(store.list().length, 0);
    proposal.onDelivered(proposal.text.slice(-1));
    proposal.onComplete();
    const accepted = await flow.handle(flow.route('确认'));
    assert.equal(accepted.created.title, '起床');
    assert.equal(accepted.created.event_json, '');
    await flow.handle(flow.route('确认'));
    assert.equal(store.list().length, 1);
  } finally { store.close(); }
});

test('replaying a relative write across restart reuses the original due time', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-reminder-retry-')), filename = path.join(dir, 'schedule.sqlite');
  let store = openSchedule(filename), at = NOW;
  const input = '十分钟后提醒我喝水';
  const run = () => {
    const services = { settings: {}, schedule: store, input, now: () => at, signal: new AbortController().signal,
      changed() { throw Error('notification failure after commit'); } };
    return executeCapability(routeCapability(input, services, []), services);
  };
  try {
    assert.equal((await run()).status, 'applied');
    const first = store.list()[0];
    store.close();
    store = openSchedule(filename);
    at += 3500;
    assert.equal((await run()).status, 'applied');
    assert.deepEqual(store.list(), [first]);
    store.cancel(first.id, at);
    assert.match((await run()).text, /已经结束或取消/u);
    assert.equal(store.list().length, 0);
  } finally {
    store.close();
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  }
});

test('candidate extraction uses one model call without search, history, or writable tools', async () => {
  const input = '帮我设个闹钟，明天八点起床';
  let count = 0;
  const candidate = { operation: 'reminder.create', when: '明天八点', title: '起床' };
  const reply = await chat.proposeOperation({ vendor: 'deepseek', webSearch: true }, 'fake', input, async (_url, options) => {
    count++;
    const request = JSON.parse(options.body);
    assert.equal(request.tools, undefined);
    assert.equal(request.store, false);
    assert.deepEqual(request.input, [{ role: 'user', content: input }]);
    return { ok: true, json: async () => ({ output_text: JSON.stringify(candidate) }) };
  });
  assert.equal(count, 1);
  assert.deepEqual(reply, candidate);
});

test('public event reminder accepts lead-time word orders and an empty action after 提醒我', () => {
  for (const input of ['在曼联下一次比赛前半个小时提醒我', '曼联下一场比赛之前半小时提醒我', '提醒我在曼联下一场比赛前30分钟打开直播', '提前半小时提醒我曼联下场比赛']) {
    const result = parseEventReminder(input); assert.equal(result.action, 'event-lookup'); assert.equal(result.offsetMs, 1800000); assert.match(result.event, /曼联/);
  }
  assert.equal(parseEventReminder('曼联下场比赛前一小时提醒我打开直播').title, '打开直播');
  assert.equal(parseEventReminder('不联网，曼联下一场比赛前半小时提醒我').noSearch, true);
});

test('an explicit offline request also blocks lookup from a follow-up URL', async () => {
  const { store, flow } = setup();
  try {
    await flow.handle(request);
    const route = flow.route('这次不联网，https://example.org/fixtures');
    assert.equal(route.action, 'event-offline');
    assert.match((await flow.handle(route)).text, /不联网/u);
    assert.equal(store.list().length, 0);
  } finally { store.close(); }
});
test('context resolves a followup lead time without trusting an old assistant date', () => {
  const command = parseEventReminder('那提前半小时提醒我', [{ role: 'user', content: '曼联下一场比赛什么时候？' }, { role: 'assistant', content: '旧的随口猜测日期' }]);
  assert.equal(command.event, '曼联下一场比赛');
  const next = parseEventReminder('提前十分钟提醒我', [{ role: 'user', content: '在曼联下一场比赛前半小时提醒我' }]);
  assert.equal(next.event, '曼联下一场比赛'); assert.equal(next.offsetMs, 600000);
});
test('spoken lead-time follow-up finds the adjacent matchup and never carries over an unverified clock', () => {
  const prior = [{ role: 'user', content: '就看刚才说的那场球吧。' },
    { role: 'assistant', content: '这档只有一场：01:30，诺丁汉森林主场对曼城。' }];
  const text = '你提前5分钟跟我说一下。';
  const expected = { action: 'event-lookup', event: '诺丁汉森林对曼城的比赛', offsetMs: 300000, title: '', noSearch: false };
  assert.deepEqual(parseEventReminder(text, prior), expected);
  assert.deepEqual(parseEventReminder(text, [...prior, { role: 'user', content: text },
    { role: 'assistant', content: '我没有定时提醒的权限。' }]), expected);
  assert.equal(parseEventReminder('曼联下一场比赛前5分钟跟我说一声').offsetMs, 300000);
  assert.equal(parseReminderCommand('十分钟后跟我说一声，去喝水', NOW).dueAt, NOW + 600000);
  assert.equal(parseReminderCommand('跟我说一下现在几点', NOW), null);
  assert.equal(parseReminderCommand('今天跟我说一下目前进度', NOW), null);
  assert.equal(parseEventReminder('如果提前5分钟跟我说一声', prior), null);
  assert.equal(parseEventReminder('别提前5分钟跟我说一声', prior), null);
  assert.equal(parseReminderCommand('明天18:30提前5分钟跟我说一声去喝水', NOW).action, 'invalid');
});
test('an ambiguous colloquial reminder asks for the subject and preserves five minutes through confirmation', async () => {
  const t = setup();
  try {
    const command = parseEventReminder('你提前5分钟跟我说一下', [{ role: 'user', content: '想看球' },
      { role: 'assistant', content: '甲队主场对乙队。丙队客场对丁队。' }]);
    assert.equal(command.action, 'event-clarify');
    assert.match((await t.flow.handle(command)).text, /哪场比赛/u);
    assert.equal(t.calls, 0);
    assert.match((await t.flow.handle(t.flow.route('确认'))).text, /哪场比赛/u);
    const proposed = await t.flow.handle(t.flow.route('就是曼联下一场比赛'));
    assert.equal(t.calls, 1);
    assert.match(proposed.text, /提前5分钟/u);
    assert.equal(t.store.list().length, 0);
    proposed.onDelivered(proposed.text);
    const updated = await t.flow.handle(t.flow.route('你提前5分钟跟我说一声。'));
    assert.match(updated.text, /提前5分钟/u);
    assert.equal(t.calls, 1);
    updated.onDelivered(updated.text);
    const confirmed = await t.flow.handle(t.flow.route('确认'));
    assert.equal(confirmed.created.due_at, START - 300000);
    assert.equal(t.store.list().length, 1);
  } finally { t.store.close(); }
});
test('ordinary local times stay local; narrative, quoted, private and negated examples do not trigger lookup', () => {
  for (const text of ['明天18:30提醒我点外卖', '十分钟后提醒我喝水', '不要在曼联下一场比赛前半小时提醒我', '比如在曼联下一场比赛前半小时提醒我', '我之前让你在曼联下一场比赛前半小时提醒我', '我的比赛前半小时提醒我']) assert.equal(parseEventReminder(text), null, text);
  assert.equal(parseReminderCommand('明天18:30提醒我点外卖', NOW).action, 'create');
});
test('source-backed time is converted across timezone/day; missing timezone and fabricated quote are rejected', () => {
  const value = validateEventTime(found().data, sources, request, NOW);
  assert.equal(value.eventAt, START); assert.equal(value.dueAt, START - 1800000);
  for (const extra of [{ zoneQuote: '北京时间' }, { dateQuote: '9 November 2026' }, { timeQuote: '14:00' }, { startAt: '2026-11-08T14:00:00Z' }, { startAt: '2026-11-08T13:00:00' }, { timeZone: 'Asia/Shanghai' }, { timeZone: 'Europe/London', zoneQuote: 'BST' }]) assert.equal(validateEventTime({ status: 'found', candidates: [{ ...candidate, ...extra }] }, sources, request, NOW), null);
  assert(Number.isNaN(parseInstant('2026-02-30T13:00:00Z')));
});
test('conflicting reliable candidates and already-passed reminder time cannot become a draft', () => {
  const second = { ...sources[0], summary: '9 November 2026, 13:00 GMT.' };
  assert.equal(validateEventTime({ status: 'found', candidates: [candidate, { ...candidate, sourceIndex: 1, startAt: '2026-11-09T13:00:00Z', dateQuote: '9 November 2026' }] }, [...sources, second], request, NOW), null);
  assert.equal(validateEventTime(found().data, sources, request, START - 1000), null);
});
test('query proposes exact local event/reminder times with a source, creates only after fully displayed confirmation', async () => {
  const t = setup(); try {
    const offered = await t.flow.handle(request); assert.equal(t.calls, 1); assert.equal(t.store.list().length, 0);
    assert.match(offered.text, /北京时间.*21:00/u); assert.match(offered.text, /20:30/u); assert.equal(offered.sources[0].url, sources[0].url);
    const early = await t.flow.handle(t.flow.route('可以')); assert.equal(t.store.list().length, 0);
    early.onDelivered(early.text);
    const answer = await t.flow.handle(t.flow.route('好，按这个时间'));
    assert(answer.created); assert.equal(t.store.list().length, 1); assert.equal(t.store.list()[0].due_at, START - 1800000);
    await t.flow.handle(t.flow.route('确认')); assert.equal(t.store.list().length, 1); assert.equal(t.calls, 1);
    assert.equal(JSON.parse(t.store.list()[0].event_json).source.url, sources[0].url);
  } finally { t.store.close(); }
});
test('lead-time edits are local and re-proposed, modifying a confirmed reminder keeps its original id', async () => {
  const t = setup(); try {
    let answer = await t.flow.handle(request); answer.onDelivered(answer.text);
    answer = await t.flow.handle(t.flow.route('改成提前一小时吧')); assert.equal(t.calls, 1); assert.equal(t.store.list().length, 0);
    answer.onDelivered(answer.text); answer = await t.flow.handle(t.flow.route('可以'));
    const id = answer.created.id; assert.equal(t.store.get(id).due_at, START - 3600000);
    answer = await t.flow.handle(t.flow.route('提前20分钟吧')); answer.onDelivered(answer.text);
    answer = await t.flow.handle(t.flow.route('确认')); assert.equal(answer.created.id, id); assert.equal(t.store.list().length, 1); assert.equal(t.store.get(id).due_at, START - 1200000);
  } finally { t.store.close(); }
});
test('negations, questions and unrelated acknowledgements never create a reminder; cancellation works before and after save', async () => {
  const t = setup(); try {
    let answer = await t.flow.handle(request); answer.onDelivered(answer.text);
    assert.equal(t.flow.route('可以吗？'), null); assert.equal(t.flow.route('好'), null); assert.equal(t.store.list().length, 0);
    answer = await t.flow.handle(request); answer.onDelivered(answer.text);
    await t.flow.handle(t.flow.route('不用了')); assert.equal(t.store.list().length, 0);
    answer = await t.flow.handle(request); answer.onDelivered(answer.text); await t.flow.handle(t.flow.route('确认'));
    await t.flow.handle(t.flow.route('取消吧')); assert.equal(t.store.list().length, 0); assert.equal(t.store.list('cancelled').length, 1);
  } finally { t.store.close(); }
});
test('expired confirmations recheck and propose again; changing team refines the search instead of saving', async () => {
  const t = setup(); try {
    let answer = await t.flow.handle(request); answer.onDelivered(answer.text); t.time = NOW + 16 * 60000;
    answer = await t.flow.handle(t.flow.route('确认')); assert.equal(t.calls, 2); assert.equal(t.store.list().length, 0); answer.onDelivered(answer.text);
    const refined = t.flow.route('我说的是女足'); assert.equal(refined.action, 'event-refine'); assert.match(refined.event, /女足/u);
  } finally { t.store.close(); }
});
test('explicit no-search and cancelled network work never leave a confirmable draft', async () => {
  const t = setup(); try {
    await t.flow.handle({ ...request, noSearch: true }); assert.equal(t.calls, 0); assert.equal(t.store.eventDraft(), null);
    const controller = new AbortController(); const other = createEventReminderFlow({ store: t.store, now: () => NOW, resolve: async () => { controller.abort(); return found(); } });
    await assert.rejects(other.handle(request, { signal: controller.signal }), /abort/i); assert.equal(t.store.eventDraft(), null);
  } finally { t.store.close(); }
});
test('confirmed event reminders use the ordinary due-time scheduler, and leases/edits guard replacement', async () => {
  const t = setup(); try {
    let answer = await t.flow.handle(request); answer.onDelivered(answer.text); answer = await t.flow.handle(t.flow.route('确认'));
    const item = answer.created;
    answer = await t.flow.handle(t.flow.route('提前一小时')); answer.onDelivered(answer.text);
    t.store.save({ id: item.id, expectedAt: item.updated_at, title: item.title, dueAt: START - 500000, repeat: 'once' }, NOW + 1);
    await assert.rejects(t.flow.handle(t.flow.route('确认')), /变动/u); assert.equal(t.store.list().length, 1);
    const delivered = []; const scheduler = createReminderScheduler({ store: t.store, deliver: async v => delivered.push(v.id), changed() {}, log() {}, now: () => START });
    await scheduler.tick(); assert.deepEqual(delivered, [item.id]); assert.equal(t.store.list().length, 0);
  } finally { t.store.close(); }
});
test('resolver uses exactly one content search and one bounded structured extraction, none for disabled web', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    const body = JSON.parse(options.body); calls.push({ url, body });
    return { ok: true, json: async () => url.endsWith('/tools/search') ? { results: sources } : { output_text: JSON.stringify(found().data) } };
  };
  const result = await chat.resolveEventTime({ vendor: 'deepseek', webSearch: true }, 'fake', request, fetcher, { now: NOW, timeZone: 'Asia/Shanghai' });
  assert.equal(calls.length, 2); assert.equal(calls[0].body.need_content, true); assert.equal(calls[1].body.max_output_tokens, 900); assert.equal(calls[1].body.tools, undefined);
  assert(validateEventTime(result.data, result.sources, request, NOW));
  await assert.rejects(chat.resolveEventTime({ vendor: 'deepseek', webSearch: false }, 'fake', request, fetcher), /开启/u); assert.equal(calls.length, 2);
});
test('an invalid extra candidate is discarded without discarding the correctly sourced candidate', () => {
  const result = validateEventTime({ status: 'found', candidates: [candidate, { ...candidate, dateQuote: 'a date copied only from URL' }] }, sources, request, NOW);
  assert.equal(result.eventAt, START);
});
test('an explicit new team/lead-time request replaces the pending topic rather than being treated as a qualifier', async () => {
  const t = setup(); try {
    const answer = await t.flow.handle(request); answer.onDelivered(answer.text);
    assert.equal(t.flow.route('曼联男足下一场比赛前一小时提醒我'), null);
    assert.equal(t.store.eventDraft(), null);
    assert.equal(parseEventReminder('曼联男足下一场比赛前一小时提醒我').offsetMs, 3600000);
  } finally { t.store.close(); }
});
test('legacy schedules survive additive migration; pending confirmation survives reopening and is atomic across handles', () => {
  const root = path.resolve(__dirname), dir = fs.mkdtempSync(path.join(root, '.tmp-event-reminder-unit-')), file = path.join(dir, 'schedule.sqlite');
  let a, b;
  try {
    const { DatabaseSync } = require('node:sqlite'); const old = new DatabaseSync(file);
    old.exec("CREATE TABLE reminders(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,due_at INTEGER NOT NULL,repeat TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,delivered_at INTEGER,lease_until INTEGER NOT NULL DEFAULT 0,last_error TEXT NOT NULL DEFAULT '')");
    old.prepare("INSERT INTO reminders(title,due_at,repeat,created_at,updated_at) VALUES(?,?,'once',?,?)").run('旧提醒', START, NOW, NOW); old.close();
    a = openSchedule(file); assert.equal(a.list()[0].title, '旧提醒'); assert.equal(a.list()[0].event_json, '');
    const draft = a.saveEventDraft(request, validateEventTime(found().data, sources, request, NOW), NOW); a.offerEventDraft(draft.id, NOW); a.close(); a = null;
    a = openSchedule(file); b = openSchedule(file); assert.equal(a.eventDraft().offered_at, NOW);
    const one = a.confirmEventDraft(draft.id, NOW), two = b.confirmEventDraft(draft.id, NOW); assert.equal(one.id, two.id); assert.equal(a.list().length, 2);
  } finally {
    a?.close(); b?.close(); assert.equal(path.dirname(dir), root); assert(path.basename(dir).startsWith('.tmp-event-reminder-unit-')); fs.rmSync(dir, { recursive: true });
  }
});
test('failed evidence keeps an uncreated request for an official-link clarification, never for blind confirmation', async () => {
  const store = openSchedule(':memory:'); let calls = 0, last;
  const flow = createEventReminderFlow({ store, now: () => NOW, timeZone: 'Asia/Shanghai', resolve: async request => { calls++; last = request; return request.sourceUrl ? found() : { sources: [], data: { status: 'uncertain', candidates: [] } }; } });
  try {
    await flow.handle(request); assert(store.eventDraft().payload.unresolved);
    await flow.handle(flow.route('可以')); assert.equal(calls, 1); assert.equal(store.list().length, 0);
    const answer = await flow.handle(flow.route('https://example.org/official-fixture'));
    assert.equal(last.sourceUrl, 'https://example.org/official-fixture'); assert.equal(calls, 2); assert.equal(store.list().length, 0);
    answer.onDelivered(answer.text); await flow.handle(flow.route('好的，设吧')); assert.equal(store.list().length, 1);
  } finally { store.close(); }
});
test('a public official URL uses fetch plus extraction, while local/private links are never sent to the provider', async () => {
  const calls = [];
  const fetcher = async (url, options) => { calls.push(url); return { ok: true, json: async () => url.endsWith('/fetch') ? { title: sources[0].title, content: sources[0].summary } : { output_text: JSON.stringify(found().data) } }; };
  const result = await chat.resolveEventTime({ vendor: 'deepseek', webSearch: true }, 'fake', { ...request, sourceUrl: sources[0].url }, fetcher, { now: NOW, timeZone: 'Asia/Shanghai' });
  assert(validateEventTime(result.data, result.sources, request, NOW)); assert.equal(calls.length, 2); assert(calls[0].endsWith('/fetch'));
  for (const url of ['http://localhost/fixture','http://172.16.0.1/fixture','http://[::1]/fixture','http://intranet/fixture']) await assert.rejects(chat.resolveEventTime({ vendor: 'deepseek', webSearch: true }, 'fake', { ...request, sourceUrl: url }, fetcher), /公开/u);
  assert.equal(calls.length, 2);
});
test('an explicit old year cannot be erased from a quote to make a past match look upcoming', () => {
  assert.equal(validateEventTime({ status: 'found', candidates: [{ ...candidate, dateQuote: '11月8日' }] }, [{ ...sources[0], summary: '2025年11月8日 13:00 GMT' }], request, NOW), null);
});
test('midnight conversion displays both the event and lead-time dates in the user timezone', () => {
  const text = proposalText({ eventName: '测试比赛', eventAt: Date.parse('2026-11-08T16:30:00Z'), dueAt: Date.parse('2026-11-08T16:00:00Z'), offsetMs: 1800000, title: '看比赛' }, 'Asia/Shanghai');
  assert.match(text, /11月9日/u); assert.match(text, /00:30/u); assert.match(text, /00:00/u);
});
test('local lead-time edits do not extend the evidence freshness window', async () => {
  const t = setup(); try {
    let answer = await t.flow.handle(request); answer.onDelivered(answer.text);
    const originalExpiry = t.store.eventDraft().expires_at;
    t.time = NOW + 14 * 60000; answer = await t.flow.handle(t.flow.route('提前一小时'));
    assert.equal(t.store.eventDraft().expires_at, originalExpiry); answer.onDelivered(answer.text);
    t.time = NOW + 16 * 60000; answer = await t.flow.handle(t.flow.route('确认'));
    assert.equal(t.calls, 2); assert.equal(t.store.list().length, 0); assert.equal(t.store.eventDraft().payload.offsetMs, 3600000);
  } finally { t.store.close(); }
});

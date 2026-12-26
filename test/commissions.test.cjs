'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openCommissions, REPORT_WINDOW } = require('../src/commissions');
const { outputBlock, isBackgroundReply } = require('../src/companion-output');
const { parseCommission, handleCommission, continueCommission } = require('../src/commission-commands');
const { routeCapability, executeCapability } = require('../src/chat-capabilities');

const BEFORE_MIDNIGHT = Date.parse('2026-11-10T23:59:58+08:00');
function harness(t, file = ':memory:') {
  let at = BEFORE_MIDNIGHT;
  let store = openCommissions(file, { now: () => at });
  t.after(() => store.close());
  return {
    get store() { return store; },
    restart() { store.close(); store = openCommissions(file, { now: () => at }); },
    advance(ms) { at += ms; },
    follow(requestKey, followAt = at + 2000, deadlineAt = null) {
      return store.create({ requestKey, kind: 'followup', target: '收好桌上的便签', followAt, deadlineAt });
    },
    dsh(requestKey, turn = null) {
      return store.create({ requestKey, kind: 'dsh', target: '整理临时分支', sessionId: 'session-a', turn,
        startAfter: turn === null ? 9 : null, deadlineAt: at + 60_000 });
    },
    event(type, seq, turn, extra = {}) { return { type, seq, turn, sessionId: 'session-a', at, ...extra }; },
  };
}
const change = (db, row, action, fields) => db.change(row.id, row.revision, action, fields);

test('the common gate gives user activity and reminders priority without changing reminder speech admission', () => {
  const open = { stage: true };
  assert.equal(outputBlock('commission', open), null);
  for (const [flag, reason] of Object.entries({
    turn: 'conversation', audio: 'conversation', reminder: 'reminder', call: 'user-activity',
    composing: 'user-activity', drag: 'user-activity', foreground: 'user-activity', afterglow: 'afterglow',
    locked: 'quiet', suspended: 'quiet', quiet: 'quiet', watching: 'screen-watch',
  })) assert.equal(outputBlock('commission', { ...open, [flag]: true }), reason);
  assert.equal(outputBlock('commission', { ...open, stage: false }), 'stage-unavailable');
  assert.equal(outputBlock('reminder', { stage: false, call: true, locked: true }), null);
  assert.equal(outputBlock('reminder', { turn: true }), 'conversation');
  assert.equal(outputBlock('dsh', { ...open, reminder: true }), 'reminder');
  assert.equal(outputBlock('dsh', { ...open, watching: true }), null);
  assert.equal(outputBlock('screen-auto', { ...open, locked: true }), 'quiet');
  assert.equal(outputBlock('proactive', { composing: true }), 'user-activity');
  assert(isBackgroundReply('commission') && isBackgroundReply('dsh') && isBackgroundReply('touch') && !isBackgroundReply('reminder'));
});

test('local follow-up crosses midnight once, requires confirmation, and does not complete the task by speaking', t => {
  const h = harness(t), db = h.store;
  const draft = h.follow('midnight');
  assert.equal(draft.state, 'pending');
  assert.equal(h.follow('midnight').id, draft.id);
  h.advance(2000);
  assert.equal(db.claim(), null);
  const confirmed = change(db, draft, 'confirm');
  assert.equal(change(db, draft, 'confirm'), null);
  const report = db.claim();
  assert.equal(report.event_key, 'followup:' + Date.parse('2026-11-11T00:00:00+08:00'));
  assert.equal(report.allow_voice, 0);
  assert.equal(db.claim(), null);
  assert.equal(db.receipts(confirmed.id)[0].delivery, 'claimed');
  assert(db.shown(report.id));
  assert(!db.shown(report.id));
  assert.equal(db.get(confirmed.id).state, 'following');
  const paused = change(db, confirmed, 'pause');
  const resumed = change(db, paused, 'resume');
  assert.equal(db.claim(), null);
  assert.equal(change(db, resumed, 'complete').state, 'completed');
  assert(!db.playable(report.id));
});

test('rescheduling and cancellation fence queued or claimed output; expiry is independent of follow-up time', t => {
  const h = harness(t), db = h.store;
  const first = change(db, h.follow('reschedule', BEFORE_MIDNIGHT + 2000, BEFORE_MIDNIGHT + 10_000), 'confirm');
  h.advance(2000);
  const old = db.claim();
  const edited = change(db, first, 'reschedule', { followAt: BEFORE_MIDNIGHT + 5000 });
  assert.equal(edited.id, first.id);
  assert(!db.shown(old.id));
  assert(!db.playable(old.id));
  assert.equal(change(db, first, 'cancel'), null);
  assert.equal(db.claim(), null);
  h.advance(3000);
  assert.equal(db.claim(() => false), null); // Queued while locked.
  assert.equal(db.receipts(first.id).at(-1).delivery, 'waiting');
  assert.equal(change(db, edited, 'cancel').state, 'cancelled');
  assert.equal(db.claim(), null);
  const stale = change(db, h.follow('late'), 'confirm');
  const expires = change(db, h.follow('expires', BEFORE_MIDNIGHT + 6000, BEFORE_MIDNIGHT + 7000), 'confirm');
  h.advance(REPORT_WINDOW + 2000);
  assert.equal(db.claim(), null);
  assert.equal(db.receipts(stale.id)[0].reason, 'expired');
  assert.equal(db.get(expires.id).state, 'expired');
});

test('DSH replay is scoped by session, sequence, revision and turn, and does not invent a result', t => {
  const h = harness(t), db = h.store;
  const item = change(db, h.dsh('next-turn'), 'confirm');
  const apply = (type, seq, turn, extra, rev = item.revision) => db.observe(item.id, rev, h.event(type, seq, turn, extra));
  assert.equal(apply('turn/end', 9, 3), null);
  assert.equal(apply('turn/start', 10, 4, { at: BEFORE_MIDNIGHT - 1 }), null);
  assert.equal(apply('turn/start', 10, 4, { sessionId: 'session-b' }), null);
  assert.equal(apply('turn/start', 10, 4).turn_key, '4');
  assert.equal(apply('turn/start', 10, 4), null);
  assert.equal(apply('turn/start', 11, 5), null);
  assert.equal(apply('turn/end', 12, 5), null);
  assert.equal(apply('turn/end', 12, 4).result, 'ended');
  assert.equal(apply('turn/end', 12, 4), null);
  const report = db.claim();
  assert.match(report.text, /结果还没确认/);
  const done = db.get(item.id);
  assert.equal(change(db, done, 'dismiss').state, 'completed');
  assert(!db.shown(report.id));
  assert.equal(db.claim(), null);
});

test('source loss pauses the original binding; cancellation rejects a late event', t => {
  const h = harness(t), db = h.store;
  const item = change(db, h.dsh('bound', 17), 'confirm');
  const lost = db.observe(item.id, item.revision, h.event('source-lost'));
  assert.equal(lost.state, 'paused');
  assert.equal(lost.reason, 'source-lost');
  assert.equal(db.observe(item.id, item.revision, h.event('turn/end', 60, 17)), null);
  assert.equal(db.claim(), null);
  const resumed = change(db, lost, 'resume');
  assert.equal(resumed.turn_key, '17');
  assert.equal(change(db, resumed, 'cancel').state, 'cancelled');
  assert.equal(db.observe(item.id, resumed.revision, h.event('turn/end', 60, 17)), null);
  assert.deepEqual(db.receipts(item.id), []);
  const another = change(db, h.dsh('recover', 21), 'confirm');
  const anotherPaused = db.observe(another.id, another.revision, h.event('source-lost'));
  const restored = change(db, anotherPaused, 'resume');
  assert.equal(db.observe(another.id, restored.revision, h.event('turn/end', 71, 22)), null);
  assert.equal(db.observe(another.id, restored.revision, h.event('turn/end', 72, 21)).result, 'ended');
});

test('restart preserves waiting and displayed events and does not replay a claim without an acknowledgment', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-commissions-'));
  const file = path.join(dir, 'commissions.sqlite');
  const h = harness(t, file);
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  const item = change(h.store, h.dsh('crash', 3), 'confirm');
  h.store.observe(item.id, item.revision, h.event('turn/end', 11, 3, { result: 'success' }));
  h.restart();
  const claimed = h.store.claim();
  assert(claimed);
  h.restart();
  assert.equal(h.store.get(item.id).state, 'completed');
  assert.equal(h.store.get(item.id).result, 'success');
  assert.equal(h.store.receipts(item.id)[0].delivery, 'uncertain');
  assert.equal(h.store.claim(), null);
  assert(!h.store.shown(claimed.id));
  const future = change(h.store, h.follow('after-restart'), 'confirm');
  h.advance(2000);
  const delivered = h.store.claim();
  assert(h.store.shown(delivered.id));
  h.restart();
  assert.equal(h.store.receipts(future.id)[0].delivery, 'displayed');
  assert.equal(h.store.claim(), null);
});

test('R3-A database upgrades without losing an existing queued or displayed receipt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-commissions-v1-'));
  const file = path.join(dir, 'commissions.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  let store;
  try {
    const at = BEFORE_MIDNIGHT;
    store = openCommissions(file, { now: () => at });
    const add = requestKey => change(store, store.create({ requestKey, kind: 'followup', target: '旧委托', followAt: at }), 'confirm');
    const displayed = add('v1-displayed');
    assert(store.shown(store.claim().id));
    const pending = add('v1-waiting');
    store.tick();
    store.close(); store = undefined;
    const db = new DatabaseSync(file);
    try { db.exec('ALTER TABLE commission_receipts DROP COLUMN queued_at; DROP INDEX commissions_session; DROP INDEX one_running_focus; PRAGMA user_version=1;'); }
    finally { db.close(); }
    store = openCommissions(file, { now: () => at + 1000 });
    assert.equal(store.receipts(displayed.id)[0].delivery, 'displayed');
    const receipt = store.claim();
    assert.equal(receipt.commission_id, pending.id);
    assert.equal(receipt.queued_at, at);
  } finally {
    store?.close();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});

test('chat follows distinct local clock times and only marks an exact personal task done', t => {
  let at = +new Date(2026, 10, 10, 18);
  const store = openCommissions(':memory:', { now: () => at });
  t.after(() => store.close());
  const services = { store, selected: () => null, now: () => at, allowVoice: false };
  const ask = input => {
    const command = parseCommission(input, store.list());
    return command && handleCommission(command, services);
  };
  assert.equal(ask('今晚九点前把报告写完，八点半问我一次').status, 'applied');
  const [report] = store.list();
  assert.equal(report.follow_at, +new Date(2026, 10, 10, 20, 30));
  assert.equal(report.deadline_at, +new Date(2026, 10, 10, 21));
  assert.equal(ask('报告写完了吗？'), null);
  assert.equal(ask('我没写完报告'), null);
  assert.equal(ask('报告写完了').status, 'applied');
  assert.equal(store.get(report.id).state, 'completed');
  assert.equal(ask('明天00:01问我备份进度').status, 'applied');
  assert.equal(store.list()[0].follow_at, +new Date(2026, 10, 11, 0, 1));
  assert.equal(ask('今晚九点前把材料写完，22:00问我一次').status, 'clarify');
  assert.equal(ask('比如明天18:30问我计划进度'), null);
  assert.equal(ask('跟进最近的赛况'), null);
  at = +new Date(2026, 10, 10, 23, 58);
  assert.equal(ask('后天凌晨一点前把交付文档写完，00:30问我一次').status, 'applied');
  assert.equal(store.list()[0].follow_at, +new Date(2026, 10, 12, 0, 30));
});

test('chat clarifies missing fields, fences same-name targets, and does not run a model', async t => {
  const at = +new Date(2026, 10, 10, 18);
  const store = openCommissions(':memory:', { now: () => at });
  t.after(() => store.close());
  let pending;
  const services = { settings: { commissionsEnabled: false }, now: () => at, signal: new AbortController().signal,
    propose: () => assert.fail('commission requested a model'),
    commissions: { store, selected: () => null, now: () => at, allowVoice: false,
      rememberQuestion: question => { pending = { ...question, expiresAt: at + 1000 }; },
      takeQuestion: () => { const value = pending; pending = null; return value; },
    },
  };
  const ask = async input => {
    const route = routeCapability(input, services);
    assert.equal(route.id, 'commissions');
    return executeCapability(route, services);
  };
  assert.equal((await ask('明天18:30问我报告进度')).status, 'unavailable');
  assert.equal(store.list().length, 0);
  services.settings.commissionsEnabled = true;
  const question = await ask('帮我跟进报告');
  assert.equal(question.status, 'clarify');
  assert.equal(pending, null);
  question.onDelivered();
  assert.equal(continueCommission('明天18:30', pending, at + 1001), null);
  assert.equal((await ask('明天18:30')).status, 'applied');
  assert.equal((await ask('明天19:30问我报告进度')).status, 'applied');
  const duplicate = await ask('取消报告的委托');
  assert.equal(duplicate.status, 'clarify');
  assert.match(duplicate.text, /请告诉我编号/);
  const row = store.list()[0];
  assert.equal((await ask(`把${row.number}号委托改到明天20:30`)).status, 'applied');
  assert.equal(store.get(row.id).follow_at, +new Date(2026, 10, 11, 20, 30));
  assert.equal((await ask(`取消委托${row.number}号`)).status, 'applied');
  assert.equal(store.get(row.id).state, 'cancelled');
});

test('DSH normalization selects only the exact first eligible round and never turns end reason into success', async () => {
  const { isCommissionSource, selectedRound, commissionEvents } = await import('../integ/dsh-commission-events.mjs');
  const row = (type, seq, turn, time = seq) => ({ type, seq, time, data: { turn, reason: 'completed', message: 'private text' } });
  const head = { type: 'session', id: 'A' };
  const events = [head, row('turn/start', 1, 2), row('turn/end', 2, 2), row('turn/start', 3, 3), row('turn/end', 4, 4), row('tool/call', 5, 3)];
  assert(isCommissionSource(events, 'A', 'P'));
  assert(!isCommissionSource(events, 'A', 'A'));
  assert(!isCommissionSource([{ ...head, delegationDepth: 1 }], 'A', 'P'));
  assert(!isCommissionSource([{ ...head, agentPreset: 'bigfish-pet' }], 'A', 'P'));
  assert(!isCommissionSource(events, 'B', 'P'));
  assert.deepEqual(selectedRound(events), { cursor: 5, round: { seq: 3, turn: 3 } });
  const withEnd = [...events, row('turn/end', 6, 3), row('turn/start', 7, 5), row('turn/end', 8, 5)];
  assert.deepEqual(commissionEvents(withEnd, { sessionId: 'A', turn: null, afterSeq: 2, afterAt: 3 }), [
    { type: 'turn/start', seq: 3, at: 3, turn: 3, sessionId: 'A' }, { type: 'turn/end', seq: 6, at: 6, turn: 3, sessionId: 'A' },
  ]);
  assert.equal(commissionEvents(withEnd, { sessionId: 'A', turn: '3', afterSeq: 3 })[0].seq, 6);
});

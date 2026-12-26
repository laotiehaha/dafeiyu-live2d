'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openMemory } = require('../src/memory');
const { timeRange, classify, safeQuote } = require('../src/memory-event-rules');
const { createMemoryAssist } = require('../src/memory-assist');
const { createProactiveService, openProactive } = require('../src/proactive');
const day = new Date(2026, 10, 6, 12).getTime(), DAY = 86400000;
function fixture(file = ':memory:') {
  let at = day, enabled = true;
  const store = openMemory(file, { clock: () => at, eventsEnabled: () => enabled });
  return { store, at: value => { at = value; }, advance: value => { at += value; }, enabled: value => { enabled = value; }, now: () => at,
    record: (text, answer = '嗯，主人。', options) => store.record(text, answer, null, options),
    finish: (events, facts = []) => { const job = store.reserveExtraction(true, 100); assert(job, 'reserved shared extraction'); return store.finishExtraction(job, { events, facts }); },
    close: () => store.close() };
}
const proposal = (id, text, topic, kind = 'event') => ({ id, text, topic, kind });
const unitVector = index => Array.from({ length: 512 }, (_, i) => +(i === index));

test('R4 migration rolls back atomically and retries without forgetting or restoring excluded turns', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'r4-migrate-'));
  const file = path.join(dir,'memory.sqlite');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const old = fixture(file);
  const fact = old.store.saveFact({topic:'饮料',value:'冰美式'});
  old.record('我的饮料是什么','加冰的黑咖啡');
  for (let n=1;n<=12;n++) old.record('沿河散步第'+n+'圈');
  old.record('已排除的话题','不能带回',{command:true});
  old.close();
  const db = new DatabaseSync(file);
  db.exec("DELETE FROM memory_meta WHERE key='context_v4'; DROP TABLE turn_delivery; DROP TABLE turn_recall; DROP TABLE turn_history;" +
    "INSERT INTO turn_facts SELECT id,1 FROM turns; INSERT INTO memory_auto_blocked VALUES('blocked');" +
    "CREATE TRIGGER stop_upgrade BEFORE INSERT ON memory_meta WHEN new.key='context_v4' BEGIN SELECT RAISE(ABORT,'qa-stop'); END;");
  db.close();
  assert.throws(()=>fixture(file),/qa-stop/);
  const check = new DatabaseSync(file);
  assert.equal(check.prepare('SELECT count(*) n FROM turn_facts').get().n,14);
  assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='turn_recall'").get(),undefined);
  check.exec('DROP TRIGGER stop_upgrade'); check.close();
  const retry=fixture(file);
  assert.equal(retry.store.migrationReport.detached,12);
  assert.equal(retry.store.migrationReport.excluded,1);
  assert.match(retry.store.migrationBackup,/pre-round4-v1-1[.]sqlite$/);
  retry.store.forgetFact(fact.id);
  retry.close();
  const again=fixture(file);
  assert.equal(again.store.migrationBackup,null);
  assert.equal(again.store.recent(12).messages.length,24);
  assert(!again.store.recent(12).messages.some(m=>m.content.includes('咖啡')));
  assert.equal(again.store.archive().items.length,14);
  again.close();
  const verify=new DatabaseSync(file,{readOnly:true});
  assert(verify.prepare("SELECT 1 FROM memory_auto_blocked WHERE hash='blocked'").get());
  assert.deepEqual(verify.prepare('pragma foreign_key_check').all(),[]);
  verify.close();
});

test('R4 a discarded, invalidated or forgotten draft cannot be read again',t=>{
  const f=fixture(); t.after(f.close);
  const fact=f.store.saveFact({topic:'饮料',value:'冰美式'});
  const options={delivery:{shown:2,started:2,played:0,resume:0}};
  f.record('选个喝的','好，冰美式。',options);
  assert(f.store.resume('继续',6));
  f.store.forgetFact(fact.id);
  assert.equal(f.store.resume('继续',6),null);
  f.record('继续讲故事','好，去海边。',options);
  f.store.dismissResume();
  assert.equal(f.store.resume('继续',6),null);
  assert.equal(f.store.archive('冰美式').items.length,1);
});

test('R4 direct, contextual, profile and unrelated exposure have different lifetimes', t => {
  const f = fixture(); t.after(f.close);
  const drink = f.store.saveFact({topic:'饮料', value:'冰美式'});
  const name = f.store.saveFact({topic:'称呼', value:'阿川'});
  const say = (q,a) => f.record(q,a,{recalled:f.store.recall(q).ids,history:f.store.recent(6,q)});
  say('我喜欢的饮料是什么','加冰的黑咖啡。');
  say('然后呢','不要奶和糖。');
  say('去爬山','阿川，走吧。');
  for(let i=1;i<=12;i++) say('沿河散步第'+i+'圈','脚步放慢点。');
  f.store.saveFact({...drink,value:'乌龙茶'});
  f.store.forgetFact(name.id);
  assert.deepEqual(f.store.archive().items.filter(row=>!row.context_ok).map(row=>row.question),
    ['去爬山','然后呢','我喜欢的饮料是什么']);
  assert.equal(f.store.recent(6).messages.length,12);
  f.store.startConversation();
  assert.equal(f.store.recent().messages.length,0);
});

test('R4 progress survives reopen, hides unshown text and expires safely', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'r4-'));
  const file = path.join(dir,'memory.sqlite');
  let f = fixture(file); t.after(()=>{f.close();fs.rmSync(dir,{recursive:true,force:true});});
  const id = f.record('讲故事','海风。潮汐。月亮。',{delivery:{shown:3,started:3,played:0,resume:0}});
  assert.equal(f.store.recent().messages.at(-1).content,'海风。');
  f.close(); f=fixture(file);
  assert.equal(f.store.archive().items[0].answer,'海风。潮汐。月亮。');
  assert.equal(f.store.resume('继续',0),null);
  assert.equal(f.store.resume('继续',1).resume,0);
  assert.equal(f.store.resume('换个话题',6),null);
  f.store.progress(id,{shown:6,started:6,played:3,resume:3},'interrupted');
  assert.equal(f.store.resume('接着说',6).resume,3);
  assert.equal(f.store.recent().messages.at(-1).content,'海风。潮汐。');
  f.advance(31*60000);
  assert.equal(f.store.resume('接着说',6),null);
  f.at(day);
  f.record('开个提醒','已完成',{command:true});
  assert.equal(f.store.resume('继续',6),null);
});

test('the profile uses confirmed facts, handles stale edits atomically and forgets cleared fields', t => {
  const f = fixture();
  t.after(f.close);
  f.store.command({ action: 'remember', topic: '昵称', value: '海风' });
  const original = f.store.profile();
  assert.deepEqual(original.values, { name: '海风', preferences: '' });
  assert.match(f.store.recall('你好').preferences, /海风/);
  const updated = f.store.saveProfile({ revision: original.revision, values: { name: '', preferences: '忙的时候少追问' } });
  assert.deepEqual(updated.removed, ['昵称']);
  assert.equal(f.store.getFact('称呼'), undefined);
  assert.equal(f.store.getFact('相处偏好').value, '忙的时候少追问');
  assert.match(f.store.recall('你好').preferences, /忙的时候少追问/);
  assert.throws(() => f.store.saveProfile({ revision: original.revision, values: { name: '海风', preferences: '多追问' } }), /刚有变动/);
  assert.deepEqual(f.store.profile().values, updated.values);
  f.store.command({ action: 'remember', topic: '称呼', value: '阿蓝' });
  assert.equal(f.store.profile().values.name, '阿蓝');
});

test('companionship adapts for this turn or the next half hour without making a durable suggestion', t => {
  const f = fixture();
  t.after(f.close);
  assert.deepEqual(f.store.companionship('我今天有点累').immediate, { tone: 'soft', followups: 'fewer' });
  f.record('我今天有点累', '嗯，我听着呢。', { voice: true });
  assert.deepEqual(f.store.companionship().session, { followups: 'fewer', tone: 'soft' });
  assert.deepEqual(f.store.companionship('这轮语气活泼一点').immediate, { tone: 'lively' });
  assert.equal(f.store.companionship('这轮语气活泼一点').session.tone, undefined);
  f.record('这轮语气活泼一点');
  f.record('详细说说');
  assert.equal(f.store.companionship().session.tone, 'soft');
  assert.equal(f.store.companionship().session.length, undefined);
  f.record('我现在想安静一会儿');
  assert.equal(f.store.companionship().quiet, true);
  f.advance(30 * 60_000 + 1);
  assert.deepEqual(f.store.companionship().session, {});
  assert.equal(f.store.companionship().quiet, false);
  assert.deepEqual(f.store.profile().habits.pending, []);
  f.record('我现在想安静一会儿');
  f.store.startConversation();
  assert.equal(f.store.companionship().quiet, false);
});

test('habits use repeated eligible user feedback across chats, then persist, undo and reset', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-habits-'));
  const file = path.join(folder, 'memory.sqlite');
  let f = fixture(file);
  t.after(() => { f.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const first = '大肥鱼，以后你少追问一点。';
  f.record(first);
  f.record('大肥鱼,以后你少追问一点！', '嗯。', { voice: true });
  f.record('朋友说「以后你少追问一点」');
  f.record('帮我把邮件写短一点', '我更喜欢你说简短一点。');
  f.record('我更喜欢你少问几句', '好。', { command: true });
  assert.deepEqual(f.store.profile().habits.pending, []);
  f.store.startConversation();
  assert.deepEqual(f.store.companionship().active, {});
  f.record('我更喜欢你少问几句', '好。', { voice: true });
  const [candidate] = f.store.profile().habits.pending;
  assert.equal(candidate.value, '少追问');
  assert.deepEqual(candidate.sources.map(row => row.question), ['大肥鱼,以后你少追问一点！', '我更喜欢你少问几句']);
  assert.equal(f.store.changeHabit('adopt', candidate).habits.active[0].value, '少追问');
  f.close();
  f = fixture(file);
  assert.equal(f.store.companionship().active.followups, 'fewer');
  assert.equal(f.store.companionship('这次多问我几句').immediate.followups, 'more');
  assert.equal(f.store.companionship('这次多问我几句').active.followups, undefined);
  f.record('以后你可以多问我几句');
  f.record('我希望你多问一点');
  const [opposite] = f.store.profile().habits.pending;
  const [more] = f.store.changeHabit('adopt', opposite).habits.active;
  const [restored] = f.store.changeHabit('undo', more).habits.active;
  assert.equal(restored.value, '少追问');
  const [reset] = f.store.changeHabit('reset', restored).habits.active;
  assert.equal(f.store.companionship().active.followups, undefined);
  assert.equal(f.store.changeHabit('undo', reset).habits.active[0].value, '少追问');
  assert.deepEqual(f.store.profile().habits.pending, []);
});

test('contradictions, deleted evidence, dismissals and expiry cannot leave stale suggestions', t => {
  const f = fixture();
  t.after(f.close);
  f.record('平时说话温柔一点');
  f.record('我希望你语气活泼点');
  f.record('我朋友希望你说话温柔一点');
  assert.deepEqual(f.store.profile().habits.pending, []);
  f.record('我喜欢你说话轻柔一点');
  assert.deepEqual(f.store.profile().habits.pending, []);
  const source = f.record('以后语气柔和一点吧');
  const [pending] = f.store.profile().habits.pending;
  assert.equal(pending.value, '说话轻柔些');
  f.store.deleteTurn(source);
  assert.throws(() => f.store.changeHabit('adopt', pending), /有变动/);
  f.record('平时说话轻一点');
  f.store.changeHabit('dismiss', f.store.profile().habits.pending[0]);
  assert.deepEqual(f.store.profile().habits.pending, []);
  f.record('我希望你说话轻柔一点');
  assert.deepEqual(f.store.profile().habits.pending, []);
  f.advance(14 * DAY + 1);
  f.record('平时说话轻一点');
  assert.deepEqual(f.store.profile().habits.pending, []);
});

test('conversation handoff supplies short relevant excerpts only from eligible dropped turns', t => {
  const f = fixture();
  t.after(f.close);
  const long = '字'.repeat(900) + '。第二步只测试连接。';
  const source = f.record('帮我比较桌宠的启动方式。', long);
  const resume = f.store.recent(6, '接着说');
  assert.deepEqual(resume.messages, []);
  assert.match(resume.handoff, /启动方式.*第二步只测试连接/);
  assert(Buffer.byteLength(resume.handoff, 'utf8') <= 480);
  assert.equal(f.store.recent(6, '换个话题吧').handoff, undefined);
  assert.equal(f.store.recent(0, '接着说').handoff, undefined);
  f.record('接着说', '目前聊完了第一步。');
  assert.match(f.store.recent(1, '继续').handoff, /启动方式/);
  f.store.deleteTurn(source);
  assert.equal(f.store.recent(1, '继续').handoff, undefined);
  f.record('我有一个密码要改。', long);
  assert.equal(f.store.recent(1, '继续').handoff, undefined);
  f.record('我想讨论通知排班' + '以及各种轮值细节'.repeat(150), '可以先把每周轮值列出来。');
  assert.match(f.store.recent(1, '接着聊我们刚才那个问题').handoff, /通知排班.*….*每周轮值/);
  f.record('关于安装路径的第二个建议。', long);
  f.advance(30 * 60_000);
  assert.equal(f.store.recent(1, '继续').handoff, undefined);
  f.record('我想继续聊新方案。', long);
  f.store.startConversation();
  assert.equal(f.store.recent(6, '继续').handoff, undefined);
});

test('delivered screen comments are searchable assistant-only archives and stay out of recall', () => {
  const f = fixture();
  try {
    f.record('上一轮正常对话');
    const previous = f.store.recent();
    const pending = f.store.assistStatus().queued;
    f.advance(60000);
    const id = f.store.recordScreenComment('看见了提示。');
    f.store.recordScreenComment('看见了提示。还有一行状态。', id);
    const archived = f.store.archive('提示').items;
    assert.equal(archived.length, 1);
    assert.equal(archived[0].id, id);
    assert.equal(archived[0].question, '');
    assert.deepEqual(f.store.current().at(-1), { role: 'assistant', origin: 'screen-auto', content: archived[0].answer });
    assert.deepEqual(f.store.recent(), previous);
    assert.equal(f.store.assistStatus().queued, pending);
    f.store.deleteTurn(id);
    assert.equal(f.store.archive('提示').items.length, 0);
  } finally { f.close(); }
});

test('recent chat limits count whole eligible turns and still obey the context budget', () => {
  const f = fixture();
  try {
    for (let i = 1; i <= 8; i++) f.record(`对话${i}`);
    f.record('只存档的指令', '已完成', { command: true });
    const questions = limit => f.store.recent(limit).messages.filter(message => message.role === 'user').map(message => message.content);
    assert.deepEqual(questions(), ['对话3', '对话4', '对话5', '对话6', '对话7', '对话8']);
    assert.deepEqual(questions(2), ['对话7', '对话8']);
    assert.equal(questions(8).length, 8);
    assert.deepEqual(questions(0), []);
    f.record('长问答', '字'.repeat(800));
    f.record('最后一轮');
    assert.deepEqual(questions(12), ['最后一轮']);
    assert.equal(f.store.recent(12).messages.length, 2);
    f.store.recent(12,'接着说',true);
    assert.deepEqual(f.store.recentUsage(),{limit:12,count:1,budget:1200,truncated:true});
    f.store.recent(0,'继续',true);
    assert.deepEqual(f.store.recentUsage(),{limit:0,count:0,budget:1200,truncated:false});
  } finally { f.close(); }
});

test('old database migration takes a consistent pre-events backup and preserves existing chats/facts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-events-')), file = path.join(dir, 'memory.sqlite');
  let old = new DatabaseSync(file), f;
  try {
    old.exec(`CREATE TABLE conversations(id INTEGER PRIMARY KEY,at TEXT NOT NULL);
      CREATE TABLE turns(id INTEGER PRIMARY KEY AUTOINCREMENT,conversation INTEGER NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL,sources TEXT,at TEXT NOT NULL,voice INTEGER NOT NULL,context_ok INTEGER NOT NULL);
      CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT UNIQUE NOT NULL,topic TEXT NOT NULL,value TEXT NOT NULL,tags TEXT NOT NULL,source TEXT NOT NULL,at TEXT NOT NULL);
      INSERT INTO conversations VALUES(1,'2026-11-05T02:00:00Z');
      INSERT INTO turns VALUES(1,1,'我喜欢抹茶','知道啦',NULL,'2026-11-05T02:00:00Z',0,1);
      INSERT INTO facts VALUES(1,'口味','口味','抹茶','','manual','2026-11-05T02:00:00Z');`);
    old.close(); old = null;
    f = fixture(file); assert(f.store.migrationBackup); assert.equal(f.store.facts().items[0].value, '抹茶');
    assert.equal(f.store.current()[0].content, '我喜欢抹茶');
    const backup = new DatabaseSync(f.store.migrationBackup, { readOnly: true });
    assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(backup.prepare("SELECT name FROM sqlite_master WHERE name='memory_events'").get(), undefined);
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM turns').get().n, 1); backup.close();
    f.close(); f = fixture(file); assert.equal(f.store.migrationBackup, null); assert.equal(f.store.events().items.length, 0);
  } finally { old?.close(); f?.close(); fs.rmSync(dir, { recursive: true }); }
});

test('source validation rejects assistant stories, invented dates, questions, quoted hypotheticals and plan-as-result', () => {
  const f = fixture();
  try {
    const plan = f.record('我明天准备做演示', '主人，我们今天已经做完演示了。');
    const question = f.record('演示完成了吗');
    const fiction = f.record('假设我们今天完成了演示');
    const friend = f.record('我朋友今天完成了演示');
    const actual = f.record('今天我们一起改完了脚本');
    assert.equal(f.finish([
      proposal(plan, '主人，我们今天已经做完演示了', '演示'), proposal(plan, '我明天准备做演示', '演示'),
      proposal(question, '演示完成了吗', '演示'), proposal(fiction, '假设我们今天完成了演示', '演示'),
    ]), 0);
    f.record('我刚才完成了演示');
    const job = f.store.reserveExtraction(true, 100);
    assert.equal(f.store.finishExtraction(job, { facts: [], events: [proposal(friend, '我朋友今天完成了演示', '演示'), proposal(actual, '今天我们一起改完了脚本', '脚本')] }), 0, 'cannot cite outside current batch');
    const id = f.record('今天我们一起改完了脚本');
    assert.equal(f.finish([proposal(id, '今天我们一起改完了脚本', '脚本')]), 1);
    const event = f.store.events().items[0]; assert.equal(event.subject, 'shared'); assert.equal(event.authority, 'user-said');
    assert.equal(event.event_at, timeRange('今天', day).from);
  } finally { f.close(); }
});

test('C1 plans remain plans; a committed cancellation wins over a delayed extraction and withdraws followups', () => {
  const f = fixture();
  try {
    const id = f.record('我明天准备做演示');
    f.record('你晚点问我演示准备得怎么样');
    assert.equal(f.store.proactiveCandidates().length, 1);
    const job = f.store.reserveExtraction(true, 100);
    f.record('演示取消了，不要再问了');
    f.store.finishExtraction(job, { facts: [], events: [proposal(id, '我明天准备做演示', '演示', 'plan')] });
    const plans = f.store.events().items.filter(row => row.kind === 'plan'); assert.equal(plans[0].state, 'cancelled');
    assert.equal(f.store.proactiveCandidates().length, 0);
    const info = f.store.eventDetails(plans[0].id); assert(info.sources.some(source => source.quote.includes('取消')));
    assert(info.audit.some(row => row.action === 'cancelled'));
  } finally { f.close(); }
});

test('a plan becomes completed only after a new explicit user result, with distinct source dates', () => {
  const f = fixture();
  try {
    const id = f.record('我明天准备做演示'); f.finish([proposal(id, '我明天准备做演示', '演示', 'plan')]);
    assert.equal(f.store.events().items[0].state, 'planned');
    f.advance(DAY); f.record('今天我完成了演示');
    const event = f.store.events().items[0]; assert.equal(event.state, 'completed');
    assert.equal(f.store.eventDetails(event.id).sources.length, 2);
  } finally { f.close(); }
});

test('weekdays, current topic, cancellation and forgetting use the latest source-backed plan', () => {
  const f = fixture();
  try {
    const monday = +new Date(2026, 10, 9, 12);
    f.at(monday);
    const old = '我计划周五做演示', id = f.record(old);
    const other = '我打算周五去展会', otherId = f.record(other);
    f.finish([proposal(id, old, '演示', 'plan'), proposal(otherId, other, '展会', 'plan')]);
    const oldRecall = f.store.recall('演示的计划是什么？');
    const oldTurn = f.record('演示的计划是什么？', '周五做演示。', { recalledEvents: oldRecall.eventRefs });
    assert.equal(f.store.archiveReferences(oldTurn)[0].version, 1);
    assert.equal(f.store.routeEvent('买菜改到周日'), null, 'an unrelated subject cannot move the focused plan');
    assert.equal(f.store.routeEvent('周五改到周日',0).action,undefined,'zero history must clarify the unnamed plan');
    assert.deepEqual(f.store.recall('上次那个',undefined,0).eventRefs,[]);
    const change = f.store.routeEvent('周五改到周日');
    assert.equal(change.action, 'reschedule');
    assert.equal(change.event.topic, '演示');
    const saved = f.store.recordEventAction(change, '周五改到周日', false);
    assert.match(saved.answer, /11月15日/u);
    const event = f.store.eventDetails(change.event.id);
    assert.equal(event.event_at, +new Date(2026, 10, 15));
    assert.equal(event.version, 2);
    assert.equal(f.store.eventDetails(f.store.events().items.find(row => row.topic === '展会').id).version, 1);
    assert.equal(f.store.recall('周五演示的计划').eventRefs.length, 0);
    assert.deepEqual(f.store.archiveReferences(oldTurn), []);
    const recall = f.store.recall('上次那个');
    assert.deepEqual(recall.eventRefs, [{ id: event.id, version: 2 }]);
    const reply = f.record('上次那个', '计划改到周日了。', { recalledEvents: recall.eventRefs });
    assert.deepEqual(f.store.archiveReferences(reply)[0].sources.map(row => row.quote), ['周五改到周日']);
    const cancel = f.store.routeEvent('后来没去');
    assert.equal(cancel.action, 'cancel');
    f.store.recordEventAction(cancel, '后来没去', false);
    assert.equal(f.store.eventDetails(event.id).state, 'cancelled');
    assert.match(f.store.routeEvent('上次那个').answer, /演示.*已经取消/u);
    assert.deepEqual(f.store.recall('上次那个').eventRefs, []);
    assert(!f.store.recall('记得演示吗', unitVector(0)).eventContext.includes('演示'));
    assert.deepEqual(f.store.archiveReferences(reply), []);
    const forget = f.store.routeEvent('这件事忘掉');
    assert.equal(forget.event.id, event.id);
    f.store.recordEventAction(forget, '这件事忘掉', false);
    assert.throws(() => f.store.eventDetails(event.id), /不存在/u);
    assert.match(f.store.routeEvent('上次那个').answer, /哪件事/u);
    assert.equal(f.store.archive(old).items.length, 1);
  } finally { f.close(); }
});

test('a reference shared by two plans is clarified and a new conversation has no inherited topic', () => {
  const f = fixture();
  try {
    const texts = ['我准备周五做演示', '我准备周五去展会'];
    f.finish(texts.map((text, i) => proposal(f.record(text), text, ['演示', '展会'][i], 'plan')));
    f.record('演示和展会都是这一周的事');
    for (const input of ['上次那个', '后来没去', '周五改到周日', '这件事忘掉']) {
      const result = f.store.routeEvent(input);
      assert.match(result.answer, /演示|展会/u);
      assert.equal(result.action, undefined);
    }
    assert(f.store.events().items.every(row => row.state === 'planned' && row.version === 1));
    f.store.startConversation();
    assert.match(f.store.routeEvent('上次那个').answer, /哪件事/u);
    f.enabled(false);
    assert.equal(f.store.routeEvent('这件事忘掉'), null);
    assert.equal(f.store.events().items.length, 2);
  } finally { f.close(); }
});

test('C2 corrections clear stale vectors/context; old batches and old source quotes cannot restore the old value', () => {
  const f = fixture();
  try {
    const id = f.record('昨天我完成了演示'); f.finish([proposal(id, '昨天我完成了演示', '演示')]);
    const event = f.store.events().items[0], pending = f.store.pendingVectors(); f.store.saveVectors(pending, pending.map(() => unitVector(0)));
    const recalled = f.store.recall('记得演示吗'); f.record('说说演示', '昨天完成的演示真不错', { recalledEvents: recalled.eventRefs });
    const batch = f.store.reserveExtraction(true, 100);
    f.store.editEvent({ id: event.id, version: event.version, topic: '演示', value: '演示是今天做完的', state: 'occurred', eventAt: timeRange('今天', day).from });
    assert.equal(f.store.hasVectors(), false); f.store.saveVectors(pending, pending.map(() => unitVector(0))); assert.equal(f.store.hasVectors(), false);
    assert.equal(f.store.finishExtraction(batch, { facts: [], events: [proposal(id, '昨天我完成了演示', '演示')] }), 0);
    assert(!f.store.recent().messages.some(row => row.content.includes('昨天完成的演示')));
    assert(f.store.recall('今天做了什么').eventContext.includes('今天做完'));
    assert.equal(f.store.recall('昨天做了什么').eventRefs.length, 0);
    assert.throws(() => f.store.editEvent({ id: event.id, version: event.version, topic: '演示', value: '旧编辑', state: 'occurred', eventAt: null }), /已变动/);
  } finally { f.close(); }
});

test('C2 forgetting survives reopening, source deletion removes all derived summaries and facts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-events-')), file = path.join(dir, 'memory.sqlite'); let f = fixture(file);
  try {
    const stable = f.record('我喜欢抹茶');
    const a = f.record('今天我完成了演示'), b = f.record('今天我提交了演示');
    f.finish([proposal(a, '今天我完成了演示', '演示'), { kind: 'summary', topic: '演示', sources: [{ id: b, quote: '今天我提交了演示' }, { id: a, quote: '今天我完成了演示' }] }],
      [{ id: stable, topic: '口味', value: '我喜欢抹茶' }]);
    f.store.deleteTurn(stable); assert.equal(f.store.facts().items.length, 0);
    const event = f.store.events().items.find(row => row.kind === 'event'); f.store.forgetEvent(event.id);
    // Other summaries sharing the forgotten source must be retired as well.
    assert.equal(f.store.events().items.length, 0);
    f.store.deleteTurn(a); assert.equal(f.store.events().items.length, 0);
    f.close(); f = fixture(file); assert.equal(f.store.events().items.length, 0); assert.equal(f.store.recall('今天演示').eventRefs.length, 0);
    const fresh = f.record('今天我完成了演示'); assert.equal(f.finish([proposal(fresh, '今天我完成了演示', '演示')]), 1, 'new explicit source is a new memory');
  } finally { f.close(); fs.rmSync(dir, { recursive: true }); }
});

test('C3 explicit dates filter first, unknown event times never masquerade as recording dates or preferences', () => {
  const f = fixture();
  try {
    f.store.saveFact({ topic: '口味', value: '抹茶' });
    const a = f.record('昨天我完成了演示'), b = f.record('我写完了脚本');
    f.finish([proposal(a, '昨天我完成了演示', '演示'), proposal(b, '我写完了脚本', '脚本')]);
    assert.equal(f.store.events().items.find(row => row.topic === '脚本').event_at, null);
    const known = f.store.recall('昨天我做了什么'); assert.equal(known.eventRefs.length, 1); assert(known.eventContext.includes('演示'));
    for (const query of ['2026-11-01我做了什么', '2026-02-30做了什么', '今天我做了什么']) {
      const result = f.store.recall(query); assert.equal(result.eventRefs.length, 0); assert.equal(result.context, '');
    }
    assert(timeRange('上周', day).to <= timeRange('今天', day).to);
    assert.equal(timeRange('去年12月31日', day).from, +new Date(2025, 11, 31));
  } finally { f.close(); }
});

test('hybrid event retrieval uses the existing local vectors, caps combined prompt and cools only unsolicited mentions', () => {
  const f = fixture();
  try {
    const id = f.record('今天我完成了演示'); f.finish([proposal(id, '今天我完成了演示', '演示')]);
    const pending = f.store.pendingVectors(); assert.equal(pending[0].entity, 'event'); f.store.saveVectors(pending, [unitVector(0)]);
    const recalled = f.store.recall('准备给同事做个汇报', unitVector(0)); assert.equal(recalled.eventRefs.length, 1);
    assert(Math.ceil(Buffer.byteLength(recalled.context + recalled.eventContext, 'utf8') / 2) <= 480);
    f.store.mentionEvents(recalled.eventRefs, '演示终于搞定啦');
    assert.equal(f.store.recall('演示').eventRefs.length, 0); assert.equal(f.store.recall('你记得演示吗').eventRefs.length, 1);
    f.enabled(false); assert.equal(f.store.recall('今天演示').eventRefs.length, 0);
    assert.equal(f.store.proactiveCandidates().length, 0);
  } finally { f.close(); }
});

test('C4 facts, events and summaries share one budget; retries are idempotent and failed transactions leave no half records', () => {
  const f = fixture();
  try {
    const a = f.record('我喜欢抹茶'), b = f.record('今天我完成了演示');
    const job = f.store.reserveExtraction(true, 1); assert(job); assert.equal(f.store.reserveExtraction(true, 100), null, 'one active job');
    const poison = {}; Object.defineProperty(poison, 'kind', { get() { throw Error('injected transaction failure'); } });
    assert.throws(() => f.store.finishExtraction(job, { facts: [{ id: a, topic: '口味', value: '我喜欢抹茶' }], events: [proposal(b, '今天我完成了演示', '演示'), poison] }), /injected/);
    assert.equal(f.store.facts().items.length, 0); assert.equal(f.store.events().items.length, 0);
    f.store.finishExtraction(job, null); assert.equal(f.store.assistStatus(1).daily, 1); assert.equal(f.store.reserveExtraction(true, 1), null);
    const retry = f.store.reserveExtraction(true, 2); assert(retry);
    assert.equal(f.store.finishExtraction(retry, { facts: [{ id: a, topic: '口味', value: '我喜欢抹茶' }], events: [proposal(b, '今天我完成了演示', '演示')] }), 2);
    assert.equal(f.store.finishExtraction(retry, { facts: [], events: [proposal(b, '今天我完成了演示', '演示')] }), 0);
    assert.equal(f.store.assistStatus(2).daily, 2); f.advance(DAY); assert.equal(f.store.assistStatus(2).daily, 0);
  } finally { f.close(); }
});

test('the real assist calls the combined extractor once, with the existing daily limit and no new maintenance loop', async () => {
  const f = fixture(); let calls = 0;
  const id = f.record('今天我完成了演示');
  const assist = createMemoryAssist({ store: f.store, config: () => ({ memoryDailyLimit: 1, memoryVectors: false, chatConnection: {} }),
    python: () => 'unused', directory: path.join(os.tmpdir(), 'nonexistent-event-encoder'), isBusy: () => false, notify: () => {}, changed: () => {}, log: () => {},
    extract: async (_inputs, _signal, options) => { calls++; assert.equal(options.events, true); return { facts: [], events: [proposal(id, '今天我完成了演示', '演示')] }; } });
  try { assert(await assist.runExtraction(true)); assert.equal(calls, 1); assert.equal(await assist.runExtraction(true), false); assert.equal(calls, 1); }
  finally { assist.stop(); f.close(); }
});

test('a partial voice batch extracts after quiet time, without bypassing the switch, cooldown or daily limit', async () => {
  const f = fixture();
  const preference = '我平时喜欢喝无糖豆浆';
  const id = f.record(preference, '知道啦，主人。', { voice: true });
  f.advance(60000);
  f.record('好的。', '嗯。', { voice: true });
  const cfg = { memoryAuto: false, memoryDailyLimit: 1, memoryVectors: false, chatConnection: {} };
  let busy = false, calls = 0;
  const assist = createMemoryAssist({ store: f.store, config: () => cfg,
    python: () => 'unused', directory: path.join(os.tmpdir(), 'nonexistent-event-encoder'), isBusy: () => busy,
    notify: () => {}, changed: () => {}, log: () => {},
    extract: async inputs => {
      calls++;
      if (calls === 1) {
        assert.deepEqual(inputs.map(({ id, text }) => ({ id, text })), [{ id, text: preference }]);
        return { facts: [{ id, topic: '饮品偏好', value: preference }], events: [] };
      }
      return { facts: [], events: [] };
    } });
  try {
    assert.equal(assist.status().queued, 2);
    assert.equal(assist.status().nextAutoAt, day + 360000);
    f.advance(299999);
    cfg.memoryAuto = true;
    assert.equal(await assist.runExtraction(), false, 'one millisecond before the quiet deadline');
    f.advance(1);
    cfg.memoryAuto = false;
    assert.equal(await assist.runExtraction(), false, 'respects disabled auto extraction');
    cfg.memoryAuto = true;
    cfg.memoryIdleExtract = false;
    assert.equal(assist.status().idleExtractOn, false);
    assert.equal(assist.status().nextAutoAt, null);
    assert.equal(await assist.runExtraction(), false, 'a quiet partial batch waits when the option is off');
    cfg.memoryIdleExtract = true;
    busy = true;
    assert.equal(await assist.runExtraction(), false, 'does not run during an active conversation turn');
    busy = false;
    assert.equal(await assist.runExtraction(), true);
    assert.equal(f.store.facts().items[0].value, preference);
    assert.equal(assist.status().queued, 0);

    f.record('我平时用钢笔写日记', '记下了。', { voice: true });
    f.advance(300000);
    cfg.memoryDailyLimit = 2;
    assert.equal(await assist.runExtraction(), false, 'the cooldown can outlast the quiet period');
    f.advance(300000);
    cfg.memoryDailyLimit = 1;
    assert.equal(await assist.runExtraction(), false, 'partial batches share the daily budget');
    cfg.memoryDailyLimit = 2;
    assert.equal(await assist.runExtraction(), true);
    assert.equal(calls, 2);
    assert.equal(assist.status().last.saved, 0);
    assert.equal(assist.status().queued, 0);
  } finally { assist.stop(); f.close(); }
});

test('with idle extraction off, full and manual batches still work and pure greetings need no model call', () => {
  const f = fixture();
  try {
    for (let i = 0; i < 20; i++) f.record('嗯。', '嗯。', { voice: true });
    assert.equal(f.store.assistStatus(1, false).autoReady, true);
    assert.equal(f.store.reserveExtraction(false, 1, false), null);
    assert.equal(f.store.assistStatus().daily, 0);
    assert.equal(f.store.assistStatus().queued, 0);
    f.record('我平时喜欢无糖豆浆', '嗯。');
    const manual = f.store.reserveExtraction(true, 2, false);
    assert.equal(manual.inputs.length, 1);
    f.store.finishExtraction(manual, { facts: [], events: [] });
    f.advance(600000);
    for (let i = 0; i < 20; i++) f.record('我平时喜欢无糖豆浆', '嗯。');
    assert.equal(f.store.reserveExtraction(false, 2, false).inputs.length, 20);
  } finally { f.close(); }
});

test('W11 provenance validation removes cancelled and edited active candidates without model calls or replay after restart', async () => {
  const f = fixture(), store = openProactive(':memory:'); let calls = 0;
  f.record('你晚点问我演示准备得怎么样'); f.advance(16 * 60000);
  const service = createProactiveService({ store, now: f.now, config: () => ({ proactiveEnabled: true }),
    getEnvironment: () => ({ ready: true, visible: true, connected: true, idleSeconds: 30, startedAt: day - 60000 }),
    loadCandidates: () => f.store.proactiveCandidates(), validateCandidate: candidate => f.store.proactiveValid(candidate), claimCandidate: candidate => f.store.claimProactive(candidate),
    generate: async () => { calls++; return null; }, play: async () => {} });
  try {
    service.refreshSources(); assert.equal(service.status().pending.length, 1);
    f.record('演示取消了，不要再问了'); service.refreshSources(); assert.equal(service.status().pending.length, 0);
    await service.tick(); assert.equal(calls, 0);
    f.advance(10 * 60000); f.record('你晚点问我脚本写得怎么样'); f.advance(16 * 60000);
    await service.tick(); assert.equal(calls, 1); service.refreshSources(); assert.equal(service.status().pending.length, 0);
    f.advance(60 * 60000); await service.tick(); assert.equal(calls, 1, 'consumed permission is never reimported');
  } finally { service.stop(); store.close(); f.close(); }
});

test('cancelled requests and malformed source claims cannot become new automatic memories', () => {
  assert.equal(classify('我明天准备完成演示'), 'planned'); assert.equal(classify('演示完成了吗'), '');
  for (const text of ['我的密码是12345678', '假设今天我完成了演示', '他说今天完成了演示']) assert.equal(safeQuote(text), false);
});

test('legacy P2 permissions are retired after a later cancellation even without event backfill', () => {
  const f=fixture();
  try {
    f.enabled(false); const id=f.record('你晚点问我脚本写得怎么样');
    const candidate={source_turn:id,source_key:'turn:'+id}; assert.equal(f.store.proactiveValid(candidate),true);
    f.enabled(true); f.record('脚本取消了，不要再问了'); assert.equal(f.store.proactiveValid(candidate),false);
  } finally { f.close(); }
});

test('a manual correction retires summaries citing that source and cannot rearm an old permission', () => {
  const f=fixture();
  try {
    const a=f.record('昨天我完成了演示'),b=f.record('昨天我提交了演示');
    f.finish([proposal(a,'昨天我完成了演示','演示'),{kind:'summary',topic:'演示',sources:[{id:a,quote:'昨天我完成了演示'},{id:b,quote:'昨天我提交了演示'}]}]);
    const event=f.store.events().items.find(row=>row.kind==='event');
    f.store.editEvent({id:event.id,version:event.version,topic:'演示',value:'今天才完成演示',state:'occurred',eventAt:timeRange('今天',day).from});
    assert.equal(f.store.events().items.some(row=>row.kind==='summary'),false);
    assert.equal(f.store.recall('昨天聊了什么').eventRefs.length,0);
    const permissionId=f.record('你晚点问我脚本写得怎么样');
    const permission=f.store.proactiveCandidates()[0]; f.store.claimProactive({...permission,source_key:permission.key});
    assert.equal(f.store.proactiveValid({source_turn:permissionId,source_key:'turn:'+permissionId}),false,'legacy duplicate stays retired after claim');
  } finally { f.close(); }
});

test('combined extraction uses one bounded request and remains compatible with facts-only mode', async () => {
  const {extractMemory}=require('../src/chat');let calls=0;
  const config={vendor:'custom',protocol:'chat',base:'https://fixture.invalid',model:'fixture'};
  for(const events of [true,false]){
    const fetcher=async(_url,options)=>{calls++;const body=JSON.parse(options.body);assert.equal(body.max_tokens,events?1200:512);assert.equal(body.tools,undefined);
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(events?{facts:[],events:[]}:{facts:[]})}}]})};};
    const result=await extractMemory(config,'',[],fetcher,{events});assert.deepEqual(result,events?{facts:[],events:[]}:[]);
  }
  assert.equal(calls,2);
});

test('negation and cancelling only a reminder never invent completion or cancel the actual plan', () => {
  assert.equal(classify('我今天没有完成演示'),'planned');
  assert.equal(classify('我不准备做演示'),'cancelled');
  assert.equal(classify('演示没有取消'),'');assert.equal(classify('取消演示的提醒'),'');
  const f=fixture();try {
    const id=f.record('我明天准备做演示');f.finish([proposal(id,'我明天准备做演示','演示','plan')]);
    f.record('取消演示的提醒', '已取消提醒', {command:true});assert.equal(f.store.events().items[0].state,'planned');
    f.record('演示没有取消');assert.equal(f.store.events().items[0].state,'planned');
    f.record('我今天没有完成演示');assert.equal(f.store.events().items[0].state,'planned');
  }finally{f.close();}
});

test('technical milestones are events; expired plans can be explicitly renewed without promoting them to results', () => {
  const f=fixture();try{
    const a=f.record('今天我跑通了CosyVoice模型'),b=f.record('我准备做演示');
    f.finish([proposal(a,'今天我跑通了CosyVoice模型','CosyVoice'),proposal(b,'我准备做演示','演示','plan')]);
    assert(f.store.events().items.some(row=>row.topic==='CosyVoice'&&row.state==='occurred'));
    f.advance(9*DAY);const plan=f.store.events().items.find(row=>row.kind==='plan');assert.equal(plan.state,'expired');
    f.store.editEvent({id:plan.id,version:plan.version,topic:plan.topic,value:'演示还在准备',state:'planned',eventAt:null});
    assert.equal(f.store.events().items.find(row=>row.id===plan.id).state,'planned');
    assert.equal(classify('今天我没有跑通CosyVoice模型'),'planned');
  }finally{f.close();}
});

test('year-level dates and ambiguous dates do not become invented single days', () => {
  const f=fixture();try{
    const a=f.record('去年我完成了演示'),b=f.record('昨天和今天我完成了脚本');
    f.finish([proposal(a,'去年我完成了演示','演示'),proposal(b,'昨天和今天我完成了脚本','脚本')]);
    assert.equal(f.store.recall('2025-01-01做了什么').eventRefs.length,0);
    assert(f.store.recall('去年做了什么').eventContext.includes('仅范围'));
    assert.equal(f.store.events().items.find(row=>row.topic==='脚本').event_at,null);
    f.record('更正，演示不是昨天完成的');assert.equal(f.store.events().items.find(row=>row.topic==='演示').event_at,null);
  }finally{f.close();}
});

test('a whole long source sentence fits the bounded recall without clipping its qualifications', () => {
  const f=fixture();try{
    const text='今天我完成了演示，'+ '细节仍然需要确认，'.repeat(13)+'没有把测试结果当成正式发布';
    assert(text.length<=160);const id=f.record(text);f.finish([proposal(id,text,'演示')]);
    const result=f.store.recall('今天演示');assert(result.eventContext.includes(text));
    assert(Math.ceil(Buffer.byteLength(result.context+result.eventContext,'utf8')/2)<=480);
  }finally{f.close();}
});

test('manual completion does not silently copy the original planned date into an actual completion date', () => {
  const f=fixture();try{
    const id=f.record('我明天准备做演示');f.finish([proposal(id,'我明天准备做演示','演示','plan')]);
    const plan=f.store.events().items[0];
    f.store.editEvent({id:plan.id,version:plan.version,topic:plan.topic,value:'演示已经做完',state:'completed',eventAt:plan.event_at});
    const result=f.store.events().items[0];assert.equal(result.state,'completed');assert.equal(result.event_at,null);
  }finally{f.close();}
});

test('forgetting a source during active proactive generation aborts the old operation before it can deliver', async () => {
  const f=fixture(),ledger=openProactive(':memory:');let resolve,played=0;
  f.record('你晚点问我演示准备得怎么样');f.advance(16*60000);
  const service=createProactiveService({store:ledger,now:f.now,config:()=>({proactiveEnabled:true}),
    getEnvironment:()=>({ready:true,visible:true,connected:true,idleSeconds:30,startedAt:day-60000}),loadCandidates:()=>f.store.proactiveCandidates(),
    validateCandidate:row=>f.store.proactiveValid(row),claimCandidate:row=>f.store.claimProactive(row),generate:()=>new Promise(r=>{resolve=r;}),play:async()=>{played++;}});
  try{
    const pending=service.tick();f.store.forgetEvent(f.store.events().items[0].id);service.refreshSources();
    resolve({text:'迟到的旧话题',emotion:'happy'});await pending;assert.equal(played,0);assert.equal(service.status().used,1);assert.equal(service.status().last.status,'aborted');
  }finally{service.stop();ledger.close();f.close();}
});

test('explicit companion participation has a source, and a correction changes participants too', () => {
  const f=fixture();try{
    const text='昨天我和大肥鱼一起改完了脚本',id=f.record(text);f.finish([proposal(id,text,'脚本')]);
    const event=f.store.events().items[0];assert.equal(event.subject,'companion');
    assert(f.store.recall('昨天做了什么').eventContext.includes('主人与大肥鱼'));
    f.store.editEvent({id:event.id,version:event.version,topic:'脚本',value:'是我自己改完的脚本',state:'occurred',eventAt:event.event_at});
    assert.equal(f.store.events().items[0].subject,'user');
  }finally{f.close();}
});

test('a delayed multi-turn summary cannot survive a cancellation merely by being returned before its plan', () => {
  const f=fixture();try{
    const a=f.record('我明天准备做演示'),b=f.record('今天我提交了演示资料');
    const job=f.store.reserveExtraction(true,100);f.record('演示取消了，不要再问了');
    f.store.finishExtraction(job,{facts:[],events:[{kind:'summary',topic:'演示',sources:[{id:a,quote:'我明天准备做演示'},{id:b,quote:'今天我提交了演示资料'}]},proposal(a,'我明天准备做演示','演示','plan')]});
    assert.equal(f.store.events().items.some(row=>row.kind==='summary'),false);
    assert.equal(f.store.events().items.find(row=>row.kind==='plan').state,'cancelled');
  }finally{f.close();}
});

test('R4-F stable facts require direct evidence and temporary cues stay out of long-term facts',t=>{
  const f=fixture(); t.after(f.close);
  const yes=['我喜欢喝乌龙茶','我平时喜欢看曼联的比赛','我不喜欢香菜'];
  const no=['我这次想喝奶茶','我现在有点焦虑','我有点累','我今天只想安静','我喜欢你少问几句',
    '我喜欢咖啡，开玩笑的','我同事喜欢喝茶','我的朋友喜欢打球','我不是喜欢黑咖啡','我说错了，我喜欢红茶',
    '我喜欢咖啡吗？','我不再喜欢甜食','我只是举例，我喜欢游泳','我希望你今晚说话轻柔一点'];
  for(const value of [...yes,...no]){
    const id=f.record(value);
    assert.equal(f.finish([],[{id,topic:'事实'+id,value}]),Number(yes.includes(value)),value);
  }
  assert.deepEqual(f.store.facts('').items.map(x=>x.value).reverse(),yes);
});

test('R4-F filtered, duplicate and stale batches expose counts only and preserve the budget',t=>{
  const f=fixture(); t.after(f.close);
  f.record('谢谢');f.record('不要记我的昵称');
  assert.equal(f.store.reserveExtraction(true,10),null);
  const status=()=>f.store.assistStatus(10);
  assert.equal(status().daily,0); assert.equal(status().report.filtered.length,2);
  const value='我喜欢乌龙茶', id=f.record(value);
  const a={id,topic:'茶',value};
  const e=proposal(f.record('昨天我完成了演示'),'昨天我完成了演示','演示');
  f.finish([e,e],[a,a,{...a,id:99}]);
  assert.deepEqual(status().report.facts,['新增','重复或主题已有','来源不符']);
  assert.equal(status().report.events.length,2);
  assert(!JSON.stringify(status().report).includes(value));
  const source=f.record('我喜欢散步'), job=f.store.reserveExtraction(true,10);
  f.store.deleteTurn(source); f.store.finishExtraction(job,[]);
  assert.equal(status().report.state,'changed');
});

test('R4-F adopted evidence is linked, never copied, deleted turns disappear and undo retires old evidence',t=>{
  const f=fixture();t.after(f.close);
  const first=f.record('以后你少追问一点');
  f.record('我喜欢你少问几句');
  const candidate=f.store.profile().habits.pending[0];
  const adopted=f.store.changeHabit('adopt',candidate).habits.active[0];
  assert.equal(adopted.sources.length,2);
  f.store.deleteTurn(first);
  assert.equal(f.store.profile().habits.active[0].sources.length,1);
  f.store.changeHabit('undo',adopted);
  f.record('我希望你少问一点');
  assert.equal(f.store.profile().habits.pending.length,0);
});

test('R4-F repeated permissions collapse, finished and expired topics cannot reopen',t=>{
  const f=fixture();t.after(f.close);
  f.record('你晚点问我稿子写得怎么样');
  f.record('稍后问我稿子的进展');
  assert.equal(f.store.proactiveCandidates().length,1);
  f.record('稿子还没写完');assert.equal(f.store.proactiveCandidates().length,1);
  f.record('稿子已经写完了');assert.equal(f.store.proactiveCandidates().length,0);
  assert.equal(f.store.events().items[0].state,'completed');
  f.record('晚点问我脚本写得怎么样');
  f.advance(4*3600000);
  assert.equal(f.store.proactiveCandidates().length,0);
  f.enabled(false);
  const id=f.record('晚点问我代码写得怎么样');
  f.record('代码写完了');
  assert.equal(f.store.proactiveValid({source_turn:id,source_key:'turn:'+id}),false);
});


test('R4-F bare completion needs a unique permission, unrelated activities do not resolve it',t=>{
  const f=fixture();t.after(f.close);
  f.record('晚点问我稿子写得怎么样');
  f.record('稿子还没写完，我吃了午饭');f.record('我买了稿子参考书');
  assert.equal(f.store.proactiveCandidates().length,1);
  f.record('搞定了');assert.equal(f.store.proactiveCandidates().length,0);
  f.record('稍后问我脚本的进展');
  f.record('稍后问我图纸的进展');
  f.record('写完了');assert.equal(f.store.proactiveCandidates().length,2);
  f.record('不用再问了');assert.equal(f.store.proactiveCandidates().length,0);
});


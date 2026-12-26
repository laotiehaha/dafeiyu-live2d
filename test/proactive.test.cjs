const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { proactiveGate, proactiveOptions, followupFrom, parseProactiveDirective, openProactive, createProactiveService } = require('../src/proactive');
const MINUTE = 60000, time = new Date(2026, 10, 6, 12).getTime();
const environment = { visible: true, ready: true, connected: true, idleSeconds: 30, startedAt: time - 5 * MINUTE };
const state = { pauseUntil: 0, used: 0, unanswered: 0, lastUserAt: 0, lastAttemptAt: 0, lastDeliveredAt: 0 };
const options = { enabled: true, dnd: false, dailyLimit: 3, cooldownMin: 30 };

test('local gates stop calls before model work, including budget zero and unanswered backoff', () => {
  const gate = (o = {}, s = {}, e = {}) => proactiveGate({ options: { ...options, ...o }, state: { ...state, ...s }, environment: { ...environment, ...e }, now: time }).reason;
  assert.equal(gate(), 'ready');
  assert.equal(gate({ enabled: false }), 'disabled'); assert.equal(gate({ dnd: true }), 'dnd');
  assert.equal(gate({}, {}, { companionshipQuiet: true }), 'companionship-quiet');
  assert.equal(gate({}, { pauseUntil: -1 }), 'paused'); assert.equal(gate({}, {}, { locked: true }), 'locked');
  assert.equal(gate({}, {}, { idleSeconds: 600 }), 'away'); assert.equal(gate({}, {}, { visible: false }), 'hidden');
  assert.equal(gate({}, {}, { busy: true }), 'busy'); assert.equal(gate({}, {}, { composing: true }), 'busy');
  assert.equal(gate({}, {}, { reminderPending: true }), 'busy'); assert.equal(gate({ dailyLimit: 0 }), 'budget');
  assert.equal(gate({}, {}, { idleSeconds: 0 }), 'active');
  assert.equal(gate({}, { unanswered: 2 }), 'unanswered');
  assert.equal(gate({}, { unanswered: 1, lastDeliveredAt: time - 45 * MINUTE }), 'cooldown');
  assert.equal(gate({}, { lastUserAt: time - 2000 }), 'settling');
  assert.equal(proactiveOptions({}).enabled, false);
});

test('only explicit bounded followup permission creates topics; directives do not swallow reminders', () => {
  assert(followupFrom('我先去开个会，等会儿再聊这个稿子。'));
  assert(followupFrom('你晚点问我面试准备得怎么样。'));
  for (const text of ['明天有面试。', '我朋友说晚点问我面试结果', '假设你晚点问我', '晚点不要再问我了', '晚点提醒我吃饭', '我的密码12345678，晚点问我']) assert.equal(followupFrom(text), null);
  assert.equal(parseProactiveDirective('先别说话，我处理一下。').action, 'pause');
  assert.equal(parseProactiveDirective('可以说话了').action, 'resume');
  assert.equal(parseProactiveDirective('这个别再问了').action, 'drop');
  assert.equal(parseProactiveDirective('取消面试提醒'), null);
});

function candidate(store, now, key = 'one') { store.add({ kind: 'followup', title: '稍后聊稿子', evidence: '晚点问我稿子写得怎么样', key, dueAt: now, expiresAt: now + 4 * 60 * MINUTE }, now); return store.candidate(now); }

test('SQLite reservations are atomic across handles, retained on restart, and failed calls spend budget', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-proactive-')), file = path.join(dir, 'test.sqlite');
  let a = openProactive(file), b;
  try {
    b = openProactive(file);
    const c = candidate(a, time);
    const reservation = a.reserve(c.id, 1, time); assert(reservation);
    assert.equal(b.reserve(c.id, 3, time), null);
    a.finish(reservation.id, 'failed');
    const next = candidate(b, time, 'two'); assert.equal(b.reserve(next.id, 1, time), null);
    a.close(); a = null; b.close(); b = null;
    a = openProactive(file); assert.equal(a.state(time).used, 1);
    assert(a.reserve(next.id, 2, time));
    assert.equal(a.state(time + 24 * 60 * MINUTE).used, 0);
  } finally { a?.close(); b?.close(); fs.rmSync(dir, { recursive: true }); }
});

function fixture(extra = {}) {
  let clock = time, cfg = { proactiveEnabled: true }, env = { ...environment };
  const store = openProactive(':memory:'); let generated = 0, played = 0, cancelled = 0;
  const service = createProactiveService({ store, now: () => clock, config: () => cfg, getEnvironment: () => env,
    generate: async () => { generated++; return { text: '主人，稿子那边怎么样了？', emotion: 'greeting', tone: 'soft', intensity: 'subtle' }; },
    play: async (result, _signal, delivered) => { played++; delivered(result.text); }, cancelPlayback: () => { cancelled++; }, ...extra });
  return { service, store, get generated() { return generated; }, get played() { return played; }, get cancelled() { return cancelled; },
    advance: ms => { clock += ms; }, env: value => { env = { ...env, ...value }; }, cfg: value => { cfg = { ...cfg, ...value }; service.configure(); }, close: () => { service.stop(); store.close(); } };
}

test('no candidate means no call; delivery commits once and unanswered interactions back off', async () => {
  const f = fixture();
  try {
    await f.service.tick(); assert.equal(f.generated, 0);
    f.service.observe('我先去开个会，等会儿再聊稿子。', 11);
    await f.service.tick(); assert.equal(f.generated, 0);
    f.advance(16 * MINUTE); await f.service.tick();
    assert.equal(f.generated, 1); assert.equal(f.played, 1); assert.equal(f.service.status().unanswered, 1);
    assert.equal(f.service.context().text, '主人，稿子那边怎么样了？');
    candidate(f.store, time + 16 * MINUTE, 'two');
    f.advance(35 * MINUTE); await f.service.tick(); assert.equal(f.generated, 1);
    f.advance(26 * MINUTE); await f.service.tick(); assert.equal(f.generated, 2);
    candidate(f.store, time + 77 * MINUTE, 'three'); f.advance(65 * MINUTE);
    await f.service.tick(); assert.equal(f.generated, 2); assert.equal(f.service.status().reason, 'unanswered');
    f.service.noteUser('我回来啦'); assert.equal(f.service.status().unanswered, 0);
  } finally { f.close(); }
});

test('user input cancels an in-flight generation; late text does not play or refund quota', async () => {
  let resolve;
  const f = fixture({ generate: () => new Promise(r => { resolve = r; }) });
  try {
    candidate(f.store, time);
    const pending = f.service.tick(); f.service.noteUser('先聊别的');
    resolve({ text: '迟到的主动话语', emotion: 'happy' }); await pending;
    assert.equal(f.played, 0); assert.equal(f.service.status().used, 1); assert.equal(f.service.status().last.status, 'aborted');
  } finally { f.close(); }
});

test('post-generation live gates recheck hidden, dnd, budget, busy, and expiry without delivery', async () => {
  for (const update of ['hidden', 'dnd', 'budget', 'busy', 'expired']) {
    let resolve;
    const f = fixture({ generate: () => new Promise(r => { resolve = r; }) });
    try {
      candidate(f.store, time); const pending = f.service.tick();
      if (update === 'hidden') f.env({ visible: false });
      if (update === 'busy') f.env({ reminderPending: true });
      if (update === 'expired') f.advance(5 * 60 * MINUTE);
      if (update === 'dnd') f.cfg({ proactiveDnd: true });
      if (update === 'budget') f.cfg({ proactiveDailyLimit: 0 });
      resolve({ text: '不应播放', emotion: 'happy' }); await pending;
      assert.equal(f.played, 0, update); assert.equal(f.service.status().used, 1);
    } finally { f.close(); }
  }
});

test('return events do not occur on startup, sleeping does not create a backlog, and pass is consumed', async () => {
  const f = fixture({ generate: async () => null });
  try {
    await f.service.tick(); assert.equal(f.service.status().pending.length, 0);
    f.env({ locked: true, idleSeconds: 900 }); await f.service.tick();
    f.advance(120 * MINUTE); await f.service.tick(); assert.equal(f.service.status().used, 0);
    f.env({ locked: false, idleSeconds: 0 }); await f.service.tick(); assert.equal(f.service.status().pending.length, 1);
    f.advance(2 * MINUTE); f.env({ idleSeconds: 30 }); await f.service.tick(); assert.equal(f.service.status().used, 1);
    f.advance(6 * MINUTE); await f.service.tick(); assert.equal(f.service.status().used, 1);
  } finally { f.close(); }
});

test('pause, partial delivery, recovery and deleted sources remain truthful across restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-proactive-')), file = path.join(dir, 'test.sqlite');
  let store = openProactive(file);
  try {
    store.add({ kind: 'followup', title: '稿子', evidence: '晚点再聊稿子', sourceTurn: 17, key: 'turn:17', dueAt: time, expiresAt: time + 4 * 60 * MINUTE }, time);
    const attempt = store.reserve(store.candidate(time).id, 3, time);
    assert(store.delivered(attempt.id, { text: '第一句', emotion: 'happy' }, time));
    assert.equal(store.delivered(attempt.id, { text: '重复回调', emotion: 'happy' }, time), false);
    store.appendDelivery(attempt.id, '第二句'); store.finish(attempt.id, 'aborted');
    store.pause(-1); store.close(); store = openProactive(file); store.recover();
    assert.equal(store.state(time).pauseUntil, -1);
    assert.equal(store.state(time).unanswered, 1); assert.equal(store.state(time).used, 1);
    assert.equal(store.lastDelivery(time).text, '第一句第二句');
    const other = candidate(store, time + 65 * MINUTE, 'second');
    const next = store.reserve(other.id, 3, time + 65 * MINUTE);
    store.delivered(next.id, { text: '另一次实际接话', emotion: 'neutral' }, time + 65 * MINUTE);
    store.close(); store = openProactive(file); store.recover();
    assert.equal(store.state(time + 66 * MINUTE).unanswered, 2);
    assert.equal(store.state(time + 66 * MINUTE).lastDeliveredAt, time + 65 * MINUTE);
    store.forget(17);
    assert.equal(store.state(time + 66 * MINUTE).used, 2);
    store.clear(time + 66 * MINUTE); assert.equal(store.lastDelivery(time + 66 * MINUTE), undefined);
    const c = candidate(store, time, 'crash'); store.reserve(c.id, 3, time);
    store.close(); store = openProactive(file); store.recover();
    assert.equal(store.state(time).last.status, 'aborted'); assert.equal(store.state(time).used, 3);
    store.resume(time); assert.equal(store.state(time).pauseUntil, 0);
  } finally { store?.close(); fs.rmSync(dir, { recursive: true }); }
});

test('short proactive generation makes exactly one request with no tools or metadata retries', async () => {
  const { proactiveReply } = require('../src/chat');
  const config = { vendor: 'deepseek', model: 'deepseek-v4-flash', webSearch: true };
  let count = 0, payload;
  const run = async (output, fail = false) => {
    const before = count;
    const fetcher = async (_url, options) => {
      count++; payload = JSON.parse(options.body);
      if (fail) return { ok: false, status: 503 };
      return { ok: true, json: async () => ({ output_text: typeof output === 'string' ? output : JSON.stringify(output) }) };
    };
    try { return await proactiveReply(config, 'fixture', { kind: 'return', evidence: '有操作了' }, [], '鲸鱼娘女仆', fetcher, ['happy', 'neutral']); }
    finally { assert.equal(count - before, 1); assert.equal(payload.max_output_tokens, 320); assert.equal(payload.tools, undefined); assert.equal(payload.reasoning.effort, 'none'); }
  };
  const valid = { speak: true, text: '主人，回来啦。', emotion: 'happy', tone: 'bright', intensity: 'subtle' };
  assert.deepEqual(await run(valid), { text: valid.text, emotion: 'happy', tone: 'bright', intensity: 'subtle', allowTears: false });
  for (const output of [{ speak: false }, { ...valid, tone: 'tearful' }, { ...valid, text: '字'.repeat(101) }, { ...valid, intensity: 'strong' }, { ...valid, emotion: 'invalid' }, '普通文本', '<|DSML|function_calls><|DSML|invoke name="search">泄露</|DSML|invoke>']) assert.equal(await run(output), null);
  await assert.rejects(run(valid, true), /503/);
});

test('topic refusal removes duplicate pending permissions and old proactive context without refunding quota', () => {
  const store = openProactive(':memory:');
  try {
    const first = candidate(store, time, 'first');
    const attempt = store.reserve(first.id, 3, time);
    store.delivered(attempt.id, { text: '稿子怎么样啦？', emotion: 'neutral' }, time);
    candidate(store, time, 'duplicate-permission');
    store.drop('', time + 1);
    assert.equal(store.state(time + 1).pending.length, 0);
    assert.equal(store.lastDelivery(time + 1), undefined);
    assert.equal(store.state(time + 1).used, 1);
    candidate(store, time + 2, 'new-permission');
    store.drop('稿子', time + 3); assert.equal(store.candidate(time + 3), undefined);
  } finally { store.close(); }
});

test('chat and Anthropic connections receive explicit performance labels without relying on Responses schema', async () => {
  const { proactiveReply } = require('../src/chat');
  const output = { speak: true, text: '主人，回来啦。', emotion: 'happy', tone: 'bright', intensity: 'subtle' };
  for (const protocol of ['chat', 'anthropic']) {
    let calls = 0;
    const fetcher = async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body), system = body.system || body.messages[0].content;
      assert(system.includes('emotion只选[happy,neutral]')); assert(system.includes('natural,soft,bright,teasing,hesitant,serious'));
      assert.equal(body.max_tokens, 320); assert.equal(body.tools, undefined);
      return { ok: true, json: async () => protocol === 'anthropic' ? { content: [{ type: 'text', text: JSON.stringify(output) }] } : { choices: [{ message: { content: JSON.stringify(output) } }] } };
    };
    const result = await proactiveReply({ vendor: protocol === 'anthropic' ? 'anthropic' : 'custom', protocol, model: 'fixture', base: 'https://fixture.invalid' }, 'fixture', { kind: 'return', evidence: '回来' }, [], '女仆', fetcher, ['happy', 'neutral']);
    assert.equal(result.text, output.text); assert.equal(calls, 1);
  }
});

test('R4-F delivery checks run after synthesis and a quiet interval respects short-term state',async()=>{
  for (const reason of ['expired','source-changed','busy','resting','dnd']) {
    let valid=true,dnd=false;
    const f=fixture({config:()=>({proactiveEnabled:true,proactiveDnd:dnd}),validateCandidate:()=>valid,
      play:async(result,signal,delivered,canDeliver)=>{
        if(reason==='expired') f.advance(4*60*MINUTE);
        if(reason==='source-changed') valid=false;
        if(reason==='dnd') dnd=true;
        f.env({busy:reason==='busy',resting:reason==='resting'});
        if(canDeliver()) delivered(result.text);
      }});
    try {
      candidate(f.store,time);
      await f.service.tick();
      assert.equal(f.service.context(),null);
      assert.equal(f.service.status().last.status,reason);
    } finally {f.close();}
  }
});

test('R4-F first feedback separates topic replies, refusals and unrelated input',async()=>{
  for (const [answer,expected] of [['稿子快好了','continued'],['先别说话','declined'],['天气如何','other']]) {
    const f=fixture();
    try {
      f.service.observe('晚点问我稿子写得怎么样',1);
      f.service.observe('稍后问我稿子的进展',2);
      assert.equal(f.service.status().pending.length,1);
      f.advance(16*MINUTE);await f.service.tick();
      f.service.noteUser(answer); f.service.noteUser('稿子改好了');
      assert.equal(f.service.status().last.feedback,expected);
      assert.equal(f.service.status().feedback.continued,Number(expected==='continued'));
    } finally {f.close();}
  }
});


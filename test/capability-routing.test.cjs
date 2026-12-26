'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDshWatch } = require('../src/dsh-watch-intent');
const { capabilityStatus, capabilityPrompt, capabilityTable, modelToolDefinitions, routeCapability, executeCapability } = require('../src/chat-capabilities');
const { openCommissions } = require('../src/commissions');

const NOW = +new Date(2026, 10, 10, 18);
function setup(t) {
  let now = NOW, question = null;
  const store = openCommissions(':memory:', { now: () => now });
  t.after(() => store.close());
  const scope = { sessionId: 'session-a', label: '测试会话A', cursor: 15, round: { turn: 3, seq: 12 } };
  let snapshot = { state: 'active', scope };
  const services = { settings: { commissionsEnabled: true }, now: () => now, signal: new AbortController().signal,
    commissions: {
      store, now: () => now, allowVoice: false,
      takeQuestion() { const value = question; question = null; return value; },
      rememberQuestion(value) { question = { ...value, expiresAt: now + 120_000 }; },
    },
    dshStatus: () => snapshot,
    focus: { store, now: () => now },
  };
  const route = input => routeCapability(input, services, []);
  const ask = input => {
    const matched = route(input);
    assert(matched, input);
    return executeCapability(matched, { ...services, input });
  };
  return { store, services, scope, ask, route, set: value => { snapshot = value; }, advance: ms => { now += ms; } };
}

test('recognizes colloquial DSH requests, capability questions and next-round wording without treating quotes as instructions', () => {
  for (const text of [
    '大肥鱼，能不能帮我盯着 DSH 会话，结束了跟我说一声？',
    'DSH跑完告诉我', '等 DSH 这轮结束了叫我', '帮我看着DSH会话结束了叫我',
    '帮我盯一下这次 DSH 任务', '麻烦你盯着这轮 D S H 任务',
  ]) assert.deepEqual(parseDshWatch(text), { action: 'dsh', next: false }, text);
  for (const text of ['帮我盯下一轮 DSH', '帮我盯着 DSH 会话的下一轮', '等 dsh 下一轮结束，和我说一声']) {
    assert.deepEqual(parseDshWatch(text), { action: 'dsh', next: true }, text);
  }
  for (const text of ['你能盯着dsh会话吗？', '你不是能盯着DSH会话吗？', '你之前说不能盯着DSH会话，是真的吗？',
    '能不能持续监控DSH会话？', '帮我盯着DSH另一个任务，出结果了通知我', '帮我查一下DSH进度', 'DSH跑完了没']) {
    assert.deepEqual(parseDshWatch(text), { action: 'dsh-status' }, text);
  }
  for (const text of ['不要帮我盯着DSH', '如果DSH跑完了告诉我这句话什么意思', '「帮我盯着DSH」', '解释怎么盯着DSH', '帮我盯着DSH会话，不用通知我']) {
    assert.equal(parseDshWatch(text), null, text);
  }
});

test('local DSH answers reflect actual prerequisites and only explicit requests write a pinned commission', async t => {
  const f = setup(t);
  f.services.settings.commissionsEnabled = false;
  const disabled = await f.ask('你能盯着 dsh 会话吗？');
  assert.match(disabled.text, /可以盯住指定的 DSH[\s\S]+启用临时委托/);
  assert.equal((await f.ask('DSH跑完告诉我')).status, 'clarify');
  assert.equal(f.store.list().length, 0);
  f.services.settings.commissionsEnabled = true;
  for (const [state, expected] of [['link-off', /「DSH 联动」.*「启用 DSH 会话联动」/], ['no-directory', /会话目录/],
    ['starting', /正在启动/], ['disconnected', /没连上/], ['choose', /先锁定要盯的会话/], ['no-session', /还没找到/]]) {
    f.set({ state });
    const reply = await f.ask('帮我盯着DSH会话，结束了告诉我');
    assert.equal(reply.status, 'clarify');
    assert.match(reply.text, expected);
  }
  assert.equal(f.store.list().length, 0);
  f.set({ state: 'active', scope: f.scope });
  assert.match((await f.ask('你能盯着dsh会话吗？')).text, /正在跑一轮/);
  assert.equal(f.store.list().length, 0);
  assert.match((await f.ask('能不能帮我盯着 DSH，结束了通知我？')).text, /第3轮/);
  assert.equal(f.store.list()[0].session_id, f.scope.sessionId);
  assert.equal(f.store.list()[0].last_seq, 12);
  assert.equal(f.store.list()[0].turn_key, '3');
  await f.ask('DSH跑完告诉我');
  assert.equal(f.store.list().length, 1);
});

test('idle follow-up requires an explicit reply, expires and cannot silently switch sessions', async t => {
  const f = setup(t), idle = { ...f.scope, round: null };
  f.set({ state: 'idle', scope: idle });
  const prompt = await f.ask('DSH 跑完告诉我');
  assert.match(prompt.text, /下一轮/);
  assert.equal(f.route('那就盯下一轮'), null);
  prompt.onDelivered(prompt.text);
  f.set({ state: 'idle', scope: { ...idle, sessionId: 'session-b' } });
  assert.match((await f.ask('那就盯下一轮')).text, /目标已经变了/);
  assert.equal(f.store.list().length, 0);
  f.set({ state: 'idle', scope: idle });
  (await f.ask('DSH 跑完告诉我')).onDelivered();
  f.advance(120001);
  assert.equal(f.route('那就盯下一轮'), null);
  (await f.ask('DSH 跑完告诉我')).onDelivered();
  assert.equal((await f.ask('工具表')).status, 'read');
  assert.match((await f.ask('那就盯下一轮')).text, /下一轮/);
  const [row] = f.store.list();
  assert.equal(row.session_id, idle.sessionId);
  assert.equal(row.turn_key, null);
  assert.equal(row.start_after, idle.cursor);
});

test('capability overview and model context share live DSH status; common polite requests use local handlers', async t => {
  const f = setup(t);
  f.set({ state: 'choose' });
  const live = capabilityStatus(f.services);
  assert.equal(live.dshWatch, 'choose');
  const prompt = capabilityPrompt({ ...live, vision: 'off' });
  assert.match(prompt, /DSH 单回合盯办能力[\s\S]+锁定要盯的会话/);
  assert.match(prompt, /不需要你看屏幕/);
  assert.doesNotMatch(prompt, /session-a|测试会话A/);
  assert.match((await f.ask('你现在能帮我做什么？')).text, /专注[\s\S]+DSH[\s\S]+锁定/);
  assert.equal(f.route('能不能帮我查一下现在几点？').id, 'clock');
  assert.equal(f.route('麻烦你帮我看看明天的日程简报').id, 'scheduleBrief');
  assert.equal(f.route('能不能帮我记住我喜欢蓝色？').id, 'memory');
  assert.equal(f.route('能不能帮我确认改期？'), null);
  assert.equal((await f.ask('能不能帮我开一轮专注十五分钟？')).status, 'applied');
  assert.equal(f.store.focusStatus().deadline_at, NOW + 15 * 60_000);
});

test('the local tool table reflects live state without dispatching setting-only actions or creating commissions', async t => {
  const f = setup(t);
  f.set({ state: 'choose' });
  f.services.settings.chatConnection = { vendor: 'deepseek', webSearch: true };
  assert.equal(capabilityStatus(f.services).search, false);
  f.services.settings.chatConnection.encryptedKey = 'fixture-only';
  f.services.visionStatus = () => 'watching';
  f.services.voiceStatus = () => ({ voiceInput: true, voiceLabel: 'sherpa-onnx Paraformer', voiceShortcut: true });
  const tools = modelToolDefinitions({ vendor: 'deepseek', protocol: 'responses', webSearch: true });
  const rows = capabilityTable(capabilityStatus(f.services), { tools });
  assert.deepEqual(rows.filter(row => row.channel === '本轮模型工具').map(row => row.toolName), tools.map(tool => tool.name));
  assert.deepEqual(modelToolDefinitions({ vendor: 'custom', protocol: 'responses', webSearch: true }), []);
  const table = await f.ask('列出工具表');
  assert.equal(table.status, 'read');
  assert.match(table.text, /DSH 单回合盯办能力 · 本地对话 · .*锁定要盯的会话/);
  assert.match(table.text, /视觉与陪看 · 屏幕陪看页 \/ 共享时直接对话 · 正在共享/);
  assert.match(table.text, /本地语音输入.*Paraformer 可用；Ctrl \+ Shift \+ 空格/);
  assert.match(table.text, /公开信息搜索 · 模型工具 · 对话联网已开启/);
  assert.equal(f.store.list().length, 0);
  for (const id of ['vision', 'search', 'toString']) {
    assert.equal((await executeCapability({ id, command: {} }, f.services)).status, 'unavailable');
  }
});

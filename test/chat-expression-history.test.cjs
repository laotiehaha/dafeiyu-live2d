const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createExpressionHistory } = require('../src/chat-expression-history');
const { reply } = require('../src/chat');

test('only actual delivered parts are recorded, each once, with bounded expiry', () => {
  let now = 0;
  const history = createExpressionHistory({ now: () => now, limit: 3, maxAge: 100 });
  history.record(1, 0, '主人，我记到值班账里了。');
  history.record(1, 0, '重复回调不能记录两次');
  assert.equal(history.size(), 1);
  history.record(2, 0, '本鱼的值班账。'); history.record(3, 0, '值班账记上啦。');
  assert(history.hint('今天心情不错').includes('值班账'));
  assert.equal(history.hint('值班账是什么'), '', 'directly requested subject is exempt');
  assert.equal(history.hint('再说一遍'), '');
  assert(Buffer.byteLength(history.hint('你好'), 'utf8') <= 110);
  history.record(4, 0, '新话题'); assert.equal(history.size(), 3);
  now = 101; assert.equal(history.size(), 0);
});

test('normal technical terms and desired name are not overused catchphrases', () => {
  const history = createExpressionHistory();
  for (let i = 0; i < 4; i++) history.record(i, 0, '主人，模型接口需要配置参数。');
  assert.equal(history.hint('解释一下接口参数'), '');
  assert(!history.hint('你在做什么').includes('主人'));
  history.clear(); assert.equal(history.size(), 0);
});

test('regular replies receive a soft prompt with no extra request or rewritten speech', async () => {
  const history = createExpressionHistory();
  for (let i = 0; i < 3; i++) history.record(i, 0, '值班账又记了一笔。');
  const hint = history.hint('下班了');
  let count = 0, payload;
  const fetcher = async (_url, options) => {
    count++; payload = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ text: '回来啦，先歇会儿。', emotion: 'happy', tone: 'bright', intensity: 'normal' }) } }] }) };
  };
  const result = await reply({ vendor: 'custom', protocol: 'chat', base: 'https://fixture.invalid', model: 'fixture' }, '',
    [{ role: 'user', content: '下班了' }], fetcher, ['happy', 'neutral'], { expressionHint: hint });
  assert.equal(count, 1);
  assert.equal(result.text, '回来啦，先歇会儿。');
  assert(payload.messages[0].content.includes(hint));
  assert(!result.text.includes('emotion'));
});

test('performance fields and leaked tool markup stay outside speech text', async () => {
  const fetcher = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content:
    JSON.stringify({ text: '主人，改好了。<|DSML|tool_call>内部工具内容', emotion: 'proud', tone: 'teasing', intensity: 'normal' }) } }] }) });
  const result = await reply({ vendor: 'custom', protocol: 'chat', base: 'https://fixture.invalid', model: 'fixture' }, '',
    [{ role: 'user', content: '好了没' }], fetcher, ['proud', 'neutral'], {});
  assert.equal(result.text, '主人，改好了。');
  assert.equal(result.emotion, 'proud');
  assert.equal(result.toolLeak, true);
});

test('chat receives app capabilities and the real search tool for the current state', async () => {
  async function request(webSearch, capabilities) {
    let body;
    await reply({ vendor: 'deepseek', webSearch }, 'fake', [{ role: 'user', content: '你现在可以做什么？' }],
      async (_url, options) => {
        body = JSON.parse(options.body);
        return { ok: true, json: async () => ({ output_text: JSON.stringify({ text: '我可以和你聊天。', emotion: 'neutral', tone: 'natural', intensity: 'subtle' }) }) };
      }, ['neutral'], { capabilities });
    return body;
  }
  const enabled = await request(true, { schedule: true, eventReminders: true, memory: { events: true, auto: false },
    vision: 'watching', voiceInput: true, voiceShortcut: true, voiceCall: true, audio: 'ready', proactive: 'paused' });
  assert.deepEqual(enabled.tools.map(tool => tool.name), ['search_deepseek']);
  assert.match(enabled.instructions, /search_deepseek \| 公开信息搜索 \| 本轮模型工具 \| 可调用/);
  assert.match(enabled.instructions, /公开事件提醒 \| 本地对话 \| 可用 \| 核对公开来源和时间，再由主人确认/);
  assert.match(enabled.instructions, /普通聊天台词不能写入日程/);
  assert.match(enabled.instructions, /正在共享 .*文字或语音问画面.*本轮纯文字没有附图/);
  assert.match(enabled.instructions, /主动陪伴 .*已暂停或勿扰/);
  const disabled = await request(false, { schedule: true, eventReminders: true, memory: { events: false, auto: false },
    vision: 'off', voiceInput: false, audio: 'off', proactive: 'off' });
  assert.equal(disabled.tools, undefined);
  assert.match(disabled.instructions, /赛程核对需要开启联网/);
  assert.match(disabled.instructions, /视觉与陪看 .*已关闭/);
  assert.match(disabled.instructions, /本地记忆 .*事件召回关/);
  assert.match(disabled.instructions, /语音播报 .*已关闭/);
});

test('explicitly declining web search disables the actual tool for this turn', async () => {
  let calls = 0;
  const result = await reply({ vendor: 'deepseek', webSearch: true }, 'fake', [
    { role: 'user', content: '别联网，按你知道的说。' },
  ], async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.equal(body.tools, undefined);
    assert.match(body.instructions, /search \| 公开信息搜索 \| 本轮未提供 \| 主人要求本轮不联网/u);
    return { ok: true, json: async () => ({
      output: [{ type: 'function_call', name: 'search_deepseek', arguments: '{"query":"最新"}', call_id: 'ignored' }],
      output_text: '{"text":"我按已知的说。","emotion":"neutral","tone":"natural","intensity":"subtle"}',
    }) };
  }, ['neutral']);
  assert.equal(result.text, '我按已知的说。');
  assert.equal(calls, 1);
});

test('search follow-up announces the search receipt and does not expose the tool again', async () => {
  const bodies = [];
  const result = await reply({ vendor: 'deepseek', webSearch: true }, 'fake', [
    { role: 'user', content: '查一下今天的赛程' },
  ], async (url, options) => {
    if (url.endsWith('/search')) return { ok: true, json: async () => ({ results: [{ url: 'https://fixture.invalid/', title: '赛程' }] }) };
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => bodies.length === 1 ? {
      output: [{ type: 'function_call', name: 'search_deepseek', arguments: '{"query":"今天的赛程"}', call_id: 'first' }],
    } : { output_text: '{"text":"查到了。","emotion":"neutral","tone":"natural","intensity":"subtle"}' } };
  }, ['neutral']);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].tools, []);
  assert.match(bodies[1].instructions, /search \| 公开信息搜索 \| 本轮未提供 \| 本轮已搜索，不再调用/);
  assert.equal(bodies[1].input.at(-1).call_id, 'first');
  assert.equal(result.text, '查到了。');
});

test('failed search returns the real failure without another call or a claimed result', async () => {
  let models = 0, searches = 0;
  const result = await reply({ vendor: 'deepseek', webSearch: true }, 'fake', [
    { role: 'user', content: '查一下今天的赛程' },
  ], async url => {
    if (url.endsWith('/search')) { searches++; return { ok: false, status: 503 }; }
    models++;
    const call = { type: 'function_call', name: 'search_deepseek', arguments: '{"query":"今天的赛程"}', call_id: 'first' };
    return { ok: true, json: async () => ({ output: [call, { ...call, call_id: 'second' }] }) };
  }, ['neutral']);
  assert.equal(models, 1);
  assert.equal(searches, 1);
  assert.match(result.text, /联网搜索失败.*没有查到/u);
  assert.equal(result.sources, undefined);
});

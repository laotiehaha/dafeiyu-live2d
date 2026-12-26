'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openUsage, normalizeUsage } = require('../src/usage');
const { reply } = require('../src/chat');

test('cached tokens, billable searches, exchange currency and unreported usage stay separate', t => {
  const at = Date.parse('2026-11-09T01:00:00Z'); // Monday 09:00 Beijing.
  const store = openUsage(':memory:', { clock: () => at });
  t.after(store.close);
  const deepseek = { vendor: 'deepseek', base: 'https://api.deepseek.com', model: 'deepseek-flash', protocol: 'responses', source: 'chat' };
  store.record({ ...deepseek, usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 200 } } });
  store.record({ ...deepseek, at: at - 24 * 3600_000, usage: { input_tokens: 1000, output_tokens: 100 } });
  store.record({ ...deepseek, model: '网页搜索与抓取', source: 'web', toolCount: 1 });
  store.record({ ...deepseek });
  store.record({ vendor: 'openrouter', base: 'https://openrouter.ai/api/v1', model: 'test/model', protocol: 'responses', source: 'memory',
    usage: { input_tokens: 300, output_tokens: 100, cost: 0.01 } });
  const today = store.summarize(1), week = store.summarize(7);
  assert.deepEqual({ ...today.total, yuan: Number(today.total.yuan.toFixed(9)) }, {
    calls: 4, measured: 2, input: 1300, output: 200, cached: 200, tools: 1, priced: 3, yuan: .007408, usd: .01,
  });
  assert.equal(week.total.calls, 5);
  assert.equal(Number((week.total.yuan - today.total.yuan).toFixed(9)), .0014);
  assert.equal(today.sources.find(row => row.source === 'web').yuan, .005);
});

test('custom yuan rates price prior measured records without treating unavailable usage as free', t => {
  const store = openUsage(':memory:');
  t.after(store.close);
  const connection = { vendor: 'custom', base: 'https://example.test/api', model: 'model-a', protocol: 'chat', source: 'chat' };
  store.record({ ...connection, usage: { prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 250 } } });
  store.record(connection);
  const initial = store.summarize(7, connection);
  assert.equal(initial.total.priced, 0);
  const [{ key }] = initial.editable;
  store.setRate({ key, input: 1, output: 4, cached: 0 }, connection);
  const summary = store.summarize(7);
  assert.equal(summary.total.priced, 1);
  assert.equal(summary.total.yuan, .00275);
  store.setRate({ key, remove: true }, connection);
  assert.equal(store.summarize(7).total.priced, 0);
  assert.deepEqual(normalizeUsage({ input_tokens: 20, output_tokens: 5, cache_creation_input_tokens: 30, cache_read_input_tokens: 50 }, 'anthropic'),
    { input: 100, output: 5, cached: 50, written: 30 });
});

test('a Responses stream records only terminal usage, including an incomplete billed generation', async () => {
  const used = [];
  const usage = { input_tokens: 400, output_tokens: 80 };
  const response = type => new Response(
    'data: ' + JSON.stringify({ type: 'response.created', response: { usage: null } }) + '\n\n' +
    'data: ' + JSON.stringify({ type, response: { usage, output_text: '{"text":"收到。","emotion":"neutral","tone":"soft","intensity":"subtle"}' } }) + '\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  const send = type => reply({ vendor: 'deepseek', model: 'deepseek-flash' }, 'fixture', [{ role: 'user', content: '你好' }],
    async (_url, options) => {
      assert.equal(JSON.parse(options.body).stream, true);
      return response(type);
    }, ['neutral'], { onSpeech() {}, onUsage: data => used.push(data.usage) });
  assert.equal((await send('response.completed')).text, '收到。');
  await assert.rejects(send('response.incomplete'), /完整结束/u);
  assert.deepEqual(used, [usage, usage]);
});

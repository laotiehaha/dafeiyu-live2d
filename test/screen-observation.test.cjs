'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createScreenObservation, screenBudget, PREVIEW_MS } = require('../src/screen-observation');
const { screenModel, readScreen } = require('../src/screen-vision');
const { createScreenWatch } = require('../src/screen-watch');
const { distinctScene, stableScene, sceneEvidence } = require('../src/screen-scenes');

const image = { url: 'data:image/png;base64,aW1hZ2U=', width: 320, height: 200, bytes: 5 };
const config = { base: 'https://api.deepseek.com', vendor: 'deepseek', protocol: 'responses', model: 'deepseek-flash' };
test('only visual questions addressed to the current share leave ordinary conversation', () => {
  const { asksForSharedView } = require('../src/screen-question');
  const { routeCapability } = require('../src/chat-capabilities');
  for (const q of [
    '你看ppt,可靠有保障', '大肥鱼，你看一下 P P T。', '你看看这页幻灯片', '看下我当前的屏幕',
    '你能看到我的屏幕吗', '看看现在的窗口', '你看到了什么', '这是什么？', '画面里写了什么',
    '那这一页呢', '这页讲的什么', '现在屏幕上写的是什么', '帮我看看这个报错', '你看看右上角',
    '现在是什么画面', '你能看清屏幕吗', '说说当前屏幕的内容', '我的屏幕显示了什么', '现在的屏幕显示了什么',
    'PPT讲了什么', '你知道我在看什么嘛', '能帮我看看这页的标题吗', '你看了我共享的屏幕吗', '帮我看一下这上面写着什么',
    '我共享的是什么', '我共享的内容你能看到吗', '现在共享的画面有什么', '你看不看得到我共享的屏幕',
    '你能看见我正在看的东西吗', '我现在干啥呢', '帮我总结一下这页的内容', '帮我看看上面有什么', '这页写了什么',
    '你能看到我现在在干什么吗', '我屏幕上有什么', '你能看到我在干什么吗', '这页PPT讲了什么',
    '看一眼屏幕', '帮我看看这是什么', '你看我这个ppt', 'PPT上写的什么', '那下一页呢', '那这页呢',
    '你能看到吗', '我现在看的是什么', '我在看什么视频', '看看我现在玩的是哪款游戏', '你觉得这个PPT怎么样',
    '你看一下我共享的内容', '你看到的是什么', '你看，我这个PPT', '你看看我这边的PPT', '我在看啥呢',
    '你能看到我现在在干嘛吗', '我现在在干嘛？', '刚才发生了什么？', '屏幕上有几个人', '看看这张图', '你看这个', '能看见吗',
  ]) {
    assert(!routeCapability(q, { settings: {}, now: Date.now }, []), 'command captured ' + q);
    assert(asksForSharedView(q), q);
  }
  for (const q of [
    '帮我写一份PPT大纲', '明天做ppt', '你看这样行不行', '你怎么看这件事', '你看我说得对吧',
    '你看图书馆开门了吗', '你看视频吗', '你看游戏攻略吗', '你看电视吗', '你看图片处理软件哪个好',
    '我在看', '我在做', '我在玩', '我在看电视', '如何打开应用后在屏幕上打字', '你能看到我在想什么吗', '我共享的文档怎么设置权限', '我共享的内容不能上传', '怎么开启屏幕共享',
    '你看下这句话怎么翻译', '你看屏幕不要截图', '我现在该干什么', '这个PPT模板怎么下载', '在屏幕上怎么打字',
    '你能看见我吗', '你看到我了吗', '世界地图上哪个国家最大', '发生了什么', '别再共享了，看看这页PPT',
    '我现在在干嘛不重要', '你看电影吗', '我看了一下屏幕上的时间', '你怎么看PPT这个软件', '我最近在看什么书',
    '我昨天看了一个视频', '打开屏幕共享的方法是什么', '我的屏幕坏了', 'PPT是什么', '屏幕分辨率怎么设置',
    '不要看屏幕，我是问你今天过得怎么样', '别截图，看一下这个报错', '只聊天，你看这页PPT',
    '你不用看我的屏幕', '看看现在几点了', '屏幕上写了什么？不要发图', '停止共享屏幕',
    '如果我说你看屏幕，你会怎么做', '她说“看一下我的屏幕”', '你看这本书了吗', '我刚才说了什么',
    '先别看了，你觉得这个配色如何', '不要联网，看看屏幕', '提醒我看PPT', '那这个呢？', '帮我看一下明天的天气',
  ]) assert.equal(asksForSharedView(q),false,q);
  assert(asksForSharedView('那这个呢？',true));
  assert(asksForSharedView('发生了什么',true));
  assert(!asksForSharedView('那明天呢？',true));
});

const fixture = (options = {}) => {
  let enabled = true, clock = 1000, used = 0;
  const source = { id: 'window:7:0', name: '测试窗' };
  const obs = createScreenObservation({
    settings: () => ({ enabled, limit: 2, destination: 'DeepSeek' }),
    budget: { status: limit => ({ used, manualRemaining: limit - used }), reserve: () => { used++; } },
    list: async () => [source],
    capture: async selected => { assert.equal(selected.id, source.id); return image; },
    changed: () => {}, now: () => clock, ...options,
  });
  return { obs, disable: () => { enabled = false; obs.revoke(); }, elapsed: ms => { clock += ms; },
    async select() { return (await obs.refresh())[0].id; } };
};

test('display shortcut pins the requested monitor with automatic commentary and no initial upload or quota use', async () => {
  const displays = [
    { id: 'screen:9:0', name: 'Main', display_id: '41' },
    { id: 'screen:2:0', name: 'Second', display_id: '99' },
  ];
  let opens = 0, closes = 0;
  const { obs } = fixture({
    list: async kind => { assert.equal(kind,'screen'); return displays; },
    capture: async () => assert.fail('no separate preview capture'),
    open: async source => {
      opens++;
      assert.equal(source.id, 'screen:2:0');
      assert.equal(source.displayId, '99');
      return { read: async () => image, close: () => { closes++; } };
    }
  });
  await assert.rejects(obs.startDisplay(12), /显示器/);
  await assert.rejects(obs.startDisplay(-1), /显示器/);
  assert.equal(opens,0);
  try {
    assert.equal(await obs.startDisplay(99, { automatic: true }), true);
    const { watch, quota, previewId } = obs.state();
    assert.equal(watch.title,'显示器 2 · Second');
    assert.equal(watch.starting,false);
    assert.equal(watch.automatic,true);
    obs.watchMode(false);
    assert.equal(obs.state().watch.automatic,false);
    assert.equal(watch.until, 1000 + 30 * 60_000);
    assert.equal(quota.used,0);
    assert.equal(previewId,undefined);
    assert.equal(obs.watchView(0).url,image.url);
    assert.equal(opens,1);
    obs.displayRemoved(41);
    assert.equal(obs.sharing,true);
    obs.displayRemoved(99);
    assert.equal(obs.sharing,false);
    assert.match(obs.state().notice,/已断开/);
  } finally { obs.revoke(); }
  assert.equal(closes,1);
  assert.equal(obs.watchView(0),undefined);
});

test('early scene waits for the manual look gap without starting a 30-second commentary cooldown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 1000, pixel = 20;
  const attempts = [], sent = [];
  const { obs } = fixture({
    now: () => clock,
    list: async () => [{ id:'screen:5:0', name:'Monitor', display_id:'7' }],
    open: async () => ({ read: async () => ({ ...image, sample: new Uint8ClampedArray(32).fill(pixel) }), close() {} }),
    budget: {
      status: () => ({ manualRemaining: 1, automaticRemaining: 1 }),
      remainingGap: gap => Math.max(0, gap - clock),
      reserve(_limit, { gap }) {
        attempts.push(clock);
        if (clock < gap) throw Error('gap');
      },
    },
    canWatchReply: () => true,
    prepareWatchReply: () => request => sent.push(request),
  });
  const advance = async ms => {
    clock += ms;
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
  };
  try {
    await obs.startDisplay(7, { automatic: true });
    pixel = 180;
    await advance(1000);
    await advance(250);
    await advance(250);
    assert.deepEqual(attempts, []);
    await advance(5500);
    assert.deepEqual(attempts, [8000]);
    assert.equal(sent[0].automatic, true);
    assert(sent[0].earlier);
  } finally { obs.revoke(); }
});

test('cancel during shortcut discovery or first frame never starts a late share', async () => {
  const sources = [{ id:'screen:5:0', name:'Monitor', display_id:'7' }];
  let unlist, unblock, opened = 0, closed = 0;
  const { obs, disable } = fixture({
    list: () => new Promise(resolve => { unlist = () => resolve(sources); }),
    open: async () => {
      opened++;
      return { read: () => new Promise(resolve => { unblock = () => resolve(image); }), close: () => { closed++; } };
    },
  });
  const listing = obs.startDisplay(7);
  assert.equal(obs.sharing,true);
  assert.throws(() => obs.watchAsk('这是什么'), /尚未就绪/);
  obs.revoke();
  unlist();
  assert.equal(await listing,false);
  assert.equal(opened,0);
  const starting = obs.startDisplay(7);
  unlist();
  await new Promise(setImmediate);
  assert.equal(obs.state().watch.starting,true);
  obs.revoke();
  unblock();
  assert.equal(await starting,false);
  assert.equal(closed,1);
  assert.equal(obs.sharing,false);
  assert.equal(obs.watchView(0),undefined);
  disable();
  await assert.rejects(obs.startDisplay(7), /开启/);
  assert.equal(opened,1);
});

test('disabled capture and stale or expired previews cannot reserve or send', async () => {
  const { obs, select, elapsed, disable } = fixture();
  const selection = await select();
  const old = await obs.preview(selection);
  assert.equal(obs.state().quota.used, 0);
  assert(!JSON.stringify(obs.state()).includes(image.url));
  const replacement = await obs.preview(selection);
  assert.throws(() => obs.consume(old.id, ''), /失效/u);
  elapsed(PREVIEW_MS);
  assert.throws(() => obs.consume(replacement.id, ''), /失效/u);
  disable();
  await assert.rejects(obs.refresh(), /开启/u);
  assert.equal(obs.state().quota.used, 0);
});

test('preview is single-use; a cancelled response cannot update later state', async () => {
  const { obs, select } = fixture();
  const selection = await select();
  const first = await obs.preview(selection);
  const { task, image: sent, question } = obs.consume(first.id, '  港口编号？ ');
  assert.equal(sent, first.url);
  assert.equal(question, '港口编号？');
  assert.throws(() => obs.consume(first.id, ''), /失效/u);
  assert.equal(obs.state().quota.used, 1);
  obs.revoke();
  assert.equal(task.controller.signal.aborted, true);
  assert.notEqual((await obs.refresh())[0].id, selection);
  obs.deliver(task, 'late visual text');
  obs.finish(task, 'late error');
  assert.equal(obs.state().answer, '');
  assert.equal(obs.state().error, '');
});

test('late frame is discarded after selection cancellation even if capture resolves', async () => {
  let resolve, signal;
  const { obs, select } = fixture({ capture: (_source, abort) => { signal = abort; return new Promise(done => { resolve = done; }); } });
  const pending = obs.preview(await select());
  obs.revoke(false);
  assert.equal(signal.aborted, true);
  resolve(image);
  await assert.rejects(pending, /已取消/u);
  assert.equal(obs.state().previewId, undefined);
});

test('visual quota reserves manual requests, carries forward legacy usage and resets by local day', () => {
  const folder = fs.mkdtempSync(path.join(__dirname, '.tmp-screen-quota-'));
  const file = path.join(folder, 'usage.json');
  let now = new Date(2026, 10, 7, 20).getTime();
  const budget = () => screenBudget(file, () => now);
  try {
    fs.writeFileSync(file, JSON.stringify({ lastAt: now, count: 1 }));
    assert.deepEqual(budget().status(5), { used: 1, manualUsed: 0, automaticUsed: 0, legacyUsed: 1,
      automaticLimit: 2, manualRemaining: 4, automaticRemaining: 1 });
    assert.throws(() => budget().reserve(5, { automatic: true }), /8 秒/u);
    now += 8_000;
    budget().reserve(5, { automatic: true });
    assert.equal(budget().status(5).automaticRemaining, 0);
    assert.throws(() => budget().reserve(5, { automatic: true }), /今日主动陪看上限/u);
    assert.throws(() => budget().reserve(5, { gap: 2000 }), /2 秒/u);
    for (let i = 0; i < 3; i++) {
      now += 2000;
      budget().reserve(5, { gap: 2000 });
    }
    assert.deepEqual(budget().status(5), { used: 5, manualUsed: 3, automaticUsed: 1, legacyUsed: 1,
      automaticLimit: 2, manualRemaining: 0, automaticRemaining: 0 });
    assert.throws(() => budget().reserve(5), /今日看图上限/u);
    now = new Date(2026, 10, 8).getTime();
    assert.equal(budget().status(5).used, 0);
    assert.equal(budget().status(5).automaticRemaining, 2);
    assert.throws(() => budget().reserve(1, { automatic: true }), /今日主动陪看上限/u);
    budget().reserve(1);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { lastAt: now, count: 1, manual: 1, automatic: 0 });
    fs.writeFileSync(file, JSON.stringify({ lastAt: now, count: 1, manual: 1, automatic: 1 }));
    assert.equal(budget().status(2), null);
    assert.throws(() => budget().reserve(2), /无法读取/u);
  } finally { if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(folder); }
});

test('vision submits one current question and exact image to official Responses, without tools or saved history', async () => {
  assert.equal(screenModel({ ...config, base: 'https://localhost' }), null);
  assert.equal(screenModel({ ...config, protocol: 'chat' }), null);
  let calls = 0;
  const result = await readScreen(screenModel(config), 'fixture', image.url, '读一下编号', {
    signal: new AbortController().signal, moods: ['neutral', 'happy'],
    fetcher: async (url, opts) => {
      calls++;
      assert.equal(url, 'https://api.deepseek.com/responses');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.credentials, 'omit');
      const body = JSON.parse(opts.body);
      assert.equal(body.store, false);
      assert(!Object.hasOwn(body, 'tools'));
      assert.deepEqual(body.input, [{ role: 'user', content: [
        { type: 'input_text', text: '读一下编号' }, { type: 'input_image', image_url: image.url, detail: 'original' },
      ] }]);
      return { ok: true, json: async () => ({ status: 'completed', output_text: '{"text":"看到了！","emotion":"happy","tone":"tearful","intensity":"normal"}' }) };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.text, '看到了！');
  assert.equal(result.tone, 'natural');
});

test('watch serializes an explicit question behind a local sample and drops it if the session ends', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release, localSignal;
  const sent = [];
  const source = { id: 'window:1:0', name: '测试窗' };
  const baseline = new Uint8ClampedArray(32).fill(20);
  const watch = createScreenWatch({
    list: async () => [source], now: () => 1000, interval: 8,
    open: async (_source, signal) => {
      localSignal = signal;
      return { close() {}, read: async sampleOnly => {
        assert.equal(sampleOnly, true);
        return new Promise(resolve => { release = resolve; });
      } };
    },
    ready: () => true, submit: (...args) => sent.push(args), update() {},
    end() { watch.stop(); },
  });
  await watch.start(source, { ...image, sample: baseline }, 1000, { automatic: true, minutes: 15 });
  t.mock.timers.tick(8);
  const request = watch.ask('刚刚发生了什么？');
  const stopped = assert.rejects(request, /陪看已结束/u);
  t.mock.timers.tick(15 * 60_000);
  assert.equal(localSignal.aborted, true);
  release({ sample: new Uint8ClampedArray(32).fill(150) });
  await stopped;
  assert.equal(watch.state(), undefined);
  assert.equal(sent.length, 0);
});

test('quiet watch retains a changed frame locally and sends the ordered comparison only on demand', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 1000;
  const source = { id: 'window:1:0', name: '测试窗' };
  const initial = { ...image, sample: new Uint8ClampedArray(32).fill(20) };
  const latest = { ...image, url: 'later fixture', sample: new Uint8ClampedArray(32).fill(130) };
  const sent = [];
  const watch = createScreenWatch({
    list: async () => [source],
    open: async () => ({ read: async () => latest, close() {} }),
    now: () => clock, interval: 8, ready: () => true, submit: (...args) => sent.push(args),
    update() {}, end() { watch.stop(); },
  });
  await watch.start(source, initial, clock, { automatic: false, minutes: 15 });
  clock += 2600;
  t.mock.timers.tick(8);
  await new Promise(setImmediate);
  assert.equal(watch.latest(1000).url, latest.url);
  assert.equal(sent.length, 0);
  clock += 3000;
  await watch.ask('刚才发生了什么？');
  assert.equal(sent[0][0].url, latest.url);
  assert.equal(sent[0][2].earlier.url, initial.url);
  watch.record(sent[0][2].sessionId, '刚才发生了什么？', '画面变化了。', false);
  await watch.ask('你看到了什么？');
  assert.equal(sent[1][2].context[0].text, '画面变化了。');
  assert.equal(sent[1][2].earlier, undefined);
  assert.equal(watch.recentQuestion, true);
  watch.changeTopic();
  assert.equal(watch.recentQuestion, false);
  watch.stop();
});

test('game evidence only follows retrospective questions in the same share and offers one brief reaction', async () => {
  let clock = 1000;
  const source = { id: 'window:1:0', name: '测试游戏' };
  const frame = { ...image, sample: new Uint8ClampedArray(32).fill(20) };
  const sent = [];
  const watch = createScreenWatch({
    list: async () => [source], open: async () => ({ read: async () => frame, close() {} }),
    now: () => clock, ready: () => true, submit: (_frame, _question, options) => sent.push(options),
    update() {}, end() { watch.stop(); },
  });
  const start = () => watch.start(source, frame, clock, { automatic: false, minutes: 15 });
  const scene = sceneEvidence('result', '结算页显示胜利，比分 3:2');
  await start();
  try {
    await watch.ask('现在是什么画面？');
    const id = sent.at(-1).sessionId;
    assert.equal(watch.acceptScene(id, null, clock, 'happy'), false);
    assert.equal(watch.acceptScene(id, scene, clock, 'excited'), true);
    assert.equal(watch.acceptScene(id, scene, clock, 'excited'), false);
    clock += 5000;
    await watch.ask('那局怎么赢的？');
    assert.deepEqual(sent.at(-1).events, [{ kind: 'result', evidence: scene.evidence, at: 1000 }]);
    assert.equal(sent.at(-1).reaction, 'bright');
    watch.record(id, '那局怎么赢的？', '结算时显示 3:2。', false, sent.at(-1).contextAt);
    await watch.ask('刚才的比分？');
    assert.equal(sent.at(-1).reaction, undefined);
    const warning = sceneEvidence('warning', '对局中出现断开连接提示');
    assert.equal(watch.acceptScene(id, warning, clock, 'sad'), true);
    await watch.ask('现在还有什么？');
    assert.deepEqual(sent.at(-1).events, []);
    assert.equal(sent.at(-1).reaction, undefined);
    await watch.ask('刚才出什么问题了？');
    assert.equal(sent.at(-1).events.length, 2);
    assert.equal(sent.at(-1).reaction, undefined, 'a new topic dismisses the reaction');
    assert.equal(watch.recentQuestion, true);
    clock += 90_001;
    assert.equal(watch.recentQuestion, false);
    await watch.ask('刚才怎么赢的？');
    assert.deepEqual(sent.at(-1).events, []);
    assert.deepEqual(sent.at(-1).context, []);
    await start();
    assert.equal(watch.acceptScene(id, scene, clock, 'happy'), false);
    await watch.ask('刚才发生了什么？');
    assert.notEqual(sent.at(-1).sessionId, id);
    assert.deepEqual(sent.at(-1).events, []);
  } finally { watch.stop(); }
});

test('turning off automatic commentary while the next frame is being read prevents sending it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 1000, release;
  const source = { id: 'window:1:0', name: '测试游戏' };
  const before = { ...image, sample: new Uint8ClampedArray(32).fill(20) };
  const after = { ...image, sample: new Uint8ClampedArray(32).fill(160) };
  const sent = [];
  const watch = createScreenWatch({
    list: async () => [source], now: () => clock, interval: 8,
    open: async () => ({ close() {}, read: async low => low ? after : new Promise(resolve => { release = resolve; }) }),
    ready: () => true, submit: (...args) => sent.push(args), update() {}, end() { watch.stop(); },
  });
  await watch.start(source, before, clock, { automatic: true, minutes: 15 });
  try {
    for (let i = 0; i < 2; i++) {
      clock += 100;
      t.mock.timers.tick(8);
      await new Promise(setImmediate);
    }
    assert.equal(typeof release, 'function');
    watch.setAutomatic(false);
    release(after);
    await new Promise(setImmediate);
    assert.equal(sent.length, 0);
  } finally { watch.stop(); }
});

test('scene gate waits for a stable new view and notices a small persistent dialog', () => {
  const still = new Uint8ClampedArray(32 * 18 * 4).fill(25);
  const scene = still.map(() => 150);
  const motion = still.map((n, i) => i < still.length / 2 ? 190 : n);
  const dialog = still.slice();
  for (let row = 6; row < 12; row++) dialog.fill(150, (row * 32 + 8) * 4, (row * 32 + 13) * 4);
  const flicker = still.slice();
  flicker.fill(180, 0, 8);
  assert.equal(stableScene(still, still, scene), null);
  assert.equal(stableScene(still, scene, still), null);
  assert.equal(stableScene(still, scene, motion), null);
  assert.equal(stableScene(still, scene, scene), 'scene');
  assert.equal(stableScene(still, dialog, dialog), 'region');
  assert.equal(stableScene(still, flicker, flicker), null);
  assert.equal(distinctScene(still, dialog), true);
  assert.equal(sceneEvidence('none', '错误 A-1'), null);
  assert.equal(sceneEvidence('warning', '　错误 A-1。').key, sceneEvidence('warning', '错误a1').key);
});

test('only an automatic vision response with reviewable evidence produces a scene', async () => {
  const read = (reply, change = 'region') => readScreen(screenModel(config), 'fixture', image.url, '陪看', {
    signal: new AbortController().signal, moods: ['neutral'], automatic: true, change,
    fetcher: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      assert(body.text.format.schema.required.includes('sceneEvidence'));
      assert.match(body.input[0].content[1].text, /局部画面/u);
      return { ok: true, json: async () => ({ status: 'completed', output_text: JSON.stringify({ text: '看到了', ...reply }) }) };
    },
  });
  assert.equal((await read({ sceneKind: 'none', sceneEvidence: '' })).scene, null);
  assert.equal((await read({ sceneKind: 'warning', sceneEvidence: '' })).scene, null);
  assert.deepEqual((await read({ sceneKind: 'warning', sceneEvidence: '连接中断 · E-42' })).scene,
    { kind: 'warning', key: '连接中断e42', evidence: '连接中断 · E-42' });
});

test('a game follow-up sends bounded event evidence alongside two ordered frames in one request', async () => {
  let calls = 0;
  const earlier = { url: 'earlier fixture', at: 9000 };
  await readScreen(screenModel(config), 'fixture', image.url, '刚才怎么输的？', {
    signal: new AbortController().signal, moods: ['neutral'], earlier, currentAt: 21000, reaction: 'care',
    events: [{ kind: 'result', evidence: '结算页显示战败 0:2', at: 12000 }],
    fetcher: async (_url, opts) => {
      calls++;
      const body = JSON.parse(opts.body);
      const content = body.input[0].content;
      assert.deepEqual(content.filter(item => item.type === 'input_image').map(item => item.image_url), [earlier.url, image.url]);
      assert.match(content[1].text, /"secondsAgo":9.*战败 0:2/u);
      assert.match(content[1].text, /不能推断输赢的原因.*\n.*稍微关切一点/u);
      assert(!body.store);
      return { ok: true, json: async () => ({ status: 'completed', output_text: '{"text":"刚才只看到结算是 0:2，怎么输的那段没看清。"}' }) };
    },
  });
  assert.equal(calls, 1);
});

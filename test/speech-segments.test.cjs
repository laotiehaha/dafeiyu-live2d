'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { beginDelivery, nextPart, advance } = require('../src/reply-progress');

test('R4 resumes a text fallback on a visual page boundary and handles a second interruption',()=>{
  const draft='第一段。🐳 第二段。第三段。';
  const p=beginDelivery(draft);
  nextPart(p,'第一段。','first',true);
  advance(p,'first','ended');
  nextPart(p,'🐳 第二段。第三段。','second',false);
  advance(p,'second','shown',2);
  const q=beginDelivery(draft,p);
  nextPart(q,'第二段。','retry',true);
  assert(!advance(q,'second','shown',5));
  advance(q,'retry','shown',4);
  assert.equal(draft.slice(q.shown),'第三段。');
  assert.equal(draft.slice(q.resume).trim(),'第二段。第三段。');
  advance(q,'retry','ended');
  assert.equal(draft.slice(q.resume),'第三段。');
});

test('R4 progress rejects obsolete and duplicate callbacks across pages and interrupted clips', () => {
  const p = beginDelivery('鲸鱼。接着聊。');
  nextPart(p,'鲸鱼。','a',true);
  assert(advance(p,'a','started'));
  assert(advance(p,'a','shown',2));
  assert(!advance(p,'a','shown',1));
  assert(!advance(p,'a','shown',9));
  assert.equal(p.resume,0);
  assert(advance(p,'a','ended'));
  assert(!advance(p,'a','ended'));
  nextPart(p,'接着聊。','b',false);
  assert(!advance(p,'a','shown',3));
  assert(!advance(p,'b','ended'));
  assert(advance(p,'b','shown',2));
  assert.deepEqual([p.shown,p.started,p.played,p.resume],[5,3,3,5]);
});
const { headBoundary, speechSegments, speechQueue } = require('../src/speech-segments');
const { installSpeechRenderer } = require('../src/speech-renderer');
const { readResponses } = require('../src/chat-stream');
const { addCosyPause, cosyProsody } = require('../src/cosy-prosody');
const { analyzeVoice, splitChatText } = require('../src/chat-choreography');
const chat = require('../src/chat');
const text = '主人，我把桌上的便签都排好了，待会儿就从最要紧的那件事开始做吧。今天这些事情我们一件一件慢慢来，忙累了就歇一会儿。最后这一句也会完整地说完。';
function response(output, { bad = false, terminal = true } = {}) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < output.length; i += 3) controller.enqueue(encoder.encode('event: response.output_text.delta\ndata: ' + JSON.stringify({ type: 'response.output_text.delta', delta: output.slice(i, i + 3) }) + '\n\n'));
    if (terminal) controller.enqueue(encoder.encode('data: ' + JSON.stringify({ type: bad ? 'response.incomplete' : 'response.completed', response: { output: [{ content: [{ type: 'output_text', text: output }] }] } }) + '\n\n'));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}
test('segments preserve every character, merge short greetings and keep display-page identity', () => {
  const pages = [text, '后面一页还有一句。'];
  const parts = speechSegments(pages);
  assert.equal(parts.map(p => p.text).join(''), pages.join(''));
  assert(parts[0].text.length >= 24 && parts[0].text.length <= 54);
  assert.equal(parts[0].append, false); assert.equal(parts[1].append, true);
  assert.equal(parts[1].page, 0); assert.equal(parts[2].page, 1);
  assert.equal(speechSegments(['主人，我在呢。']).length, 1);
  assert.equal(speechSegments(pages, false).length, 2);
});
test('unsafe quoted, numeric, URL and unbroken text is retained whole, with grapheme-safe boundaries', () => {
  for (const body of ['“' + '不在引号里强拆，'.repeat(12) + '”', 'https://example.com/' + 'a'.repeat(80), '1,234,567,890'.repeat(8), '🙂'.repeat(90)]) assert.equal(headBoundary(body), null);
  const sample = '主人，' + '👩‍💻'.repeat(25) + '，接着说完整的话。';
  assert(!headBoundary(sample)?.endsWith('\u200d'));
});
test('bubble size cannot create an audio boundary inside a sentence', () => {
  const greeting = '好呀。\n';
  const sentence = '主人，' + '把桌上的便签收好，再把今天要做的事情写下来，'.repeat(6) + '就能安心休息了。';
  const quote = '她问：“这行吗？再看一眼吧。”然后就走了。';
  const pages = splitChatText(greeting + sentence + quote, part => part.length <= 20);
  assert.deepEqual(pages, [greeting, sentence, quote]);
  assert.deepEqual(speechSegments(pages).map(part => part.text), pages);
  assert.equal(headBoundary(sentence), null);
  const oversized = '继续说，'.repeat(121) + '最后一句。';
  const fallback = splitChatText(oversized, () => false);
  assert.equal(fallback.join(''), oversized);
  assert(fallback[0].endsWith('，') && fallback.every(part => [...part].length <= 400));
});
test('bounded queue prefetches one fragment, never repeats synthesis, cancels and consumes late rejection', async () => {
  const calls = [], resolves = [], turn = new AbortController();
  const q = speechQueue([{ text: 'a' }, { text: 'b' }, { text: 'c' }], async (part, signal) => {
    calls.push(part.text); return new Promise((resolve, reject) => { resolves.push(resolve); signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }); });
  }, turn.signal);
  const first = q.take(); await Promise.resolve(); assert.deepEqual(calls, ['a']);
  resolves[0]({ wav: 1 }); await first; await Promise.resolve(); assert.deepEqual(calls, ['a', 'b']);
  q.close(); await new Promise(r => setTimeout(r, 5)); assert.deepEqual(calls, ['a', 'b']);
  await assert.rejects(q.take(), /abort/i);
});
test('audio-time mouth keeps authored ownership and stops on pause', () => {
  let drive; const values = new Map();
  const audio = { currentTime: 1, paused: false, ended: false, events: {}, addEventListener(k, fn) { this.events[k] = fn; } };
  const engine = { params: new Map([['ParamMouthOpenY', {}]]), managed: new Set(), physicsOutputs: new Set(), pipeline: { add(_name, _order, fn) { drive = fn; } } };
  const w = { __stageEngine: engine }; installSpeechRenderer(w); assert(w.__petSpeechReady());
  w.__petSpeechMouth(audio, 1, [{ at: 0, duration: 2, frames: [{ time: 0, values: { ParamMouthOpenY: 0 } }, { time: 2, values: { ParamMouthOpenY: 1 } }] }], 1);
  const context = { explicit: new Set(), set: (id, v) => values.set(id, v) };
  drive(context); assert.equal(values.get('ParamMouthOpenY'), .5);
  values.clear(); drive(context); assert.equal(values.size, 0, 'author track blocks speech opening');
  context.explicit.clear(); context.explicit.add('JawOpen'); drive(context); assert.equal(values.size, 0, 'native jaw pose owns the mouth too');
  context.explicit.clear(); audio.events.pause(); drive(context); assert.equal(values.size, 0);
});
test('CosyVoice timing inserts quiet without dropping original speech, and the mouth uses the final clock', () => {
  const rate = 8000;
  const wav = Buffer.alloc(44 + rate * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  const quietStart = 44 + rate * 0.4 * 2, quietEnd = 44 + rate * 0.6 * 2;
  for (let i = 44; i < wav.length; i += 2) {
    if (i < quietStart || i >= quietEnd) wav.writeInt16LE(i % 4 ? 12000 : -12000, i);
  }
  const profile = cosyProsody('shy', 'hesitant', true);
  const adjusted = addCosyPause(wav, profile);
  const inserted = rate * profile.pauseMs / 1000 * 2;
  assert.equal(adjusted.length - wav.length, inserted);
  assert.deepEqual(adjusted.subarray(44, quietStart), wav.subarray(44, quietStart));
  assert.deepEqual(adjusted.subarray(quietEnd + inserted), wav.subarray(quietEnd));
  assert(adjusted.subarray(quietStart, quietEnd + inserted).every(byte => byte === 0));
  const timing = analyzeVoice(adjusted, profile.rate);
  assert.equal(timing.duration, 1.155 / profile.rate);
  assert(timing.pauses.some(pause => pause.end - pause.start > 0.35));
  assert.equal(addCosyPause(wav, cosyProsody('shy', 'hesitant', false)), wav);
  const continuous = Buffer.from(wav);
  for (let i = quietStart; i < quietEnd; i += 2) continuous.writeInt16LE(12000, i);
  assert.equal(addCosyPause(continuous, profile), continuous, 'no gap means no samples are altered');
  assert.equal(cosyProsody('sad', 'serious', true).conditioning, 'sad');
  assert.equal(cosyProsody('shy', 'drowsy', true).rate, 0.85);
});
test('Responses stream requires a successful matching terminal and preserves final punctuation', async () => {
  const output = JSON.stringify({ emotion: 'happy', tone: 'bright', intensity: 'normal', text });
  let progress = 0;
  const result = await readResponses(response(output), () => progress++);
  assert.equal(result.output[0].content[0].text, output); assert(progress > 1);
  await assert.rejects(readResponses(response(output, { terminal: false })), /终止/);
  await assert.rejects(readResponses(response(output, { bad: true })), /完整/);
});
test('Responses completes at the semantic terminal even if the transport remains open', async () => {
  let cancelled = false;
  const terminal = { type: 'response.completed', response: { output_text: 'done' } };
  const stream = new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(terminal) + '\n\n')); }, cancel() { cancelled = true; } }), { headers: { 'Content-Type': 'text/event-stream' } });
  let timer;
  try {
    const result = await Promise.race([readResponses(stream), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('waited for EOF')), 300); })]);
    assert.equal(result.output_text, 'done'); assert(cancelled);
  } finally { clearTimeout(timer); }
});
test('chat previews only a validated head, once, with no extra model requests or early body display', async () => {
  const previews = [], bodies = [];
  const result = await chat.reply({ vendor: 'deepseek', model: 'deepseek-flash', webSearch: false }, 'fake', [{ role: 'user', content: '讲几句。' }], async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return response(JSON.stringify({ emotion: 'happy', tone: 'bright', intensity: 'normal', text }));
  }, ['neutral', 'happy'], { onSpeech: (head, tags) => previews.push({ head, tags }) });
  assert.equal(bodies.length, 1); assert.equal(bodies[0].stream, true);
  assert.equal(previews.length, 1); assert(text.startsWith(previews[0].head));
  assert.deepEqual(previews[0].tags, { emotion: 'happy', tone: 'bright', intensity: 'normal' });
  assert.equal(result.text, text);
});
test('tools-enabled chat retains the complete-response path even when a preview callback is supplied', async () => {
  let body, previews = 0;
  await chat.reply({ vendor: 'deepseek', webSearch: true }, 'fake', [{ role: 'user', content: '查一下今天上海的天气' }], async (_url, options) => {
    body = JSON.parse(options.body); return { ok: true, json: async () => ({ output_text: JSON.stringify({ text: '主人，我在呢。', emotion: 'neutral', tone: 'natural', intensity: 'subtle' }) }) };
  }, ['neutral'], { onSpeech: () => previews++ });
  assert.equal(body.stream, undefined); assert.equal(previews, 0);
});
test('a provider that ignores stream still completes through its JSON response without a retry', async () => {
  let calls = 0, previews = 0;
  const result = await chat.reply({ vendor: 'deepseek', webSearch: false }, 'fake', [{ role: 'user', content: '聊聊吧' }], async () => {
    calls++; return { ok: true, json: async () => ({ output_text: JSON.stringify({ text: '主人，我在呢。', emotion: 'neutral', tone: 'natural', intensity: 'subtle' }) }) };
  }, ['neutral'], { onSpeech: () => previews++ });
  assert.equal(result.text, '主人，我在呢。'); assert.equal(calls, 1); assert.equal(previews, 0);
});
test('different final text cannot validate previously streamed speech', async () => {
  const stream = new Response('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'old' }) + '\n\ndata: ' + JSON.stringify({ type: 'response.completed', response: { output_text: 'new' } }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  await assert.rejects(readResponses(stream), /不一致/);
});
test('cancelling after a valid preview stops the stream and never requests metadata or emits more previews', async () => {
  const cancel = new AbortController(); let calls = 0, previews = 0;
  const output = JSON.stringify({ emotion: 'happy', tone: 'bright', intensity: 'normal', text });
  const promise = chat.reply({ vendor: 'deepseek', webSearch: false }, 'fake', [{ role: 'user', content: '聊聊吧' }], async () => {
    calls++;
    return new Response(new ReadableStream({ start(controller) {
      cancel.signal.addEventListener('abort', () => controller.error(Error('cancelled')));
      controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: output.slice(0, -2) }) + '\n\n'));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  }, ['neutral', 'happy'], { onSpeech: () => { previews++; cancel.abort(); } });
  await assert.rejects(promise, /cancelled/); assert.equal(previews, 1); assert.equal(calls, 1);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summary, sseDecoder, fieldsSoFar, wavInfo } = require('../scripts/lib/speech-probe.cjs');

test('SSE handles every byte split, UTF-8, CRLF, comments and multiline data', () => {
  const bytes = Buffer.from(': ping\r\nevent: response.output_text.delta\r\ndata: {"delta":"主人"}\r\ndata: second\r\n\r\nevent: response.completed\ndata: {}\n\n');
  for (let split = 0; split <= bytes.length; split++) {
    const events = [], decoder = sseDecoder(e => events.push(e));
    decoder.push(bytes.subarray(0, split)); decoder.push(bytes.subarray(split)); decoder.end();
    assert.deepEqual(events, [{ event: 'response.output_text.delta', data: '{"delta":"主人"}\nsecond' }, { event: 'response.completed', data: '{}' }]);
  }
});
test('SSE rejects oversized events and does not accept an unterminated event', () => {
  const events = [], decoder = sseDecoder(e => events.push(e), 8);
  decoder.push(Buffer.from('data: {}')); decoder.end(); assert.equal(events.length, 0);
  assert.throws(() => sseDecoder(() => {}, 8).push(Buffer.from('data: 123456789\n')), /limit/);
});
test('partial JSON does not mistake quoted field names for metadata', () => {
  assert.deepEqual(fieldsSoFar('{"text":"他说\\"emotion\\":\\"sad\\"。","emotion":"happy","tone":"sof'), {
    text: { value: '他说"emotion":"sad"。', complete: true }, emotion: { value: 'happy', complete: true },
  });
  assert.deepEqual(fieldsSoFar('{"text":"主人\\u4f'), { text: { value: '主人', complete: false } });
  assert.deepEqual(fieldsSoFar('{"emotion":"happy","tone":"soft","intensity":"normal","text":"嗯。'), {
    emotion: { value: 'happy', complete: true }, tone: { value: 'soft', complete: true },
    intensity: { value: 'normal', complete: true }, text: { value: '嗯。', complete: false },
  });
});
test('small sample statistics report median and slowest rather than invented percentiles', () => {
  assert.deepEqual(summary([100, 500, 200]), { n: 3, median: 200, slowest: 500 });
  assert.deepEqual(summary([100, 200]), { n: 2, median: 150, slowest: 200 });
  assert.deepEqual(summary([]), { n: 0 });
});
test('WAV measurement validates complete PCM length', () => {
  const wav = require('../src/dashscope').pcmToWav(Buffer.alloc(48000), 24000);
  assert.equal(wavInfo(wav).audioMs, 1000);
  assert.throws(() => wavInfo(wav.subarray(0, 45)), /Truncated/);
});

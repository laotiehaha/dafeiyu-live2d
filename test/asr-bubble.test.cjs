'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { bubbleText, mergeSegment, endsSentence, pauseBranch, shouldPaintPartial, GAP_MS, IDLE_MS } = require('../src/asr-bubble');
const { createVoiceBargeProbe, playbackFloor } = require('../src/voice-barge');

test('插话需要 VAD 和持续人声，单个响声和参考回声都不会停播', () => {
  const probe = createVoiceBargeProbe();
  const reference = { startedAt: 0, step: 0.04, levels: Array(20).fill(0.2) };
  const floor = playbackFloor(reference, 400, 0.5);
  for (const rms of [0.09, 0.1, 0.095]) probe.frame(rms, floor);
  probe.speech();
  assert.equal(probe.ready(), false);
  probe.frame(0.22, floor);
  assert.equal(probe.ready(), false, '一个短峰值不能接管');
  probe.reset();
  for (const rms of [0.2, 0.18, 0.15]) probe.frame(rms, floor);
  assert.equal(probe.ready(), false, '只有能量也不能接管');
  probe.speech();
  assert.equal(probe.ready(), true);
  probe.reset();
  assert.equal(probe.ready(), false, '上一段证据不能带入下一段');
});

test('气泡三态各有文案，暂定不会伪装成识别结果', () => {
  assert.equal(bubbleText('listening'), '正在听…');
  assert.equal(bubbleText('partial', '明天上午'), '暂定：明天上午');
  assert.equal(bubbleText('partial'), '正在听…');
  assert.equal(bubbleText('final', '明天上午九点。'), '识别到：明天上午九点。');
  assert.equal(bubbleText('failed'), '没有识别到语音，请再试一次');
});

test('短停顿拼接：中文直接连，英文数字之间补空格', () => {
  assert.equal(mergeSegment('', '好呀'), '好呀');
  assert.equal(mergeSegment('好呀', ''), '好呀');
  assert.equal(mergeSegment('明天上午九点', '去公司'), '明天上午九点去公司');
  assert.equal(mergeSegment('明天上午九点，', '去公司'), '明天上午九点，去公司');
  assert.equal(mergeSegment('打开', 'VS Code'), '打开 VS Code');
  assert.equal(mergeSegment('我已经', '写完了。'), '我已经写完了。');
});

test('句尾判断只认完整标点', () => {
  assert.equal(endsSentence('我先走了。'), true);
  assert.equal(endsSentence('真的吗？'), true);
  assert.equal(endsSentence('等一下，'), false);
  assert.equal(endsSentence(''), false);
});

test('短停顿走 wait，等够 700 ms 走 submit', () => {
  assert.equal(pauseBranch({ resumed: true, waitedMs: 50 }), 'wait');
  assert.equal(pauseBranch({ resumed: false, waitedMs: GAP_MS - 1 }), 'wait');
  assert.equal(pauseBranch({ resumed: false, waitedMs: GAP_MS }), 'submit');
});

test('长时间无声走 idle，没有待提交内容时不误报', () => {
  assert.equal(pauseBranch({ hasPending: true, waitedMs: 10, silenceMs: IDLE_MS }), 'idle');
  assert.equal(pauseBranch({ hasPending: false, waitedMs: 10, silenceMs: IDLE_MS }), 'wait');
});

test('暂定文字重复或来得太快就不重画', () => {
  assert.equal(shouldPaintPartial('', '明天', 400), true);
  assert.equal(shouldPaintPartial('明天', '明天', 900), false);
  assert.equal(shouldPaintPartial('明天', '明天上午', 120), false);
  assert.equal(shouldPaintPartial('明天', '明天上午', 300), true);
  assert.equal(shouldPaintPartial('明天', '', 900), false);
});

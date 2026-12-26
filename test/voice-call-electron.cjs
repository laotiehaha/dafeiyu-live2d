'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { BrowserWindow, powerMonitor } = require('electron');

function configure(app, root) {
  const source = fs.readFileSync(path.join(root, 'data/voice-model/zh.wav'));
  let speech;
  for (let at = 12; at + 8 <= source.length;) {
    const length = source.readUInt32LE(at + 4);
    if (source.toString('ascii', at, at + 4) === 'data') { speech = source.subarray(at + 8, at + 8 + length); break; }
    at += 8 + length + (length % 2);
  }
  assert(speech?.length);
  const silence = seconds => Buffer.alloc(seconds * 16000 * 2);
  // zh.wav already includes 0.7 s of leading silence and 0.5 s of trailing silence.
  const trimmed = speech.subarray(0.65 * 32000, 5.1 * 32000);
  const first = process.env.PET_QA_BARGE === '1' ? [speech] : [trimmed, silence(.60), trimmed];
  const body = Buffer.concat([silence(3), ...first, silence(12), speech, silence(6)]);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(body.length + 36, 4);
  header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(body.length, 40);
  const microphone = path.join(root, 'microphone.wav');
  fs.writeFileSync(microphone, Buffer.concat([header, body]));
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', microphone + '%noloop');
}

async function run({ panel, stage, read, until, delay, report, state, send, voiceGates, requests, metrics }) {
  const micOpen = () => BrowserWindow.getAllWindows().some(w => w.webContents.getURL().endsWith('/voice-call.html'));
  const button = "document.querySelector('#voiceCallButton')";
  const status = () => read(panel, "window.petManager.voiceCall('get')");
  const pages = () => read(stage, 'window.qaPages');
  // Browser capture applies mic processing. SenseVoice can hear 开饭 as the
  // near-homophone 开放; both readings keep the beginning and end of the sample.
  const transcripts = async () => (await pages()).filter(t => /^识别到：开[饭放]时间.*9点.*5点/u.test(t));
  const click = () => read(panel, `${button}.click();void 0`);
  await until(() => read(panel, `!${button}.disabled`), 'call button ready');
  assert.equal((await status()).phase, 'off');
  assert(!micOpen(), 'no microphone before starting');
  await click();
  await until(async () => {
    const s = await status();
    if (s.error) throw Error(s.error);
    return s.phase === 'listening';
  }, 'VAD and microphone ready', 16000);
  assert(micOpen());
  await global.qaSample?.('call');
  if (process.env.PET_QA_BARGE === '1') {
    await send('fresh');
    await until(async () => await read(stage, 'window.__petAudio && !window.__petAudio.paused'), 'first reply started');
    await read(stage, 'window.qaInterruptedAudio=window.__petAudio;void 0');
    await until(async () => await read(stage, 'window.qaInterruptedAudio.paused') && (await state()).phase === 'recording', 'synthetic speech interrupts known playback');
    await until(async () => (await transcripts()).length === 1 && requests() === 2 && !(await state()).active, 'only the new spoken turn completes', 25000);
    const log = fs.readFileSync(path.join(__dirname, 'data/pet.log'), 'utf8');
    const stops = [...log.matchAll(/通话插话 · 播放器停声确认=(\d+)ms/g)].map(match => Number(match[1]));
    assert.equal(stops.length, 1);
    assert(stops[0] <= 250);
    metrics.push({ case: 'voice-barge', fixture: 'synthetic microphone, no acoustic echo', confirmedToPauseMs: stops[0] });
    report('PASS fixture speech interrupts one audio owner and submits the captured utterance once; stopAckMs='+stops[0]);
    await click();
    return;
  }
  await delay(450);
  assert.equal(requests(), 0, 'leading silence does not reach the chat model');

  await until(async () => (await state()).phase === 'recording', 'detected speech without a key');
  if (process.env.PET_QA_STREAM_AVAILABLE === '1') {
    await until(async () => (await state()).phase === 'recording' && (await pages()).some(t => t.startsWith('暂定：')), 'streaming preview during recording', 4500);
    assert.equal(requests(), 0, 'partial text never reaches the model');
    report('PASS real Zipformer streams a local preview before any final submission');
  }
  const merged = await until(async () => (await transcripts())[0], 'real SenseVoice merged transcript', 23000);
  assert.equal((merged.match(/开[饭放]时间/gu) || []).length, 2, merged);
  report('PASS short pause keeps both segments in one submitted turn');
  await until(async () => (await status()).phase === 'paused', 'playback pauses voice detection');
  assert.equal(voiceGates.at(-1), 0);
  await until(async () => (await status()).phase === 'listening' && !(await state()).active, 'resumes after first reply');
  const timing = await read(panel,'window.petManager.diagnostics("read").then(x=>x.data.turn)');
  assert.equal(timing.input,'call');
  for (const phase of ['tail','asr','gap','main']) assert(timing.spans.some(s => s.phase===phase && s.end>=s.start), phase);
  assert(voiceGates.at(-1) > 0);
  assert.equal(requests(), 1);
  const db = new DatabaseSync(path.join(__dirname, 'data/memory.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT question, voice FROM turns').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].voice, 1);
    assert.equal((rows[0].question.match(/开[饭放]时间/gu) || []).length, 2);
  } finally { db.close(); }
  report('PASS speech submitted hands-free, transcript shown, playback gated and listening resumed');

  await until(async () => (await transcripts()).length === 2, 'second utterance', 21000);
  await until(async () => (await status()).phase === 'listening' && !(await state()).active && requests() === 2, 'second reply completed');
  assert.equal((await pages()).filter(t => t === '主人，我听见啦。').length, 2);
  await click();
  await until(async () => (await status()).phase === 'off' && !micOpen(), 'manual stop releases the capture window');
  report('PASS two consecutive replies, manual stop released the microphone');

  await click();
  await until(async () => (await status()).phase === 'listening', 'call reopened');
  await until(async () => (await status()).phase === 'recording', 'recording after reopen');
  await read(panel, "document.querySelector('#chatStop').click();void 0");
  await until(async () => (await status()).phase === 'discarding', 'the current utterance is discarded');
  await until(async () => (await status()).phase === 'listening', 'the call waits for the cancelled utterance to end');
  assert.equal(requests(), 2, 'cancelled utterance did not reach the chat model');
  report('PASS interrupt discards the current utterance without ending the call');
  powerMonitor.emit('lock-screen');
  await until(async () => (await status()).phase === 'off' && !micOpen(), 'lock releases the capture window');
  await delay(350);
  assert.equal(requests(), 2, 'ending the call does not submit another utterance');
  report('PASS lock ended the call without a late submission');
  await send('fresh');
  await until(async () => requests() === 3 && !(await state()).active, 'text after a stopped call');
  assert(!micOpen());
  report('PASS switching to text after a stopped call leaves the microphone closed');
  const log = fs.readFileSync(path.join(__dirname, 'data/pet.log'), 'utf8');
  // 引擎名可能随适配层调整（sherpa-onnx SenseVoice / Paraformer），这里只认日志结构，不认品牌词。
  const modelLoads = [...log.matchAll(/本地模型加载 (\d+) ms/g)].map(match => Number(match[1]));
  const asrMs = [...log.matchAll(/通话 · 热 · 识别=(\d+)ms 解码=(\d+)ms/g)].map(match => ({ total: Number(match[1]), decode: Number(match[2]) }));
  assert.equal(modelLoads.length, 1, 'one model load for both utterances');
  assert.equal(asrMs.length, 3, 'all three segments use the preloaded local model');
  report('PASS both turns reused the local SenseVoice model');
  metrics.push({ case: 'voice-call', completedTurns: requests(), gates: voiceGates, modelLoads, asrMs });
}

module.exports = { configure, run };

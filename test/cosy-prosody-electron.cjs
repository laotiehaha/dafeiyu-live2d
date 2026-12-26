'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { COSY_TONE_LINE, COSY_TONE_DEMOS, cosyProsody } = require('./src/cosy-prosody');

const lifeMode = process.env.PET_QA_COSY_PORT==='isolated';
let port = Number(process.env.PET_QA_COSY_PORT);
const health = async () => (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) })).json();

async function setup(root) {
  if (lifeMode) {
    const server=http.createServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    port=server.address().port;
    await new Promise(resolve=>server.close(resolve));
    return {ttsEngine:'cosyvoice3',cosyVoicePort:port,cosyVoicePrewarm:false,chatAfterglow:false,chatLife:true};
  }
  const current = await health();
  assert(current.ok && current.ready && current.gpu, 'start the existing local GPU CosyVoice service before running this test');
  // The isolated desktop reuses the ready service. These placeholders only satisfy its local readiness check.
  const runtime = path.join(root, 'data/cosyvoice-runtime');
  fs.mkdirSync(path.join(runtime, 'node_modules/@qvac/sdk'), { recursive: true });
  const models = path.join(runtime, 'models/sets/fixture');
  fs.mkdirSync(models, { recursive: true });
  for (const component of ['llm', 'flow', 'hift']) fs.writeFileSync(path.join(models, `cosyvoice3-${component}.gguf`), '');
  return { ttsEngine: 'cosyvoice3', cosyVoicePort: port, cosyVoicePrewarm: false, chatAfterglow: false };
}

function fixture(name) {
  if (lifeMode && name==='你真棒') return {text:COSY_TONE_LINE, emotion:'neutral',tone:'natural',intensity:'subtle'};
  const demo = COSY_TONE_DEMOS[name.slice(3)];
  if (!name.startsWith('cv-') || !demo) return null;
  return { text: COSY_TONE_LINE, emotion: demo.emotion, tone: demo.tone, intensity: 'subtle' };
}

async function run({ panel, stage, read, until, report, state, send, metrics, requests }) {
  if (lifeMode) assert((await global.__qaLifeReady()).gpu);
  const before = await health();
  const output = process.env.PET_QA_COSY_RESULTS;
  fs.mkdirSync(output, { recursive: true });
  await read(stage, `(() => {
    const AudioBase = window.Audio;
    window.Audio = function (...args) {
      const audio = new AudioBase(...args);
      audio.addEventListener('playing', () => Object.assign(window.qaTone, {
        at: performance.now(), duration: audio.duration, rate: audio.playbackRate,
        pitch: audio.preservesPitch, src: audio.src,
      }), { once: true });
      return audio;
    };
    window.Audio.prototype = AudioBase.prototype;
    const say = window.__petSay;
    window.__petSay = (...args) => {
      if (args[3] != null) { window.qaTone.text = args[0]; window.qaTone.textAt = performance.now(); }
      return say(...args);
    };
    window.__stageEngine.pipeline.add('qa-cosy-mouth', 55, ctx => {
      if (window.qaTone && window.__petAudio?.paused === false) {
        window.qaTone.mouth = Math.max(window.qaTone.mouth || 0, ctx.target.get('ParamMouthOpenY') || 0);
      }
    });
  })()`);

  async function sample(key, enabled, expectedSampleRate, input='cv-'+key, expectedRate) {
    const { emotion, tone } = COSY_TONE_DEMOS[key];
    const count = requests();
    await read(stage, 'window.qaTone={};void 0');
    await send(input);
    await until(async () => requests() === count + 1 && !(await state()).active, `${key} playback completed`, 45000);
    const value = await read(stage, 'window.qaTone');
    const { src, at, textAt, text, mouth, rate, duration, pitch } = value;
    assert.equal(text, COSY_TONE_LINE);
    assert(Number.isFinite(at) && Math.abs(textAt - at) < 100, `${key} should show text with audio`);
    assert(pitch && mouth > 0.05, `${key} keeps pitch and drives the mouth`);
    const wav = Buffer.from(src.split(',')[1], 'base64');
    assert.equal(wav.readUInt32LE(24), expectedSampleRate);
    assert.equal(rate, expectedRate ?? cosyProsody(emotion, tone, enabled && expectedSampleRate === 24000).rate);
    const tag = expectedSampleRate === 16000 ? 'kokoro-fallback' : enabled ? key : 'shy-unadjusted';
    fs.writeFileSync(path.join(output, `${tag}.wav`), wav);
    metrics.push({ case: tag, rate, duration: +(duration / rate).toFixed(3), sampleRate: expectedSampleRate,
      bubbleSkewMs: +Math.abs(textAt - at).toFixed(1), mouth: +mouth.toFixed(3) });
    report(`PASS ${tag}: exact text, rate ${rate}, synced audio and mouth`);
  }

  await read(panel, 'window.petCfg.save({cosyVoiceProsody:true})');
  if (lifeMode) {
    await sample('daily',true,24000,'你真棒',1);
    await sample('daily',true,24000,'cv-daily',1.035);
    await sample('serious',true,24000);
    const after=await health();
    assert.equal(after.pid,before.pid);
    assert.equal(after.last.backendId,3);
    assert.equal((await read(panel,"window.petManager.performance('life-status')")).left,0);
    report('PASS R4-D GPU '+JSON.stringify(metrics.filter(item=>item.sampleRate).slice(-3)));
    return;
  }
  for (const key of Object.keys(COSY_TONE_DEMOS)) await sample(key, true, 24000);
  await read(panel, 'window.petCfg.save({cosyVoiceProsody:false})');
  await sample('shy', false, 24000);
  const after = await health();
  assert.equal(after.pid, before.pid);
  assert.equal(after.voice.mode, before.voice.mode);
  assert.equal(after.last.backendId, 3);

  const failed = http.createServer((req, res) => {
    req.resume();
    res.writeHead(req.url === '/health' ? 200 : 500, { 'content-type': 'application/json' });
    res.end(req.url === '/health' ? '{"ok":true,"ready":true}' : '{"error":"fixture failure"}');
  });
  await new Promise(resolve => failed.listen(0, '127.0.0.1', resolve));
  try {
    await read(panel, `window.petCfg.save({cosyVoiceProsody:true,cosyVoicePort:${failed.address().port}})`);
    await sample('shy', true, 16000);
  } finally { failed.close(); }
}

module.exports = { setup, fixture, run };

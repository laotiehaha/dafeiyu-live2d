// Local R2-06 capability probe. Runs one GPU model at a time and writes fixture audio only.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

if (!process.argv.includes('--live')) throw Error('Pass --live to run local GPU synthesis.');
const root = path.resolve(import.meta.dirname, '..');
const data = path.join(root, 'data');
const runtime = path.join(data, 'cosyvoice-runtime');
const output = path.join(runtime, 'r2-06');
const config = JSON.parse(readFileSync(path.join(data, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const service = `http://127.0.0.1:${Number(config.cosyVoicePort) || 61945}`;
const desktop = `http://127.0.0.1:${Number(config.moodPort) || 61943}`;
const toMs = time => Math.round(time);

const samples = {
  first: '主人，我把桌上的便签都排好了，待会儿就从最要紧的那件事开始做吧。',
  long: '主人，我把桌上的便签都排好了，待会儿就从最要紧的那件事开始做吧。今天这些事情我们一件一件慢慢来，忙累了就歇一会儿。最后这一句也会完整地说完。',
};

async function request(url, body) {
  const response = await fetch(url, { ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(body ? 45000 : 3500) });
  if (!response.ok) throw Error(`HTTP ${response.status} for ${new URL(url).pathname}`);
  return response;
}

function writeWav(name, samples, rate) {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  for (const [i, value] of samples.entries()) wav.writeInt16LE(value, 44 + i * 2);
  writeFileSync(path.join(output, name + '.wav'), wav);
}

function voiceConfig() {
  if (!config.cosyVoiceRef) return {};
  const sets = path.join(runtime, 'models/sets');
  for (const name of readdirSync(sets)) {
    const dir = path.join(sets, name);
    const files = readdirSync(dir);
    const tokenizer = files.find(file => /^cosyvoice3-s3tok-.*\.gguf$/.test(file));
    const encoder = files.find(file => /^cosyvoice3-campplus-.*\.gguf$/.test(file));
    if (tokenizer && encoder) return { referenceAudioSrc: config.cosyVoiceRef,
      ...(config.cosyVoiceRefText ? { promptText: config.cosyVoiceRefText } : {}),
      cosyvoice3S3tokModelSrc: path.join(dir, tokenizer), cosyvoice3CampplusModelSrc: path.join(dir, encoder) };
  }
  throw Error('The configured reference voice is missing its cloning models.');
}

mkdirSync(output, { recursive: true });
process.env.QVAC_CONFIG_PATH = path.join(output, 'qvac-config.json');
writeFileSync(process.env.QVAC_CONFIG_PATH, JSON.stringify({ cacheDirectory: path.join(runtime, 'models') + path.sep, loggerLevel: 'warn' }));
const requireRuntime = createRequire(path.join(runtime, 'package.json'));
const { loadModel, unloadModel, textToSpeech, cancel, TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0 } =
  await import(pathToFileURL(requireRuntime.resolve('@qvac/sdk')).href);
const report = { started: new Date().toISOString(), samples, runs: [], cancellation: [] };
const record = (key, value) => {
  report[key].push(value);
  writeFileSync(path.join(output, 'sdk-probe.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(value));
};

async function measure(modelId, mode, name, run) {
  const start = performance.now();
  const audio = textToSpeech({ modelId, text: samples[name], stream: mode === 'pcm', emotion: 'neutral' });
  let firstSampleMs = null, first100msPcmMs = null;
  let pcm = [];
  if (mode === 'pcm') {
    for await (const value of audio.bufferStream) {
      if (pcm.length === 0) firstSampleMs = toMs(performance.now() - start);
      pcm.push(value);
      if (pcm.length === 2400) first100msPcmMs = toMs(performance.now() - start);
    }
  } else {
    pcm = await audio.buffer;
  }
  const completedMs = toMs(performance.now() - start);
  const [rate, done, stopReason, stats] = await Promise.all([audio.sampleRate, audio.done, audio.stopReason, audio.stats]);
  if (rate !== 24000 || !pcm.length || !done) throw Error(`${mode}/${name} returned incomplete audio`);
  writeWav(`${mode}-${name}-${run}`, pcm, rate);
  record('runs', { mode, name, run, firstSampleMs, first100msPcmMs, completedMs, sampleCount: pcm.length,
    rate, done, stopReason, backend: stats?.backendId });
}

async function cancelRun(modelId, mode) {
  const start = performance.now();
  const text = Array(3).fill(samples.long).join('');
  const audio = textToSpeech({ modelId, text, stream: mode === 'pcm', emotion: 'neutral' });
  let sentAt, cancelledAt, frames = 0;
  const sendCancel = () => {
    sentAt = performance.now();
    return cancel({ requestId: audio.requestId }).then(() => { cancelledAt = performance.now(); });
  };
  const pending = mode === 'wav' ? wait(300).then(sendCancel) : null;
  let pcmCancel, failure;
  try {
    if (mode === 'wav') frames = (await audio.buffer).length;
    else {
      for await (const _sample of audio.bufferStream) {
        frames++;
        if (frames === 2400) { pcmCancel = sendCancel(); pcmCancel.catch(() => {}); }
      }
    }
  } catch (error) { failure = error.name; }
  const endedAt = performance.now();
  await (pending ?? pcmCancel);
  const reason = await audio.stopReason;
  record('cancellation', { mode, sentAfterMs: sentAt == null ? null : toMs(sentAt - start),
    ackMs: cancelledAt == null ? null : toMs(cancelledAt - sentAt), terminalMs: sentAt == null ? null : toMs(endedAt - sentAt),
    stopReason: reason, frames, failure });
  await measure(modelId, mode, 'first', 'after-cancel');
}

async function measureHttp() {
  const reservation = createServer();
  await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const fixture = mkdtempSync(path.join(output, 'service-'));
  mkdirSync(path.join(fixture, 'scripts'));
  mkdirSync(path.join(fixture, 'src'), {recursive:true});
  for (const name of ['local-request.js','runtime-log.js','runtime-diagnostics.js','stage-patch.js','turn-metrics.js'])
    copyFileSync(path.join(root, 'src', name), path.join(fixture, 'src', name));
  mkdirSync(path.join(fixture, 'data'));
  const script = path.join(fixture, 'scripts/cosyvoice-server.mjs');
  copyFileSync(path.join(root, 'scripts/cosyvoice-server.mjs'), script);
  writeFileSync(path.join(fixture, 'data/config.json'), JSON.stringify({ cosyVoiceRef: config.cosyVoiceRef, cosyVoiceRefText: config.cosyVoiceRefText }));
  const child = spawn(process.execPath, [script], { windowsHide: true, stdio: 'ignore', env: { ...process.env,
    COSY_RUNTIME: runtime, COSY_PORT: String(port), COSY_IDLE_MS: '0', COSY_GPU: '1', COSY_PARENT_PID: String(process.pid),
    COSY_QVAC_CONFIG: path.join(fixture, 'qvac-config.json') } });
  const exited = new Promise(resolve => { child.once('error', resolve); child.once('exit', resolve); });
  const health = () => request(base + '/health').then(response => response.json());
  async function until(check, label, timeout = 4000) {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      if (child.exitCode != null) throw Error(`Isolated HTTP service exited: ${child.exitCode}`);
      const status = await health().catch(() => null);
      if (status && check(status)) return status;
      await wait(30);
    }
    throw Error(`Timed out: ${label}`);
  }
  const call = (text, controller) => fetch(base + '/tts', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, emotion: 'neutral', privateReply: true }),
    signal: controller ? AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000) });
  const active = new AbortController(), queued = new AbortController();
  try {
    await until(status => status.ready, 'model ready', 45000);
    const busy = call(samples.long.repeat(3), active).catch(error => error.name);
    await until(status => status.queue.synthesizing, 'long request started');
    const stale = call(samples.first, queued).catch(error => error.name);
    await until(status => status.queue.waiting === 1, 'one request waiting');
    const overflow = await call(samples.first);
    assert.equal(overflow.status, 429);
    await overflow.arrayBuffer();
    queued.abort();
    assert.equal(await stale, 'AbortError');
    await until(status => status.queue.synthesizing && status.queue.waiting === 0, 'closed waiter removed');
    const next = call(samples.first);
    next.catch(() => {});
    await until(status => status.queue.waiting === 1, 'replacement waits');
    const abortAt = performance.now();
    active.abort();
    assert.equal(await busy, 'AbortError');
    const clientAbortMs = toMs(performance.now() - abortAt);
    const terminal = await until(status => status.lastCancellation != null && status.queue.synthesizing && status.queue.waiting === 0,
      'native end releases the lane', 35000);
    const response = await next;
    assert.equal(response.status, 200);
    const wav = Buffer.from(await response.arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 24000);
    const summary = { overflow: overflow.status, staleWaiterRemoved: true, clientAbortMs,
      nativeTerminal: terminal.lastCancellation, nextWavAfterAbortMs: toMs(performance.now() - abortAt), nextWavBytes: wav.length };
    writeFileSync(path.join(output, 'http-probe.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log(JSON.stringify(summary));
  } finally {
    active.abort(); queued.abort();
    await request(base + '/quit', {}).catch(() => {});
    if (await Promise.race([exited.then(() => true), wait(5000, false)]) === false) {
      child.kill();
      await exited;
    }
  }
}

let pausedProduction = false;
let modelId;
try {
  const live = await request(service + '/health').then(response => response.json()).catch(() => null);
  if (live?.ready) {
    const status = await request(desktop + '/status').then(response => response.json()).catch(() => null);
    if (status?.voicing) throw Error('Desktop pet is speaking; retry the GPU probe after playback.');
    await request(service + '/unload', {});
    pausedProduction = true;
  }
  if (process.argv.includes('--http')) await measureHttp();
  else for (const mode of ['wav', 'pcm']) {
    modelId = await loadModel({ modelSrc: TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0, modelType: 'tts',
      modelConfig: { ttsEngine: 'cosyvoice3', seed: 42, useGPU: true, nGpuLayers: 99, ...voiceConfig(),
        ...(mode === 'pcm' ? { streamChunkTokens: 25, streamFirstChunkTokens: 10 } : {}) } });
    console.log(`Loaded ${mode} on the isolated GPU runtime`);
    await measure(modelId, mode, 'first', 'warmup');
    for (let i = 1; i <= 3; i++) await measure(modelId, mode, 'first', i);
    await measure(modelId, mode, 'long', 1);
    await cancelRun(modelId, mode);
    await unloadModel({ modelId });
    modelId = null;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (modelId) await unloadModel({ modelId }).catch(error => console.error(error.message));
  if (pausedProduction) {
    try {
      const response = await request(service + '/tts', { text: '嗯。', emotion: 'neutral', privateReply: true });
      await response.arrayBuffer();
      console.log('Existing service rewarmed.');
    } catch (error) { console.error('Could not rewarm existing service: ' + error.message); process.exitCode = 1; }
  }
}
process.exit(process.exitCode || 0);

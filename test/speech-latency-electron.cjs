'use strict';
const { safeStorage, net } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { summary, sseDecoder, fieldsSoFar, wavInfo } = require('./scripts/lib/speech-probe.cjs');
const source = process.env.PET_QA_SOURCE;
const cfg = JSON.parse(fs.readFileSync(path.join(source, 'data/config.json'), 'utf8'));
const dash = require('./src/dashscope');
const { TONE_STYLES } = require('./src/chat-choreography');
const p4 = process.env.PET_QA_SPEECH_P4 === '1';
const fullText = '主人，我在呢。先把眼前的事情一件件做好，忙累了就歇一会儿。' + (p4 ? '桌上的便签我已经排齐啦，最要紧的那张就放在前面；剩下的慢慢处理，今天不用一口气赶完。最后这句话也要完整说完。' : '');
const shortText = '主人，我在呢。';
const prompt = '本次是固定台词语音延迟测试，无需联网搜索。请逐字回复【】内的台词，不输出括号，不增加其他标点或句子：【' + fullText + '】。emotion=neutral，tone=natural，intensity=subtle，省略gesture。';
let results = { date: new Date().toISOString(), fixture: 'isolated real Jingyu/Live2D, configured live model and TTS; muted HTMLMediaElement playing event (not microphone/DAC)',
  input: 'fixed synthetic prompt, no conversation history or memory', text: { full: fullText, short: shortText },
  runtime: { electron: process.versions.electron, node: process.versions.node }, calls: { model: 0, dashscope: 0, cosyvoice: 0, kokoro: 0, search: 0 }, baseline: [], tts: [], streams: [], cancellation: [] };
let current = null, workspace;
const now = () => Date.now();
const mark = name => { if (current && current[name] === undefined) current[name] = now(); };
const save = () => fs.writeFileSync(path.join(workspace, 'speech-results.json'), JSON.stringify(results, null, 2));
function decrypt(value) { return value ? safeStorage.decryptString(Buffer.from(value, 'base64')).trim() : ''; }
function dashKey() {
  if (cfg.dashscopeKey) return decrypt(cfg.dashscopeKey);
  if (process.env.DASHSCOPE_API_KEY) return process.env.DASHSCOPE_API_KEY.trim();
  return fs.readFileSync(path.join(source, 'data/dashscope.key'), 'utf8').trim();
}
function dashOptions() {
  const model = cfg.dashscopeModel || dash.DEFAULT_MODEL;
  const voice = cfg.dashscopeVoices?.neutral || cfg.dashscopeVoice || dash.DEFAULT_VOICE;
  const style = TONE_STYLES.natural;
  return { apiKey: dashKey(), model, voice, host: cfg.dashscopeHost || dash.DEFAULT_HOST,
    rate: style.rate, pitch: style.pitch,
    instruction: /^cosyvoice-(?:v3-flash|v3\.5-(?:flash|plus))$/u.test(model) && voice.startsWith(model + '-') ? style.instruction : undefined };
}
async function idle() {
  // Do not compete with a live conversation. A missing pet process is fine.
  const deadline = Date.now() + (p4 ? 45000 : 0);
  for (;;) { try {
    const status = await fetch('http://127.0.0.1:' + (cfg.moodPort || 61943) + '/status', { signal: AbortSignal.timeout(1500) });
    if (status.ok && (await status.json()).voicing) {
      if (Date.now() < deadline) { await new Promise(r => setTimeout(r, 500)); continue; }
      throw Error('Production pet is busy; retry diagnostic when idle');
    }
    return;
  } catch (e) { if (e.message.includes('Production pet is busy')) throw e; }
  return; }
}
async function cloud(text, signal, label) {
  await idle();
  results.calls.dashscope++;
  if (results.calls.dashscope > (p4 ? 16 : 7)) throw Error('Cloud TTS diagnostic budget exhausted');
  const start = now();
  const value = await dash.synthesize({ ...dashOptions(), text, signal });
  const wav = dash.pcmToWav(value.pcm, value.sampleRate);
  const record = { engine: 'dashscope', label, modelState: 'remote unknown; one new WS per request', chars: [...text].length,
    connectMs: value.connectMs, firstPcmMs: value.firstChunkMs, completeMs: now() - start, ...wavInfo(wav) };
  results.tts.push(record); save();
  return { wav, engine: 'dashscope', detail: value };
}
function modelFetch(connection, run) {
  const expected = new URL(connection.base).origin;
  return async (url, options) => {
    if (new URL(url).origin !== expected || /\/tools\/search/.test(url)) { results.calls.search++; throw Error('Search forbidden in fixed-prompt probe'); }
    if (results.calls.model >= 10) throw Error('Model diagnostic budget exhausted');
    results.calls.model++;
    save();
    const body = JSON.parse(options.body), request = { type: body.max_output_tokens === 192 ? 'metadata' : 'reply', start: now() };
    run.requests.push(request);
    const response = await net.fetch(url, options);
    request.headers = now(); request.status = response.status;
    if (!response.ok) throw Error('Model HTTP ' + response.status);
    if (body.stream && /text\/event-stream/i.test(response.headers.get('content-type') || '')) {
      const reader = response.body.getReader();
      return new Response(new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) { request.complete = now(); controller.close(); }
            else { request.firstByte ??= now(); controller.enqueue(value); }
          } catch (error) { controller.error(error); }
        },
        cancel(reason) { request.complete ??= now(); return reader.cancel(reason); },
      }), { status: response.status, headers: { 'content-type': response.headers.get('content-type') } });
    }
    const reader = response.body.getReader(); let bytes = 0; const chunks = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break; request.firstByte ??= now(); bytes += value.length; if (bytes > 2 ** 20) { await reader.cancel(); throw Error('Model diagnostic response too large'); } chunks.push(Buffer.from(value)); }
    request.complete = now();
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    request.usage = data.usage;
    return { ok: true, status: response.status, json: async () => data };
  };
}
function install(root) {
  workspace = root;
  if (fs.existsSync(path.join(root, 'initial-results.json'))) {
    results = JSON.parse(fs.readFileSync(path.join(root, 'initial-results.json'), 'utf8'));
    assert.equal(results.selected.chatModel, cfg.chatConnection.model);
    assert.equal(results.selected.ttsEngine, cfg.ttsEngine);
    assert.equal(results.selected.ttsModel, cfg.dashscopeModel);
    results.resumedAt = new Date().toISOString();
    delete results.failure;
  }
  const configPath = path.join(root, 'data/config.json');
  const cloned = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  for (const key of ['chatEmotionPresets', 'chatAfterglow', 'chatMotionVariation', 'chatExpressionHints', 'voiceVolume']) {
    if (cfg[key] !== undefined) cloned[key] = cfg[key];
  }
  fs.writeFileSync(configPath, JSON.stringify(cloned));
  const chat = require('./src/chat');
  const original = chat.reply;
  const connection = chat.connection(cfg.chatConnection);
  results.selected = { ttsEngine: cfg.ttsEngine, ttsModel: cfg.dashscopeModel, chatVendor: connection.vendor,
    chatModel: connection.model, chatProtocol: connection.protocol, webSearch: connection.webSearch,
    localGpu: cfg.cosyVoiceGpu, localPrewarm: cfg.cosyVoicePrewarm, localIdleMin: cfg.cosyVoiceIdleMin };
  chat.reply = async (_config, _key, _messages, _fetch, moods, options) => {
    mark('llmStart');
    let value;
    try {
      const selected = current.variant?.startsWith('incremental') ? { ...cfg.chatConnection, webSearch: false } : cfg.chatConnection;
      value = await original(selected, decrypt(cfg.chatConnection.encryptedKey), [{ role: 'user', content: prompt }], modelFetch(connection, current), moods, { persona: cfg.chatPersona, onSpeech: options?.onSpeech });
    } catch (error) {
      results.failure = { stage: 'model', message: error.message, trace: current }; save(); throw error;
    }
    mark('llmDone');
    current.output = { chars: [...value.text].length, matchesFixedText: value.text === fullText, emotion: value.emotion, tone: value.tone, intensity: value.intensity };
    return value;
  };
  return { mark, synthesize: async ({text, signal}) => {
    mark('ttsStart');
    const value = await cloud(text, signal, current?.variant || 'baseline-full');
    mark('ttsDone'); return value;
  } };
}
async function local(text, label) {
  await idle(); results.calls.cosyvoice++;
  const start = now();
  const response = await fetch('http://127.0.0.1:' + (cfg.cosyVoicePort || 61945) + '/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, emotion: 'neutral' }), signal: AbortSignal.timeout(90000),
  });
  const headersMs = now() - start;
  if (!response.ok) throw Error('Local CosyVoice HTTP ' + response.status);
  const wav = Buffer.from(await response.arrayBuffer());
  const completeMs = now() - start;
  const h = await (await fetch('http://127.0.0.1:' + (cfg.cosyVoicePort || 61945) + '/health')).json();
  const record = { engine: 'cosyvoice3', label, modelState: 'warm resident; never reloaded by diagnostic', chars: [...text].length,
    headersMs, completeMs, ...wavInfo(wav), server: h.last };
  results.tts.push(record); save();
}
async function kokoro(text, label) {
  await idle(); results.calls.kokoro++;
  const start = now();
  const wav = await new Promise((resolve, reject) => {
    const p = spawn(cfg.pythonPath || 'python', ['-B', path.join(source, 'scripts/synthesize-local.py')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = []; let bytes = 0;
    const timer = setTimeout(() => { p.kill(); reject(Error('Kokoro timed out')); }, 90000);
    p.on('error', reject); p.stderr.resume();
    p.stdout.on('data', b => { bytes += b.length; if (bytes > 24 * 2 ** 20) { p.kill(); reject(Error('Kokoro output too large')); } else chunks.push(b); });
    p.on('exit', code => { clearTimeout(timer); code === 0 ? resolve(Buffer.concat(chunks)) : reject(Error('Kokoro process exit ' + code)); });
    p.stdin.end(text, 'utf8');
  });
  results.tts.push({ engine: 'kokoro', label, chars: [...text].length, modelState: 'new Python process and model each request; OS file cache not controlled', completeMs: now() - start, ...wavInfo(wav) }); save();
}
async function stream(order, cancel = false) {
  const connection = require('./src/chat').connection(cfg.chatConnection);
  assert.equal(connection.protocol, 'responses', 'SSE live probe is specifically for current Responses connection');
  await idle();
  if (results.calls.model >= 10) throw Error('Model diagnostic budget exhausted');
  results.calls.model++;
  save();
  const properties = Object.fromEntries(order.map(key => [key, key === 'text' ? { type: 'string' } : { type: 'string', enum: [key === 'emotion' ? 'neutral' : key === 'tone' ? 'natural' : 'subtle'] }]));
  const body = { model: connection.model, input: [{ role: 'user', content: prompt }], instructions: '只返回约定的JSON，逐字使用用户提供的台词，字段按schema顺序。',
    reasoning: { effort: 'none' }, stream: true, store: false, max_output_tokens: 256,
    text: { format: { type: 'json_schema', name: 'speech_probe', strict: true, schema: { type: 'object', properties, required: order, additionalProperties: false } } } };
  const start = now(), controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(Error('SSE timeout')), 30000);
  const record = { order, reasoning: 'none (probe only)', tools: 'none (probe only)', maxOutputTokens: 256 }, events = {};
  let output = '', terminal, firstText, sentence, metadata, abortAt, reader;
  const decoder = sseDecoder(e => {
    const data = JSON.parse(e.data), type = data.type || e.event;
    events[type] = (events[type] || 0) + 1;
    if (type === 'response.output_text.delta') {
      output += data.delta; const fields = fieldsSoFar(output);
      if (fields.text?.value && firstText === undefined) firstText = now() - start;
      if (/[。！？!?]/u.test(fields.text?.value || '') && sentence === undefined) sentence = now() - start;
      if (['emotion', 'tone', 'intensity'].every(k => fields[k]?.complete) && metadata === undefined) metadata = now() - start;
      if (cancel && firstText !== undefined && abortAt === undefined) { abortAt = now(); controller.abort(Error('diagnostic cancellation')); }
    }
    if (['response.completed', 'response.incomplete', 'response.failed'].includes(type)) { terminal = type; record.usage = data.response?.usage; }
  });
  try {
    const response = await net.fetch(connection.base.replace(/\/responses$/, '') + '/responses', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + decrypt(cfg.chatConnection.encryptedKey) }, body: JSON.stringify(body), signal: controller.signal });
    record.headersMs = now() - start; record.status = response.status;
    if (!response.ok) throw Error('SSE HTTP ' + response.status);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    reader = response.body.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; record.firstNetworkMs ??= now() - start; decoder.push(value); if (controller.signal.aborted) throw controller.signal.reason; }
    decoder.end();
    assert.equal(terminal, 'response.completed', 'must receive an explicit successful terminal event');
    const value = JSON.parse(output);
    assert.equal(value.text, fullText); assert.equal(value.emotion, 'neutral'); assert.equal(value.tone, 'natural'); assert.equal(value.intensity, 'subtle');
    record.completeMs = now() - start; record.completeTextMatches = true;
  } catch (error) {
    if (!cancel || abortAt === undefined) {
      results.failedStreamAttempts ??= [];
      results.failedStreamAttempts.push({ order, terminal, message: error.message.slice(0, 200), firstTextMs: firstText, metadataMs: metadata });
      save(); throw error;
    }
    record.clientAbortSettleMs = now() - abortAt; record.noAudioSubmitted = true; record.serverComputeStopped = 'not established by closing client request';
  } finally { clearTimeout(timeout); await reader?.cancel().catch(() => {}); }
  Object.assign(record, { firstTextMs: firstText, firstSentenceMs: sentence, metadataMs: metadata, terminal, events });
  (cancel ? results.cancellation : results.streams).push({ engine: 'deepseek-responses', ...record }); save();
}
async function localCancel(delay) {
  await idle();
  const url = 'http://127.0.0.1:' + (cfg.cosyVoicePort || 61945);
  const before = (await (await fetch(url + '/health')).json()).last;
  const controller = new AbortController(); let abortAt;
  results.calls.cosyvoice++; save();
  const started = now();
  const timer = setTimeout(() => { abortAt = now(); controller.abort(Error('diagnostic cancellation')); }, 150);
  try {
    await fetch(url + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: fullText, emotion: 'neutral' }), signal: controller.signal });
    throw Error('Local TTS returned before scheduled cancellation');
  } catch (e) { if (!abortAt) throw e; } finally { clearTimeout(timer); }
  const settled = now(); let changed;
  const deadline = now() + 30000;
  while (now() < deadline) {
    const h = await (await fetch(url + '/health', { signal: AbortSignal.timeout(1500) })).json();
    if (JSON.stringify(h.last) !== JSON.stringify(before)) { changed = { afterAbortMs: now() - abortAt, serverMs: h.last.ms, audioMs: Math.round(h.last.seconds * 1000), ready: h.ready }; break; }
    await delay(150);
  }
  assert(changed, 'Expected resident synthesis to finish after the HTTP client detached');
  results.cancellation.push({ engine: 'cosyvoice3', abortAfterStartMs: abortAt - started, clientAbortSettleMs: settled - abortAt,
    completedAfterClientAbort: changed, serverComputeStopped: false, attribution: 'health.last changed after abort while diagnostic was sole submitted request; wrapper source confirms active inference is not cancelled' });
  save();
}
async function kokoroCancel() {
  await idle(); results.calls.kokoro++; save();
  const controller = new AbortController(); let abortAt, callbackWasAbort = false;
  const closedAt = await new Promise((resolve, reject) => {
    const child = execFile(cfg.pythonPath || 'python', [path.join(source, 'scripts/synthesize-local.py')], { windowsHide: true, signal: controller.signal, encoding: 'buffer', timeout: 10000, maxBuffer: 4000000 }, error => { callbackWasAbort = error?.name === 'AbortError'; });
    child.stdin.on('error', () => {}); child.stdin.end(fullText, 'utf8');
    child.once('close', () => resolve(now()));
    child.once('error', error => { if (error.name !== 'AbortError') reject(error); });
    setTimeout(() => { abortAt = now(); controller.abort(); }, 300);
  });
  assert(abortAt && callbackWasAbort, 'Kokoro worker should abort and close');
  results.cancellation.push({ engine: 'kokoro', processExitAfterAbortMs: closedAt - abortAt, stage: 'new Python worker startup (not proof of a GPU inference interrupt)', workerClosed: true }); save();
}
async function run({ root, stage, read, until, delay, report, state, send }) {
  workspace = root;
  assert.equal(cfg.ttsEngine, 'dashscope', 'Baseline currently targets the selected cloud TTS; do not silently change engines');
  results.localHealth = await (await fetch('http://127.0.0.1:' + (cfg.cosyVoicePort || 61945) + '/health')).json().then(h => ({ ready: h.ready, gpu: h.gpu, modelLoadMs: h.modelLoadMs, voiceMode: h.voice?.mode, last: h.last }));
  assert(results.localHealth.ready && results.localHealth.gpu, 'Use existing warm GPU service, never load a second copy');
  save(); report('W12 start: bounded live probes, warm local GPU, no microphone');
  await read(stage, `window.qaTiming=[];const NativeAudio=window.Audio;window.Audio=function(...args){const a=new NativeAudio(...args);for(const kind of ['playing','ended'])a.addEventListener(kind,()=>window.qaTiming.push({kind,at:Date.now()}));return a};window.Audio.prototype=NativeAudio.prototype;const qaSay=window.__petSay;window.__petSay=(...args)=>{if(args[3]!=null)window.qaTiming.push({kind:'bubble',at:Date.now()});return qaSay(...args)};void 0;`);
  const variants = p4 ? ['whole', 'head', 'whole', 'head', 'whole', 'head', 'incremental', ...(process.env.PET_QA_TAIL_CHECK === '1' ? ['incremental-tail'] : [])] : ['baseline', 'baseline', 'baseline'];
  for (let i = results.baseline.length; i < variants.length; i++) {
    const configPath = path.join(root, 'data/config.json');
    const clone = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    fs.writeFileSync(configPath, JSON.stringify({ ...clone, chatSpeechSegments: variants[i] !== 'whole', chatSpeechIncremental: p4 && variants[i].startsWith('incremental') }));
    await idle(); await read(stage, 'window.qaTiming=[];window.qaPages=[]');
    current = { start: now(), requests: [], variant: p4 ? variants[i] : undefined };
    const ttsAtStart = results.calls.dashscope;
    await send('W12 fixed speech sample ' + (i + 1));
    try {
      const first = await until(async () => {
        const s = await state();
        if (s.phase === 'error' || s.error) return { failure: s };
        return await read(stage, "window.qaTiming.some(v=>v.kind==='playing')");
      }, 'first actual audio playing', 85000);
      if (first.failure) throw Error(first.failure.note || first.failure.error || 'Fixture chat failed');
    } catch (error) { results.failure = { ...results.failure, state: await state(), trace: current }; save(); throw error; }
    const timing = await read(stage, 'window.qaTiming');
    const playing = timing.find(v => v.kind === 'playing').at, bubble = timing.find(v => v.kind === 'bubble')?.at;
    await until(async () => !(await state()).active, 'turn fully finished', 70000);
    const r = current;
    const audioTiming = await read(stage, 'window.qaTiming');
    const fragments = await read(stage, 'window.qaPages');
    const audioComplete = audioTiming.filter(v => v.kind === 'ended').length === fragments.length &&
      audioTiming.filter(v => v.kind === 'playing').length === fragments.length;
    if (p4 && !audioComplete) {
      results.excludedSamples ??= [];
      results.excludedSamples.push({ variant: r.variant, reason: 'Incomplete audio (e.g. production conversation became active during the sample)', displayedFragments: fragments.length, audioEnds: audioTiming.filter(v => v.kind === 'ended').length });
      save(); throw Error('A/B sample interrupted; not added to valid baseline');
    }
    results.baseline.push({ sample: i + 1, variant: r.variant, inputToPlayingMs: playing - r.start, inputToBubbleMs: bubble - r.start,
      bubbleMinusPlayingMs: bubble - playing, llmStartAfterInputMs: r.llmStart - r.start, llmMs: r.llmDone - r.llmStart,
      ttsMs: r.ttsDone - r.ttsStart, analysisAndDispatchMs: r.performanceStart - r.ttsDone,
      performancePreparationMs: r.performanceDone - r.performanceStart, audioCallToPlayingMs: playing - r.audioCall,
      output: r.output, pages: (await read(stage, 'window.qaPages')).length,
      spokenAndDisplayedAll: (await read(stage, 'window.qaPages')).join('') === fullText, ttsRequests: results.calls.dashscope - ttsAtStart,
      audioCompletedAllFragments: audioComplete,
      ttsStartedBeforeLlmDoneMs: r.llmDone - r.ttsStart,
      requests: r.requests.map(q => ({ type: q.type, status: q.status, headersMs: q.headers - q.start, firstByteMs: q.firstByte - q.start, completeMs: q.complete - q.start, usage: q.usage })) });
    current = null; save(); report('W12 baseline ' + (i + 1) + ': playing ' + (playing - r.start) + 'ms');
    if (variants[i] === 'incremental-tail') {
      const uri = await read(stage, 'window.__petAudio?.src');
      assert(uri?.startsWith('data:audio/wav;base64,'), 'Inspect the actual last audio played');
      const wav = Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');
      const script = [
        'import sys,io,wave,json', 'from pathlib import Path', 'sys.path.insert(0,str(Path(sys.argv[1])/"data"/"voice-runtime"))',
        'import numpy as np,sherpa_onnx', 'w=wave.open(io.BytesIO(sys.stdin.buffer.read()))',
        'a=np.frombuffer(w.readframes(w.getnframes()),dtype="<i2").astype(np.float32)/32768',
        'a=a.reshape(-1,w.getnchannels()).mean(axis=1)', 'a=np.interp(np.arange(0,len(a),w.getframerate()/16000),np.arange(len(a)),a).astype(np.float32)',
        'm=Path(sys.argv[1])/"data"/"voice-model"', 'r=sherpa_onnx.OfflineRecognizer.from_sense_voice(model=str(m/"model.int8.onnx"),tokens=str(m/"tokens.txt"),num_threads=2,language="zh",use_itn=True)',
        's=r.create_stream();s.accept_waveform(16000,a);r.decode_stream(s);print(json.dumps({"text":s.result.text}))',
      ].join('\n');
      results.calls.localAsr = (results.calls.localAsr || 0) + 1;
      const recognized = await new Promise((resolve, reject) => {
        const child = execFile(cfg.pythonPath || 'python', ['-B', '-c', script, source], { windowsHide: true, encoding: 'utf8', timeout: 60000 }, (error, output) => error ? reject(Error('Local tail ASR failed')) : resolve(JSON.parse(output).text));
        child.stdin.end(wav);
      });
      const expected = '最后这句话也要完整说完';
      results.tailCheck = { engine: 'local SenseVoice', source: 'actual last HTML audio src after ended', expected, recognized, matched: recognized.replace(/[^\p{L}\p{N}]/gu, '').includes(expected), ...wavInfo(wav) };
      save(); assert(results.tailCheck.matched, 'Actual played audio should retain the final phrase'); report('PASS actual audio tail: local ASR matched final phrase');
    }
  }
  if (p4) {
    assert(results.baseline.every(v => v.output.matchesFixedText && v.spokenAndDisplayedAll), 'all A/B replies must retain the full fixed text');
    results.summary = Object.fromEntries(['whole', 'head', 'incremental'].map(variant => [variant, summary(results.baseline.filter(v => v.variant === variant).map(v => v.inputToPlayingMs))]));
    results.scope = 'A/B uses identical selected model, voice, persona and tool configuration; incremental sample disables tools only in the isolated request and is excluded from A/B.';
    save(); report('P4 live A/B: ' + JSON.stringify(results.summary)); return;
  }
  for (let i = results.tts.filter(v => v.engine === 'dashscope' && v.label === 'first-sentence').length; i < 3; i++) { await cloud(shortText, undefined, 'first-sentence'); report('W12 cloud short ' + (i + 1)); }
  for (const [label, text] of [['full', fullText], ['first-sentence', shortText]]) {
    if (!results.tts.some(v => v.engine === 'cosyvoice3' && v.label === label)) { await local(text, label); report('W12 local ' + label); }
    if (!results.tts.some(v => v.engine === 'kokoro' && v.label === label)) { await kokoro(text, label); report('W12 Kokoro ' + label); }
  }
  if (!results.streams.some(v => v.order[0] === 'text')) { await stream(['text', 'emotion', 'tone', 'intensity']); report('W12 SSE text-first complete'); }
  if (!results.streams.some(v => v.order[0] === 'emotion')) { await stream(['emotion', 'tone', 'intensity', 'text']); report('W12 SSE metadata-first complete'); }
  if (!results.cancellation.some(v => v.engine === 'deepseek-responses')) { await stream(['emotion', 'tone', 'intensity', 'text'], true); report('W12 SSE cancellation complete'); }
  if (!results.cancellation.some(v => v.engine === 'dashscope')) {
  const controller = new AbortController(); let abortAt, chunks = 0;
  results.calls.dashscope++;
  try {
    await dash.synthesize({ ...dashOptions(), text: fullText, signal: controller.signal, onChunk: () => { chunks++; abortAt ??= now(); controller.abort(Error('diagnostic cancellation')); } });
    throw Error('Cloud TTS cancellation did not reject');
  } catch (error) { if (!abortAt || !controller.signal.aborted) throw error; }
  const settleMs = now() - abortAt, atStop = chunks; await delay(400); assert.equal(chunks, atStop);
  results.cancellation.push({ engine: 'dashscope', clientAbortSettleMs: settleMs, audioChunksAtStop: chunks, lateChunkCallbacks: chunks - atStop, serverComputeStopped: 'not established by closing WebSocket' });
  }
  if (!results.cancellation.some(v => v.engine === 'cosyvoice3')) { await localCancel(delay); report('W12 local cancellation observed'); }
  if (!results.cancellation.some(v => v.engine === 'kokoro')) { await kokoroCancel(); report('W12 Kokoro worker cancellation observed'); }
  results.localCancellation = { verifiedBy: 'installed wrapper source and live HTTP abort', client: 'HTTP abort detaches receiver', activeInference: 'continues; no SDK cancel in wrapper', queuedDisconnectedRequest: 'skipped before synthesis if res.destroyed' };
  results.summary = { inputToPlayingMs: summary(results.baseline.map(v => v.inputToPlayingMs)), llmMs: summary(results.baseline.map(v => v.llmMs)),
    fullCloudWavMs: summary(results.tts.filter(v => v.engine === 'dashscope' && v.label === 'baseline-full').map(v => v.completeMs)),
    firstSentenceCloudWavMs: summary(results.tts.filter(v => v.engine === 'dashscope' && v.label === 'first-sentence').map(v => v.completeMs)),
    cloudFirstPcmMs: summary(results.tts.filter(v => v.engine === 'dashscope').map(v => v.firstPcmMs)) };
  save(); report('W12 measured: ' + JSON.stringify(results.summary));
}
module.exports = { install, run };

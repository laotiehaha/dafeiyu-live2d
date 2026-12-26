'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { BrowserWindow, clipboard, screen, globalShortcut } = require('electron');

module.exports = async ({ root, stageRepo, panel, stage, report, read, capture, until, delay, requestCount, shortcutHandlers }) => {
  const invoke = action => read(panel, `window.petManager.diagnostics(${JSON.stringify(action)})`);
  const save = patch => read(panel, `window.petCfg.save(${JSON.stringify(patch)})`);
  const click = name => read(panel, `document.querySelector('[data-diagnostic="${name}"]').click(); void 0`);
  const { cfg } = await read(panel, 'window.petCfg.get()');
  const legacy = process.env.PET_QA_FRESH_PATCH === '1';

  // Reproduce the old manager's single shared path, then verify both the saved
  // migration and switching the real form without writing a mismatched path.
  const configFile = path.join(root, 'data', 'config.json');
  const originalConfig = fs.readFileSync(configFile, 'utf8');
  const formerPath = path.join(root, 'data', 'voice-model-paraformer', 'fixture');
  try {
    const { asrModelDirs, ...old } = JSON.parse(originalConfig);
    fs.writeFileSync(configFile, JSON.stringify({ ...old, asrEngine: 'sensevoice', asrModelDir: formerPath }));
    const saved = async () => (await read(panel, 'window.petCfg.get()')).cfg;
    const field = () => read(panel, '[asrEngine.value, asrModelDir.value, asrModelDir.required]');
    const choose = name => read(panel, `asrEngine.value = ${JSON.stringify(name)}; asrEngine.dispatchEvent(new Event('change')); void 0`);
    assert.equal((await saved()).asrModelDir, '');
    assert.equal((await saved()).asrModelDirs.paraformer, formerPath);
    await read(panel, `document.querySelector('#pageVoice').click(); document.querySelector('#asrOptions').open = true; void 0`);
    await read(panel, 'loadConfig()');
    assert.deepEqual(await field(), ['sensevoice', '', false]);
    await choose('paraformer');
    assert.deepEqual(await field(), ['paraformer', formerPath, true]);
    await read(panel, `asrModelDir.value = 'paraformer draft'; void 0`);
    await choose('sensevoice');
    assert.deepEqual(await field(), ['sensevoice', '', false]);
    await choose('paraformer');
    assert.deepEqual(await field(), ['paraformer', 'paraformer draft', true]);
    await save({ asrEngine: 'paraformer' });
    assert.equal((await saved()).asrModelDir, formerPath);
    await save({ asrEngine: 'sensevoice' });
    assert.equal((await saved()).asrModelDir, '');
    await assert.rejects(save({ asrModelDir: formerPath }), /识别引擎和模型目录不匹配/);
    if (process.argv.includes('--manager')) {
      await choose('sensevoice');
      panel.setContentSize(640, 850);
      await read(panel, "document.querySelector('#asrOptions').scrollIntoView({ block: 'center' }); void 0");
      await delay(150);
      await capture(panel, path.join(root, 'asr-settings.png'));
    }
    report('PASS legacy ASR path migration and separate SenseVoice/Paraformer paths and drafts in Settings');
  } finally {
    fs.writeFileSync(configFile, originalConfig);
    await read(panel, 'loadConfig()');
  }

  const first = await until(async () => {
    const { data } = await invoke('read');
    return data.stage.runtimeReadyMs != null && data.stage.webgl ? data : null;
  }, 'initial diagnostic ready');
  assert.equal(first.stage.port, 'reachable');
  assert.equal(first.stage.runtime, 'ready');
  assert.equal(first.stage.patch, 'current');
  assert.equal(first.stage.patchMissing, 0);
  assert.equal(first.stage.patchMarkers + first.stage.patchUnverified, 12);
  if (legacy) assert.equal(first.stage.patchMarkers, 12);
  assert.equal(first.stage.model, true);
  assert.notEqual(first.stage.webgl, 'unavailable');
  const bounds = stage.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  assert.ok(Math.abs(workArea.y + workArea.height - bounds.y - bounds.height) <= 1, 'default near view above taskbar');
  for (const key of ['Control+Shift+Z', 'Control+Shift+Space']) assert.equal(typeof shortcutHandlers.get(key), 'function');
  const registered = [...shortcutHandlers.keys()].filter(key => globalShortcut.isRegistered(key));
  shortcutHandlers.get('Control+Shift+Z')();
  await until(() => read(stage, `document.querySelector('#pet-reply-card')?.hidden === false`), 'desktop shortcut handler');
  await read(stage, `document.querySelector('#pet-reply-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); void 0`);
  await until(() => read(stage, `document.querySelector('#pet-reply-card')?.hidden === true`), 'desktop reply closes');
  report(`PASS native stage ${first.stage.webgl}, patch ${first.stage.patchMarkers + first.stage.patchUnverified}/12${legacy ? ' from a clean copy' : ''}, ${first.displays.length} display(s): ${first.displays.join(', ')}%; near view and desktop shortcut handler`);
  report(`INFO OS shortcut registrations: ${registered.join(', ') || 'none available on this desktop'}`);

  const rendererSize = () => read(stage, '[innerWidth, innerHeight, devicePixelRatio]');
  const initialSize = await rendererSize();
  const point = screen.getCursorScreenPoint;
  let cursor = { x: bounds.x + 150, y: bounds.y + 150 };
  screen.getCursorScreenPoint = () => cursor;
  const pointer = (event, buttons) => read(stage, `window.dispatchEvent(new PointerEvent('${event}', { pointerId: 17, isPrimary: true, button: 0, buttons: ${buttons}, altKey: true, bubbles: true })); void 0`);
  for (let i = 0; i < 9; i++) {
    const before = stage.getBounds();
    const offset = i % 2 === 0 ? -80 : 80;
    await pointer('pointerdown', 1);
    await delay(120);
    cursor = { x: cursor.x + offset, y: cursor.y + offset };
    await until(() => Math.abs(stage.getBounds().y - (before.y + offset)) <= 3, 'Alt drag moves real window');
    await pointer('pointerup', 0);
    await until(async () => {
      const { cfg } = await read(panel, 'window.petCfg.get()');
      return Math.abs(cfg.y - stage.getBounds().y) <= 1;
    }, 'saved drag position');
    const current = await rendererSize();
    assert.equal(current[2], initialSize[2]);
    assert.ok(current.slice(0, 2).every((size, axis) => Math.abs(size - initialSize[axis]) <= 1), `same-display drag accumulated a size change: ${initialSize} → ${current}`);
  }
  screen.getCursorScreenPoint = point;
  const moved = stage.getBounds();
  await until(async () => {
    const { cfg } = await read(panel, 'window.petCfg.get()');
    return Math.abs(cfg.x - moved.x) <= 1 && Math.abs(cfg.y - moved.y) <= 1;
  }, 'saved move');
  stage.close();
  await until(() => stage.isDestroyed(), 'old stage window closes');
  await read(panel, 'window.petManager.control("show")');
  const reopened = await until(() => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('stage=1')), 'reopened stage');
  await until(() => read(reopened, "document.querySelector('#scene')?.dataset.runtime === 'ready'"), 'reopened model ready');
  assert.ok(Math.abs(reopened.getBounds().x - moved.x) <= 1 && Math.abs(reopened.getBounds().y - moved.y) <= 1, 'saved position restored on reopen');
  await read(panel, 'window.petManager.control("taskbar")');
  await until(() => { const b = reopened.getBounds(); return Math.abs(workArea.y + workArea.height - b.y - b.height) <= 1; }, 'taskbar restore');
  report('PASS nine injected Alt drags on native window, saved position restored on reopen, taskbar restore; no cumulative resize (<=1 DIP)');

  const expected = await read(panel, 'window.petManager.chat("send", "calm")');
  assert.notEqual(expected?.ok, false);
  await until(async () => {
    const { data } = await invoke('read');
    return data.tts.sample?.actual === 'kokoro' && data.timing.replyMs != null && data.timing.firstPlayingMs != null;
  }, 'recent timings from a real browser playback with fixture audio');
  await until(async () => !(await read(panel, 'window.petManager.chat("get")')).state?.active, 'chat settles');
  const last = (await invoke('read')).data.turn;
  assert.equal(last.status,'done');
  assert.equal(last.requests,1);
  assert.equal(last.tags,'main');
  assert(last.firstPlayingMs > 0 && last.firstPlayingMs <= last.totalMs);
  for (const phase of ['context','main','stage','synthesis','playback']) assert(last.spans.some(s=>s.phase===phase && s.end>=s.start),'missing timing phase '+phase);
  const usage = await read(panel,'window.petManager.usage("summary",{days:1})');
  assert.equal(usage.turns[0].report.firstPlayingMs,last.firstPlayingMs);
  assert.equal(usage.turns[0].calls,last.requests);
  report('PASS R4 timer and per-turn charges agree; firstPlayingMs='+last.firstPlayingMs);
  const visibility = await read(panel,`(() => {
    const vendor=document.getElementById('chatVendor'), search=document.getElementById('chatWebSearch');
    const option=document.getElementById('legacyRoutingOption'), saved=vendor.value;
    const setVendor=value=>{ vendor.value=value; vendor.dispatchEvent(new Event('change')); };
    setVendor('deepseek');
    const before=option.hidden;
    search.click();
    const enabled=!option.hidden;
    search.click();
    const disabled=option.hidden;
    setVendor(saved);
    return [before,enabled,disabled,option.hidden];
  })()`);
  assert.deepEqual(visibility,[true,true,true,true]);
  report('PASS reply, synthesis and playback timings captured from an isolated conversation');

  const closed = http.createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const closedPort = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const patch = path.join(stageRepo, 'web', 'app.mjs');
  const appSource = fs.readFileSync(patch, 'utf8');
  fs.writeFileSync(patch, appSource.replace('whale-pet-patch:fps', 'removed-fps-marker').replaceAll('pixi.ticker.maxFPS', 'pixi.ticker.oldLimit'));
  const privatePath = path.join(root, 'PRIVATE_MODEL_PATH');
  await save({ stagePort: closedPort, modelDir: privatePath, chatSpeech: false });
  const broken = (await invoke('port')).data;
  assert.equal(broken.stage.port, 'unreachable');
  assert.equal(broken.stage.patch, 'outdated');
  assert.equal(broken.stage.model, false);
  assert.equal(broken.tts.enabled, false);
  assert.equal((await invoke('speech')).data.tts.test, null);
  fs.writeFileSync(patch, appSource);
  await save({ stagePort: cfg.stagePort, modelDir: cfg.modelDir, chatSpeech: true });
  assert.equal((await invoke('port')).data.stage.port, 'reachable');
  report('PASS missing model, refused loopback port, outdated patch and disabled voice give distinct statuses');

  const dir = path.join(root, 'data', 'cosyvoice-runtime');
  fs.mkdirSync(path.join(dir, 'node_modules', '@qvac', 'sdk'), { recursive: true });
  const model = path.join(dir, 'models', 'sets', 'fixture');
  fs.mkdirSync(model, { recursive: true });
  for (const name of ['llm', 'flow', 'hift']) fs.writeFileSync(path.join(model, `cosyvoice3-${name}`), '');
  const pcm = Buffer.alloc(3200);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 12) * 1500), i * 2);
  const wav = require('./src/dashscope').pcmToWav(pcm, 16000);
  let calls = 0, fail = false, copy;
  const write = clipboard.writeText;
  clipboard.writeText = value => { copy = value; };
  const cosy = http.createServer(async (req, res) => {
    calls++;
    if (req.url === '/health') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ok: true, ready: true, gpu: true, modelLoadMs: 12, voice: { ref: privatePath },
        last: { backendDevice: 0, backendId: 0, text: 'PRIVATE_CHAT' }, secret: 'PRIVATE_KEY' }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(JSON.parse(Buffer.concat(chunks)).text, '主人，语音测试完成。');
    if (fail) { res.statusCode = 500; return res.end('PRIVATE_KEY ' + privatePath); }
    res.setHeader('x-cosy-backend', 'cpu');
    res.end(wav);
  });
  await new Promise(resolve => cosy.listen(0, '127.0.0.1', resolve));
  try {
    const before = requestCount();
    await save({ ttsEngine: 'cosyvoice3', cosyVoicePort: cosy.address().port, cosyVoicePrewarm: false });
    await read(panel, `document.querySelector('#pageSettings').click(); document.querySelector('[aria-controls=diagnosticsSetup]').click(); void 0`);
    await until(() => read(panel, `[...document.querySelectorAll('#diagnosticRows dt')].some(el=>el.textContent==='临时委托')
      && [...document.querySelectorAll('#diagnosticRows dt')].some(el=>el.textContent==='语音测试结果')`), 'diagnostic panel render');
    await click('copy');
    await until(() => copy, 'clipboard data');
    assert.equal(calls, 0);
    assert.equal(requestCount(), before);
    await click('speech');
    await until(() => read(panel, `document.querySelector('#diagnosticNotice').textContent.includes('已生成')`), 'test synthesis UI');
    const result = (await invoke('copy')).data;
    assert.deepEqual(result.commissions, { enabled: false, waiting: 0, sources: [] });
    assert.equal(result.tts.test.actual, 'cosyvoice3');
    assert.equal(result.tts.cosy.backend, 'cpu');
    assert.equal(result.tts.cosy.gpuFallback, true);
    assert.equal(calls, 2, 'one health request and one fixed synthesis');
    assert.equal(JSON.parse(copy).tts.cosy.gpuFallback, true);
    assert.doesNotMatch(copy, /PRIVATE_|model\.onnx|\bhttps?:|[a-z]:\\|主人|波形|voiceRef/i);
    assert.equal(requestCount(), before);
    fail = true;
    const fallback = (await invoke('speech')).data.tts.test;
    assert.equal(fallback.actual, 'kokoro');
    assert.deepEqual(fallback.reasons, ['cosyvoice3-failed']);
    report('PASS read/copy cause no speech or dialogue requests; fixed synthesis detects requested GPU using CPU and engine fallback; clipboard export excludes private payloads');

    for (const width of [1080, 640]) {
      panel.setContentSize(width, 850);
      await delay(160);
      const layout = await read(panel, `(() => {
        const details = document.querySelector('#runtimeDiagnostics');
        const page = document.querySelector('#settingsPage');
        return { viewport: innerWidth, overflow: page.scrollWidth > page.clientWidth + 1,
          buttons: [...details.querySelectorAll('button')].every(b => !b.disabled && b.offsetWidth > 0) };
      })()`);
      assert.equal(layout.viewport, width);
      assert.equal(layout.overflow, false);
      assert.equal(layout.buttons, true);
      await capture(panel, path.join(root, `diagnostics-${width}.png`));
    }
    report('PASS diagnostic controls and layout at 1080 and 640 DIP');
  } finally { clipboard.writeText = write; await new Promise(resolve => cosy.close(resolve)); }
};

'use strict';

const { app, BrowserWindow, nativeImage, safeStorage, net, screen } = require('electron');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const scratch = process.env.PET_SCREEN_QA;
if (!scratch || !path.basename(scratch).startsWith('.tmp-screen-')) throw Error('Run scripts/qa-screen.cjs');
const fixtures = process.argv.includes('--screen-test-fixtures');
const display = process.env.PET_SCREEN_DISPLAY === '1';
const scene = process.env.PET_SCREEN_SCENE === '1';
app.setPath('userData', path.join(scratch, fixtures ? 'fixtures' : 'data'));
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  if (fixtures) {
    if (display) {
      const bounds = screen.getPrimaryDisplay().bounds;
      const cover = new BrowserWindow({ ...bounds, frame: false, fullscreen: true, alwaysOnTop: true, show: false,
        skipTaskbar: true, backgroundColor: '#1757ac' });
      await cover.loadURL('data:text/html,<body style="margin:0;background:%231757ac">');
      cover.setAlwaysOnTop(true, 'screen-saver');
      cover.show();
      await wait(450);
      fs.writeFileSync(path.join(scratch, 'display-ready'), '');
      const changed = setInterval(() => {
        if (!fs.existsSync(path.join(scratch, 'display-change'))) return;
        clearInterval(changed);
        void cover.webContents.executeJavaScript("document.body.style.background='#ab271f';void 0");
      }, 100);
      setTimeout(() => app.exit(0), 24_000).unref();
      return;
    }
    const work = screen.getPrimaryDisplay().workArea;
    const patterns = [['DOCK-31', '#ab271f'], ['HARBOR-72', '#1757ac']];
    if (process.env.PET_SCREEN_LIVE !== '1') patterns.push(['BLANK-00', '#000000']);
    for (const [i, [marker, color]] of patterns.entries()) {
      const blank = marker === 'BLANK-00';
      const window = new BrowserWindow({ x: work.x + 24 + i * 412, y: work.y + Math.max(40, work.height - 285),
        width: 400, height: 246, show: false, frame: !blank, skipTaskbar: true, title: `桌宠视觉测试 ${marker}` });
      const label = scene ? (i === 0 ? '连接正常' : '错误：连接已中断') + '<br>' + marker : blank ? '' : marker;
      await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<title>桌宠视觉测试 ${marker}</title><body style="margin:0;background:${color};color:white;font:700 36px system-ui;display:grid;place-items:center;text-align:center;height:100vh"><div>${label}</div></body>`));
      window.showInactive();
    }
    setTimeout(() => app.exit(0), 55000).unref();
    return;
  }
  const live = process.env.PET_SCREEN_LIVE === '1';
  const report = { date: new Date().toISOString(), fixture: 'Synthetic local windows, no real desktop content', calls: 0 };
  const child = spawn(process.execPath, [__filename, '--screen-test-fixtures'], { windowsHide: true, stdio: 'ignore' });
  child.on('error', () => {});
  try {
    const { windowSources, captureWindow, openCapture } = require('../src/screen-capture');
    if (display) {
      report.fixture = 'Full-screen opaque synthetic color cover, local pixels only';
      const ready = path.join(scratch, 'display-ready');
      const deadline = Date.now() + 9000;
      while (!fs.existsSync(ready) && Date.now() < deadline) await wait(100);
      assert(fs.existsSync(ready), 'Synthetic cover did not open');
      const sources = await windowSources('screen');
      const selected = sources.find(source => source.display_id === String(screen.getPrimaryDisplay().id));
      assert(selected, 'Selected synthetic monitor could not be identified');
      const controller = new AbortController();
      const reader = await openCapture({ ...selected, kind: 'screen' }, controller.signal);
      const uniform = (sample, blue) => {
        let matching = 0;
        for (let i = 0; i < sample.length; i += 4) {
          if (blue ? sample[i + 2] > sample[i] * 2 && sample[i + 2] > 115 : sample[i] > sample[i + 2] * 2 && sample[i] > 115) matching++;
        }
        return matching / (sample.length / 4) > .995;
      };
      try {
        assert(uniform((await reader.read(true)).sample, true), 'Expected synthetic blue coverage');
        fs.writeFileSync(path.join(scratch, 'display-change'), '');
        const changeBy = Date.now() + 4000;
        while (Date.now() < changeBy) {
          if (uniform((await reader.read(true)).sample, false)) { report.changedFrameVerified = true; break; }
          await wait(100);
        }
        assert(report.changedFrameVerified, 'Expected synthetic red update on the same stream');
        controller.abort();
        await assert.rejects(reader.read(true));
        report.stopVerified = true;
      } finally { reader.close(); }
      report.passed = true;
      return;
    }
    const start = Date.now();
    let sources;
    while (Date.now() - start < 12000) {
      sources = await windowSources();
      if (['DOCK-31', 'HARBOR-72', ...(live ? [] : ['BLANK-00'])].every(mark => sources.some(v => v.name.includes(mark)))) break;
      await wait(200);
    }
    assert(sources.some(v => v.name.includes('DOCK-31')));
    const selected = sources.find(v => v.name.includes('HARBOR-72')); assert(selected);
    const captureAt = Date.now();
    const signal = AbortSignal.timeout(35000);
    const image = await captureWindow(selected, signal);
    report.captureMs = Date.now() - captureAt;
    report.image = { width: image.width, height: image.height, bytes: image.bytes };
    const bitmap = nativeImage.createFromDataURL(image.url).getBitmap();
    const pixel = 4 * (Math.floor(image.height / 4) * image.width + Math.floor(image.width / 4));
    assert(bitmap[pixel] > 100 && bitmap[pixel] > bitmap[pixel + 2] * 2, 'Selected blue fixture, not the red fixture');
    report.selectedWindowVerified = true;
    if (live) {
      const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/config.json'), 'utf8'));
      const { screenModel, readScreen } = require('../src/screen-vision');
      const model = screenModel(cfg.chatConnection); assert(model, 'Configured model not in initial allowlist');
      const key = safeStorage.decryptString(Buffer.from(cfg.chatConnection.encryptedKey, 'base64'));
      const compare = process.env.PET_SCREEN_COMPARE === '1';
      let earlier;
      if (compare || scene) {
        const prior = await captureWindow(sources.find(v => v.name.includes('DOCK-31')), signal);
        earlier = { url: prior.url, at: Date.now() - 5000 };
      }
      const sentAt = Date.now();
      const question = scene ? '和主人一起看画面。先核对当前画面的证据，再决定要不要接话。'
        : compare ? '刚才到现在，画面中间的英文编号从什么变成了什么？按先后写出两组编号。' : '请写出窗口中间的大字。';
      const reply = await readScreen(model, key, image.url, question, {
        signal, earlier, currentAt: sentAt, automatic: scene, change: scene ? 'region' : undefined, moods: ['neutral', 'thinking', 'happy'],
        fetcher: (...args) => { assert.equal(++report.calls, 1); return net.fetch(...args); },
      });
      report.modelMs = Date.now() - sentAt;
      report.usage = reply.usage;
      if (scene) {
        report.sceneKind = reply.scene?.kind;
        report.groundedWarning = report.sceneKind === 'warning' && /中断|断开|掉线/u.test(reply.text);
        assert(report.groundedWarning, 'The synthetic disconnection did not produce an evidence-backed warning');
      } else {
        report.recognized = /HARBOR\s*-\s*72/iu.test(reply.text);
        assert(report.recognized, 'Did not recognize the marker in the selected window');
      }
      if (compare && !scene) {
        report.orderedFramesVerified = /DOCK\s*-\s*31[\s\S]*HARBOR\s*-\s*72/iu.test(reply.text);
        assert(report.orderedFramesVerified, 'Did not recognize both fixture markers in order');
      }
    } else {
      const sampleAt = Date.now();
      const sample = await captureWindow(selected, signal, { sampleOnly: true });
      assert.deepEqual(Object.keys(sample), ['sample']);
      assert.equal(sample.sample.length, 32 * 18 * 4);
      assert.equal(image.sample.length, sample.sample.length);
      assert(sample.sample[2] > sample.sample[0], 'Selected window produced blue pixels in the local sample');
      report.sampleMs = Date.now() - sampleAt;
      report.sampleBytes = sample.sample.length;
      const blank = sources.find(v => v.name.includes('BLANK-00')); assert(blank);
      await assert.rejects(captureWindow(blank, signal), /没取得清晰画面/u);
      report.blankRejected = true;
      await assert.rejects(captureWindow({ id: selected.id, name: 'Synthetic renamed source' }, signal), /重新选择/u);
      report.changedSourceRejected = true;
    }
    report.passed = true;
  } catch (error) { report.passed = false; report.error = error.message; }
  finally {
    child.kill();
    fs.writeFileSync(path.join(scratch, 'result.json'), JSON.stringify(report));
    app.exit(report.passed ? 0 : 1);
  }
}).catch(() => app.exit(1));

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { BrowserWindow } = require('electron');
const { pathToFileURL } = require('node:url');
const LABELS = { happy: '开心', excited: '兴奋', proud: '得意', shy: '害羞', affectionate: '撒娇', playful: '调皮',
  greeting: '问候', annoyed: '嫌弃', sleepy: '困倦', surprised: '惊讶', sad: '难过', flustered: '慌张', confused: '困惑',
  thinking: '思考', pout: '闹别扭', neutral: '平静' };

module.exports = async function ({ root, panel, stage, read, until, delay, report, port }) {
  const { afterglowPlan } = require(path.join(root, 'src/chat-performance'));
  const { samplePoints } = await import(pathToFileURL(path.join(root, 'stage/web/engine.mjs')).href);
  const labels = LABELS;
  const before = process.env.PET_QA_AFTERGLOW_BEFORE === '1';
  const emotions = before ? ['happy', 'proud', 'shy', 'affectionate', 'playful', 'excited', 'greeting'] : Object.keys(labels);
  const records = [];
  async function compile(plan) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/compile', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan }),
    });
    assert.equal(response.status, 200, plan.title + ' compiles');
    const compiled = await response.json();
    assert.deepEqual(compiled.warnings, [], plan.title + ' is within model ranges');
    return compiled;
  }
  stage.setSize(380, 680);
  for (const emotion of emotions) {
    const plan = afterglowPlan(emotion);
    assert(plan, emotion + ' has a distinct supported profile');
    const compiled = await compile(plan);
    if (!before) for (const level of ['subtle', 'strong']) await compile(afterglowPlan(emotion, 'natural', level));
    const preview = read(panel, `window.petManager.performance('preview', {emotion:${JSON.stringify(emotion)}})`);
    preview.catch(() => {});
    await until(() => read(stage, `window.__stageEngine?.job?.compiled?.sourcePlan?.title===${JSON.stringify(plan.title)} && window.__stageEngine.elapsed>1.05`), emotion + ' visible peak');
    const ids = [...new Set(compiled.tracks.map(track => track.id))];
    // Cubism may restore saved parameters after drawing. The driver's committed
    // values capture what was actually applied before physics and deformation.
    const observe = () => read(stage, `({elapsed:window.__stageEngine.elapsed,amplitude:window.__stageEngine.amplitude,
      values:Object.fromEntries(${JSON.stringify(ids)}.map(id=>[id,window.__stageEngine.current.get(id)]))})`);
    function verify(observed) {
      assert(Math.abs(observed.values.ParamEyeLOpen - observed.values.ParamEyeROpen) < 0.03, emotion + ' lids stay paired');
      for (const id of ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeBallX', 'ParamEyeBallY', 'ParamMouthForm', 'AngleY', 'AngleZ']) {
        const track = compiled.tracks.find(track => track.id === id && !track.expression);
        if (!track) continue;
        const rest = /Eye[LR]Open/.test(id) ? 1 : 0;
        const expected = rest + (samplePoints(track.points, observed.elapsed - track.start) - rest) * observed.amplitude;
        assert(Math.abs(observed.values[id] - expected) < (id.startsWith('Angle') ? 1.4 : 0.13), emotion + ' visibly drives ' + id);
      }
    }
    const observed = await observe();
    if (!before) verify(observed);
    const peak = observed.values;
    const shot = await stage.webContents.capturePage();
    fs.writeFileSync(path.join(root, 'afterglow-' + emotion + '.png'), shot.toPNG());
    const size = shot.getSize();
    const rect = { x: Math.round(size.width * 0.14), y: Math.round(size.height * 0.08),
      width: Math.round(size.width * 0.72), height: Math.round(size.height * 0.44) };
    fs.writeFileSync(path.join(root, 'face-' + emotion + '.png'), shot.crop(rect).toPNG());
    let settled;
    if (!before) {
      // Check the actual second expression once both eyes have reopened.
      const lids = plan.actions.find(a => a.frames?.[0].values.ParamEyeLOpen != null).frames;
      const reopen = lids.findLastIndex(f => f.values.ParamEyeLOpen < 0.1) + 1;
      assert(reopen > 0 && reopen < lids.length, emotion + ' blink has a release');
      await until(() => read(stage, `window.__stageEngine.elapsed >= ${lids[reopen].time + 0.28}`), emotion + ' second pose');
      settled = await observe();
      verify(settled);
      const moved = ids.some(id => /^(ParamEye|ParamBrow|ParamMouth|EyeSmile|CheeckPuff)/.test(id) &&
        Math.abs(settled.values[id] - peak[id]) > 0.055);
      assert(moved, emotion + ' face changes after the blink');
      const second = await stage.webContents.capturePage();
      fs.writeFileSync(path.join(root, 'settled-' + emotion + '.png'), second.crop(rect).toPNG());
    }
    assert.equal((await preview).status, 'completed', emotion + ' completes');
    await delay(180);
    const restored = await read(stage, `Object.fromEntries(${JSON.stringify(ids.filter(id => !['ParamEyeLOpen','ParamEyeROpen'].includes(id)))}.map(id=>[id,window.__stageEngine.current.get(id)]))`);
    for (const id of ids.filter(id => /^(key|ParamMouth|EyeSmile|Mouth|ParamBrow|BrowInnerUp|CheeckPuff)/.test(id))) {
      assert(Math.abs(restored[id]) < 0.03, emotion + ' clears ' + id);
    }
    records.push({ emotion, peak, settled, restored });
    report('PASS visible ' + emotion + ': completed and restored');
  }
  await renderComparison(root, emotions);
  if (!before) {
    await renderComparison(root, emotions, 'settled');
    report('PASS afterglow compiler: ' + emotions.length * 3 + ' intensity profiles, no warnings');
  }
  fs.writeFileSync(path.join(root, 'afterglow-telemetry.json'), JSON.stringify(records, null, 2));
  report('PASS visual comparison: ' + emotions.length + ' real rendered profiles');
};

async function renderComparison(root, emotions, phase = 'face') {
  // Two rows fit a real Windows viewport, so no face is hidden below a clipped
  // screenshot or a horizontal scrollbar on high-DPI monitors.
  for (let start = 0; start < emotions.length; start += 8) {
    const group = emotions.slice(start, start + 8);
    const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>' +
      'body{margin:0;padding:16px;background:#e8eef3;color:#193747;font:17px system-ui,"Microsoft YaHei"}' +
      'main{display:grid;grid-template-columns:repeat(4,235px);gap:12px}figure{margin:0;background:#fff}' +
      'img{display:block;width:235px;height:auto}figcaption{padding:8px}</style><main>' +
      group.map(emotion => `<figure><img src="${pathToFileURL(path.join(root, phase + '-' + emotion + '.png')).href}"><figcaption>${LABELS[emotion]} · ${emotion}</figcaption></figure>`).join('') + '</main></html>';
    const filename = path.join(root, 'afterglow-contact.html');
    fs.writeFileSync(filename, html);
    const contact = new BrowserWindow({ show: false, width: 1040, height: 750 });
    try {
      await contact.loadFile(filename);
      await new Promise(resolve => setTimeout(resolve, 150));
      assert(await contact.webContents.executeJavaScript('document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight'), 'all comparison faces are visible');
      const imageName = (phase === 'face' ? 'afterglow-comparison' : 'afterglow-settled') + (start ? '-2' : '') + '.png';
      fs.writeFileSync(path.join(root, imageName), (await contact.webContents.capturePage()).toPNG());
    } finally { contact.destroy(); }
  }
}
module.exports.renderComparison = renderComparison;

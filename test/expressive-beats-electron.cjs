'use strict';

const assert = require('node:assert/strict');

const scenes = {
  shy: { text: '我本来就很会啊。主人别一直看我嘛。', anchor: '主人别一直看我嘛', ids: ['ParamEyeBallY', 'AngleZ'] },
  teasing: { text: '好吧，这次算你赢。明天可别求我放水。', anchor: '明天可别求我放水', ids: ['ParamBrowLY', 'EyeSmile'] },
  reassuring: { text: '今天先到这里。剩下的我们明天慢慢来。', anchor: '剩下的我们明天慢慢来', ids: ['ParamBrowLY', 'LeanInput'] },
  glance_aside: { text: '我才没有在等你。只是刚好往那边看。', anchor: '只是刚好往那边看', ids: ['ParamEyeBallX', 'ParamEyeBallY'] },
};
const longText = scenes.shy.text + Array.from({ length: 14 }, (_, i) => `第${i + 1}段，主人，这句话接着上一段继续说完。`).join('');

function fixture(name) {
  if (name === 'beat-long') {
    return { text: longText, emotion: 'excited', tone: 'natural', intensity: 'subtle', beats: [{ anchor: scenes.shy.anchor, kind: 'shy' }] };
  }
  const kind = name.slice('beat-'.length);
  const scene = name.startsWith('beat-') && scenes[kind];
  if (!scene) return null;
  return { text: scene.text, emotion: 'neutral', tone: 'natural', intensity: 'subtle', beats: [{ anchor: scene.anchor, kind }] };
}

async function run({ panel, stage, read, until, delay, report, state, send, submitted, metrics, excited, moodPort, requests }) {
  await read(panel, 'window.petCfg.save({interactive:true,bridge:false})');
  const api = async endpoint => (await fetch(`http://127.0.0.1:${moodPort}${endpoint}`)).json();
  const shape = await until(async () => { const { zones } = await api('/zones?scan'); return zones?.bbox ? zones : null; }, 'model silhouette');
  const { top, bottom } = shape.bbox;
  const head = shape.rows.filter(row => row.y >= top + .065 * (bottom - top) && row.y <= top + .136 * (bottom - top))
    .sort((a, b) => b.w - a.w)[0];
  assert(head?.w > .08, 'fixture has a calibrated opaque head band');
  const beforeStroke = submitted.length, beforeRequests = requests();
  const touches = (await api('/touches')).items.length;
  await read(stage, `(() => {
    const row = ${JSON.stringify(head)};
    const r = document.getElementById('model-canvas').getBoundingClientRect();
    for (const fraction of [.33,.66,.33,.66]) document.dispatchEvent(new MouseEvent('mousemove', {
      bubbles:true, clientX:r.left+(row.l+row.w*fraction)*r.width, clientY:r.top+row.y*r.height,
    }));
  })()`);
  await until(() => submitted.slice(beforeStroke).some(plan => plan.title === '点触 · 轻歪头'), 'head stroke produces local pose');
  await until(() => read(stage, "window.__stageEngine.job?.compiled?.sourcePlan?.title === '点触 · 轻歪头'"), 'head stroke reaches the Live2D engine');
  assert.equal((await api('/touches')).items.length, touches, 'stroke does not enter tap bridge');
  assert.equal(requests(), beforeRequests);
  assert.notEqual(await read(stage, "document.querySelector('#pet-bubble').style.opacity"), '1', 'single stroke does not speak');
  await delay(1400);
  report('PASS a calibrated head stroke produces a quiet local pose, without chat or tap bridge');
  await read(stage, `(() => {
    const engine = window.__stageEngine;
    engine.pipeline.add('qa-turn-beat', 55, ctx => {
      const peaks = window.qaBeatPeaks;
      if (!engine.job || !peaks) return;
      for (const id of Object.keys(peaks)) peaks[id] = Math.max(peaks[id], Math.abs(ctx.target.get(id) || 0));
    });
  })()`);
  const beats = async enabled => {
    const saved = await read(panel, "window.petManager.performance('options-save',{chatExpressiveBeats:" + enabled + "})");
    assert.equal(saved.chatExpressiveBeats,enabled);
  };
  assert.equal(await read(panel, "window.petManager.performance('options').then(o=>o.chatExpressiveBeats)"), true);
  for (const enabled of [false, true]) {
    await beats(enabled);
    for (const [kind, scene] of Object.entries(scenes)) {
      const before = submitted.length, count = requests();
      await read(stage, `window.qaPages=[];window.qaBeatPeaks=${JSON.stringify(Object.fromEntries(scene.ids.map(id => [id, 0])))};void 0`);
      await send(`beat-${kind}`);
      await until(async () => requests() === count + 1 && !(await state()).active, `beat ${kind} completed`);
      const plans = submitted.slice(before).filter(plan => plan.title.startsWith('聊天表演'));
      assert.equal(plans.length, 1);
      const accents = plans[0].actions.filter(action => action.kind === 'trajectory' && action.duration === 0.85);
      assert.equal(accents.length > 0, enabled, `${kind}: ${JSON.stringify(plans[0].actions)}`);
      const turn = await read(panel,'window.petManager.diagnostics("read").then(x=>x.data.turn)');
      assert.deepEqual([turn.beats,turn.located,turn.compiled,turn.executed],enabled ? [1,1,1,1] : [0,0,0,0], kind);
      assert.deepEqual(await read(stage, 'window.qaPages'), [scene.text]);
      const peaks = await read(stage, 'window.qaBeatPeaks');
      if (enabled) assert(scene.ids.some(id => peaks[id] > 0.08), `${kind} should drive the model: ${JSON.stringify(peaks)}`);
      metrics.push({ case: kind, enabled, accents: accents.length, peaks, requests: requests() - count });
      report(`PASS ${enabled ? 'B' : 'A'} ${kind}: one model request, one opening plan, exact dialogue`);
    }
  }
  const count = requests(), before = submitted.length;
  const pageCount = await read(stage, `window.__petBubblePages(${JSON.stringify(longText)}).length`);
  assert(pageCount >= 4);
  await read(stage, 'window.qaPages=[];void 0');
  await send('beat-long');
  await until(async () => requests() === count + 1 && !(await state()).active, 'multi-page reply completed', 80000);
  const openings = submitted.slice(before).filter(plan => plan.title.startsWith('聊天表演'));
  assert.equal(openings.length, 1);
  assert(openings[0].title.includes(excited.name));
  assert.equal((await read(stage, 'window.qaPages')).join(''), longText);
  metrics.push({ case: 'authored-multi-page', pageCount, openings: openings.length, requests: requests() - count });
  report('PASS turn beats enabled: one full authored opening and intact dialogue across all pages');
  await beats(false);
}

module.exports = { fixture, run };

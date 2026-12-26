'use strict';

const assert = require('node:assert/strict');

module.exports = async function ({ panel, stage, read, until, delay, report, state, submitted, excited, metrics }) {
  await read(stage, `(() => {
    const engine = window.__stageEngine;
    const ids = ['AngleX','AngleY','AngleZ','PositionX','PositionZ','LeanInput','ParamEyeBallX','ParamEyeBallY','ParamMouthOpenY'];
    let before;
    engine.pipeline.add('qa-presence-before', 24, c => { before = ids.map(id => c.target.get(id) || 0); });
    engine.pipeline.add('qa-presence-after', 26, c => {
      window.qaPresence = Object.fromEntries(ids.map((id, i) => [id, +((c.target.get(id) || 0) - before[i]).toFixed(3)]));
    });
    engine.pipeline.add('qa-presence-speech', 55, c => {
      const a = window.__petAudio;
      if (!engine.job || !a || a.paused || a.ended) return;
      const sample = window.qaPresenceSpeech;
      if (!sample) return;
      sample.frames++;
      sample.mouth = Math.max(sample.mouth, c.target.get('ParamMouthOpenY') || 0);
      sample.leak ||= Object.values(window.qaPresence).some(v => v !== 0);
    });
  })()`);
  const pose = () => read(stage, 'window.qaPresence');
  await until(pose, 'first measured Live2D frame');
  const still = values => Object.values(values).every(v => v === 0);
  const setMotion = async value => {
    const saved = await read(panel, "window.petManager.performance('options-save',{chatPresenceMotion:" + value + "})");
    assert.equal(saved.chatPresenceMotion,value);
  };
  assert.equal(await read(panel, "window.petManager.performance('options').then(o=>o.chatPresenceMotion)"),true);
  await read(panel, "window.petManager.performance('options-save',{chatLife:false})");
  await setMotion(false);
  await until(async () => still(await pose()), 'baseline restored');

  async function run(enabled) {
    const start = submitted.length;
    await read(stage, 'window.qaPresenceSpeech={frames:0,mouth:0,leak:false};void 0');
    const idle = enabled ? await until(async () => {
      const sample = await pose(); return Math.abs(sample.PositionX) > .25 && sample;
    }, 'B idle shift') : await pose();
    const turn = global.__qaPresence.record();
    await until(async () => (await state()).phase === 'recording', 'recording');
    global.__qaPresence.transcribe(turn);
    const listen = enabled ? await until(async () => {
      const sample = await pose(); return sample.LeanInput > 2 && sample.AngleY > 1.5 && sample;
    }, 'B listening posture') : await pose();
    global.__qaPresence.submit('presence-ab', turn);
    await until(async () => (await state()).phase === 'thinking', 'thinking');
    const think = enabled ? await until(async () => {
      const sample = await pose(); return sample.AngleY < -1.2 && sample.AngleZ > 1.3 && sample;
    }, 'B thinking posture') : await pose();

    await until(async () => !(await state()).active, 'reply ended');
    const duringReply = await read(stage, 'window.qaPresenceSpeech');
    assert(duringReply.frames > 0 && duringReply.mouth > .02 && !duringReply.leak,
      `preset and mouth run together without interference: ${JSON.stringify(duringReply)}`);
    await until(() => submitted.slice(start).some(p => p.title.startsWith('情绪余韵 · excited · ') && p.desktopTake?.part === 'tail'), 'emotional tail submitted');
    const plans = submitted.slice(start);
    const openings = plans.filter(p => p.title.startsWith('聊天表演'));
    assert.equal(openings.length, 1);
    assert(openings[0].title.includes(excited.name));
    const tail = plans.find(p => p.desktopTake?.part === 'tail');
    assert.deepEqual(tail.desktopTake, { ...openings[0].desktopTake, part: 'tail' });
    assert(tail.title.endsWith(openings[0].intent));
    await until(() => read(stage, `Boolean(window.__stageEngine.job)`), 'emotional tail started');
    assert(still(await pose()), 'presence yields to the emotional tail');
    await until(() => read(stage, `!window.__stageEngine.job`), 'afterglow ended');
    if (enabled) {
      assert.notEqual(idle.PositionX, 0);
      for (const sample of [idle, listen, think]) assert.equal(sample.ParamMouthOpenY, 0);
      await until(async () => !still(await pose()), 'idle resumes after the afterglow');
    } else {
      assert([idle, listen, think].every(still), 'A is the unchanged renderer');
    }
    const reading = await read(stage, "window.qaPages.filter(t => t === '主人，这下可以放心啦。').length");
    assert.equal(reading, enabled ? 2 : 1);
    const snapshot = { idle, listen, think, mouthDuringPreset: +duringReply.mouth.toFixed(3) };
    metrics.push({ case: enabled ? 'B' : 'A', ...snapshot });
    report(`PASS ${enabled ? 'B' : 'A'} same reply, bound preset, mouth and emotional tail`);
  }

  await run(false);
  await setMotion(true);
  await run(true);

  // Interrupt a listening turn and switch back to A without reloading the stage.
  const turn = global.__qaPresence.record();
  await until(async () => (await pose()).LeanInput > 2, 'second listening turn');
  await read(panel, `window.petManager.chat('stop',${turn.id})`);
  await until(async () => !(await state()).active && Math.abs((await pose()).LeanInput) < .1, 'interrupted pose released');
  await setMotion(false);
  await until(async () => still(await pose()), 'A restored live');
  await delay(120);
  assert(still(await pose()));
  report('PASS listening interrupt and immediate return to A');
  await read(panel,"window.petManager.performance('options-save',{chatLife:true})");
  const lifeStatus=()=>read(panel,"window.petManager.performance('life-status')");
  const listen=global.__qaPresence.record();
  await until(async()=>(await lifeStatus()).activity==='倾听','life listening');
  await read(panel,"window.petManager.chat('stop',"+listen.id+")");
  await until(async()=>!(await state()).active,'listening stopped');
  assert.equal((await lifeStatus()).left,0);
  await read(panel,"window.petManager.chat('send','你真棒')");
  await until(async()=>(await lifeStatus()).left===3,'praise delivered',25000);
  await until(async()=>Math.abs((await pose()).LeanInput)>.15,'live posture after preset',15000);
  const sample=await pose();
  assert(Object.entries(sample).every(([k,v])=>k==='LeanInput'||v===0));
  await read(panel,"window.petManager.performance('life-reset')");
  global.__qaPresence.stroke();
  await until(async()=>(await lifeStatus()).source==='本地点触','completed stroke changes life');
  await read(panel,"window.petManager.performance('options-save',{chatLife:false})");
  await until(async()=>still(await pose()),'life released');
  report('PASS R4-D live lean only after speech, cancelled listening and instant rollback');
};

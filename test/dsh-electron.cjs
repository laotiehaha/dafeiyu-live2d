'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { zstdCompressSync } = require('node:zlib');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

const dirOf = root => path.join(root, 'sessions');
const logFile = (root, project, id) => path.join(dirOf(root), project, id, 'session.v4.jsonl.zstd');
const append = (file, ...events) => fs.appendFileSync(file, zstdCompressSync(Buffer.from(events.map(event => JSON.stringify(event) + '\n').join(''))));

let legacyWatcher;
exports.setup = async root => {
  for (const [project, id, depth, preset] of [
    ['alpha', 'session-locked', 0, 'coding'], ['alpha', 'session-alpha-recent', 0, 'coding'],
    ['beta', 'session-beta-recent', 0, 'coding'], ['beta', 'session-helper', 1, 'coding'],
    ['beta', 'session-pet', 0, 'custom-pet'],
  ]) {
    const file = logFile(root, project, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const time = new Date(Date.now() - (id === 'session-locked' ? 5000 : project === 'alpha' ? 3000 : depth || id === 'session-pet' ? 0 : 1000));
    append(file, { type: 'session', id, cwd: 'D:/fixture/' + project, createdAt: time.toISOString(), delegationDepth: depth, agentPreset: preset });
    fs.utimesSync(file, time, time);
  }
  fs.writeFileSync(path.join(root, 'pet-bridge.json'), JSON.stringify({ petSessionId: 'session-pet' }));
  if (process.platform === 'win32') {
    const script = path.join(root, 'integ', 'dsh-watch.mjs');
    const modern = fs.readFileSync(script);
    fs.writeFileSync(script, `import fs from 'node:fs';\nfs.writeFileSync(process.argv[2], String(process.pid));\nprocess.send('legacy ready');\nsetTimeout(() => process.exit(), 60000);\n`);
    try {
      legacyWatcher = spawn(process.env.PET_QA_DSH_NODE, [script, path.join(root, 'data', 'watch.pid')],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      const [ready] = await Promise.race([once(legacyWatcher, 'message'), sleep(6000, [])]);
      assert.equal(ready, 'legacy ready');
    } finally { fs.writeFileSync(script, modern); }
  }
  return { dshWatch: true, autoMood: true, dshSessionsDir: dirOf(root), dshFollowMode: 'session', dshFollowSession: 'session-locked', bridge: true };
};

exports.run = async ({ root, panel, stage, read, until, delay, report, capture, state, send, submitted, port, moodPort, requestCount }) => {
  const shell = `http://127.0.0.1:${moodPort}`;
  const stageUrl = `http://127.0.0.1:${port}`;
  const request = async (url, body) => {
    const res = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    return { ...await res.json(), httpStatus: res.status };
  };
  const snapshot = () => read(panel, 'window.petManager.dshWatch()');
  await until(async () => (await snapshot()).selected?.id === 'session-locked', 'Electron spawned watcher with locked target');
  if (legacyWatcher) {
    await until(() => legacyWatcher.exitCode !== null || legacyWatcher.signalCode !== null, 'old watcher replaced');
    report('PASS only the exact legacy watcher owning the PID file is replaced on launch');
  }
  assert.deepEqual((await snapshot()).sessions.map(s => s.id).sort(), ['session-alpha-recent', 'session-beta-recent', 'session-locked']);

  // Use the same worker against the same on-disk logs to verify the other
  // selection modes and an absent lock without changing the running settings.
  for (const [mode, wanted, expected] of [
    ['recent', '', 'session-beta-recent'], ['project', 'alpha', 'session-alpha-recent'], ['session', 'gone', null],
  ]) {
    const worker = spawn(process.execPath, [path.join(root, 'integ', 'dsh-watch.mjs')], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_SESSIONS_DIR: dirOf(root), WHALE_PET_DATA: path.join(root, 'data', 'worker-' + mode),
        WHALE_PET_DSH_MODE: mode, WHALE_PET_DSH_PROJECT: wanted, WHALE_PET_DSH_SESSION: wanted } });
    let observed;
    worker.on('message', message => {
      if (message.type === 'snapshot') observed = message.snapshot;
      else if (worker.connected) worker.send({ id: message.id, result: 'applied' });
    });
    try {
      await until(() => observed, mode + ' watcher snapshot', 6000);
      assert.equal(observed.selected?.id || null, expected);
      if (!expected) assert.equal(observed.state, 'missing');
    } finally {
      const exited = once(worker, 'exit');
      worker.disconnect();
      await exited;
    }
  }
  await read(panel, `document.querySelector('#pageDsh').click(); void 0`);
  await until(() => read(panel, '!document.getElementById("dshFollowFields").disabled'), 'DSH form loaded');
  for (const width of [1080, 640]) {
    panel.setContentSize(width, 760);
    await delay(150);
    assert.equal(await read(panel, `document.querySelector('#dshFollowSession').value`), 'session-locked');
    assert.match(await read(panel, `document.querySelector('#dshFollowStatus').textContent`), /正在跟随 alpha/);
    assert(await read(panel, `(() => {
      const page = document.getElementById('dshPage');
      const nav = document.querySelector('.page-nav');
      return page.clientWidth > 0 && page.scrollWidth <= page.clientWidth && nav.scrollWidth <= nav.clientWidth
        && ['dshWatch', 'dshAutoMood', 'tickBubble', 'bridge'].every(id => page.contains(document.getElementById(id)));
    })()`));
    await capture(panel, path.join(root, `dsh-link-${width}.png`));
  }
  await read(panel, 'document.getElementById("dshOpenCommissions").click();void 0');
  assert(await read(panel, 'document.getElementById("pageSchedule").checked && !document.getElementById("scheduleCommissionsView").hidden'));
  await read(panel, 'document.getElementById("pageDsh").click();void 0');
  const follow = (mode, target, value) => read(panel, `(() => {
    const mode = document.getElementById('dshFollowMode');
    mode.value = ${JSON.stringify(mode)};
    mode.dispatchEvent(new Event('change'));
    document.getElementById(${JSON.stringify(target)}).value = ${JSON.stringify(value)};
    document.getElementById('dshFollowForm').requestSubmit();
  })()`);
  await follow('project', 'dshFollowProject', 'alpha');
  await until(async () => (await snapshot()).selected?.id === 'session-alpha-recent', 'new project applied without restart');
  await follow('session', 'dshFollowSession', 'session-locked');
  await until(async () => (await snapshot()).selected?.id === 'session-locked', 'session lock restored');
  const toggle = async (id, key, value) => {
    await read(panel, `document.getElementById(${JSON.stringify(id)}).click();void 0`);
    await until(() => read(panel, `(async () => !document.getElementById(${JSON.stringify(id)}).disabled &&
      (await window.petCfg.get()).cfg[${JSON.stringify(key)}] === ${value})()`), key + ' saved');
  };
  await toggle('dshAutoMood', 'autoMood', false);
  await until(async () => (await snapshot()).state === 'stopped', 'turning off expressions stops unneeded watcher');
  await toggle('dshAutoMood', 'autoMood', true);
  await until(async () => (await snapshot()).selected?.id === 'session-locked', 'watcher resumed with original lock');
  await toggle('bridge', 'bridge', false);
  assert.equal((await request(shell + '/status')).bridge, false);
  await toggle('bridge', 'bridge', true);
  report('PASS DSH page at 1080/640 DIP: live project and session changes, expression and touch switches, commission navigation');

  // A plan launched by the workbench is allowed to continue while the watcher
  // independently detects a tool call. Its parameters are never sent to bubbles.
  const external = await request(stageUrl + '/api/execute', { backend: 'web', source: 'qa-workbench', plan: {
    version: 1, title: 'qa-workbench', intent: 'test', summary: 'test', actions: [{ kind: 'trajectory', duration: 15,
      frames: [{ time: 0.4, values: { AngleZ: 2 } }, { time: 14, values: { AngleZ: 0 } }] }],
  } });
  assert.equal(external.httpStatus, 201);
  const file = logFile(root, 'alpha', 'session-locked');
  append(file, { type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } }, { type: 'tool/call', seq: 2,
    time: Date.now(), data: { name: 'pwsh', callId: 'one', arguments: '{"command":"PRIVATE_COMMAND"}' } });
  await until(() => submitted.some(p => p.title.startsWith('联动 · shell')), 'DSH attempts a lower-priority plan');
  const active = (await request(stageUrl + '/api/state')).activeJob;
  assert.equal(active.id, external.id);
  assert.notEqual(active.status, 'interrupted');
  assert.match((await request(shell + '/tick')).last?.text || '', /跑/);
  assert.doesNotMatch(JSON.stringify(await request(shell + '/tick')), /PRIVATE_COMMAND/);
  await request(stageUrl + '/api/stop-job', { jobId: external.id });
  await until(async () => (await request(stageUrl + '/api/state')).activeJob?.source?.startsWith('联动 · shell'), 'DSH resumes after workbench releases');
  report('PASS workbench job survives a DSH collision; phase bubble uses generic copy');

  await read(panel, "document.querySelector('#pageChat').click(); void 0");
  const dshJob = (await request(stageUrl + '/api/state')).activeJob.id;
  await send('calm');
  await until(async () => (await state()).active, 'foreground chat started');
  const receipt = { dshReplyId: 'qa-receipt-id', text: '桥接回话测试。', expiresAt: Date.now() + 12_000 };
  assert.equal((await request(shell + '/say', receipt)).delivery, 'busy');
  const count = submitted.filter(p => p.title.startsWith('联动 ·')).length;
  // Tool state changes while she is talking, then ends. Stale stage work must not interrupt.
  append(file, { type: 'tool/call', seq: 3, time: Date.now(), data: { name: 'read', callId: 'two' } });
  await until(async () => !(await state()).active, 'foreground chat finished');
  assert.equal(submitted.filter(p => p.title.startsWith('联动 ·')).length, count);
  const jobs = (await request(stageUrl + '/api/state')).jobs;
  assert.equal(jobs.find(j => j.id === dshJob).status, 'interrupted');
  append(file, { type: 'turn/end', seq: 4, time: Date.now(), data: { turn: 1 } });
  // “回复结束”后舞台仍可能在收尾。像实际桥接插件一样，忙时只重试同一个 ID，不延长过期时间。
  let retryLogged = false;
  await until(async () => {
    const accepts = await Promise.all([request(shell + '/say', receipt), request(shell + '/say', receipt)]);
    const deliveries = accepts.map(r => r.delivery);
    assert(deliveries.every(value => ['busy','queued','displayed'].includes(value)), JSON.stringify(deliveries));
    if (!deliveries.includes('busy')) return true;
    if (!retryLogged) {
      const job = (await request(stageUrl + '/api/state')).activeJob;
      report('Receipt retry: ' + JSON.stringify({ deliveries, source: job?.source, status: job?.status }));
      retryLogged = true;
    }
    await delay(160);
    return false;
  }, 'concurrent receipts accepted before expiry', receipt.expiresAt - Date.now());
  await until(async () => (await request(shell + '/say', receipt)).delivery === 'displayed', 'actual renderer acknowledges reply');
  assert.equal((await read(stage, 'window.qaPages')).filter(t => t === receipt.text).length, 1);
  assert.equal((await request(shell + '/say', { ...receipt, dshReplyId: 'qa-expired-id', expiresAt: Date.now() - 1000 })).delivery, 'expired');
  report('PASS chat preempts only the DSH job; stage sends real displayed receipt once and rejects expired replies');

  await until(async () => !(await state()).active, 'previous DSH reply finished');
  const touch = await request(stageUrl + '/api/execute', { backend: 'web', source: 'qa-local-touch', plan: {
    version: 1, title: 'qa-local-touch', actions: [{ kind: 'nod', at: 0, duration: 1.5, strength: .3 }],
  } });
  assert.equal(touch.httpStatus, 201);
  const voiced = { dshReplyId: 'qa-dsh-voiced-happy', text: '主人，摸摸头好开心。', emotion: 'happy', voice: true, expiresAt: Date.now() + 12_000 };
  assert.equal((await request(shell + '/say', voiced)).delivery, 'busy');
  assert.equal((await read(stage, 'window.qaPages')).filter(t => t === voiced.text).length, 0);
  await until(async () => (await request(stageUrl + '/api/state')).jobs.find(job => job.id === touch.id)?.status === 'completed', 'local touch finishes on its own');
  const start = submitted.length;
  assert.equal((await request(shell + '/say', voiced)).delivery, 'queued');
  await until(async () => (await request(shell + '/say', voiced)).delivery === 'displayed', 'voiced DSH reply reaches the stage');
  await until(async () => (await request(shell + '/status')).lastSay?.text === voiced.text, 'DSH reply played through speech');
  await until(async () => (await request(stageUrl + '/api/state')).activeJob?.source === 'DSH · 点触回话', 'stage accepted the DSH expression');
  // 开心有多种演法。断言本轮情绪、演法和面部参数，不把“开心”绑定为一种道具。
  const { takeNames } = require('./src/chat-acting');
  const happyFace = plan => plan.title.startsWith('聊天表演 · happy · ') &&
    takeNames.happy.includes(plan.intent) && plan.actions.some(action =>
      action.label === '双眼同步' && action.frames.some(frame => frame.values.ParamEyeLOpen !== 1));
  assert(submitted.slice(start).some(happyFace));
  assert.equal((await read(stage, 'window.qaPages')).filter(t => t === voiced.text).length, 1);
  report('PASS DSH voice and happy expression play together after the existing touch motion releases the stage');

  await until(async () => !(await state()).active, 'voiced DSH reply finished');
  await read(panel, 'window.petCfg.save({ interactive: true, bridge: false })');
  const localStart = submitted.length;
  const requestsBeforeTap = requestCount();
  const localLine = '唔…主人的手好暖。';
  assert.equal((await request(shell + '/touch', { zone: 'head' })).ok, true);
  await until(async () => (await request(shell + '/status')).lastSay?.text === localLine, 'local touch reply played through speech');
  const localStatus = await request(shell + '/status');
  assert.equal(localStatus.bridge, false);
  assert.equal(localStatus.lastSay.engine, process.env.PET_QA_COSY_PORT ? 'cosyvoice3' : 'kokoro');
  await until(async () => (await request(stageUrl + '/api/state')).jobs.some(job => job.source === '点触 · 本地回话'), 'local touch reply owns the stage');
  assert(submitted.slice(localStart).some(happyFace));
  assert.equal((await read(stage, 'window.qaPages')).filter(t => t === localLine).length, 1);
  assert.equal(requestCount(), requestsBeforeTap);
  report(`PASS a single head tap plays one local bubble, happy expression and ${localStatus.lastSay.engine} speech without DSH or a model request`);
  await until(async()=>!(await state()).active,'local finishes');
  await delay(5100);
  const endpoint=require('node:http').createServer((req,res)=>{req.resume();res.destroy();});
  await new Promise(resolve=>endpoint.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+endpoint.address().port+'/event';
  await read(panel,'window.petCfg.save({interactive:true,bridge:true,bridgeUrl:'+JSON.stringify(url)+'})');
  const before=await read(stage,'window.qaPages.length');
  await request(shell+'/touch',{zone:'head'});
  await until(async()=>(await snapshot()).bridgeDelivery==='unknown','post-connect drop');
  await delay(500);
  assert.equal(await read(stage,'window.qaPages.length'),before);
  await new Promise(resolve=>endpoint.close(resolve));
  await request(shell+'/touch',{zone:'head'});
  await until(async()=>(await snapshot()).bridgeDelivery==='refused','refused before connect');
  await until(()=>read(stage,'window.qaPages.length>'+before),'one local fallback');
  await until(async()=>!(await state()).active,'fallback finished');
  assert.equal(await read(stage,'window.qaPages.length'),before+1);
  report('PASS disconnected after accept stays unknown; refused connection gives one local reply');
};

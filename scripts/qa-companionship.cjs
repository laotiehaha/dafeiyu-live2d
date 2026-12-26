'use strict';
const {prepareFixture,verifyFixture}=require('./lib/qa-fixture.cjs');

// Isolated Electron + real Jingyu compiler/renderer; model and speech are fixtures.
// node scripts/qa-companionship.cjs [--voice-call | --presence-motion | --memory-only | --proactive-only | --afterglow-only | --reload-only] [--keep]
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'data/config.json'), 'utf8'));
const stage = path.resolve(cfg.jingyuRepo);
const modelSource = path.resolve(cfg.modelDir || path.join(stage, 'model', 'DeepSeek'));
const globalPresets = path.join(stage, '.local/presets.json');
const fresh = process.argv.includes('--fresh-patch');
const emptyStage = process.argv.includes('--no-presets');
const protectedFiles = [path.join(root, 'data/config.json'), globalPresets];
const digest = file => fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
const hashes = protectedFiles.map(digest);
const scratch = fs.mkdtempSync(path.join(root, 'test/.tmp-companionship-'));
const streamModel = 'sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01';
let streamFixture = false;
const copy = (from, to) => fs.cpSync(from, to, { recursive: true });
let result;
try {
  for (const dir of ['src', 'assets']) copy(path.join(root, dir), path.join(scratch, dir));
  fs.mkdirSync(path.join(scratch, 'stage/.local'), { recursive: true });
  for (const name of fs.readdirSync(stage)) {
    if (/\.py$|^core-inventory\.json$/.test(name)) copy(path.join(stage, name), path.join(scratch, 'stage', name));
  }
  for (const dir of ['web', 'performances']) {
    fs.cpSync(path.join(stage,dir), path.join(scratch,'stage',dir), {
      recursive:true,
      filter: file => !fresh || !['model-profile.json','stress-catalog.json'].includes(path.basename(file)),
    });
  }
  if (fresh) {
    const cleanStage = path.join(scratch, 'stage');
    const targets = Object.keys(require('../src/stage-patch').checks);
    const files = targets.map(file => path.join(cleanStage, file));
    for (const file of files) fs.rmSync(file + '.whale-pet-bak', { force: true });
    for (const file of [...targets, 'launch.py']) {
      const original = spawnSync('git', ['-C', stage, 'show', `HEAD:${file}`], { windowsHide: true });
      if (original.status !== 0) throw new Error(`Cannot read clean Jingyu ${file}`);
      fs.writeFileSync(path.join(cleanStage, file), original.stdout);
    }
    const unpatched = files.map(digest);
    const patch = path.join(root, 'patch/apply-jingyu.mjs');
    const patchCommand = (...args) => {
      const run = spawnSync(process.execPath, [patch, '--repo', cleanStage, ...args], { windowsHide: true, encoding: 'utf8' });
      if (run.status !== 0) throw new Error(`Clean Jingyu patch failed: ${run.stderr}`);
    };
    const before = spawnSync(process.execPath, [patch, '--repo', cleanStage, '--check'], { windowsHide:true });
    if (before.status !== 1) throw Error('Expected an unpatched upstream revision');
    patchCommand();
    const patched = files.map(digest);
    const unchanged = expected => files.every((file, i) => digest(file) === expected[i]);
    patchCommand('--check');
    patchCommand();
    if (!unchanged(patched)) throw new Error('Reapplying the patch changed clean Jingyu output');
    patchCommand('--revert');
    if (!unchanged(unpatched)) throw new Error('Revert did not restore the pristine Jingyu files');
    patchCommand();
    if (!unchanged(patched)) throw new Error('Patch output differed after revert');
    copy(modelSource, path.join(scratch, 'model'));
    console.log('PASS original Jingyu rejected before patch, applied twice, reverted and reapplied (' + files.length + ' files)');
  }
  if (!emptyStage && fs.existsSync(globalPresets)) copy(globalPresets, path.join(scratch, 'stage/.local/presets.json'));
  const offline = process.argv.includes('--speech-offline');
  const round6=process.argv.includes('--round6-joint');
  const screenChat = process.argv.includes('--screen-chat');
  const joint=screenChat || round6 || process.argv.includes('--round5-joint');
  prepareFixture(scratch,offline?'offline':joint?'joint':'companion');
  if(joint)copy(path.join(root,screenChat?'test/screen-chat-joint.cjs':round6?'test/round6-joint.cjs':'test/round5-joint.cjs'),path.join(scratch,'joint.cjs'));
  if(process.env.PET_QA_PROFILE==='1') copy(path.join(root,'test/runtime-sample.cjs'),path.join(scratch,'runtime-sample.cjs'));
  const touchVoice = process.argv.includes('--touch-voice');
  const lifeVoice = process.argv.includes('--life-voice') || touchVoice;
  const scenarios = {
    'desktop-operations':'desktop-operations', 'dsh-bridge':'dsh', commissions:'commissions',
    'daily-companionship':'daily-companionship','commission-workflow':'commission-workflow',
    'runtime-diagnostics':'runtime-diagnostics','expressive-beats':'expressive-beats',
    'touch-voice':'touch-voice','cosy-prosody':'cosy-prosody','presence-motion':'presence-motion',
    'speech-segments':'speech-segments','event-reminders':'event-reminder',
    'screen-observation':'screen','memory-only':'memory','proactive-only':'proactive'
  };
  const files = new Set(Object.entries(scenarios).filter(([mode])=>process.argv.includes('--'+mode)).map(([,file])=>file));
  if(files.has('dsh') || files.has('commission-workflow')) copy(path.join(root,'integ'),path.join(scratch,'integ'));
  if(joint || files.has('commission-workflow')) files.add('screen');
  if(lifeVoice) {
    files.add('cosy-prosody');
    copy(path.join(root,'scripts/cosyvoice-server.mjs'),path.join(scratch,'scripts/cosyvoice-server.mjs'));
  }
  for(const file of files) copy(path.join(root,'test',file+'-electron.cjs'),path.join(scratch,file+'-electron.cjs'));
  const manager = process.argv.includes('--manager');
  if (manager) copy(path.join(root,'test/manager-electron.cjs'),path.join(scratch,'manager-electron.cjs'));
  const acting = process.argv.find(arg => /^--acting=(1|2|ui|tails|neutral)$/.test(arg))?.split('=')[1];
  if (acting) copy(path.join(root,'test/acting-electron.cjs'),path.join(scratch,'acting-electron.cjs'));
  copy(path.join(root,'test/afterglow-visual.cjs'),path.join(scratch,'afterglow-visual.cjs'));
  fs.mkdirSync(path.join(scratch, 'scripts'), { recursive: true });
  if (process.argv.includes('--voice-call') || process.argv.includes('--voice-barge')) {
    copy(path.join(root, 'test/voice-call-electron.cjs'), path.join(scratch, 'voice-call-electron.cjs'));
    for (const name of ['voice-activity.py', 'transcribe-local.py']) copy(path.join(root, 'scripts', name), path.join(scratch, 'scripts', name));
    const voiceData = path.join(scratch, 'data', 'voice-model');
    fs.mkdirSync(voiceData, { recursive: true });
    for (const name of ['silero_vad.onnx', 'model.int8.onnx', 'tokens.txt', 'zh.wav']) {
      fs.linkSync(path.join(root, 'data', 'voice-model', name), path.join(voiceData, name));
    }
    const streamSource = path.join(root, 'data', 'voice-model-stream', streamModel);
    const streamTarget = path.join(scratch, 'data', 'voice-model-stream', streamModel);
    const streamFiles = ['model.int8.onnx', 'tokens.txt'];
    streamFixture = streamFiles.every(name => fs.existsSync(path.join(streamSource, name)));
    if (streamFixture) {
      fs.mkdirSync(streamTarget, { recursive: true });
      for (const name of streamFiles) fs.linkSync(path.join(streamSource, name), path.join(streamTarget, name));
    }
    fs.mkdirSync(path.join(scratch, 'data', 'voice-runtime', 'sherpa_onnx'), { recursive: true });
  }
  fs.writeFileSync(path.join(scratch, 'scripts/synthesize-local.py'), [
    'import sys,io,wave,math,struct,os',
    'text=sys.stdin.read()',
    'if "失声" in text: sys.exit(1)',
    'b=io.BytesIO()',
    'with wave.open(b,"wb") as w:',
    ' w.setnchannels(1);w.setsampwidth(2);w.setframerate(16000)',
    ' w.writeframes(b"".join(struct.pack("<h",int(3600*math.sin(i*.17))) for i in range(86400 if os.getenv("PET_QA_BARGE") == "1" else 28800)))',
    'sys.stdout.buffer.write(b.getvalue())',
  ].join('\n'));
  const env = { ...process.env, PET_QA_PYTHON: cfg.pythonPath || 'python', PET_QA_MODEL: process.argv.includes('--fresh-patch') ? path.join(scratch, 'model') : modelSource,
    PET_QA_BASELINE: process.argv.includes('--baseline') ? '1' : '0', PET_QA_CAPTURE_ONLY: process.argv.includes('--capture-only') ? '1' : '0',
    PET_QA_AFTERGLOW_ONLY: process.argv.includes('--afterglow-only') ? '1' : '0', PET_QA_AFTERGLOW_BEFORE: process.argv.includes('--before') ? '1' : '0' };
  env.PET_QA_MANAGER = manager ? '1' : '';
  env.PET_QA_NO_PRESETS = emptyStage ? '1' : '';
  env.PET_QA_ACTING = acting || '';
  env.PET_QA_PROACTIVE_ONLY = process.argv.includes('--proactive-only') ? '1' : '0';
  env.PET_QA_RELOAD_ONLY = process.argv.includes('--reload-only') ? '1' : '0';
  env.PET_QA_PRESENCE = process.argv.includes('--presence-motion') ? '1' : '0';
  env.PET_QA_BARGE = process.argv.includes('--voice-barge') ? '1' : '0';
  env.PET_QA_VOICE_CALL = process.argv.includes('--voice-call') || env.PET_QA_BARGE === '1' ? '1' : '0';
  env.PET_QA_EXPRESSIVE_BEATS = process.argv.includes('--expressive-beats') ? '1' : '0';
  delete env.PET_QA_COSY_PORT;
  delete env.PET_QA_TOUCH;
  env.PET_QA_EXIT_CHECK=process.argv.includes('--timeout-check')?'timeout':process.argv.includes('--exit-check')?'1':'0';
  if (lifeVoice) {
    env.PET_QA_COSY_PORT='isolated';
    if (touchVoice) env.PET_QA_TOUCH='1';
    env.COSY_RUNTIME=path.join(root,'data/cosyvoice-runtime');
    env.COSY_QVAC_CONFIG=path.join(scratch,'data/qvac.json');
    env.COSY_REF=cfg.cosyVoiceRef||'';
    env.COSY_REF_TEXT=cfg.cosyVoiceRefText||'';
    env.PET_QA_COSY_RESULTS=path.join(scratch,'life-voice');
  } else if (process.argv.includes('--cosy-prosody')) {
    env.PET_QA_COSY_PORT = String(Number(cfg.cosyVoicePort) || 61945);
    env.PET_QA_COSY_RESULTS = path.join(root, 'data/cosyvoice-runtime/r2-05');
  }
  if (env.PET_QA_VOICE_CALL === '1') {
    env.PYTHONPATH = path.join(root, 'data', 'voice-runtime');
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PET_QA_STREAM_AVAILABLE = streamFixture ? '1' : '0';
  }
  env.PET_QA_MEMORY_ONLY = process.argv.includes('--memory-only') ? '1' : '0';
  env.PET_QA_MEMORY_CAPTURE = process.argv.includes('--memory-capture') ? '1' : '0';
  env.PET_QA_SPEECH_SEGMENTS = process.argv.includes('--speech-segments') ? '1' : '0';
  env.PET_QA_EVENT_REMINDERS = process.argv.includes('--event-reminders') ? '1' : '0';
  env.PET_QA_SCREEN = process.argv.includes('--screen-observation') ? '1' : '0';
  env.PET_QA_DIAGNOSTICS = process.argv.includes('--runtime-diagnostics') ? '1' : '0';
  env.PET_QA_DSH = process.argv.includes('--dsh-bridge') ? '1' : '0';
  env.PET_QA_COMMISSIONS = process.argv.includes('--commissions') ? '1' : '0';
  env.PET_QA_DAILY = process.argv.includes('--daily-companionship') ? '1' : '0';
  env.PET_QA_DESKTOP_OPS = process.argv.includes('--desktop-operations') ? '1' : '0';
  env.PET_QA_COMMISSION_WORKFLOW = process.argv.includes('--commission-workflow') ? '1' : '0';
  if (env.PET_QA_DSH === '1') env.PET_QA_DSH_NODE = process.execPath;
  env.PET_QA_FRESH_PATCH = process.argv.includes('--fresh-patch') ? '1' : '0';
  delete env.ELECTRON_RUN_AS_NODE;
  result = spawnSync(process.env.PET_QA_ELECTRON || require('electron'), [path.join(scratch, 'qa.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: env.PET_QA_EXIT_CHECK==='timeout'?15000:240000 });
  if(env.PET_QA_EXIT_CHECK!=='0'){
    if(env.PET_QA_EXIT_CHECK==='timeout' ? result.error?.code!=='ETIMEDOUT' : result.status!==73)throw Error('Expected simulated premature exit');
    const check=spawnSync(process.execPath,[path.join(root,'scripts/lib/check-qa-exit.cjs'),path.join(scratch,'check.json')],{timeout:8000,windowsHide:true});
    if(check.status!==0)throw Error('Isolated process or loopback listener still active');
    if(!protectedFiles.every((file,i)=>digest(file)===hashes[i]))throw Error('Configuration changed');
    console.log('PASS simulated Electron '+(env.PET_QA_EXIT_CHECK==='timeout'?'timeout':'exit')+' released Python and both ports');
    result={status:0};
    return;
  }
  verifyFixture(scratch,result);
  const log = path.join(scratch, 'result.log');
  if (fs.existsSync(log)) process.stdout.write(fs.readFileSync(log, 'utf8'));
  if (result.status !== 0) process.stderr.write((result.stderr || result.error?.message || '').slice(-3000));
  const report = { date: new Date().toISOString(), mode: env.PET_QA_VOICE_CALL === '1' ? 'voice-call' : env.PET_QA_PRESENCE === '1' ? 'presence-motion' : env.PET_QA_SCREEN === '1' ? 'screen-observation' : env.PET_QA_EVENT_REMINDERS === '1' ? 'event-reminders' : env.PET_QA_SPEECH_SEGMENTS === '1' ? 'P4' : env.PET_QA_MEMORY_ONLY === '1' ? 'P3' : env.PET_QA_RELOAD_ONLY === '1' ? 'stage-reload' : env.PET_QA_PROACTIVE_ONLY === '1' ? 'P2' : env.PET_QA_AFTERGLOW_ONLY === '1' ? 'afterglow-visual' : env.PET_QA_BASELINE === '1' ? 'baseline' : 'P1',
    fixture: lifeVoice ? 'fixture dialogue, simulated noon, real CosyVoice 3 GPU, isolated Jingyu and muted Electron' : env.PET_QA_DIAGNOSTICS === '1' ? 'real isolated Jingyu and Windows window; fixture dialogue, TTS, GPU fallback, clipboard and pointer events' : env.PET_QA_COSY_PORT ? 'fixture LLM, real local CosyVoice GPU, isolated Jingyu and muted Electron; forced failure uses fixture Kokoro PCM' : env.PET_QA_VOICE_CALL === '1' ? 'WAV microphone fixture, real Silero + SenseVoice + Jingyu; fixture LLM and TTS' : env.PET_QA_AFTERGLOW_ONLY === '1' ? 'real isolated Jingyu + Live2D previews, no model or TTS calls' :
      'local model responses + 1.8s PCM WAV, real isolated Jingyu + Live2D',
    productionUnchanged: protectedFiles.every((file, i) => digest(file) === hashes[i]),
    sourcePresetsSha256: hashes[1], passed: result.status === 0, electronExit: result.status,
    results: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [],
  };
  const metrics = path.join(scratch, 'metrics.json');
  if (fs.existsSync(metrics)) report.metrics = JSON.parse(fs.readFileSync(metrics, 'utf8'));
  const profiles = path.join(scratch, 'afterglow-telemetry.json');
  const memoryMetrics = path.join(scratch, 'memory-telemetry.json');
  const speechMetrics = path.join(scratch, 'speech-segments-telemetry.json');
  if (fs.existsSync(speechMetrics)) report.speech = JSON.parse(fs.readFileSync(speechMetrics, 'utf8'));
  if (fs.existsSync(memoryMetrics)) report.memory = JSON.parse(fs.readFileSync(memoryMetrics, 'utf8'));
  if (fs.existsSync(profiles) && env.PET_QA_AFTERGLOW_BEFORE !== '1') report.profiles = JSON.parse(fs.readFileSync(profiles, 'utf8'));
  const reportFile = env.PET_QA_VOICE_CALL === '1' ? 'VOICE-CALL-QA-RESULT.json' : env.PET_QA_PRESENCE === '1' ? 'PRESENCE-MOTION-QA-RESULT.json' : env.PET_QA_SCREEN === '1' ? 'SCREEN-QA-RESULT.json' : env.PET_QA_EVENT_REMINDERS === '1' ? 'EVENT-REMINDER-QA-RESULT.json' : env.PET_QA_SPEECH_SEGMENTS === '1' ? 'COMPANIONSHIP-P4-QA-RESULT.json' : env.PET_QA_MEMORY_ONLY === '1' ? env.PET_QA_MEMORY_CAPTURE === '1' ? 'MEMORY-UI-BASELINE.json' : 'COMPANIONSHIP-P3-QA-RESULT.json' : env.PET_QA_RELOAD_ONLY === '1' ? 'STAGE-RELOAD-QA-RESULT.json' : env.PET_QA_PROACTIVE_ONLY === '1' ? 'COMPANIONSHIP-P2-QA-RESULT.json' : env.PET_QA_AFTERGLOW_ONLY === '1' ? (env.PET_QA_AFTERGLOW_BEFORE === '1' ? 'AFTERGLOW-QA-BEFORE.json' : 'AFTERGLOW-QA-RESULT.json') :
    env.PET_QA_BASELINE === '1' ? 'COMPANIONSHIP-QA-BASELINE.json' : 'COMPANIONSHIP-QA-RESULT.json';
  const round2Mode = touchVoice ? 'touch-voice' : lifeVoice ? 'life-voice' : env.PET_QA_DIAGNOSTICS === '1' ? 'runtime-diagnostics' : env.PET_QA_BARGE === '1' ? 'voice-barge' : env.PET_QA_EXPRESSIVE_BEATS === '1' ? 'expressive-beats' : env.PET_QA_COSY_PORT ? 'cosy-prosody' : report.mode;
  const output = env.PET_QA_DESKTOP_OPS === '1' ? 'ROUND3-QA-DESKTOP.json' : env.PET_QA_DAILY === '1' ? 'ROUND3-QA-DAILY.json' : env.PET_QA_COMMISSION_WORKFLOW === '1' ? 'ROUND3-QA-WORKFLOW.json' : env.PET_QA_COMMISSIONS === '1' ? 'ROUND3-QA-COMMISSIONS.json' : env.PET_QA_DSH === '1' ? 'DSH-BRIDGE-QA-RESULT.json' : process.argv.includes('--round2') || env.PET_QA_COSY_PORT || env.PET_QA_DIAGNOSTICS === '1' ? `ROUND2-QA-${round2Mode}.json` : reportFile;
  if (!offline && !joint && !acting && !manager && !process.argv.includes('--no-report')) fs.writeFileSync(path.join(root, 'docs', touchVoice?'ROUND4-E-TOUCH.json':lifeVoice?'ROUND4-D-VOICE.json':output), JSON.stringify({ ...report, mode: env.PET_QA_DESKTOP_OPS === '1' ? 'desktop-operations' : env.PET_QA_DAILY === '1' ? 'daily-companionship' : env.PET_QA_COMMISSION_WORKFLOW === '1' ? 'commission-workflow' : env.PET_QA_COMMISSIONS === '1' ? 'commissions' : env.PET_QA_DSH === '1' ? 'dsh-bridge' : round2Mode }, null, 2) + '\n');
  if (!report.productionUnchanged) throw new Error('Production configuration or presets changed during QA');
  process.exitCode = result.status === 0 ? 0 : 1;
} finally {
  if (result?.status !== 0 || process.argv.includes('--keep')) {
    process.stdout.write('QA artifacts: ' + scratch + '\n');
  } else if (path.dirname(scratch) === path.join(root, 'test') && path.basename(scratch).startsWith('.tmp-companionship-')) {
    fs.rmSync(scratch, { recursive: true });
  }
}

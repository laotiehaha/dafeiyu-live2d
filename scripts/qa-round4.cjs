'use strict';
const {prepareFixture,verifyFixture}=require('./lib/qa-fixture.cjs');
// Run only on explicit --live. Uses the existing app connection and local voice,
// never a real transcript, microphone, schedule, or production memory database.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const cfgFile=path.join(root,'data/config.json');
const cfg=JSON.parse(fs.readFileSync(cfgFile,'utf8'));
const stage=cfg.jingyuRepo, presets=path.join(stage,'.local/presets.json');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
if (!process.argv.includes('--live') || cfg.chatConnection?.vendor!=='deepseek' ||
    !cfg.chatConnection.webSearch || cfg.ttsEngine!=='cosyvoice3') throw Error('Requires --live, configured DeepSeek search and local CosyVoice 3');
const before=[hash(cfgFile),hash(presets)];
const listening=process.argv.includes('--listening');
const chatSet=process.argv.includes('--chat-set');
const baseline=process.argv.includes('--baseline');
const scratch=fs.mkdtempSync(path.join(root,'test/.tmp-companionship-r4-'));
const copy=(from,to)=>fs.cpSync(from,path.join(scratch,to),{recursive:true});
const load=name=>fs.readFileSync(path.join(root,name),'utf8');
try {
  for(const dir of ['src','assets']) copy(path.join(root,dir),dir);
  for(const name of fs.readdirSync(stage)) if (/\.py$|^core-inventory\.json$/.test(name)) copy(path.join(stage,name),'stage/'+name);
  for(const dir of ['web','performances']) copy(path.join(stage,dir),'stage/'+dir);
  copy(presets,'stage/.local/presets.json');
  for(const f of ['transcribe-local.py','cosyvoice-server.mjs']) copy(path.join(root,'scripts',f),'scripts/'+f);
  copy(path.join(root,'test/round4-scenarios.cjs'),'scenarios.cjs');
  if(listening) copy(path.join(root,'test/round4-listening.cjs'),'listening.cjs');
  copy(path.join(root,'test/round4-live.cjs'),'live.cjs');
  fs.mkdirSync(path.join(scratch,'data/voice-runtime/sherpa_onnx'),{recursive:true});
  const {os_crypt}=JSON.parse(load('data/Local State'));
  fs.writeFileSync(path.join(scratch,'data/Local State'),JSON.stringify({os_crypt}));
  prepareFixture(scratch,'round4');
  const env={...process.env,R4_SOURCE:root,R4_LISTEN: listening ? fs.mkdtempSync(path.join(root,'data/round4-listening-')) : '',R4_CHATSET:chatSet?'1':'0',R4_BASE:baseline?'1':'0',PET_QA_MODEL:cfg.modelDir,PET_QA_PYTHON:cfg.pythonPath||'python',
    PYTHONPATH:path.join(root,'data/voice-runtime'),PYTHONDONTWRITEBYTECODE:'1',COSY_QVAC_CONFIG:path.join(scratch,'data/qvac.json')};
  env.R4_JOINT=process.argv.includes('--joint')?'1':'0';
  delete env.R4_REFERENCE;
  if(listening && process.argv.includes('--reuse-controls')){
    const name=process.argv[process.argv.indexOf('--reuse-controls')+1];
    if(!/^round4-listening-[a-z0-9_-]+$/i.test(name)) throw Error('Invalid reference directory');
    env.R4_REFERENCE=path.join(root,'data',name);
  }
  if(listening) console.log('Listening folder',path.basename(env.R4_LISTEN));
  delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[path.join(scratch,'qa.cjs')],{env,windowsHide:true,timeout:915000,encoding:'utf8'});
  if (fs.existsSync(path.join(scratch,'result.log'))) console.log(fs.readFileSync(path.join(scratch,'result.log'),'utf8').split('\n').filter(s=>/^(?:R4 |FAIL Error: R4)/.test(s)).join('\n'));
  if(hash(cfgFile)!==before[0] || hash(presets)!==before[1]) throw Error('Production settings changed');
  verifyFixture(scratch,result);
  const file=path.join(scratch,'r4.json');
  if(fs.existsSync(file)) fs.copyFileSync(file,path.join(root,'docs/ROUND4-'+(chatSet?'CHAT':baseline?'BASELINE':'AB')+'.json'));
  if(result.status!==0) { console.error('R4 isolated process failed',result.status);process.exitCode=1; }
} finally {
  if(path.dirname(scratch)===path.join(root,'test') && path.basename(scratch).startsWith('.tmp-companionship-r4-'))
    fs.rmSync(scratch,{recursive:true,force:true,maxRetries:4,retryDelay:500});
}

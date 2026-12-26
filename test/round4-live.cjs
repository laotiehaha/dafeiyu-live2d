'use strict';
const fs=require('node:fs'),path=require('node:path');
const data=path.join(__dirname,'data');
const chatSet=process.env.R4_CHATSET==='1';
const source=process.env.R4_SOURCE,baseline=process.env.R4_BASE==='1';
let legacy=true,calls=0,recognized=null;
const cfg=JSON.parse(fs.readFileSync(path.join(source,'data/config.json'),'utf8'));
function install() {
  const file=path.join(data,'config.json');
  const settings=JSON.parse(fs.readFileSync(file,'utf8'));
  for(const key of ['width','height','voiceVolume','cosyVoiceGpu','cosyVoicePort','cosyVoiceRef','cosyVoiceRefText','cosyVoiceProsody','chatSpeechIncremental','chatEmotionPresets','chatExpressiveBeats','chatSpeechSegments','asrThreads']) settings[key]=cfg[key];
  Object.assign(settings,{asrModelDir:path.join(source,'data/voice-model'),ttsEngine:'cosyvoice3',cosyVoicePrewarm:false,
    memoryAuto:false,memoryVectors:false,chatAfterglow:false,chatExpressionHints:false});
  fs.writeFileSync(file,JSON.stringify(settings));
  // The key stays encrypted in the original profile until the normal modelKey call.
  const config=require('./src/config'),load=config.load;
  config.load=()=>({...load(),chatConnection:cfg.chatConnection});
  if (chatSet || process.env.R4_LISTEN) return;
  const chat=require('./src/chat'),reply=chat.reply;
  chat.reply=async(config,key,messages,fetcher,moods,context)=>{
    const input=messages.at(-1)?.content;
    if(messages.length!==1 || !/累|坐|陪/u.test(input) || (recognized && recognized!==input)) throw Error('R4 unexpected ASR');
    recognized=input;
    return reply(config,key,messages,async(url,opts)=>{
      if(url!=='https://api.deepseek.com/responses' || ++calls>(baseline?4:20)) throw Error('R4 endpoint or request limit');
      return fetcher(url,opts);
    },moods,{...context,legacyRouting:legacy,persona:undefined});
  };
}
async function run({panel,read,until,delay,state,report}) {
  const probe=global.__r4Probe;
  const results={baseline,rows:[]};
  const stage=s=>report('R4 '+s);
  const save=()=>fs.writeFileSync(path.join(__dirname,'r4.json'),JSON.stringify(results,null,2)+'\n');
  if(process.env.R4_LISTEN) return require('./listening.cjs')(probe,stage);
  if(chatSet) {
    const store=require('./src/usage').openUsage(':memory:');
    try {
      const fetcher=(url,opts)=>{
        if(url!=='https://api.deepseek.com/responses' || ++calls>33 || JSON.parse(opts.body).tools?.length)
          throw Error('R4 chat guard');
        return require('electron').net.fetch(url,opts);
      };
      for(const {id,input} of require('./scenarios.cjs').chat) {
        const trace=require('./src/turn-metrics').createTurn('text'), turnId=store.startTurn();
        const usage=Object.assign(data=>store.record({...data,source:data.phase,turnId}),{begin:trace.begin});
        let reply;
        try { reply=await probe.chatSample(input,fetcher,usage,trace); } catch {}
        const {requests,tags,route,totalMs}=trace.finish(reply?'done':'error');
        const {yuan,priced}=store.summarize(1).turns[0];
        results.rows.push({id,requests,tags,route,totalMs,yuan,priced,tears:reply?.allowTears,chars:reply?.text.length});
        save();
        stage([id,requests,tags,route,totalMs].join(' '));
        if(!reply || calls>=33) throw Error('R4 chat guard');
      }
    } finally { store.close(); }
    return;
  }
  stage('start');
  const existing=await probe.health();
  if(existing?.queue?.synthesizing || existing?.queue?.waiting) throw Error('R4 resident busy');
  if(!existing) await probe.ready();
  const ready=await probe.wait(125000);
  if(!ready?.ready || !ready.gpu) throw Error('R4 GPU not ready');
  results.resident=!!existing;results.loadMs=ready.modelLoadMs;
  const pcm=await probe.sample();
  stage('synthetic PCM ready');
  for(const [index,pathway] of (baseline?['old','old']:['old','new','old','new','new','old','old','new','new','old']).entries()){
    legacy=pathway==='old';
    await read(panel,'window.petManager.chat("clear")');
    const prior=calls;
    await probe.ask(pcm);
    await until(async()=>!(await state()).active,'R4 voice turn',65000);
    const d=await read(panel,'window.petManager.diagnostics("read").then(x=>x.data)');
    const usage=await read(panel,'window.petManager.usage("summary",{days:1})');
    const row=usage.turns[0];
    results.rows.push({pathway,initial:index<2&&!baseline||index===0,hot:d.asr.recent?.hot,backend:d.tts.cosy?.backend,
      chars:[...((await state()).history.at(-1)?.content||'')].length,engine:d.tts.sample?.actual,attempts:calls-prior,yuan:row?.yuan,priced:row?.priced,report:d.turn});
    save();
    stage([pathway,index,d.turn?.status,d.turn?.route,d.turn?.firstPlayingMs,calls-prior,d.tts.cosy?.backend].join(' '));
    if(!d.turn?.firstPlayingMs || d.tts.sample?.actual!=='cosyvoice3' || calls<=prior || d.turn.searches) throw Error('R4 failed turn');
    await delay(300);
  }
}
module.exports={install,run};

'use strict';
const assert=require('node:assert/strict');
const {pcmToWav}=require('./src/dashscope');
const {net}=require('electron');
const marks=[], attempts=[];
let external=0;
function install(){
  const fetch=net.fetch.bind(net);
  net.fetch=(url,...args)=>{
    if(new URL(url.url||url).hostname!=='127.0.0.1'){
      external++;
      throw Error('non-loopback request blocked');
    }
    return fetch(url,...args);
  };
  return {
    mark:name=>marks.push(name),
    async synthesize({text,signal}){
      signal.throwIfAborted();
      attempts.push(text);
      if(text.includes('看错了'))throw Error('fixture synthesis failure');
      if(text.includes('难过')){
        return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{
          marks.push('aborted');
          reject(signal.reason);
        },{once:true}));
      }
      const pcm=Buffer.alloc(16000*2*3);
      for(let i=0;i<pcm.length/2;i++)pcm.writeInt16LE(Math.round(3000*Math.sin(i*.12)),i*2);
      return {wav:pcmToWav(pcm,16000),engine:'kokoro',playbackRate:1};
    }
  };
}
async function run({panel,stage,read,until,delay,report,state,send,requests}){
  const stop=async()=>{
    const active=await state();
    assert(active.active);
    await read(panel,'window.petManager.chat("stop",'+active.turnId+')');
    await until(async()=>!(await state()).active,'turn released');
  };
  await read(stage,`window.qaPlaying=0;const RealAudio=window.Audio;
    const say=window.__petSay;
    window.__petSay=(...args)=>{if(args[3]!=null)window.bubbleAt=Date.now();return say(...args)};
    window.Audio=function(...args){const a=new RealAudio(...args);
    a.addEventListener('playing',()=>{window.qaPlaying++;window.audioAt=Date.now()});return a};
    window.Audio.prototype=RealAudio.prototype;void 0`);
  const start=Date.now();
  await send('fresh');
  await until(()=>read(stage,'window.qaPlaying===1 && window.__petAudio && !window.__petAudio.paused && window.qaPages.length>0'),'first bubble and playback');
  assert.equal(await read(stage,'window.qaPages.join("")'),'新一轮又能得意地表演啦。');
  await until(()=>marks.includes('playPromise'),'playback acknowledgement');
  for(const m of ['audioCall','performanceStart','performanceDone'])assert(marks.includes(m),m);
  const timing=await read(stage,'({bubble:window.bubbleAt,audio:window.audioAt})');
  assert(Number.isFinite(timing.bubble)&&Number.isFinite(timing.audio));
  report('Offline firstPlayingMs='+(timing.audio-start)+' bubbleSkewMs='+Math.abs(timing.bubble-timing.audio));
  await read(stage,'window.qaFirst=window.__petAudio;void 0');
  await stop();
  await until(()=>read(stage,'window.qaFirst.paused'),'audio stopped');
  report('PASS first bubble, muted player playing event, stop acknowledged');
  await send('apology');
  await until(()=>read(stage,'window.qaPages.join("").includes("看错了")'),'text fallback');
  await until(async()=>!(await state()).active,'fallback finished');
  assert(attempts.some(t=>t.includes('看错了')));
  assert.equal(await read(stage,'window.qaPlaying'),1);
  report('PASS synthetic failure kept text and did not replay audio');
  await send('tears');
  await until(()=>attempts.some(t=>t.includes('难过')),'pending synthesis');
  await stop();
  await until(()=>marks.includes('aborted'),'synthesis aborted');
  await delay(350);
  assert.equal(await read(stage,'window.qaPlaying'),1);
  assert.equal(await read(stage,'window.qaPages.join("").includes("难过")'),false);
  assert.equal(requests(),3);
  assert.equal(external,0);
  report('PASS pending synthesis cancelled, no late playback, loopback only');
}
module.exports={install,run};

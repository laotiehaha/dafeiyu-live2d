'use strict';
const assert=require('node:assert/strict');
module.exports=async({panel,stage,read,until,report,state,metrics,delay,port,requests})=>{
  // Only injected taps belong to this measurement. Ignore physical clicks on the QA stage.
  stage.setIgnoreMouseEvents(true);
  const qa=global.__qaTouch;
  const manager=action=>read(panel,"window.petManager.performance('"+action+"')");
  assert.equal(qa.tap(),null);
  await read(panel,"window.petCfg.save({interactive:true,bridge:false,chatLife:false,cosyVoiceRef:"+JSON.stringify(process.env.COSY_REF)+",cosyVoiceRefText:"+JSON.stringify(process.env.COSY_REF_TEXT)+"})");
  assert.equal(qa.drag(),null);
  for(const [emotion,plans] of Object.entries(qa.moods())){
    for(const plan of plans){
      const response=await fetch('http://127.0.0.1:'+port+'/api/compile',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({plan})});
      assert(response.ok,emotion+' '+await response.text().then(s=>s.slice(0,120)));
    }
    assert.notDeepEqual(plans[0],plans[1],emotion);
  }
  report('PASS disabled, drag, six built-in emotions and 18 compiled poses');
  assert((await global.__qaLifeReady()).gpu);
  await read(stage,`(()=>{
    const engine=window.__stageEngine;
    let before=0;
    engine.pipeline.add('qa-pre',24,c=>{before=c.target.get('LeanInput')||0});
    engine.pipeline.add('qa-post',26,c=>{
      if(!window.qaTap)return;
      if(Math.abs((c.target.get('LeanInput')||0)-before)>.05)window.qaTap.motion??=Date.now();
    });
    const Base=window.Audio;
    window.Audio=function(...args){
      const a=new Base(...args);
      a.addEventListener('playing',()=>{window.qaTap.audio??=Date.now()});
      return a;
    };
    window.Audio.prototype=Base.prototype;
  })()`);
  const count=requests();
  for(const name of ['miss','hit','damaged']){
    if(name==='damaged'){
      const fs=require('node:fs'),path=require('node:path'),dir=path.join(__dirname,'data','touch-audio');
      const file=fs.readdirSync(dir).find(f=>f.endsWith('.json'));assert(file);
      fs.writeFileSync(path.join(dir,file),'damaged');
    }
    await read(stage,'window.qaTap={};window.qaPages=[];void 0');
    const start=Date.now(), before=global.__qaSynth;
    assert(qa.tap());
    await until(()=>read(stage,'window.qaTap.audio'),'touch speech',30000);
    await until(async()=>!(await state()).active,'touch finishes');
    const {motion,audio}=await read(stage,'window.qaTap');
    const row={name,motion:motion-start,audio:audio-start,calls:global.__qaSynth-before};
    report('R4-E '+JSON.stringify(row));metrics.push(row);
    assert.equal(row.calls,name==='hit'?0:1);
    assert.equal((await manager('touch-cache')).count,1);
    assert.deepEqual(await read(stage,'window.qaPages'),['唔…主人的手好暖。']);
    if(name==='miss')assert(row.motion>=0&&row.motion<row.audio);
    await delay(300);
  }
  assert.equal(requests(),count);
  await read(panel,"document.getElementById('clearTouchCache').click();void 0");
  await until(async()=>!(await manager('touch-cache')).count,'cache cleared');
  assert(qa.tap());
  await until(async()=>(await state()).origin==='touch','touch in progress');
  const id=qa.record();await delay(800);
  const beforeBusyTap=global.__qaSynth;
  qa.tap();await delay(350);
  assert.equal(global.__qaSynth,beforeBusyTap);
  assert.equal((await state()).phase,'recording');
  await read(panel,"window.petManager.chat('stop',"+id+")");
  assert.equal(requests(),count);
  report('PASS touch speech reuse, corruption recovery, clearing and foreground recording preemption');
};

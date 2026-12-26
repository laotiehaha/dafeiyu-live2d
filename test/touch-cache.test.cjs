'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createTouchCache,fingerprint}=require('../src/touch-cache');
const {createTouchReactions}=require('../src/pet-touch');
const {varyPosture}=require('../src/chat-choreography');

test('six alternating taps per zone keep independent rotations and one global cooldown',()=>{
  const pick=createTouchReactions(), neck=[], hair=[];
  for(let i=0;i<12;i++) {
    const t=i*5100;
    const r=pick(i%2?'hair':'neck','tap',t,false,true,2);
    assert(r.voice && r.accept(t));
    (i%2?hair:neck).push(r.variant);
    assert(!pick('head','tap',t+500,false)?.voice);
  }
  for(const lines of [neck,hair])assert.deepEqual(lines,[0,1,0,1,0,1]);
});
test('rejected, busy, delegated and stale taps never advance lines or claim speech',()=>{
  const pick=createTouchReactions();
  const old=pick('head','tap',0,false);
  assert.equal(pick('hair','tap',1,false),null);
  old.reject();assert(!old.accept(20));
  const late=pick('head','tap',230,false);
  assert(!late.accept(1800));
  assert(!pick('hair','tap',1810,false,false)?.voice);
  assert(!pick('head','tap',2000,true));
  const accepted=pick('head','tap',2400,false,true,3);
  assert.equal(accepted.variant,0);assert(accepted.accept(2500));assert(!accepted.accept(2501));
  assert(!pick('head','tap',2600,false)?.voice);
  assert.equal(pick('head','tap',7600,false,true,3).variant,1);
});
test('cache validates content, isolates voices and engines, evicts, clears and blocks late writes',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pet-audio-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const c=createTouchCache(dir,['摸摸头'],2);
  const args={text:'摸摸头',engine:'cosyvoice3',emotion:'happy',tone:'soft',profile:{rate:1},version:'a'};
  assert.equal(c.ticket({...args,text:'聊天私信'}),null);
  const a=c.ticket(args),said={engine:'cosyvoice3',wav:Buffer.from('RIFFtest'),playbackRate:1};
  const voice={duration:2,mouth:[{kind:'talk'}]};
  await c.write(a,said,voice);
  assert.deepEqual(await c.read(a),{said,voice});
  for(const patch of [{version:'b'},{tone:'natural'},{profile:{rate:1.02}},{engine:'kokoro'}])
    assert(!await c.read(c.ticket({...args,...patch})));
  await fs.writeFile(path.join(dir,a.key+'.json'),'corrupt');
  assert(!await c.read(a));
  for(const version of ['a','b','c']) await c.write(c.ticket({...args,version}),said,voice);
  assert.equal((await c.stats()).count,2);
  await c.clear();await c.write(a,said,voice);
  assert.equal((await c.stats()).count,0);
  await fs.mkdir(path.join(dir,'models','sets'),{recursive:true});
  const sdk=path.join(dir,'node_modules','@qvac','sdk');
  await fs.mkdir(sdk,{recursive:true});await fs.writeFile(path.join(sdk,'package.json'),'{}');
  const ref=path.join(dir,'ref.wav');
  await fs.writeFile(ref,'a');const v=await fingerprint('cosyvoice3',dir,ref,'原文');
  await fs.writeFile(ref,'b');assert.notEqual((await fingerprint('cosyvoice3',dir,ref,'原文')).version,v.version);
});
test('posture variation preserves timing, eyes, mouth, strong emotions and original data',()=>{
  const a=[{kind:'trajectory',at:.3,duration:2,frames:[{time:1,values:{AngleZ:5,ParamEyeLOpen:1,ParamMouthOpenY:.6}}]}];
  assert.equal(varyPosture(a,'sad',1),a);
  assert.equal(varyPosture(a,'happy',0),a);
  for(const emotion of ['happy','shy','proud','playful','affectionate','excited']){
    const b=varyPosture(a,emotion,1);
    assert.deepEqual(b[0].frames[0].values,{AngleZ:-4.25,ParamEyeLOpen:1,ParamMouthOpenY:.6});
    assert.equal(b[0].duration,2);
  }
  assert.equal(a[0].frames[0].values.AngleZ,5);
  assert.equal(varyPosture([{kind:'pose',values:{LeanInput:30}}],'happy',2)[0].values.LeanInput,30);
});

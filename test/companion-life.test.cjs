'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {createLife,lifeVoice}=require('../src/companion-life');
const {shapeChatMotion}=require('../src/chat-choreography');
const {cosyProsody}=require('../src/cosy-prosody');
function fixture(hour=12) {
  let t=+new Date(2026,11,14,hour), id=0;
  const life=createLife(()=>t);
  return {...life,advance:ms=>t+=ms,send:(text='',event={},env={})=>{
    const ticket=life.view(env,text);
    life.finish(ticket,{id:++id,shown:true,emotion:'neutral',...event});
    return ticket;
  }};
}

test('replay praise, gradual three-turn decay, no transcript in prompt',()=>{
  function replay(){
    const f=fixture();
    f.send('你真棒');
    const list=['abc','xyz','123','end'].map(x=>f.send(x));
    assert.deepEqual(list.map(x=>x.left),[3,2,1,0]);
    assert(list[0].drive>list[1].drive && list[1].drive>list[2].drive);
    assert(list[0].hint.includes('小得意') && !list[0].hint.includes('abc'));
    return list;
  }
  assert.deepEqual(replay(),replay());
});
test('time limit, suspend, rollback, reset and restart discard pending mood',()=>{
  for(const change of [600000,3600000,-1]){
    const f=fixture(); f.send('你真棒');const ticket=f.view();
    f.advance(change);assert.equal(f.view().left,0);
    f.reset();f.finish(ticket,{id:2,shown:true,emotion:'happy'});
    assert.equal(f.view().left,0);
  }
  const f=fixture();f.send('你真棒');f.advance(599999);assert.equal(f.view().left,3);
  f.advance(1);assert.equal(f.view().left,0);
  assert.equal(fixture().view().left,0);
});
test('cancel, hidden and duplicate callbacks cannot consume or revive an event',()=>{
  const f=fixture(); f.send('你真棒',{shown:false});f.send('真棒',{cancelled:true});
  assert.equal(f.view().left,0);
  f.send('',{touch:true,emotion:'happy'});
  assert.equal(f.view().source,'本地点触');
  f.send('',{cancelled:true});f.send('',{shown:false});
  assert.equal(f.view().left,3);
  f.send('',{emotion:'happy'});assert.equal(f.view().left,2);
  f.finish(f.view(),{id:6,shown:true,emotion:'shy'});
  assert.equal(f.view().left,2);
  f.send('',{emotion:'sad'});assert.equal(f.view().left,0);
});
test('focus, quiet, tasks and topic changes suppress a prior playful state',()=>{
  const f=fixture();f.send('你真棒');
  for(const env of [{dnd:true},{focus:true},{task:true},{habits:{quiet:true}}]){
    assert.equal(f.view(env).drive,0);assert.equal(f.view(env).hint,'');
  }
  assert.equal(f.view().activity,'日常');
  for(const text of ['认真点','帮我查一下','安静一会','换个话题','我好累']){
    f.send('你真棒');assert.equal(f.send(text,{emotion:'happy'}).hint,'');
    assert.equal(f.view().left,0);
  }
});
test('night, watch, listen and confirmed preferences affect one bounded CosyVoice profile',()=>{
  const f=fixture(), night=fixture(2);
  const profile=cosyProsody('neutral','natural',false);
  for(const state of [f.view({listening:true}),f.view({watching:true}),night.view(),f.view({habits:{active:{tone:'soft'}}})]){
    const voice=lifeVoice(profile,state);
    assert(voice.rate<profile.rate && voice.rate>=.965*profile.rate && voice.pauseMs>0);
    assert.equal(voice.conditioning,profile.conditioning);
    assert.equal(lifeVoice(profile,state,'sad'),profile);
    assert.equal(lifeVoice(profile,state,'neutral','serious'),profile);
  }
  assert(f.view({habits:{active:{tone:'lively'}}}).drive>0);
  f.send('你真棒');const state=f.view();
  assert.equal(lifeVoice(profile,state).rate,1.035);
  assert.deepEqual(lifeVoice(profile,state),lifeVoice(profile,state));
  assert.equal(profile.rate,1);
});
test('only generated body channels change, input, eyes and mouth remain intact',()=>{
  const values={LeanInput:5,ParamEyeLOpen:.8,ParamEyeROpen:.8,ParamMouthOpenY:.3};
  const actions=[{kind:'pose',values}];
  const result=shapeChatMotion(actions,'natural','normal','neutral',1);
  const baseline=shapeChatMotion(actions,'natural','normal','neutral')[0].values.LeanInput;
  assert.deepEqual(result[0].values,{...values,LeanInput:+(baseline*1.14).toFixed(4)});
  assert.equal(values.LeanInput,5);
});

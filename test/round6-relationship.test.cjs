'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openMemory}=require('../src/memory');
const {reply}=require('../src/chat');
const {speakingContext}=require('../src/generated/intent');
const {createLife}=require('../src/companion-life');
const {parseProactiveDirective,createProactiveService,openProactive,followupFrom}=require('../src/proactive');
const morning=+new Date(2026,11,25,10);
const mint='我给两盆薄荷取名船长和水手，晚点再问我哪一盆活了';
const evening='一盆叫“船长”，一盆叫“水手”，晚上要是我回来了，再问我救活的是哪盆';
function memory(t){
  let time=morning,enabled=true;
  const db=openMemory(':memory:',{clock:()=>time,eventsEnabled:()=>enabled});
  t.after(()=>db.close());
  return {db,now:()=>time,advance:ms=>time+=ms,disable:()=>enabled=false};
}
function visible(db,question,answer,prefix=answer) {
  const delivery={shown:prefix.length,resume:prefix.length,played:0,started:0};
  const id=db.record(question,answer,null,{delivery});
  db.progress(id,delivery,prefix===answer?'complete':'interrupted');
  return id;
}
test('15-case baseline · affection, ability, personal sadness, fatigue, playful follow-up and story',()=>{
  for(const [input,emotion,after,expected] of [
    ['你真可爱','shy','你躲什么呀','害羞'],['你真厉害','proud','我真的很难过',''],
    ['你真厉害','proud','我今天好累',''],['你真厉害','proud','哈哈，这回你赢了','小得意'],
    ['你真可爱','shy','剧情里的她很难过','害羞']]){
    const life=createLife(()=>morning);
    life.finish(life.view({},input),{id:1,shown:true,emotion,tone:emotion==='shy'?'soft':'bright'});
    assert.equal(life.view({},after).feeling,expected);
  }
  assert(speakingContext('我真的很难过').personal);
  assert(!speakingContext('她说“我真的很难过”').personal);
  assert(speakingContext('剧情里的她很难过').story);
  assert(speakingContext('剧情里的她很难过，可是我也很难过').personal);
  assert(speakingContext('今天有点烦，陪我坐会儿').quiet);
});
async function model(input,tags,context={}) {
  let count=0,prompt;
  const result=await reply({vendor:'deepseek',webSearch:true},'fixture',[{role:'user',content:input}],async(url,opts)=>{
    count++;prompt=JSON.parse(opts.body).instructions;
    return {ok:true,status:200,json:async()=>({output_text:JSON.stringify({text:'嗯，我在听。',...tags})})};
  },['neutral','sad','shy','proud','happy'],{persona:'手写人设保留',previousMood:{emotion:'proud',tone:'bright'},lifeHint:'旧得意提示',...context});
  assert.equal(count,1);
  assert.match(prompt,/手写人设保留/);
  return {result,prompt};
}
test('one request, no carried-over teasing for distress, valid strong performance survives',async()=>{
  const tags={emotion:'proud',tone:'teasing',intensity:'strong',gesture:'point'};
  const {result,prompt}=await model('我真的很难过',tags);
  assert.doesNotMatch(prompt,/旧得意提示|上句话的温和情绪还有一点余韵/);
  assert.deepEqual([result.emotion,result.tone,result.intensity,result.gesture,result.allowTears],['neutral','soft','subtle','',false]);
  const story=await model('剧情里的她很难过',tags);
  assert.match(story.prompt,/情绪属于故事/);
  assert.equal(story.result.emotion,'proud');
  assert.equal((await model('哈哈这回你赢了',tags)).result.intensity,'strong');
  assert.equal((await model('认真点，先办正事',tags)).result.tone,'serious');
});
test('the two mints have separate owner, visible opinion and resolution sources',async t=>{
  const {db,disable}=memory(t);
  const id=visible(db,mint,'我押船长。');
  const [candidate]=db.proactiveCandidates();
  assert.equal(candidate.sourceTurn,id);
  assert(db.proactiveValid(candidate));
  const result='水手活过来了';
  const before=db.recall(result,null,6);
  assert.equal(JSON.parse(before.eventContext)[0].大肥鱼说过,'我押船长。');
  assert(!db.recall(result,null,0).eventContext.includes('我押船长'));
  db.record(result,'那我输啦。',null,{recalledEvents:before.eventRefs});
  assert.equal(db.proactiveCandidates().length,0);
  assert(!db.proactiveValid(candidate));
  const related=db.recall('你当时押了哪盆',null,6);
  const [e]=JSON.parse(related.eventContext);
  assert.deepEqual([e.内容,e.主人后来补充,e.大肥鱼说过,e.状态],[mint,result,'我押船长。','自述完成']);
  assert.equal(e.出处.length,2);
  const {prompt}=await model('你当时押了哪盆',{emotion:'shy',tone:'soft',intensity:'normal'},{eventMemory:related.eventContext});
  assert.match(prompt,/我押船长/);assert.match(prompt,/水手活过来了/);
  const extraction=db.reserveExtraction(true,2);
  assert(!JSON.stringify(extraction.inputs).includes('我押船长'));
  assert(!db.recall('换个话题',null,6).eventContext);
  disable();assert(!db.recall('水手',null,6).eventContext);
});
test('incomplete speech, guesses, negative report and questions never become a public choice or resolution',t=>{
  const {db}=memory(t);
  visible(db,mint,'让我想想。我押船长。','让我想想。我押');
  for(const q of ['水手还没活过来','船长可能活过来了','小说里水手活过来了','水手活过来了吗？','我选了水手']){
    db.record(q,'好。');
    assert.equal(db.proactiveCandidates().length,1,q);
    assert.doesNotMatch(db.recall('船长',null,6).eventContext,/我押/);
  }
  db.startConversation();
  assert.doesNotMatch(db.recall('水手',null,6).eventContext,/我押/);
});
test('owner evidence survives while an unverified assistant transcript cannot become her stated opinion',t=>{
  const {db}=memory(t);
  db.record(mint,'我押船长。');
  const event=db.recall('水手',null,6).eventContext;
  assert.match(event,/船长和水手/);
  assert.doesNotMatch(event,/我押船长/);
});
test('source edit, deletion, rejection and expiry independently revoke follow-ups',t=>{
  for(const mode of ['edit','delete','reject','expire','forget','off']){
    const {db,advance,disable}=memory(t);
    const id=visible(db,mint,'我押船长。');
    const [candidate]=db.proactiveCandidates();
    const [event]=db.events().items;
    if(mode==='edit')db.record('水手改名叫海星','好。');
    if(mode==='delete')db.deleteTurn(id);
    if(mode==='reject')db.record('别再问水手的事了','嗯。',null,{command:true});
    if(mode==='expire')advance(4*3600000+1);
    if(mode==='forget'){
      assert.equal(db.routeEvent('忘掉船长',6).action,'forget');
      db.forgetEvent(event.id);
    }
    if(mode==='off')disable();
    assert.equal(db.proactiveCandidates().length,0,mode);
    assert(!db.proactiveValid(candidate),mode);
    assert.doesNotMatch(db.recall('水手',null,6).eventContext||'',/我押船长/,mode);
  }
});
test('a single declared preference can be carried from shown words with consent, never on its own',t=>{
  const {db,advance}=memory(t);
  const source='你取的花名也太土了',answer='那就分别叫晚风和星河。我更喜欢晚风。';
  const ask=()=>db.recent(1,'你觉得这个花名怎么样',false,true);
  visible(db,source,answer,'那就分别叫晚风和星河。');
  assert(!ask().idea);
  const id=visible(db,source,answer);
  db.record('我去喝水','好呀。');
  assert.deepEqual(ask().idea,{候选:['晚风','星河'],原话:'我更喜欢晚风。'});
  assert(ask().turnIds.includes(id));
  assert(!db.recent(1,'你觉得这个花名怎么样').idea);
  assert(!db.recent(0,'你觉得这个花名怎么样',false,true).idea);
  assert(!db.recent(1,'明天怎么办',false,true).idea);
  assert(!db.recent(1,'给同事的小猫起名字',false,true).idea);
  assert(!db.recent(1,'我想知道下个电影的名字',false,true).idea);
  assert.equal(db.proactiveCandidates().length,0);
  db.record('别再提这个了','好。',null,{command:true});
  assert(!ask().idea);
  visible(db,source,answer);advance(30*60000);
  assert(!ask().idea);
  visible(db,source,answer);db.startConversation();assert(!ask().idea);
});
test('evening invitation waits for return, obeys budget and does not confer permission for a second question',async t=>{
  const {db,advance,now}=memory(t);
  assert(!followupFrom('她说“'+evening+'”'));
  assert(!followupFrom('一盆叫“船长”，一盆叫“水手”'));
  visible(db,evening,'我押船长。');
  const store=openProactive(':memory:');
  const ready={idleSeconds:30,visible:true,ready:true,connected:true,startedAt:morning};
  let count=0;
  const service=createProactiveService({store,now,config:()=>({proactiveEnabled:true,proactiveDailyLimit:1}),
    getEnvironment:()=>ready,loadCandidates:()=>db.proactiveCandidates(),validateCandidate:c=>db.proactiveValid(c),
    claimCandidate:c=>db.claimProactive(c),
    generate:async c=>{count++;assert.equal(c.kind,'followup');return {text:'哪一盆先站直啦？',emotion:'happy'}},
    play:async(r,signal,shown)=>shown(r.text)});
  t.after(()=>{service.stop();store.close()});
  service.refreshSources();assert.equal(service.status().pending.length,1);
  advance(7*3600000);service.noteUser('我回来了');advance(2*3600000);
  await service.tick();assert.equal(count,0);
  service.noteUser('我回来啦');advance(61000);await service.tick();
  assert.equal(count,1);
  advance(3600000);await service.tick();
  assert.equal(count,1);
  assert.equal(store.state(now()).used,1);
  assert.equal(db.proactiveCandidates().length,0);
});
test('today is temporary and cannot undo a previous indefinite pause',t=>{
  const {now,advance,db}=memory(t);
  const store=openProactive(':memory:');
  const service=createProactiveService({store,now,config:()=>({proactiveEnabled:true}),getEnvironment:()=>({})});
  t.after(()=>{service.stop();store.close()});
  assert(parseProactiveDirective('今天先别问').untilTomorrow);
  service.pauseToday();assert(service.status().paused);
  assert.equal(service.status().pauseUntil,+new Date(2026,11,26));
  advance(15*3600000);assert(!service.status().paused);
  service.pause(-1);service.pauseToday();assert.equal(service.status().pauseUntil,-1);
  db.record('今天说话轻柔点','好。');
  assert.equal(db.companionship().session.tone,'soft');
  assert.equal(db.profile().habits.pending.length,0);
  db.record('以后说话轻柔点','知道啦。');db.record('我喜欢你语气温柔点','嗯。');
  assert.equal(db.profile().habits.pending.length,1);
});

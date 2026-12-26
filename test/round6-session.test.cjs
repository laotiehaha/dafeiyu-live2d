'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {CompanionSession}=require('../src/generated/session');
const {openMemory,estimateTokens,RECENT_BUDGET}=require('../src/memory');
const {openSchedule,createReminderScheduler}=require('../src/schedule');
const {createDelivery}=require('../src/reply-progress');
const {admission,proactiveActivity}=require('../src/companion-output');
const {routeCapability,executeCapability}=require('../src/chat-capabilities');
const start=+new Date(2026,11,25,18,30), now=()=>start;
const first='第一束是雏菊。',rest='第二束是向日葵。第三束是满天星。',full=first+rest;
const listen='五分钟后再提醒我，先听我说';
function interrupted(db) {
  const d=createDelivery(full,{save(){}});
  d.part(first,1,true);
  d.receive(1,'started');d.receive(1,'shown',first.length);d.receive(1,'ended');
  d.part(rest,2,true);d.receive(2,'started');
  assert.equal(d.close(),'interrupted');
  const id=db.record('三束花怎么挑？',full,null,{delivery:d.progress});
  db.progress(id,d.progress,'interrupted');
  return {id,d};
}
function due(db,repeat='once',title='点外卖') {
  db.save({title,dueAt:start,repeat},start-120000);
  const item=db.claim(start);
  db.trigger(item,start);db.complete(item,start);
  return item;
}
async function command(input,schedule,alert,clock=now) {
  const services={settings:{},schedule,now:clock,signal:new AbortController().signal,input,reminderAlert:()=>alert};
  const route=routeCapability(input,services,[]);
  return {route,result:route && await executeCapability(route,services)};
}
test('15-case baseline · edit, edit+listen, edit+resume, create and clarify',async()=>{
  for(const [phrase,action,status,response] of [
    [listen,'snooze','applied','listen'],['五分钟后再提醒我','snooze','applied'],
    ['五分钟后再提醒我，刚才第二束呢？','snooze','applied','resume'],
    ['五分钟后提醒我关火','create','applied'],['晚五分钟，先听我说','invalid','clarify']]){
    const db=openSchedule(':memory:');
    try{
      const item=due(db);
      const {route,result}=await command(phrase,db,{id:item.id,dueAt:start});
      assert.deepEqual([route.command.action,result.status,route.command.response?.kind],[action,status,response]);
      assert.deepEqual(db.list().map(x=>[x.title,x.due_at]),action==='invalid'?[]:[[action==='create'?'关火':'点外卖',start+300000]]);
    }finally{db.close()}
  }
});
test('15-case baseline · one interrupted topic crosses local and passive interludes only',()=>{
  for (const kind of ['command','screen','base','new','zero','timeout','switch','forget','delete','legacy','disabled']) {
    let time=start;
    const db=openMemory(':memory:',{clock:()=>time});
    const session=new CompanionSession(()=>time);
    try{
      const {id}=interrupted(db);
      if(kind==='command') db.record(listen,'好。',null,{command:true,interlude:true});
      if(kind==='screen') db.recordScreenComment('窗台上有只猫。');
      if(kind==='new') db.startConversation();
      if(kind==='timeout') time+=30*60000;
      if(kind==='switch') db.record('换个话题','嗯。');
      if(kind==='delete') db.deleteTurn(id);
      if(kind==='forget') db.forgetFact(db.saveFact({topic:'花名',value:'向日葵'}).id);
      if(kind==='legacy') db.record('未知来源','旧记录',null,{command:true});
      if(kind==='disabled') session.continuation(db,db.current(),'继续说',0,false);
      const prior=session.continuation(db,db.current(),'继续说',kind==='zero'?0:6,false);
      if(['command','screen','base'].includes(kind)){
        assert.equal(prior.resume,first.length,kind);
        assert.equal(prior.entry.deliveryId,id);
        assert.equal(prior.draft.slice(prior.resume),rest);
        assert.deepEqual(db.recent(6).messages.map(m=>m.content),['三束花怎么挑？',first]);
        assert.equal(session.afterAction(true,{kind:'resume',question:'刚才第二束呢'},db,db.current(),6).action,'resume');
        assert.equal(session.afterAction(true,{kind:'resume',question:'刚才第三盆呢'},db,db.current(),6).action,'clarify');
      }else assert.equal(prior,undefined,kind);
    }finally{db.close()}
  }
});
test('option reference to an oversized reply is bounded by presentation and handoff budgets',t=>{
  const db=openMemory(':memory:',{clock:now});t.after(()=>db.close());
  const shown=first+'字'.repeat(850)+'。第二束是向日葵。';
  const draft=shown+'第三束是满天星。';
  db.record('帮我选三束花',draft,null,{delivery:{shown:shown.length,started:0,played:0,resume:shown.length}});
  for(const question of ['那第二束呢？','你更喜欢哪束']){
    const h=db.recent(6,question);
    assert.equal(h.messages.length,0);
    assert.match(h.handoff,/向日葵/);assert.doesNotMatch(h.handoff,/满天星/);
    assert(estimateTokens(h.handoff)<=240);
  }
  assert.equal(db.recent(6,'那第三束呢？').handoff,undefined);
  assert.equal(db.recent(0,'那第二束呢？').handoff,undefined);
  db.record('还有哪些可以选？',shown+'不应携带验证码。');
  assert.equal(db.recent(6,'那第二束呢？').handoff,undefined);
});
test('late delivery progress cannot undo a disabled continuation',t=>{
  const db=openMemory(':memory:',{clock:now});t.after(()=>db.close());
  const {id,d}=interrupted(db);
  db.dismissResume();
  db.progress(id,d.progress,'interrupted');
  assert.equal(db.resume('继续',6),null);
});
test('only opted-in ordinary visible pairs can be used without SQLite',()=>{
  const s=new CompanionSession(now);
  const remember=(a,b,ok)=>s.remember({role:'user',content:a},{role:'assistant',content:b},ok);
  remember('已公开','也是公开的',true);
  remember('工具请求','工具回复',false);
  remember('来源不明','未知');remember('没呈现','',true);
  const recent=limit=>s.fallback(limit,estimateTokens,RECENT_BUDGET);
  assert.deepEqual(recent(12).map(m=>m.content),['已公开','也是公开的']);
  assert.deepEqual(recent(0),[]);
  remember('过长','字'.repeat(2000),true);
  assert.deepEqual(recent(6),[]);
  s.resetConversation();assert.deepEqual(recent(12),[]);
});
test('quotes, correction, explicit target, multiple targets and final input only',async t=>{
  const db=openSchedule(':memory:');t.after(()=>db.close());
  const a=due(db,'daily'),b=due(db,'once','喝水');
  const s=new CompanionSession(now);
  for(const item of [a,b])s.alert({id:item.id,dueAt:start});
  assert.equal(s.reminderTarget(),undefined);
  for(const input of [listen,'她说“'+listen+'”','五分钟后再提醒我，算了，十分钟后再提醒我','刚刚我说'+listen+'是什么意思','取消1号提醒，不对，先别取消','别取消，改到八点']){
    const {result}=await command(input,db,s.reminderTarget());
    assert.notEqual(result?.status,'applied',input);
  }
  const services={settings:{},schedule:db,now,input:listen,signal:AbortSignal.abort()};
  await assert.rejects(executeCapability(routeCapability(listen,services,[]),services));
  for (const input of [listen.replace('，',''),listen.replace('，','吧，'),'先听我说','今天有点烦，陪我坐会儿']){
    const {command}=routeCapability(input,{settings:{},now},[]);
    assert.equal(command.response?.kind || command.action,'listen');
  }
  assert.equal(db.list().length,1);
  assert.equal((await command('1号提醒五分钟后再提醒我，先听我说',db)).result.status,'applied');
  assert(!db.currentOccurrence(a));assert(db.currentOccurrence(b));
  assert.equal(db.output(a.id).voice,'interrupted');
  assert.equal(db.snooze(a.id,start,300000,start+1234).due_at,start+300000);
  assert.equal(db.list().length,2);
  assert.equal(db.get(a.id).repeat,'daily');
  s.resolveAlert({id:a.id,dueAt:start});assert.equal(s.reminderTarget().id,b.id);
  s.resolveAlert({id:b.id,dueAt:start-1});assert.equal(s.reminderTarget().id,b.id);
  db.cancel(a.id,start);assert.equal(db.list().length,0);
});
test('edits and cancellations retire queued and synthesizing occurrences even for repeating reminders',()=>{
  for (const edit of ['cancel','move','snooze']) {
    const db=openSchedule(':memory:');
    try{
      const item=due(db,'daily'),s=new CompanionSession(now);
      db.markOutput(item,'notification','shown',start);
      s.enqueue(item,'提醒');s.enqueue(item,'重复');
      assert.equal(s.diagnostics().waiting,1);
      const live=item=>db.currentOccurrence(item);
      assert(live(item));
      if(edit==='cancel')db.cancel(item.id,start);
      if(edit==='move')db.save({id:item.id,expectedAt:db.get(item.id).updated_at,repeat:'daily',title:item.title,dueAt:start+90000},start);
      if(edit==='snooze')db.snooze(item.id,start,300000,start);
      assert(!live(item));
      assert.equal(s.takeReminder(false,live,()=>{}),undefined);
      assert.equal(db.output(item.id).notification,'shown');
      assert.equal(db.markOutput(item,'voice','completed',start+4000),0);
    }finally{db.close()}
  }
});
test('history policy is checked after asynchronous work and an unreadable store leaves no partial context',async()=>{
  const { conversationContext }=require('../src/conversation-context');
  const settings={ memoryRecentTurns:6, chatLife:true };
  const companion=new CompanionSession(now),turn=companion.begin('user',false);
  const memory={companionship:()=>({quiet:false}),recent(limit){
    return {messages:limit ? [{role:'assistant',content:'上轮'}]:[],idea:{原话:'旧想法'}};
  },recall:()=>({ids:[],eventRefs:[]})};
  const input={turn,companion,content:'接着聊',services:{settings,memory},motion:()=>Promise.resolve({}),
    currentSettings:()=>settings,expression:()=> '旧表达',proactive:()=>({text:'旧话题'}),log(){},
    vector:async()=>{settings.memoryRecentTurns=0;settings.chatLife=false}};
  const {messages,context}=await conversationContext(input);
  assert.deepEqual(messages,[{role:'user',content:'接着聊'}]);
  assert(!context.expressionHint && !context.proactiveContext && !context.idea);
  settings.memoryRecentTurns=6;
  memory.recall=()=>{throw Error('unreadable')};
  const failed=await conversationContext({...input,vector:async()=>null});
  assert.deepEqual(failed.messages,messages);
  assert(!failed.context.proactiveContext && !failed.context.habits && !failed.context.expressionHint);
  assert.equal(failed.history,undefined);
});
test('a recording has one final input, and a clip only accepts its own renderer once',()=>{
  const s=new CompanionSession(now),stage={},stale={};
  const first=s.begin('voice-call',true);
  assert.equal(s.acceptTranscript(first),true);
  assert.equal(s.acceptTranscript(first),false);
  s.openClip(first,'old',stage);
  assert.equal(s.settleClip(first.id,'old',stale,'ended'),undefined);
  assert.equal(s.settleClip(first.id,'old',stage,'ended'),first);
  assert.equal(s.settleClip(first.id,'old',stage,'paused'),undefined);
  assert.equal(s.diagnostics().last,undefined);
  s.openClip(first,'part2',stage);
  assert(s.finish(first));
  const next=s.begin('user',true);
  s.openClip(next,'fresh',stage);
  assert.equal(s.acceptTranscript(first),false);
  assert.equal(s.settleClip(first.id,'part2',stage,'timeout'),undefined);
  assert.equal(s.settleClip(next.id,'part2',stage,'paused'),undefined);
  assert.equal(s.settleClip(next.id,'fresh',stage,'timeout'),next);
  assert.equal(s.diagnostics().last,'timeout');
  assert.equal(s.settleClip(next.id,'fresh',stage,'ended'),undefined);
  s.openClip(next,'fallback',stage);
  assert.equal(s.settleClip(next.id,'fallback',stage,'failed'),next);
  assert.equal(s.diagnostics().last,'audio-failed');
});
test('pause, timeout and failed clips never let a later acknowledgement fill a hole',()=>{
  for(const event of ['shown','started','ended']){
    const d=createDelivery(full,{save(){}});
    d.part(first,1,true);d.receive(1,'shown',first.length);
    d.part(rest,2,true);
    assert(!d.receive(2,event,rest.length));assert(!d.receive(1,'ended'));
    assert.equal(d.close(),'interrupted');assert.equal(d.progress.resume,0);assert.equal(d.progress.played,0);
  }
  const d=createDelivery(full,{save(){}});
  d.part(first,1,true);d.failed(1);d.part(first,2,false);d.receive(2,'shown',first.length);
  d.part(rest,3,false);d.receive(3,'shown',rest.length);
  assert.equal(d.close(),'complete');assert.equal(d.progress.played,0);
});
test('screen audio remains display-only across multiple fully shown pages',()=>{
  const seen=[],d=createDelivery(first+rest,{screen:true,save:delta=>seen.push(delta.visible)});
  d.part(first,1,true);d.receive(1,'shown',first.length);d.receive(1,'ended');
  d.part(rest,2,true);d.receive(2,'shown',rest.length);d.receive(2,'ended');
  assert.deepEqual(seen,[first,first+rest]);
  assert.equal(d.progress.played,0);
});
test('a listening request blocks background speech, expires, and a new input owns the floor',()=>{
  let time=start;
  const s=new CompanionSession(()=>time);
  s.listen();
  for (const name of ['dsh','touch','commission','reminder','screen-auto','proactive']){
    assert.equal(admission(name,{listening:s.listening,stage:true,interactive:true}),'listening');
  }
  assert(proactiveActivity({listening:s.listening}).busy);
  time+=30000;assert(!s.listening);
  s.listen();s.userInput();assert(!s.listening);
  s.alert({id:2,dueAt:time});time+=900000;assert(!s.reminderTarget());
});
for (const duration of [20,295,300,360])for(const late of [1,24,370])for(const saved of [true,false]){
  test('virtual replay · speaking '+duration+'s, old clip +'+late+'s, save '+saved,async t=>{
    let time=start-7000;
    const clock=()=>time,s=new CompanionSession(clock),db=openMemory(':memory:',{clock}),schedule=openSchedule(':memory:');
    t.after(()=>{db.close();schedule.close()});
    const old=s.begin('user',false),{id,d}=interrupted(db);
    const notices=[],spoken=[],events=[];
    const scheduleOutput=createReminderScheduler({store:schedule,now:clock,changed(){},log:assert.fail,deliver:item=>{
      assert(schedule.trigger(item,clock()));
      schedule.markOutput(item,'notification','shown',time);notices.push(time);
      s.alert({id:item.id,dueAt:item.due_at});s.enqueue(item,item.title);
    }});
    schedule.save({title:'点外卖',dueAt:start,repeat:'once'},time);
    const at=(sec,fn)=>events.push([sec,fn]);
    const flush=()=>{
      const ready=s.takeReminder(Boolean(admission('reminder',{turn:!!s.turn,listening:s.listening})),
        item=>schedule.currentOccurrence(item),item=>schedule.markOutput(item,'voice','interrupted',time));
      if(!ready)return;
      assert.equal(ready.text,'点外卖');
      assert(schedule.markOutput(ready.item,'voice','playing',time));
      spoken.push(time);assert(schedule.markOutput(ready.item,'voice','completed',time));
    };
    let capture,owner;
    at(-4,()=>{s.finish(old);capture=s.begin('voice-call',true)});
    at(0,()=>scheduleOutput.tick());
    at(2,()=>assert.equal(schedule.list().length,0));
    at(3,async()=>{
      const service=saved?schedule:{snooze(){throw Error('simulated disk error')}};
      const {result,route}=await command(listen,service,s.reminderTarget(),clock);
      assert.equal(result.status==='applied',saved);
      assert.equal(result.text.includes('再提醒你点外卖'),saved);
      db.record(listen,result.text,null,{command:true,interlude:true,voice:true});
      assert.equal(s.afterAction(saved,route.command.response,db,db.current(),6).action,'listen');
      s.listen();s.finish(capture);
      owner=s.begin('voice-call',true);
      if(saved)at(303,()=>scheduleOutput.tick());
    });
    at(late+3,()=>{assert(!s.finish(old));assert(!d.receive(2,'ended'))});
    at(duration+3,()=>{s.userInput();assert(s.finish(owner))});
    at(duration+6,()=>{
      const r=s.continuation(db,db.current(),'继续说',6,false);
      assert.equal(r.id,id);assert.equal(r.draft.slice(r.resume),rest);
      owner=s.begin('user',false);
      const playback=createDelivery(r.draft,{prior:r,save:(_,state)=>db.progress(id,playback.progress,state)});
      playback.part(rest,3,true);playback.receive(3,'ended');playback.close();
    });
    at(duration+10,()=>assert(s.finish(owner)));
    while(events.length){
      events.sort((a,b)=>a[0]-b[0]);const [sec,fn]=events.shift();
      time=start+1000*sec;await fn();flush();
    }
    assert.deepEqual(notices,saved?[start,start+303000]:[start]);
    const played=saved ? duration===295?305:Math.max(303,duration+3) : duration+3;
    assert.deepEqual(spoken,[start+1000*played]);
    assert.equal(db.archive().items.find(row=>row.id===id).delivery,'complete');
    assert.equal(schedule.list().length,0);
  });
}

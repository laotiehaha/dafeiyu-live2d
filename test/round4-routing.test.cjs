'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {chat,web} = require('./round4-scenarios.cjs');
const {searchRoute,routeCapability} = require('../src/chat-capabilities');
const {createEventReminderFlow} = require('../src/event-reminder');
const {openSchedule} = require('../src/schedule');
const {reply} = require('../src/chat');
const {shortHead,speechSegments,previewMismatch} = require('../src/speech-segments');
const {createTurn} = require('../src/turn-metrics');
const config = {vendor:'deepseek',webSearch:true};
const services = {settings:{},now:()=>Date.parse('2026-11-07T03:00:00Z')};
const user = content => ({role:'user',content});
const labels = {emotion:'neutral',tone:'soft',intensity:'normal'};
const tagged = {...labels,text:'陪你坐一会儿吧。'};
const response = data => ({ok:true,status:200,json:async()=>data});
const output = message => response({output_text:typeof message==='string'?message:JSON.stringify(message)});
const call = {type:'function_call',name:'search_deepseek',arguments:'{"query":"公开资料"}',call_id:'sample'};
async function run(input, mock, recent=[], legacyRouting=false) {
  const trace=createTurn('text'), bodies=[];
  const onUsage=Object.assign(()=>{}, {begin:trace.begin});
  const result=await reply(config,'fixture',[...recent,user(input)],async(url,opts)=>{
    const body=JSON.parse(opts.body);
    bodies.push(body);
    return mock(body,url);
  },['neutral','sad','happy'],{trace,onUsage,onSpeech(){},legacyRouting});
  return {result,bodies,report:trace.finish('done')};
}

test('C1–C30 high confidence social turns skip tools, legacy accepts unstructured replies',async()=>{
  for(const {id,input} of chat) {
    assert.equal(routeCapability(input,services,[]),null,id);
    const next=await run(input,()=>output(tagged));
    assert.equal(next.report.route,'direct',id);
    assert.equal(next.report.requests,1,id);
    assert.equal(next.report.tags,'main',id);
    assert.equal(next.bodies[0].stream,true,id);
    assert.equal(next.bodies[0].text.format.name,'pet_reply',id);
    assert.equal(next.bodies[0].tools,undefined,id);
    assert.match(next.bodies[0].instructions,/本轮直接回答/u,id);
    const old=await run(input,b=>output(b.tools?tagged.text:labels),[],true);
    assert.equal(old.report.classifiers,1,id);
    assert.equal(old.report.tags,'classified',id);
    assert.equal(old.result.text,next.result.text,id);
  }
});

test('personal guessing and explicit topic breaks leave search behind, verification stays available',async()=>{
  const previous=[{role:'assistant',content:'公园七点开门',sources:[{}]}];
  for(const input of ['猜我今天做了什么','换个话题，认真帮我解释一下为什么会有彩虹，一句话就好。']) {
    const sample=await run(input,()=>output(tagged),previous);
    assert.equal(sample.report.route,'direct');
    assert(!sample.bodies[0].tools);
  }
  assert.equal(searchRoute('换个话题，帮我查一下天气',previous),'lookup');
  assert.notEqual(searchRoute('换个话题，讲讲今天的行情',previous),'direct');
});

const context={W2:'https://example.org/announcement', W5:'政策文件', W11:'曼联联赛', W12:'某款耳机',
  W13:'上海今天天气如何', W14:'曼联下一场比赛什么时候开始？',W15:'曼联比赛',W19:'这段内容只用来总结。'};
for(const sample of web) test(sample.id+' '+sample.input,async()=>{
  const {id,input,search,confirm}=sample;
  const previous=context[id]?[user(context[id])]:[];
  const local=routeCapability(input,services,previous);
  if(confirm) {
    assert.equal(local.id,'eventReminders');
    assert.equal(local.command.noSearch,!search);
    const store=openSchedule(':memory:');
    let calls=0;
    try {
      const flow=createEventReminderFlow({store,now:services.now,timeZone:'Asia/Shanghai',resolve:async()=>{
        calls++;
        return {sources:[{title:'Manchester United fixtures',url:'https://example.org/fixtures',summary:'曼联男足 vs 测试队. 8 November 2026, 13:00 GMT.'}],
          data:{status:'found',candidates:[{eventName:'英超 曼联男足 vs 测试队',startAt:'2026-11-08T13:00:00Z',
            timeZone:'UTC',sourceIndex:0,dateQuote:'8 November 2026',timeQuote:'13:00',zoneQuote:'GMT'}]}};
      }});
      const answer=await flow.handle(local.command);
      assert.equal(calls,Number(search));
      assert.match(answer.text,search?/20:30.*设吗/u:/几点|具体时间/u);
      assert(!answer.created);
    } finally { store.close(); }
    return;
  }
  assert.equal(local,null);
  for (const legacy of [false,true]) {
    const {report,bodies,result}=await run(input,(body,url)=>{
      if(url.endsWith('/search')) return response({results:[{url:'https://example.org/',title:'公开资料'}]});
      return body.tools?.length?response({output:[call]}):output(tagged);
    },previous,legacy);
    assert.equal(Boolean(bodies[0].tools?.length),search);
    assert.equal(report.searches,Number(search));
    assert.equal(report.summaries,Number(search));
    assert.equal(report.requests,search?3:1);
    if(search) assert.equal(result.sources[0].url,'https://example.org/');
    else assert.equal(report.route,'offline');
  }
});

test('explicit verification never claims an unperformed or empty lookup',async()=>{
  for(const mock of [()=>output('核实过了'),body=>body.tools?response({output:[call]}):response({results:[]})]) {
    const {result}=await run('查一下官网',mock);
    assert.equal(result.emotionSource,'search');
    assert.match(result.text,/没/u);
  }
  assert.equal(searchRoute('好累，上海明天天气如何'),'lookup');
  assert.equal(searchRoute('聊聊那个呢？',[user('查一下上海天气')]),'followup');
  assert.equal(searchRoute('不要联网，查一下上海天气',[],true,true),'offline');
  assert.equal(searchRoute('查一下上海天气',[],false),'disabled');
  assert.equal(routeCapability('现在几点',services,[]).id,'clock');
});

test('tool summary plain text, missing or invalid tags, timeout and unrelated sadness',async()=>{
  const summary=await run('查一下今天的新闻',(body,url)=>{
    if(url.endsWith('/search')) return response({results:[{url:'https://example.org/'}]});
    return body.tools?.length?response({output:[call]}):output(body.tools?'一条新闻':labels);
  });
  assert.equal(summary.report.tags,'classified');
  assert.equal(summary.report.requests,4);
  const timeout=await run('早呀',body=>{
    if(body.text.format.name==='pet_performance') throw new DOMException('timeout','TimeoutError');
    return output({text:'嗯，早呀。',emotion:'invalid'});
  });
  assert.equal(timeout.result.text,'嗯，早呀。');
  assert.equal(timeout.report.tags,'local');
  assert.equal(timeout.report.timeouts,1);
  const tears=()=>output({...tagged,emotion:'sad',tone:'tearful',intensity:'strong'});
  assert.equal((await run('早呀',tears)).result.allowTears,false);
  assert.equal((await run('我好伤心',tears)).result.allowTears,true);
  assert.equal((await run('表演一下哭',tears)).result.allowTears,true);
});

test('completed rewrite revokes speculative speech and keeps only the terminal reply',async()=>{
  let preview,revoked=0;
  const final={...labels,text:'嗯，我们安静坐一会儿。'};
  const events=[{type:'response.output_text.delta',delta:JSON.stringify(tagged)},
    {type:'response.completed',response:{output_text:JSON.stringify(final)}}];
  const out=await reply(config,'fixture',[user('好累')],async()=>new Response(
    events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}}),
    ['neutral'],{onSpeech:text=>{preview=text;},onRevision(){revoked++;}});
  assert.equal(preview,tagged.text);
  assert.equal(revoked,1);
  assert.equal(out.text,final.text);
});

test('short preview boundaries retain the full text and reject changes before playback',()=>{
  const head='我陪你坐一会儿吧。',text=head+'今天就先歇歇。';
  assert.equal(shortHead(text),head);
  assert.equal(shortHead('主人。'+head),null);
  assert.equal(shortHead('这是一句话，没有能在中间随便切开的地方。'),null);
  assert.equal(speechSegments([text]).length,1);
  const parts=speechSegments([text],true,true);
  assert.deepEqual(parts.map(p=>p.append),[false,true]);
  assert.equal(parts.map(p=>p.text).join(''),text);
  const preview={text:head,tags:labels,engine:'cosyvoice3'};
  assert.equal(previewMismatch(preview,preview.engine,head,labels),null);
  assert.equal(previewMismatch(preview,'other',head,labels),'engine');
  assert.equal(previewMismatch(preview,preview.engine,text,labels),'text');
  for(const field of Object.keys(labels)) assert.equal(previewMismatch(preview,preview.engine,head,{...labels,[field]:'other'}),'tags');
});

'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const {openUsage} = require('../src/usage');
const {createTurn,safeTurn} = require('../src/turn-metrics');

test('overlapping spans, cancellations and late completions cannot overwrite first play or next turn',()=>{
  let t=10;
  const first=createTurn('call',0,()=>t);
  first.begin('tail',0)();
  const done=first.begin('main');
  t=30;
  const wav=first.begin('synthesis');
  t=50; done();
  t=70; wav(); first.elapsed('firstPlayingMs'); first.count('plays');
  const second=createTurn('text',t,()=>t);
  t=90; first.elapsed('firstPlayingMs');
  const report=first.finish('done');
  assert.deepEqual(report.spans.map(s=>[s.start,s.end]),[[0,10],[10,50],[30,70]]);
  assert.equal(report.firstPlayingMs,70);
  assert.equal(report.silent,false);
  const late=second.begin('main');
  second.mark('preview','pending');
  const stopped=second.finish('cancelled');
  t=200; late('timeout');second.elapsed('firstPlayingMs');
  assert.deepEqual(second.snapshot(),stopped);
  assert.equal(stopped.firstPlayingMs,null);
  assert.equal(stopped.preview,'cancelled');
  assert(stopped.silent);
  assert(!JSON.stringify(safeTurn({...report,input:'secret',path:'secret',route:'secret',spans:[{phase:'secret',start:0}]})).includes('secret'));
});

test('local and cross-midnight turns keep timing while charges follow the request date',t=>{
  let clock=+new Date(2026,10,9,23,59,59);
  const store=openUsage(':memory:',{clock:()=>clock});
  t.after(store.close);
  const id=store.startTurn();
  const trace=createTurn('call');
  trace.begin('main')();
  clock+=2000;
  store.record({vendor:'deepseek',base:'https://api.deepseek.com',model:'deepseek-flash',source:'chat',turnId:id});
  store.finishTurn(id,trace.finish('done'));
  const local=store.startTurn();
  store.finishTurn(local,createTurn('text').finish('done'));
  const today=store.summarize(1);
  assert.equal(today.total.calls,1);
  assert.deepEqual(today.turns.map(r=>[r.id,r.calls,r.report.input]),[[local,0,'text'],[id,1,'call']]);
});

test('pre-R4 charges migrate once and reconcile with per-turn model, web, summary and classification charges',t=>{
  const dir=fs.mkdtempSync(path.join(__dirname,'.tmp-turn-'));
  const file=path.join(dir,'usage.sqlite');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const db=new DatabaseSync(file);
  db.exec("CREATE TABLE model_usage(day,model_key,vendor,model,host,source,input,output,cached,written,tools,yuan,usd);"+
    "INSERT INTO model_usage VALUES('2026-11-09','k','deepseek','deepseek-flash','','chat',100,50,0,0,0,0.004,NULL)");
  db.close();
  const open=()=>openUsage(file,{clock:()=>Date.parse('2026-11-09T08:00:00Z')});
  let store=open();
  try {
    const key={vendor:'deepseek',model:'deepseek-flash',base:'https://api.deepseek.com',protocol:'responses'};
    const turnId=store.startTurn(), trace=createTurn('key');
    for (const phase of ['main','web','summary','classify']) {
      trace.begin(phase)();
      store.record({...key,turnId,source:phase==='main'?'chat':phase,...(phase==='web'
        ?{model:'网页搜索与抓取',toolCount:1}:{usage:{input_tokens:1000,output_tokens:100}})});
    }
    store.finishTurn(turnId,{...trace.finish('done'),text:'secret'});
  } finally { store.close(); }
  store=open();
  try {
    const {turns,total,sources}=store.summarize(1);
    assert.equal(turns.length,2);
    assert.equal(turns.find(r=>!r.id).yuan,0.004);
    const row=turns.find(r=>r.id);
    assert.equal(row.calls,4);
    assert.equal(row.report.requests,row.calls);
    assert.deepEqual([row.report.classifiers,row.report.summaries,row.report.searches],[1,1,1]);
    assert(!JSON.stringify(turns).includes('secret'));
    for(const group of [turns,sources]) for(const key of Object.keys(total))
      assert(Math.abs(group.reduce((sum,r)=>sum+r[key],0)-total[key])<1e-9,key);
  } finally {store.close();}
});

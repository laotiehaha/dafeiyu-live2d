'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {openDshReceipts}=require('../src/dsh-receipts');
const {openSchedule,createReminderScheduler}=require('../src/schedule');
const {observeScene}=require('../src/screen-scenes');

test('R4-G receipt IDs survive reboot without storing contents or retrying uncertain delivery',t=>{
  const dir=fs.mkdtempSync(path.join(__dirname,'.tmp-companionship-receipt-'));
  const file=path.join(dir,'receipts.sqlite');
  let db=openDshReceipts(file);
  t.after(()=>{db.close();fs.unlinkSync(file);fs.rmdirSync(dir);});
  assert(db.claim('seen-once'));assert(!db.claim('seen-once'));
  assert(db.finish('seen-once','displayed'));assert(!db.finish('seen-once','expired'));
  db.claim('in-flight');
  db.close(); db=openDshReceipts(file);
  assert.equal(db.get('seen-once'),'displayed');
  assert.equal(db.get('in-flight'),'unknown');
  assert(!db.claim('in-flight'));
  assert(!fs.readFileSync(file).includes('seen-once'));
});

test('R4-G simultaneous overdue reminders, independent notices, interruptions and restart',async t=>{
  const store=openSchedule(':memory:');t.after(()=>store.close());
  const now=Date.now(),dueAt=now+60000;
  for(const title of ['A','B','C'])store.save({title,dueAt,repeat:'once'},now);
  const calls=[];
  const scheduler=createReminderScheduler({store,now:()=>dueAt+300000,deliver(item){
    assert(store.trigger(item,dueAt+300000));calls.push(item);
    store.markOutput(item,'notification',calls.length===1?'failed':'shown');
  },changed(){},log:assert.fail});
  await scheduler.tick();await scheduler.tick();
  assert.deepEqual(calls.map(item=>item.title),['A','B','C']);
  const [a,b,c]=calls;
  assert(!store.trigger(a));
  assert(store.markOutput(a,'voice','playing',dueAt+300050));
  assert(store.markOutput(a,'voice','interrupted',dueAt+300200));
  assert(!store.markOutput(a,'voice','completed'));
  assert.equal(store.output(a.id).voice,'interrupted');
  assert.equal(store.output(a.id).notification,'failed');
  assert.equal(store.output(a.id).started-store.output(a.id).triggered,50);
  store.markOutput(b,'voice','failed');store.recoverOutput();
  assert.equal(store.output(b.id).notification,'shown');
  assert.equal(store.output(b.id).voice,'failed');
  assert.equal(store.output(c.id).voice,'unknown');
  assert.equal(store.list('delivered').length,3);
});

test('R4-G an old callback cannot change the next occurrence of a recurring reminder',t=>{
  const store=openSchedule(':memory:');t.after(()=>store.close());
  const now=Date.now(),dueAt=now+60000;
  store.save({title:'daily',dueAt,repeat:'daily'},now);
  const first=store.claim(dueAt);
  store.trigger(first,dueAt);store.complete(first,dueAt);
  const next=store.claim(store.get(first.id).due_at);
  store.trigger(next,next.due_at);
  assert(!store.markOutput(first,'voice','completed'));
  assert(!store.markOutput(first,'notification','shown'));
  assert.equal(store.output(first.id).voice,'waiting');
});

test('R4-G scene burst is bounded, short dialog can be confirmed, scrolling must settle',()=>{
  const baseline=new Uint8Array(2304), box=baseline.slice();
  for(let y=6;y<12;y++) box.fill(180,(32*y+8)*4,(32*y+13)*4);
  const w={baseline};
  assert.equal(observeScene(w,box,1000),null);assert.equal(w.delay,250);
  assert.equal(observeScene(w,box,1250),'region');
  observeScene(w,baseline,1500);assert.equal(w.delay,1000);
  const moving={baseline};
  observeScene(moving,box,1000);
  const full=box.map(()=>180);
  observeScene(moving,full,1250);
  assert.equal(observeScene(moving,full,1500),null);
  assert.equal(observeScene(moving,full,2500),'scene');
});

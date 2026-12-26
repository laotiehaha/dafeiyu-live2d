'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createStageOwner}=require('../src/stage-owner');
const job=id=>({id,duration:1});
function setup(extra={}){
 const stopped=[];
 let time=10000;
 const owner=createStageOwner({now:()=>time,wait:async ms=>{time+=ms},
   submit:async plan=>job(plan),stop:async j=>{stopped.push(j.id)},blocked:()=>false,...extra});
 return {owner,stopped,advance:ms=>time+=ms};
}
test('a pending action cannot reclaim the stage after a user takeover',async()=>{
 const ack=Promise.withResolvers(),sent=Promise.withResolvers();
 const {owner,stopped}=setup({submit:async p=>{if(p==='old'){sent.resolve();return ack.promise}return job(p)}});
 const old=owner.play('old',{user:true});
 await sent.promise;
 const fresh=await owner.play('fresh',{user:true});
 ack.resolve(job('old'));
 assert.equal(await old,false);
 assert.deepEqual(stopped,['old']);
 owner.release(job('old'));
 assert.equal(owner.job,fresh);
});
test('only DSH-owned actions are stopped on release; a reload invalidates pending submissions',async()=>{
 const ack=Promise.withResolvers(),sent=Promise.withResolvers();
 const {owner,stopped}=setup({submit:async p=>{if(p==='head'){sent.resolve();return ack.promise}return job(p)}});
 await owner.background.play('DSH');
 await owner.play('preview',{user:true});
 await owner.background.pause();
 assert.deepEqual(stopped,['DSH']);
 assert.equal(await owner.background.play('other'),'busy');
 owner.release(owner.job);
 const head=owner.play('head');
 await sent.promise;
 owner.reset();
 ack.resolve(job('head'));
 assert.equal(await head,false);
 assert.equal(owner.job,null);
 assert.deepEqual(stopped,['DSH','head']);
});
test('retry never issues a global stop, cancelled attempts cannot resume',async()=>{
 const ctrl=new AbortController();
 const {owner,stopped}=setup({submit:async()=>false,wait:async()=>ctrl.abort()});
 assert.equal(await owner.play('chat',{user:true,signal:ctrl.signal}),false);
 assert.deepEqual(stopped,[]);
 assert.equal(owner.pending,false);
});
test('stop timeout or duplicate release cannot clear a replacement; expired owner does not block idle',async()=>{
 const {owner,advance}=setup({stop:async()=>{throw Error('timeout')}});
 const old=await owner.play('spin',{user:true,hold:3800});
 const fresh=await owner.play('new',{user:true});
 owner.release(old);owner.release(old);
 assert.equal(owner.job,fresh);
 advance(4000);
 assert.equal(owner.busy(),false);
 assert.equal((await owner.play('idle')).id,'idle');
});

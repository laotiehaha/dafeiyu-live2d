'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDelivery}=require('../src/reply-progress');

test('out-of-order and duplicate receipts cannot write beyond the observed prefix',()=>{
 const rows=[];
 const d=createDelivery('甲乙丙',{save:(delta,state)=>rows.push([delta.visible,delta.added,state])});
 d.part('甲乙','a',true);
 d.receive('a','shown',3);
 d.receive('a','ended');
 d.receive('a','started');
 d.receive('a','ended');
 d.receive('a','shown',1);
 d.part('丙','b',true);
 d.receive('a','shown',2);
 d.close(); d.close();
 d.receive('b','ended');
 assert.equal(d.progress.resume,2);
 assert.deepEqual(rows.map(r=>r[1]).filter(Boolean),['甲乙']);
 assert.deepEqual(rows.at(-1),['甲乙','','interrupted']);
});
test('screen comments use shown receipts only, including late audio completion',()=>{
 const saved=[];
 const d=createDelivery('甲乙',{screen:true,save:delta=>saved.push(delta.visible)});
 d.part('甲乙','a',true);
 d.receive('a','ended');
 d.receive('a','shown',1);d.receive('a','shown',1);
 d.close();d.receive('a','shown',2);
 assert.deepEqual(saved,['甲']);
});
test('failed audio falls back to text and a resumed clip does not duplicate evidence',()=>{
 const added=[];
 const d=createDelivery('甲乙 丙',{prior:{shown:2,played:0,resume:0},save:d=>added.push(d.added)});
 d.part('甲乙','a',true);d.failed('wrong');d.failed('a');
 d.part('甲乙','b',false);d.receive('b','shown',2);
 d.part('丙','c',false);d.receive('c','shown',1);
 assert.equal(d.close(),'complete');
 assert.equal(added.join(''),' 丙');
});

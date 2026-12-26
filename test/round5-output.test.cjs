'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {admission,proactiveActivity,outputBlock}=require('../src/companion-output');
const base={stage:true,stagePage:true,interactive:true};
test('activity snapshot preserves historical source-specific exceptions',()=>{
 const keys=['turn','voicing','playing','call','typing','card','drag','reminder','locked','suspended','quiet','watching','busy','glow','focused','paused','quietMemory','extracting'];
 const samples=[base,...keys.flatMap(a=>keys.map(b=>({...base,[a]:true,[b]:true})))];
 for(const s of samples){
  const previous=(src)=>outputBlock(src,{turn:s.turn,audio:s.voicing||s.playing,stage:true,call:s.call,
    composing:s.card||(src==='commission'&&s.typing),drag:s.drag,reminder:s.reminder,afterglow:s.glow,
    foreground:src==='commission'&&s.busy,locked:s.locked,suspended:s.suspended,quiet:src==='commission'&&s.quiet,
    watching:src==='commission'&&s.watching});
  for(const src of ['reminder','commission','dsh'])assert.equal(admission(src,s,true),previous(src));
  assert.equal(Boolean(admission('touch',s,true)),Boolean(s.locked||s.suspended||previous('touch')));
  assert.equal(Boolean(admission('screen-auto',s)),Boolean(s.focused||s.turn||s.call||s.voicing||s.typing||s.card||
    s.reminder||s.locked||s.suspended||s.quiet||s.paused||s.quietMemory));
  assert.deepEqual(proactiveActivity(s),{busy:Boolean(s.turn||s.call||s.voicing||s.focused||s.watching||s.extracting),
    composing:Boolean(s.typing||s.card),reminderPending:Boolean(s.reminder)});
 }
});
test('ready, hidden, late cancellation, focus and playback distinguish notification from voice',()=>{
 assert.equal(admission('reminder',{...base,stage:false,drag:true,call:true}),null);
 assert.equal(admission('reminder',{...base,playing:true}),'conversation');
 assert.equal(admission('commission',{...base,stagePage:false}),'stage-unavailable');
 assert.equal(admission('screen-auto',{...base,focused:true}),'focus');
 assert.equal(admission('touch',{...base,interactive:false}),'interaction-disabled');
 assert.equal(admission('dsh',{...base,drag:true}),'user-activity');
 assert.equal(admission('dsh',{...base,glow:true},false),null);
 assert.equal(admission('screen-auto',{...base,quietMemory:true}),'quiet');
});

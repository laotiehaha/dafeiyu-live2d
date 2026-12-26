'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createStore}=require('../src/config-store');
const {logger}=require('../src/runtime-log');
const {touchEvent}=require('../src/pet-touch');
const {presentedDelta}=require('../src/reply-progress');
const {createOutputScheduler}=require('../src/companion-output');

// Only the isolated Electron test exercises Windows encryption.
const fake={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>Buffer.from(b).reverse().toString()};
function fixture(t){
 const dir=fs.mkdtempSync(path.join(__dirname,'.tmp-companionship-store-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'config.json');
 return {dir,file,store:createStore(file,fake)};
}
test('atomic writes never replace the original on partial write, sync or rename failure',t=>{
 const {file,store,dir}=fixture(t);
 store.save({old:true});
 for(const method of ['writeFileSync','fsyncSync','renameSync']){
   let count=0;
   const io=Object.create(fs);
   io[method]=(...args)=>{
     if(++count===2){
       if(method==='writeFileSync')return fs.writeFileSync(args[0],'{}');
       throw Error('IO');
     }
     return fs[method](...args);
   };
   assert.throws(()=>createStore(file,fake,io).save({next:true}));
   assert.deepEqual(store.read(),{old:true});
   assert(!fs.readdirSync(dir).some(f=>f.endsWith('.tmp')));
 }
 assert.throws(()=>createStore(file,null).save({next:true}));
 assert.deepEqual(store.read(),{old:true});
});
test('rapid writes, external edits, corruption and recovery preserve previous values',t=>{
 const {file,store}=fixture(t);
 assert.equal(store.read(),null);
 for(let i=0;i<30;i++)store.save({i,nested:{value:i}});
 store.read().nested.value=42;
 assert.equal(store.read().nested.value,29);
 assert.throws(store.restore);
 fs.writeFileSync(file,'\uFEFF{"manual":true}');
 assert.equal(store.read().manual,true);
 for(const broken of ['{','[]','null','{"jingyuRepo":42}']){
   fs.writeFileSync(file,broken);
   assert.equal(store.current().manual,true);
   assert.throws(()=>store.save({}));
   assert.equal(fs.readFileSync(file,'utf8'),broken);
 }
 store.restore();
 assert.equal(store.read().i,28);
 store.save({next:true});
 fs.unlinkSync(file);
 assert.throws(store.read);
 store.restore();
 assert.equal(store.read().i,28);
 fs.writeFileSync(file,'{');
 fs.writeFileSync(file+'.bak','bad');
 assert.throws(store.restore);
 assert.equal(fs.readFileSync(file,'utf8'),'{');
});
test('only allowlisted status and timing enter rotated logs',t=>{
 const {dir}=fixture(t), file=path.join(dir,'pet.log');
 fs.writeFileSync(file,'legacy');
 const log=logger(file,145);
 const {eventName}=require('../src/runtime-log');
 assert.equal(eventName('SenseVoice 快捷键 · 热 · 识别=87ms 解码=60ms 松键后收尾=22ms secret'),'快捷键 · 热 · 识别=87ms 解码=60ms 松键后收尾=22ms');
 for(const msg of ['config saved: secret','C:/private/voice.wav','气泡「台词」','识别文本','请求失败：token','屏幕内容','参考录音不存在 secret','通话插话 · 播放器停声确认=20ms']){
   log(msg);
   assert.doesNotMatch(fs.readFileSync(file,'utf8'),/secret|private|台词|识别文本|token|屏幕内容/);
 }
 assert.match(fs.readFileSync(file,'utf8'),/确认=20ms/);
 assert.equal(fs.readdirSync(dir).length,3);
 assert(fs.statSync(file+'.v2.1').size<=145);
});
test('presentation only reports newly seen text and touch excludes arbitrary metadata',()=>{
 const p={draft:'甲乙丙',played:1,shown:2};
 assert.equal(presentedDelta(p).added,'甲乙');
 assert.equal(presentedDelta(p).added,'');
 p.played=3;
 assert.equal(presentedDelta(p).added,'丙');
 const ev=touchEvent({zone:'constructor',nx:Infinity,ny:0.25,token:'bad'},0,1,{});
 assert.equal(ev.zone,'body');assert.equal(ev.nx,null);assert.equal(ev.ny,0.25);assert(!('token' in ev));
});
test('concurrent ticks, failure retry and shutdown during a tick',async()=>{
 let count=0,errors=0,flushes=0,stop=false;
 const run=createOutputScheduler({stopping:()=>stop,tick:async()=>{if(++count===1)throw Error()},flush:()=>flushes++,failed:()=>errors++});
 await Promise.all([run(),run()]);
 await run();
 const last=run();stop=true;await last;await run();
 assert.deepEqual([count,errors,flushes],[3,1,1]);
});

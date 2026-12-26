'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const hash=value=>createHash('sha256').update(value).digest('hex');
const filePattern=/^[a-f0-9]{64}\.json$/;
const maxEntry=2*1024*1024;

async function fingerprint(engine,dir,ref='',transcript='') {
  const files=[];
  async function stamp(file) {
    const s=await fs.stat(file);
    files.push([path.basename(file),s.size,s.mtimeMs]);
  }
  if (engine==='cosyvoice3') {
    const sets=path.join(dir,'models','sets');
    for(const name of (await fs.readdir(sets)).sort()){
      const folder=path.join(sets,name);
      for(const file of (await fs.readdir(folder)).sort()) if(file.endsWith('.gguf')) await stamp(path.join(folder,file));
    }
    const sdk=path.join(dir,'node_modules','@qvac','sdk','package.json');
    files.push(hash(await fs.readFile(sdk)));
  } else {
    await stamp(path.join(dir,'model.onnx'));
    await stamp(path.join(dir,'voices.bin'));
    const data=path.dirname(dir);
    const runtime=path.join(data,'voice-runtime');
    for(const name of (await fs.readdir(runtime)).sort()) if(/^sherpa.onnx.*dist-info$/i.test(name)) files.push(name);
    files.push(hash(await fs.readFile(path.join(data,'..','scripts','synthesize-local.py'))));
  }
  const digest=createHash('sha256');
  if(ref) digest.update(await fs.readFile(ref));
  const voiceKey=digest.update(JSON.stringify(ref?String(transcript||'').trim():'')).digest('hex');
  return {version:hash(JSON.stringify([engine,files,voiceKey])),voiceKey};
}

function createTouchCache(dir,lines,limit=32,bytes=12*1024*1024) {
  const allowed=new Set(lines);
  let epoch=0, queue=Promise.resolve();
  const enqueue=fn=>{
    const result=queue.then(fn);
    queue=result.catch(()=>{});
    return result;
  };
  async function entries() {
    const names=await fs.readdir(dir).catch(err=>{if(err.code==='ENOENT')return [];throw err;});
    return Promise.all(names.filter(n=>filePattern.test(n)).map(async name=>{
      const file=path.join(dir,name);
      const {size,mtimeMs}=await fs.stat(file);
      return {file,size,mtimeMs};
    }));
  }
  function ticket({text,engine,emotion,tone,profile,version}) {
    if(!allowed.has(text) || !version || !['cosyvoice3','kokoro'].includes(engine)) return null;
    const key=hash(JSON.stringify([1,text,engine,emotion,tone,profile,version]));
    return {key,epoch,engine};
  }
  function read(t) {
    return enqueue(async()=>{
      if(!t || t.epoch!==epoch) return;
      const file=path.join(dir,t.key+'.json');
      try {
        if((await fs.stat(file)).size>maxEntry) return;
        const raw=await fs.readFile(file,'utf8');
        const payload=raw.slice(64);
        if(hash(t.key+payload)!==raw.slice(0,64)) return;
        const {audio,rate,voice}=JSON.parse(payload);
        const wav=Buffer.from(audio,'base64');
        if(wav.toString('ascii',0,4)!=='RIFF'||!Array.isArray(voice.mouth)||!(voice.duration>0)||!(rate>0)) return;
        const now=new Date();
        await fs.utimes(file,now,now);
        if(t.epoch===epoch) return {said:{wav,playbackRate:rate,engine:t.engine},voice};
      } catch { /* missing or damaged entries are misses */ }
    });
  }
  function write(t,said,voice) {
    return enqueue(async()=>{
      if(!t || t.epoch!==epoch || said.engine!==t.engine) return;
      const payload=JSON.stringify({audio:said.wav.toString('base64'),rate:said.playbackRate,voice});
      if(Buffer.byteLength(payload)+64>Math.min(bytes,maxEntry)) return;
      await fs.mkdir(dir,{recursive:true});
      const temp=path.join(dir,randomUUID()+'.tmp');
      try {
        await fs.writeFile(temp,hash(t.key+payload)+payload);
        await fs.rename(temp,path.join(dir,t.key+'.json'));
      } finally { await fs.unlink(temp).catch(()=>{}); }
      let used=0;
      const all=(await entries()).sort((a,b)=>b.mtimeMs-a.mtimeMs);
      for(const [i,item] of all.entries()){
        used+=item.size;
        if(i>=limit || used>bytes) await fs.unlink(item.file);
      }
    });
  }
  function clear() {
    epoch++;
    return enqueue(async()=>{for(const item of await entries()) await fs.unlink(item.file);});
  }
  function stats(){return enqueue(async()=>{
    const all=await entries();
    return {count:all.length,bytes:all.reduce((sum,item)=>sum+item.size,0)};
  });}
  return {ticket,read,write,clear,stats};
}
module.exports={createTouchCache,fingerprint};

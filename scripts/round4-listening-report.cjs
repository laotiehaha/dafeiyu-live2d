'use strict';
// Build a standalone local blind test. Raw WAV and the report stay in ignored data/.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {listening}=require('../test/round4-scenarios.cjs');
const {expressionPattern}=require('../src/chat-expression-history');
const folder=path.resolve(process.argv[2]);
const {rows,attempts,joint}= JSON.parse(fs.readFileSync(path.join(folder,'samples.json'),'utf8'));
const count=joint?60:40;
assert.equal(rows.length,count);
assert.equal(new Set(rows.map(r=>r.name)).size,count);
for(const r of rows){
  assert(/^L[1-5]-[1-6]-[01]$/.test(r.name));
  assert.equal(r.name,r.id+'-'+(r.step+1)+'-'+Number(r.cadence));
}
// Earlier samples counted the blocked search in calls but only priced actual model requests.
const requests=row=>row.requests ?? row.priced;
const aggregate=[false,true].map(cadence=>{
  const items=rows.filter(r=>r.cadence===cadence);
  const counts={cadence,turns:items.length,address:0,question:0,paragraphs:0,advice:0,stock:0,repeatedOpening:0,adjacentAddress:0,
    chars:0,seconds:0,tears:0,classifiers:0,searches:0,requests:0,yuan:0};
  const last={};
  for (const r of items){
    const stats=expressionPattern(r.text);
    for (const key of ['address','question','paragraphs','advice','stock']) counts[key]+=Number(stats[key]);
    if (stats.opening && last[r.id]?.opening===stats.opening) counts.repeatedOpening++;
    if (stats.address && last[r.id]?.address) counts.adjacentAddress++;
    last[r.id]=stats;
    counts.tears+=Number(r.tears);
    counts.chars+=[...r.text].length;
    counts.classifiers+=r.classifiers;
    counts.searches+=r.searches;
    counts.requests+=requests(r);
    counts.yuan+=r.yuan;
    const wav=fs.readFileSync(path.join(folder,r.name+'.wav'));
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.equal(wav.readUInt16LE(34),16);
    const at=wav.indexOf('data')+8, length=wav.readUInt32LE(at-4);
    assert(at>8 && length>0 && length+at<=wav.length && r.rate>0);
    let peak=0;
    for(let i=at;i<at+length;i+=2) peak=Math.max(peak,Math.abs(wav.readInt16LE(i)));
    assert(peak>50);
    counts.seconds+=length/wav.readUInt32LE(28)/r.rate;
    r.src='data:audio/wav;base64,'+wav.toString('base64');
  }
  counts.seconds=Math.round(counts.seconds);
  counts.yuan=+counts.yuan.toFixed(8);
  return counts;
});
const orderFile=path.join(folder,'order.json');
const order=fs.existsSync(orderFile)?JSON.parse(fs.readFileSync(orderFile,'utf8')):listening.map(()=>crypto.randomInt(2));
if(!fs.existsSync(orderFile))fs.writeFileSync(orderFile,JSON.stringify(order));
const groups=listening.map(({id,title,inputs},i)=>({
  id,title,inputs:joint?rows.filter(r=>r.id===id&&!r.cadence).map(r=>r.input):inputs,first:order[i],
  sides:[order[i],1-order[i]].map(key=>Array.from({length:joint?6:4}).map((_,step)=>{
    const entry=rows.find(r=>r.id===id && r.step===step && +r.cadence===key);
    const {rate,src,text}=entry;
    return {rate,src,text};
  })),
}));
const stats={attempts,aggregate};
assert.equal(order.length,5);
assert(order.every(n=>n===0||n===1));
assert.equal(attempts,rows.filter(r=>!r.reused).reduce((s,a)=>s+requests(a),0));
fs.writeFileSync(path.join(folder,'metrics.json'),JSON.stringify(stats,null,2));
const html=fs.readFileSync(path.join(__dirname,'round4-listening.html'),'utf8')
  .replace('每段四轮',joint?'每段四轮对话，另加一次点触和一次换题':'每段四轮')
  .replace('自然接话',joint?'自然接话与持续心情':'自然接话')
  .replace('连听四句',joint?'连听六句':'连听四句')
  .replace('/*GROUPS*/[]',()=>JSON.stringify(groups).replace(/</g,'\\u003c'));
fs.writeFileSync(path.join(folder,'大肥鱼盲听.html'),html);
console.log(stats);

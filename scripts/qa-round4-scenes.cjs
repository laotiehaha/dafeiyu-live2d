'use strict';
const {stableScene,observeScene}=require('../src/screen-scenes');
const assert=require('node:assert/strict');
const base=new Uint8Array(32*18*4).fill(30);
const box=base.slice();
for(let y=6;y<12;y++) box.fill(190,(32*y+8)*4,(32*y+13)*4);
const result=base.map(()=>190);
const scroll=Array.from({length:10},(_,i)=>base.map((_,j)=>(Math.floor(j/128)+i)%3===0?210:30));
const cases=[
  ['结算',1400,()=>result],['短弹窗',800,()=>box],
  ['滚动网页',5000,t=>scroll[Math.floor(t/250)%10]],['静态办公',5000,()=>base],
];
function measure(adaptive){
  const started=process.cpuUsage();
  const rows=cases.map(([name,duration,frame],index)=>{
    let hits=0,samples=0;
    for(let offset=0;offset<1000;offset+=50){
      let previous,watch={baseline:base};
      for(let at=1000;at<=6000;){
        const elapsed=at-1000+offset;
        const current=elapsed<duration?frame(elapsed):base;
        samples++;
        if(adaptive?observeScene(watch,current,at,1000):stableScene(base,previous,current)){hits++;break;}
        at+=adaptive?watch.delay:1000;
        previous=current;
      }
    }
    return {name,samples,hits:index<2?hits:0,misses:index<2?20-hits:0,falsePositives:index<2?0:hits,simulatedRequests:hits};
  });
  const cpu=process.cpuUsage(started);
  return {rows,cpuMs:(cpu.user+cpu.system)/1000};
}
function bench(adaptive) {
  let total=0;
  const n=200;
  for(let i=0;i<n;i++) total+=measure(adaptive).cpuMs;
  return {rows:measure(adaptive).rows,cpuMsPer80Trials:total/n};
}
const normal=bench(false),adaptive=bench(true);
assert(adaptive.rows[1].hits>normal.rows[1].hits);
assert(adaptive.rows.every(row=>row.falsePositives===0));
console.log(JSON.stringify({normal,adaptive,remoteRequests:0},null,2));
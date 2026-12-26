const fs=require('node:fs');
const {app,Tray}=require('electron');
const {spawnSync}=require('node:child_process');
let active, counts;
function count(key){if(active) counts[key]=(counts[key]||0)+1;}
for(const name of ['readFileSync','writeFileSync','appendFileSync','statSync']){
 const original=fs[name];
 fs[name]=function(file,...args){
   count(name);
   if(String(file).endsWith('config.json'))count('config_'+name);
   return original.call(this,file,...args);
 };
}
const interval=global.setInterval;
global.setInterval=(fn,ms,...args)=>interval(function(...a){count('ticks');return fn.apply(this,a)},ms,...args);
const menu=Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu=function(...args){count('menus');return menu.apply(this,args)};
module.exports=async function sample(mode,report){
 const gpu=()=>Number(spawnSync('nvidia-smi',['--query-gpu=memory.used','--format=csv,noheader,nounits'],{windowsHide:true,timeout:3000,encoding:'utf8'}).stdout?.trim())||null;
 const start=gpu();
 app.getAppMetrics();
 counts={};active=true;
 const time=Date.now();
 await new Promise(resolve=>setTimeout(resolve,6500));
 active=false;
 const cpu=app.getAppMetrics().reduce((sum,x)=>sum+x.cpu.percentCPUUsage,0);
 report('PROFILE '+JSON.stringify({mode,ms:Date.now()-time,cpu:+cpu.toFixed(2),gpu:[start,gpu()],...counts}));
};

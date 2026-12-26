'use strict';
const {createDshStage}=require('./dsh-stage');

// Submission is asynchronous. Only the latest intent can publish its receipt.
// A stale submit may stop its own job by id, never the current stage globally.
function createStageOwner({submit,stop,blocked,wait,now=Date.now}){
  let job=null, until=0, revision=0, pending=0, lastUser=0;
  const stopping=new WeakMap();
  const busy=()=>pending>0 || now()<until;
  function release(receipt){
    if(!receipt || receipt!==job)return;
    job=null; until=0;
  }
  function cancel(receipt){
    if(!receipt?.id)return Promise.resolve(false);
    if(!stopping.has(receipt)){
      const task=Promise.resolve().then(()=>stop(receipt)).then(()=>{
        release(receipt);
        return true;
      }).catch(()=>false);
      stopping.set(receipt,task);
    }
    return stopping.get(receipt);
  }
  const background=createDshStage({
    now, blocked:()=>busy() || blocked(),
    submit:plan=>submit(plan,plan.title,1800),stop:cancel
  });
  function reset(){
    revision++;
    void background.pause();
    const prior=job;
    release(prior);
    if(prior)void cancel(prior);
    until=0;
    lastUser=0;
  }
  async function play(plan,{user=false,signal,source,margin=900,hold,attempts=user?5:1,delay=180,valid}={}){
    if(signal?.aborted || (valid && !valid()))return false;
    if(!user && (busy() || background.active()))return false;
    const token=++revision;
    const stale=()=>token!==revision || signal?.aborted || (valid && !valid());
    pending++;
    try {
      if(user)await background.pause();
      if(stale())return false;
      if(user && !source && job && now()<until){
        await cancel(job);
        if(stale())return false;
        await wait(140);
      }
      for(let i=0;i<attempts;i++){
        if(i)await wait(delay);
        if(stale())return false;
        const receipt=await submit(plan,source);
        if(stale()){
          if(receipt)await cancel(receipt);
          return false;
        }
        if(!receipt)continue;
        job=receipt;
        until=now()+(hold??(receipt.duration*1000+margin));
        if(user && !source)lastUser=now();
        return receipt;
      }
      if(!source)until=Math.max(until,now()+400);
      return false;
    } finally {pending--;}
  }
  return {play,background,reset,release,cancel,busy,
    get job(){return job},get until(){return until},get pending(){return pending>0},
    get revision(){return revision},get lastUser(){return lastUser}};
}
module.exports={createStageOwner};

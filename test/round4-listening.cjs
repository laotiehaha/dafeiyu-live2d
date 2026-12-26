'use strict';
// Loaded only by the isolated live QA fixture. Never read production persona or chat.
const fs=require('node:fs'), path=require('node:path');
module.exports=async function listening(probe,stage) {
  const out=process.env.R4_LISTEN;
  const {listening}=require('./scenarios.cjs');
  const {createExpressionHistory}=require('./src/chat-expression-history');
  const {openUsage}=require('./src/usage');
  const {openMemory}=require('./src/memory');
  const {createTurn}=require('./src/turn-metrics');
  const ledger=openUsage(':memory:');
  const reuse=process.env.R4_REFERENCE;
  const source=reuse && JSON.parse(fs.readFileSync(path.join(reuse,'samples.json'),'utf8'));
  const joint=process.env.R4_JOINT==='1';
  const {createLife}=require('./src/companion-life');
  const {searchRoute}=require('./src/chat-capabilities');
  if(joint && reuse && !source.joint) throw Error('Joint mode needs matching source samples');
  const data={rows:[],attempts:0,joint};
  const cap=joint?(reuse?48:110):reuse?52:84;
  const save=()=>fs.writeFileSync(path.join(out,'samples.json'),JSON.stringify(data,null,2));
  const previous=await probe.health();
  if(previous?.queue?.synthesizing || previous?.queue?.waiting) throw Error('R4 resident busy');
  if(!previous) await probe.ready();
  if(!(await probe.wait(125000))?.gpu) throw Error('R4 GPU required');
  try {
    for(const [index,{id,inputs}] of listening.entries()) {
      const turns=joint?[inputs[0],'（轻点头部）',...inputs.slice(1),'换个话题，认真帮我解释一下为什么会有彩虹，一句话就好。']:inputs;
      const variants=[false,true].map(cadence=>({cadence,life:createLife(),history:createExpressionHistory(),memory:openMemory(':memory:')}));
      try {
        for(const [step,input] of turns.entries()) {
          const fixture=id==='L5' && step===(joint?4:3);
          const touch=joint && step===1;
          const ordered=(step+index)%2?[...variants].reverse():variants;
          for (const {cadence,life,history,memory} of ordered) {
            const name=id+'-'+(step+1)+'-'+Number(cadence);
            // Reuse only whole control groups. No prior files are sent to the provider.
            if(reuse && (joint ? !['L3','L5'].includes(id) : !cadence && id!=='L5')) {
              const row=source.rows.find(r=>r.name===name && r.cadence===cadence && (!joint || r.input===input) && r.rate);
              if(!row) throw Error('R4 incomplete reference');
              fs.copyFileSync(path.join(reuse,name+'.wav'),path.join(out,name+'.wav'));
              data.rows.push({...row,reused:true});
              continue;
            }
            const turnId=ledger.startTurn(), trace=createTurn('text'), startedAtRequest=data.attempts;
            const onUsage=Object.assign(entry=>ledger.record({...entry,turnId,source:entry.phase}),{begin:trace.begin});
            const fetcher=async(url,opts)=>{
              if(url==='https://api.deepseek.com/v1/tools/search' && fixture) {
                // Only the model endpoint reaches the network. Never bill a simulated tool.
                return {ok:true,json:async()=>({results:[{url:'https://example.org/park',title:'青屿公园开放公告',summary:'周一至周五早上八点开门，周六和周日早上七点半开门。'}]})};
              }
              if(url!=='https://api.deepseek.com/responses' || data.attempts>=cap) throw Error('R4 endpoint or cap');
              data.attempts++;
              return require('electron').net.fetch(url,opts);
            };
            const messages=[...memory.recent(6,input).messages,{role:'user',content:input}];
            const habits=memory.companionship(input);
            const state=joint && cadence ? life.view({habits,task:searchRoute(input)==='lookup'},input) : null;
            const reply=touch?probe.touchSample():await probe.dialogue(messages,fetcher,{
              lifeHint:state?.hint,
              trace,onUsage,legacyRouting:false,expressiveBeats:true,onSpeech(){},
              expressionHint:history.hint(input),cadence,habits,
            });
            if(!reply.text || reply.text.length>300) throw Error('R4 input bounds');
            const {route,tags,searches,classifiers}=trace.finish('done');
            const {yuan,calls,priced}=touch?{yuan:0,calls:0,priced:0}:ledger.summarize(1).turns[0];
            const row={name,id,step,input,touch,feeling:state?.feeling,drive:state?.drive,cadence,route,tags,searches,classifiers,yuan,calls,priced,requests:data.attempts-startedAtRequest,
              text:reply.text,tone:reply.tone,emotion:reply.emotion,intensity:reply.intensity,tears:!!reply.allowTears};
            data.rows.push(row);
            save();
            const {wav,rate}=await probe.voice(reply,state);
            if(wav.toString('ascii',0,4)!=='RIFF'||wav.length<1000) throw Error('R4 audio invalid');
            fs.writeFileSync(path.join(out,name+'.wav'),wav);
            row.rate=rate;
            save();
            if(state) life.finish(state,{id:step+1,shown:true,touch,emotion:reply.emotion,tone:reply.tone});
            if(!touch){
              memory.record(input,reply.text,reply.sources);
              history.record(step,0,reply.text);
            }
            stage('sample '+name+' '+calls);
          }
        }
      } finally { for(const variant of variants) variant.memory.close(); }
    }
  } finally {ledger.close();save();}
};

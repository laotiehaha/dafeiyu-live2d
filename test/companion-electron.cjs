const {app,BrowserWindow,screen,globalShortcut}=require('electron');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const root=__dirname,stageRepo=path.join(root,'stage'),model=process.env.PET_QA_MODEL,python=process.env.PET_QA_PYTHON;
app.setPath('userData',path.join(root,'data'));
const fixture=require('./fixture-host.cjs');
if(fixture.scenario==='offline'||fixture.scenario==='joint')globalShortcut.register=()=>false;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const report=s=>fs.appendFileSync(path.join(root,'result.log'),s+'\n');
let child,modelServer;
const metrics=[];
const cursorMessages=[];
let requests=0;
const desktopModelInputs=[];
const voiceCallQa=process.env.PET_QA_VOICE_CALL==='1' ? require('./voice-call-electron.cjs') : null;
const expressiveQa=process.env.PET_QA_EXPRESSIVE_BEATS==='1' ? require('./expressive-beats-electron.cjs') : null;
const cosyProsodyQa=process.env.PET_QA_COSY_PORT ? require('./cosy-prosody-electron.cjs') : null;
const dshQa=process.env.PET_QA_DSH==='1' ? require('./dsh-electron.cjs') : null;
const commissionWorkflowQa=process.env.PET_QA_COMMISSION_WORKFLOW==='1' ? require('./commission-workflow-electron.cjs') : null;
const voiceGates=[];
voiceCallQa?.configure(app,root);
// These deliberately near-transparent fixture windows must keep producing
// frames even when Windows considers them occluded by the user's real apps.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
process.on('uncaughtException',e=>{report('FAIL '+e.stack);finish(1)});
let finishing=false;
function finish(code){
 if(finishing)return;
 finishing=true;
 modelServer?.close();
 modelServer?.closeAllConnections();
 const exit=()=>{
   fs.writeFileSync(path.join(root,'metrics.json'),JSON.stringify(metrics,null,2));
   if(!code)report('QA COMPLETE '+fixture.scenario);
   app.exit(code);
 };
 if(!child?.pid || child.exitCode!==null || child.signalCode!==null)return exit();
 child.once('exit',exit);
 child.kill();
 setTimeout(()=>app.exit(1),4000).unref();
}
const read=(w,s)=>w.webContents.executeJavaScript(s);
async function capture(w,file){
 for(let attempt=0;attempt<3;attempt++){
  try{fs.writeFileSync(file,(await w.webContents.capturePage()).toPNG());return}
  catch(error){if(attempt===2)throw error;await delay(250)}
 }
}
async function until(fn,name,ms=18000){
 const end=Date.now()+ms;let last;
 while(Date.now()<end){try{const value=await fn();if(value)return value}catch(e){last=e}await delay(60)}
 throw Error(name+' '+(last?.stack||'timeout'));
}
const full=Array.from({length:14},(_,i)=>'第'+(i+1)+'段，主人，这句话接着上一段继续说完。').join('');
const failureText='一'.repeat(99)+'。失声测试，这一段继续用文字显示。';
const sentence = repetitions => '主人，' + '等会儿记得把桌上的便签收好，再把今天要做的事一件件写下来，'.repeat(repetitions) + '我们就可以安心休息了。';
const wideSentence=sentence(3), longSentence=sentence(8);
async function run(){
 const cosyConfig=cosyProsodyQa ? await cosyProsodyQa.setup(root) : {};
 modelServer=http.createServer(async(req,res)=>{
  requests++;
  const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));
  if(process.env.PET_QA_DESKTOP_OPS==='1')desktopModelInputs.push(body);
  const name=body.messages.at(-1).content;
  const beatReply=expressiveQa?.fixture(name) || cosyProsodyQa?.fixture(name);
  if(name==='presence-ab')await delay(1400);
  const text=voiceCallQa?'主人，我听见啦。':name==='fail'?failureText:name==='long-sentence'?longSentence:name==='wide-sentence'?wideSentence:name==='calm'?'嗯，我在这儿。':name==='apology'?'啊，刚才看错了，我改过来。':name==='tears'?'呜，真的好难过，眼泪忍不住了。':name==='fresh'?'新一轮又能得意地表演啦。':
    name==='text'?'主人，这句先说完。下一句还会继续显示。最后一小句。':name==='presence-ab'?'主人，这下可以放心啦。':name==='你真棒'?'嘿嘿，谢谢主人。':full;
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(beatReply || {text,emotion:name==='sleepy-long'?'sleepy':name==='strong-long'?'sad':name==='calm'?'neutral':['apology','tears'].includes(name)?'sad':name==='text'?'shy':'excited',tone:['tears','strong-long'].includes(name)?'tearful':name==='sleepy-long'?'drowsy':'natural',intensity:['tears','strong-long'].includes(name)?'strong':'normal',gesture:['text','apology','tears','calm','sleepy-long','strong-long'].includes(name)?undefined:'point'})}}]}));
 });
 await new Promise(r=>modelServer.listen(0,'127.0.0.1',r));
 // Run the real server entry point to generate its catalog on a pristine checkout.
 // Keep stdout reserved for the allocated port and terminate on parent pipe closure.
 const startStage = `
import http.server, os, runpy, sys, threading
sys.stdout = sys.stderr
threading.Thread(target=lambda: (sys.stdin.buffer.read(), os._exit(0)), daemon=True).start()
serve = http.server.ThreadingHTTPServer.serve_forever
def report_port(server, *args, **kwargs):
    print(server.server_port, file=sys.__stdout__, flush=True)
    return serve(server, *args, **kwargs)
http.server.ThreadingHTTPServer.serve_forever = report_port
runpy.run_path("server.py", run_name="__main__")
`;
 child=spawn(python,['-B','-u','-c',startStage,'--port','0'],
 {cwd:stageRepo,windowsHide:true,env:{...process.env,L2D_MODEL_DIR:model,PYTHONIOENCODING:'utf-8'},stdio:['pipe','pipe','pipe']});
 child.stderr.on('data',c=>fs.appendFileSync(path.join(root,'stage.log'),c));
 const port=await new Promise((r,j)=>{child.once('error',j);child.once('exit',code=>j(Error('Stage exited '+code)));child.stdout.once('data',c=>r(Number(String(c).trim())));});
 if(['1','timeout'].includes(process.env.PET_QA_EXIT_CHECK)){
  fs.writeFileSync(path.join(root,'check.json'),JSON.stringify({port,model:modelServer.address().port,pid:child.pid}));
  if(process.env.PET_QA_EXIT_CHECK==='timeout')return new Promise(()=>{});
  app.exit(73);
  return;
 }
 if(process.env.PET_QA_FRESH_PATCH==='1'){
  for(const name of ['model-profile','stress-catalog'])assert.ok(fs.statSync(path.join(stageRepo,'web/data',name+'.json')).size>0);
  report('PASS server.py built both stage catalogs from the supplied model');
 }
 const presets=(await(await fetch('http://127.0.0.1:'+port+'/api/presets')).json()).presets;
 const excited=presets.find(p=>p.name.split(/\s/u).includes('excited'));
 if(process.env.PET_QA_NO_PRESETS==='1')assert.equal(presets.length,0,'first run must start without private presets');
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const moodPort=probe.address().port;await new Promise(r=>probe.close(r));
 fs.mkdirSync(path.join(root,'data','kokoro-multi-lang-v1_1'),{recursive:true});
 fs.writeFileSync(path.join(root,'data','kokoro-multi-lang-v1_1','model.onnx'),'');
 const configPath=path.join(root,'data','config.json');
 fs.writeFileSync(configPath,JSON.stringify({jingyuRepo:stageRepo,modelDir:model,pythonPath:python,stagePort:port,moodPort,autoMood:false,dshWatch:false,cursorTrack:false,onTop:false,interactive:false,width:380,height:680,ttsEngine:'kokoro',
 ...(process.env.PET_QA_MANAGER==='1'?{interactive:true,onTop:true,cursorMode:'nearby',cursorTrack:true,bubblePos:'top',ttsEngine:'cosyvoice3',cosyVoicePrewarm:false}:{}),
 voiceCallBargeIn:process.env.PET_QA_BARGE==='1', ...(process.env.PET_QA_DIAGNOSTICS==='1' ? {cosyVoicePrewarm:false} : {}),
 chatSpeechSegments:process.env.PET_QA_SPEECH_SEGMENTS==='1'||Boolean(expressiveQa),chatEmotionPresets:excited?{excited:excited.id}:{},chatConnection:{vendor:'custom',protocol:'chat',model:'fixture',base:'http://127.0.0.1:'+modelServer.address().port},...cosyConfig,...(await dshQa?.setup(root)),...commissionWorkflowQa?.setup(root)}));
 const submitted=[];const request=http.request;
 http.request=function(options,...args){
  const req=request.call(this,options,...args);
  if(options?.path==='/api/execute'){const write=req.write;req.write=function(body,...rest){if(typeof body==='string'){const plan=JSON.parse(body).plan;submitted.push(plan);metrics.push({at:Date.now(),title:plan.title,actions:plan.actions.length});}return write.call(this,body,...rest)}}
  return req;
 };
 const actualCursor=screen.getCursorScreenPoint.bind(screen);
 screen.getCursorScreenPoint=()=>{const b=screen.getPrimaryDisplay().bounds;return{x:b.x+100,y:b.y+100}};
 app.on('browser-window-created',(_,w)=>{
  w.setOpacity(.01);w.webContents.setAudioMuted(true);
  w.webContents.on('console-message',event=>{if(event.level==='error')report('RENDERER '+event.message)});
  const send=w.webContents.send.bind(w.webContents);
  w.webContents.send=(channel,...args)=>{if(channel==='pet:cursor')cursorMessages.push({at:Date.now(),value:args[0]});if(channel==='voice-call:gate')voiceGates.push(args[0]);return send(channel,...args)};
 });
 if(process.env.PET_QA_MEMORY_ONLY==='1')require('./memory-electron.cjs').seed(root);
 if(process.env.PET_QA_EVENT_REMINDERS==='1')require('./event-reminder-electron.cjs').install(root);
 if(process.env.PET_QA_SCREEN==='1')require('./screen-electron.cjs').install(root);
 commissionWorkflowQa?.install(root);
 const shortcutHandlers = new Map();
 if(process.env.PET_QA_DIAGNOSTICS==='1'){
  const register=globalShortcut.register.bind(globalShortcut);
  globalShortcut.register=(accelerator,handler)=>{shortcutHandlers.set(accelerator,handler);return register(accelerator,handler);};
 }
 const sample=process.env.PET_QA_PROFILE==='1'?require('./runtime-sample.cjs'):null;
 fixture.start(root);
 const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('panel.html')&&!w.webContents.isLoading()),'manager');
 const stage=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('stage=1')&&w.isVisible()),'stage',22000);
 await until(()=>read(stage,"typeof window.__petBubblePages==='function'&&document.querySelector('#scene')?.dataset.runtime==='ready'"),'model ready',24000);
 await until(()=>read(panel,"!document.querySelector('#chatSendButton').disabled"),'chat ready');
 if(process.env.PET_QA_FRESH_PATCH==='1'){
  const stageOk = await read(stage,`(() => {
    const scene=document.getElementById('scene');
    const bounds=scene.getBoundingClientRect();
    return document.documentElement.classList.contains('stage-mode') &&
      Math.abs(bounds.width-innerWidth)<1 && Math.abs(bounds.height-innerHeight)<1 &&
      [document.documentElement,document.body,scene].every(el=>getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)');
  })()`);
  assert.equal(stageOk,true,'alpha and full-size stage on clean Jingyu');
  report('PASS transparent canvas fills the desktop window');
 }
 if(process.env.PET_QA_MANAGER==='1'){
  await require('./manager-electron.cjs')({root,panel,stage,read,capture,report,until,delay});
  report('PASS manager');return finish(0);
 }
 if(process.env.PET_QA_DIAGNOSTICS==='1'){
  const qa=global.qaShell;
  assert(qa.menu()>0);
  assert.equal(path.dirname(qa.shortcutFile()),path.join(root,'data'));
  qa.setAutostart(true);
  const link=require('electron').shell.readShortcutLink(qa.shortcutFile());
  assert.equal(link.target,process.execPath);
  assert.equal(link.cwd,root);
  assert.equal(link.args,'"'+root+'"');
  qa.setAutostart(false);
  const config=require('./src/config');
  const before=config.load();
  config.save({r4Test:'first'});
  config.save({r4Test:'second'});
  fs.writeFileSync(configPath,'{');
  assert.throws(()=>config.save({r4Test:'oops'}));
  config.restore();
  assert.equal(config.load().r4Test,'first');
  config.save(before);
  report('PASS tray event, isolated startup shortcut, encrypted rollback');
  await require('./runtime-diagnostics-electron.cjs')({root,stageRepo,panel,stage,report,read,capture,until,delay,shortcutHandlers,requestCount:()=>requests});
  return finish(0);
 }
 await read(stage,"window.qaPages=[];const original=window.__petSay;window.__petSay=(...args)=>{if(args[3]!=null)window.qaPages.push(args[0]);return original(...args)};void 0;");
 await read(panel,"document.querySelector('#pageChat').click();void 0;");
 if(process.env.PET_QA_CAPTURE_ONLY==='1'){
  await read(panel,"document.querySelector('#pagePerformance').click();document.querySelector('#chatPerformanceSettings').open=true;void 0;");
  await delay(350);
  for(const width of [1080,640]){
   panel.setSize(width,780);await delay(160);
   await read(panel,"document.querySelector('#chatPerformanceSettings').scrollIntoView({block:'center'});void 0;");
   await capture(panel,path.join(root,'manager-'+width+'.png'));
  }
  report('PASS manager captures');finish(0);return;
 }
 const state=()=>read(panel,"window.petManager.chat('get').then(r=>r.state)");
 const send=name=>read(panel,"document.querySelector('#chatText').value="+JSON.stringify(name)+";document.querySelector('#chatSend').requestSubmit();");
 if(fixture.scenario==='joint'){
  await require('./joint.cjs').run({panel,stage,read,until,state,send,report,moodPort,requests:()=>requests,submitted,delay});
  report('PASS joint');
  return finish(0);
 }
 if(fixture.probe){
  await fixture.probe.run({root,panel,stage,read,until,delay,report,state,send,requests:()=>requests});
  report('PASS '+fixture.scenario);
  return finish(0);
 }
 const chatPlans=start=>submitted.slice(start).filter(p=>p.title.startsWith('聊天'));
 if(dshQa){
  await dshQa.run({root,panel,stage,read,until,delay,report,capture,state,send,submitted,port,moodPort,requestCount:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_TOUCH==='1'){
  await require('./touch-voice-electron.cjs')({panel,stage,read,until,report,state,metrics,delay,port,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(cosyProsodyQa){
  await cosyProsodyQa.run({panel,stage,read,until,report,state,send,metrics,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(expressiveQa){
  await expressiveQa.run({panel,stage,read,until,delay,report,state,send,submitted,metrics,excited,moodPort,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(sample){
  global.qaSample=mode=>sample(mode,report);
  if(voiceCallQa)await global.qaSample('idle');
 }
 if(voiceCallQa){
  await voiceCallQa.run({panel,stage,read,until,delay,report,state,send,voiceGates,requests:()=>requests,metrics});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_PRESENCE==='1'){
  await require('./presence-motion-electron.cjs')({panel,stage,read,until,delay,report,state,submitted,excited,metrics});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_SCREEN==='1'){
  await require('./screen-electron.cjs').run({root,panel,stage,read,until,delay,report,capture,state,send,submitted});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_COMMISSIONS==='1'){
  await require('./commissions-electron.cjs')({panel,stage,read,until,report,state,send,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_DAILY==='1'){
  await require('./daily-companionship-electron.cjs')({root,panel,stage,read,until,report,state,send,submitted,capture,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_DESKTOP_OPS==='1'){
  await require('./desktop-operations-electron.cjs')({root,panel,stage,read,until,report,state,send,desktopModelInputs});
  report('PASS ALL');finish(0);return;
 }
 if(commissionWorkflowQa){
  await commissionWorkflowQa.run({root,panel,stage,read,until,delay,report,capture,state,send,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_EVENT_REMINDERS==='1'){
  await require('./event-reminder-electron.cjs').run({root,panel,stage,read,until,delay,report,capture,state,send,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_SPEECH_SEGMENTS==='1'){
  await require('./speech-segments-electron.cjs')({root,panel,stage,read,until,delay,report,capture,state,send,submitted,port,full,failureText,wideSentence,longSentence,excited,cursorMessages,requests:()=>requests});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_MEMORY_ONLY==='1'){
  await require('./memory-electron.cjs')({root,panel,stage,read,until,delay,report,capture,modelServer,state,send,submitted});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_RELOAD_ONLY==='1'){
  await read(panel,"window.petManager.control('cursor-mode','full')");
  await send('fresh'); await until(async()=>!(await state()).active&&submitted.length>0,'fresh before reload');
  await capture(stage,path.join(root,'reload-before.png'));
  const preview=read(panel,"window.petManager.performance('preview',{emotion:'shy'})");
  await until(()=>submitted.some(p=>p.title==='情绪余韵 · shy'),'preview before reload');
  stage.webContents.reload(); assert.equal((await preview).status,'interrupted');
  await delay(3500);
  report('RELOAD STATE '+JSON.stringify(await read(stage,"({url:location.href,ready:document.readyState,bubble:typeof window.__petBubblePages,say:typeof window.__petSay,scene:{...document.querySelector('#scene')?.dataset},body:document.body?.innerText?.slice(0,1000)})")));
  assert(await read(stage,"typeof window.__petBubblePages==='function'&&document.querySelector('#scene')?.dataset.runtime==='ready'"),'reload ready');
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_PROACTIVE_ONLY==='1'){
  await require('./proactive-electron.cjs')({root,panel,stage,read,until,delay,report,capture,modelServer,state,send,submitted});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_ACTING){
  await require('./acting-electron.cjs')({root,panel,stage,read,until,delay,report,presets,submitted,send,state,requests:()=>requests,capture,moodPort});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_AFTERGLOW_ONLY==='1'){
  await require('./afterglow-visual.cjs')({root,panel,stage,read,until,delay,report,port});
  report('PASS ALL');finish(0);return;
 }
 if(process.env.PET_QA_BASELINE!=='1')await read(panel,"window.petManager.control('cursor-mode','full')");
 const check=(plans,opening)=>{
  assert.equal(plans.filter(p=>p.title.startsWith('聊天表演')).length,1,'one opening per turn');
  assert.equal(plans[0].title.includes(excited.name),opening==='preset');
  for(const p of plans.slice(1)){
   assert(p.title.startsWith('聊天续段'));
   assert(!p.actions.some(a=>a.kind==='expression'||a.kind==='gesture'||a.kind==='pose'),'no repeated face or native hand sequence');
   assert(p.actions.some(a=>a.frames?.some(f=>Object.hasOwn(f.values,'ParamMouthOpenY'))),'mouth continues');
   assert(p.actions.some(a=>a.kind==='trajectory'&&a.frames?.some(f=>Object.keys(f.values).some(k=>k!=='ParamMouthOpenY'))),'body continues');
  }
 };
 for(const name of ['normal','fail','fresh']){
  await read(stage,"window.qaPages=[]");const start=submitted.length;
  await send(name);
  const turnStarted=Date.now();
  await until(async()=>!(await state()).active&&chatPlans(start).length>0,name+' finished',25000);
  const plans=chatPlans(start);check(plans,'preset');
  if(process.env.PET_QA_BASELINE!=='1'){
   const first=metrics.slice().reverse().filter(m=>m.title?.startsWith('聊天')).slice(0,plans.length).at(-1).at;
   assert(!cursorMessages.some(m=>m.at>first+80&&m.at<Date.now()-30&&m.value),'pointer stays suspended through page gaps');
  }
  const pages=await read(stage,'window.qaPages');
  if(name==='normal'){
   assert.equal(pages.join(''),full);
   assert(plans.length>=3);
   if (process.env.PET_QA_BASELINE!=='1') {
    const take=plans[0].desktopTake;
    assert.equal(take.part,'opening');
    for(const p of plans.slice(1)) assert.deepEqual(p.desktopTake,{...take,part:'continuation'});
    const tails=()=>submitted.slice(start).filter(p=>p.title.startsWith('情绪余韵'));
    await until(()=>tails().length,'one matching tail after all pages');
    assert.equal(tails().length,1);
    assert.deepEqual(tails()[0].desktopTake,{...take,part:'tail'});
    assert(tails()[0].title.endsWith(plans[0].intent));
   }
   assert.equal(plans.flatMap(p=>p.actions).filter(a=>a.kind==='gesture'&&a.name==='point').length,1);
  }
  if(name==='fail'){assert.equal(pages.join(''),failureText);assert.equal(plans.length,2);}
  if(name==='fresh')assert.equal(plans.length,1);
  report('PASS '+name+': '+plans.length+' pages, one bound preset');
  metrics.push({case:name,totalMs:Date.now()-turnStarted});
 }
 const start=submitted.length;
 await send('interrupt');
 await until(()=>chatPlans(start).length>=2,'continuation before stop');
 const running=await state();await read(panel,"window.petManager.chat('stop',"+running.turnId+")");
 const count=chatPlans(start).length;await delay(650);assert.equal(chatPlans(start).length,count);
 check(chatPlans(start),'preset');
 report('PASS interruption cancels later pages');
 const cfg=JSON.parse(fs.readFileSync(configPath,'utf8'));fs.writeFileSync(configPath,JSON.stringify({...cfg,chatSpeech:false}));
 stage.setSize(260,360);await delay(120);await read(stage,"window.__petPos('top')");
 const textStart=submitted.length;
 await send('text');
 await until(async()=>!(await state()).active&&chatPlans(textStart).length>=2,'text-only complete',18000);
 check(chatPlans(textStart),'builtin');
 report('PASS text-only pages: built-in face once, speech movement continues');
 if(process.env.PET_QA_BASELINE!=='1'){
  const {afterglowPlan,addFreeActions}=require('./src/chat-performance');
  const {fitSpeech,speechGestures}=require('./src/chat-choreography');
  const compile=async plan=>{const r=await fetch('http://127.0.0.1:'+port+'/api/compile',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({plan})});const body=await r.json();if(!r.ok)throw Error(body.error);return body};
  let combinations=0,retimed=0,mouthFallback=0;
  assert(excited, 'full score comparisons need the reference Jingyu presets, use --manager --no-presets for a clean install');
  for(const preset of presets){
   const emotion=preset.name.match(/\b(happy|excited|shy|proud|annoyed|sleepy|surprised|sad|greeting|playful|flustered|confused|thinking|pout|neutral)\b/)?.[1];
   if(!emotion)continue;
   for(const duration of [1.8,3.5,8,20,45,58]){
    const voice={duration,start:0.04,end:duration-.08,pauses:[]};
    const timed=fitSpeech(preset.plan,voice,emotion);
    let authored=preset.plan;
    try{await compile(timed);authored=timed;retimed++}catch{}
    const mouth=[];for(let at=0;at<duration;){const span=Math.min(19.8,duration-at);mouth.push({kind:'talk',at,duration:span,strength:.4});at+=span}
    let base={...authored,actions:[...authored.actions,...mouth]},compiled;
    try{compiled=await compile(base)}catch{base=authored;compiled=await compile(base);mouthFallback++}
    const merged=addFreeActions(base,compiled,[...speechGestures(duration*1000,voice,combinations,0),...speechGestures(duration*1000,voice,combinations,Infinity)]);
    assert.deepEqual(merged.actions.slice(0,authored.actions.length),authored.actions);
    await compile(merged);combinations++;
   }
  }
  assert(combinations>=90);
  for(const emotion of ['happy','excited','proud','shy','affectionate','playful','greeting','annoyed','sleepy','surprised','sad','flustered','confused','thinking','pout','neutral'])await compile(afterglowPlan(emotion));
  report('PASS compiler ownership: '+combinations+' preset/length combinations, '+retimed+' retimed, '+mouthFallback+' capacity mouth fallbacks, 16 afterglows');
  const options=()=>read(panel,"window.petManager.performance('options')");
  const defaults=await options();
  assert.equal(defaults.touchCache,true);
  await read(panel,"document.querySelector('#pageSettings').click();document.querySelector('[aria-controls=cacheSetup]').click();document.querySelector('#touchCache').click();void 0;");
  await until(async()=>!(await options()).touchCache,'cache persisted');
  for(const key of ['chatAfterglow','chatActingVariation']){
   assert.equal(defaults[key],true);
   assert(await read(panel,"!document.getElementById('"+key+"')"));
  }
  await read(panel,"window.petManager.performance('options-save',{chatAfterglow:false,chatActingVariation:false})");
  await panel.webContents.reload();
  await until(()=>read(panel,"document.querySelector('#chatAfterglowPreview')?.disabled===false"),'options reload');
  assert(await read(panel,"!document.querySelector('#touchCache').checked"));
  const reloadedOptions=await options();
  for (const key of ['chatAfterglow','chatActingVariation']) assert.equal(reloadedOptions[key],false);
  for (const key of ['chatCadence','chatLife','chatMotionVariation','chatExpressionHints','chatExpressiveBeats','chatPresenceMotion']) {
   assert.equal(reloadedOptions[key],true,key);
   assert(await read(panel,"!document.getElementById('"+key+"')"));
  }
  await read(panel,"document.querySelector('#pagePerformance').click();document.querySelector('#chatPerformanceSettings').open=true;void 0;");
  for(const width of [1080,640]){
   panel.setSize(width,780);await delay(160);
   await read(panel,"document.querySelector('#chatPerformanceSettings').scrollIntoView({block:'center'});void 0;");
   await capture(panel,path.join(root,'manager-'+width+'.png'));
   assert(await read(panel,"document.documentElement.scrollWidth<=innerWidth"),'no horizontal overflow');
  }
  await read(panel,"window.petManager.performance('options-save',{chatAfterglow:true,chatActingVariation:true,touchCache:true})");
  report('PASS controls: persisted cache and old preferences, no experiment toggles, normal/compact layout');
  stage.setSize(380,680);
  for(const emotion of ['proud','shy']){
   const before=submitted.length;
   const preview=read(panel,"window.petManager.performance('preview',{emotion:'"+emotion+"'})");
   await until(()=>submitted.slice(before).some(p=>p.title==='情绪余韵 · '+emotion),'afterglow starts');
   await delay(1100);
   await capture(stage,path.join(root,'afterglow-'+emotion+'.png'));
   assert.equal((await preview).status,'completed');
   await until(()=>cursorMessages.some(m=>m.value&&m.at>Date.now()-250),'pointer restored',2000);
  }
  assert.equal((await read(panel,"window.petManager.performance('preview',{emotion:'unsupported'})")).playing,false);
  assert(!afterglowPlan('sad','tearful').actions.some(a=>a.name==='流泪'));
  report('PASS afterglow: real proud/shy completed, pointer restored, no retained tear effect');
  const cfg2=JSON.parse(fs.readFileSync(configPath,'utf8'));
  const sad=presets.find(p=>/\bsad\b/.test(p.name));assert(sad);
  fs.writeFileSync(configPath,JSON.stringify({...cfg2,chatSpeech:true,chatEmotionPresets:{excited:excited.id,sad:sad.id}}));
  for(const name of ['apology','tears','fresh','calm']){
   const start=submitted.length,requestStart=requests;
   await send(name);
   await until(async()=>!(await state()).active&&chatPlans(start).length>0,name+' complete',20000);
   assert.equal(requests-requestStart,1,'no extra model call');
   const plans=chatPlans(start);
   const hasTears=plans.some(p=>p.actions.some(a=>a.kind==='expression'&&a.name==='流泪'));
   assert.equal(hasTears,name==='tears');
   const jobs=(await(await fetch('http://127.0.0.1:'+port+'/api/state')).json()).jobs.filter(j=>j.compiled?.sourcePlan?.title===plans[0].title);
   assert.equal(jobs[0].status,'completed','authored performance completes');
   const hands=jobs[0].compiled.steps.filter(s=>s.kind==='gesture');
   assert(hands.every(s=>s.duration>=2.5),'author hand enter/exit retained');
   if(name==='tears' || name==='calm'){
    const tails=()=>submitted.slice(start).filter(p=>p.title.startsWith('情绪余韵'));
    await until(()=>tails().length>0,name+' chat afterglow');
    assert.equal(tails().length,1);
    const take=plans[0].desktopTake;
    assert(Number.isInteger(take?.index));
    assert.deepEqual(tails()[0].desktopTake,{...take,part:'tail'});
    const expected=name==='calm' ? afterglowPlan('neutral','natural','normal',take.index)
      : afterglowPlan('sad','tearful','strong',take.index);
    assert.equal(tails()[0].title,expected.title);
    assert.deepEqual(tails()[0].actions,expected.actions,'turn strength reaches the live stage with no retained tears');
    if (name==='calm') {
     assert(tails()[0].title.endsWith(plans[0].intent));
     assert(tails()[0].actions.every(a=>a.kind==='trajectory' && a.duration<=3.2));
     await until(()=>cursorMessages.some(m=>m.value&&m.at>Date.now()-250),'neutral releases pointer',6500);
     report('PASS neutral reply: matched short tail, pointer restored');
    } else report('PASS strong reply: one intensity-matched afterglow without tears');
   }
  }
  report('PASS appropriate strong emotion: normal apology without tears, genuine sad/tearful/strong keeps tears');
  const before=submitted.length;
  const preview=read(panel,"window.petManager.performance('preview',{emotion:'proud'})");
  await until(()=>submitted.length>before,'preview before new turn');
  await send('fresh');assert.equal((await preview).status,'interrupted');
  await until(async()=>!(await state()).active,'new turn after preview',20000);
  const active=(await(await fetch('http://127.0.0.1:'+port+'/api/state')).json()).activeJob;
  assert(active?.compiled?.sourcePlan?.title!=='情绪余韵 · proud','old tail did not regain ownership');
  report('PASS new input cancels afterglow without late ownership restore');
  const reloadStart=submitted.length;
  const reloadedPreview=read(panel,"window.petManager.performance('preview',{emotion:'shy'})");
  await until(()=>submitted.length>reloadStart,'preview before stage reload');
  stage.webContents.reload();
  assert.equal((await reloadedPreview).status,'interrupted');
  try {
   await until(()=>read(stage,"typeof window.__petBubblePages==='function'&&document.querySelector('#scene')?.dataset.runtime==='ready'"),'reloaded model ready',24000);
  } catch(error) {
   report('RELOAD STATE '+JSON.stringify(await read(stage,"({url:location.href,ready:document.readyState,visibility:document.visibilityState,bubble:typeof window.__petBubblePages,say:typeof window.__petSay,frames:window.__stageEngine?.frames,ticker:window.PIXI?.Ticker?.shared?.started,auto:window.__stageModel?.autoUpdate,scene:{...document.querySelector('#scene')?.dataset},body:document.body?.innerText?.slice(0,1000)})").catch(e=>({error:e.message}))));
   await capture(stage,path.join(root,'reload-failure.png')).catch(()=>{});
   throw error;
  }
  report('PASS stage reload retires afterglow and restores control');
  const cfg3=JSON.parse(fs.readFileSync(configPath,'utf8'));
  fs.writeFileSync(configPath,JSON.stringify({...cfg3,chatAfterglow:false,chatEmotionPresets:{excited:'ffffffffffff'}}));
  const missingStart=submitted.length;await send('fresh');
  await until(async()=>!(await state()).active&&chatPlans(missingStart).length>0,'missing preset fallback',20000);
  assert(!chatPlans(missingStart)[0].title.includes(excited.name));
  report('PASS missing preset: built-in fallback and independent afterglow off');
 }
 report('PASS ALL');
 finish(0);
}
setTimeout(()=>{report('FAIL timeout');finish(1)},fixture.timeout).unref();
run().catch(e=>{report('FAIL '+e.stack);finish(1)});

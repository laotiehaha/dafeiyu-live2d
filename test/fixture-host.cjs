'use strict';
// This adapter lives only in the isolated Electron process. No app IPC is added.
const path=require('node:path');
const {powerMonitor}=require('electron');
const {scenario}=require('./scenario.json');
const enabled=name=>process.env['PET_QA_'+name]==='1';
const probe = scenario==='speech' ? require('./speech.cjs')
  : scenario==='round4' ? require('./live.cjs')
  : scenario==='offline' ? require('./speech-offline.cjs') : null;
const timeout = {speech:480000,round4:900000,offline:65000}[scenario] || 225000;

function start(root) {
  const options={};
  if(scenario==='joint'){
    require('./joint.cjs').install(root);
    options.connect=h=>require('./joint.cjs').connect(h);
  } else if(probe) {
    const speech=probe.install(root);
    if(scenario==='round4') {
      options.cosyDirectory=path.join(process.env.R4_SOURCE,'data','cosyvoice-runtime');
      options.connect=host=>{global.__r4Probe=require('./round4-live-hook.cjs')(host)};
    } else options.speech=speech;
  } else {
    const focus=enabled('MEMORY_ONLY')?'Memory':enabled('PROACTIVE_ONLY')?'Proactive':null;
    if(focus) {
      options.memoryClock=options.proactiveClock=()=>Date.now()+(global['__qa'+focus+'Offset']||0);
      options.activity=()=>global['__qa'+focus+'Environment'];
      options.proactiveInterval=600000;
    }
    if(enabled('DAILY')) options.commissionClock=()=>Date.now()+(global.__qaDailyOffset||0);
    if(enabled('EVENT_REMINDERS')) options.reviewClock=()=>Date.now()+(global.__qaEventReviewOffset||0);
    if(enabled('COMMISSION_WORKFLOW')) options.activity=()=>global.__qaCommissionEnvironment;
    if(enabled('DIAGNOSTICS')) options.startupLink=path.join(root,'data','test-startup.lnk');
    if(process.env.PET_QA_COSY_PORT==='isolated') {
      options.cosyDirectory=process.env.COSY_RUNTIME;
      options.lifeClock=()=>+new Date(2026,11,14,12);
    }
    let reset;
    if(enabled('TOUCH')) {
      let reaction;
      reset=()=>{reaction=require('./src/pet-touch').createTouchReactions()};
      reset();
      options.touchReaction=(...args)=>reaction(...args);
      global.__qaSynth=0;
      options.onSynthesis=()=>global.__qaSynth++;
    }
    options.connect=host=>connect(host,reset);
  }
  require('./src/startup-options').configure(options);
  process.argv.push('--manager');
  require('./src/main');
}

// Keep the historical test handles local to this adapter during migration.
function connect(h,reset) {
  if(enabled('DIAGNOSTICS') || enabled('MANAGER')) global.qaShell={
    setAutostart:h.setAutostart,shortcutFile:h.shortcutFile,
    menu(inspect=false){
      let count=0;
      const tray=h.tray,popup=tray.popUpContextMenu;
      tray.popUpContextMenu=m=>{count=inspect ? m : m.items.length};
      try {tray.emit('right-click');return count} finally {tray.popUpContextMenu=popup}
    }
  };
  if(enabled('DESKTOP_OPS')) global.__qaDesktopOperations={menu:h.desktopOpsMenu,history:()=>h.memory.current()};
  if(enabled('COMMISSIONS')) global.__qaCommissions=()=>h.commissions;
  if(enabled('DAILY')) global.__qaDaily={get store(){return h.commissions},get memory(){return h.memory},
    proactiveEnvironment:h.proactiveEnvironment,canAutomaticScreen:h.canAutomaticScreen};
  if(enabled('COMMISSION_WORKFLOW')) global.__qaCommissionProactive={
    record:()=>h.beginVoiceRecording().id,lock:value=>powerMonitor.emit(value?'lock-screen':'unlock-screen'),
    get service(){return h.proactive},get store(){return h.proactiveStore}
  };
  if(enabled('MEMORY_ONLY')) global.__qaMemory={
    get store(){return h.memory},get assist(){return h.assist},
    get proactive(){return h.proactive},get proactiveStore(){return h.proactiveStore}
  };
  if(enabled('PROACTIVE_ONLY')) global.__qaProactive={
    get service(){return h.proactive},get store(){return h.proactiveStore},
    deliverReminder:h.deliverReminder,startVoiceChat:h.startVoiceChat
  };
  if(enabled('EVENT_REMINDERS')) global.__qaEventReviewTick=h.review;
  if(enabled('PRESENCE')) global.__qaPresence={
    stroke(){h.setInteractive(true,false);h.touchReaction({zone:'head'},Date.now(),'stroke')},
    record:()=>h.beginChatTurn('recording'),transcribe:turn=>h.setChatPhase(turn,'transcribing'),
    submit:(text,turn)=>h.sendChatMessage(text,turn)
  };
  if(process.env.PET_QA_COSY_PORT==='isolated') global.__qaLifeReady=async()=>{await h.ensureCosy();return h.waitCosyReady(120000)};
  if(reset) global.__qaTouch={
    tap(){reset();return h.handleTouch({zone:'head'})},
    drag:()=>h.whileDragging(()=>h.handleTouch({zone:'head'})),
    record:()=>h.beginVoiceRecording().id,
    moods:()=>Object.fromEntries(['affectionate','shy','happy','playful','excited','proud'].map(emotion=>
      [emotion,[0,1,2].map(posture=>h.chatReplyPlan(3500,emotion,null,{emotion,tone:'natural',intensity:'normal',posture}))]))
  };
}
module.exports={start,probe,timeout,scenario};

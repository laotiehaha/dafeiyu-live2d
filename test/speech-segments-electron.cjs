'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
module.exports = async ({ root, panel, stage, read, until, delay, report, capture, state, send, submitted, port, full, failureText, wideSentence, longSentence, excited, cursorMessages, requests }) => {
 const configPath = path.join(root, 'data/config.json');
 const update = change => fs.writeFileSync(configPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(configPath)), ...change }));
 update({ chatAfterglow: true, cursorTrack: true });
 await read(stage, `window.qaAudio=[];window.qaShown=[];window.qaMouth=[];const A=window.Audio;window.Audio=function(...args){const a=new A(...args);for(const type of ['playing','ended','pause','error'])a.addEventListener(type,()=>window.qaAudio.push({type,at:Date.now(),id:a.petChatId,cue:window.__stageEngine?.job?.id}));return a};window.Audio.prototype=A.prototype;const S=window.__petSay;window.__petSay=(...args)=>{const r=S(...args);if(args[3]!=null)window.qaShown.push({part:args[0],text:document.querySelector('#pet-bubble').textContent,append:Boolean(args[4]),at:Date.now()});return r};setInterval(()=>{const e=window.__stageEngine;if(e)window.qaMouth.push({at:Date.now(),value:e.core.getParameterValueById('ParamMouthOpenY'),job:e.job?.id});},80);void 0;`);
 await read(stage, `window.qaSpeech=[];window.qaSetMouth=[];window.__stageModel.internalModel.on('beforeModelUpdate',()=>window.qaMouth.push({at:Date.now(),value:window.__stageEngine.core.getParameterValueById('ParamMouthOpenY'),job:window.__stageEngine.job?.id}));void 0;`);
 const reset = () => read(stage, 'window.qaPages=[];window.qaAudio=[];window.qaShown=[];window.qaMouth=[];void 0');
 const plans = start => submitted.slice(start).filter(v => v.title.startsWith('聊天'));
 const telemetry = {};
 const complete = async (name, limit = 40000) => {
   await reset(); const start = submitted.length;
   await send(name); await until(async () => !(await state()).active && plans(start).length, name + ' complete', limit);
   return { plans: plans(start), ...await read(stage, '({audio:window.qaAudio,shown:window.qaShown,mouth:window.qaMouth,pages:window.qaPages,speech:window.qaSpeech,setMouth:window.qaSetMouth})') };
 };
 const archive = () => read(panel, 'window.petManager.memory("archive",{}).then(v=>v.items[0])');
 const stop = async () => {
   const active = await state();
   await read(panel, 'window.petManager.chat("stop",' + active.turnId + ')');
   await until(async () => !(await state()).active,'stopped');
   return archive();
 };
 const firstStart = submitted.length;
 const first = await complete('normal');
 const take = first.plans[0].desktopTake;
 assert.equal(take.part,'opening');
 const tails = () => submitted.slice(firstStart).filter(v=>v.title.startsWith('情绪余韵'));
 await until(()=>tails().length,'matched ending after final clip');
 assert.equal(tails().length,1);
 assert.deepEqual(tails()[0].desktopTake,{...take,part:'tail'});
 assert(tails()[0].title.endsWith(first.plans[0].intent));
 await read(panel,"window.petManager.performance('options-save',{chatAfterglow:false})");
 assert.equal((await archive()).delivery,'complete');
 fs.writeFileSync(path.join(root, 'speech-debug.json'), JSON.stringify(first, null, 2));
 assert.equal(first.pages.join(''), full);
 assert.equal(first.plans.filter(v => v.title.startsWith('聊天表演')).length, 1);
 assert(first.plans[0].title.includes(excited.name));
 assert(first.shown.some(v => v.append), 'same display page is extended at next audio start');
 const plays = first.audio.filter(v => v.type === 'playing'), ends = first.audio.filter(v => v.type === 'ended');
 assert.equal(plays.length, first.shown.length); assert.equal(ends.length, plays.length);
 const gaps = plays.slice(1).map((v, i) => v.at - ends[i].at);
 assert(gaps.every(v => v >= 0 && v < 500), 'no waiting for full opening between audio fragments');
 assert(first.shown.every((v, i) => Math.abs(v.at - plays[i].at) < 100), 'text appears with real playback');
 assert.equal(plays[0].cue, plays[1].cue, 'short first audio continues inside same authored job');
 assert(first.mouth.some(v => v.value > .1), 'real model mouth responds');
 for (const plan of first.plans.slice(1)) assert(!plan.actions.some(a => ['expression','pose','gesture'].includes(a.kind)), 'continuations never replay strong expressions/hands');
 const jobs = (await (await fetch('http://127.0.0.1:' + port + '/api/state')).json()).jobs;
 assert(jobs.filter(j => j.compiled.sourcePlan.title.startsWith('聊天')).every(j => j.status === 'completed'));
 assert(!cursorMessages.some(v => v.at > plays[0].at + 80 && v.at < ends.at(-1).at - 40 && v.value), 'pointer stays suspended across audio gaps');
 telemetry.long = { fragments: plays.length, plans: first.plans.length, maxGapMs: Math.max(...gaps), maxBubbleSkewMs: Math.max(...first.shown.map((v,i) => Math.abs(v.at - plays[i].at))), spokenAndDisplayedAll: true, authoredOpeningCompleted: true };
 report('PASS D1 long reply: ' + JSON.stringify(telemetry.long));
 await read(stage, `window.qaBubbleFrames=[];{
   const el=document.querySelector('#pet-bubble');
   new MutationObserver(()=>{
     if(!window.qaShown.length)return;
     const rect=el.getBoundingClientRect();
     window.qaBubbleFrames.push({text:el.textContent,width:rect.width,viewport:innerWidth,height:rect.height,viewportHeight:innerHeight,
       fits:rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight&&
         el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1,
       scrolled:!!(el.scrollTop||el.scrollLeft)});
   }).observe(el,{childList:true});
 }void 0`);
 const originalSize = stage.getSize();
 for (const { pos, size, name, expected, multiple } of [
   { pos: 'bottom', size: [380, 680], name: 'wide-sentence', expected: wideSentence, multiple: false },
   { pos: 'top', size: [244, 440], name: 'long-sentence', expected: longSentence, multiple: true },
 ]) {
   stage.setSize(...size);
   await delay(1300);
   await read(stage, `window.__petPos('${pos}')`);
   await reset();
   await read(stage, 'window.qaBubbleFrames=[];void 0');
   await send(name);
   await until(() => read(stage, 'window.qaShown.length > 0'), 'long sentence appears');
   if (multiple) await read(stage, '(()=>{const until=performance.now()+440;while(performance.now()<until){} })()');
   else await delay(250);
   await capture(stage, path.join(root, 'speech-bubble-' + pos + '.png'));
   await until(async () => !(await state()).active, 'long sentence finishes');
   const result = await read(stage, '({audio:window.qaAudio.map(v=>v.type),pages:window.qaPages,frames:window.qaBubbleFrames})');
   assert.deepEqual(result.pages, [expected], 'only one speech part');
   assert.deepEqual(result.audio.filter(type => type === 'playing' || type === 'ended'), ['playing', 'ended']);
   const frames = result.frames.filter((frame, index, all) => frame.text && frame.text !== all[index - 1]?.text);
   assert.equal(frames.map(frame => frame.text).join(''), expected);
   assert(frames.every(frame => frame.fits && !frame.scrolled));
   if (multiple) assert(frames.length > 1, 'tiny viewport flips text pages without restarting audio');
   else assert(frames.length === 1 && frames[0].width > frames[0].viewport * 0.72 &&
     frames[0].height <= frames[0].viewportHeight * 0.4 + 1, 'long text widens into one static bubble below the character’s face');
 }
 await reset(); await send('long-sentence');
 await until(()=>read(stage,'window.qaShown.length>0'),'narrow page visible');
 const narrow = await stop();
 assert(narrow.shown > 0 && narrow.shown < longSentence.length);
 assert.equal(narrow.resume,0);
 assert.equal(narrow.delivery,'interrupted');
 stage.setSize(...originalSize);
 await read(stage, "window.__petPos('bottom')");
 report('PASS long sentence widens without scrolling; narrow display pages keep one continuous audio clip');
 const failed = await complete('fail');
 assert.equal(failed.pages.join(''), failureText);
 assert.equal(failed.plans.filter(v => v.title.startsWith('聊天表演')).length, 1);
 report('PASS D2 synthesis failure: remaining text delivered once, one opening');
 await reset(); await send('fail');
 await until(()=>read(stage,'window.qaShown.length>=2'),'speech switched to text',20000);
 const fallback = await stop();
 assert.equal(fallback.shown,failureText.length);
 assert.equal(fallback.resume,failureText.length);
 assert(fallback.played>0 && fallback.played<fallback.shown);
 report('PASS R4 narrow page and speech fallback record only what was presented');
 for (let i = 0; i < 2; i++) {
   await reset(); await send('normal');
   await until(() => read(stage, 'window.qaShown.length>='+ (i+1)), 'playing before interrupt');
   const interrupted = await stop();
   assert.equal(interrupted.delivery,'interrupted');
   assert.equal(interrupted.answer,full);
   assert(interrupted.shown > 0 && interrupted.shown < full.length);
   assert.equal(interrupted.resume,i ? first.shown[0].part.length : 0);
   assert.equal(interrupted.started,interrupted.shown);
   assert.equal((await state()).history.at(-1).content,full.slice(0,interrupted.shown));
   const count = (await read(stage, "window.qaAudio.filter(v=>v.type==='playing').length"));
   await delay(700);
   assert.equal(await read(stage, "window.qaAudio.filter(v=>v.type==='playing').length"), count);
   assert.equal(await read(stage, 'Boolean(window.__petAudio&&!window.__petAudio.paused)'), false);
   if (!i) {
     const before = requests();
     const switched = await complete('换个话题');
     assert.equal(requests(),before+1);
     assert(switched.plans.some(plan=>plan.title.startsWith('聊天表演')));
   } else {
     const before = requests();
     const resumed = await complete('接着说');
     assert.equal(requests(),before);
     assert.equal(resumed.pages.join(''),full.slice(interrupted.resume));
     assert(!resumed.plans.some(plan=>plan.title.startsWith('聊天表演')));
     assert.equal((await archive()).id,interrupted.id);
     assert.equal((await archive()).delivery,'complete');
     report('PASS R4 resume reuses draft, same turn, no model call and no second opening');
   }
 }
 const next = await complete('fresh'); assert.equal(next.plans.filter(v => v.title.startsWith('聊天表演')).length, 1);
 report('PASS D2 repeated interruption: no late audio, next turn keeps its opening');
 const cfg = JSON.parse(fs.readFileSync(configPath));
 const presets = (await (await fetch('http://127.0.0.1:' + port + '/api/presets')).json()).presets;
 const sleepy = presets.find(v => /\bsleepy\b/.test(v.name)), sad = presets.find(v => /\bsad\b/.test(v.name));
 assert(sleepy && sad);
 for (const [name, emotion, preset] of [['sleepy-long', 'sleepy', sleepy], ['strong-long', 'sad', sad]]) {
   update({ chatEmotionPresets: { [emotion]: preset.id } });
   const value = await complete(name);
   assert.equal(value.pages.join(''), full);
   assert.equal(value.plans.filter(v => v.title.startsWith('聊天表演')).length, 1);
   assert(value.plans[0].title.includes(preset.name));
 }
 update({ chatEmotionPresets: cfg.chatEmotionPresets });
 report('PASS D1 authored sleepy/strong plans finish with full text and no repeated opening');
 await reset(); await send('normal'); await until(() => read(stage, "window.qaAudio.some(v=>v.type==='playing')"), 'audio before reload');
 stage.webContents.reload();
 await until(async () => !(await state()).active, 'reload cancels turn');
 await until(() => read(stage, "document.querySelector('#scene')?.dataset.runtime==='ready'&&typeof window.__petSpeechReady==='function'"), 'reload model ready', 25000);
 await delay(500);
 assert.equal(await read(stage, 'Boolean(window.__petAudio&&!window.__petAudio.paused)'), false);
 report('PASS D2 reload cancels audio and reinstalls the speech driver');
 fs.writeFileSync(path.join(root, 'speech-segments-telemetry.json'), JSON.stringify(telemetry, null, 2));
};

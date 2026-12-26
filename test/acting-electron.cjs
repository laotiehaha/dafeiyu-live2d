'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow } = require('electron');
const { pathToFileURL } = require('node:url');

module.exports = async function actingCheck({ root, panel, stage, read, until, delay, report, presets, submitted, send, state, requests, capture, moodPort }) {
  const { takeNames, stockEmotion } = require('./src/chat-acting');
  const tab = code => read(panel, code);
  const $ = id => 'document.getElementById(' + JSON.stringify(id) + ')';
  const click = id => tab($(id)+'.click();void 0');
  const waitReady = () => until(() => tab('!'+$('chatPerformancePreset')+'.disabled && !'+$('chatAfterglowPreview')+'.disabled'), 'presets ready');
  const setOptions = patch => tab("window.petManager.performance('options-save'," + JSON.stringify(patch) + ").then(paintPerformanceOptions)");
  const mood = async key => {
    await tab($('chatPerformanceMood')+'.value='+JSON.stringify(key)+';'+$('chatPerformanceMood')+'.dispatchEvent(new Event("change"));void 0');
  };
  const list = () => tab("window.petManager.performance('list')");
  const mode = process.env.PET_QA_ACTING;
  await click('pagePerformance');
  await tab($('chatPerformanceSettings')+'.open=true;void 0');
  await waitReady();
  const original = (await list()).presets.filter(p => p.stock);
  assert.equal(original.length,15,'the 15 original Jingyu scores are recognized');
  if (mode === 'ui') {
    await exerciseBindings();
    return;
  }
  const group = mode === '1' ? ['happy','playful','shy','excited','affectionate','proud','greeting','neutral']
    : ['sleepy','annoyed','confused','thinking','flustered','sad','surprised','pout'];
  for (const {stock:emotion,id} of original) {
    await tab("window.petManager.performance('save'," + JSON.stringify({emotion,id}) + ')');
  }
  await click('chatPerformanceRefresh');
  await waitReady();
  stage.setSize(380,680);
  if (mode === 'tails' || mode === 'neutral') return exerciseTails();
  await setOptions({ chatAfterglow:false });
  const records = [];
  for (const emotion of group) {
    await mood(emotion);
    assert.equal(await tab("document.querySelectorAll('#chatTakeList button').length"),3);
    for (const [index, name] of takeNames[emotion].entries()) {
      const start = submitted.length;
      await tab("document.querySelectorAll('#chatTakeList button')["+index+"].click();void 0");
      const title = '表演预览 · ' + name;
      await until(() => submitted.slice(start).find(p => p.title === title), title + ' accepted', 5500);
      const plan = submitted[start];
      const lids = plan.actions.find(a => a.label === '双眼同步');
      const blink = lids.frames.findLastIndex(f => f.values.ParamEyeLOpen < .05);
      for (const [phase, t] of [['first',1.02],['next',lids.frames[blink+1].time+.28]]) {
        await until(() => read(stage,'window.__stageEngine?.job?.compiled?.sourcePlan?.title===' + JSON.stringify(title) +
          ' && window.__stageEngine.elapsed>='+t), title+' '+phase, 5500);
        const sample = await read(stage, `(() => {const e=window.__stageEngine;
          return {time:e.elapsed,warnings:e.job.compiled.warnings,l:e.current.get('ParamEyeLOpen'),r:e.current.get('ParamEyeROpen'),
          mouth:e.current.get('ParamMouthForm'),gaze:e.current.get('ParamEyeBallX'),height:e.current.get('AngleY')};})()`);
        assert.deepEqual(sample.warnings,[],title);
        assert(Math.abs(sample.l-sample.r)<.025,title+' eyes in sync');
        records.push({emotion,name,phase,...sample});
        const shot = await stage.webContents.capturePage();
        const size = shot.getSize();
        const face = shot.crop({ x:Math.round(size.width*.14), y:Math.round(size.height*.08),
          width:Math.round(size.width*.72), height:Math.round(size.height*.44) });
        fs.writeFileSync(path.join(root, emotion+'-'+index+'-'+phase+'.png'),face.toPNG());
      }
      await until(() => tab($('chatTakeStatus')+".textContent==='预览完成。'"),title+' completes',6000);
      assert.equal(submitted.length-start,1,'single preview');
      report('PASS preview ' + emotion + ' ' + name);
    }
  }
  assert.equal(requests(),0,'no model calls during previews');
  fs.writeFileSync(path.join(root,'acting-results.json'),JSON.stringify(records,null,2));
  for (let offset=0;offset<group.length;offset+=4) await comparison(group.slice(offset,offset+4),offset);
  report('PASS 24 previews, 48 verified samples, isolated stage, no dialogue calls');

  async function comparison(keys,offset) {
    const rows = keys.map(key => takeNames[key].map((name,i) => {
      const frames = ['first','next'].map(phase => '<img src="'+pathToFileURL(path.join(root,key+'-'+i+'-'+phase+'.png')).href+'">').join('');
      return '<figure>'+frames+'<figcaption>'+name+'</figcaption></figure>';
    }).join('')).join('');
    const file = path.join(root,'contact.html');
    fs.writeFileSync(file,'<!doctype html><meta charset="utf-8"><style>body{background:#e7eff5;color:#193747;font:14px system-ui;margin:12px}main{display:grid;grid-template-columns:repeat(3,292px);gap:9px}figure{margin:0;background:#fff}img{width:146px;display:inline-block}figcaption{text-align:center;padding:0 0 6px}</style><main>'+rows+'</main>');
    const contact = new BrowserWindow({ show:false, useContentSize:true, width:918, height:814 });
    try {
      await contact.loadFile(file);
      await read(contact,'Promise.all([...document.images].map(im=>im.decode()))');
      await delay(100);
      assert(await read(contact,'document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight'),'comparison fits');
      await capture(contact,path.join(root,'acting-'+mode+'-'+offset+'.png'));
    } finally { contact.destroy(); }
  }

  async function exerciseTails() {
    const neutral = mode === 'neutral';
    const firstMood = neutral ? 'neutral' : 'playful';
    const current = () => read(stage, `(() => {const e=window.__stageEngine, p=e?.job?.compiled.sourcePlan;
      return { part:p?.desktopTake?.part, t:e?.elapsed, status:e?.lastStatus };})()`);
    await read(stage, `(() => {
      const e=window.__stageEngine;
      window.samples=[];
      e.pipeline.add('qa-take',65,() => {
        const v=id=>+e.current.get(id)?.toFixed(4);
        const p=e.job?.compiled.sourcePlan;
        window.samples.push({part:p?.desktopTake?.part,t:e.elapsed,clock:e.clock,smile:v('ParamMouthForm'),
          angle:v('AngleZ'),chin:v('AngleY'),lean:v('LeanInput'),gaze:v('ParamEyeBallX'),
          l:v('ParamEyeLOpen'),r:v('ParamEyeROpen'),blush:v('key7')});
      });
    })()`);
    const rows = [];
    await mood(firstMood);
    const initial=submitted.length;
    await click('chatAfterglowPreview');
    await until(()=>submitted[initial],'default paired preview');
    assert(submitted[initial].title.endsWith(takeNames[firstMood][1]),'default tail uses the middle take');
    const previews = neutral ? [['neutral',0],['neutral',1],['neutral',2]]
      : [['playful',0],['playful',1],['playful',2],['shy',1],['sleepy',1]];
    for (const [emotion,index] of previews) {
      await mood(emotion);
      const start = submitted.length, name = takeNames[emotion][index];
      await read(stage,'window.samples=[];void 0');
      await tab("document.querySelectorAll('#chatTakeList button')["+index+"].click();void 0");
      const opening = await until(()=>submitted[start],name+' accepted',5500);
      assert.equal(opening.intent,name);
      assert.equal(opening.desktopTake.index,index);
      const duration = opening.actions.find(a=>a.label==='双眼同步').duration;
      const pictures = [];
      const shots = neutral ? [['opening',1],['opening',duration+.22],['tail', [.99,.77,.87][index]],['tail',[2.05,1.57,1.76][index]]]
        : [['opening',duration-.89],['opening',duration+.22],['tail',.4],['tail',2.96]];
      for (const [part,at] of shots) {
        await until(async()=>{const s=await current();return s.part===part && s.t>=at},name+' '+part+' '+at,6500);
        const shot=await stage.webContents.capturePage();
        const size=shot.getSize();
        const face=shot.crop({x:Math.round(size.width*.14),y:Math.round(size.height*.08),
          width:Math.round(size.width*.72),height:Math.round(size.height*.44)});
        const file=path.join(root,emotion+'-'+index+'-'+pictures.length+'.png');
        fs.writeFileSync(file,face.toPNG());
        pictures.push('<img src="'+pathToFileURL(file).href+'">');
      }
      const tail = submitted[start+1];
      assert.equal(tail.actions.some(a=>a.kind==='gesture'||(a.kind==='expression'&&a.name!=='脸红')),false);
      assert.equal(tail.desktopTake.part,'tail');
      assert.equal(tail.desktopTake.sequence,opening.desktopTake.sequence);
      assert.equal(tail.desktopTake.index,index);
      assert(tail.title.endsWith(name));
      const data=await read(stage,'window.samples');
      const first=data.find(s=>s.part==='opening'&&s.t>=duration-.28);
      const last=data.find(s=>s.part==='tail'&&s.t>=.39);
      const mid=data.filter(s=>s.clock>=first.clock && s.clock<=last.clock);
      assert(mid.length>4 && last.clock-first.clock>.8,name+' real stage gap measured');
      const min=key=>Math.min(...mid.map(f=>Math.abs(f[key])));
      const expected=key=>tail.actions.find(a=>a.frames?.[0].values[key]!==undefined).frames[0].values[key];
      assert(mid.every(s=>Math.abs(s.l-s.r)<.02),name+' symmetric eyes');
      if (neutral) {
        const frames=data.filter(s=>s.part==='tail');
        assert(frames.every(s=>s.blush===0 && Math.abs(s.l-s.r)<.02),'no blush or uneven lids');
        assert(frames.some(s=>s.l<.1) && frames.at(-1).l>.74,'eyes reopen');
        if (index===0) assert(frames.some(s=>s.lean < -3),'listening lean');
        if (index===1) assert(frames[0].chin < -1 && frames.some(s=>s.chin>1.9),'chin returns above center');
        if (index===2) assert(frames.some(s=>s.gaze>.23) && frames.at(-1).angle>4.5 && Math.abs(frames.at(-1).gaze)<.09,'gaze returns before head');
      } else {
        assert(mid.every(s=>s.angle*expected('AngleZ')>0),name+' retains tilt direction');
        assert(min('angle')>Math.abs(expected('AngleZ'))*.63,name+' no tilt reset: '+min('angle'));
      }
      if(emotion!=='sleepy') assert(min('smile')>expected('ParamMouthForm')*.68,name+' no smile reset: '+min('smile'));
      if(emotion==='shy') assert(min('blush')>.28,'blush remains through both jobs');
      fs.writeFileSync(path.join(root,emotion+'-'+index+'-samples.json'),JSON.stringify(data));
      rows.push('<section><b>'+name+'</b><small>'+tail.intent+'</small></section>'+pictures.join(''));
      await until(()=>tab($('chatTakeStatus')+".textContent==='预览完成。'"),name+' finished',6000);
      assert.equal(submitted.length-start,2);
      report('PASS '+name+' '+mid.length+' frames across join, min |tilt| '+min('angle')+', |smile| '+min('smile')+', blush '+min('blush'));
    }
    const labels=neutral ? ['平静 · 三种余韵','主表演','两段交接','等你接话','眨眼后放松']
      : ['大肥鱼 · 余韵','主表演末段','两段交接','余韵开始','眨眼后放松'];
    const file=path.join(root,'paired.html');
    fs.writeFileSync(file,'<!doctype html><meta charset="utf-8"><style>body{background:#eef4f8;color:#1b3750;margin:16px;font:15px system-ui}main{display:grid;grid-template-columns:176px repeat(4,164px);gap:6px;align-items:center;text-align:center}b{display:block;font-size:17px}small{display:block;color:#50647a;margin:7px 14px;line-height:1.55}section{text-align:left}img{width:164px;background:white}</style><main><b>'+labels[0]+'</b>'+labels.slice(1).map(label=>'<span>'+label+'</span>').join('')+rows.join('')+'</main>');
    const contact=new BrowserWindow({show:false,useContentSize:true,width:888,height:neutral ? 614 : 990});
    try {
      await contact.loadFile(file);
      await read(contact,'Promise.all([...document.images].map(im=>im.decode()))');
      await delay(100);
      assert(await read(contact,'document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight'),'contact fits');
      await capture(contact,path.join(root,'paired.png'));
    } finally { contact.destroy(); }
    const start=submitted.length;
    await click('chatAfterglowPreview');
    await until(()=>submitted[start],'selected tail');
    const [lastMood,lastIndex] = previews.at(-1);
    assert(submitted[start].title.endsWith(takeNames[lastMood][lastIndex]),'selected tail can be replayed');
    await mood(firstMood);
    await tab("document.querySelectorAll('#chatTakeList button')[1].click();void 0");
    await until(async()=>{const s=await current();return s.part==='opening' && s.t>=4.05},'disable in join');
    await setOptions({ chatAfterglow:false });
    await until(()=>tab("window.petManager.performance('options').then(o=>!o.chatAfterglow)"),'afterglow disabled');
    await delay(1150);
    assert.equal(submitted.length,start+2,'interrupted opening cannot start a late tail');
    assert(Math.abs(await read(stage,"window.__stageEngine.current.get('ParamMouthForm')"))<.03,'cancel releases face');
    assert.equal(requests(),0,'local previews only');
    report('PASS selected tail replay, interruption, disable during hold, no new request');
  }

  async function exerciseBindings() {
    const excited = presets.find(p => stockEmotion(p)==='excited');
    const happy = presets.find(p => stockEmotion(p)==='happy');
    await mood('excited');
    assert.equal(await tab($('chatPerformancePreset')+'.value'),excited.id);
    await click('chatPerformanceAdd');
    assert(await tab($('chatPerformanceSave')+'.disabled'),'unfinished binding cannot be saved');
    await tab("(()=>{const s=document.querySelector('#chatPresetRows select[data-pending]');s.value="+JSON.stringify(happy.id)+";s.dispatchEvent(new Event('change'));})()");
    await click('chatPerformanceSave');
    await until(async()=>Array.isArray((await list()).bindings.excited),'array saved');
    await panel.webContents.reload();
    await until(()=>tab("!!document.querySelector('#chatAfterglowPreview:not(:disabled)')"),'manager loaded');
    await click('pagePerformance');
    await tab($('chatPerformanceSettings')+'.open=true;void 0');
    await waitReady();
    await mood('excited');
    assert.deepEqual(await tab("[...document.querySelectorAll('#chatPresetRows select')].map(s=>s.value)"),[excited.id,happy.id]);
    for (const width of [1080,640]) {
      panel.setSize(width,780);
      await delay(190);
      await tab($('chatPerformanceSettings')+".scrollIntoView({block:'start'});void 0");
      await delay(180);
      await capture(panel,path.join(root,'acting-panel-'+width+'.png'));
      assert(await tab("['#chatPerformanceForm','#chatPresetRows','#chatPerformanceSettings','#performancePage'].every(s=>{const e=document.querySelector(s);return e.scrollWidth<=e.clientWidth+1})"),'no clipped controls at '+width);
    }
    report('PASS binding list persists and fits normal and narrow layouts');
    const names = [];
    for (const preset of [excited,happy,excited]) {
      const count = requests(), start = submitted.length;
      await send('fresh');
      await until(async()=>requests()===count+1 && !(await state()).active,'fresh complete',18000);
      const openings = submitted.slice(start).filter(p=>p.title.startsWith('聊天表演'));
      assert.equal(openings.length,1);
      assert(openings[0].title.includes(preset.name),openings[0].title);
      names.push(openings[0].title);
    }
    assert.notEqual(names[0],names[2],'same original score changes its acting');
    report('PASS chat rotation ' + names.join(' / '));
    await setOptions({ chatActingVariation:false });
    await until(()=>tab("window.petManager.performance('options').then(o=>!o.chatActingVariation)"),'original mode');
    const start = submitted.length;
    await send('fresh');
    await until(async()=>submitted.slice(start).some(p=>p.title.startsWith('聊天表演')) && !(await state()).active,'classic complete',18000);
    const classic = submitted.slice(start).find(p=>p.title.startsWith('聊天表演'));
    assert.equal(classic.title,'聊天表演 · excited · '+excited.name);
    assert(classic.actions.some(a=>a.name==='兔牙'));
    await tab("document.querySelector('#chatPresetRows .field:last-child button:last-child').click();void 0");
    await click('chatPerformanceSave');
    await until(async()=>(await list()).bindings.excited===excited.id,'single saved');
    report('PASS original opening, first binding, revert to a single ID');
    await setOptions({ chatActingVariation:true });
    await until(()=>tab("window.petManager.performance('options').then(o=>o.chatActingVariation)"),'vary enabled');
    const single = [];
    for (let i=0;i<3;i++) {
      const before = submitted.length, count = requests();
      await send('fresh');
      await until(async()=>requests()===count+1 && !(await state()).active,'same single binding',18000);
      const opening = submitted.slice(before).filter(p=>p.title.startsWith('聊天表演'));
      assert.equal(opening.length,1);
      assert(opening[0].title.includes(excited.name));
      single.push(opening[0].title);
    }
    assert.equal(new Set(single).size,3);
    report('PASS same binding, same dialogue, three different takes');
    const snapshot = JSON.stringify(excited.plan);
    const custom = structuredClone(excited);
    custom.plan.actions[0].frames[0].values.AngleY += .05;
    assert.equal(stockEmotion(custom),null,'a single changed frame protects the whole custom score');
    assert.equal(JSON.stringify(excited.plan),snapshot);
    const previewStart = submitted.length;
    await tab("document.querySelector('#chatPresetRows .text-action').click();void 0");
    await until(()=>submitted.slice(previewStart).some(p=>p.title===excited.plan.title),'preview original');
    const preview= submitted.slice(previewStart).find(p=>p.title===excited.plan.title);
    assert.deepEqual(preview.actions,excited.plan.actions);
    await until(()=>tab($('chatTakeStatus')+".textContent==='预览完成。'"),'original finished');
    report('PASS original action preview preserves custom files');
    await click('pagePet');
    const cursorState = async () => (await fetch('http://127.0.0.1:' + moodPort + '/cursor')).json();
    const beforeMargin = await cursorState();
    await tab($('petCursorMode')+".value='nearby';"+$('petCursorMode')+".dispatchEvent(new Event('change'));void 0");
    await until(async()=>(await cursorState()).mode==='nearby','nearby mode');
    await tab($('petCursorMargin')+".value=240;"+$('petCursorMargin')+".dispatchEvent(new Event('input'));void 0");
    await until(async()=>(await cursorState()).nearbyMargin===240,'pending slider preview');
    await tab("window.petManager.previewCursorMargin(null);void 0");
    await until(async()=>(await cursorState()).nearbyMargin===beforeMargin.nearbyMargin,'preview release');
    report('PASS nearby pointer preview and release without saving');
    await click('pagePerformance');
    await tab("document.querySelector('[aria-controls=previewSetup]').click(); void 0");
    assert.equal(await tab($('petMood')+'.options.length'),16);
    await tab($('petMood')+".value='playful';void 0");
    const prior = submitted.length;
    await click('petMoodPlay');
    await until(()=>submitted.slice(prior).some(p=>p.title==='情绪 · playful'),'direct manual playback');
    const played=submitted.slice(prior).find(p=>p.title==='情绪 · playful');
    assert(played.actions.some(a=>a.label==='双眼同步'));
    await until(()=>submitted.slice(prior).some(p=>p.desktopTake?.part==='tail' && p.title.endsWith(played.intent)),'manual matching tail');
    report('PASS manual playback uses the new expression library with its own tail');
  }
};

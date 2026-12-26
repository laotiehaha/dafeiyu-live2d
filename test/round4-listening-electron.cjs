'use strict';
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict'), path=require('node:path');
const dir=path.resolve(process.argv[2]);
app.setPath('userData',path.join(dir,'qa-browser'));
app.whenReady().then(async()=>{
  const w=new BrowserWindow({show:false,width:1040,height:850,webPreferences:{sandbox:true,backgroundThrottling:false}});
  w.webContents.setAudioMuted(true);
  const run=code=>w.webContents.executeJavaScript(code,true);
  await w.loadFile(path.join(dir,'大肥鱼盲听.html'));
  assert.equal(await run("document.querySelectorAll('nav button').length"),5);
  const clips=require('node:fs').existsSync(path.join(dir,'L1-6-0.wav'))?12:8;
  for(let i=0;i<5;i++){
    w.setContentSize(i%2?640:1040,820);
    await run('show('+i+')');
    const check=await run("(async()=>{const clips=[...document.querySelectorAll('audio')];await Promise.all(clips.map(a=>a.readyState?0:new Promise((ok,no)=>{a.onloadedmetadata=ok;a.onerror=no})));return [clips.length,clips.every(a=>a.duration>0 && a.duration<120),document.body.scrollWidth<=innerWidth,document.querySelector('h3').textContent]})()");
    assert.deepEqual(check,[clips,true,true,'甲']);
    await run("document.querySelector('article button').click();void 0");
    await new Promise(r=>setTimeout(r,320));
    assert(await run("document.querySelector('audio').currentTime>0"));
    await run("var firstClip=document.querySelector('audio');firstClip.currentTime=firstClip.duration-0.1;void 0");
    await new Promise(r=>setTimeout(r,550));
    assert(await run("document.querySelectorAll('audio')[1].currentTime>0"),'continuous playback');
    assert(await run("document.querySelector('select').value='4';document.querySelector('select').onchange();document.querySelector('#reveal').click(); document.querySelector('h3').textContent.includes(' · ') && document.querySelector('select').value==='4'"));
  }
  await run('seen.clear();show(0)');
  w.setContentSize(1020,890);
  await new Promise(r=>setTimeout(r,200));
  require('node:fs').writeFileSync(path.join(dir,'layout.png'),(await w.webContents.capturePage()).toPNG());
  console.log('PASS five groups, '+(clips*5)+' decodable clips, muted playback, version reveal, scoring and two widths');
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
setTimeout(()=>app.exit(1),45000).unref();

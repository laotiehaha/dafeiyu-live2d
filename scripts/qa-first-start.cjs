'use strict';
// Exercise first run and the damaged-config startup branch in a disposable app.
const path=require('node:path'),fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(root,'test','.tmp-companionship-start-'));
try {
  for(const name of ['src','assets'])fs.cpSync(path.join(root,name),path.join(dir,name),{recursive:true});
  const exe=process.env.PET_QA_ELECTRON||require('electron');
  const entry=path.join(dir,'qa.cjs');
  const pkg=require('../package.json');
  // Exercise the distributed entry points with an isolated app and the actual runtime.
  // The shim avoids copying an executable (the new file may inherit a different integrity label).
  if(process.platform==='win32'){
    fs.mkdirSync(path.join(dir,'scripts'));
    fs.mkdirSync(path.join(dir,'node_modules/electron'),{recursive:true});
    for(const file of ['start-pet.cmd','scripts/start-pet.cjs'])fs.copyFileSync(path.join(root,file),path.join(dir,file));
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({...pkg,main:'qa.cjs'}));
    fs.writeFileSync(path.join(dir,'node_modules/electron/index.js'),'module.exports='+JSON.stringify(exe));
  }
  fs.writeFileSync(entry,`
    const {app,BrowserWindow,dialog,globalShortcut}=require('electron');
    globalShortcut.register=()=>false;
    const http=require('node:http'),listen=http.Server.prototype.listen;
    http.Server.prototype.listen=function(port,...args){return listen.call(this,0,...args)};
    const recovery=process.argv.includes('--recover');
    if(process.platform==='win32' && process.argv.includes('--first') && !process.argv.includes('--manager'))app.exit(6);
    const done=()=>require('node:fs').writeFileSync(__dirname+'/success',process.argv.at(-1));
    dialog.showErrorBox=()=>app.exit(2);
    dialog.showMessageBoxSync=opts=>{if(!recovery||!opts.buttons.includes('恢复上一版'))app.exit(3);return 1};
    app.relaunch=()=>{if(recovery)done()};
    app.on('browser-window-created',(_,win)=>{
      win.hide();win.show=()=>{};
      win.webContents.on('did-finish-load',async()=>{
        if(recovery||!win.webContents.getURL().includes('panel.html'))return;
        const ok=await win.webContents.executeJavaScript("!!document.querySelector('.page-choice:checked') && !!document.querySelector('#petPage')");
        if(!ok)return app.exit(4);
        done();
        app.quit();
      });
    });
    setTimeout(()=>app.exit(5),15000);
    require('./src/main');
  `);
  const config=path.join(dir,'data','config.json');
  for(const mode of ['--first','--recover','--again']){
    if(mode==='--recover')fs.writeFileSync(config,'{');
    const options={cwd:dir,windowsHide:true,timeout:28000,encoding:'utf8',input:'\n'};
    const cmd=mode==='--first'?'start-pet.cmd --manager --first':'npm.cmd start -- '+mode;
    const result=process.platform==='win32'
      ? spawnSync(process.env.ComSpec||'cmd.exe',['/d','/s','/c',cmd],{...options,windowsVerbatimArguments:true})
      : spawnSync(exe,[entry,mode],options);
    if(result.status!==0)throw Error(mode+' exited '+result.status+' '+(result.error?.code||result.stderr.slice(-500)));
    // The detached launcher may return before a cold Electron window finishes loading.
    const deadline=Date.now()+18000;
    while(mode==='--first'&&!fs.existsSync(path.join(dir,'success'))&&Date.now()<deadline)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,70);
    if(fs.readFileSync(path.join(dir,'success'),'utf8')!==mode)throw Error('Missing startup confirmation: '+mode);
    if(JSON.parse(fs.readFileSync(config,'utf8')).jingyuRepo!=='')throw Error('unexpected configuration');
    console.log('PASS '+mode+' ('+(process.platform==='win32'?cmd:'direct')+')');
  }
}finally{
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
}

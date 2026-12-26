'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const {launch, fileLabel, processLabel, explain, probe, watch} = require('../scripts/start-pet.cjs');

test('launcher recognises inherited labels and keeps the directory distinct from the binary', () => {
  assert.equal(fileLabel('Mandatory Label\\Low Mandatory Level:(I)(NW)'), 'low');
  assert.equal(fileLabel('强制标签\\低强制级别:(I)(OI)(CI)(NW)'), 'low');
  assert.equal(fileLabel('S-1-16-4096:(NW)'), 'low');
  assert.equal(fileLabel('Mandatory Label\\Medium Mandatory Level:(NW)'), 'other');
  assert.equal(fileLabel('BUILTIN\\Users:(I)(RX)'), 'other');
  assert.equal(fileLabel(''), 'unknown');
  assert.equal(processLabel('"Mandatory Label","Label","S-1-16-4096",""'), 'low');
  assert.equal(processLabel('"label","S-1-16-8192"'), 'other');
  assert.equal(processLabel(''), 'unknown');
});
test('native exit codes are normalized and never attributed without matching evidence', () => {
  for(const status of [2147483651, -2147483645]) {
    const error = {status};
    assert.match(explain(error, {file:'low',parent:'other'}), /0x80000003.*\n.*electron\.exe.*低完整性/);
    assert.match(explain(error, {file:'other',parent:'low'}), /启动进程.*低完整性/);
    assert.match(explain(error, {file:'low',parent:'low'}), /electron\.exe.*低完整性.*\n.*启动进程.*低完整性/);
    assert.match(explain(error, {file:'other',parent:'other'}), /无法确认/);
    assert.doesNotMatch(explain(error, {}), /检测到/);
  }
  assert.match(explain({status:1}, {file:'low'}), /0x00000001/);
  assert.doesNotMatch(explain({status:1}, {file:'low'}), /0x80000003|低完整性/);
  assert.match(explain({error:{code:'ETIMEDOUT'}}), /超时/);
  assert.match(explain({error:{code:'ENOENT'}}), /ENOENT/);
  assert.match(explain({signal:'SIGTERM'}), /SIGTERM/);
});
test('check requires real Electron version output, detects a silent or Node-only exit', () => {
  const run = result => probe('electron.exe', '45.2.1', (exe,args,options) => {
    assert.equal(exe,'electron.exe');
    assert.deepEqual(args,['--version']);
    assert.ok(options.timeout>0);
    return result;
  });
  assert.equal(run({status:0,stdout:'v45.2.1\r\n'}).ok,true);
  for(const stdout of ['', 'v24.12.0','v45.2.10'])assert.equal(run({status:0,stdout}).ok,false);
  assert.equal(run({status:2147483651,stdout:'v45.2.1'}).ok,false);
});
test('CMD and npm both route through the launcher, numeric errors and manager arguments survive', async () => {
  const root=path.resolve(__dirname,'..');
  const pkg=require('../package.json');
  assert.equal(pkg.scripts.start,'node scripts/start-pet.cjs');
  assert.match(fs.readFileSync(path.join(root,'start-pet.cmd'),'utf8'),/start-pet\.cjs" --detach %\*/);
  const {EventEmitter}=require('node:events');
  for(const detached of [true,false]){
    const child=new EventEmitter();
    const done=launch('test.exe',['--manager'],detached,(exe,args,options)=>{
      assert.equal(exe,'test.exe');
      assert.deepEqual(args,['.','--manager']);
      assert.equal(options.cwd,root);
      assert.equal(options.detached,detached);
      return child;
    });
    child.emit('exit',2147483651,null);
    assert.equal((await done).status,2147483651);
  }
  const child=new EventEmitter();
  let released=false;
  child.unref=()=>{released=true};
  const result=await watch(child,true,10);
  assert.equal(result.ok,true);
  assert.equal(released,true);
});
test('missing local installation has a direct remedy and never borrows a parent node_modules', t=>{
  const root=fs.mkdtempSync(path.join(__dirname,'.tmp-companionship-launch-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'scripts'));
  fs.copyFileSync(path.resolve(__dirname,'../scripts/start-pet.cjs'),path.join(root,'scripts/start-pet.cjs'));
  fs.copyFileSync(path.resolve(__dirname,'../package.json'),path.join(root,'package.json'));
  const result=spawnSync(process.execPath,['scripts/start-pet.cjs','--check'],{cwd:root,windowsHide:true,encoding:'utf8',timeout:7000});
  assert.equal(result.status,1);
  assert.match(result.stderr,/npm\.cmd ci/);
  assert.equal(fs.existsSync(path.join(root,'data')),false);
});

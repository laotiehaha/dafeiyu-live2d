'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
test('QA entrypoints do not patch main or the Electron fixture by source text',()=>{
  for(const name of ['speech','round4','companionship']){
    const source=fs.readFileSync(path.join(root,'scripts/qa-'+name+'.cjs'),'utf8');
    assert.doesNotMatch(source,/replaceOnce\(|\.replace\(|appendFileSync\(|async function synthesizeSpeech/,name);
    assert.match(source,/prepareFixture\(/,name);
  }
});
test('startup options can only be supplied by the host once',()=>{
  const startup=require('../src/startup-options');
  const clock=()=>123;
  startup.configure({lifeClock:clock});
  assert.throws(()=>startup.configure({}));
  assert.equal(startup.consume().lifeClock(),123);
  assert.throws(()=>startup.consume());
  assert.throws(()=>startup.configure({}));
});
test('a silent early exit cannot pass QA',t=>{
  const {verifyFixture}=require('../scripts/lib/qa-fixture.cjs');
  const dir=fs.mkdtempSync(path.join(__dirname,'.tmp-companionship-status-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'scenario.json'),'{"scenario":"offline"}');
  assert.throws(()=>verifyFixture(dir,{status:0}));
  fs.writeFileSync(path.join(dir,'result.log'),'QA COMPLETE offline\n');
  assert.throws(()=>verifyFixture(dir,{status:0}));
  fs.writeFileSync(path.join(dir,'result.log'),'PASS offline\nQA COMPLETE offline\n');
  assert.equal(verifyFixture(dir,{status:0}),true);
  assert.equal(verifyFixture(dir,{status:1}),false);
});
test('live speech stays opt-in',()=>{
  const result=spawnSync(process.execPath,['scripts/qa-speech.cjs'],{cwd:root,encoding:'utf8',timeout:4000});
  assert.equal(result.status,2);
  assert.match(result.stderr,/--live/);
});
test('public defaults contain no personal voice endpoint and gate cloud requests',async()=>{
  const speech=require('../src/dashscope');
  assert.equal(speech.DEFAULT_HOST,'');
  for(const host of ['example.cn-beijing.maas.aliyuncs.com','example.ap-southeast-1.maas.aliyuncs.com','dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com']){
    assert.equal(speech.validHost(host),true);
  }
  for(const host of ['',null,'localhost','https://dashscope.aliyuncs.com','dashscope.aliyuncs.com/path','dashscope.aliyuncs.com.example.invalid']){
    assert.equal(speech.validHost(host),false);
    await assert.rejects(speech.synthesize({host,text:'测试'}),/域名/);
  }
});
test('local desktop listeners accept direct clients but reject cross-site browser requests',()=>{
  const accepts=require('../src/local-request');
  const check=(headers={})=>accepts({socket:{localPort:61943},headers:{host:'127.0.0.1:61943',...headers}});
  assert.equal(check(),true);
  assert.equal(check({host:'localhost:61943',origin:'http://localhost:61943','sec-fetch-site':'same-origin'}),true);
  for(const headers of [{host:'example.invalid:61943'},{origin:'null'},{origin:'http://127.0.0.1:41943'},{'sec-fetch-site':'cross-site'}])assert.equal(check(headers),false);
});
test('stage patch comments alone do not establish readiness',()=>{
  const {checks,inspect}=require('../src/stage-patch');
  for(const file of Object.keys(checks)){
    const tags=checks[file].map(([key])=>'whale-pet-patch:'+key).join(' ');
    assert.ok(inspect(file,tags).every(check=>check.marked&&!check.present));
  }
});
test('published package and install lock agree',()=>{
  const pkg=require('../package.json'),lock=require('../package-lock.json');
  assert.equal(pkg.version,lock.version);
  assert.equal(pkg.version,lock.packages[''].version);
  assert.equal(pkg.devDependencies.electron,lock.packages['node_modules/electron'].version);
});

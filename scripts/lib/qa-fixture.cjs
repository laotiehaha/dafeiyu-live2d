'use strict';
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname,'../..');

function prepareFixture(dir, scenario='companion') {
  if (path.dirname(dir)!==path.join(root,'test') || !path.basename(dir).startsWith('.tmp-companionship-'))
    throw Error('Expected isolated QA directory');
  const copy = (from,to) => fs.copyFileSync(path.join(root,'test',from),path.join(dir,to));
  copy('companion-electron.cjs','qa.cjs');
  copy('fixture-host.cjs','fixture-host.cjs');
  if (scenario==='round4') copy('round4-live-hook.cjs','round4-live-hook.cjs');
  if (scenario==='offline') copy('speech-offline.cjs','speech-offline.cjs');
  fs.writeFileSync(path.join(dir,'scenario.json'),JSON.stringify({scenario}),{flag:'wx'});
}

function verifyFixture(dir,result) {
  if (result.status!==0) return false;
  const log=path.join(dir,'result.log');
  const {scenario}=JSON.parse(fs.readFileSync(path.join(dir,'scenario.json'),'utf8'));
  if (fs.existsSync(log)) {
    const lines=fs.readFileSync(log,'utf8').trimEnd().split(/\r?\n/);
    const probe=scenario!=='companion';
    if(lines.at(-1)==='QA COMPLETE '+scenario && (!probe || lines.includes('PASS '+scenario)))return true;
  }
  throw Error('Electron exited without completing the selected scenario');
}
module.exports={prepareFixture,verifyFixture};

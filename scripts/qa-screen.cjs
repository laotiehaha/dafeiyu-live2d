'use strict';

const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..'), testRoot = path.join(root, 'test');
const scratch = fs.mkdtempSync(path.join(testRoot, '.tmp-screen-'));
const live = process.argv.includes('--live');
const display = process.argv.includes('--display');
const compare = process.argv.includes('--compare');
const scene = process.argv.includes('--scene');
try {
  if (display && live) throw Error('Display fixture runs locally only');
  if ((compare || scene) && !live) throw Error('Comparison and scene probes require --live');
  if (live) {
    fs.mkdirSync(path.join(scratch, 'data'));
    const { os_crypt } = JSON.parse(fs.readFileSync(path.join(root, 'data/Local State'), 'utf8'));
    fs.writeFileSync(path.join(scratch, 'data/Local State'), JSON.stringify({ os_crypt }));
  }
  const env = { ...process.env, PET_SCREEN_QA: scratch, PET_SCREEN_LIVE: live ? '1' : '0', PET_SCREEN_DISPLAY: display ? '1' : '0',
    PET_SCREEN_COMPARE: compare ? '1' : '0', PET_SCREEN_SCENE: scene ? '1' : '0' };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [path.join(testRoot, 'screen-live.cjs')], {
    env, windowsHide: true, encoding: 'utf8', timeout: 65000,
  });
  const output = path.join(scratch, 'result.json');
  if (fs.existsSync(output)) {
    const report = JSON.parse(fs.readFileSync(output, 'utf8'));
    const name = scene ? 'SCREEN-SCENE-QA-RESULT.json' : compare ? 'SCREEN-COMPARE-QA-RESULT.json' : display ? 'SCREEN-DISPLAY-QA-RESULT.json'
      : live ? 'SCREEN-LIVE-RESULT.json' : 'SCREEN-CAPTURE-RESULT.json';
    fs.writeFileSync(path.join(root, 'docs', name), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  }
  if (result.status !== 0) process.stderr.write((result.stderr || result.error?.message || '').slice(-1000));
  process.exitCode = result.status === 0 ? 0 : 1;
} finally {
  if (path.dirname(scratch) === testRoot && path.basename(scratch).startsWith('.tmp-screen-')) fs.rmSync(scratch, { recursive: true });
}

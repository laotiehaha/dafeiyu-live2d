'use strict';
const {prepareFixture,verifyFixture}=require('./lib/qa-fixture.cjs');

// W12: explicit live calls, a cloned app/stage, muted HTML audio. No real chat
// history, microphone, settings changes, model reload or duplicate GPU model.
const fs = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
if (!process.argv.includes('--live')) {
  process.stderr.write('Use --live to authorize bounded configured-provider diagnostic calls. See the W12 report.\n');
  process.exit(2);
}
const root = path.resolve(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'data/config.json'), 'utf8'));
const stage = path.resolve(cfg.jingyuRepo);
const protectedFiles = [path.join(root, 'data/config.json'), path.join(stage, '.local/presets.json')];
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = protectedFiles.map(digest);
const p4 = process.argv.includes('--p4');
const reportName = p4 ? 'COMPANIONSHIP-P4-LATENCY-RESULT.json' : 'COMPANIONSHIP-W12-SPEECH-RESULT.json';
const scratch = fs.mkdtempSync(path.join(root, 'test/.tmp-companionship-speech-'));
const copy = (a, b) => fs.cpSync(a, b, { recursive: true });
let result;
try {
  // Electron's Windows safeStorage key lives in Local State. Use only its
  // encrypted OS key in the temporary profile, never the real browser profile.
  fs.mkdirSync(path.join(scratch, 'data'), { recursive: true });
  const localState = JSON.parse(fs.readFileSync(path.join(root, 'data/Local State'), 'utf8'));
  fs.writeFileSync(path.join(scratch, 'data/Local State'), JSON.stringify({ os_crypt: localState.os_crypt }));
  if (process.argv.includes('--continue')) {
    const previous = JSON.parse(fs.readFileSync(path.join(root, 'docs', reportName), 'utf8'));
    if (!previous.productionUnchanged || previous.sourcePresetsSha256 !== before[1] || (p4 ? !previous.baseline?.length : previous.baseline?.length !== 3)) throw Error('No compatible protected baseline to continue');
    if (previous.sourceConfigSha256 && previous.sourceConfigSha256 !== before[0]) throw Error('Configuration changed since baseline');
    copy(path.join(root, 'docs', reportName), path.join(scratch, 'initial-results.json'));
  }
  for (const dir of ['src', 'assets']) copy(path.join(root, dir), path.join(scratch, dir));
  fs.mkdirSync(path.join(scratch, 'stage/.local'), { recursive: true });
  for (const name of fs.readdirSync(stage)) if (/\.py$|^core-inventory\.json$/.test(name)) copy(path.join(stage, name), path.join(scratch, 'stage', name));
  for (const dir of ['web', 'performances']) copy(path.join(stage, dir), path.join(scratch, 'stage', dir));
  copy(protectedFiles[1], path.join(scratch, 'stage/.local/presets.json'));
  copy(path.join(root, 'test/speech-latency-electron.cjs'), path.join(scratch, 'speech.cjs'));
  fs.mkdirSync(path.join(scratch, 'scripts/lib'), { recursive: true });
  copy(path.join(root, 'scripts/lib/speech-probe.cjs'), path.join(scratch, 'scripts/lib/speech-probe.cjs'));
  prepareFixture(scratch,'speech');
  const env = { ...process.env, PET_QA_SOURCE: root, PET_QA_MODEL: cfg.modelDir, PET_QA_PYTHON: cfg.pythonPath || 'python', PET_QA_SPEECH_P4: p4 ? '1' : '0', PET_QA_TAIL_CHECK: process.argv.includes('--tail-check') ? '1' : '0' };
  delete env.ELECTRON_RUN_AS_NODE;
  result = spawnSync(require('electron'), [path.join(scratch, 'qa.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 500000 });
  verifyFixture(scratch,result);
  const log = path.join(scratch, 'result.log');
  if (fs.existsSync(log)) process.stdout.write(fs.readFileSync(log, 'utf8'));
  const unchanged = protectedFiles.every((file, i) => digest(file) === before[i]);
  const reportPath = path.join(scratch, 'speech-results.json');
  if (fs.existsSync(reportPath)) {
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    report.productionUnchanged = unchanged;
    report.sourceConfigSha256 = before[0];
    report.sourcePresetsSha256 = before[1];
    report.passed = result.status === 0 && unchanged;
    fs.writeFileSync(path.join(root, 'docs', reportName), JSON.stringify(report, null, 2) + '\n');
  }
  if (!unchanged) throw Error('Production configuration or presets changed during diagnostic');
  if (result.status !== 0) process.stderr.write((result.stderr || result.error?.message || '').slice(-1500));
  process.exitCode = result.status === 0 ? 0 : 1;
} finally {
  // Retain diagnostic logs on failure, but never retain the copied encryption
  // state, even with --keep. The child has exited before this cleanup.
  const encryptedState = path.join(scratch, 'data/Local State');
  if (path.dirname(scratch) === path.join(root, 'test') && path.basename(scratch).startsWith('.tmp-companionship-speech-') && fs.existsSync(encryptedState)) fs.unlinkSync(encryptedState);
  if (result?.status === 0 && !process.argv.includes('--keep') && path.dirname(scratch) === path.join(root, 'test') && path.basename(scratch).startsWith('.tmp-companionship-speech-')) fs.rmSync(scratch, { recursive: true });
  else process.stdout.write('QA artifacts: ' + scratch + '\n');
}

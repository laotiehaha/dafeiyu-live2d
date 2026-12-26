'use strict';
// One read-only public-event lookup. Never opens production schedule/history DBs.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
if (!process.argv.includes('--live')) { process.stderr.write('Use --live for one configured DeepSeek search + bounded extraction. No reminder will be saved.\n'); process.exit(2); }
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(root, 'test/.tmp-event-reminder-'));
let result;
try {
  fs.mkdirSync(path.join(scratch, 'data'));
  const state = JSON.parse(fs.readFileSync(path.join(root, 'data/Local State'), 'utf8'));
  fs.writeFileSync(path.join(scratch, 'data/Local State'), JSON.stringify({ os_crypt: state.os_crypt }));
  fs.copyFileSync(path.join(root, 'test/event-reminder-live.cjs'), path.join(scratch, 'run.cjs'));
  const env = { ...process.env, PET_QA_SOURCE: root }; delete env.ELECTRON_RUN_AS_NODE;
  result = spawnSync(require('electron'), [path.join(scratch, 'run.cjs')], { windowsHide: true, env, encoding: 'utf8', timeout: 90000 });
  const output = path.join(scratch, 'result.json');
  if (fs.existsSync(output)) {
    const report = JSON.parse(fs.readFileSync(output, 'utf8'));
    fs.writeFileSync(path.join(root, 'docs/EVENT-REMINDER-LIVE-RESULT.json'), JSON.stringify(report, null, 2) + '\n');
    process.stdout.write(JSON.stringify({ passed: report.passed, resolved: !!report.value, event: report.value?.eventName, calls: report.calls, createdReminders: 0 }) + '\n');
  }
  if (result.status !== 0) process.stderr.write((result.stderr || result.error?.message || '').slice(-1200));
  process.exitCode = result.status === 0 ? 0 : 1;
} finally {
  const encryptedState = path.join(scratch, 'data/Local State');
  if (fs.existsSync(encryptedState)) fs.unlinkSync(encryptedState);
  if (path.dirname(scratch) === path.join(root, 'test') && path.basename(scratch).startsWith('.tmp-event-reminder-')) fs.rmSync(scratch, { recursive: true });
}

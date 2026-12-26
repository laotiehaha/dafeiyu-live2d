'use strict';
const { existsSync } = require('node:fs');

// SQLite creates a consistent snapshot, including committed WAL pages. Never
// overwrite a previous backup or copy the live database with filesystem APIs.
function backupBeforeEvents(db, filename, existed) {
  if (!existed || filename === ':memory:') return null;
  const has = name => db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table', name);
  if (has('memory_events') && has('memory_meta') && db.prepare("SELECT 1 FROM memory_meta WHERE key='context_v4'").get()) return null;
  const base = filename + (has('memory_events') ? '.pre-round4-v1' : '.pre-events-v1');
  let target = base + '.sqlite', suffix = 0;
  while (existsSync(target)) target = base + '-' + (++suffix) + '.sqlite';
  db.prepare('VACUUM INTO ?').run(target);
  return target;
}
module.exports = { backupBeforeEvents };

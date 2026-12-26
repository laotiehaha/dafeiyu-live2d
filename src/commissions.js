'use strict';

const { randomUUID } = require('node:crypto');

const REPORT_WINDOW = 15 * 60_000;
const FOCUS_DEFAULT = 25;
const FOCUS_MAX = 180;
const STATES = {
  confirm: ['pending', 'following'], pause: ['following', 'paused'], resume: ['paused', 'following'],
  complete: ['following paused', 'completed'], cancel: ['pending following paused', 'cancelled'],
  reschedule: ['following paused'], dismiss: ['completed'],
};
const finiteTime = value => Number.isSafeInteger(value) && value >= 0;
const key = value => typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value);
const turnKey = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : key(value) ? value : null;

function openCommissions(file, { now = Date.now } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;');
    transaction(() => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version > 3) throw Error('Unsupported commission schema');
      if (version === 0) db.exec(`
        CREATE TABLE commissions (
          id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
          session_id TEXT, turn_key TEXT, start_after INTEGER, last_seq INTEGER NOT NULL DEFAULT -1,
          state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, reason TEXT, result TEXT, allow_voice INTEGER NOT NULL,
          follow_at INTEGER, deadline_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE INDEX commissions_due ON commissions(state, follow_at);
        CREATE INDEX commissions_deadline ON commissions(state, deadline_at);
        CREATE TABLE commission_receipts (
          id INTEGER PRIMARY KEY, commission_id TEXT NOT NULL REFERENCES commissions(id),
          revision INTEGER NOT NULL, event_key TEXT NOT NULL, text TEXT NOT NULL, expires_at INTEGER NOT NULL,
          delivery TEXT NOT NULL DEFAULT 'waiting', reason TEXT, updated_at INTEGER NOT NULL,
          UNIQUE (commission_id, revision, event_key)
        );
        CREATE INDEX commission_receipts_delivery ON commission_receipts(delivery, id);
        PRAGMA user_version = 1;
      `);
      if (version < 2) db.exec(`
        ALTER TABLE commission_receipts ADD COLUMN queued_at INTEGER;
        UPDATE commission_receipts SET queued_at=updated_at WHERE delivery='waiting';
        CREATE INDEX commissions_session ON commissions(kind,state,session_id);
        PRAGMA user_version = 2;
      `);
      if (version < 3) db.exec(`
        CREATE UNIQUE INDEX one_running_focus ON commissions(kind) WHERE kind='focus' AND state='following';
        PRAGMA user_version = 3;
      `);
      // A previous process might have rendered between its claim and its durable acknowledgment.
      db.prepare("UPDATE commission_receipts SET delivery='uncertain', reason='restart', updated_at=? WHERE delivery='claimed'").run(now());
    });
  } catch (error) { db.close(); throw error; }

  const get = db.prepare('SELECT * FROM commissions WHERE id=?');
  const receipt = db.prepare('SELECT * FROM commission_receipts WHERE id=?');
  const byRequest = db.prepare('SELECT * FROM commissions WHERE request_key=?');
  const activeCount = db.prepare("SELECT count(*) AS count FROM commissions WHERE kind<>'focus' AND state IN ('pending','following','paused')");
  const changes = db.prepare('SELECT total_changes() AS count');
  const create = db.prepare(`INSERT INTO commissions(id,request_key,kind,target,session_id,turn_key,start_after,last_seq,state,allow_voice,follow_at,deadline_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?,?)`);
  const list = db.prepare(`SELECT c.rowid AS number, c.*,
    r.delivery AS delivery, r.revision AS delivery_revision, r.reason AS delivery_reason, r.expires_at AS report_expires_at, r.queued_at AS queued_at,
    r.updated_at AS delivery_at
    FROM commissions c LEFT JOIN commission_receipts r ON r.id=(SELECT MAX(id) FROM commission_receipts WHERE commission_id=c.id)
    WHERE c.kind<>'focus'
    ORDER BY CASE c.state WHEN 'following' THEN 0 WHEN 'paused' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END,c.updated_at DESC,c.rowid DESC
    LIMIT 100`);
  const scopes = db.prepare("SELECT id,revision,session_id,turn_key,start_after,last_seq,updated_at FROM commissions WHERE kind='dsh' AND state='following' ORDER BY rowid");
  const enqueue = db.prepare(`INSERT OR IGNORE INTO commission_receipts(commission_id,revision,event_key,text,expires_at,updated_at,queued_at)
    VALUES(?,?,?,?,?,?,?)`);
  const invalidate = db.prepare("UPDATE commission_receipts SET delivery='skipped',reason=?,updated_at=? WHERE commission_id=? AND delivery IN ('waiting','claimed')");
  const update = db.prepare(`UPDATE commissions SET state=?, revision=revision+1, reason=?, follow_at=?, updated_at=? WHERE id=?`);
  const expire = db.prepare(`UPDATE commissions SET state='expired',revision=revision+1,reason='deadline',updated_at=?
    WHERE kind<>'focus' AND state IN ('pending','following','paused') AND deadline_at<=? RETURNING id`);
  const expireReceipts = db.prepare(`UPDATE commission_receipts SET delivery='skipped',reason='expired',updated_at=?
    WHERE delivery IN ('waiting','claimed') AND expires_at<=?`);
  const firstWaiting = db.prepare(`SELECT r.id, c.kind, c.allow_voice FROM commission_receipts r JOIN commissions c ON c.id=r.commission_id
    WHERE r.delivery='waiting' AND c.revision=r.revision AND c.state IN ('following','completed') AND (c.kind='focus' OR ?=1)
    ORDER BY c.kind='focus' DESC,r.id LIMIT 1`);
  const playable = db.prepare(`SELECT 1 FROM commission_receipts r JOIN commissions c ON c.id=r.commission_id
    WHERE r.id=? AND c.revision=r.revision AND c.state IN ('following','completed')
      AND (r.delivery='displayed' OR (r.delivery='claimed' AND r.expires_at>?))`);
  const finish = db.prepare(`UPDATE commission_receipts SET delivery=?,reason=?,updated_at=? WHERE id=? AND delivery='claimed'`);
  const dueUnrecorded = db.prepare(`SELECT * FROM commissions c WHERE c.kind='followup' AND c.state='following' AND c.follow_at<=?
    AND NOT EXISTS (SELECT 1 FROM commission_receipts r WHERE r.commission_id=c.id AND r.event_key='followup:' || c.follow_at)
    ORDER BY c.follow_at,c.id LIMIT 32`);
  const focusLatest = db.prepare("SELECT * FROM commissions WHERE kind='focus' ORDER BY rowid DESC LIMIT 1");
  const focusActive = db.prepare("SELECT * FROM commissions WHERE kind='focus' AND state='following' AND deadline_at>?");
  const dueFocus = db.prepare(`UPDATE commissions SET state='completed',result='timer',updated_at=?
    WHERE kind='focus' AND state='following' AND deadline_at<=? RETURNING id,revision,deadline_at`);
  const startFocus = db.prepare(`INSERT INTO commissions(id,request_key,kind,target,state,allow_voice,deadline_at,created_at,updated_at)
    VALUES(?,?,'focus','专注','following',1,?,?,?)`);
  const extendFocus = db.prepare("UPDATE commissions SET deadline_at=?,revision=revision+1,updated_at=? WHERE id=?");
  const stopFocus = db.prepare("UPDATE commissions SET state='completed',result='early',revision=revision+1,updated_at=? WHERE id=?");
  function tick(at) {
    for (const row of dueFocus.all(at, at)) {
      enqueue.run(row.id, row.revision, 'focus:end', '主人，专注时间到啦。先松口气，要再来一轮吗？', row.deadline_at + REPORT_WINDOW, at, at);
    }
    for (const row of expire.all(at, at)) invalidate.run('deadline', at, row.id);
    for (const row of dueUnrecorded.all(at)) {
      const expires = Math.min(row.follow_at + REPORT_WINDOW, row.deadline_at ?? Infinity);
      enqueue.run(row.id, row.revision, `followup:${row.follow_at}`, `主人，${row.target}这件事现在进展怎么样啦？`, expires, at, at);
    }
    expireReceipts.run(at, at);
  }
  return {
    create({ requestKey, kind, target, allowVoice = false, followAt = null, deadlineAt = null, sessionId = null, turn = null, startAfter = null, boundSeq = -1 }) {
      if (!key(requestKey) || !['followup', 'dsh'].includes(kind) || typeof target !== 'string' || !target.trim() || [...target].length > 120 ||
          typeof allowVoice !== 'boolean' || (deadlineAt !== null && !finiteTime(deadlineAt)) || (boundSeq !== -1 && !finiteTime(boundSeq))) throw Error('Invalid commission');
      if (kind === 'followup' ? (!finiteTime(followAt) || (deadlineAt !== null && followAt >= deadlineAt) ||
          sessionId !== null || turn !== null || startAfter !== null) : (followAt !== null || !finiteTime(deadlineAt) || !key(sessionId) ||
          (turn !== null ? (!turnKey(turn) || startAfter !== null) : startAfter !== -1 && !finiteTime(startAfter)))) throw Error('Invalid commission scope');
      return transaction(() => {
        const previous = byRequest.get(requestKey);
        if (previous) return previous;
        const id = randomUUID(), at = now();
        tick(at);
        if (activeCount.get().count >= 24) throw Object.assign(Error('Commission limit'), { code: 'COMMISSION_LIMIT' });
        create.run(id, requestKey, kind, target.trim(), sessionId, turnKey(turn), startAfter, boundSeq, Number(allowVoice), followAt, deadlineAt, at, at);
        return get.get(id);
      });
    },
    get: id => get.get(id),
    list: () => list.all(),
    scopes: () => scopes.all(),
    changes: () => changes.get().count,
    focusActive: () => Boolean(focusActive.get(now())),
    focusContext: () => {
      const row = focusLatest.get(), at = now();
      return Boolean(row && ((row.state === 'following' && row.deadline_at > at) ||
        (row.result === 'timer' && at - row.deadline_at <= REPORT_WINDOW)));
    },
    focusStatus: () => transaction(() => { tick(now()); return focusLatest.get(); }),
    focus(action, minutes = FOCUS_DEFAULT) {
      if (!['start', 'continue', 'extend', 'finish'].includes(action) ||
          !Number.isSafeInteger(minutes) || minutes < 1 || minutes > FOCUS_MAX) throw Error('Invalid focus action');
      return transaction(() => {
        const at = now();
        tick(at);
        const latest = focusLatest.get(), active = latest?.state === 'following';
        if (action === 'finish') {
          if (!latest || (!active && !invalidate.run('complete', at, latest.id).changes)) return { state: 'idle' };
          if (active) stopFocus.run(at, latest.id);
          return { state: 'finished', row: get.get(latest.id) };
        }
        if (action === 'extend') {
          if (!active) return { state: 'idle' };
          const end = latest.deadline_at + minutes * 60_000;
          if (end - at > FOCUS_MAX * 60_000) return { state: 'limit' };
          extendFocus.run(end, at, latest.id);
          return { state: 'extended', row: get.get(latest.id) };
        }
        if (active) return { state: 'running', row: latest };
        if (action === 'continue' && (!latest || latest.result !== 'timer' || at - latest.deadline_at > REPORT_WINDOW)) return { state: 'idle' };
        if (latest) invalidate.run('dismiss', at, latest.id);
        const id = randomUUID();
        startFocus.run(id, 'focus:' + id, at + minutes * 60_000, at, at);
        return { state: 'started', row: get.get(id) };
      });
    },
    receipts: id => db.prepare('SELECT * FROM commission_receipts WHERE commission_id=? ORDER BY id').all(id),
    change(id, revision, action, { followAt } = {}) {
      return transaction(() => {
        const at = now();
        tick(at);
        const row = get.get(id), rule = Object.hasOwn(STATES, action) && STATES[action];
        if (!rule || !row || row.kind === 'focus' || row.revision !== revision || !rule[0].split(' ').includes(row.state)) return null;
        if (action === 'reschedule' && (row.kind !== 'followup' || !finiteTime(followAt) || followAt <= at ||
            (row.deadline_at !== null && followAt >= row.deadline_at))) throw Error('Invalid commission follow-up time');
        if (action === 'dismiss' && !invalidate.run(action, at, id).changes) return null;
        invalidate.run(action, at, id);
        update.run(rule[1] || row.state, action === 'pause' ? 'manual' : null,
          action === 'reschedule' ? followAt : row.follow_at, at, id);
        return get.get(id);
      });
    },
    observe(id, revision, event) {
      // Input here is an adapter-normalized event; raw DSH text never enters this store.
      return transaction(() => {
        const at = now();
        tick(at);
        const row = get.get(id);
        if (!row || row.revision !== revision || row.kind !== 'dsh' || row.state !== 'following' || event?.sessionId !== row.session_id) return null;
        if (event.type === 'source-lost') {
          update.run('paused', 'source-lost', null, at, id);
          invalidate.run('source-lost', at, id);
          return get.get(id);
        }
        const turn = turnKey(event.turn);
        if (!turn || !finiteTime(event.seq) || event.seq <= row.last_seq || !finiteTime(event.at)) return null;
        if (event.type === 'turn/start' && row.turn_key === null && event.seq > row.start_after && event.at >= row.updated_at) {
          db.prepare('UPDATE commissions SET turn_key=?,last_seq=?,updated_at=? WHERE id=?').run(turn, event.seq, at, id);
        } else if (event.type === 'turn/end' && turn === row.turn_key) {
          // An end event alone says the round ended; it does not certify its outcome.
          const result = ['success', 'failed', 'needs-user'].includes(event.result) ? event.result : 'ended';
          db.prepare("UPDATE commissions SET state='completed',last_seq=?,result=?,updated_at=? WHERE id=?").run(event.seq, result, at, id);
          const details = { success: '已完成', failed: '没有完成', 'needs-user': '已经停下，等你决定下一步', ended: '这一轮结束了，结果还没确认' };
          enqueue.run(id, revision, `end:${event.seq}`, `主人，DSH 的「${row.target}」${details[result]}。`, event.at + REPORT_WINDOW, at, at);
          expireReceipts.run(at, at);
        } else return null;
        return get.get(id);
      });
    },
    tick: () => transaction(() => tick(now())),
    claim(eligible = () => true, { includeCommissions = true } = {}) {
      return transaction(() => {
        const at = now();
        tick(at);
        const row = firstWaiting.get(Number(includeCommissions));
        if (!row || !eligible()) return null;
        db.prepare("UPDATE commission_receipts SET delivery='claimed',updated_at=? WHERE id=?").run(at, row.id);
        return { ...receipt.get(row.id), kind: row.kind, allow_voice: row.allow_voice };
      });
    },
    playable: id => Boolean(playable.get(id, now())),
    shown(id) {
      const at = now();
      return db.prepare("UPDATE commission_receipts SET delivery='displayed',updated_at=? WHERE id=? AND delivery='claimed' AND expires_at>?").run(at, id, at).changes === 1;
    },
    skip(id, reason = 'interrupted') { return finish.run('skipped', reason, now(), id).changes === 1; },
    close: () => db.close(),
  };
}

module.exports = { openCommissions, REPORT_WINDOW, FOCUS_DEFAULT, FOCUS_MAX };

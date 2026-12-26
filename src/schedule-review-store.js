'use strict';

const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');

function publicEvent(item) {
  if (item?.repeat !== 'once' || !item.event_json) return null;
  try {
    const event = JSON.parse(item.event_json);
    const url = new URL(event.source?.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        !url.hostname.includes('.') || url.hostname.endsWith('.local') || isIP(url.hostname) ||
        typeof event.eventName !== 'string' || !event.eventName.trim() || !Number.isSafeInteger(event.eventAt) ||
        !Number.isSafeInteger(event.offsetMs) || event.offsetMs < 0 || event.eventAt - event.offsetMs !== item.due_at) return null;
    return { ...event, source: { ...event.source, url: url.href } };
  } catch { return null; }
}

function createScheduleReviews(db, { statement, transaction, get }) {
  db.exec(`CREATE TABLE IF NOT EXISTS reminder_event_reviews (
    reminder_id INTEGER PRIMARY KEY, revision TEXT NOT NULL, expected_at INTEGER NOT NULL,
    review_at INTEGER NOT NULL, claimed_at INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL,
    original_json TEXT NOT NULL, candidate_json TEXT
  )`);
  const rowFor = id => statement('SELECT * FROM reminder_event_reviews WHERE reminder_id=?').get(id);
  const view = row => row ? { state: row.state, revision: row.revision, reviewAt: row.review_at,
    original: JSON.parse(row.original_json), candidate: row.candidate_json ? JSON.parse(row.candidate_json) : null } : null;
  const reviewStatus = id => view(rowFor(id));
  function invalidate(id) {
    statement("UPDATE reminder_event_reviews SET state='invalidated' WHERE reminder_id=? AND state IN ('queued','checking','proposed')").run(id);
  }
  return {
    reviewStatus,
    deliveredProposals() {
      return statement(`SELECT r.id FROM reminders r JOIN reminder_event_reviews v ON v.reminder_id=r.id
        WHERE r.status='delivered' AND v.state='proposed' ORDER BY r.id DESC`).all().map(row => get(row.id));
    },
    invalidate,
    setReview(id, enabled, expectedAt, now = Date.now()) {
      return transaction(() => {
        const item = get(id);
        if (!item) throw Error('这条提醒已不存在');
        if (!enabled) {
          statement("UPDATE reminder_event_reviews SET state='off' WHERE reminder_id=? AND state IN ('queued','checking','proposed')").run(id);
          return reviewStatus(id);
        }
        const source = publicEvent(item);
        if (item.status !== 'pending' || item.updated_at !== expectedAt || !source || item.due_at <= now + 120_000) {
          throw Error('这条提醒需要有可用的公开来源，且距离提醒时间至少两分钟，才能安排复核。');
        }
        const existing = rowFor(id);
        if (existing?.expected_at === expectedAt && ['queued', 'checking', 'proposed'].includes(existing.state)) return view(existing);
        statement(`INSERT INTO reminder_event_reviews(reminder_id,revision,expected_at,review_at,state,original_json)
          VALUES(?,?,?,?,'queued',?) ON CONFLICT(reminder_id) DO UPDATE SET revision=excluded.revision,
          expected_at=excluded.expected_at,review_at=excluded.review_at,state='queued',claimed_at=0,
          original_json=excluded.original_json,candidate_json=NULL`)
          .run(id, randomUUID(), expectedAt, Math.max(now + 30_000, item.due_at - 60 * 60_000), JSON.stringify(source));
        return reviewStatus(id);
      });
    },
    claimReview(now = Date.now()) {
      return transaction(() => {
        const expired = statement(`UPDATE reminder_event_reviews AS v SET state='missed' WHERE state IN ('queued','checking')
          AND (state='checking' AND claimed_at<=? OR NOT EXISTS(SELECT 1 FROM reminders r WHERE r.id=v.reminder_id
          AND r.status='pending' AND r.due_at>? AND r.updated_at=v.expected_at))`).run(now - 3 * 60_000, now).changes;
        const row = statement("SELECT * FROM reminder_event_reviews WHERE state='queued' AND review_at<=? ORDER BY review_at,reminder_id LIMIT 1").get(now);
        if (!row) return { expired };
        statement("UPDATE reminder_event_reviews SET state='checking',claimed_at=? WHERE reminder_id=?").run(now, row.reminder_id);
        return { expired, job: { id: row.reminder_id, revision: row.revision, original: JSON.parse(row.original_json) } };
      });
    },
    finishReview(job, status, candidate, now = Date.now()) {
      return transaction(() => {
        const row = rowFor(job.id), item = get(job.id);
        if (!row || row.revision !== job.revision || row.state !== 'checking' ||
            item?.status !== 'pending' || item.updated_at !== row.expected_at || item.due_at <= now) return false;
        statement('UPDATE reminder_event_reviews SET state=?,candidate_json=? WHERE reminder_id=?')
          .run(status, candidate ? JSON.stringify(candidate) : null, job.id);
        return true;
      });
    },
    afterDelivery(item, updatedAt) {
      // A suggestion remains actionable after the original alert. Other edits still invalidate it.
      statement(`UPDATE reminder_event_reviews SET state=CASE WHEN state='proposed' THEN state ELSE 'missed' END,expected_at=?
        WHERE reminder_id=? AND expected_at=? AND state IN ('proposed','queued','checking')`).run(updatedAt, item.id, item.updated_at);
    },
    decideReview(id, revision, accept, now = Date.now()) {
      return transaction(() => {
        const row = rowFor(id), item = get(id);
        if (!row || row.revision !== revision || row.state !== 'proposed' || !item || item.updated_at !== row.expected_at ||
            !['pending', 'delivered'].includes(item.status)) throw Error('这条复核建议已变动，请刷新日程。');
        if (!accept) {
          statement("UPDATE reminder_event_reviews SET state='dismissed' WHERE reminder_id=?").run(id);
          return item;
        }
        const { original, candidate } = view(row);
        if (!Number.isSafeInteger(candidate?.dueAt) || candidate.dueAt <= now || item.lease_until > now ||
            item.status === 'delivered' && item.last_due_at !== original.dueAt) throw Error('新提醒时间已过，或原提醒正在触发，请重新核对。');
        const duplicate = statement("SELECT 1 FROM reminders WHERE id<>? AND status='pending' AND title=? AND due_at=? AND repeat='once'")
          .get(id, item.title, candidate.dueAt);
        if (duplicate) throw Error('已经有相同的新提醒，请在日程页核对。');
        statement("UPDATE reminders SET status='pending',due_at=?,event_json=?,updated_at=?,lease_until=0,last_error='' WHERE id=?")
          .run(candidate.dueAt, JSON.stringify(candidate), Math.max(now, item.updated_at + 1), id);
        statement("UPDATE reminder_event_reviews SET state='accepted' WHERE reminder_id=?").run(id);
        return get(id);
      });
    },
  };
}

module.exports = { publicEvent, createScheduleReviews };

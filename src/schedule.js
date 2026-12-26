'use strict';

const { mkdirSync } = require('node:fs');
const { dirname } = require('node:path');
const { reminderVerbs, plainVerb, hasTimeCue, reminderTitle, isNarratedReminder } = require('./reminder-language');
const { publicEvent, createScheduleReviews } = require('./schedule-review-store');

const numberOf = value => {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  const text = value.replace(/两/g, '二').replace(/〇/g, '零');
  if (text.length === 1 && digits.includes(text)) return digits.indexOf(text);
  const parts = text.split('十');
  if (parts.length !== 2) return NaN;
  const tens = parts[0] ? digits.indexOf(parts[0]) : 1;
  const ones = parts[1] ? digits.indexOf(parts[1]) : 0;
  return tens > 0 && ones >= 0 ? tens * 10 + ones : NaN;
};
const repeatKinds = ['once', 'daily', 'weekdays'];
const weekend = date => date.getDay() === 0 || date.getDay() === 6;
function workdayAtOrAfter(timestamp) {
  const date = new Date(timestamp);
  while (weekend(date)) date.setDate(date.getDate() + 1);
  return +date;
}
function nextOccurrence(reference, after, repeat) {
  const original = new Date(reference), next = new Date(after);
  next.setHours(original.getHours(), original.getMinutes(), original.getSeconds(), original.getMilliseconds());
  if (+next <= after) next.setDate(next.getDate() + 1);
  return repeat === 'weekdays' ? workdayAtOrAfter(+next) : +next;
}
const repeatText = repeat => ({ daily: '每天', weekdays: '工作日' })[repeat] || '';
const amountPattern = '(\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十]{1,3}|半)\\s*(秒|分钟|小时|天)(?:钟)?';
const durationOf = (amount, unit) => (amount === '半' ? 0.5 : /^\d/u.test(amount) ? Number(amount) : numberOf(amount)) *
  { 秒: 1000, 分钟: 60_000, 小时: 3_600_000, 天: 86_400_000 }[unit];

function parseReminderEdit(input) {
  const text = String(input || '').normalize('NFKC').trim().replace(/[。！!？?]+$/u, '');
  if (isNarratedReminder(text) || /^(?:别|不要|不用|不必)/u.test(text)) return null;
  const raw = text.replace(/^(?:请)?(?:帮我|给我|麻烦你)?(?:把|将)?[，,\s]*/u, '').replace(/[吧啦呀]$/u, '');
  const target = '((?:这|那|刚才那)(?:一)?条(?:提醒|日程)?|(?:第)?\\d+号(?:提醒|日程)?|.{1,80}?(?:的)?(?:提醒|日程))';
  const queryOf = value => {
    const text = (value || '').trim();
    if (/^(?:这|那|刚才那)(?:一)?条(?:提醒|日程)?$/u.test(text)) return '';
    return text.replace(/^(?:第)?(\d+)号(?:提醒|日程)?$/u, '$1').replace(/(?:的)?(?:提醒|日程)$/u, '').trim();
  };
  const relative = raw.match(new RegExp('^' + target + '[，,\\s]*(晚|早|推迟|提前|往后|往前)(?:再)?' + amountPattern + '$', 'u'));
  if (relative) {
    const ms = durationOf(relative[3], relative[4]);
    if (!Number.isSafeInteger(ms) || ms < 1000 || ms > 30 * 86_400_000) return { action: 'invalid', message: '改动的间隔须在 1 秒到 30 天之间。' };
    return { action: 'move', query: queryOf(relative[1]), deltaMs: /早|提前|往前/u.test(relative[2]) ? -ms : ms };
  }
  const absolute = raw.match(new RegExp('^' + target + '[，,\\s]*(?:改到|改成|改为|挪到)(.+)$', 'u'));
  if (absolute) return { action: 'move', query: queryOf(absolute[1]), when: absolute[2].trim() };
  const snooze = raw.match(new RegExp('^(?:' + target + '[，,\\s]*)?(?:(?:稍后|晚点)(?:再)?提醒(?:我)?|(?:再过|过)?' +
    amountPattern + '(?:后|以后)?再提醒(?:我)?)$', 'u'));
  if (!snooze) return null;
  const delayMs = snooze[2] ? durationOf(snooze[2], snooze[3]) : 10 * 60_000;
  if (!Number.isSafeInteger(delayMs) || delayMs < 1000 || delayMs > 86_400_000) return { action: 'invalid', message: '稍后提醒的间隔须在 1 秒到 24 小时之间。' };
  return { action: 'snooze', query: queryOf(snooze[1]), delayMs };
}

function formatReminderTime(timestamp, now = Date.now()) {
  const date = new Date(timestamp), today = new Date(now);
  const dateKey = value => [value.getFullYear(), value.getMonth(), value.getDate()].join('-');
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = dateKey(date) === dateKey(today) ? '今天' : dateKey(date) === dateKey(tomorrow) ? '明天' :
    date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日';
  return day + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
}

function parseReminderCommand(input, now = Date.now()) {
  const text = String(input || '').normalize('NFKC').trim();
  if (/^(?:请)?(?:查看|看看|列出)?(?:一下)?(?:我的)?(?:待办日程|日程|提醒|提醒列表)(?:有哪些|列表|有些什么|有啥)?[。!?？]*$/u.test(text) ||
      /^(?:我(?:有|设了))?哪些(?:日程|提醒)[。!?？]*$/u.test(text) ||
      /^(?:我)?有哪些(?:日程|提醒)[。!?？]*$/u.test(text)) return { action: 'list' };
  const cancel = text.match(/^(?:请|帮我)?(?:取消|删除)([\s\S]+?)[。!?？]*$/u);
  if (cancel && /提醒|日程/u.test(cancel[1])) {
    const query = cancel[1].replace(/提醒|日程|第|号|条/g, '').replace(/的$/u, '').trim();
    return query ? { action: 'cancel', query } : { action: 'invalid', message: '要取消哪一条？可以说“取消3号提醒”，或在日程页选择。' };
  }
  const verbs = reminderVerbs(text).filter(match => plainVerb(match[0]) || hasTimeCue(text.slice(0, match.index)));
  if (!verbs.length) {
    if (/^(?:请|帮我|给我|设置|添加|新增).*(?:提醒|日程)/u.test(text)) {
      return { action: 'invalid', message: '主人，告诉我时间和事情吧。比如“明天18:30提醒我点外卖”。' };
    }
    return null;
  }
  const prefix = text.slice(0, verbs[0].index).replace(/明早|明晚|今早|今晚/gu,
    word => ({ 明早: '明天早上', 明晚: '明天晚上', 今早: '今天早上', 今晚: '今天晚上' })[word]);
  if (isNarratedReminder(prefix) || /之前/u.test(prefix)) return null;
  if (/(?:别|不要|不用)/u.test(prefix)) {
    return { action: 'invalid', message: '可以在日程页取消提醒，或说“取消点外卖的提醒”。' };
  }
  if (verbs.length > 1) return { action: 'invalid', message: '主人，这里面有多条提醒，分开告诉我吧，每条带上时间和事情。' };
  if (/提前/u.test(prefix)) {
    return { action: 'invalid', message: '主人，提前量得从一个开始时间算。告诉我是哪件事，或者直接说希望我几点提醒吧。' };
  }
  const title = reminderTitle(text.slice(verbs[0].index + verbs[0][0].length)
    .split(/[，,。](?=送到|这样|到时候|那时候|差不多)/u)[0]);
  if (!title || title.length > 160) return { action: 'invalid', message: '提醒的事情写成1–160个字就好。主人，到点要叫你做什么？' };
  const weekdays = /工作日|(?:每)?周一(?:到|至|[-～~])周五/u;
  const repeat = weekdays.test(prefix) ? 'weekdays' : /每天|每日/u.test(prefix) ? 'daily' : 'once';
  if (repeat === 'once' && /每周|每星期|每个?月|每逢/u.test(prefix)) {
    return { action: 'invalid', message: '目前可设置提醒一次、每天提醒，或周一至周五提醒。' };
  }
  const delay = prefix.match(/(\d+(?:\.\d+)?|[零〇一二两三四五六七八九十]{1,3}|半)\s*(秒|分钟|小时|天)(?:钟)?(?:以后|之后|后)/u) ||
    prefix.match(/过\s*(\d+(?:\.\d+)?|[零〇一二两三四五六七八九十]{1,3}|半)\s*(秒|分钟|小时|天)(?:钟)?/u);
  if (delay) {
    const duration = durationOf(delay[1], delay[2]);
    if (repeat !== 'once' || !Number.isFinite(duration) || duration < 1000 || !Number.isFinite(new Date(now + duration).getTime())) {
      return { action: 'invalid', message: '这个间隔我没确定下来。可以说“十分钟后提醒我喝水”，重复提醒请给具体几点。' };
    }
    return { action: 'create', title, dueAt: Math.floor((now + duration) / 1000) * 1000, repeat };
  }
  const clock = prefix.match(/(凌晨|早上|上午|中午|下午|傍晚|晚上|晚间)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?::(\d{1,2})(?::(\d{1,2}))?|(?:点|时)(半|一刻|三刻|(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})分?)?)/u);
  const datePrefix = prefix.replace(weekdays, '');
  const weekday = datePrefix.match(/(上|本|这|下)?(?:周|星期|礼拜)([一二三四五六日天])/u);
  if (!clock || /周|星期|礼拜|下个月|下月|明年|后年|大后天|月底|月末/u.test(datePrefix.replace(weekday?.[0] || '', ''))) {
    return { action: 'invalid', message: '还差一个明确的时间。可以说“明天18:30提醒我点外卖”，也可以在日程页选日期。' };
  }
  let hour = numberOf(clock[2]);
  const minuteText = clock[5]?.replace(/分$/u, '');
  const minute = clock[3] !== undefined ? Number(clock[3]) : { 半: 30, 一刻: 15, 三刻: 45 }[minuteText] ??
    (minuteText ? numberOf(minuteText) : 0);
  const second = Number(clock[4] || 0);
  if (!Number.isInteger(hour) || hour > 23 || !Number.isInteger(minute) || minute > 59 || second > 59) {
    return { action: 'invalid', message: '这个时间不太对，小时用0–23，分钟和秒用0–59。' };
  }
  const period = clock[1];
  const midnight = /晚上|晚间/u.test(period || '') && hour === 12;
  if (/下午|傍晚|晚上|晚间/u.test(period || '') && hour < 12) hour += 12;
  if (period === '中午' && hour < 11) hour += 12;
  if ((period === '凌晨' && hour === 12) || midnight) hour = 0;
  const date = new Date(now);
  const calendar = prefix.match(/(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})[日号]?/u);
  const dayOffset = /后天/u.test(prefix) ? 2 : /明天/u.test(prefix) ? 1 : 0;
  const explicitDay = Boolean(calendar || weekday) || /今天|明天|后天/u.test(prefix);
  if (calendar) {
    const year = Number(calendar[1] || date.getFullYear()), month = Number(calendar[2]), day = Number(calendar[3]);
    date.setFullYear(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      return { action: 'invalid', message: '这个日期不存在，主人再确认一下年月日。' };
    }
  } else if (weekday) {
    const today = (date.getDay() + 6) % 7;
    const target = '一二三四五六日'.indexOf(weekday[2] === '天' ? '日' : weekday[2]);
    date.setDate(date.getDate() + target - today + (({ 上: -1, 下: 1 })[weekday[1]] || 0) * 7);
  } else {
    date.setDate(date.getDate() + dayOffset);
  }
  date.setHours(hour, minute, second, 0);
  if (midnight) date.setDate(date.getDate() + 1);
  // 没指定上午/下午的“六点半”，取接下来最近的一次六点半或十八点半。
  if (!period && !explicitDay && repeat === 'once' && clock[3] === undefined && hour > 0 && hour < 12) {
    const candidates = [hour, hour + 12].map(h => {
      const next = new Date(now);
      next.setHours(h, minute, second, 0);
      if (next.getTime() <= now) next.setDate(next.getDate() + 1);
      return next.getTime();
    });
    return { action: 'create', title, dueAt: Math.min(...candidates), repeat };
  }
  if (date.getTime() <= now) {
    if (weekday && !weekday[1]) date.setDate(date.getDate() + 7);
    else if (explicitDay && repeat === 'once') return { action: 'invalid', message: '这个时间已经过了。主人，换一个未来的时间吧。' };
    else date.setDate(date.getDate() + 1);
  }
  return { action: 'create', title, dueAt: repeat === 'weekdays' ? workdayAtOrAfter(+date) : +date, repeat };
}

function openSchedule(filename) {
  const { DatabaseSync } = require('node:sqlite');
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, due_at INTEGER NOT NULL,
      repeat TEXT NOT NULL CHECK(repeat IN ('once','daily')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','delivered','cancelled')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, delivered_at INTEGER,
      lease_until INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS reminder_output (
      reminder_id INTEGER PRIMARY KEY REFERENCES reminders(id) ON DELETE CASCADE,
      due INTEGER NOT NULL, triggered INTEGER NOT NULL, notification TEXT NOT NULL, voice TEXT NOT NULL,
      started INTEGER, finished INTEGER
    );
    CREATE INDEX IF NOT EXISTS reminder_due ON reminders(status,due_at);
    CREATE TABLE IF NOT EXISTS event_reminder_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_json TEXT NOT NULL, payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','cancelled')),
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, offered_at INTEGER NOT NULL DEFAULT 0,
      reminder_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS reminder_chat_receipts (
      key TEXT PRIMARY KEY, reminder_id INTEGER NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminder_snoozes (
      parent_id INTEGER NOT NULL, occurrence INTEGER NOT NULL, reminder_id INTEGER NOT NULL,
      PRIMARY KEY(parent_id,occurrence)
    );
  `);
  const statement = sql => db.prepare(sql);
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  transaction(() => {
    const columns = new Set(statement('PRAGMA table_info(reminders)').all().map(column => column.name));
    if (!columns.has('event_json')) db.exec("ALTER TABLE reminders ADD COLUMN event_json TEXT NOT NULL DEFAULT ''");
    if (!columns.has('workdays')) db.exec('ALTER TABLE reminders ADD COLUMN workdays INTEGER NOT NULL DEFAULT 0');
    if (!columns.has('last_due_at')) db.exec('ALTER TABLE reminders ADD COLUMN last_due_at INTEGER');
    db.exec(`DROP INDEX IF EXISTS reminder_unique_pending;
      CREATE UNIQUE INDEX IF NOT EXISTS reminder_unique_pattern ON reminders(title,due_at,repeat,workdays) WHERE status='pending';`);
  });
  const decodeReminder = row => row && { ...row, repeat: row.workdays ? 'weekdays' : row.repeat };
  const get = id => decodeReminder(statement('SELECT * FROM reminders WHERE id=?').get(id));
  const reviews = createScheduleReviews(db, { statement, transaction, get });
  function findRetry(key, now) {
    if (!key) return;
    statement('DELETE FROM reminder_chat_receipts WHERE at<=?').run(now - 60_000);
    const receipt = statement('SELECT reminder_id FROM reminder_chat_receipts WHERE key=?').get(key);
    if (!receipt) return;
    const reminder = get(receipt.reminder_id);
    if (reminder?.status !== 'pending') throw Error('这条提醒已经结束或取消，不会重复设置');
    return reminder;
  }
  function rememberWrite(key, id, now) {
    if (key) statement('INSERT OR IGNORE INTO reminder_chat_receipts(key,reminder_id,at) VALUES(?,?,?)').run(key, id, now);
  }
  const pending = () => statement("SELECT * FROM reminders WHERE status='pending' ORDER BY due_at,id").all().map(decodeReminder);
  function match(rows, query, fallback) {
    if (!query && !fallback) throw Error('主人，要改的是哪一条提醒？可以说提醒编号。');
    const matches = query ? /^\d+$/u.test(query) ? rows.filter(item => item.id === Number(query))
      : rows.filter(item => item.title === query || item.title.includes(query)) : rows.filter(item => item.id === fallback);
    if (matches.length !== 1) throw Error(matches.length ? '找到多条提醒，请在日程页选择，或说提醒编号' : '没有找到这条可操作的提醒');
    return matches[0];
  }
  const decodeDraft = row => row ? { ...row, request: JSON.parse(row.request_json), payload: JSON.parse(row.payload_json) } : null;
  return {
    close: () => db.close(),
    output(id) { return statement('SELECT * FROM reminder_output WHERE reminder_id=?').get(id); },
    currentOccurrence(item) {
      return Boolean(statement(`SELECT 1 FROM reminder_output o JOIN reminders r ON r.id=o.reminder_id
        WHERE r.id=? AND o.due=? AND r.status<>'cancelled' AND o.voice<>'interrupted'
        AND NOT EXISTS(SELECT 1 FROM reminder_snoozes s WHERE s.parent_id=r.id AND s.occurrence=o.due)`)
        .get(item.id,item.due_at));
    },
    trigger(item, at=Date.now()) {
      return statement(`INSERT INTO reminder_output(reminder_id,due,triggered,notification,voice)
        SELECT id,?,?,'waiting','waiting' FROM reminders WHERE id=?
        ON CONFLICT(reminder_id) DO UPDATE SET due=excluded.due,triggered=excluded.triggered,
        notification='waiting',voice='waiting',started=NULL,finished=NULL WHERE excluded.due<>reminder_output.due`)
        .run(item.due_at,at,item.id).changes;
    },
    markOutput(item, channel, state, at=Date.now()) {
      if(channel==='notification') return statement("UPDATE reminder_output SET notification=? WHERE reminder_id=? AND due=? AND notification IN ('waiting','unknown')")
        .run(state,item.id,item.due_at).changes;
      if(channel!=='voice') return 0;
      return statement(`UPDATE reminder_output SET voice=?,started=CASE WHEN ?='playing' THEN COALESCE(started,?) ELSE started END,
        finished=CASE WHEN ?='playing' THEN NULL ELSE ? END WHERE reminder_id=? AND due=? AND voice IN ('waiting','playing') AND voice<>?`)
        .run(state,state,at,state,at,item.id,item.due_at,state).changes;
    },
    recoverOutput() {
      db.exec("UPDATE reminder_output SET notification='unknown' WHERE notification='waiting'; UPDATE reminder_output SET voice='unknown' WHERE voice IN ('waiting','playing')");
    },
    get,
    reviewStatus: reviews.reviewStatus,
    deliveredProposals: reviews.deliveredProposals,
    setReview: reviews.setReview,
    claimReview: reviews.claimReview,
    finishReview: reviews.finishReview,
    decideReview: reviews.decideReview,
    reviewSource: item => publicEvent(item)?.source || null,
    eventDraft(id) {
      return decodeDraft(id == null ? statement("SELECT * FROM event_reminder_drafts WHERE status IN ('pending','confirmed') ORDER BY id DESC LIMIT 1").get() :
        statement('SELECT * FROM event_reminder_drafts WHERE id=?').get(id));
    },
    clearEventDraft() { statement("UPDATE event_reminder_drafts SET status='cancelled' WHERE status IN ('pending','confirmed')").run(); },
    cancelPendingEventDraft(id) { statement("UPDATE event_reminder_drafts SET status='cancelled' WHERE id=? AND status='pending'").run(id); },
    saveEventDraft(request, payload, now = Date.now()) {
      if (!payload.unresolved && (!Number.isSafeInteger(payload.dueAt) || payload.dueAt <= now || typeof payload.title !== 'string' || !payload.title.trim() || payload.title.length > 160 || /[\x00-\x08]/u.test(payload.title))) throw new Error('待确认提醒的内容或时间无效');
      return transaction(() => {
        statement("UPDATE event_reminder_drafts SET status='cancelled' WHERE status IN ('pending','confirmed')").run();
        const verifiedAt = Number.isSafeInteger(payload.verifiedAt) && payload.verifiedAt <= now ? payload.verifiedAt : now;
        const lifetime = (request.action === 'local-candidate' ? 2 : 15) * 60_000;
        const id = Number(statement('INSERT INTO event_reminder_drafts(request_json,payload_json,created_at,expires_at) VALUES(?,?,?,?)')
          .run(JSON.stringify(request), JSON.stringify(payload), now, verifiedAt + lifetime).lastInsertRowid);
        // Drafts contain public evidence, but do not need an unbounded history.
        statement('DELETE FROM event_reminder_drafts WHERE id < ?').run(Math.max(0, id - 20));
        return this.eventDraft(id);
      });
    },
    offerEventDraft(id, now = Date.now()) {
      statement("UPDATE event_reminder_drafts SET offered_at=? WHERE id=? AND status='pending' AND expires_at>?").run(now, id, now);
    },
    confirmEventDraft(id, now = Date.now()) {
      return transaction(() => {
        const draft = this.eventDraft(id);
        if (draft?.status === 'confirmed') return get(draft.reminder_id);
        if (!draft || draft.status !== 'pending' || !draft.offered_at || draft.expires_at <= now) throw new Error('这条待确认提醒已失效，请重新查询');
        const value = draft.payload;
        if (!Number.isSafeInteger(value.dueAt) || value.dueAt <= now || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 160 || /[\x00-\x08]/u.test(value.title)) throw new Error('这个提醒时间尚未确定或已经过了，请重新查询');
        let item;
        if (value.replaces) {
          item = get(value.replaces.id);
          if (!item || item.status !== 'pending' || item.updated_at !== value.replaces.expectedAt || item.lease_until > now) throw new Error('原提醒已经变动，请重新核对后再修改');
          const duplicate = statement("SELECT id FROM reminders WHERE status='pending' AND title=? AND due_at=? AND repeat='once' AND id<>?").get(value.title, value.dueAt, item.id);
          if (duplicate) throw new Error('已经有相同的提醒');
          statement("UPDATE reminders SET title=?,due_at=?,repeat='once',event_json=?,updated_at=?,last_error='' WHERE id=?")
            .run(value.title, value.dueAt, JSON.stringify(value), Math.max(now, item.updated_at + 1), item.id);
          reviews.invalidate(item.id);
          item = get(item.id);
        } else {
          const local = draft.request.action === 'local-candidate';
          const key = local ? draft.request.retryKey : undefined;
          item = findRetry(key, now) || statement("SELECT * FROM reminders WHERE title=? AND due_at=? AND repeat='once' AND status='pending'").get(value.title, value.dueAt);
          if (!item) {
            const reminderId = Number(statement("INSERT INTO reminders(title,due_at,repeat,created_at,updated_at,event_json) VALUES(?,?,'once',?,?,?)")
              .run(value.title, value.dueAt, now, now, local ? '' : JSON.stringify(value)).lastInsertRowid);
            item = get(reminderId);
          }
          rememberWrite(key, item.id, now);
        }
        statement("UPDATE event_reminder_drafts SET status='confirmed',reminder_id=? WHERE id=? AND status='pending'").run(item.id, id);
        return item;
      });
    },
    list(status = 'pending') {
      if (!['pending', 'delivered', 'cancelled'].includes(status)) throw new Error('日程分类无效');
      return statement('SELECT * FROM reminders WHERE status=? ORDER BY due_at ' +
        (status === 'pending' ? 'ASC' : 'DESC') + ',id DESC').all(status).map(decodeReminder);
    },
    save(input, now = Date.now(), { retryKey } = {}) {
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!title || title.length > 160 || /[\x00-\x08]/u.test(title)) throw new Error('提醒内容须为1–160个字');
      if (!Number.isSafeInteger(input.dueAt) || !Number.isFinite(new Date(input.dueAt).getTime()) || input.dueAt <= now) {
        throw new Error('请选择未来的提醒时间');
      }
      if (!repeatKinds.includes(input.repeat)) throw new Error('请选择提醒一次、每天或工作日提醒');
      const workdays = Number(input.repeat === 'weekdays'), repeat = workdays ? 'daily' : input.repeat;
      const dueAt = workdays ? workdayAtOrAfter(input.dueAt) : input.dueAt;
      return transaction(() => {
        if (input.id != null) {
          if (!Number.isSafeInteger(input.id) || input.id < 1) throw new Error('日程编号无效');
          const current = get(input.id);
          if (!current || current.status !== 'pending') throw new Error('这条日程已结束，请刷新列表');
          const repeated = findRetry(retryKey, now);
          if (repeated?.id === current.id) return repeated;
          if (current.lease_until > now) throw new Error('这条提醒正在触发，请稍后再修改');
          if (input.expectedAt !== current.updated_at) throw new Error('日程已被修改，请刷新后再试');
          const other = statement("SELECT id FROM reminders WHERE title=? AND due_at=? AND repeat=? AND workdays=? AND status='pending' AND id<>?")
            .get(title, dueAt, repeat, workdays, input.id);
          if (other) throw new Error('已经有相同的提醒');
          statement("UPDATE reminders SET title=?,due_at=?,repeat=?,workdays=?,updated_at=?,last_error='',event_json='' WHERE id=?")
            .run(title, dueAt, repeat, workdays, Math.max(now, current.updated_at + 1), input.id);
          if (current.last_due_at) this.markOutput({id:input.id,due_at:current.last_due_at},'voice','interrupted',now);
          reviews.invalidate(input.id);
          rememberWrite(retryKey, input.id, now);
          return get(input.id);
        }
        const repeated = findRetry(retryKey, now);
        if (repeated) return repeated;
        const existing = statement("SELECT id FROM reminders WHERE title=? AND due_at=? AND repeat=? AND workdays=? AND status='pending'")
          .get(title, dueAt, repeat, workdays);
        const id = existing?.id ?? Number(statement('INSERT INTO reminders(title,due_at,repeat,workdays,created_at,updated_at) VALUES (?,?,?,?,?,?)')
          .run(title, dueAt, repeat, workdays, now, now).lastInsertRowid);
        rememberWrite(retryKey, id, now);
        return get(id);
      });
    },
    target(query, focus) { return match(pending(), query, focus); },
    snoozeTarget(query) {
      const rows = statement("SELECT * FROM reminders WHERE status<>'cancelled' AND last_due_at IS NOT NULL ORDER BY delivered_at DESC").all().map(decodeReminder);
      return match(rows, query);
    },
    snooze(id, occurrence, delayMs, now = Date.now()) {
      if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(occurrence) ||
          !Number.isSafeInteger(delayMs) || delayMs < 1000 || delayMs > 86_400_000) throw Error('稍后提醒参数无效');
      return transaction(() => {
        const parent = get(id);
        if (!parent || parent.status === 'cancelled' || parent.last_due_at !== occurrence) {
          throw Error('这条提醒还没触发，或已不是最近一次通知。可以在日程页改时间。');
        }
        const prior = statement('SELECT reminder_id FROM reminder_snoozes WHERE parent_id=? AND occurrence=?').get(id, occurrence);
        if (prior) {
          const item = get(prior.reminder_id);
          if (item?.status !== 'pending') throw Error('这条稍后提醒已经结束或取消');
          return item;
        }
        const dueAt = now + delayMs;
        const duplicate = statement("SELECT 1 FROM reminders WHERE title=? AND due_at=? AND repeat='once' AND status='pending'").get(parent.title, dueAt);
        if (duplicate) throw Error('已经有相同的提醒');
        const child = Number(statement("INSERT INTO reminders(title,due_at,repeat,created_at,updated_at) VALUES (?,?,'once',?,?)")
          .run(parent.title, dueAt, now, now).lastInsertRowid);
        statement('INSERT INTO reminder_snoozes(parent_id,occurrence,reminder_id) VALUES (?,?,?)').run(id, occurrence, child);
        this.markOutput({id,due_at:occurrence},'voice','interrupted',now);
        return get(child);
      });
    },
    cancel(id, now = Date.now()) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('日程编号无效');
      return transaction(() => {
        const item = get(id);
        if (!item || item.status !== 'pending') throw new Error('这条日程已结束，请刷新列表');
        if (item.lease_until > now) throw new Error('这条提醒正在触发，请稍后再取消');
        statement("UPDATE reminders SET status='cancelled',updated_at=? WHERE id=?").run(now, id);
        if (item.last_due_at) this.markOutput({id,due_at:item.last_due_at},'voice','interrupted',now);
        reviews.invalidate(id);
        statement(`WITH RECURSIVE children(id) AS (
          SELECT reminder_id FROM reminder_snoozes WHERE parent_id=?
          UNION SELECT s.reminder_id FROM reminder_snoozes s JOIN children c ON s.parent_id=c.id
        ) UPDATE reminders SET status='cancelled',updated_at=? WHERE status='pending' AND lease_until<=?
          AND id IN (SELECT id FROM children)`).run(id, now, now);
        return item;
      });
    },
    cancelMatching(query) {
      if (/^\d+$/u.test(query)) return this.cancel(Number(query));
      const matches = pending().filter(item => item.title === query || item.title.includes(query));
      if (matches.length !== 1) throw new Error(matches.length ? '找到多条提醒，请在日程页选择，或说“取消3号提醒”。' : '没有找到这条待提醒日程');
      return this.cancel(matches[0].id);
    },
    rollWorkdays(now) {
      if (!weekend(new Date(now))) return false;
      return transaction(() => {
        const missed = statement("SELECT * FROM reminders WHERE status='pending' AND workdays=1 AND due_at<=? AND lease_until<=?").all(now, now);
        for (const item of missed) {
          const next = nextOccurrence(item.due_at, now, 'weekdays');
          const duplicate = statement("SELECT 1 FROM reminders WHERE status='pending' AND title=? AND due_at=? AND workdays=1 AND id<>?")
            .get(item.title, next, item.id);
          statement("UPDATE reminders SET status=?,due_at=?,updated_at=?,lease_until=0,last_error='' WHERE id=?")
            .run(duplicate ? 'cancelled' : 'pending', duplicate ? item.due_at : next, Math.max(now, item.updated_at + 1), item.id);
        }
        return missed.length > 0;
      });
    },
    claim(now = Date.now()) {
      return transaction(() => {
        const item = statement("SELECT * FROM reminders WHERE status='pending' AND due_at<=? AND lease_until<=? AND (?=0 OR workdays=0) ORDER BY due_at,id LIMIT 1")
          .get(now, now, Number(weekend(new Date(now))));
        if (!item) return null;
        item.lease_until = now + 60000;
        statement('UPDATE reminders SET lease_until=? WHERE id=?').run(item.lease_until, item.id);
        return decodeReminder(item);
      });
    },
    complete(item, now = Date.now()) {
      const recurring = item.repeat !== 'once';
      const next = recurring ? nextOccurrence(item.due_at, now, item.repeat) : item.due_at;
      transaction(() => {
        const duplicate = recurring && statement("SELECT id FROM reminders WHERE status='pending' AND title=? AND due_at=? AND repeat='daily' AND workdays=? AND id<>?")
          .get(item.title, next, Number(item.repeat === 'weekdays'), item.id);
        const keepRepeating = recurring && !duplicate;
        const updatedAt = Math.max(now, item.updated_at + 1);
        const delivered = statement("UPDATE reminders SET status=?,due_at=?,last_due_at=?,delivered_at=?,updated_at=?,lease_until=0,last_error='' WHERE id=? AND status='pending' AND lease_until=?")
          .run(keepRepeating ? 'pending' : 'delivered', keepRepeating ? next : item.due_at, item.due_at, now,
            updatedAt, item.id, item.lease_until);
        if (delivered.changes) reviews.afterDelivery(item, updatedAt);
      });
    },
    retry(item, error, now = Date.now()) {
      statement("UPDATE reminders SET lease_until=?,last_error=? WHERE id=? AND status='pending' AND lease_until=?")
        .run(now + 30000, String(error?.message || error).slice(0, 200), item.id, item.lease_until);
    },
  };
}

function createReminderScheduler({ store, deliver, changed, log, now = Date.now }) {
  let busy = false, closed = false;
  return {
    async tick() {
      if (busy || closed) return;
      busy = true;
      try {
        if (store.rollWorkdays?.(now())) changed();
        for (let count = 0; count < 10 && !closed; count++) {
          const item = store.claim(now());
          if (!item) break;
          try {
            await deliver(item);
            if (closed) break;
            store.complete(item, now());
          } catch (error) {
            if (closed) break;
            store.retry(item, error, now());
            log('日程提醒失败：' + (error.code || error.name || 'error'));
          }
          changed();
        }
      } catch (error) { if (!closed) log('日程检查失败：' + (error.code || error.name || 'error')); }
      finally { busy = false; }
    },
    stop() { closed = true; },
  };
}

module.exports = { parseReminderCommand, parseReminderEdit, formatReminderTime, repeatText, openSchedule, createReminderScheduler };

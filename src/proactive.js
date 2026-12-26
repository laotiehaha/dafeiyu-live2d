'use strict';

const { mkdirSync } = require('node:fs');
const { dirname } = require('node:path');
const { outputBlock } = require('./companion-output');
const {followupTopic,keyOf,safeQuote}=require('./memory-event-rules');
const {onEveningReturn,invitationText}=require('./generated/relationship');
const MINUTE = 60000;
const dayOf = time => { const d = new Date(time); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const brief = (text, max = 160) => [...String(text || '').trim()].slice(0, max).join('');
const sensitive = /密码|验证码|密钥|身份证|银行卡|详细住址|手机号|pass(?:word|code)|api[ _-]?key|bearer\s|sk-[\w-]{12,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{7,}/iu;

function proactiveOptions(cfg) {
  return { enabled: cfg.proactiveEnabled === true, dnd: cfg.proactiveDnd === true,
    dailyLimit: Number.isInteger(cfg.proactiveDailyLimit) && cfg.proactiveDailyLimit >= 0 && cfg.proactiveDailyLimit <= 20 ? cfg.proactiveDailyLimit : 3,
    cooldownMin: Number.isInteger(cfg.proactiveCooldownMin) && cfg.proactiveCooldownMin >= 15 && cfg.proactiveCooldownMin <= 240 ? cfg.proactiveCooldownMin : 30 };
}

function parseProactiveDirective(input) {
  const text = String(input || '').trim().replace(/^(?:大肥鱼|小鲸鱼)[，,\s]*/u, '').replace(/[。！!]+$/u, '');
  if (/^(?:请)?(?:开启|打开|启用)主动陪伴$/u.test(text)) return { action: 'enable' };
  if (/^(?:请)?(?:关闭|停用)主动陪伴$/u.test(text)) return { action: 'disable' };
  if (/^(?:请)?(?:恢复主动陪伴|继续主动陪伴|可以说话了|可以找我聊天了)$/u.test(text)) return { action: 'resume' };
  if (/^(?:请)?(?:今天|今晚)(?:先)?(?:别|不要|不用)(?:再)?(?:问|追问|找我聊天|打扰我)(?:我)?(?:了)?$/u.test(text)) return { action:'pause', untilTomorrow:true };
  if (/^(?:请)?(?:先别说话|先安静(?:一下|会儿)?|暂停主动陪伴)(?:[，,\s]|$)/u.test(text)) return { action: 'pause' };
  if (/^(?:我)?(?:这个|这件事|这事)?不想(?:说|讲|聊)(?:这个|了)?$/u.test(text)) return {action:'drop',query:''};
  if (/^(?:请)?(?:不用再问|不要再问|别问|别再问|不用问)(?:我)?了$/u.test(text)) return {action:'drop',query:''};
  const stop = text.match(/^(?:请)?(?:这个(?:话题)?(?:先)?(?:别|不要)再(?:问|提|聊)(?:了)?|(?:别|不要)再(?:问|提|聊)(.{1,60}?)(?:的事|这个话题)?(?:了)?)$/u);
  return stop ? { action: 'drop', query: stop[1] || '' } : null;
}

function followupFrom(text) {
  if (typeof text !== 'string' || text.length > 180 || sensitive.test(text) || !safeQuote(invitationText(text)) || /别问|不要问|不必|别提|同事说|朋友说|假设|比如|开玩笑|转述|他说|她说|我朋友|提醒|闹钟|不要|不许|别再|不用|不能/u.test(text)) return null;
  if (!onEveningReturn(text) && !/(?:晚点|稍后|等会(?:儿)?|一会(?:儿)?|过会(?:儿)?|回头).{0,45}(?:再聊|接着聊|再和.{0,8}聊|问问?我|关心一下)/u.test(text)) return null;
  return { kind: 'followup', title: brief(text, 44), evidence: text };
}

function proactiveGate({ options, state, environment, now }) {
  if (!options.enabled) return { reason: 'disabled' };
  if (options.dnd) return { reason: 'dnd' };
  if (environment.companionshipQuiet) return { reason: 'companionship-quiet' };
  if (state.pauseUntil === -1 || state.pauseUntil > now) return { reason: 'paused', nextAt: state.pauseUntil > 0 ? state.pauseUntil : null };
  if (environment.systemUnavailable) return { reason: 'system' };
  if (environment.locked || environment.suspended) return { reason: 'locked' };
  if (environment.idleSeconds >= 600) return { reason: 'away' };
  if (!environment.visible || !environment.ready) return { reason: 'hidden' };
  if (!environment.connected) return { reason: 'connection' };
  if (outputBlock('proactive', { turn: environment.busy, composing: environment.composing, reminder: environment.reminderPending })) return { reason: 'busy' };
  if (environment.resting && environment.idleSeconds < 60) return {reason:'resting'};
  if (environment.idleSeconds < 15) return { reason: 'active' };
  if (now - state.lastUserAt < MINUTE || now - environment.startedAt < MINUTE) return { reason: 'settling' };
  if (state.used >= options.dailyLimit) return { reason: 'budget' };
  if (state.unanswered >= 2) return { reason: 'unanswered' };
  const nextAt = Math.max(state.lastAttemptAt ? state.lastAttemptAt + 5 * MINUTE : 0,
    state.lastDeliveredAt ? state.lastDeliveredAt + options.cooldownMin * MINUTE * (state.unanswered ? 2 : 1) : 0);
  if (nextAt > now) return { reason: 'cooldown', nextAt };
  return { reason: 'ready' };
}

function openProactive(filename) {
  const { DatabaseSync } = require('node:sqlite');
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  const sql = text => db.prepare(text);
  const transaction = fn => { db.exec('BEGIN IMMEDIATE'); try { const value = fn(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; } };
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS proactive_meta(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proactive_daily(day TEXT PRIMARY KEY,used INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proactive_candidates(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,evidence TEXT NOT NULL,
      source_turn INTEGER,source_key TEXT UNIQUE NOT NULL,created_at INTEGER NOT NULL,due_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending');
    CREATE TABLE IF NOT EXISTS proactive_attempts(id INTEGER PRIMARY KEY,candidate_id INTEGER NOT NULL,at INTEGER NOT NULL,day TEXT NOT NULL,
      status TEXT NOT NULL,text TEXT NOT NULL DEFAULT '',emotion TEXT,delivered_at INTEGER,responded_at INTEGER);
    CREATE INDEX IF NOT EXISTS proactive_due ON proactive_candidates(status,due_at);`);
  if (!sql('PRAGMA table_info(proactive_attempts)').all().some(row=>row.name==='feedback')) {
    db.exec("ALTER TABLE proactive_attempts ADD COLUMN feedback TEXT");
  }
  const meta = key => Number(sql('SELECT value FROM proactive_meta WHERE key=?').get(key)?.value || 0);
  const set = (key, value) => sql('INSERT INTO proactive_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  function prune(now) {
    sql("UPDATE proactive_candidates SET status='expired' WHERE status='pending' AND expires_at<=?").run(now);
    sql('DELETE FROM proactive_attempts WHERE id NOT IN (SELECT id FROM proactive_attempts ORDER BY id DESC LIMIT 200)').run();
    sql('DELETE FROM proactive_candidates WHERE id NOT IN (SELECT id FROM proactive_candidates ORDER BY id DESC LIMIT 80)').run();
    sql('DELETE FROM proactive_daily WHERE day NOT IN (SELECT day FROM proactive_daily ORDER BY day DESC LIMIT 90)').run();
  }
  return {
    close: () => db.close(),
    recover() { sql("UPDATE proactive_attempts SET status='aborted' WHERE status='generating'").run(); },
    add(candidate, now) {
      prune(now);
      if (candidate.kind==='followup' && candidate.key.startsWith('turn:')) {
        const topic=keyOf(followupTopic(candidate.evidence));
        if (sql("SELECT evidence FROM proactive_candidates WHERE kind='followup' AND status IN ('pending','used') AND expires_at>?").all(now)
          .some(row=>keyOf(followupTopic(row.evidence))===topic)) return false;
      }
      if (candidate.kind === 'return') sql("UPDATE proactive_candidates SET status='cancelled' WHERE kind='return' AND status='pending'").run();
      return sql('INSERT OR IGNORE INTO proactive_candidates(kind,title,evidence,source_turn,source_key,created_at,due_at,expires_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(candidate.kind, brief(candidate.title, 60), brief(candidate.evidence), candidate.sourceTurn || null, candidate.key, now, candidate.dueAt, candidate.expiresAt).changes > 0;
    },
    state(now) {
      prune(now);
      const attempts = sql("SELECT * FROM proactive_attempts WHERE delivered_at IS NOT NULL AND delivered_at>? ORDER BY delivered_at DESC LIMIT 3").all(meta('resumeAt'));
      let unanswered = 0;
      for (const attempt of attempts) { if (attempt.responded_at) break; unanswered++; }
      return { day: dayOf(now), used: Number(sql('SELECT used FROM proactive_daily WHERE day=?').get(dayOf(now))?.used || 0),
        feedback: sql("SELECT COUNT(CASE WHEN feedback='continued' THEN 1 END) AS continued, COUNT(CASE WHEN feedback='declined' THEN 1 END) AS declined FROM proactive_attempts WHERE day=?").get(dayOf(now)),
        pauseUntil: meta('pauseUntil'), lastUserAt: meta('lastUserAt'), unanswered,
        lastDeliveredAt: Number(sql('SELECT MAX(delivered_at) AS t FROM proactive_attempts').get()?.t || 0),
        lastAttemptAt: Number(sql('SELECT MAX(at) AS t FROM proactive_attempts').get()?.t || 0),
        retired: sql("SELECT status FROM proactive_candidates WHERE kind='followup' AND status IN ('expired','cancelled') ORDER BY id DESC LIMIT 1").get(),
        pending: sql("SELECT id,kind,title,evidence,source_turn,due_at,expires_at FROM proactive_candidates WHERE status='pending' ORDER BY due_at,id LIMIT 4").all(),
        last: sql('SELECT a.*,c.title,c.kind FROM proactive_attempts a LEFT JOIN proactive_candidates c ON c.id=a.candidate_id ORDER BY a.id DESC LIMIT 1').get() || null };
    },
    noteReturn(now) { set('lastReturnAt',now); },
    candidate(now) {
      prune(now);
      const returned=meta('lastReturnAt');
      const ready=sql("SELECT * FROM proactive_candidates WHERE status='pending' AND due_at<=? AND expires_at>? ORDER BY CASE kind WHEN 'followup' THEN 0 ELSE 1 END,due_at LIMIT 80").all(now,now);
      return ready.find(item=>!onEveningReturn(item.evidence) || returned>=item.due_at && returned<=now);
    },
    pending() { return sql("SELECT * FROM proactive_candidates WHERE status='pending'").all(); },
    cancel(id) { sql("UPDATE proactive_candidates SET status='cancelled' WHERE id=? AND status='pending'").run(id); },
    reserve(id, limit, now) {
      return transaction(() => {
        const day = dayOf(now), used = sql('SELECT used FROM proactive_daily WHERE day=?').get(day)?.used || 0;
        if (used >= limit) return null;
        const claimed = sql("UPDATE proactive_candidates SET status='used' WHERE id=? AND status='pending' AND due_at<=? AND expires_at>?").run(id, now, now);
        if (!claimed.changes) return null;
        sql('INSERT INTO proactive_daily VALUES (?,1) ON CONFLICT(day) DO UPDATE SET used=used+1').run(day);
        return { id: Number(sql("INSERT INTO proactive_attempts(candidate_id,at,day,status) VALUES (?,?,?,'generating')").run(id, now, day).lastInsertRowid), candidateId: id };
      });
    },
    finish(id, status) { sql("UPDATE proactive_attempts SET status=? WHERE id=? AND status='generating'").run(status, id); },
    delivered(id, result, now) {
      return sql("UPDATE proactive_attempts SET status='delivered',text=?,emotion=?,delivered_at=? WHERE id=? AND status='generating'")
        .run(brief(result.text, 140), result.emotion, now, id).changes > 0;
    },
    user(now, answer = false) {
      set('lastUserAt', now);
      if (!answer) return;
      const last=sql("SELECT a.*,c.evidence,c.kind FROM proactive_attempts a JOIN proactive_candidates c ON c.id=a.candidate_id WHERE a.status='delivered' AND a.delivered_at>? ORDER BY a.id DESC LIMIT 1").get(meta('contextAfter'));
      if (!last || last.responded_at) return;
      const directive=parseProactiveDirective(answer);
      const recent=now-last.delivered_at<=10*MINUTE;
      const refused=['drop','pause','disable'].includes(directive?.action) || /别打扰|先不聊|别问了|不用再问/.test(answer);
      const topic=keyOf(followupTopic(last.evidence));
      const related=last.kind==='followup' && topic.length>=2 && keyOf(answer).includes(topic);
      const feedback=!recent?'late':refused?'declined':related?'continued':'other';
      sql('UPDATE proactive_attempts SET responded_at=?,feedback=? WHERE id=?').run(now,feedback,last.id);
    },
    pause(until) { set('pauseUntil', until); },
    resume(now) { set('pauseUntil', 0); set('resumeAt', now); },
    forget(sourceTurn) { transaction(() => {
      sql('DELETE FROM proactive_attempts WHERE candidate_id IN (SELECT id FROM proactive_candidates WHERE source_turn=?)').run(sourceTurn);
      sql('DELETE FROM proactive_candidates WHERE source_turn=?').run(sourceTurn);
    }); },
    clear(now) { sql("UPDATE proactive_candidates SET status='cancelled' WHERE status='pending'").run(); set('contextAfter', now); set('resumeAt', now); },
    clearContext(now) { set('contextAfter', now); },
    lastDelivery(now) { return sql("SELECT text,delivered_at,responded_at FROM proactive_attempts WHERE status='delivered' AND delivered_at>? AND delivered_at>=? ORDER BY delivered_at DESC LIMIT 1").get(meta('contextAfter'), now - 4 * 60 * MINUTE); },
    appendDelivery(id, text) { sql("UPDATE proactive_attempts SET text=substr(text||?,1,140) WHERE id=? AND status='delivered'").run(brief(text, 100), id); },
    drop(query, now) {
      // An unspecified refusal cannot reliably distinguish duplicate permissions
      // for the same topic. Conservatively drop the small pending queue.
      if (!query) sql("UPDATE proactive_candidates SET status='cancelled' WHERE status='pending'").run();
      else sql("UPDATE proactive_candidates SET status='cancelled' WHERE instr(title||evidence,?)>0").run(brief(query, 60));
      set('contextAfter', now);
      set('resumeAt', now);
    },
  };
}

function createProactiveService({ store, config, getEnvironment, generate, play, repeat = () => false, notify = () => {}, cancelPlayback = () => {},
  loadCandidates = () => [], validateCandidate = () => true, claimCandidate = () => {}, log = () => {}, now = Date.now }) {
  store.recover();
  let operation = null, running = false, closed = false, away = false, revision = 0, signature = '';
  function interrupt(reason = 'user-input') {
    const old = operation;
    operation = null; revision++;
    if (old) {
      old.controller.abort();
      store.finish(old.attempt.id, 'aborted');
      cancelPlayback();
    }
    return reason;
  }
  function snapshot() {
    const time = now(), options = proactiveOptions(config()), state = store.state(time);
    const decision = proactiveGate({ options, state, environment: getEnvironment(), now: time });
    const candidate = store.candidate(time);
    return { ...options, ...state, ...decision, pending: state.pending, paused: state.pauseUntil === -1 || state.pauseUntil > time,
      reason: operation ? operation.delivered ? 'playing' : 'generating' : running ? 'finishing' : decision.reason === 'ready' && !candidate ? 'no-candidate' : decision.reason };
  }
  function changed() {
    if (closed) return;
    const state = snapshot(), next = JSON.stringify(state);
    if (signature !== next) { signature = next; notify(state); }
  }
  function noteUser(text) {
    interrupt();
    store.user(now(), text);
    if (/^(?:主人|我)?回来(?:了|啦|咯)[呀啊！!。]*$/u.test(text)) store.noteReturn(now());
    changed();
  }
  function observe(text, sourceTurn) {
    if (!proactiveOptions(config()).enabled || !Number.isSafeInteger(sourceTurn)) return;
    const candidate = followupFrom(text);
    if (candidate && !onEveningReturn(text)) store.add({ ...candidate, key: 'turn:' + sourceTurn, sourceTurn, dueAt: now() + 15 * MINUTE, expiresAt: now() + 4 * 60 * MINUTE }, now());
    changed();
  }
  function refreshSources() {
    if (closed) return;
    if (operation && !validateCandidate(operation.candidate)) interrupt('source-changed');
    for (const candidate of store.pending()) if (!validateCandidate(candidate)) store.cancel(candidate.id);
    if (proactiveOptions(config()).enabled) for (const candidate of loadCandidates()) store.add(candidate, now());
    changed();
  }
  async function tick() {
    refreshSources();
    if (closed || running) return;
    const time = now(), environment = getEnvironment(), options = proactiveOptions(config());
    if (environment.locked || environment.suspended || environment.idleSeconds >= 600) away = true;
    else if (away && environment.idleSeconds < 15) {
      away = false;
      if (options.enabled && !environment.locked && !environment.suspended) store.noteReturn(time);
      if (options.enabled && !environment.locked && !environment.suspended) store.add({ kind: 'return', key: 'return:' + time,
        title: '一段时间未操作后重新回来', evidence: '只知道电脑一段时间未操作后又有操作，不知道主人去了哪里或做过什么。', dueAt: time + MINUTE, expiresAt: time + 10 * MINUTE }, time);
    }
    const decision = proactiveGate({ options, state: store.state(time), environment, now: time });
    if (decision.reason !== 'ready') { changed(); return; }
    const candidate = store.candidate(time);
    if (!candidate) { changed(); return; }
    if (!validateCandidate(candidate)) { store.cancel(candidate.id); changed(); return; }
    const attempt = store.reserve(candidate.id, options.dailyLimit, time);
    if (!attempt) { changed(); return; }
    const op = operation = { controller: new AbortController(), attempt, revision, delivered: false, candidate };
    const current = () => !closed && operation === op && !op.controller.signal.aborted;
    running = true; changed();
    try {
      claimCandidate(candidate);
      const result = await generate(candidate, op.controller.signal);
      if (!current()) return;
      // Ignore this operation's own reserved request and attempt cooldown when
      // rechecking. Every live user/system gate still applies before delivery.
      const canDeliver=()=>{
        if (!current()) return false;
        const time=now(), state=store.state(time);
        const gate=proactiveGate({options:proactiveOptions(config()),state:{...state,used:state.used-1,lastAttemptAt:0},environment:getEnvironment(true),now:time});
        const reason=candidate.expires_at<=time?'expired':!validateCandidate(candidate)?'source-changed':gate.reason;
        if (reason==='ready') return true;
        store.finish(attempt.id,reason);
        return false;
      };
      if (!canDeliver()) return;
      if (!result || repeat(result.text)) {
        store.finish(attempt.id, result ? 'skipped' : 'pass'); return;
      }
      await play(result, op.controller.signal, text => {
        if (!current()) return;
        if (!op.delivered) op.delivered = store.delivered(attempt.id, { ...result, text: text || result.text }, now());
        else if (text) store.appendDelivery(attempt.id, text);
        changed();
      },()=>op.delivered || canDeliver());
      if (current() && !op.delivered) store.finish(attempt.id, 'skipped');
    } catch (error) {
      if (!closed) store.finish(attempt.id, op.controller.signal.aborted ? 'aborted' : 'failed');
      if (!op.controller.signal.aborted) log('主动陪伴生成或投递未完成：' + (error.code || error.name));
    } finally {
      if (operation === op) operation = null;
      running = false; changed();
    }
  }
  return {
    tick, status: snapshot, interrupt, noteUser, observe, refreshSources,
    activity() { interrupt('composing'); store.user(now()); changed(); },
    configure() { interrupt('config-changed'); if (!proactiveOptions(config()).enabled) { store.clear(now()); away = false; } changed(); },
    pauseToday() {
      const until=new Date(now());
      until.setHours(24,0,0,0);
      const previous=store.state(now()).pauseUntil;
      interrupt('paused');
      if (previous!==-1 && previous<+until) store.pause(+until);
      changed();
    },
    pause(minutes = 60) { interrupt('paused'); store.pause(minutes === -1 ? -1 : now() + minutes * MINUTE); changed(); },
    resume() { store.resume(now()); changed(); },
    drop(query) { interrupt('topic-declined'); store.drop(query, now()); changed(); },
    clear() { interrupt('context-cleared'); store.clear(now()); changed(); },
    clearContext() { interrupt('context-invalidated'); store.clearContext(now()); changed(); },
    forget(id) { interrupt('source-deleted'); store.forget(id); changed(); },
    context() { const last = store.lastDelivery(now()); return last ? { text: last.text, answered: Boolean(last.responded_at) } : null; },
    stop() { if (!closed) { interrupt('shutdown'); closed = true; } },
    get running() { return running; },
  };
}

module.exports = { proactiveOptions, proactiveGate, parseProactiveDirective, followupFrom, openProactive, createProactiveService };

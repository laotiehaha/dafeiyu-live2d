'use strict';

const {namesReferenced,pairUpdate,sharedView,onEveningReturn,invitationText}=require('./generated/relationship');
const { createHash } = require('node:crypto');
const { followupFrom, parseProactiveDirective } = require('./proactive');
const { followupFinished, DAY, keyOf, sentences, exactSentence, safeQuote, timeRange, eventTime, classify, followupTopic,
  reschedule, TOPIC_REFERENCE, NEGATIVE_OUTCOME } = require('./memory-event-rules');
const kinds = ['event', 'plan', 'followup', 'summary'];
const states = ['occurred', 'planned', 'open', 'cancelled', 'completed', 'expired'];
const labels = { event: '事件', plan: '计划', followup: '待续', summary: '对话摘要', occurred: '自述发生', planned: '尚未完成', open: '待续', cancelled: '已取消', completed: '自述完成', expired: '已过期' };
const participant = text => /我(?:和|跟|与)(?:大肥鱼|你(?!们))|大肥鱼(?:陪|帮|和|跟|与)我/u.test(text) ? 'companion' :
  /我们|咱们/u.test(text) ? 'shared' : /我|本人|咱/u.test(text) ? 'user' : 'unspecified';

function createEventMemory(db, { transaction, now, terms, estimateTokens, vectorBlob, vectorModel, vectorSize, forgetDerivedFacts }) {
  const sql = text => db.prepare(text), clock = () => +new Date(now());
  transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS memory_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, topic TEXT NOT NULL,
      value TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL, state TEXT NOT NULL, authority TEXT NOT NULL,
      event_at INTEGER, end_at INTEGER, recorded_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER,
      last_mentioned_at INTEGER, attempted_at INTEGER, version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS memory_events_time ON memory_events(event_at,state);
    CREATE VIRTUAL TABLE IF NOT EXISTS event_index USING fts5(topic,tags,content,tokenize='unicode61');
    CREATE TABLE IF NOT EXISTS event_sources(event_id INTEGER NOT NULL REFERENCES memory_events(id) ON DELETE CASCADE,
      turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,quote TEXT NOT NULL,PRIMARY KEY(event_id,turn_id,quote));
    CREATE INDEX IF NOT EXISTS event_sources_turn ON event_sources(turn_id);
    CREATE TABLE IF NOT EXISTS turn_events(turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
      event_id INTEGER NOT NULL REFERENCES memory_events(id) ON DELETE CASCADE,PRIMARY KEY(turn_id,event_id));
    CREATE TABLE IF NOT EXISTS event_vectors(event_id INTEGER PRIMARY KEY REFERENCES memory_events(id) ON DELETE CASCADE,
      model TEXT NOT NULL,embedding BLOB NOT NULL,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS event_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER,action TEXT NOT NULL,
      at INTEGER NOT NULL,version INTEGER NOT NULL,source_turn INTEGER REFERENCES turns(id) ON DELETE SET NULL);
    CREATE TABLE IF NOT EXISTS event_blocked(hash TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS fact_sources(fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
      turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,PRIMARY KEY(fact_id,turn_id));
    INSERT OR IGNORE INTO fact_sources SELECT f.id,t.id FROM facts f JOIN turn_facts tf ON tf.fact_id=f.id
      JOIN turns t ON t.id=tf.turn_id WHERE f.source='auto' AND instr(t.question,f.value)>0
      AND NOT EXISTS(SELECT 1 FROM memory_meta WHERE key='event_schema');
    INSERT OR REPLACE INTO memory_meta VALUES('event_schema',1);
  `));
  const hash = value => createHash('sha256').update(keyOf(value)).digest('hex');
  const blocked = value => Boolean(sql('SELECT 1 FROM event_blocked WHERE hash=?').get(hash(value)));
  const block = value => sql('INSERT OR IGNORE INTO event_blocked VALUES(?)').run(hash(value));
  const get = id => sql('SELECT * FROM memory_events WHERE id=?').get(id);
  const sources = id => sql(`SELECT s.turn_id,s.quote,t.at,t.question FROM event_sources s JOIN turns t ON t.id=s.turn_id
    WHERE s.event_id=? ORDER BY s.turn_id`).all(id);
  const audit = (event, action, turn) => sql('INSERT INTO event_audit(event_id,action,at,version,source_turn) VALUES(?,?,?,?,?)')
    .run(event.id, action, clock(), event.version, turn || null);
  const mentions = (text, event) => keyOf(text).includes(keyOf(event.topic));
  const eventRows = () => sql(`SELECT * FROM memory_events WHERE kind IN ('event','plan','followup')
    ORDER BY updated_at DESC,id DESC LIMIT 200`).all();
  const unavailable = row => ['expired', 'cancelled'].includes(row.state) ||
    (['planned', 'open'].includes(row.state) && row.expires_at != null && row.expires_at <= clock());
  const primary = rows => rows.filter(row => row.kind !== 'followup' ||
    !rows.some(other => other.kind !== 'followup' && keyOf(other.topic) === keyOf(row.topic)));
  const referring = text => TOPIC_REFERENCE.test(text) && (/[？?]|怎么样|怎么了|后来|哪天|什么时候|进展|结果/u.test(text) ||
    /^(?:上次那个|之前那个|刚才那个|这件事|那件事)[。？！?!]?$/u.test(text));

  function focus({ conversation, limit }, rows) {
    if (!conversation || !rows.length) return [];
    for (const turn of sql("SELECT id,question,at,context_ok FROM turns WHERE conversation=? AND question<>'' ORDER BY id DESC LIMIT ?").all(conversation, limit)) {
      if (clock() - +new Date(turn.at) > 2 * DAY) break;
      const linked = new Set(sql(`SELECT event_id FROM turn_events WHERE turn_id=?
        UNION SELECT event_id FROM event_sources s WHERE turn_id=? AND turn_id=(SELECT MAX(turn_id) FROM event_sources WHERE event_id=s.event_id)`)
        .all(turn.id, turn.id).map(row => row.event_id));
      const named = turn.context_ok ? rows.filter(row => mentions(turn.question, row)) : [];
      const matches = named.length ? named : rows.filter(row => linked.has(row.id));
      if (matches.length) return primary(matches);
      if (!turn.context_ok && /忘掉|忘记/u.test(turn.question)) return [];
    }
    return [];
  }

  function route(input, conversation) {
    const quote = input.trim().replace(/[。！!]+$/u, '');
    const moved = reschedule(quote, clock());
    const forgotten = /^(?:请)?(?:忘掉|忘记)[：:，,\s]*(.{1,48})$|^(.{1,48}?)(?:就)?忘掉(?:吧)?$/u.exec(quote);
    const negative = NEGATIVE_OUTCOME.test(quote) && safeQuote(quote);
    const cancel = classify(quote) === 'cancelled' && !/(?:提醒|闹钟|日程)/u.test(quote);
    if (!moved && !forgotten && !cancel && !referring(input)) return null;
    const rows = eventRows();
    const named = rows.filter(event => mentions(quote, event));
    const clarify = (matches, fallback) => {
      const topics = [...new Set(matches.map(row => row.topic))];
      return { answer: topics.length > 1 ? `主人，是指「${topics[0]}」还是「${topics[1]}」？`
        : matches.length > 1 ? `主人，是哪一次「${topics[0]}」？再说一下日期吧。` : fallback };
    };
    if (moved && !/(?:提醒|闹钟|日程)/u.test(quote)) {
      if (moved.to.invalid || moved.from?.invalid) return { answer: '主人，这个日期对不上，再说一下要改到哪天？' };
      const plans = rows.filter(row => row.kind === 'plan' && row.state === 'planned' && !unavailable(row));
      const explicit = named.filter(row => plans.includes(row));
      if (moved.subject && !/^(?:的)?(?:计划|时间|日期)$/u.test(moved.subject) &&
          !TOPIC_REFERENCE.test(moved.subject) && !explicit.length) return null;
      const focused = focus(conversation, rows).filter(row => plans.includes(row));
      const matches = explicit.length ? explicit : focused;
      const matching = moved.from && matches.length > 1 ? matches.filter(row => row.event_at === moved.from.from) : matches;
      if (matching.length !== 1) return clarify(matching, '主人，要改的是哪个计划？');
      const [event] = matching;
      if (moved.from && event.event_at != null && event.event_at !== moved.from.from) {
        return { answer: `「${event.topic}」的日期和你说的原日期对不上，主人再确认一下？` };
      }
      return { action: 'reschedule', event, quote, date: moved.to };
    }
    if (forgotten && safeQuote(quote)) {
      const subject = forgotten[1] || forgotten[2];
      const matches = TOPIC_REFERENCE.test(subject) ? focus(conversation, rows) : primary(rows.filter(row => keyOf(row.topic) === keyOf(subject) ||
        (row.kind==='followup' && namesReferenced(subject,row.value))));
      if (matches.length === 1) return { action: 'forget', event: matches[0], quote };
      if (matches.length || TOPIC_REFERENCE.test(subject)) return clarify(matches, '主人，想忘掉哪件事？');
    }
    if (cancel) {
      const eligible = rows.filter(row => !unavailable(row) &&
        (row.kind === 'plan' && row.state === 'planned' || row.kind === 'followup' && row.state === 'open'));
      const explicit = named.filter(row => eligible.includes(row));
      const matches = explicit.length ? explicit : negative || TOPIC_REFERENCE.test(quote)
        ? focus(conversation, rows).filter(row => row.kind === 'plan' && eligible.includes(row)) : [];
      // Named plans often have a separate follow-up record; retiring it is part of cancelling the plan.
      const plans = matches.filter(row => row.kind === 'plan');
      const targets = plans.length ? plans : matches;
      if (targets.length === 1) return { action: 'cancel', event: targets[0], quote };
      if (targets.length || negative || TOPIC_REFERENCE.test(quote)) return clarify(targets, '主人，是说哪件事后来没去或取消了？');
    }
    if (referring(input) && !named.length) {
      const matches = focus(conversation, rows);
      if (matches.length !== 1) return clarify(matches, '主人，你指的是哪件事？说个名字我就能接上。');
      if (unavailable(matches[0])) return { answer: `主人，「${matches[0].topic}」${matches[0].state === 'cancelled' ? '已经取消了' : '已经过期了'}。` };
    }
    return null;
  }

  function applyCommand(change, turn) {
    const event = get(change.event.id);
    if (!event || event.version !== change.event.version || (change.action !== 'forget' && ['cancelled', 'expired'].includes(event.state))) {
      throw Error('这件事的记录刚有变化，主人再说一次吧。');
    }
    if (change.action === 'forget') return forget(event.id);
    const affected = sources(event.id).map(ref => ref.turn_id);
    changeEvent(event, turn, change.quote, change.action, change.date);
    return affected;
  }
  function invalidate(event, excludeTurn) {
    sql('UPDATE turns SET context_ok=0 WHERE id IN (SELECT turn_id FROM turn_events WHERE event_id=?) AND id<>?').run(event.id, excludeTurn || 0);
    sql('DELETE FROM turn_events WHERE event_id=?').run(event.id);
    sql('DELETE FROM event_vectors WHERE event_id=?').run(event.id);
    sql('DELETE FROM event_index WHERE rowid=?').run(event.id);
  }
  function index(event) {
    sql('DELETE FROM event_index WHERE rowid=?').run(event.id);
    sql('INSERT INTO event_index(rowid,topic,tags,content) VALUES(?,?,?,?)')
      .run(event.id, terms(event.topic).join(' '), terms(event.tags).join(' '), terms(event.value).join(' '));
  }
  function retireSummaries(event) {
    for (const row of sql(`SELECT DISTINCT e.* FROM memory_events e JOIN event_sources s ON s.event_id=e.id
      WHERE e.kind='summary' AND e.id<>? AND s.turn_id IN (SELECT turn_id FROM event_sources WHERE event_id=?)`).all(event.id, event.id)) {
      invalidate(row); block(row.fingerprint); sql('DELETE FROM memory_events WHERE id=?').run(row.id);
      sql('DELETE FROM event_audit WHERE event_id=?').run(row.id); audit(row, 'withdrawn');
    }
  }
  function expire() {
    transaction(() => {
      for (const event of sql("SELECT * FROM memory_events WHERE state IN ('planned','open') AND expires_at<=?").all(clock())) {
        invalidate(event); sql("UPDATE memory_events SET state='expired',version=version+1,updated_at=? WHERE id=?").run(clock(), event.id);
        index(get(event.id)); audit(get(event.id), 'expired');
      }
    });
  }
  function fingerprint(kind, refs) { return hash(kind + ':' + refs.map(ref => ref.turn_id + ':' + ref.quote).join('|')); }
  function insert(input, refs, authority = 'user-said') {
    if (sql('SELECT COUNT(*) AS n FROM memory_events').get().n >= 2000) return null;
    const fp = fingerprint(input.kind, refs);
    if (input.kind==='followup') {
      const topic=keyOf(followupTopic(input.value));
      if (sql("SELECT value FROM memory_events WHERE kind='followup' AND state='open' AND expires_at>?").all(clock())
        .some(row=>keyOf(followupTopic(row.value))===topic)) return null;
    }
    if (sql('SELECT 1 FROM memory_events WHERE fingerprint=?').get(fp) || blocked(fp) || refs.some(ref => blocked(ref.turn_id + ':' + ref.quote))) return null;
    const at = clock(), date = eventTime(input.value, +new Date(refs.at(-1).at));
    const eventAt = input.kind === 'summary' ? +new Date(refs[0].at) : date.explicit && !date.invalid ? date.from : null;
    const expires = input.kind === 'followup' ? (onEveningReturn(input.value) ? new Date(refs[0].at).setHours(24,0,0,0) : +new Date(refs[0].at) + 4 * 3600000) : input.kind === 'plan' ? (date.to || at) + 7 * DAY : null;
    const id = Number(sql(`INSERT INTO memory_events(fingerprint,kind,topic,value,tags,subject,state,authority,event_at,end_at,recorded_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(fp, input.kind, input.topic, input.value, input.tags || '', input.subject || 'user', input.state, authority,
      eventAt, input.kind === 'summary' ? +new Date(refs.at(-1).at) + 1 : eventAt == null ? null : date.to, at, at, expires).lastInsertRowid);
    for (const ref of refs) sql('INSERT INTO event_sources VALUES(?,?,?)').run(id, ref.turn_id, ref.quote);
    const event = get(id); index(event); audit(event, 'created', refs[0].turn_id);
    // A cancellation/correction committed while extraction was in flight wins.
    const after = Math.max(...refs.map(ref => ref.turn_id));
    const turns = sql("SELECT id,question,at,context_ok FROM turns WHERE id>? AND context_ok=1 AND question<>'' ORDER BY id LIMIT 200").all(after);
    for (const turn of turns) applySignal(turn, [event]);
    return get(id);
  }
  function applySignal(turn, only) {
    const directive = parseProactiveDirective(turn.question), signal = classify(turn.question);
    const moved = reschedule(turn.question, +new Date(turn.at));
    const correction = /更正|说错了|记错了|应该是|改口|不是.{1,30}而是|不是(?:今天|昨天|前天|明天|后天)/u.test(turn.question) && safeQuote(turn.question);
    const done=/^(?:我)?(?:已经)?(?:搞定|解决|写完|做完|完成|处理好|弄好)了[。！!]*$/u.test(turn.question);
    const namedResult=turn.context_ok && safeQuote(turn.question) && /活|芽|开花|叶|枯|赢|输|获胜|胜出|夺冠|选|挑|定了|改名|换名字|改叫|叫错|更正|说错|记错/u.test(turn.question);
    if (!namedResult && !done && !/处理好了|弄好了|已解决|已完成/u.test(turn.question) && directive?.action !== 'drop' && signal !== 'cancelled' && signal !== 'occurred' && !correction && !moved) return;
    const eligible = only || sql("SELECT * FROM memory_events WHERE kind IN ('event','plan','followup') AND state NOT IN ('expired','cancelled') AND (expires_at IS NULL OR expires_at>?) ORDER BY id DESC LIMIT 200").all(clock());
    const single=done && sql("SELECT COUNT(*) AS n FROM memory_events WHERE kind='followup' AND state='open' AND expires_at>?").get(clock()).n===1;
    const related=namedResult ? eligible.filter(e=>e.kind==='followup' && e.state==='open' && pairUpdate(turn.question,e.value)) : [];
    const byName=related.length===1 ? related[0] : null;
    let matched = eligible.filter(event => event===byName || mentions(turn.question, event) || single && event.kind==='followup' && event.state==='open' ||
      directive?.action === 'drop' && event.kind === 'followup' && (!directive.query || keyOf(event.value).includes(keyOf(directive.query))));
    if (!matched.length && /^(?:那个|这个|刚才那个)(?:计划|事情|事).{0,8}(?:取消|不做了)/u.test(turn.question)) {
      const recent = eligible.filter(event => event.kind === 'plan' && clock() - event.recorded_at < 2 * DAY);
      if (recent.length === 1) matched = recent;
    }
    for (const event of matched) {
      if (sources(event.id).some(source => source.turn_id >= turn.id)) continue;
      if (event===byName && pairUpdate(turn.question,event.value)==='corrected') {
        changeEvent(event,turn,turn.question,'correct');
        continue;
      }
      if (event.kind==='followup' && event.state==='open' && !correction && (single || event===byName || followupFinished(turn.question,event.topic))) {
        sql("UPDATE memory_events SET state='completed',version=version+1,updated_at=? WHERE id=?").run(clock(),event.id);
        sql('INSERT OR IGNORE INTO event_sources VALUES(?,?,?)').run(event.id,turn.id,turn.question);
        index(get(event.id)); audit(get(event.id),'completed',turn.id);
        continue;
      }
      if (!['cancelled','occurred'].includes(signal) && !correction && !moved && directive?.action!=='drop') continue;
      if (signal === 'occurred' && event.kind !== 'plan' && !correction) continue;
      if (correction && !sentences(turn.question).some(line => keyOf(line).includes(keyOf(event.topic)))) continue;
      const cancel = signal === 'cancelled' || directive?.action === 'drop';
      if (event.kind === 'summary') {
        if (cancel || correction) {
          invalidate(event); block(event.fingerprint); sql('DELETE FROM memory_events WHERE id=?').run(event.id);
          sql('DELETE FROM event_audit WHERE event_id=?').run(event.id); audit(event, 'withdrawn', turn.id);
        }
        continue;
      }
      if (cancel && event.kind === 'event') continue;
      const quote = sentences(turn.question).find(line => keyOf(line).includes(keyOf(event.topic))) || turn.question.trim().replace(/[。！!]$/u, '');
      if (!safeQuote(quote)) continue;
      if (moved && (moved.to.invalid || moved.from?.invalid || event.kind !== 'plan' || event.state !== 'planned' ||
          moved.from && event.event_at != null && event.event_at !== moved.from.from)) continue;
      changeEvent(event, turn, quote, cancel ? 'cancel' : moved ? 'reschedule' : signal === 'occurred' && event.kind === 'plan' ? 'complete' : 'correct', moved?.to);
    }
  }

  function changeEvent(event, turn, quote, action, replacement) {
      retireSummaries(event);
      invalidate(event, turn.id);
      for (const old of sources(event.id)) {
        block(old.turn_id + ':' + old.quote);
        sql('UPDATE turns SET context_ok=0 WHERE id=?').run(old.turn_id);
        forgetDerivedFacts(old.turn_id);
      }
      const cancel = action === 'cancel';
      const date = replacement || eventTime(quote, +new Date(turn.at));
      const state = cancel ? 'cancelled' : action === 'complete' ? 'completed' : event.state;
      const losesTime = date.uncertain || state === 'completed' && !date.explicit;
      const eventAt = date.explicit && !date.invalid ? date.from : losesTime ? null : event.event_at;
      const endAt = date.explicit && !date.invalid ? date.to : losesTime ? null : event.end_at;
      const expiresAt = action === 'reschedule' ? date.to + 7 * DAY : event.expires_at;
      sql(`UPDATE memory_events SET state=?,value=?,subject=?,authority='user-corrected',event_at=?,end_at=?,expires_at=?,updated_at=?,version=version+1,
        attempted_at=CASE WHEN kind='followup' THEN ? ELSE attempted_at END WHERE id=?`)
        .run(state, quote, cancel || action === 'reschedule' ? event.subject : participant(quote), eventAt, endAt, expiresAt, clock(), clock(), event.id);
      sql('INSERT OR IGNORE INTO event_sources VALUES(?,?,?)').run(event.id, turn.id, quote);
      index(get(event.id)); audit(get(event.id), cancel ? 'cancelled' : 'corrected', turn.id);
      // A followup explicitly mentioning the old topic is no longer valid.
      if ((cancel || action === 'reschedule') && event.kind!=='followup') for (const followup of sql("SELECT * FROM memory_events WHERE kind='followup' AND state='open' AND instr(value,?)>0").all(event.topic)) {
        invalidate(followup, turn.id); sql("UPDATE memory_events SET state='cancelled',version=version+1,updated_at=? WHERE id=?").run(clock(), followup.id);
        index(get(followup.id)); audit(get(followup.id), 'cancelled', turn.id);
      }
  }
  function observe(turn, enabled) {
    applySignal(turn);
    if (!enabled || !turn.context_ok || !followupFrom(turn.question) || !safeQuote(invitationText(turn.question))) return;
    const quote = turn.question.trim().replace(/[。！!]$/u, '');
    insert({ kind: 'followup', topic: followupTopic(quote), value: quote, state: 'open' }, [{ turn_id: turn.id, quote, at: turn.at }]);
  }
  function ingest(items, job, outcomes=[]) {
    let saved = 0;
    for (const item of (Array.isArray(items) ? items : []).slice(0, 4)) {
      outcomes.push('格式或来源不符');
      if (!kinds.includes(item?.kind) || typeof item.topic !== 'string' || !item.topic.trim() || item.topic.length > 36) continue;
      const rawRefs = item.kind === 'summary' ? item.sources : [{ id: item.id, quote: item.text }];
      if (!Array.isArray(rawRefs) || rawRefs.length < 1 || rawRefs.length > 3) continue;
      const refs = [];
      for (const ref of rawRefs) {
        const input = job.inputs.find(input => input.id === ref?.id);
        const live = input && sql('SELECT * FROM turns WHERE id=? AND context_ok=1').get(input.id);
        if (!live || live.question !== input.text || !safeQuote(ref.quote) || !exactSentence(input.text, ref.quote)) break;
        refs.push({ turn_id: live.id, quote: ref.quote.trim().replace(/[。！!；;]+$/u, ''), at: live.at });
      }
      if (refs.length !== rawRefs.length || new Set(refs.map(ref => ref.turn_id)).size !== refs.length) continue;
      refs.sort((a, b) => a.turn_id - b.turn_id);
      const value = refs.map(ref => ref.quote).join('；'), topic = item.topic.trim();
      if (value.length > 160 || !safeQuote(topic) || !keyOf(value).includes(keyOf(topic))) continue;
      outcomes[outcomes.length-1]='类型或许可不符';
      const classes = refs.map(ref => classify(ref.quote));
      if (item.kind === 'plan' && classes.some(state => state !== 'planned')) continue;
      if (item.kind === 'event' && classes.some(state => state !== 'occurred')) continue;
      if (item.kind === 'followup') {
        // Permission comes from the full user turn, never a model-selected fragment.
        const original=job.inputs.find(input=>input.id===item.id).text;
        if (!followupFrom(original) || keyOf(original)!==keyOf(value)) continue;
        if (sql("SELECT 1 FROM memory_events e JOIN event_sources s ON e.id=s.event_id WHERE e.kind='followup' AND s.turn_id=?").get(item.id)) {
          outcomes[outcomes.length-1]='重复'; continue;
        }
      }
      if (item.kind === 'summary' && (refs.length < 2 || classes.some(state => !state))) continue;
      const state = item.kind === 'plan' ? 'planned' : item.kind === 'followup' ? 'open' : 'occurred';
      if (insert({ kind: item.kind, topic: item.kind==='followup'?followupTopic(value):topic, value, tags: typeof item.tags === 'string' && safeQuote(item.tags) ? item.tags.slice(0, 80) : '',
        subject: refs.every(ref => participant(ref.quote) === participant(refs[0].quote)) ? participant(refs[0].quote) : 'unspecified', state }, refs)) { saved++; outcomes[outcomes.length-1]='新增'; }
      else outcomes[outcomes.length-1]='重复、已屏蔽或容量已满';
    }
    return saved;
  }
  function details(id) {
    const event = get(id);
    if (!event) throw new Error('这条相处记忆已不存在');
    return { ...event, sources: sources(id).map(({ turn_id, quote, at }) => ({ turn_id, quote, at })),
      audit: sql('SELECT action,at,version,source_turn FROM event_audit WHERE event_id=? ORDER BY id DESC LIMIT 12').all(id) };
  }
  function forget(id) {
    const event = get(id);
    if (!event) throw new Error('这条相处记忆已不存在');
    const refs = sources(id);
    const related = new Set(refs.flatMap(ref => sql('SELECT DISTINCT event_id FROM event_sources WHERE turn_id=?').all(ref.turn_id).map(row => row.event_id)));
    for (const relatedId of related) {
      const derived = get(relatedId); if (!derived) continue;
      invalidate(derived); block(derived.fingerprint);
      sql('DELETE FROM memory_events WHERE id=?').run(relatedId);
      sql('DELETE FROM event_audit WHERE event_id=?').run(relatedId);
      audit(derived, 'forgotten');
    }
    for (const ref of refs) { block(ref.turn_id + ':' + ref.quote); sql('UPDATE turns SET context_ok=0 WHERE id=?').run(ref.turn_id); forgetDerivedFacts(ref.turn_id); }
    cancelTopic(event.topic);
    return refs.map(ref => ref.turn_id);
  }
  function cancelTopic(topic) {
    for (const event of sql("SELECT * FROM memory_events WHERE kind='followup' AND state='open' AND instr(topic||value,?)>0").all(topic)) {
      invalidate(event); sql("UPDATE memory_events SET state='cancelled',version=version+1,updated_at=? WHERE id=?").run(clock(), event.id); index(get(event.id)); audit(get(event.id), 'cancelled');
    }
  }
  function edit(input) {
    const event = get(input.id);
    if (!event || input.version !== event.version) throw new Error('记录已变动，请重新打开再编辑');
    const topic = typeof input.topic === 'string' ? input.topic.trim() : '', value = typeof input.value === 'string' ? input.value.trim() : '';
    if (!topic || topic.length > 36 || !value || value.length > 160 || /\x00/.test(topic + value) || !states.includes(input.state)) throw new Error('请检查主题、内容和状态');
    let eventAt = event.kind === 'summary' ? event.event_at : input.eventAt === null || input.eventAt === '' ? null : Number(input.eventAt);
    if (event.kind === 'plan' && event.state !== 'completed' && input.state === 'completed' && eventAt === event.event_at && !input.dateConfirmed) eventAt = null;
    if (eventAt !== null && (!Number.isSafeInteger(eventAt) || !Number.isFinite(+new Date(eventAt)))) throw new Error('发生日期无效');
    const allowed = { event: ['occurred','cancelled'], plan: ['planned','completed','cancelled','expired'], followup: ['open','completed','cancelled','expired'], summary: ['occurred'] };
    if (!allowed[event.kind].includes(input.state)) throw new Error('状态不适合这类记录');
    invalidate(event);
    retireSummaries(event);
    for (const ref of sources(event.id)) { block(ref.turn_id + ':' + ref.quote); sql('UPDATE turns SET context_ok=0 WHERE id=?').run(ref.turn_id); forgetDerivedFacts(ref.turn_id); }
    const expiresAt = event.kind === 'plan' && input.state === 'planned' ? Math.max(clock(), (eventAt || clock()) + DAY) + 7 * DAY :
      event.kind === 'followup' && input.state === 'open' ? clock() + 4 * 3600000 : event.expires_at;
    const endAt = eventAt === event.event_at ? event.end_at : eventAt == null ? null : eventAt + DAY;
    sql(`UPDATE memory_events SET topic=?,value=?,subject=?,state=?,event_at=?,end_at=?,authority='manual-corrected',updated_at=?,version=version+1,
      attempted_at=CASE WHEN kind='followup' THEN ? ELSE attempted_at END,expires_at=? WHERE id=?`).run(topic, value, participant(value), input.state, eventAt, endAt, clock(), clock(), expiresAt, event.id);
    index(get(event.id)); audit(get(event.id), 'manual-corrected');
    cancelTopic(event.topic);
    return details(event.id);
  }
  function candidates(input, vector, conversation) {
    expire();
    const range = timeRange(input, clock()), conversationQuery = /聊(?:了|过|的)?什么|聊到|说过|谈过|对话/u.test(input);
    if (range.invalid) return { range, rows: [], explicit: true };
    const query = terms(input).slice(0, 32).map(token => '"' + token + '"').join(' OR ');
    const rows = new Map();
    if (query) sql(`SELECT e.* FROM event_index JOIN memory_events e ON e.id=event_index.rowid WHERE event_index MATCH ?
      ORDER BY bm25(event_index,5,2,1) LIMIT 24`).all(query).forEach((row, i) => rows.set(row.id, { ...row, rank: 1 / (8 + i) }));
    if (!range.explicit && conversation?.limit && /(?:你|当时|之前|后来|哪一?盆|哪一?只|哪一?个).{0,8}(?:看好|支持|喜欢|押|选|猜)|你押|你站/u.test(input)) {
      const pair=sql(`SELECT e.* FROM memory_events e JOIN event_sources s ON s.event_id=e.id JOIN turns t ON t.id=s.turn_id
        WHERE t.conversation=? AND t.context_ok=1 AND e.kind='followup' AND e.state IN ('open','completed') AND e.expires_at>?
        GROUP BY e.id ORDER BY e.updated_at DESC LIMIT 12`).all(conversation.conversation,clock())
        .filter(e=>namesReferenced(input,e.value) || /你(?:当时|之前)?(?:更)?(?:押|选|看好|支持)(?:了|的)?哪/u.test(input) && sharedPerspective(e,conversation));
      if (pair.length===1) rows.set(pair[0].id,{...pair[0],rank:1});
    }
    if (range.explicit) {
      const dated = conversationQuery ? sql(`SELECT * FROM memory_events WHERE kind='summary' AND event_at>=? AND end_at<=? ORDER BY id DESC LIMIT 20`).all(range.from, range.to) :
        sql("SELECT * FROM memory_events WHERE kind<>'summary' AND event_at>=? AND event_at<? AND COALESCE(end_at,event_at+1)<=? ORDER BY id DESC LIMIT 20").all(range.from, range.to, range.to);
      for (const row of dated) if (!rows.has(row.id)) rows.set(row.id, { ...row, rank: .04 });
    }
    if (vectorBlob(vector)) {
      const scores = [];
      for (const row of sql('SELECT e.*,v.embedding FROM event_vectors v JOIN memory_events e ON e.id=v.event_id AND e.version=v.version WHERE v.model=? ORDER BY e.id DESC LIMIT 1000').iterate(vectorModel)) {
        if (row.embedding.byteLength !== vectorSize * 4) continue;
        const bytes = Buffer.from(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength);
        let score = 0; for (let i = 0; i < vectorSize; i++) score += vector[i] * bytes.readFloatLE(i * 4);
        if (score >= .60 || score >= .48 && rows.has(row.id)) scores.push({ ...row, score });
      }
      scores.sort((a, b) => b.score - a.score).slice(0, 6).forEach((row, i) => rows.set(row.id, { ...row, rank: (rows.get(row.id)?.rank || 0) + .84 / (8 + i) }));
    }
    const named = [...rows.values()].filter(row => mentions(input, row));
    const focusRows = !named.length && referring(input) ? focus(conversation, eventRows()) : [];
    if (focusRows.length === 1) {
      const [row] = focusRows;
      rows.set(row.id, { ...row, rank: 1 });
    }
    const explicit = range.explicit || focusRows.length > 0 || /记得|之前|以前|回忆|哪天|那天|做过|聊过|发生过|怎么样|进展|结果/u.test(input);
    const wantPlans = /计划|打算|准备|还要|安排/u.test(input);
    const wantResults = /结果|完成|做了什么|发生|后来|最后|做过/u.test(input);
    const score = row => row.rank + (mentions(input, row) ? .3 : 0) +
      (wantPlans && row.state === 'planned' || wantResults && ['occurred', 'completed'].includes(row.state) ? .045 : 0);
    return { range, explicit, rows: [...rows.values()].filter(row => {
      if (unavailable(row)) return false;
      if (focusRows.length === 1 && row.id !== focusRows[0].id) return false;
      if (named.length && !mentions(input, row)) return false;
      if (!explicit && row.last_mentioned_at && clock() - row.last_mentioned_at < 10 * 60000) return false;
      if (!range.explicit) return row.kind !== 'summary' || conversationQuery;
      return row.kind === 'summary' ? conversationQuery && row.event_at >= range.from && row.end_at <= range.to :
        !conversationQuery && row.event_at != null && row.event_at >= range.from && row.event_at < range.to && (row.end_at || row.event_at + 1) <= range.to;
    }).sort((a, b) => score(b) - score(a) || b.updated_at - a.updated_at || b.id - a.id) };
  }
  function sharedPerspective(event,scope) {
    if (event.kind!=='followup' || !scope?.limit || event.expires_at<=clock() || event.authority!=='user-said') return;
    const rows=sql(`SELECT t.id,t.question,t.answer,d.turn_id AS deliveryId
      FROM event_sources s JOIN turns t ON t.id=s.turn_id LEFT JOIN turn_delivery d ON d.turn_id=t.id
      WHERE s.event_id=? AND t.context_ok=1 AND t.conversation=? ORDER BY t.id LIMIT 2`).all(event.id,scope.conversation);
    const source=rows[0];
    if (!source || !source.question.includes(event.value)) return;
    const quote=source.deliveryId && sharedView(source.question,source.answer);
    const outcome=rows[1]?.question;
    if (quote && safeQuote(quote) || outcome && safeQuote(outcome)) return {
      ...(quote && safeQuote(quote) ? {大肥鱼说过:quote} : {}),
      ...(outcome && safeQuote(outcome) ? {主人后来补充:outcome} : {}),
    };
  }
  function pack(event,scope) {
    const date = stamp => new Date(stamp).toLocaleDateString('sv-SE');
    const dateText = event.event_at == null ? '时间未确认' : event.end_at && event.end_at - event.event_at > DAY ? `${date(event.event_at)}至${date(event.end_at - 1)}（仅范围）` : date(event.event_at);
    return { ...sharedPerspective(event,scope), 编号: event.id, 主题: event.topic, 类型: labels[event.kind], 状态: event.kind === 'summary' ? '聊过的原话' : labels[event.state], 日期: dateText,
      日期含义: event.kind === 'summary' ? '对话日期' : event.kind === 'plan' && event.state !== 'completed' ? '计划日期' : '发生日期',
      内容: event.value, 参与: event.subject === 'companion' ? '主人与大肥鱼（主人自述）' : event.subject === 'shared' ? '原话中的我们，成员未确认' : event.subject === 'user' ? '主人自述' : '参与者未确认',
      确认: event.authority === 'user-said' ? '主人自述' : '主人更正', 出处: sources(event.id).slice(-3).map(ref => ({ 轮次: ref.turn_id, 日期: date(+new Date(ref.at)) })) };
  }
  return {
    observe, ingest, details, get, route, applyCommand,
    forget: id => transaction(() => forget(id)), edit: input => transaction(() => edit(input)),
    beforeDeleteTurn(id) { for (const row of sql('SELECT DISTINCT event_id FROM event_sources WHERE turn_id=?').all(id)) if (get(row.event_id)) forget(row.event_id); forgetDerivedFacts(id); },
    cancelTopic,
    list({ query = '', before, from, to, kind = '' } = {}) {
      expire();
      const rows = sql(`SELECT * FROM memory_events WHERE (? IS NULL OR id<?) AND instr(lower(topic||value),?)>0
        AND (?='' OR kind=?) AND (? IS NULL OR event_at>=?) AND (? IS NULL OR COALESCE(end_at,event_at+1)<=?) ORDER BY id DESC LIMIT 31`)
        .all(before ?? null, before ?? null, String(query).toLowerCase().slice(0, 120), kinds.includes(kind) ? kind : '', kinds.includes(kind) ? kind : '', from ?? null, from ?? null, to ?? null, to ?? null);
      return { items: rows.slice(0, 30), next: rows.length > 30 ? rows[29].id : null };
    },
    recall(input, vector, budget = 480, conversation) {
      const found = candidates(input, vector, conversation), selected = [], refs = [];
      for (const row of found.rows) {
        const item = pack(row,conversation);
        if (estimateTokens(JSON.stringify([...selected, item])) > budget) continue;
        selected.push(item); refs.push({ id: row.id, version: row.version }); if (selected.length === 2) break;
      }
      return { context: selected.length ? JSON.stringify(selected) : '', refs, range: found.range };
    },
    references(turn) {
      return sql(`SELECT e.id,e.topic,e.value,e.version,e.authority FROM turn_events t JOIN memory_events e ON e.id=t.event_id
        WHERE t.turn_id=? AND e.state NOT IN ('cancelled','expired') ORDER BY e.id DESC LIMIT 2`).all(turn).map(event => ({
        ...event, sources: sources(event.id).slice(event.authority === 'user-corrected' ? -1 : -3)
          .map(({ turn_id, quote, at }) => ({ turn_id, quote, at })),
      }));
    },
    link(turn, refs) { for (const ref of refs || []) {
      // A result supplied by this very turn advanced the version. Keep its
      // citation, but never adopt a stale reference from a different turn.
      if (get(ref.id)?.version !== ref.version && !sources(ref.id).some(s=>s.turn_id===turn)) sql('UPDATE turns SET context_ok=0 WHERE id=?').run(turn);
      else sql('INSERT OR IGNORE INTO turn_events VALUES(?,?)').run(turn, ref.id);
    } },
    mentioned(refs, text) { for (const ref of refs || []) {
      const event = get(ref.id); if (event?.version === ref.version && keyOf(text).includes(keyOf(event.topic))) sql('UPDATE memory_events SET last_mentioned_at=? WHERE id=?').run(clock(), ref.id);
    } },
    pendingVectors() { return sql(`SELECT e.*, 'event' AS entity FROM memory_events e LEFT JOIN event_vectors v ON v.event_id=e.id AND v.version=e.version AND v.model=?
      WHERE v.event_id IS NULL ORDER BY e.id DESC LIMIT 6`).all(vectorModel); },
    hasVectors() { return Boolean(sql('SELECT 1 FROM event_vectors WHERE model=? LIMIT 1').get(vectorModel)); },
    saveVector(event, values) { const live = get(event.id), blob = vectorBlob(values); if (blob && live?.version === event.version)
      sql('INSERT INTO event_vectors VALUES(?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET model=excluded.model,embedding=excluded.embedding,version=excluded.version').run(event.id, vectorModel, blob, event.version); },
    status() { return { events: sql('SELECT COUNT(*) AS n FROM memory_events').get().n, eventsIndexed: sql('SELECT COUNT(*) AS n FROM event_vectors WHERE model=?').get(vectorModel).n }; },
    followups() { expire(); return sql("SELECT * FROM memory_events WHERE kind='followup' AND state='open' AND attempted_at IS NULL AND expires_at>? ORDER BY id LIMIT 4").all(clock()).map(event => ({
      key: `event:${event.id}:${event.version}`, kind: 'followup', title: event.topic, evidence: event.value,
      sourceTurn: sources(event.id)[0]?.turn_id, dueAt: onEveningReturn(event.value)
        ? Math.max(event.recorded_at+1,new Date(event.recorded_at).setHours(18,0,0,0))
        : +new Date(sources(event.id)[0]?.at) + 15 * 60000, expiresAt: event.expires_at,
    })); },
    permissionForSource(id) { return sql("SELECT e.id,e.state,e.attempted_at FROM memory_events e JOIN event_sources s ON s.event_id=e.id WHERE s.turn_id=? AND e.kind='followup' ORDER BY e.id DESC LIMIT 1").get(id); },
    validCandidate(candidate) {
      if (!String(candidate.source_key || candidate.key).startsWith('event:')) return true;
      const [, id, version] = (candidate.source_key || candidate.key).split(':').map(Number);
      const event = get(id);
      if (!event || event.version!==version || event.state!=='open' || event.expires_at<=clock()) return false;
      const origin=sql('SELECT t.id FROM event_sources s JOIN turns t ON t.id=s.turn_id WHERE s.event_id=? AND t.context_ok=1 ORDER BY t.id LIMIT 1').get(id);
      const expected=candidate.source_turn ?? candidate.sourceTurn;
      return Boolean(origin && (expected==null || expected===origin.id));
    },
    attempt(candidate) { const key = String(candidate.source_key || candidate.key); if (!key.startsWith('event:')) return;
      const [, id] = key.split(':').map(Number); if (id) sql('UPDATE memory_events SET attempted_at=? WHERE id=?').run(clock(), id); },
    evidence(candidate) { const key = String(candidate.source_key || candidate.key); if (!key.startsWith('event:')) return [];
      const [, id] = key.split(':').map(Number); const event = get(id); if (!event) return [];
      return candidates(event.topic, null).rows.filter(row => row.id !== id && row.kind === 'event' && row.state === 'occurred').slice(0, 1).map(pack); },
  };
}
module.exports = { createEventMemory };

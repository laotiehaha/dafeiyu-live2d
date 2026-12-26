'use strict';

const { latestIdea,pairUpdate }=require('./generated/relationship');
const { mkdirSync, existsSync, statSync } = require('node:fs');
const { dirname } = require('node:path');
const { createHash } = require('node:crypto');
const { backupBeforeEvents } = require('./memory-backup');
const { createEventMemory } = require('./memory-events');
const { openHabits, cues } = require('./companionship-habits');
const { followupFinished, safeQuote, classify, keyOf, followupTopic } = require('./memory-event-rules');
const { followupFrom, parseProactiveDirective } = require('./proactive');

const DISPLAY_TURNS = 60;
const DEFAULT_RECENT_TURNS = 6;
const MAX_RECENT_TURNS = 12;
const RECENT_BUDGET = 1200;
const RECALL_BUDGET = 480;
const HANDOFF_BUDGET = 240;
const HANDOFF_MAX_AGE = 30 * 60_000;
const HANDOFF_LOOKBACK = 8;
const VECTOR_MODEL = 'bge-small-zh-v1.5-int8-75c43b0';
const VECTOR_SIZE = 512;
const AUTO_BATCH = 20;
const AUTO_DAILY = 2;
const AUTO_PARTIAL_QUIET_MS = 5 * 60000;
const AUTO_COOLDOWN_MS = 10 * 60000;
const dailyLimitOf = value => Number.isInteger(value) && value >= 1 && value <= 100 ? value : AUTO_DAILY;
const recentTurnsOf = value => Number.isInteger(value) && value >= 0 && value <= MAX_RECENT_TURNS ? value : DEFAULT_RECENT_TURNS;
const sensitive = /密码|口令|验证码|密钥|身份证|银行卡|手机号|详细住址|pass(?:word|code)|api[ _-]?key|bearer\s|sk-[\w-]{12,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{7,}/iu;
const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const common = new Set('你 我 他 她 它 的 是 在 了 吗 啊 呀 呢 什么 怎么 怎么样 最近 以前 今天 还是 一下 那个 这个 记得 知道 告诉 我叫 什么名字 to the is my me you a and'.split(' '));
const nameAliases = ['名字', '姓名', '昵称', '叫法', '用户称呼', '用户姓名', '用户昵称', '用户名字'];
const relationshipTopics = ['称呼', '相处偏好'];
const profileKeys = ['name', 'preferences'];
const isBriefSocial = text => /^(?:你好[呀啊]?|早上好|早安|晚安|谢谢[你呀啊]?)[！!。]*$/u.test(text.trim());
const isExtractionFiller = text => isBriefSocial(text) ||
  /^(?:嗯+|哦+|啊+|好[的呀啊]?|对的?|是的|行吧?|知道了|明白了)[。！!…，,、\s]*$/u.test(text.trim());

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function terms(text) {
  const normalized = normalize(text);
  const tokens = new Set();
  const add = token => {
    if (token.length >= 2 && !common.has(token)) tokens.add(token);
  };
  for (const { segment, isWordLike } of words.segment(normalized)) {
    if (isWordLike) for (const token of segment.match(/[\p{L}\p{N}]+/gu) || []) add(token);
  }
  for (const run of normalized.match(/\p{Script=Han}{2,}/gu) || []) {
    const letters = [...run];
    for (let i = 1; i < letters.length; i++) add(letters[i - 1] + letters[i]);
  }
  return [...tokens];
}

function field(value, label, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max || /\x00/.test(text)) throw new Error(`${label}请填写 1～${max} 字`);
  return text;
}

function factKey(topic) {
  const key = normalize(topic);
  return nameAliases.includes(key) ? '称呼' : key;
}

function idOf(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('记录编号无效');
  return value;
}

function memoryCommand(input) {
  const text = input.trim();
  const name = text.match(/^(?:请)?(?:记住[：:，,\s]*我叫|(?:以后|从今以后)[，,\s]*(?:请)?叫我)([^\r\n，,。！？!?]{1,36})[。！!]?$/u);
  if (name) return { action: 'remember', topic: '称呼', value: name[1] };
  const pair = text.match(/^(?:请)?(记住|改成)[：:，,\s]+([^=＝\r\n：:]+)[=＝：:]([\s\S]+)$/u);
  if (pair) return { action: pair[1] === '记住' ? 'remember' : 'update', topic: pair[2], value: pair[3] };
  const update = text.match(/^(?:请)?把([^\r\n。！？!?]{1,48}?)改成([^\r\n。！？!?]{1,120})[。！!]?$/u);
  if (update) return { action: 'update', topic: update[1], value: update[2], ifKnown: true };
  const forget = text.match(/^(?:请)?(?:忘掉|忘记)[：:，,\s]*([^\r\n。！？!?]{1,48})[。！!]?$/u);
  if (forget) return { action: 'forget', topic: forget[1] };
  const explicit = text.match(/^(?:请)?记住(?:[：:，,\s]+|(?=我(?:喜欢|不喜欢|正在|想|有)))([^\r\n]{1,120})$/u);
  if (explicit && !/[？?]$/.test(explicit[1])) {
    const value = explicit[1].replace(/[。！!]$/, '').trim();
    if (value) return { action: 'remember', topic: value.slice(0, 48), value };
  }
  return null;
}

function estimateTokens(text) {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 2);
}

const closeTopic = /^(?:(?:好[了的]?|那就)[，,\s]*)?(?:换(?:个|一[个下])?话题|这(?:个|件事)先不聊|(?:不用|不要|别)再?(?:聊|说|继续)|(?:这(?:个|件事))?(?:到此为止|就聊到这|先到这|聊完了)|算了(?:[，,。！!]|$))/u;

function optionCue(text) {
  const ref=text.match(/^(?:那|刚才|说说|再讲讲|你觉得|你更喜欢|我想看|我想听)*(第[一二三四五六七八九十0-9]{1,2}|哪)([个束项种条款只盆支件位本张套份部])(?:呢|怎么样|如何|好看|好|更好|比较好|说说看)?[，。!?？！…]*$/u);
  return ref && { ordinal:ref[1], unit:ref[2] };
}
function continuationCue(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text || closeTopic.test(text) || sensitive.test(text) || /^(?:请)?(?:别记|不要记|不用记|忘掉|忘记)/u.test(text)) return null;
  const option=optionCue(text);
  if (option) return {terms:[],earlier:false,option};
  const cue = text.match(/^(?:(?:那就|那|嗯|好|然后|我们)[，,\s]*)*(?:(?:继续|接着)(?:聊|讲|说|做|看)?|说下去|讲下去|(?:你)?(?:刚才|刚刚|上面|前面|之前)(?:说的|提到的|那个|那件|没聊完的|聊到哪|第)|第[一二三四五六七八九十\d]+[个条项步点](?:呢|怎么))/u);
  if (!cue) return null;
  const query = text.slice(cue[0].length).replace(/我们|刚才|刚刚|上面|前面|之前|那个|这个|那件|这件|没聊完|的话题|话题|问题|说下去|讲下去|方案|怎么做|聊聊|一下|再说/gu, '');
  return { terms: terms(query), earlier: /刚才|刚刚|上面|前面|之前|没聊完/u.test(text) };
}

const privatePassage = text => sensitive.test(text) || /[\x00-\x08]/u.test(text);

function shortPassages(text, limit) {
  if (privatePassage(text)) return [];
  return (text.match(/[^。！？!?；;\r\n]+[。！？!?；;]?/gu) || [])
    .map(part => part.trim()).filter(part => part.length >= 4 && part.length <= limit);
}

function handoffNotes(rows, kept, cue, at, included) {
  const related = text => {
    if (!cue.terms.length) return false;
    const available = new Set(terms(text));
    const overlap = cue.terms.filter(term => available.has(term));
    return overlap.length >= 2 || overlap.some(term => term.length >= 3);
  };
  if (kept.some(row => closeTopic.test(row.question) || related(row.question))) return '';
  const linked = kept.length > 0 && continuationCue(kept[0].question);
  const notes = [];
  for (const row of rows) {
    if (at - Date.parse(row.at) >= HANDOFF_MAX_AGE || closeTopic.test(row.question)) break;
    const matches = related(row.question);
    const immediate = kept.length === 0 && row === rows[0] && (!cue.terms.length || matches);
    const deferred = !cue.terms.length && cue.earlier && /再聊|接着聊/u.test(row.question) && followupFrom(row.question);
    const earlierAnchor = !cue.terms.length && linked && !notes.length && !continuationCue(row.question);
    if (!immediate && !deferred && !earlierAnchor && !matches) continue;
    const original = row.question.trim();
    if (!original || privatePassage(original) || /^(?:请)?(?:别记|不要记|不用记|忘掉|忘记)/u.test(original)) continue;
    const questions = shortPassages(row.question, 80);
    const prefix = [...original].slice(0, 64).join('');
    const question = questions.find(related) || questions[0] || (prefix === original ? prefix : prefix + '…');
    const replies = shortPassages(row.answer, 84);
    let reply = replies.find(related) || replies.at(-1);
    if (cue.option) {
      if (!immediate || privatePassage(row.answer)) break;
      const {ordinal,unit}=cue.option;
      const matches = [...row.answer.matchAll(/第[一二三四五六七八九十0-9]{1,2}[个束项种条款只盆支件位本张套份部][^。！？!?；;\n]{0,38}/gu)]
        .map(m=>m[0]).filter(s=>s.includes(unit) && !privatePassage(s));
      reply = ordinal==='哪' ? matches.slice(0,3).join('。') : matches.find(s=>s.startsWith(ordinal+unit));
      if (!reply) break;
    }
    const note = { 问过: question };
    if (reply && estimateTokens(JSON.stringify([...notes, { ...note, 回复片段: reply }])) <= HANDOFF_BUDGET) note.回复片段 = reply;
    if (estimateTokens(JSON.stringify([...notes, note])) > HANDOFF_BUDGET) continue;
    included.push(row.id);
    notes.push(note);
    if (notes.length === 2 || immediate) break;
  }
  return notes.length ? JSON.stringify(notes.reverse()) : '';
}

function sourceSentence(text, value) {
  const phrase = text => text.trim().replace(/[。！？!?；;]+$/u, '').trim();
  const wanted = phrase(value);
  // Check attribution against the whole turn, but allow a separate stable sentence beside a temporary request.
  const indirect=/开玩笑|逗你|举例|反例|转述|说错了|更正|(?:同事|朋友|同学|家人|妈妈|爸爸|别人)说|[“”「」"]|我(?:并不|不是|没有|不再|没说)/u;
  const temporary=/今晚|这几天|这几轮|这条回复|这轮|这次|这一轮|这会儿|目前|眼下|此刻|先别|我现在|我刚|我最近有点|我(?:正在|想先|先要)/u;
  const mood=/(?:我|自己)(?:最近|现在|此刻)?(?:很|有点|好|太|特别)?(?:开心|难过|伤心|生气|害羞|兴奋|疲惫|累|困|烦|焦虑|孤独|紧张|委屈|低落|难受|失落)/u;
  if (cues(value).length || indirect.test(text) || temporary.test(value) || mood.test(value) ||
      /我(?:的)?(?:朋友|同事|同学|家人|妈妈|爸爸)/u.test(value)) return false;
  return Boolean(wanted) && safeQuote(value) && !classify(value) && !followupFrom(value) && /^(?:我|本人|咱|i\b|my\b)/iu.test(value) && [...text.matchAll(/([^。！？!?；;\r\n]+)([。！？!?；;]|$)/gu)]
    .some(([, line, ending]) => ending !== '？' && ending !== '?' && phrase(line) === wanted) &&
    !/曾经|以前|我朋友|他说|她说|假设|开玩笑|今天|明天|昨天|去年|后天|下周|明年|刚才|暂时|不再/u.test(value);
}

function vectorBlob(values) {
  if (!Array.isArray(values) || values.length !== VECTOR_SIZE || values.some(value => !Number.isFinite(value))) return null;
  const data = Buffer.alloc(VECTOR_SIZE * 4);
  values.forEach((value, i) => data.writeFloatLE(value, i * 4));
  return data;
}

function dayKey(time = Date.now()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(time));
}

function messagesOf(turn) {
  const answer = { role: 'assistant', content: turn.answer };
  if (!turn.question) return [{ ...answer, origin: 'screen-auto' }];
  if (turn.deliveryId) answer.deliveryId = turn.deliveryId;
  if (turn.sources) answer.sources = JSON.parse(turn.sources);
  return [{ role: 'user', content: turn.question }, answer];
}

function openMemory(filename, { clock = Date.now, eventsEnabled = () => true } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const existed = filename !== ':memory:' && existsSync(filename) && statSync(filename).size > 0;
  const db = new DatabaseSync(filename);
  const stmt = sql => db.prepare(sql);
  let transactionDepth = 0, eventMemory, habits;
  const transaction = fn => {
    const level = transactionDepth, savepoint = 'memory_' + level;
    db.exec(level ? 'SAVEPOINT ' + savepoint : 'BEGIN IMMEDIATE');
    transactionDepth++;
    try {
      const result = fn();
      db.exec(level ? 'RELEASE ' + savepoint : 'COMMIT');
      return result;
    } catch (error) {
      db.exec(level ? 'ROLLBACK TO ' + savepoint : 'ROLLBACK');
      if (level) db.exec('RELEASE ' + savepoint);
      throw error;
    } finally { transactionDepth--; }
  };
  let migrationBackup, context, recentUsage;
  try {
    migrationBackup = backupBeforeEvents(db, filename, existed);
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS conversations (id INTEGER PRIMARY KEY, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT, conversation INTEGER NOT NULL REFERENCES conversations(id),
        question TEXT NOT NULL, answer TEXT NOT NULL, sources TEXT, at TEXT NOT NULL,
        voice INTEGER NOT NULL, context_ok INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS turns_conversation ON turns(conversation, id);
      CREATE TABLE IF NOT EXISTS facts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, topic TEXT NOT NULL, value TEXT NOT NULL,
        tags TEXT NOT NULL, source TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fact_index USING fts5(topic, tags, content, tokenize='unicode61');
      CREATE TABLE IF NOT EXISTS turn_facts (
        turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
        PRIMARY KEY(turn_id, fact_id)
      );
      CREATE INDEX IF NOT EXISTS turn_facts_fact ON turn_facts(fact_id);
      CREATE TABLE IF NOT EXISTS memory_vectors (
        fact_id INTEGER PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE,
        model TEXT NOT NULL, embedding BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS extraction_report (id INTEGER PRIMARY KEY, detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_auto_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, at INTEGER NOT NULL,
        state TEXT NOT NULL, saved INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS memory_auto_blocked (hash TEXT PRIMARY KEY);
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  const now = () => new Date(clock()).toISOString();
  const newConversation = () => Number(stmt('INSERT INTO conversations(at) VALUES (?)').run(now()).lastInsertRowid);
  let conversation = stmt('SELECT id FROM conversations ORDER BY id DESC LIMIT 1').get()?.id;
  if (conversation === undefined) conversation = newConversation();

  const byId = id => stmt('SELECT * FROM facts WHERE id = ?').get(idOf(id));
  const byTopic = topic => stmt('SELECT * FROM facts WHERE key = ?').get(factKey(topic));
  const searchText = value => typeof value === 'string' ? value.trim().slice(0, 120).toLowerCase() : '';
  const page = (rows, size) => ({ items: rows.slice(0, size), next: rows.length > size ? rows[size - 1].id : null });
  const hash = text => createHash('sha256').update(normalize(text).replace(/[。！？!?；;]+$/u, '')).digest('hex');
  const block = text => stmt('INSERT OR IGNORE INTO memory_auto_blocked(hash) VALUES (?)').run(hash(text));
  const isBlocked = text => Boolean(stmt('SELECT 1 FROM memory_auto_blocked WHERE hash=?').get(hash(text)));

  function invalidate(fact) {
    // 已引用这条记忆的问答，以及原文含旧值的问答，退出对话上下文，存档仍可查看。
    stmt(`UPDATE turns SET context_ok = 0 WHERE context_ok = 1 AND
      (id IN (SELECT turn_id FROM turn_facts WHERE fact_id = ?) OR
       instr(lower(question), ?) > 0 OR instr(lower(answer), ?) > 0)`)
      .run(fact.id, fact.value.toLowerCase(), fact.value.toLowerCase());
    stmt("UPDATE turns SET context_ok=0 WHERE id IN (SELECT turn_id FROM turn_delivery WHERE instr(lower(draft),?)>0)").run(fact.value.toLowerCase());
    stmt('DELETE FROM turn_facts WHERE fact_id = ?').run(fact.id);
    stmt('DELETE FROM turn_recall WHERE fact_id = ?').run(fact.id);
    block(fact.value);
    eventMemory?.cancelTopic(fact.topic);
  }

  function saveFact(input, source = 'manual', existing = input?.id == null ? null : byId(input.id), sourceTurn) {
    const topic = field(input?.topic, '主题', 48);
    const value = field(input?.value, '记忆内容', 120);
    const tags = typeof input.tags === 'string' ? input.tags.trim() : '';
    if (tags.length > 100) throw new Error('检索词最多 100 字');
    if (input.id != null && !existing) throw new Error('这条记忆已不存在');
    if (input.expectedAt && input.expectedAt !== existing?.at) throw new Error('这条记忆刚有变动，请重新打开后再编辑');
    const key = factKey(topic);
    const same = byTopic(topic);
    if (same && same.id !== existing?.id) throw new Error('已有同主题的记忆，请编辑原记录');
    const at = now();
    return transaction(() => {
      let id;
      if (existing) {
        id = existing.id;
        if (existing.value !== value || existing.key !== key) invalidate(existing);
        stmt('UPDATE facts SET key=?, topic=?, value=?, tags=?, source=?, at=? WHERE id=?')
          .run(key, topic, value, tags, source, at, id);
        stmt('DELETE FROM fact_index WHERE rowid=?').run(id);
        stmt('DELETE FROM memory_vectors WHERE fact_id=?').run(id);
      } else {
        id = Number(stmt('INSERT INTO facts(key, topic, value, tags, source, at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(key, topic, value, tags, source, at).lastInsertRowid);
      }
      const searchTopic = key === '称呼' ? [topic, key, ...nameAliases, '怎么称呼'].join(' ') : topic;
      stmt('INSERT INTO fact_index(rowid, topic, tags, content) VALUES (?, ?, ?, ?)')
        .run(id, terms(searchTopic).join(' '), terms(tags).join(' '), terms(value).join(' '));
      if (sourceTurn) {
        stmt('INSERT INTO turn_facts VALUES (?,?)').run(sourceTurn, id);
        stmt('INSERT OR IGNORE INTO fact_sources VALUES (?,?)').run(id, sourceTurn);
      }
      return { id, topic, value, tags, source, at };
    });
  }

  function forgetFact(id) {
    const fact = byId(id);
    if (!fact) throw new Error('这条记忆已不存在');
    transaction(() => {
      invalidate(fact);
      block(fact.key);
      stmt('DELETE FROM fact_index WHERE rowid=?').run(fact.id);
      stmt('DELETE FROM facts WHERE id=?').run(fact.id);
    });
    return fact;
  }

  const relationshipFacts = () => relationshipTopics.map(byTopic);
  const isConfirmed = fact => fact?.source === 'manual' || fact?.source === 'chat';
  const profileRevision = facts => createHash('sha256').update(JSON.stringify(facts)).digest('hex');
  function profile() {
    const facts = relationshipFacts();
    return {
      revision: profileRevision(facts),
      values: Object.fromEntries(profileKeys.map((key, i) => [key, isConfirmed(facts[i]) ? facts[i].value : ''])),
      habits: habits.snapshot(),
    };
  }

  function saveProfile(input) {
    const values = profileKeys.map((key, i) => {
      if (typeof input?.values?.[key] !== 'string') throw new Error('请填写有效的档案内容');
      return input.values[key].trim() ? field(input.values[key], relationshipTopics[i], 120) : '';
    });
    return transaction(() => {
      const facts = relationshipFacts();
      if (input.revision !== profileRevision(facts)) throw new Error('档案刚有变动，请重新载入后再保存');
      const removed = [];
      let changed = false;
      for (const [i, value] of values.entries()) {
        const fact = facts[i];
        if (value && (!isConfirmed(fact) || fact.value !== value)) {
          saveFact({ topic: fact?.topic || relationshipTopics[i], value, tags: fact?.tags }, 'manual', fact);
          changed = true;
        } else if (!value && isConfirmed(fact)) {
          forgetFact(fact.id);
          removed.push(fact.topic);
          changed = true;
        }
      }
      return { ...profile(), changed, removed };
    });
  }

  function forgetDerivedFacts(turn) {
    for (const row of stmt("SELECT f.id FROM facts f JOIN fact_sources s ON s.fact_id=f.id WHERE s.turn_id=? AND f.source='auto'").all(turn)) forgetFact(row.id);
  }
  try {
    eventMemory = createEventMemory(db, { transaction, now, terms, estimateTokens, vectorBlob,
      vectorModel: VECTOR_MODEL, vectorSize: VECTOR_SIZE, forgetDerivedFacts });
    context = require('./memory-context').openContext(db, transaction, terms);
    habits = openHabits(db, { clock, transaction, getConversation: () => conversation });
  } catch (error) { db.close(); throw error; }
  const epoch = () => stmt("SELECT value FROM memory_meta WHERE key='event_epoch'").get()?.value || 0;
  const bumpEpoch = () => stmt("INSERT INTO memory_meta VALUES('event_epoch',1) ON CONFLICT(key) DO UPDATE SET value=value+1").run();

  const cursor = () => stmt("SELECT value FROM memory_meta WHERE key='auto_cursor'").get()?.value || 0;
  const saveCursor = id => stmt("INSERT INTO memory_meta VALUES ('auto_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(id);
  const queue = () => stmt('SELECT COUNT(*) AS n, MAX(at) AS latest FROM turns WHERE id>? AND context_ok=1').get(cursor());
  const daily = () => stmt('SELECT COUNT(*) AS n FROM memory_auto_jobs WHERE day=?').get(dayKey(clock())).n;
  const reportBatch = (job, state, facts = [], events = []) => {
    const detail={at:clock(),state,rows:job.rows,inputs:job.inputs.length,filtered:job.filtered,
      habits:habits.report(job.from,job.last),facts,events,overflow:job.overflow||0,eventsOn:job.events && eventsEnabled()};
    stmt('INSERT OR REPLACE INTO extraction_report VALUES(1,?)').run(JSON.stringify(detail));
  };
  const latestJob = () => stmt('SELECT at,state,saved FROM memory_auto_jobs ORDER BY id DESC LIMIT 1').get();
  function nextAutoAt(pending, last, allowPartial) {
    if (!pending.n || (!allowPartial && pending.n < AUTO_BATCH)) return null;
    const quietUntil = pending.n < AUTO_BATCH ? (Date.parse(pending.latest) || 0) + AUTO_PARTIAL_QUIET_MS : 0;
    return Math.max(quietUntil, last ? last.at + AUTO_COOLDOWN_MS : 0);
  }
  stmt("UPDATE memory_auto_jobs SET state='failed' WHERE state='running'").run();

  return {
    close: () => db.close(),
    migrationBackup, migrationReport: context.report,
    recentUsage: () => recentUsage,
    progress: (id, progress, state) => transaction(() => context.progress(idOf(id), progress, state)),
    dismissResume: () => context.dismiss(conversation),
    resume: (input, limit) => context.resume(conversation, input, recentTurnsOf(limit), clock(), HANDOFF_MAX_AGE),
    startConversation() { conversation = newConversation(); recentUsage = undefined; },
    current() {
      return stmt('SELECT turns.*,d.turn_id AS deliveryId FROM turns LEFT JOIN turn_delivery d ON turns.id=d.turn_id WHERE conversation=? ORDER BY id DESC LIMIT ?')
        .all(conversation, DISPLAY_TURNS).reverse().flatMap(messagesOf);
    },
    recent(limit, followup, track = false, allowIdea = false) {
      const selected = [];
      let used = 0;
      const count = recentTurnsOf(limit);
      const cue = count && continuationCue(followup);
      const latest = stmt('SELECT * FROM turns WHERE conversation=? AND context_ok=1 AND length(answer)>0 ORDER BY id DESC LIMIT ?')
        .all(conversation, count + (cue ? HANDOFF_LOOKBACK : 0));
      for (const turn of latest.slice(0, count)) {
        used += estimateTokens(turn.question + turn.answer) + 12;
        if (used > RECENT_BUDGET) break;
        selected.unshift(turn);
      }
      const turnIds = selected.map(turn => turn.id);
      const handoff = cue && handoffNotes(latest.slice(selected.length, selected.length + HANDOFF_LOOKBACK), selected, cue, clock(), turnIds);
      let idea;
      if (allowIdea && count && !handoff && followup && !privatePassage(followup) && !closeTopic.test(followup)) {
        const scope=stmt(`SELECT t.id,t.question,t.answer,t.context_ok,t.at,d.turn_id AS deliveryId FROM turns t
          LEFT JOIN turn_delivery d ON t.id=d.turn_id WHERE t.conversation=? AND t.question<>'' ORDER BY t.id DESC LIMIT ?`)
          .all(conversation,HANDOFF_LOOKBACK);
        const source=latestIdea(scope,followup,clock(),HANDOFF_MAX_AGE);
        if (source && safeQuote(source.idea) && source.options.every(name=>!privatePassage(name))) {
          idea={候选:source.options,原话:source.idea};
          if (!turnIds.includes(source.id)) turnIds.push(source.id);
        }
      }
      const marks = turnIds.map(() => '?').join(',');
      const ids = turnIds.length ? stmt(`SELECT DISTINCT fact_id FROM turn_facts WHERE turn_id IN (${marks})`)
        .all(...turnIds).map(row => row.fact_id) : [];
      const lastIds = turnIds.length ? stmt('SELECT fact_id FROM turn_facts WHERE turn_id=?').all(Math.max(...turnIds)).map(row => row.fact_id) : [];
      const lastTurnAt = latest[0]?.at;
      if (track) recentUsage = { limit: count, count: selected.length, budget: RECENT_BUDGET, truncated: used > RECENT_BUDGET };
      return { messages: selected.flatMap(messagesOf), ids, turnIds, lastIds, lastTurnAt: count ? lastTurnAt : undefined, ...(handoff ? { handoff } : {}), ...(idea?{idea}: {}) };
    },
    record(question, answer, sources, { voice = false, command = false, interlude = false, eventHandled = false, recalled = [], recalledEvents = [], history, delivery } = {}) {
      return transaction(() => {
        const id = Number(stmt('INSERT INTO turns(conversation,question,answer,sources,at,voice,context_ok) VALUES (?,?,?,?,?,?,?)')
          .run(conversation, question, answer, sources ? JSON.stringify(sources) : null, now(), Number(voice), Number(!command)).lastInsertRowid);
        if (command && interlude) context.interlude(id);
        else context.dismissPrevious(conversation,id);
        if (!command) habits.observe(id, question);
        if (!command) context.associate(id,question,answer,recalled,history);
        if (!command && delivery) context.progress(id,delivery,'playing',answer);
        if (!eventHandled) eventMemory.observe(stmt('SELECT * FROM turns WHERE id=?').get(id), eventsEnabled());
        eventMemory.link(id, recalledEvents);
        return id;
      });
    },
    routeEvent(input, limit) { return eventsEnabled() ? eventMemory.route(input, {conversation, limit: recentTurnsOf(limit)}) : null; },
    recordEventAction(change, question, voice) {
      return transaction(() => {
        const { event, action, date } = change;
        const day = stamp => new Date(stamp).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
        const when = date && (date.to - date.from > 25 * 3600000 ? day(date.from) + '到' + day(date.to - 1) : day(date.from));
        const answer = action === 'reschedule' ? `好，主人，我记下了，「${event.topic}」改到${when}。`
          : action === 'cancel' ? `好，主人，我把「${event.topic}」记为已取消，之后就不拿它当待办了。`
          : `好，主人，我已经忘掉「${event.topic}」这条相处记忆了。`;
        const id = Number(stmt("INSERT INTO turns(conversation,question,answer,at,voice,context_ok) VALUES (?,?,?,?,?,0)")
          .run(conversation, question, answer, now(), Number(voice)).lastInsertRowid);
        const affected = eventMemory.applyCommand(change, stmt('SELECT * FROM turns WHERE id=?').get(id));
        bumpEpoch();
        return { id, answer, affected };
      });
    },
    recordScreenComment(text, id) {
      if (id === undefined) {
        return Number(stmt("INSERT INTO turns(conversation,question,answer,at,voice,context_ok) VALUES (?,'',?,?,0,0)")
          .run(conversation, text, now()).lastInsertRowid);
      }
      const updated = stmt("UPDATE turns SET answer=? WHERE id=? AND conversation=? AND question=''")
        .run(text, idOf(id), conversation);
      if (!updated.changes) throw new Error('这条陪看接话已不在当前对话中');
      return id;
    },
    recall(input, vector, limit) {
      const relationship = relationshipFacts().filter(isConfirmed);
      const preferences = relationship.length
        ? JSON.stringify(relationship.map(({ key, value }) => ({ 主题: key, 内容: value }))) : '';
      const ids = relationship.map(fact => fact.id);
      if (isBriefSocial(input)) return { context: '', preferences, ids };
      const tokens = terms(input);
      if (/我叫(?:什么|啥)|怎么称呼我/u.test(input)) tokens.unshift('称呼');
      const query = [...new Set(tokens)].slice(0, 40).map(token => `"${token}"`).join(' OR ');
      const lexical = query ? stmt(`SELECT f.id, f.topic, f.value FROM fact_index
        JOIN facts f ON f.id = fact_index.rowid WHERE fact_index MATCH ?
        ORDER BY bm25(fact_index, 5.0, 3.0, 1.0), f.id DESC LIMIT 12`).all(query) : [];
      const candidates = new Map(lexical.map((fact, index) => [fact.id, { ...fact, rank: 1 / (8 + index) }]));
      if (vectorBlob(vector)) {
        const semantic = [];
        for (const row of stmt(`SELECT f.id,f.topic,f.value,v.embedding FROM memory_vectors v
          JOIN facts f ON f.id=v.fact_id WHERE v.model=?`).iterate(VECTOR_MODEL)) {
          if (row.embedding.byteLength !== VECTOR_SIZE * 4) continue;
          const bytes = Buffer.from(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength);
          let score = 0;
          for (let i = 0; i < VECTOR_SIZE; i++) score += bytes.readFloatLE(i * 4) * vector[i];
          if (score >= 0.35) semantic.push({ id: row.id, topic: row.topic, value: row.value, score });
        }
        semantic.sort((a, b) => b.score - a.score || b.id - a.id);
        semantic.slice(0, 6).forEach((fact, index) => {
          const clearWinner = index === 0 && fact.score - (semantic[1]?.score || 0.35) >= 0.065;
          if (fact.score < 0.60 && !(fact.score >= 0.48 && (clearWinner || candidates.has(fact.id)))) return;
          const rank = (candidates.get(fact.id)?.rank || 0) + 0.84 / (8 + index);
          candidates.set(fact.id, { ...fact, rank });
        });
      }
      const events = eventsEnabled() && !isBriefSocial(input) ? eventMemory.recall(input, vector, RECALL_BUDGET, {conversation, limit: recentTurnsOf(limit)}) : { context: '', refs: [], range: {} };
      const facts = [];
      for (const { id, topic, value } of [...candidates.values()].sort((a, b) => b.rank - a.rank)) {
        if (events.range.explicit) break;
        if (ids.includes(id)) continue;
        const item = { 主题: topic, 内容: value };
        if (estimateTokens(JSON.stringify([...facts, item])) + estimateTokens(events.context) > RECALL_BUDGET) continue;
        facts.push(item);
        ids.push(id);
        if (facts.length === 3) break;
      }
      return { context: facts.length ? JSON.stringify(facts) : '', preferences, ids, eventContext: events.context, eventRefs: events.refs,
        eventScope: events.range.explicit ? { requested: events.range.label, invalid: Boolean(events.range.invalid), found: events.refs.length } : null };
    },
    pendingVectors() {
      const facts = stmt(`SELECT f.id,f.topic,f.value,f.tags,f.at FROM facts f LEFT JOIN memory_vectors v
        ON v.fact_id=f.id AND v.model=? WHERE v.fact_id IS NULL ORDER BY f.id DESC LIMIT 6`).all(VECTOR_MODEL);
      return [...facts, ...(eventsEnabled() ? eventMemory.pendingVectors() : [])].slice(0, 6);
    },
    hasVectors() { return Boolean(stmt('SELECT 1 FROM memory_vectors WHERE model=? LIMIT 1').get(VECTOR_MODEL)) || eventsEnabled() && eventMemory.hasVectors(); },
    saveVectors(facts, vectors) {
      transaction(() => {
        const put = stmt(`INSERT INTO memory_vectors VALUES (?,?,?) ON CONFLICT(fact_id)
          DO UPDATE SET model=excluded.model,embedding=excluded.embedding`);
        facts.forEach((fact, index) => {
          if (fact.entity === 'event') { if (eventsEnabled()) eventMemory.saveVector(fact, vectors[index]); return; }
          const current = byId(fact.id);
          const blob = vectorBlob(vectors[index]);
          if (blob && current?.at === fact.at && current.value === fact.value &&
              current.topic === fact.topic && current.tags === fact.tags) put.run(fact.id, VECTOR_MODEL, blob);
        });
      });
    },
    assistStatus(limit, allowPartial = true) {
      const pending = queue(), last = latestJob() || null;
      const nextAt = nextAutoAt(pending, last, allowPartial);
      return {
        report: JSON.parse(stmt('SELECT detail FROM extraction_report WHERE id=1').get()?.detail || 'null'),
        queued: pending.n, daily: daily(), last, batch: AUTO_BATCH, dailyLimit: dailyLimitOf(limit),
        nextAutoAt: nextAt, autoReady: nextAt !== null && clock() >= nextAt,
        total: stmt('SELECT COUNT(*) AS n FROM facts').get().n,
        indexed: stmt('SELECT COUNT(*) AS n FROM memory_vectors WHERE model=?').get(VECTOR_MODEL).n,
        ...eventMemory.status(), eventsOn: eventsEnabled(),
      };
    },
    reserveExtraction(manual, limit, allowPartial = true) {
      return transaction(() => {
        if (daily() >= dailyLimitOf(limit)) return null;
        if (!manual) {
          const nextAt = nextAutoAt(queue(), latestJob(), allowPartial);
          if (nextAt === null || clock() < nextAt) return null;
        }
        if (stmt("SELECT 1 FROM memory_auto_jobs WHERE state='running'").get()) return null;
        const rows = stmt('SELECT id,question,at FROM turns WHERE id>? AND context_ok=1 ORDER BY id LIMIT ?')
          .all(cursor(), AUTO_BATCH);
        if (!rows.length) return null;
        const last = rows.at(-1).id;
        const filtered = [];
        const inputs = rows.filter(({question}) => {
          const reason = question.length>160 ? '过长' : isExtractionFiller(question) ? '寒暄' :
            sensitive.test(question) || /^\s*(?:请)?(?:别记|不要记|不用记)/u.test(question) ? '隐私或要求不记' : '';
          if (reason) filtered.push(reason);
          return !reason;
        }).map(row => ({ id: row.id, text: row.question, at: row.at }));
        const batch={from:cursor(),rows:rows.length,filtered,last,inputs,events:eventsEnabled(),epoch:epoch()};
        if (!inputs.length) { reportBatch(batch,'filtered'); saveCursor(last); return null; }
        const id = Number(stmt("INSERT INTO memory_auto_jobs(day,at,state) VALUES (?,?,'running')")
          .run(dayKey(clock()), clock()).lastInsertRowid);
        return { id, ...batch };
      });
    },
    finishExtraction(job, candidates) {
      if (stmt('SELECT state FROM memory_auto_jobs WHERE id=?').get(job.id)?.state !== 'running') return 0;
      const facts = Array.isArray(candidates) ? candidates : candidates?.facts;
      if (!Array.isArray(facts) || job.epoch !== epoch()) {
        reportBatch(job,job.epoch !== epoch()?'changed':'failed');
        stmt("UPDATE memory_auto_jobs SET state='failed' WHERE id=?").run(job.id);
        return 0;
      }
      return transaction(() => {
        job.overflow=Math.max(0,facts.length-4)+Math.max(0,(Array.isArray(candidates.events)?candidates.events.length:0)-4);
        let saved = 0;
        const source = stmt('SELECT question FROM turns WHERE id=? AND context_ok=1');
        const outcomes=[], events=[];
        for (const item of facts.slice(0, 4)) {
          outcomes.push('来源不符');
          const input = job.inputs.find(row => row.id === item?.id);
          if (!input || source.get(input.id)?.question !== input.text || typeof item.topic !== 'string' || typeof item.value !== 'string') continue;
          const topic = item.topic.trim(), value = item.value.trim();
          outcomes[outcomes.length-1]='非长期自述或不安全';
          if (!topic || topic.length > 36 || value.length < 2 || value.length > 100 || !sourceSentence(input.text, value) ||
              sensitive.test(topic + ' ' + value) || /\x00/.test(topic + value) || isBlocked(factKey(topic)) || isBlocked(value)) continue;
          if (byTopic(topic) || stmt('SELECT 1 FROM facts WHERE value=?').get(value)) {
            outcomes[outcomes.length-1]='重复或主题已有'; continue;
          }
          outcomes[outcomes.length-1]='新增';
          const tags = typeof item.tags === 'string' && !sensitive.test(item.tags) ? item.tags.slice(0, 80) : '';
          saveFact({ topic, value, tags }, 'auto', null, input.id);
          saved++;
        }
        if (job.events && eventsEnabled() && !Array.isArray(candidates)) saved += eventMemory.ingest(candidates.events, job, events);
        reportBatch(job,'done',outcomes,events);
        saveCursor(job.last);
        stmt("UPDATE memory_auto_jobs SET state='done', saved=? WHERE id=?").run(saved, job.id);
        return saved;
      });
    },
    facts(query, before) {
      const term = searchText(query);
      return page(stmt(`SELECT id,topic,value,tags,source,at FROM facts WHERE (? IS NULL OR id<?) AND
        instr(lower(topic || ' ' || value || ' ' || tags), ?) > 0 ORDER BY id DESC LIMIT 41`)
        .all(before ?? null, before ?? null, term), 40);
    },
    archive(query, before) {
      const term = searchText(query);
      return page(stmt(`SELECT id,question,COALESCE(d.draft,answer) AS answer,at,voice,context_ok,
        d.shown,d.started,d.played,d.resume,d.state AS delivery,
        EXISTS(SELECT 1 FROM turn_events WHERE turn_id=turns.id) AS has_event_references
        FROM turns LEFT JOIN turn_delivery d ON d.turn_id=turns.id WHERE (? IS NULL OR id<?) AND
        instr(lower(question || ' ' || COALESCE(d.draft,answer)), ?) > 0 ORDER BY id DESC LIMIT 21`)
        .all(before ?? null, before ?? null, term), 20);
    },
    archiveReferences: id => eventMemory.references(idOf(id)),
    deleteTurn(id) {
      transaction(() => {
        idOf(id); eventMemory.beforeDeleteTurn(id); bumpEpoch();
        if (!stmt('DELETE FROM turns WHERE id=?').run(id).changes) throw new Error('这轮对话已不存在');
      });
    },
    events: options => eventMemory.list(options),
    eventDetails: id => eventMemory.details(idOf(id)),
    editEvent(input) { return transaction(() => { const result = eventMemory.edit({ ...input, id: idOf(input.id) }); bumpEpoch(); return result; }); },
    forgetEvent(id) { return transaction(() => { const result = eventMemory.forget(idOf(id)); bumpEpoch(); return result; }); },
    mentionEvents: (refs, text) => eventMemory.mentioned(refs, text),
    proactiveCandidates: () => eventsEnabled() ? eventMemory.followups() : [],
    proactiveValid(candidate) {
      if (String(candidate.source_key || candidate.key || '').startsWith('event:')) return eventsEnabled() && eventMemory.validCandidate(candidate);
      if (!candidate.source_turn) return candidate.kind==='return';
      const source = stmt('SELECT * FROM turns WHERE id=? AND context_ok=1').get(candidate.source_turn);
      if (!source) return false;
      const permission = eventMemory.permissionForSource(source.id);
      // A newly indexed permission owns this source; retire the legacy duplicate.
      if (eventsEnabled() && permission) return false;
      if (!followupFrom(source.question)) return false;
      const topic = keyOf(followupTopic(source.question));
      const later = stmt("SELECT question FROM turns WHERE id>? AND question<>'' ORDER BY id DESC LIMIT 201").all(source.id);
      if (later.length > 200) return false;
      if (later.some(({ question }) => {
        const directive = parseProactiveDirective(question);
        return directive?.action === 'drop' && (!directive.query || keyOf(source.question).includes(keyOf(directive.query))) ||
          followupFinished(question,topic) || (safeQuote(question) && pairUpdate(question,source.question)) ||
          classify(question) === 'cancelled' && (keyOf(question).includes(topic) || /^(?:这个|那个|刚才那个)/u.test(question));
      })) return false;
      return true;
    },
    claimProactive: candidate => eventMemory.attempt(candidate),
    proactiveEvidence: candidate => eventMemory.evidence(candidate),
    saveFact,
    forgetFact,
    profile,
    saveProfile,
    companionship: habits.context,
    changeHabit(action, input) {
      habits.change(action, input);
      return profile();
    },
    getFact: byTopic,
    hasTopic: topic => Boolean(byTopic(topic)),
    command(command) {
      const topic = field(command.topic, '主题', 48);
      const existing = byTopic(topic);
      if (command.ifKnown && !existing) return null;
      if (command.action === 'forget') {
        if (!existing) return `我没有找到「${topic}」这条长期记忆。`;
        return `我已经忘掉「${forgetFact(existing.id).topic}」了。`;
      }
      if (command.action === 'update' && !existing) return `我没有找到「${topic}」这条长期记忆。`;
      const fact = saveFact({ topic: existing?.topic || topic, value: command.value, tags: existing?.tags }, 'chat', existing);
      return existing ? `我已经更新「${fact.topic}」了。` : `我记住「${fact.topic}」了。`;
    },
  };
}

module.exports = { estimateTokens, RECENT_BUDGET, openMemory, memoryCommand, isBriefSocial, recentTurnsOf, MAX_RECENT_TURNS };

'use strict';

// History is evidence of exposure only. Never copy all its links to a new turn.
const refersBack = text => /^(?:那就|那[个这要呢，,]|然后|接着|继续|说下去|讲下去|刚才|刚刚|还是原来|照旧|为什么|为啥|还有呢|第[一二三四五六七八九十\d]+[项个步])/u.test(text.trim());
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s/g,'');
// Indirect preference questions can produce a fully paraphrased answer.
const implicit = text => /按我|我平时|我通常|我最|我爱|我喜欢|我的偏好|我偏爱|老样子|老规矩|合我口味|还记得|替我选|适合我/u.test(text);
const filler = new Set('喜欢 想要 经常 可以 不要 主人 以后 记住 我想 希望 不喜欢 一起 时候 比较 最好 我喜 爱吃 我爱'.split(' '));

function relevant(fact, question, answer, terms) {
  const text = normalize(question + '\n' + answer);
  if (text.includes(normalize(fact.value)) || text.includes(normalize(fact.topic))) return true;
  if (fact.key === '称呼') return /称呼|我叫|名字|昵称/u.test(question);
  const tokens = terms([fact.topic, fact.value, fact.tags].join(' '));
  return tokens.some(token => !filler.has(token) && text.includes(token));
}

function openContext(db, transaction, terms) {
  const sql = query => db.prepare(query);
  const report = { turns: 0, sources: 0, matched: 0, uncertain: 0, detached: 0, excluded: 0 };
  const migrated = sql("SELECT 1 FROM memory_meta WHERE key='context_v4'").get();
  if (!migrated) transaction(() => {
    db.exec([
      'CREATE TABLE turn_recall(turn_id INTEGER REFERENCES turns(id) ON DELETE CASCADE, fact_id INTEGER REFERENCES facts(id) ON DELETE CASCADE, kind TEXT NOT NULL, PRIMARY KEY(turn_id,fact_id))',
      'CREATE INDEX recall_fact ON turn_recall(fact_id)',
      'CREATE TABLE turn_history(turn_id INTEGER REFERENCES turns(id) ON DELETE CASCADE, previous INTEGER REFERENCES turns(id) ON DELETE CASCADE, PRIMARY KEY(turn_id,previous))',
      'CREATE INDEX history_previous ON turn_history(previous)',
      'CREATE TABLE turn_delivery(turn_id INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, draft TEXT NOT NULL, shown INTEGER NOT NULL, started INTEGER NOT NULL, played INTEGER NOT NULL, resume INTEGER NOT NULL, state TEXT NOT NULL)'
    ].join(';'));
    // Old builds wrote the union of the previous window and current retrieval.
    // Retain first/ambiguous uses, confirmed provenance and already excluded rows.
    const links = sql('SELECT tf.turn_id,t.conversation,t.context_ok,t.question,t.answer,f.*,s.turn_id AS provenance ' +
      'FROM turn_facts tf JOIN facts f ON f.id=tf.fact_id JOIN turns t ON t.id=tf.turn_id ' +
      'LEFT JOIN fact_sources s ON s.fact_id=f.id AND s.turn_id=t.id ORDER BY t.id').all();
    const last = new Map(), changed = new Set();
    const detach = sql('DELETE FROM turn_facts WHERE turn_id=? AND fact_id=?');
    const trace = sql("INSERT INTO turn_recall VALUES(?,?,'legacy')");
    for (const row of links) {
      const key = row.conversation + '/' + row.id;
      const prev = last.get(key);
      if (row.context_ok) last.set(key,row.turn_id);
      trace.run(row.turn_id,row.id);
      if (row.provenance) report.sources++;
      else if (!row.context_ok) report.excluded++;
      else if (relevant(row,row.question,row.answer,terms)) report.matched++;
      else if (!prev || row.turn_id - prev > 12 || refersBack(row.question) || implicit(row.question) || row.question.length < 4) report.uncertain++;
      else {
        detach.run(row.turn_id,row.id);
        changed.add(row.turn_id);
        report.detached++;
      }
    }
    report.turns = changed.size;
    sql("INSERT INTO memory_meta VALUES('context_v4',1)").run();
  });

  const trace = sql('INSERT OR IGNORE INTO turn_recall VALUES(?,?,?)');
  // Only explicitly marked side trips may be crossed. Unknown legacy rows or
  // forgotten conversations must never be skipped to reveal an older draft.
  db.exec('CREATE TABLE IF NOT EXISTS turn_interludes(turn_id INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE)');
  const markInterlude=sql('INSERT OR IGNORE INTO turn_interludes(turn_id) VALUES (?)');
  const topicId = "SELECT t.id FROM turns t LEFT JOIN turn_interludes i ON i.turn_id=t.id WHERE t.conversation=? AND t.question<>'' AND i.turn_id IS NULL ORDER BY t.id DESC LIMIT 1";
  const link = sql('INSERT OR IGNORE INTO turn_facts VALUES(?,?)');
  const previous = sql('INSERT OR IGNORE INTO turn_history VALUES(?,?)');
  function associate(id,question,answer,recalled,history) {
    for (const turnId of history?.turnIds || []) previous.run(id,turnId);
    const direct = new Set(recalled);
    const last = new Set(history?.lastIds || []);
    for (const factId of new Set([...direct,...(history?.ids || [])])) {
      const fact = sql('SELECT * FROM facts WHERE id=?').get(factId);
      if (!fact) continue;
      const profile = ['称呼','相处偏好'].includes(fact.key) && fact.source !== 'auto';
      if (direct.has(factId)) trace.run(id,factId,profile ? 'profile' : 'direct');
      if (relevant(fact,question,answer,terms) || (last.has(factId) && refersBack(question)) ||
          (direct.has(factId) && !profile && implicit(question))) link.run(id,factId);
    }
  }

  function progress(id,p,state,draft) {
    const row = sql('SELECT * FROM turn_delivery WHERE turn_id=?').get(id);
    const text = row?.draft ?? draft;
    if (text == null || row?.state === 'complete') return;
    const offsets = ['shown','started','played','resume'].map(k => Math.max(row?.[k] || 0,p[k] || 0));
    if (offsets.some(x=>!Number.isSafeInteger(x) || x>text.length) || offsets[2]>offsets[1]) throw Error('无效的播报位置');
    const visible = Math.max(offsets[0], offsets[2]);
    // Keep the safe prefix in the original table, including for older readers.
    if (!row || visible > Math.max(row.shown,row.played)) sql('UPDATE turns SET answer=? WHERE id=?').run(text.slice(0,visible),id);
    if (row) sql('UPDATE turn_delivery SET shown=?,started=?,played=?,resume=?,state=? WHERE turn_id=?')
      .run(...offsets,row.state==='closed' && state!=='complete' ? 'closed' : state,id);
    else sql('INSERT INTO turn_delivery VALUES(?,?,?,?,?,?,?)').run(id,text,...offsets,state);
  }
  function resume(conversation, input, limit, now, ttl) {
    if (!limit || !/^(?:请|你)?(?:继续(?:说|讲)?|接着(?:说|讲)|说下去|讲下去)(?:吧|呀)?[！!。]*$/u.test(input.trim())) return null;
    const row = sql('SELECT t.id,t.at,t.context_ok,d.* FROM turns t JOIN turn_delivery d ON d.turn_id=t.id ' +
      'WHERE t.id=('+topicId+')').get(conversation);
    const age = now - Date.parse(row?.at);
    return row?.context_ok && row.draft && ['interrupted','playing'].includes(row.state) && row.resume < row.draft.length &&
      age >= 0 && age < ttl ? row : null;
  }
  function dismiss(conversation) {
    sql("UPDATE turn_delivery SET state='closed' WHERE state IN ('playing','interrupted') AND turn_id=" +
      '('+topicId+')').run(conversation);
  }
  return { report: migrated ? null : report, associate, progress, resume, dismiss,
    interlude: id => markInterlude.run(id),
    dismissPrevious(conversation,id) {
      sql("UPDATE turn_delivery SET state='closed' WHERE state IN ('playing','interrupted') AND turn_id IN "+
        "(SELECT id FROM turns WHERE conversation=? AND id<?)").run(conversation,id);
    }
  };
}

module.exports = { openContext };

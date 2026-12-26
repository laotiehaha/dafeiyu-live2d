'use strict';

const SESSION_MS = 30 * 60_000;
const LEARNING_MS = 14 * 86400_000;
const DUPLICATE_MS = 10 * 60_000;
const habits = {
  followups: { label: '追问', choices: {
    fewer: ['少追问', '顺着主人说的内容接话，少用问题收尾，等主人自己接着说。需要澄清才能帮忙时可以问。'],
    more: ['多接话', '闲聊时可以顺着具体话题多问一两句，留出主人继续分享的机会。'],
  } },
  tone: { label: '语气', choices: {
    soft: ['说话轻柔些', '措辞和语气放轻一些，合适时 tone 用 soft，情绪仍跟随实际台词。'],
    lively: ['说话活泼些', '轻松时可以更有精神，多接一点梗，合适时 tone 用 bright 或 teasing。认真时照常认真。'],
  } },
  length: { label: '回复长度', choices: {
    short: ['说简短些', '闲聊优先说一两句具体的话，做事时保留必要信息。'],
    detailed: ['多说一点', '主人愿意听你多说一点，有内容可展开时多说一点，避免凑字数。'],
  } },
  initiative: { label: '主动搭话', choices: {
    quiet: ['等我先开口', '接住主人发起的话题，话题自然结束后留点安静。'],
    welcome: ['欢迎主动搭话', '主人欢迎自然的主动搭话，仍由实际的主动陪伴设置决定何时开口。'],
  } },
};

const expressions = [
  ['followups', 'fewer', /^(?:少(?:追问|问(?:我(?:问题)?|问题)?)(?:一点|一些|点|几句)?|(?:别|不要)(?:老是|一直|总是|再)?(?:追问|问我(?:问题)?))$/u],
  ['followups', 'more', /^(?:多(?:追问|问(?:我(?:问题)?|问题)?)(?:一点|一些|点|几句)?|问我多几句)$/u],
  ['tone', 'soft', /^(?:(?:说话)?(?:声音|语气)?(?:轻柔|轻|温柔|柔和)(?:一点|一些|点)(?:地说)?|轻声说话)$/u],
  ['tone', 'lively', /^(?:说话)?(?:语气)?(?:活泼|俏皮|有精神)(?:一点|一些|点)$/u],
  ['length', 'short', /^(?:说话|说得?|回话|回复)?(?:简短|简单|精简|短)(?:一点|一些|点)(?:说)?$/u],
  ['length', 'detailed', /^(?:(?:说话|说得?|回话|回复)?(?:详细|具体)(?:说(?:说|一下|一点|一些|点)?|一点|一些|点)?|多说(?:一点|一些|点)|展开说(?:说|一下)?)$/u],
  ['initiative', 'quiet', /^(?:等我先(?:开口|说话)|(?:别|不要)主动(?:找我(?:聊天)?|搭话|接话|打扰我))$/u],
  ['initiative', 'welcome', /^(?:(?:多)?主动(?:找我聊天|搭话|接话)|找我聊聊天)$/u],
];

function cues(input) {
  if (typeof input !== 'string' || input.length > 100 || /[“”「」『』"`]/u.test(input)) return [];
  const text = input.normalize('NFKC').replace(/[\s。!！]+$/u, '').trim()
    .replace(/^(?:大肥鱼|小鲸鱼)[,\s]*/u, '').replace(/\s+/gu, '');
  const lead = /^(?:(今天|今晚|现在|暂时|这会儿|这次|这轮|这条|这一轮)[,、]?|(以后聊天时|我们聊天时|以后|平时|今后)[,、]?)/u;
  const fatigue = /^(?:我)?(?:今天|今晚|现在|这会儿)?(?:有点|很|太)?(?:累了?|没力气说话|不太想说话)(?:了)?$/u;
  if (fatigue.test(text)) return [['tone', 'soft', 'session'], ['followups', 'fewer', 'session']];
  if (/^我?(?:今天|今晚|现在|这会儿)?(?:只)?想安静(?:一会儿|会儿|一下|一点)?$/u.test(text)) {
    return [['initiative', 'quiet', 'session'], ['followups', 'fewer', 'session']];
  }
  const firstScope = text.match(lead);
  const rest = firstScope ? text.slice(firstScope[0].length) : text;
  const preference = rest.match(/^(?:我(?:更)?喜欢你|我(?:更)?希望你|我想让你|我更习惯你)/u);
  const directive = rest.slice(preference?.[0].length || 0).replace(/^(?:请你|请|你)/u, '');
  const secondScope = directive.match(lead);
  const scope = firstScope?.[1] || secondScope?.[1];
  const body = (secondScope ? directive.slice(secondScope[0].length) : directive)
    .replace(/^(?:可以|能不能|能否)/u, '').replace(/[?？]$/u, '').replace(/(?:好不好|可以吗|好吗|吧|哦|啦|呀)$/u, '').replace(/,$/u, '');
  const kind = /^(?:这次|这轮|这条|这一轮)$/u.test(scope) ? 'once'
    : scope ? 'session' : preference || firstScope?.[2] || secondScope?.[2] ? 'durable' : 'once';
  return expressions.filter(([, , pattern]) => pattern.test(body)).map(([axis, choice]) => [axis, choice, kind]);
}

function habitGuidance({ immediate = {}, session = {}, active = {} } = {}) {
  const describe = values => Object.entries(values)
    .map(([axis, choice]) => habits[axis]?.choices[choice]?.[1]).filter(Boolean).join('');
  const current = describe(immediate), ongoing = describe(session), confirmed = describe(active);
  return [
    current && '本轮相处方式：' + current,
    ongoing && '近期相处方式：' + ongoing,
    confirmed && '已采用的相处习惯：' + confirmed,
  ].filter(Boolean).join('\n');
}

function openHabits(db, { clock, transaction, getConversation }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS companionship_feedback (
      turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
      axis TEXT NOT NULL, choice TEXT NOT NULL, kind TEXT NOT NULL,
      PRIMARY KEY(turn_id, axis)
    );
    CREATE TABLE IF NOT EXISTS companionship_habits (
      axis TEXT PRIMARY KEY, choice TEXT, previous_choice TEXT,
      undoable INTEGER NOT NULL, resolved_through INTEGER NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS habit_basis (
      axis TEXT NOT NULL, slot TEXT NOT NULL, turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
      PRIMARY KEY(axis,slot,turn_id)
    );
    CREATE INDEX IF NOT EXISTS turns_conversation_at ON turns(conversation, at);
    CREATE INDEX IF NOT EXISTS companionship_durable ON companionship_feedback(turn_id) WHERE kind='durable';
  `);
  const rows = db.prepare('SELECT * FROM companionship_habits');
  const states = () => Object.fromEntries(rows.all().map(row => [row.axis, row]));
  const insertFeedback = db.prepare('INSERT INTO companionship_feedback VALUES (?,?,?,?)');
  const durable = db.prepare(`SELECT f.axis,f.choice,t.id,t.at,t.question FROM companionship_feedback f
    JOIN turns t ON t.id=f.turn_id WHERE f.kind='durable' AND t.context_ok=1 AND t.at>=?
    ORDER BY f.turn_id DESC LIMIT 160`);
  const recent = db.prepare(`SELECT f.axis,f.choice,t.id FROM turns t JOIN companionship_feedback f ON t.id=f.turn_id
    WHERE t.conversation=? AND t.context_ok=1 AND t.at>=? AND f.kind<>'once' ORDER BY t.id DESC`);
  const latest = db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM turns');
  const update = db.prepare(`INSERT INTO companionship_habits(axis,choice,previous_choice,undoable,resolved_through,revision)
    VALUES (?,?,?,?,?,?) ON CONFLICT(axis) DO UPDATE SET choice=excluded.choice,
    previous_choice=excluded.previous_choice, undoable=excluded.undoable,
    resolved_through=excluded.resolved_through, revision=excluded.revision`);
  const since = ms => new Date(clock() - ms).toISOString();
  const normalizeQuote = quote => quote.normalize('NFKC').replace(/[\s\p{P}]+/gu, '');

  function snapshot(saved = states(), stats) {
    const recentEvidence = durable.all(since(LEARNING_MS));
    const pending = [], active = [];
    for (const [axis, { label, choices }] of Object.entries(habits)) {
      const row = saved[axis];
      if (row?.choice || row?.undoable) active.push({
        sources: db.prepare("SELECT at,question FROM habit_basis JOIN turns ON turns.id=turn_id WHERE axis=? AND slot='active' AND context_ok=1 ORDER BY turn_id").all(axis),
        axis, label, value: choices[row.choice]?.[0] || '', revision: row.revision, undoable: Boolean(row.undoable),
      });
      const evidence = recentEvidence.filter(source => source.axis === axis && source.id > (row?.resolved_through ?? 0));
      const [first, ...older] = evidence;
      if (stats) stats.resolved+=recentEvidence.filter(source=>source.axis===axis).length-evidence.length;
      if (!first) continue;
      if (first.choice === row?.choice) { if (stats) stats.adopted++; continue; }
      const match = older.find(source => {
        if (source.choice !== first.choice) return true;
        const independent=normalizeQuote(source.question) !== normalizeQuote(first.question)
          || Date.parse(first.at) - Date.parse(source.at) >= DUPLICATE_MS;
        if (!independent && stats) stats.duplicates++;
        return independent;
      });
      if (match?.choice !== first.choice) {
        if (stats) stats[match?'conflicts':'insufficient']++;
        continue;
      }
      pending.push({ axis, label, value: choices[first.choice][0], choice: first.choice,
        id: [axis, first.choice, first.id, match.id].join(':'),
        sources: [match, first].map(({ at, question }) => ({ at, question })) });
    }
    return { active, pending };
  }

  return {
    observe(id, question) {
      for (const [axis, choice, kind] of cues(question)) {
        if (kind !== 'once') insertFeedback.run(id, axis, choice, kind);
      }
    },
    report(from,to) {
      const groups=db.prepare(`SELECT kind,COUNT(*) AS n FROM companionship_feedback JOIN turns ON turns.id=turn_id
        WHERE turn_id>? AND turn_id<=? AND context_ok=1 GROUP BY kind`).all(from,to);
      const counts=Object.fromEntries(groups.map(row=>[row.kind,row.n]));
      const stats={duplicates:0,conflicts:0,insufficient:0,resolved:0,adopted:0};
      const view=snapshot(states(),stats);
      return {...stats,durable:counts.durable||0,session:counts.session||0,pending:view.pending.length,active:view.active.filter(item=>item.value).length};
    },
    snapshot,
    context(input) {
      const saved = states();
      const immediate = Object.fromEntries(cues(input));
      const active = {}, session = {};
      for (const { axis, choice, id } of recent.all(getConversation(), since(SESSION_MS))) {
        if (!Object.hasOwn(session, axis) && id > (saved[axis]?.resolved_through ?? 0)) session[axis] = choice;
      }
      for (const axis of Object.keys(habits)) {
        if (!Object.hasOwn(immediate, axis) && !Object.hasOwn(session, axis) && saved[axis]?.choice) active[axis] = saved[axis].choice;
        if (Object.hasOwn(immediate, axis)) delete session[axis];
      }
      return { immediate, session, active, quiet: (immediate.initiative || session.initiative || active.initiative) === 'quiet' };
    },
    change(action, input) {
      const { axis, id, revision } = input;
      if (!Object.hasOwn(habits, axis)) throw new Error('这项相处习惯不存在');
      transaction(() => {
        const saved = states(), row = saved[axis];
        let choice = row?.choice ?? null, previous = row?.previous_choice ?? null, undoable = row?.undoable ?? 0;
        if (action === 'adopt' || action === 'dismiss') {
          const candidate = snapshot(saved).pending.find(item => item.axis === axis && item.id === id);
          if (!candidate) throw new Error('建议有变动，请刷新后重试');
          if (action === 'adopt') { previous = choice; choice = candidate.choice; undoable = 1; }
        } else {
          if (!row || revision !== row.revision) throw new Error('习惯有变动，请刷新后重试');
          if (action === 'undo' && undoable) { choice = previous; previous = null; undoable = 0; }
          else if (action === 'reset' && choice) { previous = choice; choice = null; undoable = 1; }
          else throw new Error('当前没有可修改的习惯');
        }
        if (action !== 'dismiss') {
          const undo = action === 'undo';
          db.prepare('DELETE FROM habit_basis WHERE axis=? AND slot=?').run(axis,undo?'active':'prior');
          db.prepare('UPDATE habit_basis SET slot=? WHERE axis=?').run(undo?'active':'prior',axis);
          if (action === 'adopt') for (const turn of id.split(':').slice(2)) {
            db.prepare("INSERT INTO habit_basis VALUES (?,'active',?)").run(axis,Number(turn));
          }
        }
        update.run(axis, choice, previous, undoable, Math.max(row?.resolved_through ?? 0, latest.get().id), (row?.revision ?? 0) + 1);
      });
    },
  };
}

module.exports = { openHabits, habitGuidance, cues };

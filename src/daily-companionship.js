'use strict';

const { createHash } = require('node:crypto');
const { formatReminderTime } = require('./schedule');
const { FOCUS_DEFAULT, FOCUS_MAX } = require('./commissions');

const MINUTE = 60_000;
const GAP = 15 * MINUTE;
const TOPICS = { greeting: '相处习惯·招呼', focus: '相处习惯·专注' };
const SCENES = { greeting: '打招呼时', focus: '专注开场和收尾时' };
const OPTIONS = { nod: '轻轻点头', tilt: '轻轻歪头', quiet: '不加动作' };
const MARKER = '大肥鱼相处习惯（已确认）';
const answer = (status, text, extra = {}) => ({ status, text, ...extra });
function confirmation(text, pending, isCurrent, discard, id, labels) {
  const compact = value => value.replace(/\s+/gu, '');
  const expected = compact(text);
  let displayed = '';
  return answer('confirmation', text, {
    choices: { id, expiresAt: pending.expiresAt, valid: () => isCurrent() && pending.shown,
      accept: { label: labels[0], command: { action: 'confirm' } },
      decline: { label: labels[1], command: { action: 'cancel' } } },
    onDelivered(part) {
      if (!isCurrent() || pending.shown || typeof part !== 'string') return;
      displayed += compact(part);
      if (displayed === expected) pending.shown = true;
    },
    onAborted() { if (isCurrent()) discard(); },
  });
}
const textOf = value => value.normalize('NFKC').trim().replace(/^(?:大肥鱼|小鲸鱼)[,\s]*/u, '').replace(/[。！!?？]+$/u, '').trim();
const label = (value, limit = 24) => {
  const chars = [...String(value).replace(/\s+/gu, ' ')];
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
};
function minuteCount(value) {
  if (!value) return undefined;
  if (/^\d+$/u.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  const n = value.replace(/两/g, '二');
  if (n.length === 1 && digits.includes(n)) return digits.indexOf(n);
  const parts = n.split('十');
  if (parts.length !== 2 || parts.some(p => p.length > 1)) return NaN;
  const high = parts[0] ? digits.indexOf(parts[0]) : 1, low = parts[1] ? digits.indexOf(parts[1]) : 0;
  return high > 0 && low >= 0 ? high * 10 + low : NaN;
}
const duration = '(\\d{1,3}|[零一二两三四五六七八九十]{1,3})\\s*分钟';
const startFocus = new RegExp(`^(?:请)?(?:陪我专注|开始专注|开一轮专注)(?:\\s*${duration})?(?:吧)?$`, 'u');
const extendFocus = new RegExp(`^(?:(?:把)?专注)?(?:延长|再加)(?:专注)?\\s*${duration}(?:专注)?$`, 'u');
const continueFocus = new RegExp(`^(?:继续专注|再专注|再来一轮专注)(?:\\s*${duration})?$`, 'u');

function parseFocus(input, mayContinue = () => false) {
  const t = textOf(input);
  for (const [pattern, action] of [[startFocus, 'start'], [extendFocus, 'extend'], [continueFocus, 'start']]) {
    const m = t.match(pattern);
    if (m && (action !== 'extend' || /专注/u.test(t) || mayContinue())) return { action, minutes: minuteCount(m[1]) };
  }
  if (/^(?:结束|停止|提前结束)(?:这轮)?专注(?:吧)?$/u.test(t)) return { action: 'finish' };
  if (/^(?:专注还剩多久|专注还有多久|查看专注|专注状态)$/u.test(t)) return { action: 'status' };
  if (/^(?:再来一轮|继续一轮)(?:吧)?$/u.test(t) && mayContinue()) return { action: 'continue' };
  return null;
}

function focusReply(command, { store, now, changed = () => {} }) {
  const at = now();
  const minutes = command.minutes ?? FOCUS_DEFAULT;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > FOCUS_MAX) return answer('clarify', '主人，专注时间可以设在 1 到 180 分钟之间。');
  if (command.action === 'status') {
    const row = store.focusStatus();
    return answer('read', row?.state === 'following' ? `主人，离这轮结束还有约 ${Math.ceil((row.deadline_at - at) / MINUTE)} 分钟。`
      : row?.result === 'timer' ? '主人，上一轮专注已经到点了。想继续的话，就说「继续专注」。' : '主人，现在没有在计时的专注。');
  }
  const result = store.focus(command.action, minutes);
  if (['started', 'extended', 'finished'].includes(result.state)) changed(result.state);
  switch (result.state) {
    case 'started': return answer('applied', `好，主人，${minutes} 分钟。你先忙，我在旁边陪着，到点叫你。`, { habitScene: 'focus' });
    case 'running': return answer('read', `主人，这轮还在走，${formatReminderTime(result.row.deadline_at, at)}结束。要加时间就说「延长专注10分钟」。`);
    case 'extended': return answer('applied', `好，主人，再加 ${minutes} 分钟。${formatReminderTime(result.row.deadline_at, at)}我来叫你。`);
    case 'finished': return answer('applied', '好，主人，这轮就到这儿。手边的事先放一下，歇口气吧。', { habitScene: 'focus' });
    case 'limit': return answer('clarify', '主人，从现在起最多还能安排 180 分钟，换个短一点的延长时间吧。');
    default: return answer('read', '主人，现在没有可以继续或结束的专注。想开始就说「陪我专注」。');
  }
}

function parseScheduleBrief(input) {
  const t = textOf(input);
  if (/^(?:请|帮我)?(?:确认改期|确认日程改期)$/u.test(t)) return { action: /[?？]\s*$/u.test(input) ? 'confirm-info' : 'confirm' };
  if (/^(?:请|帮我)?(?:取消|放弃)(?:日程)?改期建议$/u.test(t)) return { action: 'cancel' };
  const m = t.match(/^(?:请|帮我)?(?:看看|查看|检查|给我|来个|说一下)?\s*(今天|今日|明天)?(?:的)?\s*(?:日程简报|日程冲突)(?:吧)?$/u);
  if (m) return { action: t.includes('冲突') ? 'conflicts' : 'brief', tomorrow: m[1] === '明天' };
  const suggestion = t.match(/^(?:请|帮我)?(?:建议错开|给我一个错开建议)(?:\s*(\d+)号提醒)?$/u);
  return suggestion ? { action: 'suggest', id: suggestion[1] ? Number(suggestion[1]) : undefined } : null;
}
function dayBounds(at, tomorrow) {
  const first = new Date(at);
  first.setHours(0, 0, 0, 0);
  if (tomorrow) first.setDate(first.getDate() + 1);
  const last = new Date(first);
  last.setDate(last.getDate() + 1);
  return [+first, +last];
}
function occurrences(rows, at, tomorrow) {
  const [start, end] = dayBounds(at, tomorrow);
  return rows.flatMap(row => {
    let due = row.due_at;
    if (due < start && ['daily', 'weekdays'].includes(row.repeat)) {
      const scheduled = new Date(due), date = new Date(start);
      if (row.repeat === 'weekdays' && [0, 6].includes(date.getDay())) return [];
      date.setHours(scheduled.getHours(), scheduled.getMinutes(), scheduled.getSeconds(), scheduled.getMilliseconds());
      due = +date;
    }
    return due >= Math.max(at, start) && due < end ? [{ row, due }] : [];
  }).sort((a, b) => a.due - b.due || a.row.id - b.row.id);
}
const rowLabel = (entry, at) => `${entry.row.id}号「${label(entry.row.title)}」${formatReminderTime(entry.due, at)}`;
const fingerprint = rows => createHash('sha256').update(JSON.stringify(rows.map(row => [row.id, row.updated_at, row.due_at, row.repeat]).sort((a, b) => a[0] - b[0]))).digest('hex');
function conflictPairs(entries) {
  return entries.slice(1).flatMap((entry, i) => entry.due - entries[i].due < GAP ? [[entries[i], entry]] : []);
}
function createScheduleBrief({ store, now = Date.now, changed = () => {} }) {
  let draft;
  return {
    clear() { draft = undefined; },
    run(command) {
      const at = now(), rows = store.list();
      if (command.action === 'confirm-info') return answer('read', '主人，要采用建议的话，请明确说「确认改期」。这次没动日程。');
      if (command.action === 'cancel') {
        const pending = Boolean(draft);
        draft = undefined;
        return answer('read', pending ? '好，主人，改期建议收起来了。原来的日程照常。' : '主人，现在没有待确认的改期建议。');
      }
      if (command.action === 'confirm') {
        const pending = draft;
        draft = undefined;
        if (!pending?.shown || pending.expiresAt <= at || pending.due <= at || pending.fingerprint !== fingerprint(rows)) {
          return answer('clarify', '主人，没有仍有效的改期建议。这次没改日程，可以让我重新看看冲突。');
        }
        const { row, due } = pending;
        const moved = store.save({ id: row.id, expectedAt: row.updated_at, title: row.title, repeat: row.repeat, dueAt: due }, at);
        changed(moved);
        return answer('applied', `改好啦，主人，${row.id}号提醒现在是${formatReminderTime(moved.due_at, at)}。其他提醒没动。`);
      }
      draft = undefined;
      const today = occurrences(rows, at, false), tomorrow = occurrences(rows, at, true);
      const entries = command.tomorrow ? tomorrow : today;
      const day = command.tomorrow ? '明天' : '今天';
      const pairs = conflictPairs(entries);
      if (command.action === 'brief') {
        if (!entries.length) return answer('read', `主人，${day}${command.tomorrow ? '' : '剩下的'}日程没有待提醒事项。`);
        const lines = entries.slice(0, 5).map(entry => rowLabel(entry, at));
        return answer('read', `主人，${day}${command.tomorrow ? '' : '接下来'}有 ${entries.length} 条提醒：\n${lines.join('\n')}` +
          (entries.length > 5 ? '\n其余可在日程里看。' : '') + (pairs.length ? '\n有提醒间隔不到 15 分钟，可以让我看看日程冲突。' : ''));
      }
      const relevant = command.id == null ? pairs : [...conflictPairs(today), ...conflictPairs(tomorrow)]
        .filter(pair => pair.some(entry => entry.row.id === command.id));
      if (!relevant.length) return answer('read', '主人，没找到间隔不到 15 分钟的相关待提醒事项。');
      const preview = relevant.slice(0, 3).map(([a, b]) => rowLabel(a, at) + '，' + rowLabel(b, at)).join('\n');
      if (relevant.length !== 1) return answer('read', `主人，有 ${relevant.length} 组提醒时间很近：\n${preview}\n可以说「建议错开3号提醒」指定一条；原日程没动。`);
      const [first, last] = relevant[0];
      const moving = command.id === first.row.id ? first : last;
      const occupied = moving === first ? last : first;
      if (moving.row.repeat !== 'once' || moving.row.event_json || moving.row.lease_until > at) {
        return answer('read', `主人，这两条很近：${preview}。重复、联网来源或正在触发的提醒，请在日程页核对后修改。`);
      }
      const due = Math.max(last.due, moving.due) + GAP;
      const [, end] = dayBounds(at, moving.due >= dayBounds(at, false)[1]);
      if (due >= end || [...today, ...tomorrow].some(item => item.row.id !== moving.row.id && Math.abs(item.due - due) < GAP)) {
        return answer('read', `主人，这两条很近：${preview}。顺延会碰到其他提醒或跨天，先保持原时间吧。`);
      }
      const pending = draft = { row: moving.row, due, expiresAt: at + 120_000, fingerprint: fingerprint(rows), shown: false };
      return confirmation(`主人，${rowLabel(moving, at)}离${rowLabel(occupied, at)}很近。建议把${moving.row.id}号改到${formatReminderTime(due, at)}，另一条照常。要改就说「确认改期」。`,
        pending, () => draft === pending, () => { draft = undefined; }, 'scheduleBrief', ['确认改期', '保留原时间']);
    },
  };
}

const sceneKey = text => /专注/u.test(text) ? 'focus' : 'greeting';
const optionKey = text => /点头/u.test(text) ? 'nod' : /歪头/u.test(text) ? 'tilt' : 'quiet';
function parseHabit(input) {
  const t = textOf(input);
  if (/^(?:确认相处偏好|确认这个习惯)$/u.test(t)) return { action: /[?？]\s*$/u.test(input) ? 'confirm-info' : 'confirm' };
  if (/^(?:取消|放弃)相处偏好建议$/u.test(t)) return { action: 'cancel' };
  if (/^(?:查看|看看|列出)(?:我的)?相处(?:偏好|习惯)$/u.test(t)) return { action: 'list' };
  const remove = t.match(/^(?:撤销|忘掉|清除)(?:我的)?(?:相处习惯[:：]\s*)?(招呼|打招呼|专注)(?:的)?(?:相处)?(?:偏好|习惯)?$/u);
  if (remove) return { action: 'remove', scene: sceneKey(remove[1]) };
  const set = t.match(/^(?:(?:请)?记住(?:我的)?相处偏好|设置(?:我的)?相处习惯|相处偏好)\s*[:：]\s*(打招呼|招呼|问好|专注)(?:开场和收尾)?(?:时)?\s*(?:=|[:：])?\s*(轻轻点头|轻点头|点头|轻轻歪头|轻歪头|歪头|安静|不加动作)$/u);
  return set ? { action: 'offer', scene: sceneKey(set[1]), option: optionKey(set[2]) } : null;
}
const greeting = input => /^(?:嗨|你好|早上好|早安|晚上好|我回来啦|我回来了)(?:呀|啊)?$/u.test(textOf(input));
function readHabit(memory, scene) {
  const topic = TOPICS[scene];
  if (!topic) return null;
  const fact = memory?.getFact(topic);
  if (fact?.source !== 'manual' || fact.tags !== MARKER) return null;
  return Object.keys(OPTIONS).find(option => OPTIONS[option] === fact.value) || null;
}
function habitAction(option, milliseconds) {
  if (!['nod', 'tilt'].includes(option) || milliseconds < 400) return null;
  return { kind: option, at: .08, duration: Math.min(.78, milliseconds / 1000 - .08), strength: .24 };
}
const revisionOf = fact => JSON.stringify(fact ? [fact.id, fact.at, fact.value, fact.tags, fact.source] : null);
function createHabitFlow({ memory, now = Date.now, changed = () => {} }) {
  let draft;
  return {
    clear() { draft = undefined; },
    run(command) {
      const { scene, option } = command;
      if (command.action === 'confirm-info') return answer('read', '主人，要长期记下来就明确说「确认相处偏好」。这次没写进记忆。');
      if (command.action === 'greet') return answer('read', '嗨，主人。我在这儿呢。', { habitScene: 'greeting' });
      if (command.action === 'cancel') { draft = undefined; return answer('read', '好，主人，这次先不记。'); }
      if (command.action === 'list') {
        const active = Object.keys(TOPICS).flatMap(key => { const value = readHabit(memory, key); return value ? [SCENES[key] + OPTIONS[value]] : []; });
        return answer('read', active.length ? `主人，记着的是：${active.join('、')}。` : '主人，目前没有额外的相处习惯。你可以说「记住我的相处偏好：打招呼时轻轻点头」。');
      }
      if (command.action === 'remove') {
        if (draft?.scene === scene) draft = undefined;
        if (!readHabit(memory, scene)) return answer('read', '主人，这个场景没有已确认的相处习惯。');
        memory.forgetFact(memory.getFact(TOPICS[scene]).id);
        changed(scene);
        return answer('applied', `好，主人，${SCENES[scene]}恢复原来的动作。`);
      }
      if (command.action === 'confirm') {
        const pending = draft;
        draft = undefined;
        const existing = pending && memory.getFact(TOPICS[pending.scene]);
        if (!pending?.shown || pending.expiresAt <= now() || pending.revision !== revisionOf(existing)) {
          return answer('clarify', '主人，没有还有效的相处偏好待确认。这次没写进记忆。');
        }
        memory.saveFact({ id: existing?.id, expectedAt: existing?.at, topic: TOPICS[pending.scene], value: OPTIONS[pending.option], tags: MARKER });
        changed(pending.scene);
        return answer('applied', `记住啦，主人，${SCENES[pending.scene]}我会${OPTIONS[pending.option]}。`);
      }
      const pending = draft = { scene, option, revision: revisionOf(memory.getFact(TOPICS[scene])), expiresAt: now() + 120_000, shown: false };
      return confirmation(`主人，要记下「${SCENES[scene]}${OPTIONS[option]}」吗？想长期保留就说「确认相处偏好」。`,
        pending, () => draft === pending, () => { draft = undefined; }, 'habits', ['记住偏好', '暂不记住']);
    },
  };
}

module.exports = { parseFocus, focusReply, parseScheduleBrief, createScheduleBrief, parseHabit, createHabitFlow, readHabit, habitAction, greeting, occurrences };

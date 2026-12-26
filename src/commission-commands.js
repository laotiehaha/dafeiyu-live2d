'use strict';

const { createHash } = require('node:crypto');
const { parseReminderCommand, formatReminderTime } = require('./schedule');

const day = '(?:今天|明天|后天|(?:\\d{4}[年/-])?\\d{1,2}[月/-]\\d{1,2}[日号]?)';
const period = '(?:凌晨|早上|上午|中午|下午|傍晚|晚上|晚间)';
const digits = '[零〇一二两三四五六七八九十\\d]';
const clock = `(?:\\d{1,2}:\\d{2}(?::\\d{2})?|${digits}{1,3}(?:点|时)(?:半|一刻|三刻|${digits}{1,3}分?)?)`;
const clockTime = new RegExp(`^(${day})?\\s*(${period})?\\s*(${clock})$`, 'u');
const relative = new RegExp(`^(?:过\\s*${digits}{1,3}|(?:${digits}{1,3}|半))(?:秒|分钟|小时|天)(?:后|以后|之后)?$`, 'u');
const labelOf = value => value.trim().replace(/^[「『“"《]/u, '').replace(/[」』”"》]$/u, '').trim();
const clean = value => value.normalize('NFKC').trim();
const timeWords = value => clean(value).replace(/^(今|明)(晚|早)/u, (_, d, p) => (d === '今' ? '今天' : '明天') + (p === '晚' ? '晚上' : '早上'));
const ambiguousLabel = /^(?:这个|那个|这件事|那件事|这条|那条|它|一下|我|这事|那事|什么|哪件|啥|刚才(?:那|这)(?:条|件事))$/u;
const validTarget = text => Boolean(text && !ambiguousLabel.test(text) && [...text].length <= 120 && !/[。!?;]/u.test(text));

function parseWhen(raw, now, inherit = '') {
  const time = timeWords(raw);
  const parsed = clockTime.exec(time);
  if (!parsed && (!relative.test(time) || !/^(?:过)|(?:后|以后|之后)$/u.test(time))) return null;
  const inherited = clockTime.exec(timeWords(inherit));
  const source = parsed && inherited && !parsed[1] ? (inherited[1] || '') + (parsed[2] || parsed[3].includes(':') ? '' : inherited[2] || '') + time : time;
  const result = parseReminderCommand(source + '提醒我跟进', now);
  return result?.action === 'create' && result.repeat === 'once' && result.dueAt > now ? result.dueAt : null;
}

function parseCommission(input, items = []) {
  const raw = clean(input);
  if (raw.length > 300 || /^(?:[「『“"‘]|假设|如果|比如|例如|不要|别|不用|我说过|她说|他说)/u.test(raw)) return null;
  const text = raw.replace(/[。！!？?]+$/u, '').replace(/^(?:大肥鱼|小鲸鱼)[,\s]*/u, '').replace(/^(?:请(?:你)?|麻烦你|帮我)[,\s]*/u, '');
  if (/^(?:(?:看(?:看|一下)?|查看|列出)(?:我的)?(?:临时)?委托|(?:我)?有哪些(?:临时)?委托|(?:我的)?(?:临时)?委托(?:有哪些|列表))$/u.test(text)) return { action: 'list' };
  let match = text.match(/^(?:把|将)?(.{0,120}?)(?:的)?委托(?:的)?(?:跟进时间)?(?:改到|改成|挪到|改为)(.+)$/u);
  if (match) return { action: 'reschedule', query: labelOf(match[1]), when: match[2] };
  match = text.match(/^(取消|完成|暂停|恢复)(?:掉)?(?:委托\s*(.*)|(.*?)(?:的)?委托)$/u);
  if (match) return { action: ({ 取消: 'cancel', 完成: 'complete', 暂停: 'pause', 恢复: 'resume' })[match[1]], query: labelOf(match[2] || match[3] || '') };
  match = text.match(/^(?:我)?(?:把)?(.{1,120}?)(?:已经)?(?:做完|写完|弄完|完成|办完)了$/u);
  if (match && !/[?？]$/u.test(raw) && (typeof items === 'function' ? items() : items).some(item => item.kind === 'followup' && ['following', 'paused'].includes(item.state) && clean(item.target) === labelOf(match[1]))) {
    return { action: 'complete', query: labelOf(match[1]) };
  }
  match = text.match(/^(.{1,50}?)(?:之前|前)(?:我得|我要|我要把|把|完成|写完|做完)?(.{1,120}?)[,，]\s*(.{0,50}?)(?:再)?问我(?:一[次下声]|进度)?$/u);
  if (match && clockTime.test(timeWords(match[1]))) {
    const target = labelOf(match[2].replace(/^(?:把|将)/u, '').replace(/(?:写完|做完|弄完|完成|办完|交上去)$/u, ''));
    return { action: 'follow', target, when: match[3], deadline: match[1] };
  }
  match = text.match(/^(?:跟进|盯一下|记个委托|委托我自己)(.{0,120}?)(?:的进度)?[,，]\s*(.{0,50}?)(?:再)?问我(?:一[次下声]|进度)?$/u);
  if (match) return { action: 'follow', target: labelOf(match[1]), when: match[2] };
  match = text.match(/^(.{0,50}?)(?:再)?问我(?:一下|一声|一次)?(?:[：:\s]*)(.{0,120}?)(?:的?进度|做完了没|写完了没|完成了吗)?$/u);
  if (match && (clockTime.test(timeWords(match[1])) || relative.test(timeWords(match[1])) || /^(?:晚点|稍后|到时候)$/u.test(match[1]))) {
    return { action: 'follow', target: labelOf(match[2]), when: match[1] };
  }
  match = (/^(?:大肥鱼[,\s]*)?(?:请(?:你)?|麻烦你|帮我)/u.test(raw) || /^记个委托/u.test(text)) &&
    !/[?？]$/u.test(raw) && text.match(/^(?:跟进|盯一下|记个委托)(.{0,120}?)$/u);
  return match ? { action: 'follow', target: labelOf(match[1]), when: '' } : null;
}

function continueCommission(input, question, now) {
  if (!question || question.expiresAt <= now) return null;
  const raw = clean(input);
  const value = raw.replace(/[。！!]+$/u, '');
  if (question.field === 'when' && parseWhen(value, now, question.command.deadline)) {
    return { ...question.command, when: value };
  }
  if (question.field === 'target' && !/[?？]/u.test(raw) && !/^(?:不|别|取消|算了|好的?$|行$|可以$|嗯|谢谢|你好|没事|我想|告诉|提醒|什么)/u.test(value) &&
      /^[\p{L}\p{N}「」『』“”\s]{2,40}$/u.test(value) && validTarget(labelOf(value))) {
    return { ...question.command, target: labelOf(value) };
  }
  return null;
}

const active = row => ['following', 'paused', 'pending'].includes(row.state);
const requestKey = fields => 'r3:' + createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const label = row => `${row.number}号 · ${row.target}`;
const response = (status, text) => ({ status, text });
const clarify = text => response('clarify', text);

function handleCommission(command, { store, selected, now, allowVoice, changed = () => {} }) {
  const rows = store.list();
  const at = now();
  const list = rows.filter(active);
  function apply(draft, text) {
    if (draft.state === 'pending') {
      if (!store.change(draft.id, draft.revision, 'confirm')) return clarify('主人，这条委托已经变化或过期，再确认一下吧。');
      changed();
    } else if (!active(draft)) return clarify('主人，这次委托已经结束了。要继续的话，请告诉我新的事项或下一轮。');
    const row = store.list().find(item => item.id === draft.id);
    return response('applied', `好，主人，${row?.number ? '委托' + row.number + '号：' : ''}${text}`);
  }
  if (command.action === 'list') {
    return response('read', list.length ? '主人，手头还有这些委托：\n' + list.slice(0, 8).map(row =>
      label(row) + (row.state === 'paused' ? '（已暂停）' : row.follow_at && (!row.delivery || row.delivery_revision !== row.revision) ? `，${formatReminderTime(row.follow_at, at)}跟进` : '')
    ).join('\n') + (list.length > 8 ? '\n其余可在日程的「委托」里查看。' : '') : '主人，手头没有待跟进的委托。');
  }
  if (command.action === 'dsh') {
    const scope = selected();
    if (!scope) return clarify('主人，我还不能确定要盯哪个 DSH 会话。请在「DSH 联动」开启会话跟随。有多个会话时，先锁定要盯的会话。');
    if (!command.next && !scope.round) return clarify('主人，这个 DSH 会话目前没有正在进行的回合。你可以说「帮我盯下一轮 DSH」。');
    const existing = list.find(row => row.kind === 'dsh' && row.session_id === scope.sessionId &&
      (command.next ? row.turn_key === null : row.turn_key === String(scope.round.turn) && row.last_seq === scope.round.seq));
    const reference = scope.label || scope.sessionId.slice(-10);
    if (existing) return response('read', `主人，${reference}已有${label(existing)}${existing.state === 'paused' ? '，目前是暂停的' : ''}。`);
    const round = command.next ? null : scope.round;
    const target = `${reference}${round ? ' · 第' + round.turn + '轮' : ' · 下一轮'}`.slice(0, 120);
    const draft = store.create({ requestKey: requestKey(['dsh', scope.sessionId, round?.turn ?? null, round?.seq ?? scope.cursor]), kind: 'dsh',
      target, allowVoice, sessionId: scope.sessionId, turn: round?.turn ?? null, boundSeq: round?.seq ?? -1,
      startAfter: round ? null : scope.cursor, deadlineAt: at + 24 * 3600_000 });
    return apply(draft, `我只盯「${target}」。这轮结束了我再告诉你。`);
  }
  if (command.action === 'follow') {
    if (!validTarget(command.target)) return { ...clarify('主人，要跟进哪件事？比如「报告」。'), question: { field: 'target', command } };
    const deadline = command.deadline ? parseWhen(command.deadline, at) : null;
    if (command.deadline && deadline === null) return clarify('主人，截止时间是哪天几点？');
    const follow = parseWhen(command.when, at, command.deadline);
    if (follow === null) return { ...clarify(`主人，要我什么时候问你「${command.target}」？请给个未来的时间，比如「明天18:30」。`),
      question: { field: 'when', command } };
    if (deadline !== null && follow >= deadline) return clarify('主人，跟进得在截止时间之前。请再给我一个更早的跟进时间。');
    const draft = store.create({ requestKey: requestKey(['followup', command.target, follow, deadline]), kind: 'followup',
      target: command.target, allowVoice, followAt: follow, deadlineAt: deadline });
    return apply(draft, `「${draft.target}」${deadline ? '截止' + formatReminderTime(deadline, at) + '，我' : '，我'}会在${formatReminderTime(follow, at)}问你一次。`);
  }
  const number = /^(?:第)?\s*(\d+)\s*号?$/u.exec(command.query);
  const matches = !command.query || ambiguousLabel.test(command.query) ? [] :
    rows.filter(row => (active(row) || command.action === 'cancel' && row.state === 'completed' && ['waiting', 'claimed'].includes(row.delivery)) &&
      (number ? row.number === Number(number[1]) : clean(row.target) === command.query));
  if (matches.length > 1) return clarify(`主人，有几条同名委托：\n${matches.map(row => label(row) + (row.follow_at ? ' · ' + formatReminderTime(row.follow_at, at) : '')).join('\n')}\n请告诉我编号。`);
  if (!matches.length) return clarify('主人，要操作哪条委托？可以说「查看委托」，然后告诉我编号或完整名称。');
  const row = matches[0];
  const action = command.action === 'cancel' && row.state === 'completed' ? 'dismiss' : command.action;
  let followAt;
  if (action === 'reschedule') {
    if (row.kind !== 'followup') return clarify('主人，DSH 盯办跟随回合结束，没有固定的跟进时间。');
    followAt = parseWhen(command.when, at);
    if (!followAt || (row.deadline_at !== null && followAt >= row.deadline_at)) return clarify('主人，请给一个未来的跟进时间；如果有截止时间，跟进要更早。');
  }
  const updated = store.change(row.id, row.revision, action, { followAt });
  if (!updated) return clarify('主人，这条委托现在不能这样改。可以在「日程 → 委托」看当前状态。');
  changed();
  return response('applied', `好，主人，${row.number}号「${row.target}」${({
    complete: '记为完成啦', cancel: '已取消', dismiss: '已撤掉待汇报内容', pause: '已暂停', resume: '继续跟进',
    reschedule: followAt && '改到' + formatReminderTime(followAt, at) + '跟进',
  })[action]}。`);
}

module.exports = { parseCommission, continueCommission, handleCommission, parseWhen };

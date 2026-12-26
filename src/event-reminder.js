'use strict';

const { reminderVerbs, reminderTitle, isNarratedReminder, NO_SEARCH } = require('./reminder-language');

const PUBLIC_EVENT = /比赛|赛事|开球|发布会|演唱会|开幕|开售|发射|日出|日落|直播/u;
const PRIVATE_EVENT = /我的(?:会议|航班|考试|面试|约会|课)|(?:我|我们|咱们|你)(?:的)?(?:比赛|直播|发布会)|公司|内部|密码|账号|病历/u;
const withoutNoSearch = text => text.replace(new RegExp(NO_SEARCH.source, 'giu'), '');
const NEGATED = /(?:不要|别|不用|不必)(?:再)?(?:提醒|叫我|喊我|通知|(?:跟|和|给|对)我说|告诉我)/u;
const LEAD_PREFIX = /^(?:(?:那|就|再|还是|记得|请|帮我|给我|麻烦你|你可以|你能|能不能|你|要不|在)|[，,\s])*$/u;
const ASK_SUBJECT = '主人，要提前提醒的是哪场比赛或哪件事？告诉我名称；也可以直接说要我几点提醒、提醒什么。';
const digits = '零一二三四五六七八九';
function number(value) {
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value === '半') return .5;
  value = value.replace(/两/g, '二');
  if (digits.includes(value) && value.length === 1) return digits.indexOf(value);
  const m = value.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u);
  return m ? (m[1] ? digits.indexOf(m[1]) : 1) * 10 + (m[2] ? digits.indexOf(m[2]) : 0) : NaN;
}
const AMOUNT = '(半|\\d+(?:\\.\\d+)?|[零一二两三四五六七八九十]{1,3})\\s*(?:个)?\\s*(小时|分钟|分|天)';
const OFFSET = new RegExp('(?:提前|(?:之?前))\\s*' + AMOUNT, 'u');
function offsetOf(text) {
  const m = text.match(OFFSET);
  if (!m) return null;
  const ms = number(m[1]) * { 小时: 3600000, 分钟: 60000, 分: 60000, 天: 86400000 }[m[2]];
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 30 * 86400000 ? { ms, matched: m[0], index: m.index } : null;
}
function eventQuery(text) {
  const raw = withoutNoSearch(String(text || '').normalize('NFKC')).trim();
  const clean = raw.replace(/^(?:(?:请|帮我|给我|麻烦你|记得|你能|你可以|能不能|在|到|你)|[，,\s])+/u, '')
    .replace(/[，,。！？!?]+$/u, '').replace(/(?:开始|开球)(?:的)?$/u, '').trim();
  return clean && clean.length <= 100 && PUBLIC_EVENT.test(clean) && !PRIVATE_EVENT.test(raw) &&
    !/^(?:(?:这|那|一)场)?(?:比赛|赛事|直播|发布会|演唱会)$/u.test(clean) ? clean : null;
}

function isBareLead(prefix, offset) {
  return offset && LEAD_PREFIX.test(withoutNoSearch(prefix.slice(0, offset.index))) &&
    /^(?:你|记得|到时候|到时|再|[，,\s])*$/u.test(prefix.slice(offset.index + offset.matched.length));
}

// A chat answer may identify the match, but only the resolver supplies a time.
// Keep only a single recognizable pairing from the adjacent answer.
function mentionedFixture(answer) {
  const matches = new Set();
  for (const part of answer.normalize('NFKC').split(/[，,。！？!?；;：:\n]/u)) {
    const clause = part.trim().replace(/^\d{2}\s+/u, '').replace(/^(?:英超|英冠|欧冠|欧联)\s+/u, '');
    const m = clause.match(/^([\p{Script=Han}·]{2,16}?)\s*(?:主场对(?:阵)?|客场对(?:阵)?|对阵|迎战|vs\.?)\s*([\p{Script=Han}·]{2,16}?)(?:这场|那场|的比赛|比赛)?$/iu) ||
      clause.match(/^([\p{Script=Han}·]{2,16}?)对([\p{Script=Han}·]{2,16}?)(?:这场|那场)(?:比赛)?$/u);
    if (m && m[1] !== m[2] && !PRIVATE_EVENT.test(clause)) matches.add(`${m[1]}对${m[2]}的比赛`);
  }
  return [...matches];
}

function recentEvent(recent) {
  // Skip a preceding copy of the same missed follow-up, but stop at a new topic.
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].role !== 'user') continue;
    const user = String(recent[i].content || '');
    const timeQuestion = user.match(/^(.+?)(?:是|在)?(?:什么时间|什么时候|几点)(?:开始|开球)?[呢啊吗？?。]*$/u);
    const named = parseEventReminder(user, [])?.event || (timeQuestion && eventQuery(timeQuestion[1]));
    if (named) return named;
    const answer = recent[i + 1]?.role === 'assistant' ? String(recent[i + 1].content || '') : '';
    const matches = mentionedFixture(answer);
    if (matches.length) return matches.length === 1 ? matches[0] : null;
    const verb = reminderVerbs(user)[0];
    const prefix = verb ? user.slice(0, verb.index) : '';
    if (!verb || !isBareLead(prefix, offsetOf(prefix)) || reminderTitle(user.slice(verb.index + verb[0].length))) break;
  }
  return null;
}

function parseEventReminder(input, recent = []) {
  const text = String(input || '').normalize('NFKC').trim();
  const verbs = reminderVerbs(text);
  if (verbs.length !== 1) return null;
  const prefix = text.slice(0, verbs[0].index), suffix = reminderTitle(text.slice(verbs[0].index + verbs[0][0].length));
  if (isNarratedReminder(prefix)) return null;
  if (/不要|别|不用|不必/u.test(withoutNoSearch(prefix))) return null;
  if (NEGATED.test(text)) return null;
  const before = offsetOf(prefix), after = offsetOf(suffix);
  let event, offset, title;
  if (before) {
    event = eventQuery(prefix.slice(0, before.index)); offset = before.ms; title = suffix;
    if (!event && isBareLead(prefix, before)) event = eventQuery(suffix);
  } else if (after) {
    event = eventQuery(suffix.slice(0, after.index)); offset = after.ms;
    title = suffix.slice(after.index + after.matched.length).trim();
  } else return null;
  if (!event && isBareLead(prefix, before) && (!suffix || /^(?:这|那)(?:场(?:比赛)?|件事)$/u.test(suffix))) {
    event = recentEvent(recent);
    if (!event) return { action: 'event-clarify', offsetMs: before.ms, noSearch: NO_SEARCH.test(text) };
    title = '';
  }
  if (!event) return null;
  if (/每天|每场|每次|每逢/u.test(event)) return { action: 'invalid', message: '按每场赛程持续重复的提醒还没接入。主人可以先让我查下一场，确认后为这一场安排。' };
  // Concrete local clocks keep using the existing local scheduler.
  if (/\d{1,2}:\d{2}|\d{1,2}点/u.test(event)) return null;
  title = title && title !== event && !/^(?:吗|吧|一下|一声|可以吗|好吗)$/u.test(title) && title.length <= 160 ? title : '';
  return { action: 'event-lookup', event, offsetMs: offset, title, noSearch: NO_SEARCH.test(text) };
}

function parseInstant(value) {
  const m = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/u);
  if (!m) return NaN;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(v => Number(v || 0));
  const base = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 2000 || month < 1 || month > 12 || day < 1 || base.getUTCFullYear() !== year || base.getUTCMonth() !== month - 1 || base.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return NaN;
  if (m[7] !== 'Z') {
    const h = Number(m[7].slice(1, 3)), min = Number(m[7].slice(4));
    if (h > 14 || min > 59 || (h === 14 && min)) return NaN;
  }
  return Date.parse(value);
}
const normalized = value => String(value || '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
function sourceDate(quote, expected) {
  let m = quote.match(/(?:(\d{4})[年/.-])?(\d{1,2})[月/.-](\d{1,2})(?:日|号)?/u);
  if (m) return (!m[1] || Number(m[1]) === expected.year) && Number(m[2]) === expected.month && Number(m[3]) === expected.day;
  quote = quote.replace(/[,.-]/gu, ' ');
  const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const found = months.findIndex(v => new RegExp('\\b' + v + '[a-z]*\\b', 'iu').test(quote));
  if (found < 0) return false;
  const month = months[found];
  m = quote.match(new RegExp('(?:\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+' + month + '[a-z]*\\b|\\b' + month + '[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?)', 'iu'));
  const year = quote.match(/\b(20\d{2})\b/u);
  return !!m && found + 1 === expected.month && Number(m[1] || m[2]) === expected.day && (!year || Number(year[1]) === expected.year);
}
function sourceClock(quote, expected) {
  const m = quote.match(/(\d{1,2})(?::|：|\.)(\d{2})\s*(am|pm)?/iu) || quote.match(/(\d{1,2})\s*(am|pm)\b/iu) || quote.match(/(\d{1,2})点(?:(\d{1,2})分?|半)?/u);
  if (!m) return false;
  let hour = Number(m[1]), minute = /^\d+$/.test(m[2] || '') ? Number(m[2]) : /半/u.test(m[0]) ? 30 : 0;
  const period = m[3] || (/am|pm/iu.test(m[2] || '') ? m[2] : '');
  if (period) hour = hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
  return hour === expected.hour && minute === expected.minute;
}
function adjacentYearMatches(evidence, quote, year) {
  if (/20\d{2}/u.test(quote)) return true;
  const needle = normalized(quote);
  for (let index = evidence.indexOf(needle), count = 0; index >= 0 && count < 40; index = evidence.indexOf(needle, index + needle.length), count++) {
    const before = evidence.slice(Math.max(0, index - 6), index).match(/(20\d{2})(?:年|[-/.])?$/u);
    const after = evidence.slice(index + needle.length, index + needle.length + 6).match(/^[,/-]?(20\d{2})/u);
    if ((!before || +before[1] === year) && (!after || +after[1] === year)) return true;
  }
  return false;
}
function zoneSupported(quote, timeZone, timestamp) {
  const z = normalized(quote);
  const aliases = { '北京时间': ['Asia/Shanghai'], '中国标准时间': ['Asia/Shanghai'], 'beijingtime': ['Asia/Shanghai'], 'gmt': ['UTC','Etc/UTC','Europe/London'], 'utc': ['UTC','Etc/UTC'], 'bst': ['Europe/London'], 'cet': ['Europe/Paris','Europe/Berlin'], 'cest': ['Europe/Paris','Europe/Berlin'], 'est': ['America/New_York'], 'edt': ['America/New_York'], 'et': ['America/New_York'], 'pt': ['America/Los_Angeles'] };
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(timestamp).map(p => [p.type, p.value]));
  const offset = (Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - timestamp) / 60000;
  const fixed = z.match(/^(?:utc|gmt)([+-])(\d{1,2})(?::?(\d{2}))?$/u);
  if (fixed) return offset === (fixed[1] === '-' ? -1 : 1) * (+fixed[2] * 60 + +(fixed[3] || 0));
  if (!aliases[z]?.includes(timeZone)) return false;
  return !({ gmt: 0, utc: 0, bst: 60, cet: 60, cest: 120, est: -300, edt: -240 }[z] !== undefined && offset !== { gmt: 0, utc: 0, bst: 60, cet: 60, cest: 120, est: -300, edt: -240 }[z]);
}
function validateEventTime(data, sources, request, now = Date.now()) {
  if (!Number.isSafeInteger(request?.offsetMs) || request.offsetMs < 0 || request.offsetMs > 30 * 86400000) return null;
  if (data?.status !== 'found' || !Array.isArray(data.candidates) || !data.candidates.length || data.candidates.length > 3) return null;
  const valid = [];
  for (const c of data.candidates) {
    const entry = (() => {
    if (!c || typeof c !== 'object') return null;
    const startAt = parseInstant(c.startAt), source = sources[c.sourceIndex];
    if (!Number.isInteger(c.sourceIndex) || !source || !Number.isFinite(startAt) || startAt <= now || startAt > now + 370 * 86400000 || typeof c.eventName !== 'string' || !c.eventName.trim() || c.eventName.length > 140) return null;
    try { const url = new URL(source.url); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null; } catch { return null; }
    const evidence = normalized([source.title, source.summary, source.content].join('\n'));
    if (![c.dateQuote, c.timeQuote, c.zoneQuote].every(v => typeof v === 'string' && v.trim() && v.length <= 200 && evidence.includes(normalized(v)))) return null;
    let parts;
    try {
      if (!zoneSupported(c.zoneQuote, c.timeZone, startAt)) return null;
      parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(startAt).filter(p => p.type !== 'literal').map(p => [p.type, +p.value]));
    } catch { return null; }
    if (!sourceDate(c.dateQuote, parts) || !sourceClock(c.timeQuote, parts) || !adjacentYearMatches(evidence, c.dateQuote, parts.year)) return null;
    return { eventName: c.eventName.trim(), eventAt: startAt, dueAt: startAt - request.offsetMs, offsetMs: request.offsetMs,
      timeZone: c.timeZone, source: { title: source.title, url: source.url, dateQuote: c.dateQuote, timeQuote: c.timeQuote, zoneQuote: c.zoneQuote }, verifiedAt: now };
    })();
    if (entry) valid.push(entry);
  }
  if (!valid.length || valid.some(v => v.eventAt !== valid[0].eventAt) || valid[0].dueAt <= now) return null;
  return { ...valid[0], title: request.title || ('看' + valid[0].eventName).slice(0, 160) };
}

function proposalText(value, timeZone) {
  const stamp = time => new Intl.DateTimeFormat('zh-CN', { timeZone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);
  const label = timeZone === 'Asia/Shanghai' ? '北京时间' : `本地时间（${timeZone}）`;
  const minutes = value.offsetMs / 60000;
  return `主人，查到${value.eventName}，开始时间是${label}${stamp(value.eventAt)}。我提前${minutes >= 60 && minutes % 60 === 0 ? minutes / 60 + '小时' : minutes + '分钟'}，在${stamp(value.dueAt)}提醒你${value.title}。按这个时间设吗？`;
}
const YES = /^(?:嗯|好|好的|好呀|好啊|可以|行|行吧|没问题|确认|确定|就这个|按这个时间|按这个来|就按这个|就这么定|设吧|定上|帮我设上|帮我定上|设置吧|创建吧|好设置吧|好设吧|可以设吧|确认设置|确认创建|好的按这个时间)(?:吧|啦|呀|啊)?$/iu;
function createEventReminderFlow({ store, resolve, now = Date.now, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }) {
  function route(input) {
    const text = String(input).normalize('NFKC').trim();
    const draft = store.eventDraft();
    if (!draft) return null;
    const explicit = parseEventReminder(text, []);
    if (explicit && explicit.action !== 'event-clarify') { store.clearEventDraft(); return null; }
    const compact = text.replace(/[，,。！!\s]/gu, '');
    if (/^(?:不用了|算了|取消(?:吧|这条)?|不要了|先别设|先不设|别设了|别定了|不设了|不确认|不要创建|不用创建)$/u.test(compact)) return { action: 'event-cancel', id: draft.id };
    if (!/[？?]|如果|假如|不要|不用|不是|不想/u.test(text) && (YES.test(compact) || /^(?:嗯|好的?|可以|行)?(?:那|就)?(?:帮我|给我)?(?:按(?:这个(?:时间)?|你说的|刚才那个时间)(?:来|设置|设|定|提醒我)?|这么定|设上|定上|加上|设置|设|定|创建|这样)(?:提醒|日程|这条)?(?:吧|啦)?$/u.test(compact))) return { action: 'event-confirm', id: draft.id };
    if (draft.request.action === 'local-candidate') {
      if (/^(?:几点提醒|哪天提醒)[？?。]?$/u.test(text)) return { action: 'event-explain', id: draft.id };
      store.clearEventDraft();
      return null;
    }
    if (NO_SEARCH.test(text)) return { action: 'event-offline' };
    const offset = offsetOf(text);
    if (offset && !NEGATED.test(text) && !isNarratedReminder(text) &&
        /^(?:(?:那|就|还是|改成|改为|改到|改一下|请|帮我|你|记得)[，,\s]*)*(?:提前|赛前|比赛前|前)/u.test(text) && !PUBLIC_EVENT.test(text.replace(/比赛前/u, ''))) {
      const verb = reminderVerbs(text)[0];
      const title = verb ? reminderTitle(text.slice(verb.index + verb[0].length)) : '';
      return { action: 'event-offset', id: draft.id, offsetMs: offset.ms, ...(title && title.length <= 160 ? { title } : {}) };
    }
    if (draft.payload.needSubject && draft.expires_at > now() && !reminderVerbs(text).length &&
        !isNarratedReminder(text) && !/[？?]|怎么|什么|几点|吗|取消|不要/u.test(text)) {
      const subject = text.replace(/^(?:我说的是|就是|就|是)[，,\s]*/u, '').replace(/[吧啦。！!]+$/u, '').trim();
      const event = /(?:比赛|赛事|发布会|演唱会|开幕|开售|发射|日出|日落|直播)$/u.test(subject) && eventQuery(subject);
      if (event) return { action: 'event-refine', id: draft.id, event };
    }
    if (/^(?:请|帮我)?(?:再查一下|再查一遍|再核对一下|重新查|重新查询|重新核对)(?:时间|赛程|一下)?[。！!]?$/u.test(text)) return { action: 'event-recheck', id: draft.id };
    if (/^(?:是|用的是|按的是)?(?:北京时间|本地时间)(?:吗|对吗)?[？?。]?$/u.test(text) || /^(?:几点开始|几点提醒|来源呢|哪天|哪个时区)[？?。]?$/u.test(text)) return { action: 'event-explain', id: draft.id };
    const link = text.match(/https?:\/\/[^\s<>「」“”]+/iu)?.[0]?.replace(/[，。；！？,.!?;]+$/u, '');
    if (link && link.length <= 2000) return { action: 'event-refine', id: draft.id, sourceUrl: link };
    if (/女足|女队|男足|男队|一线队|青年队|英超|欧联|欧冠/u.test(text) && text.length <= 40 && /比赛|赛事/u.test(draft.request.event)) {
      const event = `${draft.request.event}；限定：${text}`;
      if (event.length <= 100) return { action: 'event-refine', id: draft.id, event };
    }
    store.clearEventDraft();
    return null;
  }
  async function handle(command, { signal } = {}) {
    signal?.throwIfAborted();
    if (command.action === 'event-offline') return { text: '好，这次不联网。主人可以直接告诉我具体几点提醒你。' };
    const draft = command.id ? store.eventDraft(command.id) : null;
    if (command.action === 'event-clarify') {
      store.saveEventDraft({ action: 'event-lookup', event: '', offsetMs: command.offsetMs, title: '', noSearch: command.noSearch },
        { unresolved: true, needSubject: true }, now());
      return { text: ASK_SUBJECT };
    }
    if (command.action === 'event-cancel') {
      if (draft?.status === 'confirmed') {
        const item = store.get(draft.reminder_id);
        if (item?.status === 'pending') { store.cancel(item.id, now()); store.clearEventDraft(); return { text: '好，主人，刚才那条提醒已经取消了。', changed: true }; }
      }
      store.clearEventDraft(); return { text: draft?.payload.replaces ? '好，这次修改先不动，原来的提醒还在。' : '好，主人，这条还没设，我就不创建了。' };
    }
    if (command.action === 'event-confirm' && draft?.status === 'confirmed') {
      const item = store.get(draft.reminder_id);
      return { text: item?.status === 'pending' ? '这条已经记进日程啦，主人，不会重复添加。' : '这条提醒已经结束或取消了，不会重新添加。' };
    }
    if (draft?.request.action === 'local-candidate') {
      if (command.action === 'event-explain' && draft.status === 'confirmed') {
        const item = store.get(draft.reminder_id);
        return { text: item?.status === 'pending' ? `这条已设置，${localTime(item.due_at)}提醒你${item.title}。` : '这条提醒已经结束或取消了。' };
      }
      if (draft.status !== 'pending' || draft.expires_at <= now() || draft.payload.dueAt <= now()) {
        store.cancelPendingEventDraft(draft.id);
        return { text: '主人，这条待确认的提醒已经失效，还没有设置。再告诉我一个未来的时间吧。' };
      }
      if (command.action === 'event-explain' || !draft.offered_at) return offerLocalDraft(draft);
      const item = store.confirmEventDraft(draft.id, now());
      return { text: `好，主人，已经记进日程，${localTime(item.due_at)}提醒你${item.title}。`, created: item };
    }
    if (draft?.payload.needSubject && !(command.action === 'event-refine' && command.event)) {
      if (command.action === 'event-offset') store.saveEventDraft({ ...draft.request, offsetMs: command.offsetMs }, draft.payload, now());
      return { text: ASK_SUBJECT };
    }
    if (draft?.payload.unresolved && ['event-confirm','event-explain','event-offset'].includes(command.action)) {
      if (command.action === 'event-offset') store.saveEventDraft({ ...draft.request, offsetMs: command.offsetMs }, { unresolved: true }, now());
      return { text: '主人，开始时间还没核对好，这条尚未创建。可以补充队别、赛事或官方赛程链接，再说“重新查”。' };
    }
    if (command.action === 'event-confirm' && draft?.expires_at > now() && draft.payload.dueAt > now()) {
      if (draft.status !== 'pending') return { text: '这条待确认提醒已经失效了，主人。再查一次时间吧。' };
      if (!draft.offered_at) return { text: '主人，我还没把查到的时间完整告诉你，先核对一下。', ...offer(draft) };
      const item = store.confirmEventDraft(draft.id, now());
      return { text: `好，主人，已经记进日程，到${new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(item.due_at)}叫你${item.title}。`, created: item };
    }
    if (command.action === 'event-explain' && draft?.expires_at > now()) {
      if (draft.status === 'confirmed') {
        const item = store.get(draft.reminder_id);
        return { text: item?.status === 'pending' ? `按${timeZone === 'Asia/Shanghai' ? '北京时间' : timeZone}，当前日程是${new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'full', timeStyle: 'short' }).format(item.due_at)}提醒你${item.title}，已经设好啦。` : '这条提醒已经结束或取消了。' };
      }
      return offer(draft);
    }
    if (command.action === 'event-offset' && draft?.expires_at > now()) {
      const value = { ...draft.payload, ...(command.title ? { title: command.title } : {}), offsetMs: command.offsetMs, dueAt: draft.payload.eventAt - command.offsetMs };
      if (draft.status === 'confirmed') {
        const item = store.get(draft.reminder_id);
        if (!item || item.status !== 'pending') return { text: '原提醒已经结束或取消了，主人。需要的话重新告诉我要安排的事情吧。' };
        value.replaces = { id: item.id, expectedAt: item.updated_at };
      }
      if (value.dueAt <= now()) return { text: '这个提前量对应的时间已经过了，主人。换个更短的提前量，或改成具体时间吧。' };
      const next = store.saveEventDraft({ ...draft.request, ...(command.title ? { title: command.title } : {}), offsetMs: command.offsetMs }, value, now());
      return offer(next);
    }
    let request = command.action === 'event-lookup' ? command : draft?.request;
    if (command.action === 'event-offset' && request) request = { ...request, offsetMs: command.offsetMs, ...(command.title ? { title: command.title } : {}) };
    if (command.action === 'event-refine' && request) request = { ...request, ...(command.event ? { event: command.event } : {}), ...(command.sourceUrl ? { sourceUrl: command.sourceUrl } : {}) };
    if (!request) return { text: '这条待确认提醒已经没有了，主人。再告诉我要提醒的事情吧。' };
    if (draft?.status === 'confirmed') {
      const item = store.get(draft.reminder_id);
      if (!item || item.status !== 'pending') return { text: '原提醒已经结束或取消了，不会重新添加。需要新提醒的话，重新告诉我吧。' };
      request = { ...request, replaces: { id: item.id, expectedAt: item.updated_at } };
    } else if (draft?.payload.replaces) request = { ...request, replaces: draft.payload.replaces };
    store.clearEventDraft();
    if (request.noSearch) return { text: '好，这次不联网。主人告诉我事件的具体开始时间，我再按提前量安排。' };
    let found;
    try { found = await resolve(request, { signal, now: now(), timeZone }); }
    catch (error) { signal?.throwIfAborted(); store.saveEventDraft(request, { unresolved: true }, now()); throw error; }
    signal?.throwIfAborted();
    const value = validateEventTime(found.data, found.sources || [], request, now());
    if (!value) {
      store.saveEventDraft(request, { unresolved: true }, now());
      return { text: '主人，这次没查到能核对日期、时间和时区的一致赛程，还没有创建提醒。可以补充赛事、队别或官方赛程链接，我再查；也可以直接告诉我开始时间。', sources: (found.sources || []).map(({ title, url }) => ({ title, url })) };
    }
    if (request.replaces) value.replaces = request.replaces;
    const next = store.saveEventDraft(request, value, now());
    return offer(next);
  }
  function choicesFor(draft) {
    return { id: 'eventReminders', expiresAt: Math.min(draft.expires_at, draft.payload.dueAt),
      valid: () => {
        const current = store.eventDraft();
        return current?.id === draft.id && current.status === 'pending' && Boolean(current.offered_at);
      },
      accept: { label: draft.payload.replaces ? '确认改期' : '设置提醒', command: { action: 'event-confirm', id: draft.id } },
      decline: { label: draft.payload.replaces ? '保留原时间' : '暂不设置', command: { action: 'event-cancel', id: draft.id } } };
  }
  function offer(draft) {
    const text = proposalText(draft.payload, timeZone);
    const expected = text.replace(/\s/gu, '');
    let delivered = '';
    return { text, choices: choicesFor(draft), sources: [{ title: draft.payload.source.title, url: draft.payload.source.url }],
      onDelivered(part) { delivered += part.replace(/\s/gu, ''); if (delivered === expected) store.offerEventDraft(draft.id, now()); } };
  }
  const localTime = stamp => new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(stamp);
  function offerLocalDraft(draft) {
    const text = `主人，是要我${localTime(draft.payload.dueAt)}提醒你「${draft.payload.title}」吗？确认后我再设置。`;
    const expected = text.replace(/\s/gu, '');
    let shown = '';
    return {
      text,
      choices: choicesFor(draft),
      onDelivered(part) { shown += part.replace(/\s/gu, ''); },
      onComplete() { if (shown === expected) store.offerEventDraft(draft.id, now()); },
      onAborted() { store.cancelPendingEventDraft(draft.id); },
    };
  }
  function offerLocal(command, { signal, retryKey } = {}) {
    signal?.throwIfAborted();
    const draft = store.saveEventDraft({ action: 'local-candidate', retryKey }, { dueAt: command.dueAt, title: command.title }, now());
    return offerLocalDraft(draft);
  }
  return { route, handle, offerLocal, clear: () => store.clearEventDraft() };
}

module.exports = { parseEventReminder, validateEventTime, createEventReminderFlow, proposalText, parseInstant, offsetOf };

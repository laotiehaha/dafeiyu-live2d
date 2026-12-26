'use strict';

const DAY = 86400000;
const sensitive = /密码|口令|验证码|密钥|身份证|银行卡|手机号|详细住址|pass(?:word|code)|api[ _-]?key|bearer\s|sk-[\w-]{12,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{7,}/iu;
const untrusted = /假设|假如|比如|开玩笑|角色扮演|故事里|小说|梦见|我朋友|他说|她说|听说|据说|如果|要是|[“”「」『』"]/u;
const keyOf = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s，,。！!？?；;：:]/gu, '');
const sentences = text => [...String(text || '').matchAll(/([^。！？!?；;\r\n]+)([。！？!?；;]|$)/gu)]
  .filter(([, , end]) => !/[？?]/.test(end)).map(([, line]) => line.trim()).filter(Boolean);
const exactSentence = (text, quote) => sentences(text).includes(String(quote || '').trim().replace(/[。！!；;]+$/u, '').trim());
const safeQuote = value => typeof value === 'string' && value.trim().length >= 2 && value.length <= 160 &&
  !sensitive.test(value) && !untrusted.test(value) && !/[？?\x00]/u.test(value) && !/(?:吗|么|呢)[。！!]?$/u.test(value);
const WEEKDAY = /((?:上|本|这|下)?)(?:周|星期|礼拜)([一二三四五六日天])/u;
const DATE = /20\d{2}[-年/]\d{1,2}[-月/]\d{1,2}日?|(?:去年|今年|明年)?\d{1,2}月\d{1,2}[日号]?|(?:上|本|这|下)?(?:周|星期|礼拜)[一二三四五六日天]|今天|昨天|昨晚|前天|明天|后天|今早|今晚|刚才|刚刚|20\d{2}年|去年|今年|上周|本周|下周|上个月|本月/gu;
const TOPIC_REFERENCE = /上次那个|之前那个|刚才那个|这(?:个|件)(?:计划|事情|事)|那(?:个|件)(?:计划|事情|事)|^(?:那个|这个)(?:[，,。？！?!]|$)/u;
const NEGATIVE_OUTCOME = /(?:后来|最终|最后|其实)(?:我|还是|也)?(?:没有|没)(?:去|参加)|没(?:能|有)成行/u;

function timeRange(text, now = Date.now(), upcoming = false) {
  const current = new Date(now), y = current.getFullYear(), m = current.getMonth(), d = current.getDate();
  const range = (year, month, day, count = 1, label = '') => {
    const from = new Date(year, month, day), to = new Date(year, month, day + count);
    if (from.getFullYear() !== year || from.getMonth() !== month || from.getDate() !== day) return { explicit: true, invalid: true, label };
    return { explicit: true, from: +from, to: +to, label };
  };
  const absolute = String(text).match(/(20\d{2})[-年/](\d{1,2})[-月/](\d{1,2})日?/u);
  if (absolute) return range(+absolute[1], +absolute[2] - 1, +absolute[3], 1, absolute[0]);
  const date = String(text).match(/(?:(去年|今年|明年))?(\d{1,2})月(\d{1,2})[日号]?/u);
  if (date) return range(y + ({ 去年: -1, 明年: 1 }[date[1]] || 0), +date[2] - 1, +date[3], 1, date[0]);
  const weekday = String(text).match(WEEKDAY);
  if (weekday) {
    const target = '一二三四五六日'.indexOf(weekday[2] === '天' ? '日' : weekday[2]);
    const today = (current.getDay() + 6) % 7;
    const week = ({ 上: -1, 下: 1 })[weekday[1]] || (!weekday[1] && upcoming && target < today ? 1 : 0);
    const day = new Date(y, m, d - today + target + week * 7);
    return range(day.getFullYear(), day.getMonth(), day.getDate(), 1, weekday[0]);
  }
  // A correction often contrasts two dates; only the explicit replacement is used.
  const corrected = String(text).match(/(?:更正[：:]?|改成|应该是|而是|才是|是)(今天|昨天|前天|明天|后天)/u);
  const relative = corrected?.[1] || String(text).match(/今天|昨天|昨晚|前天|明天|后天|今早|今晚|刚才|刚刚/u)?.[0];
  if (relative) {
    const delta = { 昨天: -1, 昨晚: -1, 前天: -2, 明天: 1, 后天: 2 }[relative] || 0;
    const day = new Date(y, m, d + delta);
    return range(day.getFullYear(), day.getMonth(), day.getDate(), 1, relative);
  }
  if (/上周|本周|这周|下周/u.test(text)) {
    const shift = /上周/u.test(text) ? -7 : /下周/u.test(text) ? 7 : 0;
    const monday = new Date(y, m, d - (current.getDay() + 6) % 7 + shift);
    return range(monday.getFullYear(), monday.getMonth(), monday.getDate(), 7, shift < 0 ? '上周' : shift > 0 ? '下周' : '本周');
  }
  if (/上个月|本月|这个月/u.test(text)) {
    const from = new Date(y, m - (/上个月/u.test(text) ? 1 : 0), 1), to = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    return { explicit: true, from: +from, to: +to, label: /上个月/u.test(text) ? '上个月' : '本月' };
  }
  const recent = String(text).match(/最近([1-9]|[12]\d|30)天/u);
  if (recent) return { explicit: true, from: +new Date(y, m, d - +recent[1] + 1), to: +new Date(y, m, d + 1), label: recent[0] };
  const year = String(text).match(/(20\d{2})年|去年|今年/u);
  if (year) { const yearValue = year[1] ? +year[1] : y - (year[0] === '去年' ? 1 : 0); return { explicit: true, from: +new Date(yearValue, 0, 1), to: +new Date(yearValue + 1, 0, 1), label: year[0] }; }
  return { explicit: false };
}

function classify(quote) {
  if (!safeQuote(quote)) return '';
  if (/^(?:我|请|帮我|请帮我)?(?:取消(?:了)?|删掉|删除).{0,40}(?:提醒|闹钟|日程)[。！!]?$/u.test(quote)) return '';
  if (/(?:不要|别|不打算|不准备|不想|没有|没|不)取消/u.test(quote)) return '';
  if (/取消(?:了)?|作废|不去了|不做了|不再准备|不准备|不打算|不用再问|别再问/u.test(quote) || NEGATIVE_OUTCOME.test(quote)) return 'cancelled';
  if (/(?:没有|还没|并未|未|没).{0,8}(?:完成|做完|写完|搞定|提交|通过|结束|跑通|修好|修复|解决|部署)/u.test(quote)) return 'planned';
  if (/准备|打算|计划|想要|明天|后天|下周|下个月|将要|将会/u.test(quote) && !/已经.{0,16}(?:完成|做完|写完|提交|交完|搞定)/u.test(quote)) return 'planned';
  if (/完成了|做完了|写完了|交完了|提交了|搞定了|通过了|结束了|跑通了|部署了|修好了|修复了|解决了|上线了|改好了|做好了|去了|参加了|看完了|买了|吃了|聊了|聊过|一起.{0,12}(?:改完|做完|写完)|已经.{0,20}(?:完成|做完|提交|搞定)|终于.{0,20}(?:完成|做完|写完|交完|搞定)|今天.{0,20}(?:完成|做完|写完|交完|搞定)|刚.{0,20}(?:完成|做完|写完|交完|搞定)/u.test(quote)) return 'occurred';
  return '';
}

function followupFinished(text,topic) {
  if (!safeQuote(text) || !topic) return false;
  return text.split(/[。！!；;，,]/u).some(part=>keyOf(part).includes(keyOf(topic)) &&
    !/没|未|不算|差点|快要|准备要|还差/u.test(part) &&
    /完成了|做完了|写完了|已提交|提交了|交完了|搞定了|结束了|解决了|修好了|处理好了|弄好了|通过了|跑通了|已(?:经)?.{0,14}(?:完成|做完|写完|解决|搞定|结束)/u.test(part));
}

function followupTopic(text) {
  const tail = text.match(/(?:再聊|接着聊|问问?我|关心一下)[，,\s]*(.+?)[。！!]?$/u)?.[1];
  return (tail || text).replace(/^(?:这个|一下)/u, '').replace(/(?:(?:准备|进展|写|做|改|处理|复习)?(?:得)?怎么样|的进展|的结果|的情况)[。！!]?$/u, '').replace(/[。！!]+$/u, '').trim().slice(0, 36) || '待续话题';
}

function eventTime(text, at) {
  const markers = [...String(text).matchAll(DATE)];
  const moved = reschedule(text, at);
  if (moved) return moved.to;
  const replacement = [...String(text).matchAll(/(?:改成|应该是|而是|才是|(?<!不)是)(今天|昨天|前天|明天|后天)/gu)].at(-1);
  if (replacement) return timeRange(replacement[1], at);
  const unique = new Set(markers.map(marker => { const range = timeRange(marker[0], at); return range.from + ':' + range.to; }));
  if (unique.size > 1 || /不是(?:今天|昨天|前天|明天|后天)/u.test(text)) return { explicit: false, uncertain: true };
  return timeRange(text, at, classify(text) === 'planned');
}

function reschedule(text, at) {
  if (!safeQuote(text) || /(?:如果|要是|想|能不能|要不要|是否|(?:不|别|不要|不用)\s*改|还没改|建议|可能)/u.test(text)) return null;
  const change = text.match(/(?:改到|改成|改为|推迟到|提前到|挪到)[：:，,\s]*/u);
  if (!change) return null;
  const destination = text.slice(change.index + change[0].length);
  const after = destination.match(DATE);
  if (after?.length !== 1 || !destination.startsWith(after[0]) ||
      !/^(?:再做|再去|进行|举行)?[了吧呀啊，,。！!\s]*$/u.test(destination.slice(after[0].length))) return null;
  const prefix = text.slice(0, change.index);
  const before = prefix.match(DATE);
  if (before?.length > 1) return null;
  const subject = prefix.replace(DATE, '').replace(/[，,、\s]/gu, '').replace(/^(?:请)?(?:我把|帮我把|把|从|原定)?/u, '');
  return { subject, from: before ? timeRange(before[0], at) : null, to: timeRange(after[0], at, true) };
}

module.exports = { followupFinished, DAY, sensitive, keyOf, sentences, exactSentence, safeQuote, timeRange, eventTime, classify, followupTopic,
  reschedule, TOPIC_REFERENCE, NEGATIVE_OUTCOME };

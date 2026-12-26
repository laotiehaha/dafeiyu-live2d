'use strict';

function reminderVerbs(text) {
  return [...text.matchAll(/提醒我|叫我|喊我|通知我|(?:跟|和|给|对)我(?:说|讲)(?:一?声|一?下)|告诉我(?:一?声|一?下)?/gu)];
}

const plainVerb = verb => /^(?:提醒我|叫我|喊我|通知我)$/u.test(verb);
const hasTimeCue = text => /提前|到时(?:候)?|(?:秒|分钟|小时|天)(?:钟)?(?:前|后|之前|之后|以后)|[\d零〇一二两三四五六七八九十半]\s*(?:秒|分钟|小时|天)(?:钟)?[，,\s]*$|\d{1,2}:\d{2}|[\d零〇一二两三四五六七八九十](?:点|时)/u.test(text);
const NO_SEARCH = /离线(?:说|聊|回答|模式|处理)|只(?:用|根据|按)(?:我|上面|以下|这段|给出|提供|原文|已有)|(?:不要|不用|不必|别|禁止)\s*(?:调用|使用|打开|进行|访问)?(?:外部|网络|网页|在线|互联网|检索|浏览器)|(?:不要|别|不用|不必|禁止)(?:再|去)?(?:联网|上网|搜索|搜|查(?:询|一下)?(?:网络|网上|公开资料)?)|(?:(?:这次|本轮)\s*)?不联网|(?:do not|don't|no) (?:browse|search|web search)/iu;

function reminderTitle(value) {
  const title = value.trim().replace(/^[，,：:\s]+|[。！!?？]+$/gu, '').trim();
  return /^(?:一声|一下)?(?:就行|就好|好不好|可以吗|好吗|吗|吧|啊|呀|啦|哦)?$/u.test(title) ? '' : title;
}

function isNarratedReminder(prefix) {
  return /[“「"]/u.test(prefix) || /如果|假如|比如|例如|之前(?:我|你|她|他|说|让|对话)|昨天|上次|刚才说|忘了|为什么|怎么没|没有|(?:他|她|别人|对方)(?:说|让|会)/u.test(prefix);
}

module.exports = { reminderVerbs, plainVerb, hasTimeCue, reminderTitle, isNarratedReminder, NO_SEARCH };

'use strict';

const normalize = input => input.normalize('NFKC').trim().replace(/^(?:大肥鱼|小鲸鱼|鲸鱼娘)[,\s]*/u, '');
const ask = /^(?:请问|问一下|我想问问?)?(?:你)?(?:现在)?(?:能不能|可不可以|可以|能否|能|会不会|会|有没有办法|是否可以)(?:帮我|替我)?/u;
const refuse = /^(?:[「『“"‘>]|如果|假设|比如|例如|不要|别|不用|我说过|她说|他说|解释|翻译|转述)/u;
const round = '(?:这(?:次|一?轮|个)|本轮|当前|正在跑的|下一(?:轮|次)|下轮|下次)';
const target = `(?:${round}(?:的)?)?DSH(?:(?:的|里|里的)?${round})?(?:(?:的)?(?:会话|任务|回合|进度)(?:的)?(?:${round})?)?`;
const watch = '(?:盯(?:一下|一眼|着|住|下)?|盯办|看着|看住|看一下|看一眼|跟踪|跟进|留意|关注|监看|监控)(?:一下)?';
const finish = '(?:(?:会话|任务|这(?:轮|次)|它|那轮|那次)?(?:跑完|做完|结束|完成|停下)(?:了|后|之后|的时候|时)?[,，]?(?:就|再|记得|到时候)?(?:告诉我|提醒我|通知我|叫我|喊我|跟我说|和我说|说一声)(?:一[声下次])?)';
const watchPattern = new RegExp(`^(${watch})(${target})(?:[,，]?(?:等|等到|一旦)?(?:DSH)?(${finish}))?$`, 'iu');
const finishPattern = new RegExp(`^(?:等|等到|一旦)?(${target})(${finish})$`, 'iu');
const statusPattern = new RegExp(`^(?:(?:看看?|查看|查一下|查查)${target}|${target}(?:现在怎么样|在跑|结束了|跑完了没|的状态|状态|的进度)|(?:支持|有)(?:盯办)?${target}(?:盯办|联动)?(?:功能|能力)?|(?:${watch})${target}(?:的事|的功能|的能力))$`, 'iu');
const capabilityQuestion = new RegExp(`^(?:一直|持续|实时|整个|只)?${watch}.*DSH(?:的)?(?:整个)?(?:会话|任务|回合|进度)?(?:的事)?$`, 'iu');
const correctionQuestion = new RegExp(`^(?:你(?:刚才|之前)?说)?(?:你)?(?:不是能|不是可以|不能|无法|没有权限)${watch}${target}(?:的事)?(?:[,，](?:是真|真的|对)的?)?$`, 'iu');
const looseWatchRequest = new RegExp(`^(?:先|一直|持续|实时|暂时)?${watch}[^;；。！？!?]{0,60}DSH[^;；。！？!?]{0,40}$`, 'iu');
const nextRound = /下一(?:轮|次)|下轮|下次/u;

function parseDshWatch(input) {
  const original = normalize(input);
  if (original.length > 180 || refuse.test(original) || !/d\s*s\s*h/iu.test(original)) return null;
  const questioned = ask.test(original) || /[吗么?？]\s*[。！!]*$/u.test(original);
  const directed = /^(?:(?:请问)?(?:你)?(?:现在)?(?:能不能|可不可以|可以|能否|能))?(?:(?:请你?|麻烦你)[,\s]*)?(?:帮我|替我)/u.test(original);
  if (questioned && correctionQuestion.test(original.replace(/\s+/gu, '').replace(/[。！!？?]+$/u, '').replace(/[吗么]$/u, ''))) return { action: 'dsh-status' };
  const text = original.replace(ask, '').replace(/^(?:(?:请你?|麻烦你|帮我|替我|我想让你|我想请你)[,\s]*)+/u, '')
    .replace(/\s+/gu, '').replace(/[。！!？?]+$/u, '').replace(/[吗么吧啦呀]+$/u, '');
  if (refuse.test(text) || /^(?:不|别)/u.test(text)) return null;
  const watched = watchPattern.exec(text);
  if (watched) {
    const [, verb, scope, ending] = watched;
    if ((questioned && !directed && !ending) || (/^看(?:一下|一眼)$|^监控/u.test(verb) && !ending)) return { action: 'dsh-status' };
    return { action: 'dsh', next: nextRound.test(scope) };
  }
  const ended = finishPattern.exec(text);
  if (ended) return { action: 'dsh', next: nextRound.test(ended[1]) };
  if (statusPattern.test(text)) return { action: 'dsh-status' };
  // A direct question about DSH watching which asks for an unsupported scope
  // should get an accurate capability answer, never guess what to bind.
  if (questioned && capabilityQuestion.test(text)) return { action: 'dsh-status' };
  if ((questioned || directed) && !/(?:不要|不用|别|不必)/u.test(text) && looseWatchRequest.test(text)) return { action: 'dsh-status' };
  return null;
}

function parseDshRoundAnswer(input) {
  const value = normalize(input).replace(/\s+/gu, '').replace(/[。！!吧啦]+$/u, '');
  if (/^(?:(?:那)?就)?(?:帮我)?(?:盯(?:着)?|看着|等)?(?:下一(?:轮|次)|下轮|下次)$/u.test(value)) return true;
  if (/^(?:(?:那)?就)?(?:帮我)?(?:盯(?:着)?|看着)?(?:这(?:一?轮|次)|当前(?:这轮|回合)|本轮)$/u.test(value)) return false;
  return undefined;
}

const DSH_STATE_HINTS = Object.freeze({
  'store-unavailable': '委托记录暂时打不开，可以在管理器的「日程 → 委托」检查。',
  'trial-off': '请先在「日程 → 委托」启用临时委托。',
  'link-off': 'DSH 会话联动没开。请在「DSH 联动」勾选「启用 DSH 会话联动」并保存。',
  'no-directory': '还没配置 DSH 会话目录。可以在「DSH 联动」补上。',
  starting: 'DSH 会话观察正在启动，等「DSH 联动」页显示会话后再试。',
  disconnected: 'DSH 会话观察暂时没连上，请在「DSH 联动」检查状态。',
  choose: '现在还不能唯一确定目标。请在「DSH 联动」先锁定要盯的会话。',
  'no-session': '还没找到可用的 DSH 主会话。请先打开或在「DSH 联动」选中要盯的会话。',
  idle: '已选中的会话现在没有正在进行的回合，可以让我盯下一轮。',
  active: '已选中的会话正在跑一轮，可以盯这轮，也可以等下一轮。',
});

const DSH_ABILITY = '我可以盯住指定的 DSH 会话的一轮，结束后告诉你。回合结束不等于任务成功。';

module.exports = { parseDshWatch, parseDshRoundAnswer, DSH_STATE_HINTS, DSH_ABILITY };

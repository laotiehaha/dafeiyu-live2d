'use strict';

const normalize = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[\s，。！？、,.!?“”「」]/gu, '');
const stock = ['值班账', '本鱼', '白饭', '再说一次', '有什么需要', '还想聊什么', '还有什么想聊', '随时告诉我'];
const ignored = new Set(['主人', '大肥鱼', '鲸鱼娘', '可以', '这个', '那个', '真的', '已经', '就是', '一下', '今天', '现在', '还是', '时候', '觉得', '知道', '自己', '什么', '没有', '这样', '那个', '我们', '所以', '如果', '需要', '问题', '一起', '不是']);
const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const grams = text => new Set([...normalize(text).matchAll(/[\p{Script=Han}a-z\d]{2,}/gu)].flatMap(([run]) => {
  const chars = [...run], parts = [];
  for (let i = 0; i < chars.length - 1; i++) parts.push(chars.slice(i, i + 2).join(''));
  return parts;
}));

// Session-local: no second transcript file, database migration or extra model.
function createExpressionHistory({ now = Date.now, limit = 24, maxAge = 2 * 60 * 60 * 1000 } = {}) {
  let rows = [];
  function trim() { rows = rows.filter(row => now() - row.at <= maxAge).slice(-limit); }
  function record(turn, part, text) {
    if (!text?.trim()) return;
    trim();
    let row = rows.find(item => item.turn === turn);
    if (!row) { row = { turn, at: now(), parts: new Set(), text: '' }; rows.push(row); }
    if (row.parts.has(part)) return;
    row.parts.add(part);
    // A pathological long answer is still bounded, including the part set.
    if (row.parts.size > 64) row.parts.delete(row.parts.values().next().value);
    row.text = [...(row.text + text)].slice(-480).join('');
    row.at = now();
    trim();
  }
  function hint(input) {
    trim();
    if (/再(?:说|讲|解释)(?:一遍|一次)|重复|重说|确认|报时|几点|叫什么|名字/u.test(input)) return '';
    const recent = rows.slice(-8);
    if (recent.length < 3) return '';
    const asked = normalize(input);
    const count = new Map();
    for (const row of recent) {
      const phrases = new Set(stock.filter(phrase => normalize(row.text).includes(phrase)));
      if (!/代码|报错|定义|参数|安装|模型|接口|配置|解释|函数|语音|提醒/u.test(input)) {
        for (const { segment, isWordLike } of words.segment(row.text)) {
          if (isWordLike && /^[\p{Script=Han}]{2,6}$/u.test(segment) && !ignored.has(segment)) phrases.add(segment);
        }
      }
      for (const phrase of phrases) if (!asked.includes(phrase)) count.set(phrase, (count.get(phrase) || 0) + 1);
    }
    const frequent = [...count].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
    const selected = [];
    for (const [phrase] of frequent) {
      if (selected.some(other => other.includes(phrase))) continue;
      const candidate = JSON.stringify([...selected, phrase]);
      if (Buffer.byteLength(candidate, 'utf8') > 90) break;
      selected.push(phrase);
      if (selected.length >= 4) break;
    }
    return selected.length ? JSON.stringify(selected) : '';
  }
  function repetition(text) {
    trim();
    const query = grams(text);
    if (query.size < 8) return { score: 0, turns: [] };
    const matches = rows.map(row => {
      const terms = grams(row.text);
      const overlap = [...query].filter(term => terms.has(term)).length;
      return { turn: row.turn, score: overlap / Math.max(query.size, terms.size) };
    }).filter(row => row.score >= 0.6);
    return { score: Math.max(0, ...matches.map(row => row.score)), turns: matches.map(row => row.turn) };
  }
  return { record, hint, repetition, clear: () => { rows = []; }, size: () => { trim(); return rows.length; } };
}

// Only inspect turns already selected for this request. These features are never
// stored, and no words from the replies are interpolated into instructions.
function expressionPattern(value) {
  const text = String(value || '').trim();
  const first = text.replace(/^[\s…~～。！「“]+/u,'');
  const opening = first.match(/^[\p{L}\p{N}]{1,4}/u)?.[0] || '';
  return {
    opening,
    address: /主人/u.test(text),
    question: /[?？][”」~～]*$/u.test(text),
    paragraphs: /\n\s*\n/u.test(text),
    advice: /要不|不如|记得|试试|建议|可以先|先.{1,18}(?:再|然后)|[，。！\s]先|^先/u.test(text),
    stock: stock.some(word=>text.includes(word)),
  };
}

const hush = /(?:先|就)?(?:别|不用|不要)(?:再|一直)?(?:追问|问|说了|劝|给建议)|安静(?:点|一|会)|陪我坐|听我说完/u;
const more = /详细|仔细解释|展开(?:说|讲|解释)|具体(?:些|点|讲|说)|分步骤|一步步|从头到尾|完整(?:讲|说|解释)|讲清楚/u;
function cadenceHint(input, recent = [], {repeat=true, habits, persona, preferences, route} = {}) {
  const text = String(input || '').trim();
  if (!text || /原样|照着念|逐字|重复一遍|再(?:说|讲|解释)(?:一遍|一次)|复述|重说/u.test(text)) return '';
  const history = recent.filter(m=>!m.origin);
  const short = /(?:不用|别|不必|不要)(?:说得|太|那么)?详细|说短点|简短|只说|只要结果|一句话(?:说|讲|解释)/u.test(text);
  const settings = {...habits?.active,...habits?.session,...habits?.immediate};
  const task = /怎么(?:办|做|解决|处理|弄|写)|帮我|教我|列出|解释|建议一下|给.{0,4}(?:建议|方案)|对比|总结|翻译|算一下|写一|查一下|核实|提醒我|报错/u;
  // The direction is a small nudge within the existing prompt. It never edits a reply.
  if (more.test(text) && !short)
    return '按要求完整讲清楚，给足步骤、理由或例子，不因闲聊节奏省略内容。';
  if (route==='lookup' || (route==='followup' && history.some(m=>m.sources?.length)) || task.test(text))
    return short ? '按要求只给指定的结果，略去称呼和补充。核实信息以工具回执为准。' :
      '先办正事，求助就给具体办法，核实信息以工具回执为准。保留必要细节和澄清，上一句的玩笑到这里就好。';
  const prior = history.findLast(m=>m.role==='user')?.content || '';
  const quiet = hush.test(text) || (hush.test(prior) && /陪我|坐会|好累|嗯|歇会/u.test(text));
  const cues = [];
  if (/换个?话题|不聊这个|不说这个/u.test(text)) cues.push('换话题就放下旧梗，直接聊点别的。');
  else if (/别得意|收敛|别闹|适可而止|已经结束|别逗/u.test(text)) cues.push('顺着这句收住，别再讨回应或催促。');
  else if (quiet) cues.push('陪在旁边就够了。轻声应一句，不追问，不列建议，不替对方安排事情。');
  else if (/加班|累了|好累|有点累|低落|委屈|心烦|难受|没劲/u.test(text))
    cues.push('只接住这件具体的小事。可以心疼，也可以只陪一会儿，没求办法就不忙着安排。');
  else if (/可爱|真棒|真厉害|靠谱|多亏你|谢谢你|还好有你|夸你/u.test(text))
    cues.push('被夸时认领自己得意的那一点，或害羞到说半句停住。可以俏皮地讨夸，别每次都用同一招。');
  else if (/还差|没做完|还没完|没改完|没交|还没好/u.test(text)) cues.push('以最新更正为准，收回刚才的庆祝，别猜缺哪一段。');
  else if (/逗你|开玩笑|故意的|笑我|得意|骗你的|脸红/u.test(text))
    cues.push('听懂玩笑就接一下，可以假装一本正经地偏心自己。对方认真时就收住。');
  else if (/搞定|做完|改完|交了|成功了|完成了|弄好了/u.test(text))
    cues.push('一起乐一下，只说已知的成果，不编造一起做过的步骤或困难。结束了就放下，不加新任务。');
  else if (/你(?:更|最)?(?:喜欢|想|爱|选)|你觉得|你呢|二选一/u.test(text))
    cues.push('挑一个你真偏爱的，说一个属于你的小理由，不把选择推回去。');
  else cues.push('从刚听到的一个细节自然接话，有自己的反应就说，也可以说半句停住。');

  if (short) cues.push('按这轮要求简短说。');
  else if (settings.length==='detailed' && !quiet) cues.push('有内容就充分展开。');
  const previous = history.filter(m=>m.role==='assistant').slice(-2);
  if (repeat && previous.some(m=>/值班|半勺|白饭|便签|打捞|本鱼/u.test(m.content)) &&
      !/值班|半勺|白饭|便签|打捞|本鱼/u.test(text) && !/(?:每次|每句|一定|必须).{0,15}(?:值班|半勺|白饭|便签|打捞|本鱼)/u.test(persona||'')) {
    cues.push('刚用过人设里的梗，这轮让它歇一歇，用眼前的话题表现性格。');
  }
  const rows = previous.map(m=>expressionPattern(m.content));
  if (repeat && rows.length===2) {
    const [a,b] = rows, avoid = [];
    const explicit = /(?:每句|每次|每一[次句轮]|一直|必须|总是|都).{0,12}(?:叫|称呼|主人)|称呼我|叫我/u;
    if (a.address && b.address && !explicit.test([text,persona,preferences].join(' '))) avoid.push('省去称呼，换个起头');
    if (a.opening && a.opening===b.opening && a.opening!=='主人') avoid.push('换个起头');
    if (a.paragraphs && b.paragraphs && settings.length!=='detailed') avoid.push('不用固定分段');
    if (a.advice && b.advice) avoid.push('省掉例行建议');
    if (a.question && b.question && !quiet && settings.followups!=='more' && !/问我|提问|猜猜/u.test(text)) avoid.push('不用问句收尾');
    if (avoid.length) cues.push('前两轮连续用了相似句式，这轮可以'+avoid.join('、')+'。');
  }
  return cues.join('');
}

module.exports = { createExpressionHistory, expressionPattern, cadenceHint };

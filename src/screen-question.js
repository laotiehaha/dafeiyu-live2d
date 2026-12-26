'use strict';

const { NO_SEARCH } = require('./reminder-language');

// Only interpret the user's final utterance. Never examine screen text, titles,
// model responses or conversation memory to grant permission to take a frame.
const noImage = /(?:别|不要|不用|不必|不许|禁止|无需|不准|先不|不想|拒绝|停止|关闭|结束|取消|退出|暂停|关掉|关了|停掉|不再|不让|(?<!能)不能).{0,8}(?:看|读屏|截图|截屏|识图|发图|发送|上传|传图|共享|分享|陪看|视觉|识别)|只聊[天文]|纯文字|仅文字|只用文字|只听我说|不用图片|别发|不发图|不截图|不上传|不共享|不用发/u;
const quoted = /(?:假如|比如|如果我说|假设|举例|打个比方|转述|我说过|他说|她说|原话是|翻译这句)|^(?:(?:翻译|解释)(?:一下)?)?[“「『"]/u;
const lead = /^(?:(?:主人想让你|麻烦你?|请问|请|帮我|给我|能不能|可不可以|能否|可以|能|你|再|现在|刚才|刚刚|仔细|来|觉得|知道|那(?=[这上下]))[,]*)+/u;
const look = /^(?:看不看得到|看不看得见|看清(?:楚)?了?|看一看|看一下|看看|看下|看一眼|瞧瞧|瞅瞅|看得见|看得到|看见了?|看到了?|看了?|读一下|读下|识别一下|分析一下|评价一下|点评一下|观察一下|念一下|说说|总结一下|解读一下|总结|解读)/u;
const visualObject = /^(?:这|那|当前|现在|刚才|刚刚|此|上|下)?(?:一|两|几)?(?:个|份|张|页|段|块|条|面|幅)?(?:pptx?|幻灯片|屏幕|共享的?(?:画面|窗口|屏幕|内容)|画面|显示器|窗口|页面|网页|截图|图片|图(?=[,。?!]|$|里|上|中|的)|照片|视频|表格|报错|错误提示|弹窗|提示框|界面|桌面|代码|文档|比分|游戏|[左右][上下]角|[左右]边|中间)/iu;
const location = /(?:屏幕|画面|窗口|界面|页面|桌面|幻灯片|pptx?|图片|截图|这张图|视频|表格|网页|弹窗)(?:里|中|上|左|右|下方|顶部|底部|的?内容|显示|讲了|写了)|[左右][上下]角/iu;
const reference = /^(?:这|那|上|下|当前|现在的|刚才的)(?:一|两|几)?(?:页|张图|个(?:画面|窗口|界面|页面|弹窗|报错|图标|按钮|提示|配色|布局|视频|游戏|错误)|(?:个|份)?(?:pptx?|文档|幻灯片)|段(?:代码|视频))/iu;
const details = /(?:什么|啥|哪|几|多少|有没|是谁|谁在|怎么|如何|对吗|能否|吗|呢|好看|怎样|写的|写着|显示的|的内容|内容是|意思|读一读|读出来|能看|分析|解释)/u;
const activity = /^我(?:现在|刚才|刚刚|目前)?(?:正?在干嘛|(?:正?在(?:干|做|打|玩|看|用|放)(?:的是)?|打开了|[看玩]的(?:是)?)(?:什么|啥|哪[个款部])(?:视频|游戏|软件|电影|节目|网页)?)[呀啊呢了嘛么吗]*$/u;
const share = /^我?(?:现在|正在|当前)?共享的?(?:内容|屏幕|窗口|画面)?(?:上|里)?(?:[有是](?:啥|什么)|写了什么|你?能?(?:看到|看见|看得到|看得见|看清)了?吗)/u;
const instructions = /(?:怎么|如何|怎样)(?:设置|开启|打开|打字|截图|录屏|共享|下载|安装|关闭|制作|编写|创建)|(?:帮我|请)(?:写|做|制作|生成|创建|推荐)/u;
const identify = /^这(?:里|个|儿)?(?:写的|显示的)?是?(?:什么|啥|哪里|谁)[呀啊呢吗]*$/u;
const followUp = /^(?:那|然后)?(?:这|那)(?:一个|个|里|边|一处|一张|张|部分|页|份|张图)(?:呢|怎么样|是啥|怎么改|怎么看|好看吗)$/u;

function asksForSharedView(input, recent = false) {
  if (typeof input !== 'string') return false;
  const raw = input.normalize('NFKC').trim();
  const text = raw.replace(/\s+/gu, '').replace(/[。!?,~…]+$/u, '')
    .replace(/^(?:大肥鱼|小鲸鱼|鲸鱼娘|鲸鱼|小鲸)[,。!]*/u, '');
  if (!text || NO_SEARCH.test(raw) || NO_SEARCH.test(text) || noImage.test(text) || quoted.test(text)) return false;

  const q = text.replace(lead, '');
  if (instructions.test(q)) return false;
  if (activity.test(q) || share.test(q) || identify.test(q)) return true;
  if (/^(?:是什么画面|(?:当前|现在的?)?(?:屏幕|画面|桌面)是什么|这?上面(?:写|显示).*(?:啥|什么))$/u.test(q)) return true;
  if (/^(?:画面变了吗|看[到见]了?没|我(?:现在|刚刚|刚才)(?:干嘛|干啥|干什么|做什么)[呢呀啊吗]?)$/u.test(q)) return true;
  if (/^(?:发生了什么|有什么变化)[呀啊呢吗]*$/u.test(q)) return recent || /刚才|刚刚|现在/u.test(text);
  if (details.test(q) && (location.test(q) || reference.test(q.replace(/^我(?:的)?/u, '')))) return true;

  const verb = q.match(look)?.[0];
  if (!verb) return recent && followUp.test(q);
  const rest = q.slice(verb.length).replace(/^[,。]*(?:一?下)?/u, '');
  if (activity.test(rest) || identify.test(rest) || share.test(rest)) return true;
  if (/^(?:这?[上下]面|这[一]?页)(?:的|写|讲|说|显示|有)/u.test(rest)) return true;
  if (/^(?:图片处理|游戏攻略|视频教程|视频[吗么]|游戏[吗么]|代码规范|文档模板|PPT模板)/iu.test(rest)) return false;
  if (/^(?:我正在看的东西吗|(?:这里|那边)(?:有|写了|显示|的内容)(?:什么|啥)?[呀啊呢吗]?)$/u.test(rest)) return true;
  if (/^(?:看见了?|看到了?|看得见|看得到)$/u.test(verb) && /^(?:吗|了没|了吗|没有|没|的?是?什么|啥)[呀啊呢了]*$/u.test(rest)) return true;
  const object = rest.replace(/^(?:我(?:这边)?的?)?(?:(?:当前|现在|刚才|刚刚)的?)?(?:正在|打开的|在看的)?/u, '');
  if (visualObject.test(object)) return true;
  if (/^(?:这(?:儿|里|个|页|一页|张)|那(?:个|里|页)|上面|下面)(?:[啊呀呢吧嘛]|[,。].*)?$/u.test(object)) return true;
  if (/^(?:发生了什么|有什么变化|哪一页|有什么|是什么|什么|啥)[呀啊呢了]*$/u.test(object)) return true;
  return recent && !rest && /^(?:看一下|看看|看下|看一眼|瞧瞧|瞅瞅)$/u.test(verb);
}

module.exports = { asksForSharedView };

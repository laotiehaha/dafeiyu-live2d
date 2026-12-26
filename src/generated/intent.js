// Generated from src/core. Run npm run core:build to update.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.splitRequest = splitRequest;
exports.asksForSilence = asksForSilence;
exports.speakingContext = speakingContext;
const listen = /^(?:你)?(?:先听我说(?:完)?|等我说完|听我讲完|先别插话)(?:吧|呀|嘛|一下)?$/u;
const resume = /^(?:接着说|继续(?:说|讲)?|刚才(?:说到哪了|讲到哪了)|(?:那|刚才)?第[一二三四五六七八九十\d]{1,2}[个束项种条款只盆支件位本张套份部]呢)$/u;
const clarify = { action: 'invalid', message: '主人，我还没改提醒。是把刚才那条往后推，还是另设一条？' };
const ending = /(?:再提醒我|稍后提醒我|晚点提醒我)(?:吧|啦|呀)?/u;
const compound = /^(?:(?:请|麻烦你|帮我|把|将|给我)*)(?:(?:(?:这|那|刚才那)一?条|第?\d+号)(?:提醒|日程)?[,\s]*)?(?:再过|过)?(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十半]{1,3})\s*(?:秒|分钟|小时|天)(?:后|以后)?再提醒我/u;
function splitRequest(text, edit) {
    const s = text.normalize('NFKC').trim().replace(/[。!?！？]+$/u, '').trim();
    if (listen.test(s) || asksForSilence(s))
        return { action: 'listen', quiet: asksForSilence(s) && !listen.test(s) };
    if (/^(?:请)?(?:别|不要|不用)取消(?:了)?[, ]*(?:改到|改成)/u.test(s)) {
        return { action: 'invalid', message: '主人，要改哪条提醒？请把编号和新时间一起告诉我，我先保留原来的。' };
    }
    if (/^(?:请|帮我)?(?:取消|删除).*(?:提醒|日程).*(?:不对|别取消|算了|不要|改成|改到)/u.test(s))
        return clarify;
    const boundary = s.match(ending);
    if (!boundary) {
        if (/^(?:晚|推迟|延后)(?:\d+|[零一二两三四五六七八九十半]{1,3})分钟[,\s]*(?:先听我说|等我说完)/u.test(s))
            return clarify;
        return;
    }
    const head = s.slice(0, boundary.index + boundary[0].length);
    // A named target is permitted only if the scheduler recognizes the entire prefix.
    if (/(?:先听我说|等我说完|刚才第).*(?:什么意思|怎么理解|是什么意思|怎么翻译|怎么说|会怎样|会怎么样|怎么处理)/u.test(s))
        return clarify;
    if (!compound.test(head) && /^(?:刚刚我说|刚才我说|我刚刚?说|我说过|之前说|这是|演示|请翻译|翻译|举例|示例)/u.test(s))
        return clarify;
    const rest = s.slice(head.length).replace(/^[,。！!、\s]+/u, '').trim();
    if (!rest)
        return;
    const wantsListen = listen.test(rest) || asksForSilence(rest);
    const wantsResume = resume.test(rest);
    if (wantsListen || wantsResume) {
        const command = edit(head);
        if (!command || command.action !== 'snooze')
            return clarify;
        return { ...command, response: wantsListen ? { kind: 'listen' } : { kind: 'resume', question: rest } };
    }
    if (!compound.test(head))
        return;
    if (/^(?:刚才|先听|那第|等我|先别|继续|接着|你先|别|不要|算了|不对|还是|取消|改成|改到)/u.test(rest) || /提醒我|别改|不要了|算了|改成|改到|[?？]/u.test(rest))
        return clarify;
}
function asksForSilence(input) {
    if (/^(?:我)?(?:今天|现在|这会儿)?(?:心里)?(?:有点|很|好|特别)?(?:烦|累|难过|不舒服|不开心|心烦)[，, ]*(?:你)?陪我(?:安静)?坐(?:一)?会儿?[。！!吧]*$/u.test(input.trim()))
        return true;
    return /^(?:请|你)?(?:安静一会儿?|先别说(?:了|话)?|先听我说(?:完)?|别插话|让我静静|陪我安静坐会儿?)[。！!吧]*$/u.test(input.trim());
}
function speakingContext(input) {
    // Direct requests and self reports outrank a previous playful mood.
    const s = input.replace(/[“「『"][^”」』"]*[”」』"]/gu, '').trim();
    const self = /(?:^|[，,。…\s])(?:我|我今天|今天我|其实我|但我|可是我|我现在|现在我)(?:也|真的|真|越来越|还是|特别|很|有点|太|好|挺|蛮|有些|不太|一点都|这会儿|现在|今天|觉得|感觉|心里|实在|非常|有那么点|已经|，|、|\s)*(?:难过|伤心|沮丧|失落|委屈|孤单|低落|不开心|不舒服|崩溃|心烦|想哭|撑不住|累|焦虑|很烦|无助|难受)/u;
    const personal = self.test(s) || /^(?:真|特别|很|太|好|有点|今天|真的)*(?:难过|想哭|不开心|撑不住)(?:啊|了|呀|。|！|…)*$/u.test(s);
    const story = !personal && /(?:剧情|故事|电影|剧里|剧中|角色|书里|台词|小说|她说|他说|举例|假如|如果|翻译)/u.test(s);
    const quiet = asksForSilence(input);
    const serious = personal || quiet || /^(?:请|你)?(?:别闹|认真点|别开玩笑|说正事|不要开玩笑|严肃点)(?:[，,。！!\s]|$)/u.test(s);
    const hint = personal ? '主人在说自己的难处。先接住这件具体的事，给他说话的空隙。语气轻一些，别把上一句的玩笑或得意带过来。'
        : story ? '留意情绪属于故事中的谁。可以有自己的感受，别把角色的遭遇安到主人身上。'
            : serious ? '主人想认真说话。收住玩笑，简短接话。' : '';
    return { personal, story, quiet, serious, hint };
}

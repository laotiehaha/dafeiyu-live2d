// Generated from src/core. Run npm run core:build to update.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onEveningReturn = onEveningReturn;
exports.invitationText = invitationText;
exports.namedPair = namedPair;
exports.namesReferenced = namesReferenced;
exports.pairUpdate = pairUpdate;
exports.petIdea = petIdea;
exports.latestIdea = latestIdea;
exports.sharedView = sharedView;
const namePair = /(?:取名(?:叫|为)?|起名(?:叫|为)?|分别叫|名字是|一(?:盆|只|个|株|棵)叫)[「“]?([\p{Script=Han}a-zA-Z0-9]{1,10}?)[」”]?(?:和|、|跟|[，,](?:另)?一(?:盆|只|个|株|棵)叫)[「“]?([\p{Script=Han}a-zA-Z0-9]{1,10})[」”]?(?:[，,。？！!\s]|$)/u;
// An explicit condition on the owner's return is not a fixed-time alarm.
// Only strip quotes enclosing the two names, never quotes around an instruction.
function onEveningReturn(text) {
    return /(?:晚上|今晚)(?:要是|等)?我回来(?:了|以后|之后|时)?[，, ]*(?:你)?再问问?我/u.test(text);
}
function invitationText(text) {
    if (!onEveningReturn(text))
        return text;
    let excerpt = text.replace(/(晚上|今晚)要是我回来/u, '$1我回来');
    if (namedPair(excerpt))
        excerpt = excerpt.replace(/(叫|取名|起名|和|、)[“「]([\p{Script=Han}a-zA-Z0-9]{1,10})[”」]/gu, '$1$2');
    return excerpt;
}
const hearsay = /假如|比如|如果|假设|好像|听说|他说|她说|故事|小说|要是|朋友说|梦见|引用|扮演/u;
function namedPair(text) {
    if (hearsay.test(text.replace(/(晚上|今晚)要是我回来/u, '$1我回来')))
        return;
    const found = text.match(namePair);
    if (!found?.[1] || !found[2] || found[1] === found[2])
        return;
    return [found[1], found[2]];
}
function namesReferenced(text, source) {
    return !hearsay.test(text) && namedPair(source)?.some(name => name.length > 1 && text.includes(name)) === true;
}
function pairUpdate(text, source) {
    if (!namesReferenced(text, source) || /[?？]|(?:吗|呢)[。！!]*$/u.test(text))
        return;
    if (/说错了|更正|改名|记错了|叫错了|换名字|改叫|不是.{1,12}而是/u.test(text))
        return 'corrected';
    if (/还没|可能|也许|差点|希望|快要|会不会|没准|大概|差一点|并没|不一定|快了/u.test(text))
        return;
    // The answer must match the question being followed up.
    const topic = source.split(/问问?我|再聊|接着聊/u).at(-1) || '';
    const results = [
        [/活|发芽|开花|长叶|抽芽|长势/u, /活(?:下|过)?来?了|活下来了|发芽了|开花了|冒芽了|长出.{0,4}叶|枯了|没救活|枯死了/u],
        [/赢|胜|比赛|夺冠/u, /赢了|获胜了|夺冠了|输了|胜出了/u],
        [/选|决定|定下|挑/u, /选了|选定|挑了|决定选|定了|就选/u],
    ];
    if (results.some(([question, result]) => question.test(topic) && result.test(text)))
        return 'answered';
}
// At most one playful idea per conversation. Read the visible column, never
// the delivery draft. This may influence a direct reply but cannot request work.
function petIdea(asked, shown) {
    if (hearsay.test(asked) || hearsay.test(shown) || !/(?:取名|起名|花名|名字|绰号|昵称|叫它|叫啥|叫什么|命名)/u.test(asked))
        return;
    const options = namedPair(shown);
    if (!options)
        return;
    const idea = sharedView(shown, shown);
    if (idea)
        return { options, idea };
}
function latestIdea(history, input, now, ttl) {
    if (!input || hearsay.test(input) || /别|不想|不要|换话题|忘掉|忘记|说错|更正/u.test(input))
        return;
    for (const row of history) {
        const age = now - Date.parse(row.at);
        if (!(age >= 0 && age < ttl) || /换个?话题|不(?:想|用|要)再?(?:聊|说|提|问)|别再?(?:问|提|说|聊)|算了|忘记|忘掉|改名|说错了|更正|就叫/u.test(row.question))
            break;
        if (row.context_ok !== 1 || !row.deliveryId || !row.answer)
            continue;
        const idea = petIdea(row.question, row.answer);
        if (!idea)
            continue;
        const ref = idea.options.some(name => input.includes(name)) ||
            /(?:这|那|刚才的?|之前的?)(?:两个?|个|些)?(?:名字|花名|昵称|绰号)|^(?:那|所以)?你(?:更?喜欢哪[个种一]|想好了吗)/u.test(input);
        if (ref)
            return { id: row.id, ...idea };
        return;
    }
}
function sharedView(source, shown) {
    const pair = namedPair(source);
    if (!pair)
        return;
    // A truncated sentence could mean the opposite of what it seems to say.
    return shown.match(/[^。！？!?\r\n]+[。！!]/gu)?.map(s => s.trim()).find(s => s.length <= 72 && !hearsay.test(s) && pair.some(name => s.includes(name)) &&
        /(?:^|[，,])(?:那|这次|嗯，|不过|所以)?我(?:更|就|倒是|还是|想|最|比较|有点|也|先|更想|会|觉得)*(?:押|看好|选|喜欢|猜|站|支持|偏爱|投|觉得)/u.test(s));
}

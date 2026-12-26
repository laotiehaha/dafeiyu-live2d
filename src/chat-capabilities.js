'use strict';

const { parseReminderCommand, parseReminderEdit, formatReminderTime, repeatText } = require('./schedule');
const {splitRequest} = require('./generated/intent');
const { parseEventReminder } = require('./event-reminder');
const { memoryCommand } = require('./memory');
const { parseProactiveDirective } = require('./proactive');
const { parseCommission, continueCommission, handleCommission } = require('./commission-commands');
const { parseFocus, focusReply, parseScheduleBrief, parseHabit, readHabit, greeting } = require('./daily-companionship');
const { hasTimeCue, isNarratedReminder, reminderVerbs, NO_SEARCH } = require('./reminder-language');
const { createHash } = require('node:crypto');
const { parseDesktopOperation } = require('./desktop-operations');
const { parseDshWatch, parseDshRoundAnswer, DSH_STATE_HINTS, DSH_ABILITY } = require('./dsh-watch-intent');

const LOCAL_DATE = { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' };

function localClockReply(input, now = new Date()) {
  const question = input.trim()
    .replace(/^(?:(?:大肥鱼|小鲸鱼|请问|请|麻烦你|告诉我)[，,\s]*)+/u, '')
    .replace(/[啊呀呢吗了啦吧。！？!?,，.\s]+$/u, '');
  if (/^(?:(?:现在|当前|本地|电脑上)(?:是|的)?)?(?:几点(?:钟|几分(?:几秒)?)?|什么时间|什么时刻|时间(?:是多少)?|报时|看(?:一下|下)?时间)$/u.test(question)) {
    const time = `${now.getHours()}点${now.getMinutes()}分`;
    return `现在是${time}${question.endsWith('几秒') ? now.getSeconds() + '秒' : ''}。`;
  }
  if (/^(?:今天|现在)(?:是)?(?:几月几[号日]|几[号日]|什么日期|哪一天|日期)$/u.test(question)) {
    return `今天是${now.toLocaleDateString('zh-CN', LOCAL_DATE)}。`;
  }
  if (/^(?:(?:今天|现在)(?:是)?)?(?:星期几|周几|礼拜几)$/u.test(question)) {
    return `今天是${now.toLocaleDateString('zh-CN', { weekday: 'long' })}。`;
  }
  if (/^(?:what time is it(?: now)?|(?:current|local) time|time now)$/iu.test(question)) {
    return `It's ${now.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })} here.`;
  }
  if (/^what(?: is|'s) (?:the date(?: today)?|today's date)$/iu.test(question)) {
    return `Today is ${now.toLocaleDateString('en', LOCAL_DATE)}.`;
  }
  return '';
}

const searchTool = {
  type: 'function',
  name: 'search_deepseek',
  description: '查找当前事实或可核对的公开来源。适用于用户明确要求联网或查证，以及新闻、天气、价格、实时状态、最新版本等会变化的信息。闲聊、创作、翻译、总结用户提供的材料和稳定常识直接回答。用户要求不联网时不要调用。每轮最多调用一次。用上下文补全指代，只查询必要的公开关键词。',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: '不超过 128 字的公开搜索关键词，避免包含个人信息或凭据' } },
    required: ['query'],
    additionalProperties: false,
  },
};

function capabilityPrompt(capabilities, options) {
  const rows = capabilityTable(capabilities, options);
  return '\n\n' + [
    '以下能力表由应用注册表生成，状态优先于人设和旧聊天。回答能力问题时只说明相关项目，不朗读整张表。',
    '本地对话由程序识别用户请求并执行；设置入口由主人操作。只有标为「本轮模型工具」的行可由你调用。',
    '已完成操作以应用回执为准。待确认、需补信息、不可用或失败都不代表已执行；缺少回执时不要假装做过，也不要凭印象否认表内能力。',
    '不能向其他人发消息，也不能删除或覆盖文件。',
    '工具编号 | 能力 | 入口 | 当前状态 | 用途和边界',
    ...rows.map(row => [row.toolName || row.id, row.name, row.channel, row.status, row.description].join(' | ')),
  ].join('\n');
}

const noWebRequested = text => NO_SEARCH.test(text);

// Only suppress the tool for high-confidence social/creative turns. Unknown
// questions keep the provider's choice, especially after a real search.
const verification = /(?:联网|上网)(?:帮我|给我|去)?(?:查|搜|核对|看|确认)|帮我(?:搜|查)|搜(?:一下|搜|一搜)|查(?:查|一下|一查|证|询|资料|看一下)|核实|核对|找(?:一下|找)?(?:官方|原文|来源|资料)|^(?:请|帮我|麻烦你|给我)?(?:搜索|搜下|查下)|^(?:please )?(?:search|browse|verify)\b/iu;
const lookup = /联网|上网|搜索|搜下|查下|官网|官方原文|实时|最新|刚发布|新闻|热搜|汇率|兑人民币|多少钱|现价|股价|比分|赛程|高铁|航班|开放时间|营业时间|活动时间|(?:今天|今晚|明天|现在|这周|周末|本周|近期|昨天|昨晚|刚刚).{0,30}(?:下雨|天气|降温|气温|赢了|哪场|几比几|比赛|展览|上映|发布|有票|价格|票价|限行)|https?:\/\/|\b(?:search|browse|weather|latest|price|verify)\b/iu;
const followup = /^(?:那|还有|再|换个|上一场|下一场|下场|现在呢|明天呢|昨天呢|结果|来源|具体时间|什么时候|几比几|几点|真的吗|确定吗|有更新)/u;
const social = /^(?:早(?:安|上好|呀|啊|哇)?|午安|晚上好|晚安|嗨|嘿|你好|哈喽|在吗|谢谢|辛苦了|抱抱|要抱抱|好困|好累|吃饱|想你|想抱|我回来|聊聊|随便聊|来击个掌|别担心我|夸我|你也休息|想听|给小猫取|讲个|说个|写个|编个|陪我|安慰我|哄哄我|撒个娇|你喜欢|要是我们|我没做错|我做好了|我完成了|我考过了|我不太舒服|今天不太顺|你在干嘛|我想和你聊|跟我说说话|摸摸头|晚点见)|开心|低落|累了|(?:好|很|有点|特别|有些)(?:累|烦|困|无聊|寂寞|孤单|郁闷|苦|可爱|厉害|温柔)|不想动|想休息|想你|想到你|想睡|陪我|坐会|发呆|输了|伤心|难受|真可爱|偷偷笑我|(?:雨声|风声|雷声)好大|讲故事|冷笑话|开玩笑|我好困|没精神|抱一下|今天很棒|我饿了|给我取个名字|给.{1,8}取个名字|^我把.+(?:收拾好|做好|写完|搞定)了/u;
function searchRoute(input, recent = [], enabled = true, legacy = false) {
  const text = String(input || '').normalize('NFKC').trim();
  if (noWebRequested(text)) return 'offline';
  if (!enabled) return 'disabled';
  if (legacy) return 'tools';
  const clean = text.replace(/^(?:大肥鱼|鲸鱼娘|小鲸鱼)[，,！!。\s]*/u,'');
  if (verification.test(clean) || lookup.test(clean)) return 'lookup';
  if (/^(?:你)?猜(?:猜|一下)?我(?:今天|刚才|刚刚|昨天)?(?:做了什么|干了什么|吃了什么|在做什么|在干嘛|干了啥|做了啥)[呀啦呢吗吧啊?!。~]*$/u.test(clean)) return 'direct';
  if (/^换(?:个|一个)?话题[,。! ]*(?:认真|请|帮我|给我|简单|详细|用一句话)*(?:解释|讲讲|说说|翻译|改写|讲个)/u.test(clean) &&
      !/今天|明天|最近|更新|事件|政策|现任|天气|行情|价格|发布|今年|版本|新规|何时|什么时候|哪里|几点|推荐|来源|资料/u.test(clean)) return 'direct';
  if (followup.test(clean) || (recent.slice(-4).some(m=>m.sources?.length || verification.test(m.content || '') || lookup.test(m.content || '')) &&
      /呢[?？。]*$|那个|这个|上次|同样|还是|也查|再看看|别的|继续/u.test(clean))) return 'followup';
  if (/^(?:请|帮我|给我)?(?:翻译|润色|改写|续写|总结(?:一下)?(?:下面|这段|以下)|写一(?:首|段|个|封)|编一(?:个|段))/u.test(clean)) return 'direct';
  if (clean.length<=80 && social.test(clean) && !/怎么查|哪个|哪家|几号|多少钱|涨价|发售|更新|费用|票房|开赛|几点|有卖|推荐|现任|行情|版本|热度|榜单|还有票|能买|哪里|在哪|现在谁|多少人|下雪|台风|明天|后天|下周|赛事|天气预报|开门|关门|几点|预售|发车|快递|路况|提醒|日程|闹钟/u.test(clean)) return 'direct';
  return 'uncertain';
}

const reminderCandidateSchema = {
  type: 'object', additionalProperties: false, required: ['operation', 'when', 'title'],
  properties: {
    operation: { type: 'string', enum: ['reminder.create', 'none'] },
    when: { type: 'string', maxLength: 48 }, title: { type: 'string', maxLength: 160 },
  },
};

const reminderClarification = '这条提醒还没设置。主人，几点提醒你、到时要做什么？';
const normalized = value => value.normalize('NFKC').trim();
const reminderPrefix = /^(?:(?:大肥鱼|小鲸鱼)[，,\s]*)?(?:(?:请|帮我|给我|麻烦你|可以帮我|能帮我)[，,\s]*)*(?:设置?|加|添加|安排|定|建|新建)(?:一?(?:个|条))?(?:闹钟|提醒|日程)/u;
const naturalReminder = text => reminderPrefix.test(text) &&
  !isNarratedReminder(text) && !/每天|每日|每周|每个工作日|[“”「」"']|取消|删除|改期|修改|要不要/u.test(text) &&
  !reminderVerbs(text).length;
const unresolvedScheduleEdit = text => !isNarratedReminder(text) &&
  /(?:帮我|给我|替我|请).{0,100}(?:加进|记进|加到|记到|改|修改|取消|删除).{0,100}(?:日程|提醒|闹钟)/u.test(text);

function validateReminderCandidate(input, candidate, now = Date.now()) {
  const source = normalized(input);
  if (!naturalReminder(source) || candidate?.operation !== 'reminder.create' ||
      Object.keys(candidate).some(key => !Object.hasOwn(reminderCandidateSchema.properties, key)) ||
      typeof candidate.when !== 'string' || typeof candidate.title !== 'string') return null;
  const when = normalized(candidate.when), title = normalized(candidate.title);
  const prefix = reminderPrefix.exec(source)[0].length;
  const start = source.indexOf(when, prefix), end = start + when.length;
  const titleAt = source.indexOf(title, end);
  if (!when || !title || when.length > 48 || title.length > 160 || start < 0 || titleAt < 0 ||
      /[\r\n\x00-\x1f]/u.test(when + title) || !hasTimeCue(when) || reminderVerbs(when + title).length) return null;
  if (!/^[，,：:\s]*(?:在)?[，,：:\s]*$/u.test(source.slice(prefix, start)) ||
      !/^[，,：:\s]*(?:的时候|时|要)?[，,：:\s]*$/u.test(source.slice(end, titleAt)) ||
      !/^(?:吧|啦|呀|好吗|可以吗)?[。！!？?\s]*$/u.test(source.slice(titleAt + title.length))) return null;
  const command = parseReminderCommand(`${when}提醒我${title}`, now);
  return command?.action === 'create' && command.repeat === 'once' && command.title === title ? command : null;
}

const outcome = (status, text) => ({ status, text });
const writeKey = input => createHash('sha256').update(normalized(input).replace(/[。！？!?]+$/u, '').replace(/\s+/gu, ' ')).digest('hex');
function notifySchedule({ changed, log }) {
  try { changed?.(); } catch (error) { log?.('日程已更新，刷新失败：' + (error.code || error.name)); }
}

function dshSnapshot(services) {
  if (!services.commissions?.store) return { state: 'store-unavailable' };
  if (services.settings.commissionsEnabled !== true) return { state: 'trial-off' };
  if (services.dshStatus) return services.dshStatus();
  const scope = services.commissions.selected?.();
  return { state: scope ? scope.round ? 'active' : 'idle' : 'choose', scope };
}

function capabilityOverview(services) {
  const status = capabilityStatus(services);
  const routine = Object.entries(registry).flatMap(([id, entry]) => status[id] && entry.card?.summary ? [entry.card.summary] : []);
  const lines = [`主人，我可以${routine.join('、')}。`, DSH_ABILITY + DSH_STATE_HINTS[status.dshWatch]];
  if (status.vision === 'ready') lines.push('视觉已就绪，可以在「屏幕陪看」页选窗口或屏幕让我看。');
  if (status.vision === 'watching') lines.push('正在共享，可以直接打字或说「看看这页 PPT」问我。');
  if (status.voiceInput) lines.push('也可以用本机语音跟我说话。');
  if (status.search) lines.push('需要查公开信息时，我可以联网。');
  if (status.desktopOps === 'on') lines.push('获准的桌面操作请用文字，开头写「桌面操作」。');
  return outcome('read', lines.join('\n'));
}

function toolTableReply(services, input) {
  const status = capabilityStatus(services);
  const skipWeb = noWebRequested(input || '');
  const tools = modelToolDefinitions({ protocol: 'responses', vendor: 'deepseek', webSearch: !skipWeb && status.search });
  const rows = capabilityTable(status, { tools, skipWeb });
  return outcome('read', '主人，这是当前工具表：\n' + rows.filter(row => row.id !== 'overview').map(row =>
    row.toolName ? `${row.name} · 模型工具 · 对话联网已开启` : `${row.name} · ${row.channel} · ${row.status}`
  ).join('\n'));
}

const yesNo = value => value === true ? '可用' : value === false ? '暂不可用' : '状态未提供';
const enumStatus = (value, labels) => Object.hasOwn(labels, value) ? labels[value] : '状态未提供';
const card = (name, channel, description, state = yesNo, summary) => ({ name, channel, description, state, summary });

function asksAboutCapabilities(input) {
  const text = input.normalize('NFKC').trim().replace(/^(?:大肥鱼|小鲸鱼|鲸鱼娘)[,\s]*/u, '')
    .replace(/^(?:请问|告诉我|我想知道)[,\s]*/u, '').replace(/[。！!？?]+$/u, '');
  return /^(?:(?:你)?(?:现在)?(?:能|会|可以)(?:帮我)?做(?:些)?什么|(?:你)?(?:现在)?(?:都会什么|会什么|有哪些(?:可用)?能力|有什么功能|有哪些功能)|我能让你做什么)(?:呀|啊|呢)?$/u.test(text);
}

function politeRequest(input) {
  const match = input.trim().replace(/^(?:大肥鱼|小鲸鱼|鲸鱼娘)[，,\s]*/u, '').match(
    /^(?:(?:你)?(?:现在)?(?:能不能|可不可以|能否|可以|能)\s*(?:帮我|替我|给我)|(?:麻烦你|请你)\s*(?:帮我|替我)?|帮我|替我)[，,\s]*(.+)$/u);
  if (!match) return '';
  const body = match[1].replace(/[。！!?？]+$/u, '').replace(/[吗么]$/u, '').trim();
  return /^(?:不|别|如果|假设|比如|例如|翻译|复述|解释|[「『“"'‘>])/u.test(body) ? '' : body;
}
const registry = {
  overview: {
    card: card('能力查询', '本地对话', '「你能做什么」看概览；「工具表」看实时状态。'),
    status: () => true,
    execute: (command, services) => command.action === 'table' ? toolTableReply(services, services.input) : capabilityOverview(services),
  },
  dshWatch: {
    card: card('DSH 单回合盯办能力', '本地对话', '询问状态或盯已选会话的当前/下一轮，如「DSH 跑完告诉我」。读回合事件，不需要你看屏幕或控制 DSH，与点触反向桥无关；结束不代表成功。',
      state => enumStatus(state, DSH_STATE_HINTS)),
    status: services => dshSnapshot(services).state,
    execute(command, services) {
      const { state, scope } = dshSnapshot(services);
      const hint = DSH_STATE_HINTS[state];
      if (command.action === 'dsh-status') return outcome('read', `主人，${DSH_ABILITY}${hint}`);
      if (command.expectedSessionId && scope?.sessionId !== command.expectedSessionId) {
        return outcome('clarify', '主人，刚才的 DSH 目标已经变了。请重新告诉我想盯现在这轮还是下一轮。');
      }
      if (command.action === 'dsh-dismiss') return outcome('read', '好，主人，这次先不盯。');
      if (state !== 'active' && state !== 'idle') return outcome('clarify', `主人，${DSH_ABILITY}${hint}`);
      if (!command.next && state === 'idle') {
        let noted = false;
        const expiresAt = services.now() + 120_000;
        return { ...outcome('clarify', '主人，选中的 DSH 会话这会儿没在跑。要我盯它的下一轮吗？可以说「那就盯下一轮」。'),
          choices: { id: 'dshWatch', expiresAt, valid: () => noted,
            accept: { label: '盯下一轮', command: { action: 'dsh', next: true, expectedSessionId: scope.sessionId } },
            decline: { label: '这次不盯', command: { action: 'dsh-dismiss' } } },
          onDelivered() {
            if (noted) return;
            noted = true;
            services.commissions.rememberQuestion?.({ field: 'dsh-round', sessionId: scope.sessionId });
          } };
      }
      return handleCommission(command, { ...services.commissions, selected: () => scope });
    },
  },
  clock: {
    card: card('本机时钟', '本地对话', '查询当前时间、日期和星期，无需联网。', yesNo, '查时间'),
    status: () => true,
    parse: localClockReply,
    execute: text => outcome('read', text),
  },
  schedule: {
    card: card('日程提醒', '本地对话', '创建、查看、改时、取消、稍后再提醒。只有一条刚到期时可延后，并能用静默确认让主人先说。新建需明确时间和事项；支持一次、每天或工作日。普通聊天台词不能写入日程。', yesNo, '设提醒'),
    status: ({ schedule }) => Boolean(schedule),
    unavailable: '主人，本机日程暂不可用。可以在管理器的「日程」页检查。',
    parse: (input, now) => parseReminderCommand(input, now),
    async execute(command, services) {
      const { schedule, eventReminders, propose, input, signal, now } = services;
      if (command.action === 'invalid') return outcome('clarify', command.message);
      if (command.action === 'candidate') {
        if (!eventReminders || !propose) return outcome('clarify', reminderClarification);
        const candidate = await propose(input, signal);
        signal.throwIfAborted();
        const validated = validateReminderCandidate(input, candidate, now());
        return validated ? { status: 'confirmation', ...eventReminders.offerLocal(validated, { signal, retryKey: writeKey(input) }) }
          : outcome('clarify', reminderClarification);
      }
      if (command.action === 'list') {
        const items = schedule.list();
        services.rememberReminder?.(items.length === 1 ? items[0] : null);
        return outcome('read', items.length ? '主人，待提醒的事有这些：\n' + items.slice(0, 10).map(item =>
          `${item.id}号 · ${repeatText(item.repeat) ? repeatText(item.repeat) + '，下一次' : ''}${formatReminderTime(item.due_at, now())} · ${item.title}`
        ).join('\n') + (items.length > 10 ? `\n还有${items.length - 10}条，可以在日程页查看。` : '') : '现在没有待提醒的日程，主人。');
      }
      if (command.action === 'cancel') {
        const item = schedule.cancelMatching(command.query);
        services.rememberReminder?.(null);
        notifySchedule(services);
        return outcome('applied', `好，主人，已取消“${item.title}”的提醒。`);
      }
      if (command.action === 'move') {
        const focus = services.reminderFocus?.();
        const item = schedule.target(command.query, focus?.id);
        if (!command.query && focus?.updatedAt != null && item.updated_at !== focus.updatedAt) {
          return outcome('clarify', '主人，这条提醒刚有变化。请说提醒编号，或在日程页核对后再改。');
        }
        const stamp = now();
        const explicit = command.when && parseReminderCommand(`${command.when}提醒我${item.title}`, stamp);
        if (command.when && explicit?.action !== 'create') return outcome('clarify', explicit?.message || '主人，要改到哪天几点？');
        const dueAt = explicit ? explicit.dueAt : item.due_at + command.deltaMs;
        const repeat = explicit && explicit.repeat !== 'once' ? explicit.repeat : item.repeat;
        const moved = schedule.save({ id: item.id, expectedAt: item.updated_at, title: item.title, dueAt, repeat }, stamp,
          { retryKey: writeKey(item.id + ':' + input) });
        services.rememberReminder?.(moved);
        notifySchedule(services);
        return outcome('applied', `好，主人，${moved.id}号提醒已改到${formatReminderTime(moved.due_at, stamp)}，到时提醒你${moved.title}。`);
      }
      if (command.action === 'snooze') {
        const alert = services.reminderAlert?.();
        const item = command.query ? schedule.snoozeTarget(command.query) : alert && { id: alert.id, last_due_at: alert.dueAt };
        if (!item) return outcome('clarify', '主人，要稍后再提醒的是哪一条？请说刚触发的提醒编号。');
        const delayed = schedule.snooze(item.id, item.last_due_at, command.delayMs, now());
        services.rememberReminder?.(delayed);
        services.clearReminderAlert?.(item.id, item.last_due_at);
        notifySchedule(services);
        return outcome('applied', `好，主人，我会在${formatReminderTime(delayed.due_at, now())}再提醒你${delayed.title}。`);
      }
      if (command.action !== 'create') throw Error('未知的日程操作');
      const item = schedule.save(command, now(), { retryKey: writeKey(input) });
      services.rememberReminder?.(item);
      notifySchedule(services);
      return outcome('applied', `好，主人，已记进日程。${repeatText(item.repeat) ? repeatText(item.repeat) + '提醒，下一次是' : ''}${formatReminderTime(item.due_at)}提醒你${item.title}。`);
    },
  },
  eventReminders: {
    card: card('公开事件提醒', '本地对话', '核对公开来源和时间，再由主人确认创建或改期。查赛程需启用 DeepSeek 联网；知道时间可直接用日程提醒。',
      (value, { webSearch, searchCompleted, direct, skipWeb }) => value === true && !webSearch && !searchCompleted && !direct
        ? (skipWeb ? '本轮按要求不查赛程' : '赛程核对需要开启联网') : yesNo(value)),
    status: ({ eventReminders }) => Boolean(eventReminders),
    unavailable: '主人，事件提醒暂不可用，还没有设置。可以在「日程」页检查，或者直接告诉我具体提醒时间。',
    parse: parseEventReminder,
    async execute(command, services) {
      const { eventReminders, signal } = services;
      const reply = await eventReminders.handle(command, { signal });
      if (reply.created) services.rememberReminder?.(reply.created);
      if (reply.created || reply.changed) notifySchedule(services);
      return { status: reply.created || reply.changed ? 'applied' : reply.onDelivered ? 'confirmation' : 'read', ...reply };
    },
  },
  commissions: {
    card: card('临时委托', '本地对话', '个人事项定时跟进，支持查看、暂停、恢复、完成、改时和取消。',
      value => enumStatus(value, { on: '已开启', off: '已关闭，可在「日程 → 委托」开启', unavailable: '委托库暂不可用' })),
    status: ({ commissions, settings }) => !commissions?.store ? 'unavailable' : settings.commissionsEnabled ? 'on' : 'off',
    unavailable: '主人，本机委托暂不可用，可以到「日程 → 委托」看看。',
    execute(command, services) {
      const { question, ...reply } = handleCommission(command, services.commissions);
      return question ? { ...reply, onDelivered: () => services.commissions.rememberQuestion?.(question) } : reply;
    },
  },
  focus: {
    card: card('专注陪伴', '本地对话', '默认 25 分钟，可开始、查看、延长、提前结束；普通提醒照常。', yesNo, '陪你专注'),
    status: ({ focus }) => Boolean(focus?.store),
    unavailable: '主人，本地计时暂不可用，这次没启动专注。',
    execute: (command, services) => focusReply(command, services.focus),
  },
  scheduleBrief: {
    card: card('日程简报与冲突', '本地对话', '读取今天或明天的待提醒事项并提出冲突建议；完整展示后，由主人明确确认改期。', yesNo, '做日程简报'),
    status: ({ scheduleBrief }) => Boolean(scheduleBrief),
    unavailable: '主人，暂时读不到本机日程。这次没有修改提醒。',
    execute: (command, services) => services.scheduleBrief.run(command),
  },
  habits: {
    card: card('相处习惯', '本地对话', '招呼和专注场景的轻动作偏好；确认后才写入记忆，可撤销。'),
    status: ({ habitFlow }) => Boolean(habitFlow),
    unavailable: '主人，本机记忆暂不可用，这次没写入相处偏好。',
    execute: (command, services) => services.habitFlow.run(command),
  },
  desktopOps: {
    card: card('受限桌面操作', '文字对话 + 托盘授权', '以「桌面操作」开头。仅打开已授权应用、查找获准目录的文件名、确认后新建草稿；模型不能代为调用。',
      value => enumStatus(value, { on: '已开启，仍须逐项授权', off: '已关闭，可在托盘开启', unavailable: '暂不可用' })),
    status: ({ desktopOps }) => desktopOps ? desktopOps.read().enabled ? 'on' : 'off' : 'unavailable',
    unavailable: '主人，桌面操作暂不可用。',
    execute: (command, services) => services.desktopInput === 'voice'
      ? outcome('clarify', '主人，桌面操作请用文字输入。') : services.desktopOps.run(command, services.signal),
  },
  memory: {
    card: card('本地记忆', '本地对话', '按明确请求记住、修改或忘掉事实，例如「记住：称呼=阿蓝」；可参考相关记忆，不能编造共同经历。',
      value => value && typeof value === 'object'
        ? `可用；事件召回${value.events === true ? '开' : '关'}，自动提炼${value.auto === true ? '开' : '关'}`
        : yesNo(value), '记住或忘掉你明确交代的事'),
    status: ({ memory, settings }) => memory ? { events: settings.memoryEvents !== false, auto: settings.memoryAuto === true } : false,
    unavailable: '主人，本机记忆暂不可用，这次没有修改记忆。',
    parse: memoryCommand,
    execute: (command, services) => services.changeMemory(command),
  },
  proactive: {
    card: card('主动陪伴', '本地对话 + 后台', '可开启、关闭、暂停、恢复或停止提及指定话题；后台主动接话受忙碌、勿扰和预算约束。',
      value => enumStatus(value, { on: '已开启', off: '已关闭', paused: '已暂停或勿扰', limit: '今日额度已用完', unavailable: '暂不可用' })),
    status: ({ proactiveStatus }) => proactiveStatus?.() ?? 'unavailable',
    unavailable: '主人，主动陪伴暂不可用，这次没有修改设置。',
    parse: parseProactiveDirective,
    execute: (command, services) => outcome('applied', services.changeProactive(command)),
  },
  vision: {
    card: card('视觉与陪看', '屏幕陪看页 / 共享时直接对话', '主人选择来源并开始共享后，可直接用文字或语音问画面。画面问题单独处理，本轮纯文字没有附图，不猜画面内容。正在共享时可提示「看看这页 PPT」或「问画面」，无需重新开启。',
      value => enumStatus(value, { off: '已关闭', setup: '需配置支持看图的 DeepSeek 连接', unavailable: '用量暂不可读',
        limit: '今日额度已用完', ready: '可选择画面', starting: '共享启动中', watching: '正在共享' })),
    status: services => services.visionStatus?.(),
  },
  voiceInput: {
    card: card('本地语音输入', '快捷键 / 对话页 / 托盘', '语音在本地识别成文字，交给同一对话入口；模型不会自行打开麦克风。',
      (value, { capabilities: s }) => value === true
        ? [['sherpa-onnx SenseVoice', 'sherpa-onnx Paraformer'].includes(s.voiceLabel) ? s.voiceLabel + ' 可用' : '本地识别可用',
          s.voiceShortcut === true ? 'Ctrl + Shift + 空格' : '', s.voiceCallActive === true ? '通话中' : s.voiceCall === true ? '可手动开启通话' : ''].filter(Boolean).join('；')
        : yesNo(value)),
    status: (_services, voice) => voice?.voiceInput,
  },
  audio: {
    card: card('语音播报', '应用输出', '应用按当前语音引擎和音量播放回复；模型只提供台词与语气。',
      value => enumStatus(value, { off: '已关闭', muted: '音量为零', setup: '需准备语音模型', ready: '可用' })),
    status: services => services.audioStatus?.(),
  },
  performance: {
    card: card('Live2D 表演', '应用输出', '应用使用回复的情绪、语气和手势驱动舞台，不等于模型直接操作窗口。', () => '由应用管理'),
    status: () => true,
  },
  search: {
    card: card('公开信息搜索', '本轮模型工具', '只查必要的公开关键词；按用户要求禁用联网；每轮最多一次。',
      (_value, { webSearch, skipWeb, searchCompleted, direct }) => webSearch ? '可调用' : searchCompleted ? '本轮已搜索，不再调用'
        : skipWeb ? '主人要求本轮不联网' : direct ? '联网已开启，本轮直接回答' : '本轮未开启联网搜索'),
    status: ({ settings }) => settings.chatConnection?.vendor === 'deepseek' && settings.chatConnection.webSearch === true &&
      Boolean(settings.chatConnection.encryptedKey),
    canExpose: ({ protocol, vendor, webSearch }) => protocol === 'responses' && vendor === 'deepseek' && webSearch === true,
    tool: searchTool,
  },
};

function capabilityStatus(services) {
  const voice = services.voiceStatus?.();
  return { ...voice, ...Object.fromEntries(Object.entries(registry).map(([id, entry]) => [id, entry.status(services, voice)])) };
}

function modelToolDefinitions(connection) {
  return Object.values(registry).flatMap(entry => entry.canExpose?.(connection) ? [entry.tool] : []);
}

function capabilityTable(capabilities = {}, { tools = [], skipWeb = false, searchCompleted = false, direct = false } = {}) {
  const toolNames = new Set(tools.map(tool => tool.name));
  const context = { capabilities, webSearch: toolNames.has(registry.search.tool.name), skipWeb, searchCompleted, direct };
  return Object.entries(registry).map(([id, entry]) => {
    const { name, channel, description, state } = entry.card;
    const modelTool = entry.tool && toolNames.has(entry.tool.name);
    return { id, ...(modelTool ? { toolName: entry.tool.name } : {}), name, channel: entry.tool && !modelTool ? '本轮未提供' : channel,
      status: state(capabilities[id], context), description };
  });
}

function routeCapability(input, services, recent) {
  const candidate = (id, command) => command ? { id, command } : null;
  if (/^(?:(?:查看|看看|列出|给我)\s*)?(?:工具表|能力表|工具清单)[。！!？?]*$/u.test(input.trim())) return candidate('overview', { action: 'table' });
  const commissionQuestion = services.commissions?.takeQuestion?.();
  const desktop = parseDesktopOperation(input);
  if (desktop) return candidate('desktopOps', desktop);
  const dsh = parseDshWatch(input);
  if (dsh) return candidate('dshWatch', dsh);
  if (asksAboutCapabilities(input)) return candidate('overview', { action: 'list' });
  if (commissionQuestion?.field === 'dsh-round' && commissionQuestion.expiresAt > services.now()) {
    const next = parseDshRoundAnswer(input);
    if (next !== undefined) return candidate('dshWatch', { action: 'dsh', next, expectedSessionId: commissionQuestion.sessionId });
  }
  const polite = politeRequest(input);
  const proactive = registry.proactive.parse(input);
  const commission = parseCommission(input, services.settings.commissionsEnabled ? () => services.commissions?.store?.list() || [] : undefined);
  let memory = registry.memory.parse(input);
  if (!memory && polite) {
    const requested = registry.memory.parse(polite);
    if (requested?.action === 'remember') memory = requested;
  }
  if (memory?.ifKnown && !services.memory?.hasTopic(memory.topic)) memory = null;
  const continuation = services.eventReminders?.route(input);
  if (proactive) return candidate('proactive', proactive);
  const focusContext = () => services.focus?.store?.focusContext() === true;
  const focus = parseFocus(input, focusContext) || (polite && parseFocus(polite, focusContext));
  if (focus) return candidate('focus', focus);
  const politeBrief = polite && parseScheduleBrief(polite);
  const brief = parseScheduleBrief(input) || (['brief', 'conflicts', 'suggest'].includes(politeBrief?.action) ? politeBrief : null);
  if (brief) return candidate('scheduleBrief', brief);
  const habit = parseHabit(input);
  if (habit) return candidate('habits', habit);
  if (services.habitFlow && greeting(input) && readHabit(services.memory, 'greeting')) return candidate('habits', { action: 'greet' });
  if (commission) return candidate('commissions', commission);
  if (services.settings.commissionsEnabled && commissionQuestion) {
    const follow = continueCommission(input, commissionQuestion, services.now());
    if (follow) return candidate('commissions', follow);
  }
  if (!memory) {
    const request = splitRequest(input,parseReminderEdit);
    if (request) return candidate(request.action==='listen' ? 'listen' : 'schedule',request);
    const edit = parseReminderEdit(input);
    if (edit) return candidate('schedule', edit);
    const event = continuation || registry.eventReminders.parse(input, recent);
    if (event) return candidate(event.action === 'invalid' ? 'schedule' : 'eventReminders', event);
    const direct = registry.schedule.parse(input, services.now());
    const source = normalized(input);
    if ((!direct || direct.action === 'invalid') && naturalReminder(source)) {
      return candidate('schedule', hasTimeCue(source) ? { action: 'candidate' } : { action: 'invalid', message: reminderClarification });
    }
    if (direct) return candidate('schedule', direct);
    if (unresolvedScheduleEdit(source)) return candidate('schedule', { action: 'invalid',
      message: '这次没有更改日程。主人，可以说「明天18:30提醒我点外卖」或「取消3号提醒」，也可以在「日程」页修改。' });
  }
  const event = (!memory || memory.action === 'forget' && !services.memory?.hasTopic(memory.topic)) ? services.memory?.routeEvent(input, services.settings.memoryRecentTurns) : null;
  if (event) return candidate('memory', { event });
  if (memory) return candidate('memory', memory);
  const date = new Date(services.now());
  return candidate('clock', registry.clock.parse(input, date) || (polite && registry.clock.parse(polite.replace(/^(?:查一下|查查|看看|看一下)/u, ''), date)));
}

async function executeCapability(route, services) {
  const entry = Object.hasOwn(registry, route.id) && registry[route.id];
  const { signal } = services;
  signal.throwIfAborted();
  if (route.id==='listen' && route.command.action==='listen') return outcome('read',route.command.quiet?'嗯，我陪你坐会儿。':'嗯，我听着。');
  if (typeof entry?.execute !== 'function') return outcome('unavailable', '主人，这个能力没有对话执行入口。');
  if (route.id === 'schedule' && route.command.action === 'invalid') return outcome('clarify', route.command.message);
  const status = entry.status(services);
  if (!status || status === 'unavailable') return outcome('unavailable', entry.unavailable);
  if (route.id === 'commissions' && status === 'off') return outcome('unavailable', '主人，先在「日程 → 委托」启用临时委托，我才能替你跟进。');
  try {
    return await entry.execute(route.command, services);
  } catch (error) {
    signal.throwIfAborted();
    const reason = error.message;
    const schedule = route.id === 'schedule' || route.id === 'eventReminders' || route.id === 'scheduleBrief';
    const safe = /^(?:主人，要改|找到多条提醒|没有找到这条|这条提醒|这条稍后|这条日程|这个提醒时间|请选择未来|提醒内容须|日程编号|已经有相同|原提醒|这条待确认|请先在对话连接|请先保存模型连接|请先保存该服务|本机日程)/u.test(reason);
    const text = schedule ? (safe ? reason + '。这次没有新增或修改提醒。' : '主人，这次没能完成日程操作，没有新增或修改提醒。可以检查连接或稍后再试。')
      : route.id === 'commissions' ? (error.code === 'COMMISSION_LIMIT' ? '主人，手头的委托已满。先完成或取消一条，再交给我新的吧。' : '主人，这次没能操作委托，可以到「日程 → 委托」核对。')
        : route.id === 'dshWatch' ? (error.code === 'COMMISSION_LIMIT' ? '主人，临时委托已满。先完成或取消一条，再让我盯 DSH 吧。' : '主人，这次没能登记 DSH 盯办。可以到「日程 → 委托」核对。')
        : route.id === 'desktopOps' ? '主人，这次桌面操作没能完成。请在托盘核对授权和目标后再试。'
        : route.id === 'focus' ? '主人，这次没能操作专注计时，可以说「查看专注」核对。'
        : route.id === 'habits' ? '主人，这次没能修改相处偏好，可以到「记忆」页核对。'
        : route.id === 'memory' ? '主人，这次没能完成记忆操作，可以到管理器的「记忆」页核对。'
        : '主人，这次没能修改主动陪伴设置，可以到管理器核对。';
    services.log?.(`能力 ${route.id} 失败：${error.code || error.name}`);
    return outcome('failed', text);
  }
}

module.exports = { LOCAL_DATE, localClockReply, searchTool: registry.search.tool, capabilityPrompt, noWebRequested, searchRoute, verification, reminderCandidateSchema,
  capabilityStatus, capabilityTable, modelToolDefinitions, routeCapability, executeCapability, validateReminderCandidate };

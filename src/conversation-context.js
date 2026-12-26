'use strict';
const { estimateTokens, RECENT_BUDGET, recentTurnsOf } = require('./memory');
const { searchRoute, capabilityStatus } = require('./chat-capabilities');
const { formatReminderTime } = require('./schedule');
const { motionVocabulary } = require('./chat-choreography');

// Ordinary replies, route selection and proactive speech use the same history
// eligibility. A live archive failing never authorizes reading the UI transcript.
function historyForContext(companion, memory, limit) {
  if (!limit) return [];
  if (!memory) return companion.fallback(limit, estimateTokens, RECENT_BUDGET);
  try { return memory.recent(limit).messages; } catch { return []; }
}

function reminderSummary(input, schedule) {
  if (!schedule || !/提醒|日程|安排|待办|叫我/u.test(input)) return;
  const items = schedule.list();
  return JSON.stringify({ total: items.length, items: items.slice(0, 10).map(item => ({
    id: item.id, title: item.title, time: formatReminderTime(item.due_at), repeat: item.repeat,
  })) });
}

async function conversationContext({ companion, turn, content, services, currentSettings, expression,
  proactive, vector, motion, life, onUsage, log }) {
  const { settings, memory } = services;
  const { signal } = turn.controller;
  const initialLimit = recentTurnsOf(settings.memoryRecentTurns);
  const initialLife = settings.chatLife === true;
  const [vocabulary, embedding] = await Promise.all([
    motion(settings, signal).catch(() => motionVocabulary([], {}, [], [])),
    memory ? vector(content, signal).catch(() => null) : null,
  ]);
  signal.throwIfAborted();
  // Permission can narrow during a cold encoder start or window reload.
  const live = currentSettings();
  const limit = Math.min(initialLimit, recentTurnsOf(live.memoryRecentTurns));
  const allowIdea = initialLife && live.chatLife === true;
  const context = {
    motion: vocabulary, persona: settings.chatPersona, trace: turn.trace, onUsage,
    expressiveBeats: settings.chatExpressiveBeats === true, cadence: settings.chatCadence === true,
    previousMood: turn.previousMood?.until > Date.now() ? turn.previousMood : null,
    capabilities: capabilityStatus(services), reminders: reminderSummary(content, services.schedule),
  };
  let recent = [], history, eventRefs = [], recalled = [];
  if (memory) {
    try {
      const next = memory.recent(limit, content, true, allowIdea);
      const matches = memory.recall(content, embedding, limit);
      const habits = memory.companionship(content);
      const justNow = next.handoff && ['刚才', '刚刚'].includes(matches.eventScope?.requested);
      recent = next.messages;
      history = next;
      recalled = matches.ids;
      eventRefs = justNow ? [] : matches.eventRefs;
      context.habits = habits;
      context.preferences = matches.preferences;
      context.memory = matches.context;
      context.eventMemory = justNow ? undefined : matches.eventContext;
      context.eventScope = justNow ? undefined : matches.eventScope;
      context.lastTurnAt = next.lastTurnAt;
      if (!context.eventScope && limit) {
        context.handoff = next.handoff;
        if (allowIdea && !context.eventMemory && !habits?.quiet) context.idea = next.idea;
      }
    } catch (error) {
      signal.throwIfAborted();
      log('记忆读取失败：' + (error.code || error.name));
      turn.memoryNote = '本轮未能读取本地记忆';
    }
  } else recent = historyForContext(companion, memory, limit);
  const readable = limit > 0 && (!memory || Boolean(history));
  context.repeatHints = readable && settings.chatExpressionHints !== false && live.chatExpressionHints !== false;
  context.expressionHint = context.repeatHints ? expression(content) : '';
  if (readable) context.proactiveContext = proactive();
  if (allowIdea) {
    const intent = searchRoute(content, recent);
    const task = intent === 'lookup' || (intent === 'followup' && recent.some(m => m.sources?.length));
    turn.life = life(live, content, context.habits, task);
    context.lifeHint = turn.life.hint;
    if (turn.life.blocked) context.idea = undefined;
    context.previousMood = null;
  }
  return { messages: [...recent, { role: 'user', content }], context, history, eventRefs, recalled };
}

module.exports = { conversationContext, historyForContext };

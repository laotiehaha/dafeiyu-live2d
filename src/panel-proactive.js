'use strict';

(() => {
  const get = id => document.getElementById(id);
  const enabled = get('proactiveEnabled'), dnd = get('proactiveDnd');
  const limit = get('proactiveDailyLimit'), cooldown = get('proactiveCooldownMin');
  const feedback = get('proactiveFeedback');
  const controls = [...get('proactiveSettings').querySelectorAll('input,button')];
  let state, busy = false, dirty = false;
  const reasons = { disabled: '已关闭', dnd: '勿扰中，日程提醒照常', 'companionship-quiet': '等你先开口，日程提醒照常',
    resting: '夜间或轻柔状态，等你空闲一分钟', paused: '已暂停', system: '暂时读不到电脑空闲状态',
    locked: '锁屏或休眠中', away: '离开时先安静等待', hidden: '桌宠隐藏或舞台未就绪', connection: '请先保存可用的对话模型连接',
    busy: '你正在输入或桌宠正在忙，稍后再看', active: '你正在操作，暂时不打扰', settling: '刚开始或刚聊过，先等一会儿',
    budget: '今天的主动生成额度已用完', unanswered: '连续两次没有回应，等你再开口', cooldown: '正在间隔期',
    ready: '有合适的机会再接话', 'no-candidate': '暂时没有待续话题', generating: '正在想一句合适的话，可以随时打断',
    playing: '正在主动接话，可以随时打断', finishing: '正在结束上一段主动接话' };
  const time = stamp => new Date(stamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  function paint(next) {
    state = next;
    enabled.checked = state.enabled; dnd.checked = state.dnd;
    if (!dirty) { limit.value = state.dailyLimit; cooldown.value = state.cooldownMin; }
    controls.forEach(control => { control.disabled = busy; });
    const paused = state.paused;
    get('proactiveResume').disabled = busy || (!paused && state.unanswered < 2);
    get('proactiveStatus').textContent = (reasons[state.reason] || '暂时等待') +
      (state.nextAt ? ` · ${time(state.nextAt)}后再判断` : '');
    get('proactiveUsage').textContent = `今日生成 ${state.used} / ${state.dailyLimit} 次 · 连续未回应 ${state.unanswered} 次`;
    if (state.feedback) get('proactiveUsage').textContent += ' · 10 分钟内同话题回应 '+state.feedback.continued+' 次，明确拒绝 '+state.feedback.declined+' 次';
    const topics = state.pending.map(topic => {
      const li = document.createElement('li');
      li.textContent = `${topic.title}（${topic.source_turn ? '来自聊天存档第 ' + topic.source_turn + ' 轮' : '来自本机空闲状态'}，${time(topic.expires_at)}到期）`;
      return li;
    });
    if (!topics.length) { const li = document.createElement('li'); li.textContent = '暂无待续话题'; topics.push(li); }
    if (state.retired) {
      const li=document.createElement('li');
      li.textContent='最近移出的待续话题（'+(state.retired.status==='expired'?'已过期':'已结束、已取消或许可失效')+'）';
      topics.push(li);
    }
    get('proactiveTopics').replaceChildren(...topics);
    const results = { ...reasons, expired:'话题已过期', 'source-changed':'话题已结束或许可变化', generating: '生成中', delivered: '已接话', aborted: '已打断', failed: '未能生成', pass: '选择安静', skipped: '已跳过' };
    get('proactiveLast').textContent = state.last ? `最近一次：${results[state.last.status] || '已结束'} · ${time(state.last.at)}` : '还没有主动生成记录';
  }
  async function action(name, value, message = '') {
    if (busy) return;
    const focused = document.activeElement;
    busy = true; controls.forEach(control => { control.disabled = true; });
    feedback.className = 'hint'; feedback.textContent = '正在保存…';
    try {
      const next = await window.petManager.proactive(name, value);
      if (name === 'save' && Object.hasOwn(value, 'proactiveDailyLimit')) dirty = false;
      state = next; feedback.textContent = message;
    } catch (error) {
      feedback.className = 'hint bad';
      feedback.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') + '。请稍后重试。';
    } finally {
      busy = false;
      if (state) paint(state);
      if (controls.includes(focused) && document.activeElement === document.body && document.hasFocus()) focused.focus({ preventScroll: true });
    }
  }
  enabled.addEventListener('change', () => action('save', { proactiveEnabled: enabled.checked }, '主动陪伴设置已保存。'));
  dnd.addEventListener('change', () => action('save', { proactiveDnd: dnd.checked }, '勿扰设置已保存。'));
  for (const input of [limit, cooldown]) input.addEventListener('input', () => { dirty = true; });
  get('proactiveBudgetForm').addEventListener('submit', event => {
    event.preventDefault();
    action('save', { proactiveDailyLimit: limit.valueAsNumber, proactiveCooldownMin: cooldown.valueAsNumber }, '频率已保存。');
  });
  get('proactivePause').addEventListener('click', () => action('pause', null, '已暂停一小时，日程提醒照常。'));
  get('proactiveResume').addEventListener('click', () => action('resume', null, '已解除暂停；开关和勿扰仍按原设置。'));
  get('proactiveClear').addEventListener('click', () => action('clear', null, '待续话题已清空。'));
  window.petManager.onProactiveChanged(paint);
  window.petManager.proactive('get').then(paint).catch(() => {
    get('proactiveStatus').textContent = '主动陪伴未能打开，请重启桌宠后重试。';
  });
  const input = get('chatText');
  let lastActivity = 0, composing = false;
  function activity() {
    const next = document.hasFocus() && document.activeElement === input && Boolean(input.value.trim());
    const now = Date.now();
    if (next !== composing || next && now - lastActivity >= 1000) {
      window.petManager.proactiveActivity(next); composing = next; lastActivity = now;
    }
  }
  for (const event of ['input', 'focus', 'blur']) input.addEventListener(event, activity);
  window.addEventListener('blur', () => { window.petManager.proactiveActivity(false); composing = false; });
  window.addEventListener('focus', activity);
})();

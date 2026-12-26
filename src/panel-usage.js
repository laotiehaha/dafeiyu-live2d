(() => {
  const get = id => document.getElementById(id);
  const page = get('pageUsage'), status = get('usageStatus');
  const currency = get('usageCurrency'), fx = get('usageFx'), metric = get('usageMetric');
  const range = get('usageRange'), group = get('usageGroups');
  const rateForm = get('usageRateForm'), model = get('usageRateModel'), removeRate = get('usageRateRemove');
  const rateFields = ['input', 'output', 'cached', 'written'];
  const invoke = window.petManager.usage;
  const number = new Intl.NumberFormat('zh-CN');
  const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
  const providers = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', openrouter: 'OpenRouter', custom: '自定义' };
  const sources = { classify:'表演补分类', summary:'联网结果整理', chat: '对话', screen: '手动看图', 'screen-auto': '主动陪看', memory: '记忆提炼', proactive: '主动陪伴', schedule: '日程查询与识别', web: '网页搜索与抓取' };
  const headings = { models: '模型', daily: '日期', sources: '功能', turns:'轮次与首声' };
  const unit = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  const dayLabel = day => unit.format(new Date(day));
  const modelLabel = row => [providers[row.vendor] || row.vendor, row.model, row.host].filter(Boolean).join(' · ');
  const known = row => row.priced > 0;
  const errorText = error => error.message.replace(/^Error invoking remote method '[^']+': Error: /u, '');
  const storage = (name, value) => {
    try {
      const key = 'usage-' + name;
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch {}
  };
  const exchangeRateValid = value => Number.isFinite(value) && value >= 0.01 && value <= 1000;
  const element = (tag, content) => {
    const el = document.createElement(tag);
    if (content !== undefined) el.textContent = content;
    return el;
  };
  const active = (group, chosen) => {
    for (const button of group.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button === chosen));
  };
  let days = 7, grouping = 'models', state, revision = 0, priceDraft = false, saving = false;
  let exchange = Number(storage('fx'));
  currency.value = storage('currency') === 'USD' ? 'USD' : 'CNY';

  function amount(row) {
    return currency.value === 'USD' ? row.usd + row.yuan / exchange : row.yuan + row.usd * exchange;
  }
  function money(row) {
    if (row.calls && !known(row)) return '—';
    const value = amount(row);
    const format = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: currency.value, maximumFractionDigits: 4 });
    const text = value > 0 && value < .0001 ? '< ' + format.format(.0001) : format.format(value);
    return text + (row.priced < row.calls ? '*' : '');
  }

  function drawTrend() {
    const cost = metric.value === 'cost';
    const rows = state.daily;
    const magnitudes = rows.map(row => cost ? amount(row) : row.input + row.output);
    const max = Math.max(1e-12, ...magnitudes);
    get('usageChart').replaceChildren(...rows.map((row, index) => {
      const bar = element('li');
      const primary = element('i'), secondary = element('i');
      const value = cost ? magnitudes[index] : row.input;
      primary.style.height = value / max * 100 + '%';
      if (value > 0) primary.style.minHeight = '1px';
      bar.append(primary);
      if (!cost) {
        secondary.style.height = row.output / max * 100 + '%';
        if (row.output > 0) secondary.style.minHeight = '1px';
        bar.append(secondary);
      }
      bar.title = dayLabel(row.day) + ' · ' + (cost ? money(row) : number.format(magnitudes[index]) + ' token');
      return bar;
    }));
    get('usageStartDate').textContent = dayLabel(rows[0].day);
    get('usageEndDate').textContent = rows.length > 1 ? dayLabel(rows.at(-1).day) : '';
    get('usageLegend').textContent = cost ? '已计价费用' : '蓝色 输入 · 紫色 输出';
  }

  function drawTable() {
    get('usageRowTitle').textContent = headings[grouping];
    const rows = grouping === 'daily' ? [...state.daily].reverse() : state[grouping];
    get('usageRows').replaceChildren(...rows.map(row => {
      const r = row.report;
      const turn = !row.id ? '历史及非聊天请求' : dayLabel(row.day) + ' · #' + row.id + ' · ' + (r ?
        ({text:'文字',key:'按键',call:'通话'}[r.input] || '') + ' · ' + (r.firstPlayingMs == null ? '未起播' : r.firstPlayingMs + ' ms') +
        (r.status==='cancelled'?' · 打断':r.status==='error'?' · 失败':'') : '未结算');
      const heading = grouping === 'turns' ? turn : grouping === 'daily' ? row.day : grouping === 'models' ? modelLabel(row) : sources[row.source] || row.source;
      const tr = element('tr'), th = element('th', heading);
      if (r) {
        const details = element('details');
        const summary = element('summary',heading);
        const labels = {tail:'收尾',asr:'识别',gap:'断句',context:'上下文',main:'主请求',web:'网页',summary:'整理',classify:'补分类',
          synthesis:'合成',stage:'舞台',playback:'等播放',transcript:'识别气泡'};
        details.append(summary,element('small','发起 '+r.requests+' 次，网页 '+r.searches+' 次，整理 '+r.summaries+' 次，补分类 '+r.classifiers+' 次。'+
          '转折动作 生成 '+r.beats+' → 定位 '+(r.located??'—')+' → 编译 '+(r.compiled??'—')+' → 播放 '+r.executed+'，回退 '+r.fallbacks+'，超时 '+r.timeouts+'。各阶段起止（ms） '+
          r.spans.map(s=>labels[s.phase]+' '+s.start+'–'+(s.end??'…')).join(' · ')));
        th.replaceChildren(details);
      }
      th.scope = 'row';
      tr.append(th, element('td', number.format(row.calls)),
        element('td', row.measured || !row.calls ? number.format(row.input) : '—'),
        element('td', row.measured || !row.calls ? number.format(row.output) : '—'), element('td', money(row)));
      return tr;
    }));
  }

  function draw() {
    const row = state.total;
    const hasCalls = row.calls > 0;
    get('usageOverview').hidden = !hasCalls;
    get('usageTrend').hidden = !hasCalls;
    const hasTurns = state.turns.length > 0;
    get('usageBreakdown').hidden = !hasCalls && !hasTurns;
    get('usageFxRow').hidden = currency.value === 'CNY' && !row.usd;
    status.textContent = hasCalls ? '' : hasTurns ? '这段时间没有远端请求。可按轮次查看本地操作和中断记录。' : '这段时间还没有记录。发一条对话或使用看图后，用量会显示在这里。';
    const coverage = get('usageCoverage');
    coverage.textContent = [
      row.input > 0 && '输入缓存命中 ' + percent.format(row.cached / row.input),
      row.tools > 0 && '成功搜索或抓取 ' + number.format(row.tools) + ' 次',
      row.calls > row.priced && (row.priced ? '* 部分费用，' : '') + number.format(row.calls - row.priced) + ' 次请求缺少用量或单价',
    ].filter(Boolean).join(' · ');
    coverage.hidden = !coverage.textContent;
    if (!hasCalls) {
      if (hasTurns) {
        grouping = 'turns';
        active(group, group.querySelector('[data-group="turns"]'));
        drawTable();
      }
      return;
    }
    get('usageTotalCost').textContent = money(row);
    get('usageTotalCalls').textContent = number.format(row.calls);
    get('usageTotalInput').textContent = row.measured ? number.format(row.input) : '—';
    get('usageTotalOutput').textContent = row.measured ? number.format(row.output) : '—';
    drawTrend();
    drawTable();
  }

  function showRate() {
    const value = state.rates[model.value];
    for (const key of rateFields) rateForm.elements.namedItem(key).value = value?.[key] ?? '';
    removeRate.hidden = !value;
    priceDraft = false;
  }

  function drawRates() {
    get('usageRates').hidden = !state.editable.length;
    if (priceDraft || saving) return;
    const selected = model.value;
    model.replaceChildren(...state.editable.map(row => new Option(modelLabel(row), row.key)));
    if (state.editable.some(row => row.key === selected)) model.value = selected;
    showRate();
  }

  async function load() {
    if (!page.checked) return;
    const ticket = ++revision;
    status.className = 'hint';
    if (!state) status.textContent = '正在读取用量…';
    try {
      const result = await invoke('summary', { days });
      if (ticket !== revision) return;
      state = result;
      if (!exchangeRateValid(exchange)) exchange = state.referenceRate;
      if (document.activeElement !== fx) fx.value = exchange;
      draw();
      drawRates();
    } catch (error) {
      if (ticket !== revision) return;
      status.className = 'hint bad';
      status.textContent = errorText(error) + '。可切换页面后重试。';
    }
  }

  async function saveRate(value, message) {
    if (saving || !model.value) return;
    const feedback = get('usageRateStatus');
    const controls = [model, get('usageRateFields'), rateForm.querySelector('button[type=submit]'), removeRate];
    saving = true;
    for (const control of controls) control.disabled = true;
    try {
      await invoke('rate', { key: model.value, ...value });
      priceDraft = false;
      feedback.className = 'hint';
      feedback.textContent = message;
    } catch (error) {
      feedback.className = 'hint bad';
      feedback.textContent = errorText(error);
    } finally {
      saving = false;
      for (const control of controls) control.disabled = false;
      void load();
    }
  }

  range.addEventListener('click', event => {
    const button = event.target.closest('[data-days]');
    if (!button) return;
    days = Number(button.dataset.days);
    active(range, button);
    void load();
  });
  group.addEventListener('click', event => {
    const button = event.target.closest('[data-group]');
    if (!button || !state) return;
    grouping = button.dataset.group;
    active(group, button);
    drawTable();
  });
  metric.addEventListener('change', () => { if (state) drawTrend(); });
  currency.addEventListener('change', () => {
    storage('currency', currency.value);
    if (state) draw();
  });
  fx.addEventListener('change', () => {
    if (!fx.reportValidity() || !exchangeRateValid(fx.valueAsNumber)) { fx.value = exchange; return; }
    exchange = fx.valueAsNumber;
    storage('fx', exchange);
    if (state) draw();
  });
  model.addEventListener('change', () => { showRate(); get('usageRateStatus').textContent = ''; });
  get('usageRateFields').addEventListener('input', () => { priceDraft = true; });
  rateForm.addEventListener('submit', event => {
    event.preventDefault();
    const value = Object.fromEntries(rateFields.map(key => {
      const field = rateForm.elements.namedItem(key);
      return [key, field.value === '' ? null : field.valueAsNumber];
    }));
    void saveRate(value, '单价已保存。');
  });
  removeRate.addEventListener('click', () => saveRate({ remove: true }, '自填单价已移除。'));
  page.addEventListener('change', load);
  window.petManager.onUsageChanged(load);
})();

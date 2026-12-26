'use strict';

(() => {
  const details = document.querySelector('#runtimeDiagnostics');
  const rows = document.querySelector('#diagnosticRows');
  const notice = document.querySelector('#diagnosticNotice');
  const buttons = [...details.querySelectorAll('[data-diagnostic]')];
  const engine = key => ({ cosyvoice3: 'CosyVoice 3', dashscope: '百炼 CosyVoice', kokoro: 'Kokoro' }[key] || '未记录');
  const duration = value => `${value} ms`;
  const times = pairs => pairs.filter(([, value]) => value != null).map(([label, value]) => `${label} ${duration(value)}`).join(' · ') || '尚无样本';
  function sample(value) {
    if (!value) return '尚无样本';
    const reasons = value.reasons.map(code => `${engine(code.replace('-failed', ''))} 未能合成`);
    const result = value.actual ? engine(value.actual) : '未生成有效音频';
    return [result, times([['总耗时', value.elapsedMs], ['首包', value.firstChunkMs]]), ...reasons].join(' · ');
  }
  function render({ stage, displays, asr, tts, timing, commissions, turn, session }) {
    rows.replaceChildren();
    const add = (label, message, problem = false) => {
      const row = document.createElement('div'); row.className = 'diagnostic-row';
      const title = document.createElement('dt'); title.textContent = label;
      const body = document.createElement('dd'); body.className = problem ? 'hint bad' : 'hint'; body.textContent = message;
      row.append(title, body); rows.append(row);
    };
    add('舞台文件', `${stage.server ? '已找到鲸语服务' : '未找到鲸语服务，请检查依赖路径'} · ${stage.model ? '已找到模型' : '缺少 Live2D 模型，请检查模型目录'}`, !stage.model || !stage.server);
    const patchLabel = { current: '舞台功能齐全', outdated: '补丁不完整或版本较旧，请更新补丁后重启鲸语',
      missing: '未安装舞台补丁', unavailable: '无法读取补丁文件', unverified: '发现手工修改，需核对补丁' };
    add('舞台补丁', `${patchLabel[stage.patch]}（${stage.patchMarkers + stage.patchUnverified}/${stage.patchMarkers + stage.patchUnverified + stage.patchMissing} 项）`, stage.patch !== 'current');
    const portLabel = { reachable: '上次探测：可连接', unreachable: '上次探测：端口不通，请检查鲸语是否启动',
      unexpected: '端口有响应，但不是预期的鲸语接口', pending: '舞台正在启动', unchecked: '尚未探测' };
    add('舞台端口', portLabel[stage.port], ['unreachable', 'unexpected'].includes(stage.port));
    const webgl = { hardware: '硬件加速', software: '软件渲染', unavailable: '不可用' }[stage.webgl] || '尚未检测到';
    const state = { ready: '模型已渲染', loading: '模型尚未就绪', unavailable: '舞台未打开' }[stage.runtime];
    add('渲染与屏幕', `${state} · WebGL：${webgl} · ${displays.length} 块屏幕${displays.length ? `（${displays.map(p => `${p}%`).join('、')}）` : ''}`,
      stage.webgl === 'unavailable');
    const preview = { installed: '流式暂定模型已安装', missing: '缺少流式暂定模型', off: '流式暂定已关' }[asr.preview];
    const asrEngine = { paraformer: 'Paraformer', sensevoice: 'SenseVoice' }[asr.engine] || '未识别的设置';
    add('本地识别与判停', `${asrEngine} · ${asr.model ? '模型已安装' : '缺少识别模型'} · ${asr.runtime ? '识别运行库已安装' : '缺少识别运行库'} · ${asr.vad ? (asr.callActive ? 'Silero 通话判停运行中' : 'Silero 判停模型已安装') : '缺少 Silero 判停模型'} · ${preview}`,
      !asr.model || !asr.runtime || !asr.vad);
    const input = asr.recent;
    add('最近识别耗时', input ? `${input.hot ? '热态' : '冷态'} · ${times([['整句识别', input.elapsedMs], ['解码', input.decodeMs], ['松键收尾', input.releaseMs]])}` : '尚无样本');
    const mode = !tts.enabled ? '聊天播报已关闭' : tts.muted ? '已静音' : tts.ready ? '已找到播报依赖' : '缺少可用的播报依赖';
    const selected = tts.configured === tts.selected ? '' : ` · 当前候选：${engine(tts.selected)}（首选依赖或配置未就绪）`;
    add('播报设置', `${mode} · 首选：${engine(tts.configured)}${selected}`, tts.enabled && !tts.ready);
    const backend = { cpu: 'CPU', gpu: 'GPU', vulkan: 'Vulkan', cuda: 'CUDA', metal: 'Metal', rocm: 'ROCm', directml: 'DirectML', opencl: 'OpenCL' };
    const cosy = tts.cosy;
    add('CosyVoice 3 后端', !cosy ? (tts.cosyInstalled ? '尚无服务状态记录' : '本地依赖未安装') :
      [cosy.ready ? '最近探测：模型已就绪' : '最近探测：模型未就绪', `实际后端：${backend[cosy.backend] || '尚无样本'}`,
        cosy.gpuFallback ? '已请求 GPU，实际回退到 CPU' : null, cosy.loadMs == null ? null : `模型加载 ${duration(cosy.loadMs)}`].filter(Boolean).join(' · '), cosy?.gpuFallback);
    add('最近语音合成', sample(tts.sample), Boolean(tts.sample?.reasons.length));
    add('语音测试结果', sample(tts.test), Boolean(tts.test && (!tts.test.actual || tts.test.reasons.length)));
    add('最近运行耗时', times([['舞台就绪', stage.runtimeReadyMs], ['对话模型返回', timing.replyMs], ['对话首声确认', timing.firstPlayingMs], ['插话停声确认', timing.stopAckMs]]));
    if (turn) {
      const mode = {key:'松键',call:'人声结束估计',text:'文字提交'}[turn.input];
      const result = {active:'进行中',done:'完成',cancelled:'已打断',error:'失败'}[turn.status];
      const route = {local:'本地操作',screen:'共享画面',resume:'续读',tools:'工具模式',direct:'直接回复',offline:'本轮禁网',
        lookup:'公开查证',followup:'搜索追问',uncertain:'保留搜索',disabled:'未启用搜索'}[turn.route];
      add('最近一轮', [mode,route,result,turn.firstPlayingMs == null ? '未起播' : '首声 ' + duration(turn.firstPlayingMs)].join(' · '));
      const labels = {tail:'收尾',asr:'识别',gap:'断句',context:'上下文',main:'主请求',web:'网页',summary:'搜索整理',classify:'补分类',
        synthesis:'合成',stage:'舞台准备',playback:'等待播放',transcript:'展示识别结果'};
      add('阶段起止（ms）',turn.spans.slice(0,18).map(s=>labels[s.phase]+' '+s.start+'–'+(s.end??'…')).join(' · ') || '暂无阶段记录');
      const tag = {main:'主回复',classified:'补分类',local:'本地补选',requested:'明确要求',partial:'部分标签'}[turn.tags];
      const preview = {pending:'准备中',hit:'已复用',text:'正文变化',tags:'标签变化',engine:'引擎变化',layout:'分页不匹配',
        failed:'合成失败',cancelled:'取消',short:'短句',stream:'流中断',disabled:'未启用'}[turn.preview];
      add('请求与表演', ['请求 '+turn.requests,'网页 '+turn.searches,'整理 '+turn.summaries,'补分类 '+turn.classifiers,
        tag && '标签来自'+tag, '预合成'+(preview||'未触发'),'转折动作 '+turn.executed+'/'+turn.beats,
        '回退 '+turn.fallbacks,'超时 '+turn.timeouts,'失败 '+turn.failed].filter(Boolean).join(' · '));
    }
    if (session) {
      const last={withdrawn:'已撤回旧提醒播报',paused:'播放意外暂停，保留进度',timeout:'播放超时，保留进度',
        failed:'改期未完成，保留原提醒','audio-failed':'语音未能起播，尝试文字显示',resumed:'接回上次中断的回复'}[session.last];
      const state=session.listening?'等你接话':session.active?'对话或播报中':'空闲';
      add('相处会话',[state,'待播提醒 '+session.waiting+' 条',last && '最近处理 · '+last].filter(Boolean).join(' · '));
    }
    if (commissions) {
      add('临时委托', `${commissions.enabled ? '已开启' : '已关闭'} · 等待汇报 ${commissions.waiting ?? 0} 条`);
      const stages = { waiting: '等待汇报', claimed: '准备汇报', displayed: '已展示', skipped: '已跳过', uncertain: '展示不确定' };
      const reasons = { expired: '过期', deadline: '到达截止时间', restart: '重启未确认', 'not-shown': '未能显示', stopped: '被打断',
        error: '汇报失败', pause: '已暂停', cancel: '已取消', complete: '已完成', reschedule: '改时', dismiss: '已撤掉',
        'source-lost': '来源丢失', listening:'等你接话', conversation: '对话或播放占用', reminder: '日程优先', 'user-activity': '用户正在操作',
        'stage-unavailable': '舞台不可用', afterglow: '表演收尾', quiet: '锁屏或勿扰', 'screen-watch': '陪看中' };
      for (const row of commissions.sources) {
        add(row.kind === 'dsh' ? 'DSH 盯办' : '按时跟进', [stages[row.delivery] || '已暂停', row.waitMs == null ? null : '排队 ' + duration(row.waitMs), reasons[row.reason]].filter(Boolean).join(' · '));
      }
    }
  }
  let busy = false;
  async function run(action) {
    if (busy) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    notice.textContent = action === 'speech' ? '正在合成测试句，冷启动时可能需要几十秒…' : action === 'port' ? '正在探测本机舞台端口…' : '正在读取状态…';
    try {
      const { data, note } = await window.petManager.diagnostics(action);
      render(data);
      notice.textContent = note || ({ copy: '诊断报告已复制。', speech: '已生成有效的测试音频。', port: '端口探测结束。' }[action] ?? '');
    } catch {
      notice.textContent = '暂时无法获取诊断，请重试。';
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = false;
    }
  }
  details.addEventListener('toggle', () => { if (details.open) void run('read'); });
  for (const button of buttons) button.addEventListener('click', () => void run(button.dataset.diagnostic));
})();

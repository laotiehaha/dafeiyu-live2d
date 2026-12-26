#!/usr/bin/env node
// 给鲸语仓库打「桌宠舞台」补丁。
// 为什么需要：壳子要的东西原版鲸语没有 —— ?stage=1 的无 UI 舞台、preserveDrawingBuffer（像素级穿透要读 alpha）、
// 场景命中框 data-hit、以及把 engine/model 暴露到 window 上给壳子接管。
// 设计原则：只做最小插入，跑两遍结果一样（幂等），找不到锚点就明确报错而不是静默改坏。
//
//   node patch/apply-jingyu.mjs --repo "D:/jingyu-live2d-agent"          # 打补丁（自动备份）
//   node patch/apply-jingyu.mjs --repo "..." --check                    # 只看状态，不写
//   node patch/apply-jingyu.mjs --repo "..." --revert                   # 从 .whale-pet-bak 还原
import fs from 'node:fs';
import path from 'node:path';
import rules from '../src/stage-patch.js';
const { checks, inspect } = rules;

const args = process.argv.slice(2);
const getArg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const CHECK = args.includes('--check');
const REVERT = args.includes('--revert');
const repo = getArg('--repo') || process.env.WHALE_PET_REPO || '';

if (!repo || (CHECK && REVERT)) {
  console.error('用法：node patch/apply-jingyu.mjs --repo <鲸语仓库目录> [--check|--revert]');
  process.exit(2);
}
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, s) => fs.writeFileSync(f, s, 'utf8');
const MARK = 'whale-pet-patch';
const bak = (f) => f + '.whale-pet-bak';

function backupOnce(f) { if (!fs.existsSync(bak(f))) fs.copyFileSync(f, bak(f)); }

// —— app.mjs 补丁：四处最小插入 ——
function patchApp(src) {
  const notes = [];
  let s = src;

  if (!s.includes(`${MARK}:stage-mode`)) {
    if (s.includes('const stageMode=')) notes.push('app.mjs：已有 stageMode（手改过或旧补丁），跳过');
    else {
      const currentAnchor = 'const comparisonMode=search.get(\'comparison\')===\'1\';';
      const legacyAnchor = 'const comparisonMode=new URLSearchParams(location.search).get(\'comparison\')===\'1\';';
      const anchor = s.includes(currentAnchor) ? currentAnchor : legacyAnchor;
      if (!s.includes(anchor)) throw new Error('app.mjs 锚点 1 缺失（comparisonMode 行），鲸语版本可能变了');
      s = s.replace(anchor, (anchor === legacyAnchor ? 'const search=new URLSearchParams(location.search);\n' : '') + anchor +
        `\n// ${MARK}:stage-mode — 桌宠/直播舞台：无 UI、可读像素、暴露 engine\n` +
        `const stageMode=search.get('stage')==='1'||search.get('stage')==='true'||search.get('view')==='stage';\n` +
        `if(stageMode)document.documentElement.classList.add('stage-mode');`);
      notes.push('app.mjs：插入 stageMode 判定');
    }
  }
  if (!s.includes(`${MARK}:preserve`)) {
    if (s.includes('preserveDrawingBuffer')) notes.push('app.mjs：已有 preserveDrawingBuffer，跳过');
    else {
      const anchor = "powerPreference:'high-performance'";
      if (!s.includes(anchor)) throw new Error('app.mjs 锚点 2 缺失（PIXI.Application powerPreference），鲸语版本可能变了');
      s = s.replace(anchor, `// ${MARK}:preserve — 像素级穿透要能读 canvas alpha\n${anchor},preserveDrawingBuffer:!!(search.get('stage'))`);
      notes.push('app.mjs：preserveDrawingBuffer');
    }
  }
  if (!s.includes(`${MARK}:fps`)) {
    const anchor = '  PIXI.live2d.Live2DModel.registerTicker(PIXI.Ticker);';
    if (!s.includes(anchor)) throw new Error('app.mjs 锚点 4 缺失（PIXI.Live2DModel.registerTicker），鲸语版本可能变了');
    s = s.replace(anchor,
      `  // ${MARK}:fps — 高刷屏 rAF 会跑满 144/165Hz，而 Live2D 每帧要参数求解+物理+蒙皮；\n` +
      `  // 桌宠没有 144fps 的需求，默认锁 60。?fps=0 不限，?fps=90 可单独放宽。\n` +
      `  {\n` +
      `    const raw = search.get('fps');\n` +
      `    const tf = raw === null ? 60 : Number(raw);\n` +
      `    pixi.ticker.maxFPS = Number.isFinite(tf) && tf >= 0 ? tf : 60;\n` +
      `  }\n` +
      anchor);
    notes.push('app.mjs：锁帧（默认 60fps，?fps= 可调）');
  }
  if (!s.includes(`${MARK}:clip-mask`)) {
    if (s.includes('boostClippingMask')) notes.push('app.mjs：已有遮罩缓冲提升（手改过），跳过');
    else {
      const anchor = 'pixi.stage.addChild(model);';
      if (!s.includes(anchor)) throw new Error('app.mjs 锚点 5 缺失（pixi.stage.addChild），鲸语版本可能变了');
      s = s.replace(anchor, anchor +
        `\n  // ${MARK}:clip-mask — 遮罩缓冲默认 256×256，还要被 49 个遮罩上下文瓜分\n` +
        `  // （每份约 32×32 再放大到整屏），蓝色叠加层被尾巴网格裁出来时边缘糊成毛边。\n` +
        `  // 提到 2048 后边缘干净，帧率仍是锁 60。\n` +
        `  (function boostClippingMask(){\n` +
        `    let tries=0;\n` +
        `    const step=()=>{\n` +
        `      const cm=model.internalModel.renderer&&model.internalModel.renderer._clippingManager;\n` +
        `      if(cm&&typeof cm.setClippingMaskBufferSize==='function'){\n` +
        `        if(cm.getClippingMaskBufferSize()<2048){cm.setClippingMaskBufferSize(2048);cm._maskTexture=null;cm._colorBuffer=null;cm._currentFrameNo=0;}\n` +
        `        return;\n` +
        `      }\n` +
        `      if(tries++<180)requestAnimationFrame(step);\n` +
        `    };\n` +
        `    step();\n` +
        `  })();`);
      notes.push('app.mjs：遮罩缓冲 256 → 2048（修尾巴蓝边毛边）');
    }
  }
  if (!s.includes(`${MARK}:expose`)) {
    if (s.includes('__stageEngine')) notes.push('app.mjs：已有 __stageEngine 暴露，跳过');
    else {
      const anchor = "$('scene').dataset.ready='true';";
      if (!s.includes(anchor)) throw new Error('app.mjs 锚点 3 缺失（scene dataset.ready），鲸语版本可能变了');
      s = s.replace(anchor, anchor +
        `\n  if(stageMode){// ${MARK}:expose — 壳子从这里接管：指针、命中框\n` +
        `    $('gaze-toggle')&&($('gaze-toggle').checked=true);window.__stageEngine=engine;window.__stageModel=model;\n` +
        `    if(window.petCursor&&typeof window.petCursor.on==='function')window.petCursor.on(c=>{if(!engine)return;engine.pointer=c?{x:c.x,y:c.y}:null;engine.gaze=c?{x:c.x,y:c.y}:null;});\n` +
        `    setInterval(()=>{try{const b=model.getBounds();$('scene').dataset.hit=[b.x,b.y,b.width,b.height].map(n=>n.toFixed(1)).join(',');}catch{}},200);}`);
      notes.push('app.mjs：暴露 __stageEngine / 指针订阅 / data-hit 命中框');
    }
  }
  return { s, notes };
}

// —— engine.mjs 补丁：加一个 pointer 阶段（优先级 15，介于 idle 和 gaze 之间）——
function patchEngine(src) {
  const notes = [];
  let s = src;
  if (!s.includes(`${MARK}:pointer`)) {
    if (s.includes('applyPointer')) notes.push('engine.mjs：已有 applyPointer（手改过），跳过');
    else {
    const anchor = 'export class MotionEngine{';
    if (!s.includes(anchor)) throw new Error('engine.mjs 锚点 1 缺失（MotionEngine 类），鲸语版本可能变了');
    s = s.replace(anchor,
      `// ${MARK}:pointer — 指针追踪幅度（参数刻度）：AngleX 转头/上身，AngleY 俯仰，LeanInput 前后探身\n` +
      `const PTR={x:18,y:12,z:14,lean:26,px:4};\n` + anchor);
    const addAnchor = `.add('idle',10,c=>this.applyIdle(c))`;
    if (!s.includes(addAnchor)) throw new Error('engine.mjs 锚点 2 缺失（idle 阶段注册），鲸语版本可能变了');
    s = s.replace(addAnchor, addAnchor + `.add('pointer',15,c=>this.applyPointer(c))`);
    const methodAnchor = '  applyMotion(';
    if (!s.includes(methodAnchor)) throw new Error('engine.mjs 锚点 3 缺失（applyMotion），鲸语版本可能变了');
    s = s.replace(methodAnchor,
      `  // ${MARK}:pointer 留三成待机底噪，头和上身跟着指针走；指针靠下时 LeanInput 让身子前探，髋腿由作者物理带着弯\n` +
      `  applyPointer({set,target}){\n` +
      `    const p=this.pointer;if(!p)return;\n` +
      `    const x=Math.max(-1,Math.min(1,p.x)),y=Math.max(-1,Math.min(1,p.y));\n` +
      `    const add=(id,v,keep=0.35)=>set(id,(target.get(id)??0)*keep+v);\n` +
      `    add('AngleX',x*PTR.x);add('AngleY',y*PTR.y);add('AngleZ',x*PTR.z,0.3);\n` +
      `    add('LeanInput',y*PTR.lean,0.2);add('PositionX',x*PTR.px,0.3);\n` +
      `  }\n` + methodAnchor);
    notes.push('engine.mjs：新增 pointer 阶段（头/上身/前探/侧移）');
    }
  }
  return { s, notes };
}

function insertOnce(source, file, key, anchor, code, after = false) {
  if (inspect(file, source).some(item => item.key === key && item.present)) return source;
  const start = source.indexOf(anchor);
  if (start < 0 || start !== source.lastIndexOf(anchor)) throw Error(file + ' 缺少唯一的 ' + key + ' 锚点，请检查鲸语版本');
  const pos = after ? start + anchor.length : start;
  return source.slice(0, pos) + code + source.slice(pos);
}

function apply(file, original) {
  let s = original;
  if (file === 'web/app.mjs') {
    s = patchApp(original).s;
    s = insertOnce(s, file, 'fit', 'let lastHeartbeat=',
      "// whale-pet-patch:fit\nif(stageMode&&search.get('fit')==='full')view='full';\n");
    s = insertOnce(s, file, 'cue', '    engine.start(job);',
      '\n    // whale-pet-patch:cue\n    const cue=job.compiled.sourcePlan.desktopChatCue;\n    if(cue)window.__petChatCue?.(cue);', true);
  } else if (file === 'web/engine.mjs') {
    s = patchEngine(original).s;
  } else if (file === 'web/style.css' && !inspect(file, s)[0].present) {
    if (s.includes('.stage-mode')) throw Error('舞台样式已有部分适配，请检查原文件');
    s += `
/* whale-pet-patch:transparent */
html.stage-mode, .stage-mode body { margin:0; background:transparent; overflow:hidden }
.stage-mode body > :not(.workspace, #pet-bubble, .pet-tick, #pet-reply-card),
.stage-mode .workspace > :not(.stage-panel), .stage-mode .stage-panel > :not(#scene),
.stage-mode #scene > :not(canvas, #loading, #stage-error) { display:none }
.stage-mode .workspace, .stage-mode .stage-panel { display:block; padding:0; background:transparent }
.stage-mode #scene { position:fixed; inset:0; width:100%; height:100%; min-height:0;
  max-height:none; background:transparent; border-radius:0; box-shadow:none }
`;
  } else if (file === 'server.py') {
    s = insertOnce(s, file, 'job', "        if route=='/api/presets':",
`        # whale-pet-patch:job
        if route=='/api/job':
            query_id=parse_qs(parsed.query).get('id',[''])[0]
            with LOCK:
                status=next((item['status'] for item in JOBS if item['id']==query_id),None)
            if status is None:return self.json({'error':'未知 jobId'},404)
            return self.json({'status':status})
`);
    s = insertOnce(s, file, 'stop-job', "            if route=='/api/stop':",
`            # whale-pet-patch:stop-job
            if route=='/api/stop-job':
                with LOCK:
                    stopped=bool(ACTIVE and ACTIVE['id']==data.get('jobId') and
                                 ACTIVE['backend']=='web' and ACTIVE['status'] in BUSY)
                    if stopped:
                        ACTIVE.update(status='interrupted',finishedAt=now())
                        emit('stop',{'reason':'桌宠打断','returnToIdle':True})
                return self.json({'stopped':stopped})
`);
    if (!inspect(file,s).find(item => item.key === 'source').present) {
      const anchor = "execute(data.get('plan',data),'Codex',data.get('requestId')";
      if (!s.includes(anchor)) throw Error('server.py 缺少来源标记锚点');
      s = s.replace(anchor, "execute(data.get('plan',data),data.get('source') or 'Codex',data.get('requestId')")
        .replace("            if route=='/api/execute':", "            # whale-pet-patch:source\n            if route=='/api/execute':");
    }
  }
  const missing = inspect(file, s).filter(step => !step.present);
  if (missing.length) throw Error(file + ' 适配不完整 ' + missing.map(item => item.key).join(', '));
  return s;
}

try {
  const changes = [];
  for (const file of Object.keys(checks)) {
    const target = path.join(repo, file);
    const current = read(target);
    if (CHECK) {
      const steps = inspect(file, current);
      if (steps.some(item => !item.present)) process.exitCode = 1;
      console.log(file, steps.map(({ key, present, marked }) => key + (present ? marked ? ' ✓' : ' 已适配' : ' 缺失')).join('  '));
      continue;
    }
    const backup = bak(target);
    if (REVERT && !fs.existsSync(backup)) continue;
    const prior = fs.existsSync(backup) ? read(backup) : current;
    if (REVERT && current === prior) continue;
    const next = REVERT ? prior : apply(file, current);
    if (current === next) continue;
    // 备份仅可恢复与它配对的补丁。用户后续修改必须保留。
    if (prior !== current && apply(file, prior) !== current) {
      const old = file === 'web/app.mjs' ? patchApp(prior).s : null;
      if (current !== old) throw Error(file + ' 与备份不匹配，已停止。请先合并本地修改。');
    }
    changes.push({target, current, next});
  }
  for (const {target} of changes) backupOnce(target);
  const written = [];
  try {
    for (const change of changes) {
      if (read(change.target) !== change.current) throw Error('文件已被其他程序修改');
      written.push(change);
      write(change.target, change.next);
    }
  } catch (err) {
    for (const {target, current} of written.reverse()) write(target, current);
    throw err;
  }
  if (!CHECK) console.log(changes.length ? (REVERT ? '已还原' : '已更新') + changes.length + ' 个文件。请重启鲸语和桌宠。' : '未改动文件。');
} catch (e) {
  console.error('舞台补丁处理失败，' + e.message);
  process.exitCode = 1;
}

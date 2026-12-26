// ============================================================================
// DSH → 桌宠 联动（conductor v3，2026-10-31）
//
// v3 直接读会话事件流，把**过程中**的每一种状态都演出来。
// 2026-11-03 起分工改了（主人要求）：**周期通信只给表情，动作全部解绑**——
// 抬头/点头/歪头/摇头/眨眼/smile 这些不再由联动驱动，阶段信息改由外壳的气泡说
// （POST 61943/tick，从上半身附近冒出，2~4 秒自己消失）。
//
//   我在生成        → 眯眼一张脸            (think)
//   跑工具          → 按工具类型换脸         (tool:read / write / shell / web / subagent ...)
//   工具卡很久      → 流冷汗               (stall)
//   工具报错        → 流冷汗               (error)
//   子代理在跑      → 圈圈眼               (subagent)
//   答完了          → 按回复语气给表情       (done)
//   什么都没发生    → 待机（交给外壳的摇摆）
//
// 表情和气泡由桌宠主进程调度，状态变化和长阶段续期才提交表演。
//
// 用法：
//   node dsh-watch.mjs --dry      # 只打印推导出的状态（调试用）
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { isCommissionSource, selectedRound, commissionEvents } from './dsh-commission-events.mjs';

// 路径全部来自环境变量（外壳启动时按 data/config.json 注入），没给就报错退出
const DATA = process.env.WHALE_PET_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const ROOT = process.env.DSH_SESSIONS_DIR || '';
const STAGE = process.env.WHALE_PET_STAGE || 'http://127.0.0.1:61942';
const MOOD_JSON = process.env.WHALE_PET_MOOD || '';
let FOLLOW_MODE = process.env.WHALE_PET_DSH_MODE || 'recent';
let FOLLOW_PROJECT = process.env.WHALE_PET_DSH_PROJECT || '';
let FOLLOW_SESSION = process.env.WHALE_PET_DSH_SESSION || '';
let STAGE_EFFECTS = process.env.WHALE_PET_DSH_EFFECTS !== '0';
if (!ROOT) {
  console.error('dsh-watch: 没设置 DSH_SESSIONS_DIR（在外壳的设置面板里填会话目录）');
  process.exit(1);
}
const STATE = path.join(DATA, 'watch-state.json');
const LOG = path.join(DATA, 'watch.log');
const PIDFILE = path.join(DATA, 'watch.pid');

const DRY = process.argv.includes('--dry');
const PROBE = process.argv.includes('--probe');
if (!process.send && !DRY && !PROBE) {
  console.error('dsh-watch: 请由桌宠启动会话联动，独立调试可使用 --dry');
  process.exit(1);
}
const TICK_MS = 700;
const STALL_MS = 45000;      // 一个工具跑超过这么久 → 流冷汗（20s 太敏感，正常命令都能跑 20~30s）
const SUBAGENT_FRESH_MS = 15000;
const REMIND_MS = 6500;      // 长状态续期周期（要略大于 plan 时长 5.5s + 引擎占用窗口）
const THINK_DIZZY_MS = 16000; // 同一段思考持续这么久 → 插一次「圈圈眼」（想晕了），一个回合一次
const FIDGET_GAP_MS = 70000;  // 闲着的时候每隔这么久来一个小动作，别像雕像
const DEBOUNCE_MS = 1800;     // 新状态要先稳住这么久才切（我这边一步 0.5~2 秒，不防抖就会抽风）
const MIN_GAP_MS = 2600;      // 两次下发之间至少隔这么久（done/error/listen 例外）

import runtimeLog from '../src/runtime-log.js';
const writeLog=runtimeLog.logger(LOG);
function log(s) {
  writeLog(s);
  if (DRY) console.log(new Date().toISOString().slice(11, 19), runtimeLog.eventName(s));
}

// ---------------------------------------------------------------- 单实例
if (!DRY && !PROBE) {
  let pid, otherPid;
  try {
    pid = Number(fs.readFileSync(PIDFILE, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      process.kill(pid, 0);
      otherPid = pid;
    }
  } catch (error) { if (error.code === 'EPERM') otherPid = pid; }
  if (otherPid) {
    log(`已有实例 pid=${otherPid}，退出`);
    if (process.connected) await new Promise(resolve => process.send({ type: 'watch-conflict', pid: otherPid }, resolve));
    process.exit(0);
  }
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(PIDFILE, String(process.pid)); } catch {}
  const bye = () => { try { if (Number(fs.readFileSync(PIDFILE, 'utf8').trim()) === process.pid) fs.unlinkSync(PIDFILE); } catch {} process.exit(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
  process.on('disconnect', bye);
}

// ---------------------------------------------------------------- 状态
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, '')) || {}; } catch { return {}; }
}
function saveState(patch) {
  const next = { ...loadState(), ...patch };
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(next)); } catch {}
  return next;
}

async function jpost(url, body, ms = 4000) {
  try {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  } catch (e) { return { status: 0, data: { error: e.message } }; }
}
let requestId = 0;
const replies = new Map();
process.on('message', ({ id, result }) => replies.get(id)?.(result));
let commissionEnabled = false, commissionScopes = [], lastCommissionSelection;
const commissionSent = new Map(), commissionMissing = new Map(), commissionSeen = new Map(), roundSummaries = new WeakMap();
process.on('message', message => {
  if (message?.type === 'stage-effects') { STAGE_EFFECTS = message.enabled === true; return; }
  if (message?.type === 'follow-config') {
    FOLLOW_MODE = message.mode;
    FOLLOW_PROJECT = message.project;
    FOLLOW_SESSION = message.session;
    lastCommissionSelection = undefined;
    return;
  }
  if (message?.type !== 'commission-scopes' || !Array.isArray(message.scopes)) return;
  commissionEnabled = message.enabled === true;
  commissionScopes = commissionEnabled ? message.scopes.slice(0, 24) : [];
  const keys = new Set(commissionScopes.map(scopeKey));
  for (const cache of [commissionSent, commissionMissing, commissionSeen]) for (const key of cache.keys()) if (!keys.has(key)) cache.delete(key);
});
const scopeKey = scope => JSON.stringify([scope.id, scope.revision, scope.turn, scope.afterSeq, scope.afterAt]);
function publishCommissionEvents(main) {
  if (!process.connected) return;
  const sessionId = main?.file.id;
  let selection = null;
  if (commissionEnabled && isCommissionSource(main?.events, sessionId, petSessionId) && listCandidates().filter(file => file.id === sessionId).length === 1) {
    if (!roundSummaries.has(main.events)) roundSummaries.set(main.events, selectedRound(main.events));
    selection = { sessionId, label: main.item.label, ...roundSummaries.get(main.events) };
  }
  const selectionKey = JSON.stringify(selection);
  if (selectionKey !== lastCommissionSelection) {
    lastCommissionSelection = selectionKey;
    process.send({ type: 'commission-selection', selection }, () => {});
  }
  if (!commissionScopes.length) return;
  const bySession = new Map();
  for (const scope of commissionScopes) {
    if (!bySession.has(scope.sessionId)) {
      const files = listCandidates().filter(file => file.id === scope.sessionId);
      const events = files.length === 1 ? files[0].p === main?.file.p ? main.events : readEvents(files[0]) : null;
      bySession.set(scope.sessionId, isCommissionSource(events, scope.sessionId, petSessionId) ? events : null);
    }
    const key = scopeKey(scope), events = bySession.get(scope.sessionId);
    let updates;
    if (events) {
      commissionMissing.delete(key);
      if (commissionSeen.get(key) === events) continue;
      updates = commissionEvents(events, scope);
      if (!updates.length) commissionSeen.set(key, events);
    } else {
      if (!commissionMissing.has(key)) commissionMissing.set(key, Date.now());
      if (Date.now() - commissionMissing.get(key) < 3000) continue;
      updates = [{ type: 'source-lost', sessionId: scope.sessionId }];
    }
    if (!updates.length) continue;
    const signature = JSON.stringify(updates);
    if (commissionSent.get(key) === signature) continue;
    process.send({ type: 'commission-events', id: scope.id, revision: scope.revision, events: updates }, error => {
      if (!error) { commissionSent.set(key, signature); if (events) commissionSeen.set(key, events); }
    });
  }
}
function requestShell(action, details = {}) {
  if (DRY) return Promise.resolve('applied');
  const id = ++requestId;
  return new Promise(resolve => {
    const finish = result => { clearTimeout(timer); replies.delete(id); resolve(result); };
    const timer = setTimeout(() => finish('busy'), 6000);
    replies.set(id, finish);
    process.send({ type: 'request', id, action, ...details }, error => { if (error) finish('off'); });
  });
}

// ---------------------------------------------------------------- 会话日志
// 每个文件一份缓存（子代理和主会话会交替出现，单槽缓存会反复解压）
const caches = new Map();
const headers = new Map();

function scanSessions(base, out) {
  let slices = [];
  try { slices = fs.readdirSync(base, { withFileTypes: true }); } catch { return; }
  for (const s of slices) {
    if (!s.isDirectory()) continue;
    const sd = path.join(base, s.name);
    let ses = [];
    try { ses = fs.readdirSync(sd, { withFileTypes: true }); } catch { continue; }
    for (const ss of ses) {
      if (!ss.isDirectory()) continue;
      const p = path.join(sd, ss.name, 'session.v4.jsonl.zstd');
      try { const st = fs.statSync(p); out.push({ p, mtime: st.mtimeMs, size: st.size, project: s.name, id: ss.name }); } catch {}
    }
  }
}

let lastScan = 0, candidates = [], petSessionId = '';
function listCandidates() {
  if (Date.now() - lastScan < 1400) return candidates;
  lastScan = Date.now();
  const out = [];
  scanSessions(ROOT, out);
  // 面板里常填的是 DSH_HOME（…/.dsh），真正的会话在它下面的 sessions/，多探一层
  if (!out.length) scanSessions(path.join(ROOT, 'sessions'), out);
  const home = path.basename(ROOT).toLowerCase() === 'sessions' ? path.dirname(ROOT) : ROOT;
  try { petSessionId = JSON.parse(fs.readFileSync(path.join(home, 'pet-bridge.json'), 'utf8')).petSessionId || ''; }
  catch { petSessionId = ''; }
  out.sort((a, b) => b.mtime - a.mtime);
  return (candidates = out);
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

// DSH 每写一批事件就追加一个独立 zstd 帧；zstdDecompressSync 只解第一帧（只拿到 session 头），
// 所以按帧魔数切开逐个解压再拼起来。伪帧头（魔数偶然出现在压缩数据里）会解压失败，跳过即可。
function decodeFrames(buf) {
  const starts = [];
  let i = buf.indexOf(ZSTD_MAGIC, 0);
  while (i !== -1) { starts.push(i); i = buf.indexOf(ZSTD_MAGIC, i + 4); }
  if (!starts.length) return { text: zlib.zstdDecompressSync(buf).toString('utf8'), bad: 0 };
  const chunks = [];
  let bad = 0;
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k];
    const to = k + 1 < starts.length ? starts[k + 1] : buf.length;
    try { chunks.push(zlib.zstdDecompressSync(buf.subarray(from, to)).toString('utf8')); }
    catch { bad++; }
  }
  return { text: chunks.join(''), bad };
}

function readEvents(file) {
  const c = caches.get(file.p);
  if (c && c.size === file.size && c.mtime === file.mtime) return c.parsed;
  let buf;
  try { buf = fs.readFileSync(file.p); } catch (e) { log('读取失败 ' + e.message); return null; }
  let raw;
  try {
    if (c && c.bytes > 0 && file.size > c.bytes) {
      // 只有尾部变长：只解新帧，前面复用缓存
      const tail = decodeFrames(buf.subarray(c.bytes));
      if (tail.bad === 0) raw = c.raw.concat(tail.text.split('\n').filter(Boolean));
      else raw = decodeFrames(buf).text.split('\n').filter(Boolean);
    } else {
      raw = decodeFrames(buf).text.split('\n').filter(Boolean);
    }
  } catch (e) { log('解压失败 ' + e.message); return null; }
  // 只有尾部会长，前面复用已解析结果
  const parsed = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    if (c && c.raw[i] === raw[i]) parsed[i] = c.parsed[i];
    else { try { parsed[i] = JSON.parse(raw[i]); } catch { parsed[i] = null; } }
  }
  if (caches.size > 6) caches.delete(caches.keys().next().value);
  caches.set(file.p, { size: file.size, mtime: file.mtime, bytes: file.size, raw, parsed });
  return parsed;
}

function isSubagentFile(events) {
  try {
    const head = events[0];
    const d = (head && head.data) || head || {};
    return d.origin === 'subagent' || Number(d.delegationDepth || 0) > 0;
  } catch { return false; }
}

function sessionInfo(file) {
  if (headers.has(file.p)) return headers.get(file.p);
  let fd, head;
  try {
    fd = fs.openSync(file.p, 'r');
    const buf = Buffer.alloc(Math.min(file.size, 65536));
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    const next = buf.indexOf(ZSTD_MAGIC, 4);
    head = JSON.parse(zlib.zstdDecompressSync(buf.subarray(0, next > 0 ? next : bytes)).toString('utf8').split('\n')[0]);
  } catch { head = readEvents(file)?.[0]; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  if (!head) return null;
  const meta = head.data || head;
  const projectLabel = path.win32.basename(String(meta.cwd || '')) || file.project;
  const created = new Date(meta.createdAt ?? NaN);
  const createdLabel = Number.isFinite(created.getTime()) ? created.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const result = { id: file.id, project: file.project, projectLabel, createdLabel, subagent: isSubagentFile([head]), preset: meta.agentPreset };
  if (headers.size >= 180) headers.delete(headers.keys().next().value);
  headers.set(file.p, result);
  return result;
}

let lastSnapshot = '';
function mainSession() {
  const main = [];
  let selected = null;
  for (const file of listCandidates()) {
    const matches = FOLLOW_MODE === 'session' ? file.id === FOLLOW_SESSION : FOLLOW_MODE !== 'project' || file.project === FOLLOW_PROJECT;
    if (main.length >= 24 && (selected || !matches)) continue;
    const info = sessionInfo(file);
    if (!info || info.subagent || info.id === petSessionId || info.preset === 'bigfish-pet') continue;
    const { id, project, projectLabel, createdLabel } = info;
    const item = { id, project, projectLabel, label: [projectLabel, createdLabel, id.replace(/^session-/, '').slice(-10)].filter(Boolean).join(' · ') };
    main.push(item);
    if (!selected && matches) selected = { file, item };
  }
  const snapshot = { sessions: main, selected: selected?.item || null,
    state: selected ? 'following' : FOLLOW_MODE === 'recent' ? 'empty' : 'missing' };
  const key = JSON.stringify(snapshot);
  if (process.connected && key !== lastSnapshot) {
    lastSnapshot = key;
    process.send({ type: 'snapshot', snapshot }, () => {});
  }
  if (!selected) return null;
  const events = readEvents(selected.file);
  return events?.length ? { ...selected, events } : null;
}

function subagentFresh(ownPath) {
  const now = Date.now();
  const ownProject = path.basename(path.dirname(path.dirname(ownPath)));
  for (const c of listCandidates().slice(0, 24)) {
    if (c.p === ownPath) continue;
    if (c.project !== ownProject) continue;
    if (now - c.mtime > SUBAGENT_FRESH_MS) continue;
    if (sessionInfo(c)?.subagent) return true;
  }
  return false;
}

// ---------------------------------------------------------------- 状态推导
// 从最后一个 turn/start 往后走，得出：在不在回合内 / 卡在哪个工具 / 最后事件
function derive(events) {
  let turnStartIdx = -1, lastEnd = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const r = events[i];
    if (!r) continue;
    if (!lastEnd && r.type === 'turn/end') lastEnd = r;
    if (r.type === 'turn/start') { turnStartIdx = i; break; }
  }
  if (turnStartIdx < 0) return { idle: true };

  const started = events[turnStartIdx];
  const inFlight = !lastEnd || (started.seq > lastEnd.seq);

  // 用 callId 配对（tool/result 的 message.toolCallId），别靠「下一条就算收尾」猜
  const openCalls = new Map();
  let pendingTool = null, lastToolError = null, lastToolName = null, lastType = null, lastTime = 0, lastToolAt = 0;
  for (let i = turnStartIdx; i < events.length; i++) {
    const r = events[i];
    if (!r) continue;
    if (r.type === 'tool/call') {
      const cid = (r.data && r.data.callId) || String(r.seq);
      const name = (r.data && r.data.name) || 'tool';
      openCalls.set(cid, { name, seq: r.seq, at: Number(r.time) || Date.now() });
      lastToolName = name;
    } else if (r.type === 'tool/result') {
      const msg = (r.data && r.data.message) || {};
      if (msg.isError) lastToolError = { seq: r.seq, at: Number(r.time) || Date.now() };
      if (msg.toolCallId) openCalls.delete(msg.toolCallId);
      else openCalls.clear();
    }
    if (r.type) { lastType = r.type; lastTime = Number(r.time) || lastTime; }
    if (r.type === 'tool/call' || r.type === 'tool/result') lastToolAt = Math.max(lastToolAt, Number(r.time) || 0);
  }
  for (const v of openCalls.values()) if (!pendingTool || v.at > pendingTool.at) pendingTool = v;

  return {
    idle: false, inFlight, turn: started.data && started.data.turn, startedAt: Number(started.time) || 0,
    pendingTool, lastToolName, lastToolError, lastType, lastTime, lastToolAt,
    endSeq: lastEnd ? lastEnd.seq : null, events,
  };
}

// 回合结束后的正文 → 语气
const RULES = [
  ['sad', 1.4, ['抱歉', '对不起', '失败了', '没成', '搞错了', '弄坏', '遗憾', '可惜']],
  ['surprised', 1.3, ['诶', '咦', '竟然', '居然', '没想到', '等等']],
  ['excited', 1.2, ['终于', '成功了', '搞定', '跑通', '通了', '完成', '做好']],
  ['proud', 1.1, ['搞定', '修好', '通过了', '拿到了', '全部通过', '都好了']],
  ['shy', 1.1, ['害羞', '不好意思', '唔', '脸红', '才没有']],
  ['annoyed', 1.1, ['哼', '讨厌', '烦人', '别闹']],
  ['sleepy', 0.9, ['困', '睡', '晚安', '哈欠', '累']],
  ['playful', 0.9, ['嘿嘿', '逗', '捉弄', '嘛']],
  ['happy', 0.8, ['喜欢', '开心', '好耶', '哈哈', '太好了', '不错']],
  ['thinking', 0.6, ['想想', '分析', '检查', '方案', '需要确认', '研究']],
];
function classify(text) {
  const t = String(text || '').slice(-1600);
  let best = null, bestScore = 0;
  for (const [mood, w, words] of RULES) {
    let hits = 0;
    for (const x of words) if (t.includes(x)) hits++;
    if (hits && hits * w > bestScore) { bestScore = hits * w; best = mood; }
  }
  return best;
}
function lastAssistantText(events, turn) {
  for (let i = events.length - 1; i >= 0; i--) {
    const r = events[i];
    if (!r || r.type !== 'assistant/message') continue;
    if (r.data && r.data.turn !== turn) continue;
    const c = (r.data && r.data.message && r.data.message.content) || [];
    const t = c.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n').trim();
    if (t) return t;
  }
  return '';
}

// ---------------------------------------------------------------- 表情配方
// 每个状态 = 一组**变体**：进状态时加权随机挑一个（避开上次用过的），续期沿用同一个。
// 每 6.5 秒换一张脸反而更累，所以「随机」只发生在状态切换那一刻。
// 2026-11-03 主人要求：周期通信只给表情，look/tilt/nod/shake/blink/smile 全部解绑，
// 阶段信息改由外壳气泡说。副作用是好的：plan 里不再有参数冲突，也不用 /api/stop 打断。
const HOLD_KINDS = new Set(['think', 'read', 'write', 'shell', 'web', 'subagent', 'stall']);

// faces: [[表情名 | null, 权重], ...]；null = 这一版不换脸，只出气泡
const RIGS = {
  think: { faces: [['加载', 6], ['屑屑眼', 4], ['圈圈眼', 1]] },
  read: { faces: [[null, 4], ['屑屑眼', 2], ['圈圈眼', 1]] },
  write: { faces: [['屑屑眼', 5], ['单片眼镜', 3]] },
  shell: { faces: [['黑框眼镜', 4], ['屑屑眼', 3], ['加载', 1]] },
  web: { faces: [['兔牙', 3], ['加载', 2], [null, 2], ['爱心眼', 1]] },
  subagent: { faces: [['圈圈眼', 4], [null, 1], ['屑屑眼', 1]] },
  stall: { faces: [['流冷汗', 4], ['＞＜', 1], ['屑屑眼', 1]] },
  error: { faces: [['流冷汗', 3], ['流泪', 1], [null, 2]] },
  dizzy: { faces: [['圈圈眼', 1]] },
  listen: { faces: [[null, 3], ['兔牙', 1]] },
  fidget: { faces: [[null, 6], ['屑屑眼', 1], ['兔牙', 1]] },
  done_happy: { faces: [['爱心眼', 3], ['兔牙', 2], [null, 2]] },
  done_excited: { faces: [['兔牙', 3], ['爱心眼', 2], [null, 1]] },
  done_proud: { faces: [['屑屑眼', 3], ['兔牙', 1]] },
  done_shy: { faces: [['脸红', 1]] },
  done_sad: { faces: [['流泪', 1]] },
  done_annoyed: { faces: [['黑脸', 1]] },
  done_playful: { faces: [['屑屑眼', 1]] },
  done_sleepy: { faces: [['＞＜', 1], ['屑屑眼', 1]] },
};

function pickWeighted(list, avoidIdx = -1) {
  let pool = list.map((_, i) => i).filter((i) => i !== avoidIdx);
  if (!pool.length) pool = list.map((_, i) => i);
  const total = pool.reduce((s, i) => s + (list[i][1] || 1), 0);
  let r = Math.random() * total;
  for (const i of pool) { r -= (list[i][1] || 1); if (r <= 0) return i; }
  return pool[pool.length - 1];
}

// 挑一份 plan：表情加权随机（避开这个状态上次用过的）
function pickPlan(kind, lastFace = -1) {
  const rig = RIGS[kind] || { faces: [[null, 1]] };
  const fi = pickWeighted(rig.faces, lastFace);
  const face = rig.faces[fi][0];
  return { plan: buildPlan(kind, face), faceIdx: fi, face };
}

// 枚举一个状态的所有表情（给 --probe 用）
function allCombos(kind) {
  const rig = RIGS[kind] || { faces: [[null, 1]] };
  return rig.faces.map((f, fi) => ({ fi, plan: buildPlan(kind, f[0]) }));
}

// 一份 plan = 一张脸；脸是 null 就返回空 plan（只出气泡，不动模型）
function buildPlan(kind, face) {
  // 引擎一次只跑一份 plan，时长就是「占用窗口」：长状态 5.5s 一版、每 6.5s 续一次
  const d = HOLD_KINDS.has(kind) ? 5.5 : 2.5;
  const actions = [];
  // 作者的表情是叠在底图上的贴图：权重不满 1 时会半透明，底下的睁眼透上来变成「双层眼睛」。
  // 所以联动换脸一律拉满，靠时长和轮换控制节奏，不靠权重。
  if (face) actions.push({ kind: 'expression', name: face, strength: 1, layer: 'exclusive', at: 0, duration: d });
  const title = `联动 · ${kind}${face ? ' · ' + face : ''}`;
  return { version: 1, title, intent: title, summary: title, actions };
}

async function applyPlan(plan, replace) {
  if (DRY) { log('DRY → ' + plan.title); return true; }
  return (await requestShell('plan', { plan, replace })) === 'applied';
}

// ---------------------------------------------------------------- 阶段气泡
// 主人要的：思考 / 跑命令 / 读文件这些阶段，用气泡从上半身附近冒出来，2~4 秒自己消失。
// 这里只负责把会话事件翻译成人话，气泡画在哪儿、怎么淡出，交给外壳（61943 /tick）。
// 说法池：同一个状态每次换一句，别老一个词（主人 2026-11-03：太单一，要有趣）
const SAY = {
  think: ['让我想想', '嗯...', 'emmm...', '想一想', '琢磨一下', '这个得捋一捋', '脑内开个会', '容我想想', '等一下'],
  read: ['让我看看', '看一眼', '翻翻', '瞅瞅', '读一下', '再核对下', '扒一扒'],
  write: ['改改', '动一下', '修一下', '落笔', '这里得改', '写进去', '补两行'],
  shell: ['在跑命令', '让我跑一下', '还在跑，等一下', '我去跑一遍'],
  web: ['查查', '上网看看', '搜一下', '翻点资料', '外面问问', '去网上翻翻'],
  grep: ['搜一下', '找找', '这词在哪儿', '捞一下'],
  glob: ['找找', '文件在哪', '翻翻目录'],
  subagent: ['叫个帮手', '分一个人去干', '子代理去跑', '找人搭把手'],
  stall: ['这条有点慢', '还在跑', '再等等', '卡住了？再等等', '这命令真磨叽'],
  error: ['出错了', '这条不对', '报错了', '啧，翻车'],
  dizzy: ['想晕了', '脑子转冒烟了', '想不动了'],
  image: ['画一张', '动手画', '描个图'],
  sticker: ['翻表情包'],
  misc: ['在干活', '忙一下', '马上', '这就办'],
};
const lastSay = new Map();
function pickSay(key) {
  const list = SAY[key] || SAY.misc;
  const prev = lastSay.get(key);
  const pool = list.length > 1 ? list.filter((s) => s !== prev) : list;
  const s = pool[Math.floor(Math.random() * pool.length)];
  lastSay.set(key, s);
  return s;
}
function toolText(name) {
  const n = String(name || '');
  if (/^read$/.test(n)) return pickSay('read');
  if (/^grep$/.test(n)) return pickSay('grep');
  if (/^glob$/.test(n)) return pickSay('glob');
  if (/^(write|edit)$/.test(n)) return pickSay('write');
  if (/^(pwsh|bash|shell)$/.test(n)) return pickSay('shell');
  if (/web|search|fetch|research|domain/.test(n)) return pickSay('web');
  if (/subagent|task|workflow/.test(n)) return pickSay('subagent');
  if (/image/.test(n)) return pickSay('image');
  if (/sticker|meme/.test(n)) return pickSay('sticker');
  return pickSay('misc');
}

// 状态 → 气泡文案。只有「过程」出气泡：done 由回复本身说话，fidget 是待机不吭声。
function noteFor(kind, snap) {
  const t = snap && snap.pendingTool;
  if (kind === 'think') return pickSay('think');
  if (kind === 'dizzy') return pickSay('dizzy');
  if (kind === 'stall') return pickSay('stall');
  if (kind === 'error') return pickSay('error');
  if (kind === 'subagent' && !t) return pickSay('subagent');
  if (!t) return null;
  return toolText(t.name);
}

// 一次工具调用 = 一条气泡；同一个 key 不重复，短间隔不刷屏
let lastBubble = { key: '', at: 0 };
async function maybeBubble(kind, snap) {
  const t = snap && snap.pendingTool;
  const key = kind + '#' + (t ? t.seq : 'turn' + (snap && snap.turn));
  const now = Date.now();
  if (key === lastBubble.key) return;
  if (now - lastBubble.at < 1400) return;
  const text = noteFor(kind, snap);
  if (!text) return;
  const ms = 2400 + Math.round(Math.random() * 1200);   // 2.4 ~ 3.6 秒
  if (await requestShell('bubble', { text, ms }) !== 'applied') return;
  lastBubble = { key, at: now };
  log(`气泡「${text}」${ms}ms`);
}

// ---------------------------------------------------------------- 主循环
const MOOD_MAP = {
  '开心': 'happy', '高兴': 'happy', '愉快': 'happy', '害羞': 'shy', '难为情': 'shy',
  '兴奋': 'excited', '期待': 'excited', '困': 'sleepy', '困倦': 'sleepy', '累': 'sleepy',
  '难过': 'sad', '失落': 'sad', '心疼': 'sad', '得意': 'proud', '骄傲': 'proud',
  '嫌弃': 'annoyed', '生气': 'annoyed', '不爽': 'annoyed', '吃惊': 'surprised', '惊讶': 'surprised',
  '思考': 'thinking', '专注': 'thinking', '撒娇': 'playful', '调皮': 'playful',
  '平静': 'neutral', '平常': 'neutral', '闷': 'pout', '委屈': 'pout', '困惑': 'confused',
};
const MOOD_TO_DONE = { happy: 'done_happy', excited: 'done_excited', shy: 'done_shy', sad: 'done_sad', annoyed: 'done_annoyed', playful: 'done_playful', sleepy: 'done_sleepy', proud: 'done_proud' };

let applied = { kind: null, at: 0, since: 0, plan: null, face: null };
let pending = { kind: null, since: 0 };
let activeFile = null, lastEndSeen = null, completion = null;
let busy = false;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const main = mainSession();
    publishCommissionEvents(main);
    if (!STAGE_EFFECTS) return;
    const snap = main ? derive(main.events) : { idle: true };
    const file = main?.file.p || null;
    if (activeFile !== file) {
      if (activeFile) await requestShell('release');
      activeFile = file;
      lastEndSeen = snap.endSeq;
      completion = null;
      applied = { kind: null, at: 0, since: 0, plan: null, face: null };
      pending = { kind: null, since: 0 };
      lastBubble = { key: '', at: 0 };
    }
    const saved = loadState();

    // 1. 真实心情（mood.json）变了 → 走 /mood，一次（没配心情文件就跳过）
    try {
      if (!MOOD_JSON) throw 0;
      const m = JSON.parse(fs.readFileSync(MOOD_JSON, 'utf8').replace(/^\uFEFF/, ''));
      if (m && m.updatedAt && m.updatedAt !== saved.moodAt) {
        const emo = MOOD_MAP[m.mood] || 'neutral';
        if (await requestShell('mood', { emotion: emo, intensity: m.intensity }) === 'applied') {
          saveState({ moodAt: m.updatedAt, lastMood: emo });
          log(`心情 → ${emo}`);
        }
      }
    } catch {}

    if (snap.idle) return;

    // 2. 决定当前状态
    let kind = null;
    const now = Date.now();
    if (snap.inFlight) {
      completion = null;
      if (snap.pendingTool) {
        const name = String(snap.pendingTool.name || '');
        const ran = now - (snap.pendingTool.at || now);
        kind = ran > STALL_MS ? 'stall'
          : /subagent|task|workflow/.test(name) ? 'subagent'
          : /web|search|fetch|research|domain|platform|video|image/.test(name) ? 'web'
          : /^(pwsh|bash|shell)$/.test(name) ? 'shell'
          : /^(write|edit)$/.test(name) ? 'write'
          : /^(read|grep|glob)$/.test(name) ? 'read'
          : 'think';
        if (subagentFresh(main.file.p) && kind === 'think') kind = 'subagent';
      } else {
        kind = 'think';
        if (subagentFresh(main.file.p)) kind = 'subagent';
      }
    } else {
      // 回合刚结束
      if (snap.endSeq && snap.endSeq !== lastEndSeen) {
        const text = lastAssistantText(main.events, snap.turn);
        const mood = classify(text);
        lastEndSeen = snap.endSeq;
        completion = { kind: MOOD_TO_DONE[mood] || 'done_happy', expiresAt: now + 8000 };
      }
      if (completion && now < completion.expiresAt) kind = completion.kind;
      else {
        completion = null;
        // 闲着：每 FIDGET_GAP_MS 来一个小动作，别像雕像
        if (now - (saved.fidgetAt || 0) > FIDGET_GAP_MS && now - applied.at > 5000) {
          kind = 'fidget';
        } else {
          kind = null;   // 保持现状（表情会自己淡回），别每 700ms 重放
        }
      }
    }

    // 同一段思考拖太久 → 插一次「圈圈眼」（想晕了），一个回合一次
    // 注意要 already-in-think：否则首帧 applied.since=0 会立刻误触发
    const turnKey = `${main.file.id}:${snap.turn}`;
    if (kind === 'think' && applied.kind === 'think' && now - applied.since > THINK_DIZZY_MS && saved.dizzyTurn !== turnKey) {
      kind = 'dizzy';
    }

    if (!kind) return;

    // 3. 防抽风
    //   a) 连续用工具时，两个 call 之间那零点几秒的「think」不要切——不然就是鬼畜
    const TOOL_KINDS = new Set(['read', 'write', 'shell', 'web', 'subagent']);
    if (kind === 'think' && TOOL_KINDS.has(applied.kind) && now - (snap.lastToolAt || 0) < 3000) return;
    // 气泡走独立一条线：比表情灵敏（表情要防抖防抽风，气泡自己会消失）。
    // 必须放在防抖前面，否则一步 0.5~2 秒的短步骤根本等不到 DEBOUNCE_MS 就被下一个状态顶掉。
    await maybeBubble(kind, snap);
    //   b) 新状态先稳定 DEBOUNCE_MS 才切；两次下发之间至少隔 MIN_GAP_MS（done/error/listen 例外）
    const hold = HOLD_KINDS.has(kind);
    const urgent = kind.startsWith('done_') || kind === 'error' || kind === 'listen';
    if (kind !== applied.kind) {
      if (!urgent) {
        if (pending.kind !== kind) { pending = { kind, since: now }; return; }
        if (now - pending.since < DEBOUNCE_MS) return;
        if (now - applied.at < MIN_GAP_MS) return;
      }
    } else if (!completion) {
      pending = { kind: null, since: 0 };
      if (!(hold && now - applied.at > REMIND_MS)) return;
    }

    const isRefresh = kind === applied.kind && !completion;
    const pick = isRefresh && applied.plan
      ? { plan: applied.plan, face: applied.face, faceIdx: (saved.lastFace || {})[kind] }
      : pickPlan(kind, (saved.lastFace || {})[kind] ?? -1);
    if (!pick.plan) return;
    // 空 plan（这一版抽到「不换脸」）就只记账，不发请求
    const ok = pick.plan.actions.length ? await applyPlan(pick.plan, !isRefresh) : true;
    if (ok) {
      if (kind === completion?.kind) completion = null;
      applied = { kind, at: now, since: isRefresh ? applied.since : now, plan: pick.plan, face: pick.face };
      saveState({ lastKind: kind, lastKindAt: now, lastFace: { ...(saved.lastFace || {}), [kind]: pick.faceIdx ?? -1 },
        ...(kind === 'fidget' ? { fidgetAt: now } : {}), ...(kind === 'dizzy' ? { dizzyTurn: turnKey } : {}) });
      if (!isRefresh) {
        pending = { kind: null, since: 0 };
        log(`状态 → ${kind}${pick.face ? ' · ' + pick.face : ''}`);
      }
    }
  } finally {
    busy = false;
  }
}

if (process.argv.includes('--probe')) {
  // 每个状态的每张脸都试一遍，看引擎接不接受（空 plan 是「不换脸」，直接跳过）
  let total = 0, fails = 0;
  for (const kind of Object.keys(RIGS)) {
    for (const { fi, plan } of allCombos(kind)) {
      if (!plan.actions.length) continue;
      const r = await jpost(`${STAGE}/api/execute`, { plan, backend: 'web', source: plan.title });
      total++;
      const ok = r.status === 200 || r.status === 201;
      if (!ok) { fails++; console.log(`FAIL ${kind} f${fi} ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`); }
      await new Promise((res) => setTimeout(res, 220));
      if (ok && r.data?.id) await jpost(`${STAGE}/api/stop-job`, { jobId: r.data.id });
      await new Promise((res) => setTimeout(res, 110));
    }
  }
  console.log(`[probe] ${total - fails}/${total} OK`);
  process.exit(fails ? 1 : 0);
}

tick().catch((e) => log('tick 异常 ' + e.message));
setInterval(() => { tick().catch((e) => log('tick 异常 ' + e.message)); }, TICK_MS);

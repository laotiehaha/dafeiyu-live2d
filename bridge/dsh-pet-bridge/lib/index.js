// dsh-pet-bridge — 反向桥：桌面桌宠的「点触事件」→ DSH 会话里的一条用户消息。
//
// 桌宠外壳（whale-pet-shell）在 data/config.json 里配 bridgeUrl = http://127.0.0.1:61944/event，
// 每次主人点她（分区：头发/脑袋/脖子/胸口/腰/裙摆/腿/脚）都会 POST 一条事件过来。
//
// ── 两种模式（config.mode）─────────────────────────────────────────────
// pet（默认） **专用桌宠会话**。第一次点触时建一个固定会话（标题「桌宠互动」），
//             之后所有点触都投给它。主会话完全不参与——主人正在写代码时，
//             上下文里不会凭空多出一条「主人刚刚碰了你的胸口」。
// main        旧行为。投给当前最近活跃的会话（或 /bind 指定的会话），
//             followup 会排在主人当前这一轮之后，等于插进等候区。
//
// 投递通道与 dsh-schedule 的提醒投递同一条：sessionController.resolveAgent → agent.followup → sessions.flush。
import { createServer } from 'node:http';

// 此插件可单独安装到 DSH。
// 仅接受本机客户端和同源请求。本机进程之间仍需相互信任。
function localRequest(req) {
  const {host, origin, 'sec-fetch-site': site} = req.headers;
  const port = req.socket.localPort;
  return (host === '127.0.0.1:' + port || host === 'localhost:' + port)
    && (origin === undefined || origin === 'http://' + host)
    && (site === undefined || site === 'same-origin' || site === 'none');
}
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, statSync, renameSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// 自带一件式日志：宿主那边的 console 很少能看到，出问题得能自己留痕
// 默认写 $DSH_HOME/logs/pet-bridge.log；也可以给 WHALE_PET_BRIDGE_LOG 一个绝对路径，留空则不写
const LOG = process.env.WHALE_PET_BRIDGE_LOG
  || (process.env.DSH_HOME ? join(process.env.DSH_HOME, 'logs', 'pet-bridge.log') : '');
// Standalone plugin, also installed outside the pet source tree.
const logEvents = ['module imported','apply called','pet session ready','pet session unavailable','pet session unusable','echo queue failed','echo pipeline failed','echo to pet enabled','echo','deliver failed','delivered','server error','listening','flush failed','rename failed','deriveMessages failed'];
let checkedLog=false;
function log(msg) {
  if (!LOG) return;
  try {
    mkdirSync(join(LOG, '..'), { recursive: true });
    const event=logEvents.find(name=>msg.startsWith(name)) || 'event';
    let size=statSync(LOG,{throwIfNoEntry:false})?.size||0;
    if(!checkedLog && size){
      const head=Buffer.alloc(3), fd=openSync(LOG,'r');
      try{readSync(fd,head,0,3,0);}finally{closeSync(fd);}
      if(head.toString()!=='v2 '){renameSync(LOG,LOG+'.legacy-'+Date.now());size=0;}
    }
    checkedLog=true;
    const line=`v2 ${new Date().toISOString()} ${event}\n`;
    if(size+Buffer.byteLength(line)>1024*1024)renameSync(LOG,LOG+'.v2.1');
    appendFileSync(LOG,line);
  } catch {}
}
log('module imported');

export const name = 'pet-bridge';
export const inject = ['sessions', 'sessionController'];

const DEFAULTS = {
  port: 61944,
  mode: 'pet',                 // 'pet' = 专用桌宠会话；'main' = 投主会话（旧行为）
  sessionId: '',               // mode=main 时钉死一个会话；留空就自动跟最近活跃的
  petSessionId: '',            // mode=pet 的固定会话 id；留空自动生成，落盘复用
  petSessionTitle: '桌宠互动',
  agentPreset: 'bigfish-pet',  // 新建桌宠会话用的预设：主人 2026-11-03 给桌宠单独做的那个（只有人设、没有工具）
  fallbackToMain: false,       // 桌宠会话建不起来时，要不要退回投主会话
  echoToPet: true,             // 会话里说完的话回送到桌宠气泡（不然只能在聊天窗里干看着）
  petSayUrl: 'http://127.0.0.1:61943/say',
  echoMaxChars: 180,           // 气泡装不下长篇，超了截断
  echoDelayMs: 900,            // 一轮里可能有好几条 assistant 消息，等最后一条再出气泡
  echoVoice: false,            // true = 气泡同时走 TTS（3~10 秒，会跟点触本地的语音撞车）
  echoVoiceMaxChars: 40,       // 只有这么短的回复才念出声：长句合成慢、还会念到一半就断
  minIntervalMs: 1200,         // 同一部位在这个间隔内只投一次
  maxPerMinute: 24,            // 每分钟最多投递几条，防止连点刷屏
  quiet: false,
};

const ZONE_LABEL = {
  hair: '头发', head: '脑袋', neck: '脖子', chest: '胸口',
  waist: '腰', skirt: '裙摆', leg: '腿', foot: '脚', body: '身子',
};

function pickSession(items, petSid) {
  for (const it of items || []) {
    if (!it) continue;
    if (it.subagent || it.parentSessionId || it.origin === 'subagent' || it.delegationDepth > 0) continue;
    const id = it.id || it.sessionId || (it.meta && it.meta.id);
    if (id && id !== petSid) return id;
  }
  return null;
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  log(`apply called (port=${cfg.port}, mode=${cfg.mode}, hasSessionController=${!!ctx.sessionController}, hasSessions=${!!ctx.sessions})`);
  const statePath = cfg.statePath || (process.env.DSH_HOME ? join(process.env.DSH_HOME, 'pet-bridge.json') : '');
  let bound = cfg.sessionId || '', lastMain = '';
  let petSid = cfg.petSessionId || '';
  let petReady = false;        // 本进程里已经确认这个会话能投（create 幂等，但别每次点都问一遍）
  let petPresetReal = '';      // create() 真正用的预设：和配置不一致 = 这个进程里没有那个预设
  let petCreating = null, generation = 0;
  function checkGeneration(ticket) {
    if (disposed || ticket !== generation) throw Object.assign(new Error('pet session reset'), { stale: true });
  }
  const lastByZone = new Map();
  let windowStart = Date.now();
  let windowCount = 0;
  const recent = [];

  if (statePath) {
    try {
      const st = JSON.parse(readFileSync(statePath, 'utf8'));
      if (!bound && st.pinned === true) bound = st.sessionId || '';
      lastMain = st.pinned === true ? '' : (st.sessionId || '');
      if (!petSid && st.petSessionId) petSid = st.petSessionId;
    } catch {}
  }
  function persist() {
    if (!statePath) return;
    try { writeFileSync(statePath, JSON.stringify({ sessionId: bound || lastMain, pinned: !!bound, petSessionId: petSid, at: new Date().toISOString() }, null, 1)); } catch {}
  }

  // ---- 主会话（mode=main 才用）----
  async function currentSession() {
    if (bound) return bound;
    let listed = null;
    try {
      const res = await ctx.sessionController.list({});
      listed = pickSession(res && res.items, petSid);
    } catch (e) {
      ctx.logger?.warn?.('pet-bridge: list failed');
    }
    if (listed && listed !== lastMain) { lastMain = listed; persist(); }
    return lastMain === petSid ? null : lastMain;
  }

  // ---- 专用桌宠会话（mode=pet）----
  // create() 的语义是「建一个或幂等收养一个」：同一个 id 重复调用就是找回原会话，
  // 所以这里可以放心地在每次启动后第一次点触时再建，不用记「建过没有」。
  //
  // 但归档过的会话也被「收养」得回来：create() 不报错，followup 也照样 accept，
  // 而那个会话根本不会再跑一轮 → 桌宠一声不响。所以用之前必须先确认它没被归档。
  function archivedIds() {
    try {
      const ids = ctx.workspaceRegistry && ctx.workspaceRegistry.archivedSessionIds;
      if (Array.isArray(ids)) return ids;
    } catch {}
    try {
      const p = process.env.DSH_HOME ? join(process.env.DSH_HOME, 'storages', 'workspace.json') : '';
      if (!p) return null;
      const st = JSON.parse(readFileSync(p, 'utf8'));
      const ids = st && st.global && st.global.archivedSessionIds;
      return Array.isArray(ids) ? ids : null;
    } catch { return null; }
  }
  function isArchived(sid) {
    if (!sid) return false;
    const ids = archivedIds();
    return Array.isArray(ids) && ids.includes(sid);
  }

  async function ensurePetSession(forceNew = false, retried = false) {
    const ticket = generation;
    checkGeneration(ticket);
    if (petSid && isArchived(petSid)) {
      log('pet session is archived, minting a new one: ' + petSid);
      petSid = ''; petReady = false; persist();
    }
    if (petSid && petReady && !forceNew) return petSid;
    if (!petCreating) {
      const pending = (async () => {
        if (typeof ctx.sessionController.create !== 'function') throw new Error('sessionController.create 不可用');
        const wanted = forceNew || !petSid ? randomUUID() : petSid;
        const created = await ctx.sessionController.create({ sessionId: wanted, agentPreset: cfg.agentPreset || undefined });
        checkGeneration(ticket);
        const sid = (created && created.sessionId) || wanted;
        if (isArchived(sid)) throw new Error('adopted session is archived: ' + sid);
        petSid = sid; petReady = true; persist();
        // create 会照实返回它采用的预设；和配置不符 = 这个进程没加载那个预设（patch 要重启才生效）
        petPresetReal = (created && created.agentPreset) || cfg.agentPreset || '';
        log(`pet session ready: ${sid} preset=${petPresetReal || '-'}`);
        if (cfg.agentPreset && petPresetReal && petPresetReal !== cfg.agentPreset) {
          log(`警告：会话预设是 ${petPresetReal}，配置要的是 ${cfg.agentPreset}（这个预设没在这个进程里注册？）`);
        }
        // 会话列表里能一眼认出来；改名失败不影响投递
        try { await ctx.sessionController.rename({ sessionId: sid, title: cfg.petSessionTitle }); } catch (e) { log('rename failed: ' + e.message); }
        checkGeneration(ticket);
        return sid;
      })().finally(() => { if (petCreating === pending) petCreating = null; });
      petCreating = pending;
    }
    try {
      return await petCreating;
    } catch (e) {
      checkGeneration(ticket);
      // 旧 id 收养不上（被归档/删了）：换一个新 id 再试一次
      if (!retried && petSid) {
        log('pet session unusable, minting a new one: ' + e.message);
        petSid = ''; petReady = false; persist();
        return ensurePetSession(true, true);
      }
      petReady = false;
      throw e;
    }
  }

  // ---- 回流：会话里说的话 → 桌宠气泡 ----
  // 没有这一段，点触的结果只会躺在那个会话窗口里，主人在桌面上什么都看不到。
  // 做法：投完消息后等这一轮跑完（agent.whenIdle），再从会话里读**本轮新增的** assistant 消息。
  // 早先试过监听 ctx.on('session/event') 的 assistant/message，实测一条都没触发（日志里 4 次点触 0 次回流），
  // 所以不再依赖事件派发，直接读 session.deriveMessages()。
  let echoLastAt = 0, pendingEcho = null, echoing = false, lastEcho = null, disposed = false;
  const claimedReplies = new Set();
  const ECHO_WAIT_MS = 8000;
  const TURN_WAIT_MS = 35000;

  function bubbleText(blocks) {
    let t = (blocks || [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
    t = t
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')        // 贴纸 / 图片
      .replace(/```[\s\S]*?```/g, '')               // 代码块
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')            // 粗体
      .replace(/~~([^~]+)~~/g, '$1')                // 删除线
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')    // 斜体
      .replace(/^\s{0,3}[>#]+\s*/gm, '')            // 标题 / 引用记号
      .replace(/^\s*[-*+]\s+/gm, '')                // 列表记号
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')      // 链接只留文字
      .replace(/^\s*---+\s*$/gm, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return t;
  }

  // 一轮可能有好几条 assistant 消息（边说边调工具）：只用最后一条，
  // 前面的多是「我先看看」这类过程话，拼起来气泡会变成刷屏。
  // 表情/手势用 [emotion:shy] [gesture:hand_on_chest] 写在开头，这里摘出来并剥掉。
  const EMOTIONS = new Set(['happy', 'shy', 'excited', 'thinking', 'sleepy', 'proud', 'sad', 'annoyed', 'surprised', 'greeting', 'playful', 'neutral', 'flustered', 'confused', 'pout']);
  const GESTURES = new Set(['hand_on_chest', 'point', 'grass']);
  const CUE_RE = /\[\s*(emotion|gesture)\s*[:：]\s*([A-Za-z_]+)\s*\]/g;

  function takeCues(t) {
    const cues = { emotion: null, gesture: null };
    const clean = String(t).replace(CUE_RE, (_m, k, v) => {
      const key = String(k).toLowerCase();
      const val = String(v).toLowerCase();
      if (key === 'emotion' && EMOTIONS.has(val)) cues.emotion = val;
      if (key === 'gesture' && GESTURES.has(val)) cues.gesture = val;
      return '';
    });
    return { clean: clean.replace(/^[\s,，、。:：]+/, '').trim(), cues };
  }

  function replyTextOf(blocksList) {
    const texts = blocksList.map((bl) => bubbleText(bl)).filter(Boolean);
    if (!texts.length) return { text: '', emotion: null, gesture: null };
    const last = takeCues(texts[texts.length - 1]);
    let t = last.clean;
    if (!t) return { text: '', emotion: null, gesture: null };
    if (t.length > cfg.echoMaxChars) t = t.slice(0, Math.max(1, cfg.echoMaxChars - 1)).trimEnd() + '…';
    return { text: t, emotion: last.cues.emotion, gesture: last.cues.gesture };
  }

  // Cancel only the single unconfirmed echo, never another session's output.
  let sendingEcho = null;
  function revokeEcho() {
    const id=sendingEcho?.id;
    sendingEcho=null;
    if (!id) return;
    void fetch(cfg.petSayUrl,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({dshReplyId:id,revoke:true}),signal:AbortSignal.timeout(2000)})
      .then(res=>res.body?.cancel()).catch(()=>log('echo revocation unconfirmed'));
  }

  async function sayOnPet({ text, emotion, gesture, id, expiresAt }) {
    const ms = Math.min(24000, Math.max(3000, 1800 + text.length * 140));   // 口型时长跟着字数走
    const body = { text, ms, dshReplyId: id, expiresAt };
    if (emotion) body.emotion = emotion;
    if (gesture) body.gesture = gesture;
    const cap = Number(cfg.echoVoiceMaxChars) || 40;
    if (cfg.echoVoice && text.length <= cap) body.voice = true;
    const res = await fetch(cfg.petSayUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
    const receipt = await res.json().catch(() => null);
    if (receipt?.busy === true) return 'busy';
    if (!res.ok || receipt?.ok !== true) return 'failed';
    // Older shells acknowledge the request but cannot confirm the bubble.
    return receipt.delivery || 'accepted';
  }

  function messagesOf(session) {
    try {
      const msgs = typeof session.deriveMessages === 'function' ? session.deriveMessages() : [];
      return (msgs || []).filter(Boolean);
    } catch (e) {
      log('deriveMessages failed: ' + e.message);
      return [];
    }
  }

  function recordEcho(status) {
    lastEcho = { status, at: new Date().toISOString() };
    log('echo ' + status);
  }

  async function drainEcho() {
    if (echoing) return;
    echoing = true;
    try {
      while (pendingEcho && !disposed) {
        const reply = pendingEcho;
        pendingEcho = null;
        let outcome = 'expired';
        let deadline = reply.expiresAt;
        let accepted = false;
        const gap = (Number(cfg.echoDelayMs) || 0) - (Date.now() - echoLastAt);
        if (gap > 0) await sleep(Math.min(gap, ECHO_WAIT_MS));
        while (!disposed && reply.ticket === generation && reply.sid === petSid && Date.now() < deadline) {
          if (pendingEcho && !accepted) { outcome = 'superseded'; break; }
          sendingEcho=reply;
          try { outcome = await sayOnPet(reply); }
          catch { outcome = 'unreachable'; }
          if (disposed || reply.ticket !== generation || reply.sid !== petSid) break;
          if (outcome === 'queued' && !accepted) {
            accepted = true;
            deadline = reply.expiresAt + 1800; // 留一个确认窗口，桌宠本身仍按原时限过期。
          }
          if (!['queued', 'busy', 'unreachable'].includes(outcome)) break;
          if (!accepted && outcome === 'busy') lastEcho = { status: 'waiting', at: new Date().toISOString() };
          await sleep(accepted ? 700 : 350);
        }
        if (disposed || reply.ticket !== generation || reply.sid !== petSid) continue;
        if (sendingEcho===reply) sendingEcho=null;
        if (outcome === 'displayed' || outcome === 'accepted') echoLastAt = Date.now();
        if (outcome === 'busy') outcome = 'expired';
        else if (['queued','unreachable','unknown'].includes(outcome)) outcome = 'unconfirmed';
        if (!disposed) recordEcho(outcome);
      }
    } finally { echoing = false; }
  }

  function scheduleEcho(sid, agent, messageId, seenIds, ticket) {
    (async () => {
      const started = Date.now();
      while (!disposed && ticket === generation && sid === petSid && Date.now() - started < TURN_WAIT_MS) {
        if (agent.status === 'idle' || agent.status == null) {
          const messages = messagesOf(agent.session);
          const anchor = messages.findIndex(m => m.id === messageId && m.role === 'user');
          const nextUser = anchor < 0 ? -1 : messages.findIndex((m, i) => i > anchor && m.role === 'user');
          const turn = anchor >= 0 ? messages.slice(anchor + 1, nextUser < 0 ? undefined : nextUser)
            : messages.some(m => m.role === 'user') ? [] : messages;
          const fresh = turn.filter(m => m.role === 'assistant' && m.id && !seenIds.has(m.id));
          const last = fresh.filter(m => bubbleText(m.content)).at(-1);
          if (last) {
            const reply = replyTextOf([last.content]);
            const key = `${sid}:${last.id}`;
            if (!reply.text || claimedReplies.has(key)) return;
            if (claimedReplies.size >= 256) claimedReplies.delete(claimedReplies.values().next().value);
            claimedReplies.add(key);
            pendingEcho = { ...reply, sid, ticket, id: createHash("sha256").update(JSON.stringify([sid,last.id])).digest("hex"), expiresAt: Date.now() + ECHO_WAIT_MS };
            void drainEcho().catch(e => log('echo queue failed: ' + e.message));
            return;
          }
          if (nextUser >= 0 || Date.now() - started >= ECHO_WAIT_MS) break;
        }
        await sleep(120);
      }
      if (!disposed && ticket === generation && sid === petSid) recordEcho('no-reply');
    })().catch(e => log('echo pipeline failed: ' + e.message));
  }

  if (cfg.echoToPet) log('echo to pet enabled -> ' + cfg.petSayUrl);

  // ---- 投递 ----
  // 桌面会话的口径（2026-11-02 主人要的）：话要短、别排版，顺带把表情/手势交给她自己挑。
  // 2026-11-03 主人把字数从 20~40 压到 5~20：要念出来，长句合成太慢。
  const PET_HINT = '\n（这是在桌面上说话：一句就够，5～20 字，越短越好，别用列表 / 标题 / 代码块。'
    + '想让她带着脸说话，就在最前面写 [emotion:shy]；想加手势再写 [gesture:hand_on_chest]。'
    + '表情可用：' + [...EMOTIONS].join(' / ') + '；手势可用：' + [...GESTURES].join(' / ') + '。'
    + '这两个标记会被摘掉，不会出现在气泡里。）';

  async function deliverTo(sid, text, echo, ticket) {
    if (!sid) throw new Error('no session to wake');
    const resolved = await ctx.sessionController.resolveAgent(sid);
    checkGeneration(ticket);
    if (!resolved || resolved.error) throw new Error('resolveAgent: ' + JSON.stringify((resolved && resolved.error) || null));
    const agent = resolved.agent;
    if (!agent || typeof agent.followup !== 'function') throw new Error('agent has no followup');
    // 先把「发之前已有的回复」记下来，等这轮跑完只有新增的才算本轮的回应
    const seen = echo && cfg.echoToPet ? new Set(messagesOf(agent.session).filter(m => m.role === 'assistant').map(m => m.id)) : null;
    const message = {
      role: 'user',
      id: randomUUID(),
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    };
    try { await agent.followup(message); }
    catch { throw Object.assign(new Error('followup delivery unknown'),{uncertain:true}); }
    if (seen && generation === ticket && !disposed) scheduleEcho(sid, agent, message.id, seen, ticket);
    let flushed = false;
    try { flushed = await ctx.sessions.flush(agent.session); }
    catch (e) { log('flush failed after enqueue: ' + e.message); }
    return { sessionId: sid, flushed: !!flushed };
  }

  async function deliver(text) {
    const ticket = generation;
    if (cfg.mode === 'pet') {
      try {
        const sid = await ensurePetSession();
        checkGeneration(ticket);
        return { ...(await deliverTo(sid, text + PET_HINT, true, ticket)), target: 'pet' };   // 只有投桌宠会话才回气泡
      } catch (e) {
        checkGeneration(ticket);
        petReady = false;   // 下一次点触重新建
        if (e.uncertain || !cfg.fallbackToMain) throw e;
        log('pet session unavailable, falling back to main: ' + e.message);
      }
    }
    const sid = await currentSession();
    checkGeneration(ticket);
    return { ...(await deliverTo(sid, text, false, ticket)), target: 'main' };
  }

  function describe(ev) {
    const label = ZONE_LABEL[ev.zone] || ZONE_LABEL.body;
    return `（桌宠｜主人刚刚碰了你的${label}）`;
  }

  function shouldWake(ev) {
    const now = Date.now();
    if (now - windowStart > 60000) { windowStart = now; windowCount = 0; }
    if (now - (lastByZone.get(ev.zone) ?? -Infinity) < cfg.minIntervalMs) return 'merged';
    if (windowCount >= cfg.maxPerMinute) return 'rate-limited';
    lastByZone.set(ev.zone, now);
    windowCount++;
    return 'ok';
  }

  function send(res, code, obj) {
    try {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    } catch {}
  }

  const server = createServer((req, res) => {
    if (!localRequest(req)) return send(res, 403, {ok:false, error:'Local requests only'});
    const url = new URL('http://x' + (req.url || '/'));
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, {
        ok: true, port: cfg.port, mode: cfg.mode,
        sessionId: bound || lastMain, petSessionId: petSid, petSessionTitle: cfg.petSessionTitle,
        petPreset: petPresetReal || cfg.agentPreset || '',
        petPresetWanted: cfg.agentPreset || '',
        petArchived: isArchived(petSid),
        echo: { on: !!cfg.echoToPet, url: cfg.petSayUrl, voice: !!cfg.echoVoice, maxChars: cfg.echoMaxChars, last: lastEcho },
        recent: recent.slice(-10),
      });
    }
    if (req.method === 'GET' && url.pathname === '/recent') {
      return send(res, 200, { ok: true, items: recent.slice(-30) });
    }
    if (req.method !== 'POST') return send(res, 404, { ok: false, error: 'not found' });

    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return send(res, 400, { ok: false, error: 'bad json' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, error: 'object required' });

      // 手动钉主会话（mode=main 时有用）
      if (url.pathname === '/bind') {
        const id = String(body.sessionId || '').trim();
        if (!id) return send(res, 400, { ok: false, error: 'sessionId required' });
        bound = id; persist();
        return send(res, 200, { ok: true, sessionId: bound });
      }
      // 桌宠会话被聊脏了 / 想换新的：下一次点触重建一个
      if (url.pathname === '/reset-pet-session') {
        generation++;
        revokeEcho();
        petCreating = null; petPresetReal = ''; lastEcho = null; echoLastAt = 0;
        petSid = ''; petReady = false; pendingEcho = null; persist();
        return send(res, 200, { ok: true, petSessionId: '', note: 'next touch creates a new pet session' });
      }
      if (cfg.quiet) return send(res, 200, { ok: true, skipped: 'quiet' });

      const isEvent = url.pathname === '/event';
      if (isEvent) body.zone = Object.hasOwn(ZONE_LABEL, body.zone) ? body.zone : 'body';
      const text = isEvent ? describe(body) : String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, error: 'empty' });

      if (isEvent) {
        const verdict = shouldWake(body);
        recent.push({ at: new Date().toISOString(), zone: body.zone || '', verdict });
        if (recent.length > 60) recent.shift();
        if (verdict !== 'ok') return send(res, 200, { ok: true, skipped: verdict, zone: body.zone || '' });
      }
      try {
        const r = await deliver(text);
        log(`delivered zone=${body.zone || '-'} target=${r.target} session=${r.sessionId} flushed=${r.flushed}`);
        return send(res, 200, { ok: true, ...r, text });
      } catch (e) {
        if (e.stale) return send(res, 200, { ok:true, skipped:'session-reset' });
        log('deliver failed: ' + e.message);
        ctx.logger?.warn?.('pet-bridge: deliver failed');
        return send(res, 500, { ok: false, error: e.message });
      }
    });
  });

  server.on('error', (e) => { log('server error: ' + e.message); ctx.logger?.warn?.('pet-bridge: server error'); });
  server.listen(cfg.port, '127.0.0.1', () => log(`listening on 127.0.0.1:${cfg.port} (mode=${cfg.mode})`));
  ctx.logger?.info?.('pet-bridge listening');
  ctx.on('dispose', () => { generation++; disposed = true; pendingEcho = null; try { server.close(); } catch {} });
}

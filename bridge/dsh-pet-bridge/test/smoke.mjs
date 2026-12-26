// 桥的冒烟测试：不开 DSH，用假 ctx 跑真代码，验证「点触进专用会话、主会话零打扰」。
// 跑法：node test/smoke.mjs   （临时文件落在 test/.tmp，跑完自动清）
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { apply } from '../lib/index.js';

const testDir = realpathSync(import.meta.dirname);
const TMP = mkdtempSync(join(testDir, '.tmp-'));
process.env.WHALE_PET_BRIDGE_LOG = join(TMP, 'bridge.log');

let fail = 0;
const ok = (label, got, want) => {
  const pass = JSON.stringify(got) === JSON.stringify(want);
  if (!pass) fail++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `：得到 ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}`}`);
};

function makeCtx({ createFails = false, createDelay = 0, reply = null, replyId = null, archived = [] } = {}) {
  const calls = { create: [], rename: [], followup: [], flush: [], list: 0 };
  const handlers = {};
  const transcripts = new Map();   // sid -> Message[]
  let seq = 0;
  const sessions = { flush: async (s) => { calls.flush.push(s.id); return true; } };
  const sessionController = {
    list: async () => { calls.list++; return { items: [{ id: 'main-session-1' }] }; },
    create: async (req) => {
      calls.create.push(req);
      if (createDelay) await new Promise(resolve => setTimeout(resolve, createDelay));
      if (createFails) throw new Error('boom');
      return { sessionId: req.sessionId, agentPreset: req.agentPreset };
    },
    rename: async (req) => { calls.rename.push(req); return { sessionId: req.sessionId, title: req.title }; },
    resolveAgent: async (sid) => {
      if (!transcripts.has(sid)) transcripts.set(sid, []);
      const agent = {
        session: { id: sid, deriveMessages: () => transcripts.get(sid) },
        status: 'idle',
        waiters: [],
        followup: (m) => {
          calls.followup.push({ sid, text: m.content[0].text });
          agent.status = 'running';
          const replies = typeof reply === 'function' ? reply(m) : reply;
          setTimeout(() => {
            const list = Array.isArray(replies) ? replies : (replies ? [replies] : []);
            for (const t of list) {
              const id = replyId || 'a' + (++seq);
              if (!transcripts.get(sid).some(m => m.id === id)) transcripts.get(sid).push({ id, role: 'assistant', content: [{ type: 'text', text: t }] });
            }
            agent.status = 'idle';
            agent.waiters.splice(0).forEach((r) => r());
          }, 15);
        },
        whenIdle: () => new Promise((res) => { if (agent.status === 'idle') return res(); agent.waiters.push(res); }),
      };
      return { agent };
    },
  };
  const ctx = {
    sessions, sessionController,
    workspaceRegistry: { archivedSessionIds: archived },
    logger: { info() {}, warn() {} },
    on: (ev, fn) => { (handlers[ev] ||= []).push(fn); },
    emit: (ev, ...args) => (handlers[ev] || []).forEach((fn) => fn.apply(ctx, args)),
  };
  ctx.dispose = () => ctx.emit('dispose');
  return { ctx, calls, handlers };
}

async function boot(cfg, ctxOpts) {
  mkdirSync(TMP, { recursive: true });
  const { ctx, calls } = makeCtx(ctxOpts);
  const statePath = cfg.statePath || join(TMP, `state-${cfg.port}.json`);
  apply(ctx, { ...cfg, statePath });
  // 等 listen 起来
  for (let i = 0; i < 40; i++) {
    try { await fetch(`http://127.0.0.1:${cfg.port}/health`); return { ctx, calls, statePath }; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  throw new Error('server never came up');
}

const post = async (port, path, body) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};

// ── 场景 1：默认 pet 模式 ──────────────────────────────
{
  const { ctx, calls, statePath } = await boot({ port: 62001, mode: 'pet', agentPreset: 'bigfish', minIntervalMs: 0 });
  ok('第 1 次点触前：create 没被调用', calls.create.length, 0);
  const r1 = await post(62001, '/event', { zone: 'chest', nx: 0.5, ny: 0.26 });
  ok('第 1 次点触：target=pet', r1.json.target, 'pet');
  ok('第 1 次点触：只建了 1 个会话', calls.create.length, 1);
  ok('第 1 次点触：建会话带 bigfish 预设', calls.create[0].agentPreset, 'bigfish');
  ok('第 1 次点触：会话改名「桌宠互动」', calls.rename[0].title, '桌宠互动');
  ok('第 1 次点触：消息落在新建的会话里', calls.followup[0].sid === calls.create[0].sessionId, true);
  ok('第 1 次点触：消息正文是分区描述', /桌宠｜主人刚刚碰了你的胸口/.test(calls.followup[0].text), true);
  ok('第 1 次点触：附带「一句、5~20 字」的口径', /5～20 字/.test(calls.followup[0].text), true);
  ok('第 1 次点触：告诉她可以自己挑表情', /\[emotion:/.test(calls.followup[0].text), true);

  const r2 = await post(62001, '/event', { zone: 'head' });
  ok('第 2 次点触：不再重复建会话', calls.create.length, 1);
  ok('第 2 次点触：仍投同一个会话', calls.followup[1].sid, calls.followup[0].sid);

  ok('主会话从未被 list 过（也就没投过它）', calls.list, 0);
  ok('主会话 main-session-1 一条消息都没收到', calls.followup.some((f) => f.sid === 'main-session-1'), false);
  ok('flush 每次都调了', calls.flush.length, 2);
  const st = JSON.parse(readFileSync(statePath, 'utf8'));
  ok('会话 id 落盘复用', st.petSessionId, calls.create[0].sessionId);
  ctx.dispose();
}

// ── 场景 2：重启后沿用旧 id ──────────────────────────────
{
  const key = 'state-restart.json';
  const p1 = 62003, p2 = 62004;
  const first = await boot({ port: p1, mode: 'pet', minIntervalMs: 0 });
  await post(p1, '/event', { zone: 'leg' });
  const savedId = first.calls.create[0].sessionId;
  const st = first.statePath;
  first.ctx.dispose();
  // 把状态文件挪成下一次要用的
  const fs = await import('node:fs');
  fs.copyFileSync(st, join(TMP, key));
  const second = await boot({ port: p2, mode: 'pet', minIntervalMs: 0, statePath: join(TMP, key) });
  await post(p2, '/event', { zone: 'waist' });
  ok('重启后仍投落盘的那个会话', second.calls.followup[0].sid, savedId);
  ok('重启后 create 也是幂等收养同一个 id', second.calls.create[0].sessionId, savedId);
  second.ctx.dispose();
}

// ── 场景 2b：旧会话被归档 → 自动换一个新的 ──────────────
{
  const archived = [];
  const key = 'state-archived.json';
  const p1 = 62010, p2 = 62011;
  const first = await boot({ port: p1, mode: 'pet', minIntervalMs: 0 }, { archived });
  await post(p1, '/event', { zone: 'leg' });
  const oldId = first.calls.create[0].sessionId;
  const fs = await import('node:fs');
  fs.copyFileSync(first.statePath, join(TMP, key));
  first.ctx.dispose();
  archived.push(oldId);   // 主人把这个会话归档了
  const second = await boot({ port: p2, mode: 'pet', minIntervalMs: 0, statePath: join(TMP, key) }, { archived });
  const r = await post(p2, '/event', { zone: 'waist' });
  ok('归档后：仍然投给 pet', r.json.target, 'pet');
  ok('归档后：换了一个新 id', second.calls.create[0].sessionId !== oldId, true);
  ok('归档后：消息不进旧的归档会话', second.calls.followup[0].sid !== oldId, true);
  ok('归档后：新 id 落盘', JSON.parse(readFileSync(join(TMP, key), 'utf8')).petSessionId, second.calls.followup[0].sid);
  second.ctx.dispose();
}

// ── 场景 3：create 挂了 ──────────────────────────────
{
  const { ctx, calls } = await boot({ port: 62005, mode: 'pet', minIntervalMs: 0, fallbackToMain: false }, { createFails: true });
  const r = await post(62005, '/event', { zone: 'hair' });
  ok('建会话失败：返回 500', r.status, 500);
  ok('建会话失败：没有偷偷投主会话', calls.followup.some((f) => f.sid === 'main-session-1'), false);
  ctx.dispose();
}

// ── 场景 4：fallbackToMain=true 才退回主会话 ──────────────
{
  const { ctx, calls } = await boot({ port: 62006, mode: 'pet', minIntervalMs: 0, fallbackToMain: true }, { createFails: true });
  const r = await post(62006, '/event', { zone: 'hair' });
  ok('开了兜底：target=main', r.json.target, 'main');
  ok('开了兜底：确实投给了主会话', calls.followup[0].sid, 'main-session-1');
  ctx.dispose();
}

// ── 场景 5：旧行为 main 模式还在 ──────────────────────────
{
  const { ctx, calls } = await boot({ port: 62007, mode: 'main', minIntervalMs: 0 });
  const r = await post(62007, '/event', { zone: 'foot' });
  ok('main 模式：target=main', r.json.target, 'main');
  ok('main 模式：会先 list 找活跃会话', calls.list > 0, true);
  ok('main 模式：不建新会话', calls.create.length, 0);
  ctx.dispose();
}

// ── 场景 6：/reset-pet-session 换新会话 ──────────────────
{
  const { ctx, calls } = await boot({ port: 62008, mode: 'pet', minIntervalMs: 0 });
  await post(62008, '/event', { zone: 'chest' });
  const oldId = calls.create[0].sessionId;
  await post(62008, '/reset-pet-session', {});
  await post(62008, '/event', { zone: 'chest' });
  ok('reset 之后会建一个新 id', calls.create[1].sessionId !== oldId, true);
  ok('reset 之后的消息投给新会话', calls.followup[1].sid, calls.create[1].sessionId);
  ctx.dispose();
}

// ── 场景 7：/health 能看模式 ──────────────────────────────
{
  const { ctx } = await boot({ port: 62009, mode: 'pet', minIntervalMs: 0 });
  const h = await (await fetch('http://127.0.0.1:62009/health')).json();
  ok('health 带 mode', h.mode, 'pet');
  const blocked = await fetch('http://127.0.0.1:62009/health', {headers:{origin:'https://example.invalid'}});
  ok('拒绝浏览器跨站请求', blocked.status, 403);
  ok('health 带 petSessionId 字段', 'petSessionId' in h, true);
  ok('health 带桌面预设名', h.petPresetWanted, 'bigfish-pet');
  ctx.dispose();
}

// ── 场景 7b：没配 agentPreset 时默认用桌宠专用预设 bigfish-pet ──
{
  const { ctx, calls } = await boot({ port: 62017, mode: 'pet', minIntervalMs: 0 });
  await post(62017, '/event', { zone: 'head' });
  ok('默认预设：create 带 bigfish-pet', calls.create[0].agentPreset, 'bigfish-pet');
  const h = await (await fetch('http://127.0.0.1:62017/health')).json();
  ok('默认预设：health 回显实际预设', h.petPreset, 'bigfish-pet');
  ctx.dispose();
}

// ── 场景 8：会话里说的话回流成桌宠气泡 ─────────────────
{
  // 假桌宠：收 /say
  const says = [];
  const petServer = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.url === '/say') says.push(JSON.parse(raw || '{}'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => petServer.listen(62100, '127.0.0.1', r));

  const cfg8 = {
    port: 62010, mode: 'pet', minIntervalMs: 0, echoToPet: true, echoDelayMs: 0,
    echoMaxChars: 60, petSayUrl: 'http://127.0.0.1:62100/say',
  };

  // 8a：一句话 / 洗完 markdown / 口型时长
  {
    const { ctx, calls } = await boot(cfg8, { reply: '**嗯。**主人在摸[头](http://x)呢。' });
    await post(62010, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：气泡收到一句话', says.length, 1);
    ok('回流：洗掉 markdown 只留正文', says[0].text, '嗯。主人在摸头呢。');
    ok('回流：口型时长跟着字数走', says[0].ms > 3000, true);
    ok('回流：默认不重复合成语音', says[0].voice, undefined);
    ok('回流：同一轮不会重复出气泡', calls.followup.length, 1);
    ctx.dispose();
  }

  // 8b：一轮两条 assistant 消息，只出最后一条（不拼接中间稿）
  {
    says.length = 0;
    const { ctx } = await boot({ ...cfg8, port: 62011 }, { reply: ['先看看主人的手。', '嗯。摸头呢，主人。'] });
    await post(62011, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：多条消息只播最后一条成句的', says.length, 1);
    ok('回流：内容就是最后那句', says[0].text, '嗯。摸头呢，主人。');
    ctx.dispose();
  }

  // 8c：超长截断
  {
    says.length = 0;
    const { ctx } = await boot({ ...cfg8, port: 62012 }, { reply: '一'.repeat(200) });
    await post(62012, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：超长截断并加省略号', says[0].text.length <= 60 && says[0].text.endsWith('…'), true);
    ctx.dispose();
  }

  // 8d：贴纸/空文本不硬凑气泡
  {
    says.length = 0;
    const { ctx } = await boot({ ...cfg8, port: 62013 }, { reply: '![贴纸](http://x/a.gif)' });
    await post(62013, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：纯贴纸不产生空气泡', says.length, 0);
    ctx.dispose();
  }

  // 8e：mode=main 时不往桌宠塞（免得主会话的回复全跑到气泡上）
  {
    says.length = 0;
    const { ctx } = await boot({ ...cfg8, port: 62014, mode: 'main' }, { reply: '主会话的回话' });
    await post(62014, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：main 模式不回声到桌宠', says.length, 0);
    ctx.dispose();
  }

  // 8f：表情 / 手势标记摘出来交给桌宠，不进气泡（2026-11-02）
  {
    says.length = 0;
    const { ctx } = await boot({ ...cfg8, port: 62015 }, { reply: '[emotion:pout] [gesture:hand_on_chest] 主人这样一直戳，我会生气的。' });
    await post(62015, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：标记不进气泡', says[0].text, '主人这样一直戳，我会生气的。');
    ok('回流：表情标记变成 emotion', says[0].emotion, 'pout');
    ok('回流：手势标记变成 gesture', says[0].gesture, 'hand_on_chest');
    ctx.dispose();
  }

  // 8g：不认识的表情名不认，字也别丢
  {
    says.length = 0;
    const { ctx } = await boot({ ...cfg8, port: 62016 }, { reply: '[emotion:unknownface] 嗯。' });
    await post(62016, '/event', { zone: 'head' });
    await new Promise((r) => setTimeout(r, 350));
    ok('回流：未知表情不传', says[0].emotion, undefined);
    ok('回流：未知表情也不会吞掉正文', says[0].text, '嗯。');
    ctx.dispose();
  }

  petServer.close();
}

// A slow first delivery used to leave a window for concurrent duplicate taps.
{
  const { ctx, calls } = await boot({ port: 62018, echoToPet: false }, { createDelay: 150 });
  const first = post(62018, '/event', { zone: 'head' });
  while (!calls.create.length) await new Promise(resolve => setTimeout(resolve, 10));
  const second = await post(62018, '/event', { zone: 'head' });
  await first;
  ok('并发同部位：第二下在首条投递确认前就合并', second.json.skipped, 'merged');
  ok('并发同部位：只投递一次', calls.followup.length, 1);
  ctx.dispose();
}

{
  const requests = [];
  const pet = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    const delivery = requests.length === 1 ? 'busy' : requests.length === 2 ? 'queued' : 'displayed';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: delivery !== 'busy', busy: delivery === 'busy', delivery }));
  });
  await new Promise(resolve => pet.listen(0, '127.0.0.1', resolve));
  const { ctx, calls } = await boot({ port: 62019, echoDelayMs: 0, petSayUrl: `http://127.0.0.1:${pet.address().port}/say` },
    { createDelay: 150, reply: '同一条会话回复。', replyId: 'shared' });
  await Promise.all([post(62019, '/event', { zone: 'head' }), post(62019, '/event', { zone: 'hair' })]);
  const health = async () => (await (await fetch('http://127.0.0.1:62019/health')).json()).echo.last?.status;
  for (let i = 0; i < 80 && await health() !== 'displayed'; i++) await new Promise(resolve => setTimeout(resolve, 25));
  ok('两个输入共享一个 DSH 回复：两个事件仍可被接受', calls.followup.length, 2);
  ok('忙→排队→显示：重试只用一个回话 ID', new Set(requests.map(req => req.dshReplyId)).size, 1);
  ok('忙→排队→显示：直到确实显示才确认', [requests.length, await health()], [3, 'displayed']);
  ctx.dispose();
  pet.closeAllConnections();
  pet.close();
}

// Reset must invalidate outstanding creation, delivery and acknowledgement independently.
{
  const port=62020;
  const {ctx,calls,statePath}=await boot({port,mode:'pet',minIntervalMs:0,fallbackToMain:true,echoToPet:false},{createDelay:180});
  const first=post(port,'/event',{zone:'head'});
  for(let i=0;i<50 && !calls.create.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  await post(port,'/reset-pet-session',{});
  const second=post(port,'/event',{zone:'hair'});
  const [old,current]=await Promise.all([first,second]);
  ok('重置废弃慢创建，旧请求不回落主会话',[old.json.skipped,calls.list],['session-reset',0]);
  ok('只向新会话投递一次',calls.followup.map(item=>item.sid),[calls.create[1]?.sessionId]);
  ok('旧创建不会重新绑定',JSON.parse(readFileSync(statePath,'utf8')).petSessionId,current.json.sessionId);
  ctx.dispose();
}
{
  const port=62021;
  let accept,received,revoked,sent;
  const start=new Promise(resolve=>{received=resolve});
  const gate=new Promise(resolve=>{accept=resolve});
  const pet=createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const message=JSON.parse(Buffer.concat(chunks));
    if (message.revoke) { revoked=message.dshReplyId; res.end('{}'); return; }
    sent=message.dshReplyId;
    received();
    await gate;
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({ok:true,delivery:'displayed'}));
  });
  await new Promise(resolve=>pet.listen(0,'127.0.0.1',resolve));
  const {ctx}=await boot({port,mode:'pet',echoToPet:true,echoDelayMs:0,petSayUrl:'http://127.0.0.1:'+pet.address().port+'/say'},{reply:'过时的回复'});
  await post(port,'/event',{zone:'head'});
  const seen=await Promise.race([start.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),2500).unref())]);
  ok('旧回声请求确认在途',seen,true);
  await post(port,'/reset-pet-session',{});
  accept();
  await new Promise(resolve=>setTimeout(resolve,200));
  const health=await (await fetch('http://127.0.0.1:'+port+'/health')).json();
  ok('撤销只针对在途回声',revoked,sent);
  ok('迟到的展示回执不写回新会话',[health.petSessionId,health.echo.last],['',null]);
  ctx.dispose();pet.closeAllConnections();pet.close();
}

if (existsSync(TMP)) {
  const target = realpathSync(TMP);
  if (dirname(target) !== testDir || !basename(target).startsWith('.tmp-')) throw new Error('Unexpected temporary path');
  rmSync(target, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} 项失败` : '\n全过');
process.exit(fail ? 1 : 0);

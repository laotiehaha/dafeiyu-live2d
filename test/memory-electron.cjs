'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
module.exports = async ({ root, panel, stage, read, until, delay, capture, report, modelServer, state, send }) => {
  const qa = global.__qaMemory;
  await until(() => qa.store, 'memory open');
  const current=new Date();global.__qaMemoryOffset=+new Date(current.getFullYear(),current.getMonth(),current.getDate(),12)-Date.now();
  global.__qaMemoryEnvironment={idleSeconds:30,startedAt:Date.now()+global.__qaMemoryOffset-3600000,ready:true,locked:false};
  await read(panel, 'document.getElementById("pageMemory").click();void 0');
  await until(() => read(panel, '!document.getElementById("memoryEvents").disabled'), 'assist ready');
  if (process.env.PET_QA_MEMORY_CAPTURE === '1') {
    for (const width of [1080,640]) { panel.setSize(width,780); await delay(250); await capture(panel,path.join(root,'memory-'+width+'.png')); }
    report('PASS memory captures'); return;
  }
  assert(qa.store.migrationBackup && fs.existsSync(qa.store.migrationBackup));
  assert.equal(qa.store.facts().items[0].value, '我喜欢抹茶');
  report('PASS legacy migration: real app backs up old SQLite and retains facts and chat');
  const calls = []; let extracting = 0;
  modelServer.removeAllListeners('request');
  modelServer.on('request', async (req,res) => {
    const chunks=[];for await(const c of req)chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks)); calls.push(body);
    const system = body.messages[0].content;
    let result;
    if (system.includes('筛选最多四条')) {
      extracting++; const inputs = JSON.parse(body.messages.at(-1).content);
      assert(inputs.every(row => !Object.hasOwn(row,'answer')), 'no assistant statements in extraction');
      assert(system.includes('events数组')); assert.equal(body.max_tokens,1200); assert.equal(body.tools,undefined);
      const script=inputs.find(row=>row.text==='昨天我们一起改完了脚本');
      const plan=inputs.find(row=>row.text==='我明天准备做演示');
      const events=[];
      if(script)events.push({kind:'event',id:script.id,topic:'脚本',text:script.text});
      if(plan)events.push({kind:'plan',id:plan.id,topic:'演示',text:plan.text});
      if(script&&plan)events.push({kind:'summary',topic:'脚本',sources:[{id:script.id,quote:script.text},{id:plan.id,quote:plan.text}]});
      result={facts:[],events};
    } else if(system.includes('低频主动接话'))result={speak:false,text:'',emotion:'neutral',tone:'soft',intensity:'subtle'};
    else result={text:system.includes('"found":0')?'那天的事我没记下来，主人。':'嗯，主人，我听着呢。',emotion:'neutral',tone:'soft',intensity:'subtle'};
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}],
      usage: { prompt_tokens: 1200, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 200 } } }));
  });
  const memory = (action,value) => read(panel,`window.petManager.memory(${JSON.stringify(action)},${JSON.stringify(value)})`);
  const quiet = () => until(async () => !(await state()).active,'turn completed',20000);
  const say = async text => {await send(text);await quiet();};
  const reload = async () => {
    const loaded = new Promise(resolve => panel.webContents.once('did-finish-load', resolve)); panel.webContents.reload(); await loaded;
    await read(panel,'document.getElementById("pageMemory").click();void 0');
    await until(()=>read(panel,'!document.getElementById("memoryEvents").disabled'),'memory status after reload');
  };
  const setRecentTurns = async limit => {
    await read(panel, `(() => {
      const select = document.getElementById('memoryRecentTurns');
      select.value = ${JSON.stringify(String(limit))};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(async () => (await memory('assist')).recentTurns === limit, 'recent turn limit saved');
  };
  assert.equal(await read(panel, 'document.getElementById("memoryRecentTurns").value'), '6');
  await setRecentTurns(0);
  await say('今晚想随便聊聊');
  assert.deepEqual(calls.at(-1).messages.map(message => message.role), ['system', 'user']);
  assert.equal(qa.store.archive('我喜欢抹茶').items.length, 1);
  await setRecentTurns(1);
  await reload();
  assert.equal(await read(panel, 'document.getElementById("memoryRecentTurns").value'), '1');
  await say('今天过得不错');
  assert.deepEqual(calls.at(-1).messages.filter(message => message.role === 'user').map(message => message.content),
    ['今晚想随便聊聊', '今天过得不错']);
  await setRecentTurns(6);
  report('PASS recent-turn selector persists and limits the actual chat request');
  for(const text of ['昨天我们一起改完了脚本','我明天准备做演示','你晚点问我演示准备得怎么样'])await say(text);
  const before = calls.length;
  await read(panel,'document.getElementById("pageMemory").click();document.querySelector(".memory-assist").open=true;void 0');
  await until(()=>read(panel,'!document.getElementById("memoryExtract").disabled'),'extract enabled');
  await read(panel,'document.getElementById("memoryExtract").click();void 0');
  await until(()=>qa.store.assistStatus(2).last?.state==='done','one combined extraction');
  assert.equal(calls.length-before,1);assert.equal(extracting,1);assert.equal(qa.store.assistStatus(2).daily,1);
  await until(()=>read(panel,'!document.getElementById("memoryBatch").hidden && document.getElementById("memoryBatchDetail").textContent.includes("相处事件 · 返回")'),'R4-F batch report');
  const records=qa.store.events().items;
  const script=records.find(row=>row.kind==='event'), plan=records.find(row=>row.kind==='plan');
  assert(script&&plan&&records.some(row=>row.kind==='summary')&&records.some(row=>row.kind==='followup'));
  assert.equal(plan.state,'planned');assert.equal(qa.store.eventDetails(script.id).sources.length,1);
  report('PASS C4 combined extraction: one model call and one daily slot produce typed events/plan/summary; explicit followup has its own actual source');
  await say('昨天我做了什么');
  const known=calls.at(-1).messages[0].content;assert(known.includes('相处事件资料'));assert(known.includes('脚本'));assert(known.includes('"requested":"昨天"'));
  await say('2026-01-01我做了什么');
  assert(calls.at(-1).messages[0].content.includes('"found":0'));
  assert(!calls.at(-1).messages[0].content.includes('我喜欢抹茶'));
  assert((await read(stage,'window.qaPages')).some(text=>text.includes('没记下来')));
  report('PASS C3 real dialogue route: dated recall carries sources; an unknown date gets no preference fallback and renders the short reply');
  const beforeMove = calls.length;
  await say('演示改到后天');
  assert.equal(calls.length, beforeMove, 'a confirmed memory edit is local');
  assert.equal(qa.store.eventDetails(plan.id).version, 2);
  await say('上次那个');
  const followup = calls.at(-1).messages[0].content;
  assert(followup.includes('演示改到后天') && !followup.includes('我明天准备做演示'));
  const cited = qa.store.archive('上次那个').items[0];
  assert.equal(cited.has_event_references, 1);
  await read(panel,'document.querySelector(".memory-assist").open=false;document.getElementById("memoryArchiveTab").click();void 0');
  const archiveTurn = `[...document.querySelectorAll('#memoryArchiveList > li > details')].find(el=>el.querySelector('summary').textContent.includes('第 ${cited.id} 轮'))`;
  await until(()=>read(panel,`Boolean(${archiveTurn})`),'archive source turn');
  await read(panel,`{const row=${archiveTurn};row.open=true;row.querySelector('details').open=true}void 0`);
  await until(()=>read(panel,`(${archiveTurn}).textContent.includes('演示改到后天')`),'current source quote in archive');
  for (const width of [1080, 640]) {
    panel.setSize(width,780); await delay(200);
    await read(panel,`(${archiveTurn}).scrollIntoView({block:'center',behavior:'instant'});void 0`);
    await delay(120);
    await capture(panel,path.join(root,'memory-references-'+width+'.png'));
    assert(await read(panel,'document.getElementById("memoryArchivePane").scrollWidth<=document.getElementById("memoryArchivePane").clientWidth'));
  }
  await say('后来没去');
  assert.equal(qa.store.eventDetails(plan.id).state,'cancelled');assert.equal(qa.store.proactiveCandidates().length,0);
  assert.equal(qa.store.archiveReferences(cited.id).length,0);
  await read(panel,'window.petManager.proactive("save",{proactiveEnabled:true})');qa.proactive.refreshSources();
  assert.equal(qa.proactive.status().pending.length,0);
  report('PASS R2-09: a local move updates the active topic, archive shows the current quote, and a contextual cancellation removes stale recall and followups');
  await say('你晚点问我脚本写得怎么样');
  global.__qaMemoryOffset+=16*60000;
  const proactiveBefore=calls.length;await qa.proactive.tick();assert.equal(calls.length,proactiveBefore+1);
  const cue=JSON.parse(calls.at(-1).messages.at(-1).content);
  assert(cue.relatedEvents.some(event=>event.内容==='昨天我们一起改完了脚本'&&event.出处[0].轮次===qa.store.eventDetails(script.id).sources[0].turn_id));
  assert.equal(qa.proactive.status().last.status,'pass');
  report('PASS W11 grounded proactive context: a new explicit permission carries the actual related event and source date in one budgeted request');
  await read(panel,'document.querySelector(".memory-assist").open=false;document.getElementById("memoryEventsTab").click();void 0');
  await until(()=>read(panel,`Boolean(document.querySelector('[data-event-id="${script.id}"]'))`),'events list');
  await read(panel,`document.querySelector('[data-event-id="${script.id}"]').click();void 0`);
  await until(()=>read(panel,'!document.getElementById("memoryEventFields").hidden'),'event details');
  assert((await read(panel,'document.getElementById("memoryEventSources").textContent')).includes('昨天我们一起改完了脚本'));
  for (const width of [1080,640]) {
    panel.setSize(width,780); await delay(250);
    await read(panel,width===1080?'document.querySelector(".memory").scrollTop=0;void 0':'document.getElementById("memoryEventEditor").scrollIntoView({block:"start"});void 0');await delay(200);
    await capture(panel,path.join(root,'memory-events-'+width+'.png'));
    assert(await read(panel,'document.documentElement.scrollWidth<=innerWidth && document.getElementById("memoryEventsPane").scrollWidth<=document.getElementById("memoryEventsPane").clientWidth'),'no horizontal overflow');
  }
  await read(panel,'document.getElementById("memoryEventCancel").click();document.querySelector(".memory").scrollTop=0;void 0');await delay(200);
  await capture(panel,path.join(root,'memory-events-compact-list.png'));
  await read(panel,'document.getElementById("memoryEventKind").value="plan";document.getElementById("memoryEventSearch").requestSubmit();void 0');
  await until(()=>read(panel,'document.getElementById("memoryEventList").querySelectorAll("button").length===1'),'type filter');
  assert((await read(panel,'document.getElementById("memoryEventList").textContent')).includes('演示'));
  await read(panel,'document.getElementById("memoryEventKind").value="";document.getElementById("memoryEventSearch").requestSubmit();void 0');
  await until(()=>read(panel,`Boolean(document.querySelector('[data-event-id="${script.id}"]'))`),'filter cleared');
  await read(panel,`document.querySelector('[data-event-id="${script.id}"]').click();void 0`);
  await until(()=>read(panel,'!document.getElementById("memoryEventFields").hidden'),'details reopened');
  await read(panel,'document.getElementById("memoryEventValue").value="脚本是今天改完的";document.getElementById("memoryEventValue").dispatchEvent(new Event("input",{bubbles:true}));void 0');
  qa.store.events(); await memory('assist');
  assert.equal(await read(panel,'document.getElementById("memoryEventValue").value'),'脚本是今天改完的','refresh preserves unsaved correction');
  const today=new Date().toLocaleDateString('sv-SE');
  await read(panel,`document.getElementById("memoryEventDate").value=${JSON.stringify(today)};document.getElementById("memoryEventDate").dispatchEvent(new Event("input",{bubbles:true}));document.getElementById("memoryEventEditor").requestSubmit();void 0`);
  await until(()=>qa.store.eventDetails(script.id).version===2,'correction saved');
  assert.equal(qa.store.events().items.filter(row=>row.kind==='summary').length,0,'derived summary withdrawn');
  assert.equal(qa.store.recall('今天做了什么').eventRefs[0].id,script.id);
  await reload();
  await read(panel,'document.getElementById("pageMemory").click();document.getElementById("memoryEventsTab").click();void 0');
  await until(()=>read(panel,`Boolean(document.querySelector('[data-event-id="${script.id}"]'))`),'saved event remains');
  await read(panel,`document.querySelector('[data-event-id="${script.id}"]').click();void 0`);
  await until(()=>read(panel,'document.getElementById("memoryEventValue").value==="脚本是今天改完的"'),'saved correction details');
  report('PASS C2/UI: source details, normal/compact layout, draft preservation, manual date correction, derived summary removal and reload');
  await read(panel,'window.confirm=()=>true;document.getElementById("memoryEventForget").click();void 0');
  await until(()=>!qa.store.events().items.some(row=>row.id===script.id),'forget applied');
  assert.equal(qa.store.recall('今天做了什么').eventRefs.length,0);
  const source=qa.store.eventDetails(plan.id).sources[0].turn_id;await memory('delete-turn',{id:source});
  assert(!qa.store.events().items.some(row=>row.id===plan.id));assert.equal(qa.proactive.status().pending.length,0);
  report('PASS C2 propagation: forgetting clears memory recall; deleting an archived source also removes derived plan and pending proactive context');
  await memory('daily-limit',{limit:1});const budgetCalls=calls.length;
  await memory('extract');assert.equal(calls.length,budgetCalls);
  await memory('daily-limit',{limit:2});await memory('extract');assert.equal(extracting,2);assert.equal(qa.store.assistStatus(2).daily,2);
  const allCalls=calls.length;await memory('extract');assert.equal(calls.length,allCalls);
  report('PASS daily limits: lowering to the used amount makes zero calls, increasing permits one shared batch, exhaustion stops further calls');
  await read(panel,'document.querySelector(".memory-assist").open=true;document.getElementById("memoryEvents").focus();void 0');
  panel.focus();panel.webContents.focus();await delay(200);
  panel.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});panel.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});
  await until(()=>qa.store.assistStatus(2).eventsOn===false,'keyboard event toggle');
  await reload();
  assert.equal(await read(panel,'document.getElementById("memoryEvents").checked'),false);
  assert.equal(qa.store.facts().items[0].value,'我喜欢抹茶');
  report('PASS fallback/keyboard: Space toggles event memory, setting persists without deleting the original fact or archive');
  const openProfile = () => read(panel, 'document.getElementById("memoryProfileTab").click();void 0');
  assert.deepEqual(await read(panel, `(() => {
    const tabs = [...document.querySelectorAll('#memoryTabs button')];
    return tabs.map(tab => {
      tab.click();
      const visible = tabs.filter(item => !document.getElementById(item.getAttribute('aria-controls')).hidden);
      const pressed = tabs.filter(item => item.getAttribute('aria-pressed') === 'true');
      return [tab.textContent, visible.length === 1 && visible[0] === tab && pressed.length === 1 && pressed[0] === tab];
    });
  })()`), [['长期记忆', true], ['相处事件', true], ['聊天存档', true], ['主人小档案', true]]);
  await openProfile();
  await until(() => read(panel, '!document.getElementById("memoryProfilePreview").hidden'), 'profile preview');
  assert.equal(await read(panel, 'document.getElementById("memoryProfileName").textContent'), '按当前人设称呼');
  await read(panel, `(() => {
    document.getElementById('memoryProfileEdit').click();
    const form = document.getElementById('memoryProfileForm');
    form.elements.namedItem('name').value = '阿蓝';
    form.elements.namedItem('preferences').value = '我忙的时候少追问，等我自己接着说。';
    document.getElementById('memoryArchiveTab').click();
    document.getElementById('memoryProfileTab').click();
    form.requestSubmit();
  })()`);
  await until(() => read(panel, 'document.getElementById("memoryProfileName").textContent === "阿蓝"'), 'saved profile preview');
  await reload();
  await openProfile();
  await until(() => read(panel, 'document.getElementById("memoryProfileName").textContent === "阿蓝"'), 'profile persists after reload');
  for (const width of [1080, 640]) {
    panel.setSize(width, 780);
    await delay(180);
    if (width === 640) await read(panel, 'document.getElementById("memoryProfileEdit").click();void 0');
    assert(await read(panel, `(() => {
      const section = document.getElementById('memoryProfile');
      return section.scrollWidth <= section.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    })()`));
    await capture(panel, path.join(root, 'memory-profile-' + width + '.png'));
  }
  await read(panel, 'document.getElementById("memoryProfileCancel").click();void 0');
  await memory('events-toggle', { enabled: true });
  const long = '字'.repeat(900) + '。第二步只测试连接。';
  qa.store.record('帮我比较桌宠的启动方式。', long);
  const beforeHandoff = calls.length;
  await say('接着聊刚才那个问题');
  const handoffRequest = calls.at(-1);
  assert.equal(calls.length, beforeHandoff + 1);
  assert.equal((await memory('assist')).recentUsage.truncated,true);
  await until(()=>read(panel,'document.getElementById("memoryRecentUsage").textContent.includes("1200")'),'context budget explanation');
  assert.deepEqual(handoffRequest.messages.map(message => message.role), ['system', 'user']);
  assert.match(handoffRequest.messages[0].content, /已确认的相处偏好[\s\S]*阿蓝[\s\S]*我忙的时候少追问/);
  assert.match(handoffRequest.messages[0].content, /较早片段[\s\S]*启动方式[\s\S]*第二步只测试连接/);
  assert.doesNotMatch(handoffRequest.messages[0].content, /本轮明确时间范围/);
  await say('换个话题，想喝口水');
  assert.doesNotMatch(calls.at(-1).messages[0].content, /较早片段|第二步只测试连接/);
  report('PASS profile preview, save and reload at both widths; an oversized turn supplies bounded continuity to the real chat request without an extra model call');

  const habitRequests = calls.length;
  await say('我今天有点累');
  assert.match(calls.at(-1).messages[0].content, /本轮相处方式[\s\S]*放轻一些/);
  await say('没什么，陪我坐坐');
  assert.match(calls.at(-1).messages[0].content, /近期相处方式[\s\S]*放轻一些/);
  assert.equal((await memory('profile')).habits.pending.length, 0);
  await say('以后你说简短一点');
  assert.equal((await memory('profile')).habits.pending.length, 0);
  await say('我更喜欢你回复短一点');
  assert.equal(calls.length, habitRequests + 4);
  const buttonFor = action => 'document.querySelector(\'[data-habit-action="' + action + '"]\')';
  await until(() => read(panel, '!!' + buttonFor('adopt')), 'repeated preference appears in profile');
  assert.match(await read(panel, 'document.getElementById("memoryHabitList").textContent'), /以后你说简短一点.*我更喜欢你回复短一点/);
  for (const width of [1080, 640]) {
    panel.setSize(width, 780);
    await read(panel, 'document.getElementById("memoryTitle").scrollIntoView();void 0');
    await delay(180);
    assert(await read(panel, `(() => {
      const list = document.getElementById('memoryHabitList');
      return list.scrollWidth <= list.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    })()`));
    await capture(panel, path.join(root, 'memory-habit-' + width + '.png'));
  }
  await read(panel, buttonFor('adopt') + '.click();void 0');
  await until(() => read(panel, '!!' + buttonFor('undo')), 'habit adopted');
  await reload();
  await openProfile();
  await until(() => read(panel, '!!' + buttonFor('undo')), 'adopted habit persists after reload');
  assert.match(await read(panel, 'document.getElementById("memoryHabitList").textContent'), /以后你说简短一点.*我更喜欢你回复短一点/);
  await say('我来啦');
  assert.match(calls.at(-1).messages[0].content, /已采用的相处习惯[\s\S]*闲聊优先说一两句/);
  await say('这次详细说一点');
  assert.match(calls.at(-1).messages[0].content, /本轮相处方式[\s\S]*有内容可展开时多说一点/);
  assert.doesNotMatch(calls.at(-1).messages[0].content, /闲聊优先说一两句/);
  await read(panel, buttonFor('undo') + '.click();void 0');
  await until(async () => !(await memory('profile')).habits.active.length, 'habit undone');
  await say('我又回来了');
  assert.doesNotMatch(calls.at(-1).messages[0].content, /闲聊优先说一两句|有内容可展开时多说一点/);
  assert.equal((await memory('profile')).habits.pending.length, 0);
  report('PASS companionship habits change the actual chat prompt without extra requests; evidence, adoption, one-turn override and undo work in the manager');
  await read(panel, 'document.getElementById("pageUsage").click();void 0');
  await until(() => read(panel, '!document.getElementById("usageBreakdown").hidden'), 'usage dashboard');
  const usage = () => read(panel, 'window.petManager.usage("summary", { days: 7 })');
  const initialUsage = await usage();
  assert(initialUsage.total.input >= 1200 && initialUsage.total.output >= 100);
  assert(initialUsage.sources.some(row => row.source === 'memory' && row.calls === extracting));
  assert.equal(await read(panel, 'document.getElementById("usageCurrency").value'), 'CNY');
  assert.equal(await read(panel, 'document.getElementById("usageTotalCost").textContent'), '—');
  await read(panel, `(() => {
    document.getElementById('usageRates').open = true;
    const form = document.getElementById('usageRateForm');
    form.elements.namedItem('input').value = 2;
    form.elements.namedItem('output').value = 8;
    form.elements.namedItem('cached').value = 0.04;
    form.requestSubmit();
  })()`);
  await until(() => read(panel, '/[¥￥]/u.test(document.getElementById("usageTotalCost").textContent)'), 'yuan cost calculated from configured prices');
  assert((await usage()).total.yuan > 0);
  await read(panel, 'document.querySelector(\'#usageGroups [data-group="turns"]\').click()');
  assert.match(await read(panel, 'document.getElementById("usageRows").textContent'), /主请求/u);
  const totals = await usage();
  assert.equal(totals.turns.reduce((sum,r)=>sum+r.calls,0),totals.total.calls);
  await read(panel, `(() => {
    document.getElementById('usageRates').open = false;
    document.querySelector('#usageGroups [data-group="sources"]').click();
  })()`);
  assert.match(await read(panel, 'document.getElementById("usageRows").textContent'), /记忆提炼/u);
  for (const width of [1080, 640]) {
    panel.setSize(width, 780);
    await delay(180);
    assert(await read(panel, `(() => {
      const page = document.getElementById('usagePage');
      const nav = document.querySelector('.page-nav');
      return page.scrollWidth <= page.clientWidth && nav.scrollWidth <= nav.clientWidth;
    })()`));
    await capture(panel, path.join(root, 'usage-' + width + '.png'));
  }
  await read(panel, `(() => {
    document.querySelector('#usageRange [data-days="30"]').click();
    document.querySelector('#usageGroups [data-group="daily"]').click();
    const currency = document.getElementById('usageCurrency');
    currency.value = 'USD';
    currency.dispatchEvent(new Event('change'));
  })()`);
  await until(() => read(panel, 'document.getElementById("usageRows").children.length === 30'), 'daily range changed');
  assert.match(await read(panel, 'document.getElementById("usageTotalCost").textContent'), /\$/u);
  report('PASS usage dashboard: actual reply and extraction counts, default CNY, custom pricing, daily and source breakdown, currency switch and both window widths');
  await setRecentTurns(6);
  await say('记住：饮料=冰美式');
  await say('我喜欢的饮料是什么');
  for (let i=1;i<=12;i++) await say('沿河散步第'+i+'圈');
  await say('忘掉饮料');
  const walks=qa.store.recent(6).messages.filter(m=>m.role==='user').map(m=>m.content);
  assert.deepEqual(walks,[7,8,9,10,11,12].map(i=>'沿河散步第'+i+'圈'));
  report('PASS R4-A forgetting a recalled drink keeps 6/6 unrelated walks through chat IPC');
  const options = () => read(panel, "window.petManager.performance('options')");
  const cadence = async value => {
    const saved = await read(panel, "window.petManager.performance('options-save',{chatCadence:" + value + "})");
    assert.equal(saved.chatCadence,value);
  };
  assert.equal((await options()).chatCadence, true);
  await cadence(false);
  const custom = '我是蓝蓝，说话慢一些。';
  await read(panel,'window.petManager.chat("save-persona",'+JSON.stringify(custom)+')');
  assert.equal((await options()).chatCadence,false);
  await cadence(true);
  await reload();
  await until(async () => (await options()).chatCadence && await read(panel, '!document.getElementById("chatPersona").disabled'), 'cadence after reload');
  assert.equal(await read(panel,'document.getElementById("chatPersona").value'),custom);
  for (const width of [640,1080]) {
    panel.setSize(width,780);
    await read(panel,'document.getElementById("pagePersona").click();void 0');
    await delay(150);
    assert(await read(panel, 'document.documentElement.scrollWidth<=innerWidth && document.getElementById("chatPersona").getBoundingClientRect().width>0'));
  }
  await say('今天加班了');
  const latest=()=>calls.at(-1).messages[0].content;
  assert(latest().includes(custom) && latest().includes('本轮接话'));
  await say('这次详细说一点');
  assert(latest().includes('完整讲清楚') && latest().includes('本轮相处方式'));
  await setRecentTurns(0);
  await say('陪我坐会儿');
  assert(latest().includes('不追问') && !latest().includes('前两轮连续'));
  assert.equal(calls.at(-1).messages.length,2);
  await cadence(false);
  await say('我来啦');
  assert(latest().includes(custom) && !latest().includes('本轮接话'));
  report('PASS R4-C cadence toggle, custom persona, current preference, zero history and rollback');
  const lifeStatus=()=>read(panel,"window.petManager.performance('life-status')");
  const toggleLife = async value => {
    const saved = await read(panel,"window.petManager.performance('options-save',{chatLife:" + value + "})");
    assert.equal(saved.chatLife,value);
  };
  assert.equal((await options()).chatLife, true);
  await toggleLife(false);
  assert.equal(await lifeStatus(),null);
  await toggleLife(true);
  await read(panel,"document.getElementById('pagePerformance').click();void 0");
  await say('大肥鱼你真棒');
  const feeling=await lifeStatus();
  assert.equal(feeling.left,3,JSON.stringify(feeling));
  await say('那然后呢');
  assert(latest().includes('小得意') && latest().includes(custom));
  assert.equal((await lifeStatus()).left,2);
  await reload();
  await read(panel,"document.getElementById('pagePerformance').click();void 0");
  await until(()=>read(panel,"document.getElementById('lifeStatus').textContent.includes('主人夸奖')"),'life source');
  for(const width of [640,1080]){
    panel.setSize(width,780);await delay(150);
    assert(await read(panel,"document.documentElement.scrollWidth<=innerWidth && document.getElementById('lifeReset').getBoundingClientRect().width>0"));
  }
  await read(panel,"document.getElementById('lifeReset').click();void 0");
  await until(async()=>!(await lifeStatus()).left,'life reset');
  await say('你真棒');
  await say('认真帮我解释一下报错');
  assert(!latest().includes('此刻状态') && !(await lifeStatus()).left);
  await toggleLife(false);
  assert.equal(await lifeStatus(),null);
  report('PASS R4-D praise, next prompt, reset, task priority, two widths and independent rollback');
  fs.writeFileSync(path.join(root,'memory-telemetry.json'),JSON.stringify({modelRequests:calls.length,extractionRequests:extracting,
    proactiveRequests:calls.filter(body=>body.messages[0].content.includes('低频主动接话')).length,
    dailyExtractionUsed:qa.store.assistStatus(2).daily,migrationBackupCreated:Boolean(qa.store.migrationBackup),liveCloudCalls:0,liveMicrophone:false},null,2));
};
module.exports.seed = root => {
  const db = new DatabaseSync(path.join(root,'data/memory.sqlite'));
  db.exec(`CREATE TABLE conversations(id INTEGER PRIMARY KEY,at TEXT NOT NULL);
    CREATE TABLE turns(id INTEGER PRIMARY KEY AUTOINCREMENT,conversation INTEGER NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL,sources TEXT,at TEXT NOT NULL,voice INTEGER NOT NULL,context_ok INTEGER NOT NULL);
    CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT UNIQUE NOT NULL,topic TEXT NOT NULL,value TEXT NOT NULL,tags TEXT NOT NULL,source TEXT NOT NULL,at TEXT NOT NULL);
    CREATE VIRTUAL TABLE fact_index USING fts5(topic,tags,content,tokenize='unicode61');
    INSERT INTO conversations VALUES(1,'2026-11-05T02:00:00Z');
    INSERT INTO turns VALUES(1,1,'我喜欢抹茶','知道啦，主人。',NULL,'2026-11-05T02:00:00Z',0,1);
    INSERT INTO facts VALUES(1,'口味','口味','我喜欢抹茶','','manual','2026-11-05T02:00:00Z');
    INSERT INTO fact_index(rowid,topic,tags,content) VALUES(1,'口味','','喜欢 抹茶');`);
  db.close();
};

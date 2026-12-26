'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {cadenceHint,expressionPattern}=require('../src/chat-expression-history');
const {reply,DEFAULT_PERSONA}=require('../src/chat');
const user=content=>({role:'user',content});
const assistant=content=>({role:'assistant',content});
const replies=[assistant('主人，先歇一下。\n\n要不要我来？'),assistant('主人，先喝口水。\n\n还想聊什么？')];
test('cadence compares delivered replies, skips unrelated sources and never quotes content',()=>{
  const hint=cadenceHint('今天过得一般',replies);
  for(const part of ['称呼','起头','分段','问句']) assert(hint.includes(part),part);
  assert(!hint.includes('喝口水'));
  assert(!cadenceHint('你好',[user('主人，先休息。'),...replies.slice(1)]).includes('连续'));
  assert(!cadenceHint('你好',[{...replies[0],origin:'screen-auto'},replies[1]]).includes('连续'));
  assert(expressionPattern('嗯，我在呢。').opening);
  assert(!cadenceHint('再说一遍',replies));
  assert(!cadenceHint('你好',replies,{repeat:false}).includes('连续'));
});
test('task, detail, current feedback and habits take precedence over social banter',()=>{
  assert.match(cadenceHint('今天很累，详细解释一下怎么解决报错',replies),/完整/);
  assert.match(cadenceHint('好累，怎么办',replies),/办法/);
  assert.match(cadenceHint('先别问啦',replies),/不追问/);
  assert.match(cadenceHint('陪我坐会儿',[user('先别问啦'),assistant('嗯。')]),/不追问/);
  assert.doesNotMatch(cadenceHint('你喜欢什么颜色',replies,{habits:{active:{followups:'more'}}}),/问句/);
  assert.doesNotMatch(cadenceHint('每句都叫我主人',replies),/省去称呼/);
  assert.doesNotMatch(cadenceHint('查一下曼联赛程，刚才夸你可爱',replies,{route:'lookup'}),/讨夸|撒娇/);
  assert.match(cadenceHint('你真可爱',replies),/夸/);
  assert.match(cadenceHint('好啦，别得意',replies),/收住/);
  assert.match(cadenceHint('换个话题吧',replies),/换话题/);
});
test('v2 cools down repeated motifs, respects explicit callbacks and accepts corrections',()=>{
  const recent=[assistant('我记在值班账上了。')];
  assert.match(cadenceHint('逗你的，第一块给你',recent),/歇一歇/u);
  assert.doesNotMatch(cadenceHint('值班账还记了什么',recent),/歇一歇/u);
  assert.doesNotMatch(cadenceHint('说点什么',recent,{repeat:false}),/歇一歇/u);
  assert.match(cadenceHint('等等，还差一段',recent),/更正/u);
  assert.match(cadenceHint('我做完了',recent),/不编造/u);
  assert.match(cadenceHint('查一下，周六只说时间',recent,{route:'lookup'}),/只给/u);
  assert.doesNotMatch(cadenceHint('不用说得详细，简短一点',recent,{habits:{active:{length:'detailed'}}}),/完整讲清楚|充分展开/u);
  for(const item of require('./round4-scenarios.cjs').listening) {
    assert.equal(item.inputs.length,4);
    for(const input of item.inputs) assert(cadenceHint(input,replies).length<=170);
  }
});

test('candidate can be switched off without replacing persona, memory, spoken text or tags',async()=>{
  const bodies=[];
  const send=cadence=>reply({vendor:'deepseek',webSearch:true},'mock',[...replies,user('你好')],async(url,options)=>{
    bodies.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({output_text:JSON.stringify({text:'主人，我在。',emotion:'happy',tone:'bright',intensity:'normal'})})};
  },['happy','neutral'],{cadence,persona:'我叫蓝蓝，每句话都叫主人。',preferences:'指定称呼',habits:{immediate:{tone:'soft'}}});
  for(const enabled of [false,true,false]) {
    const out=await send(enabled);
    assert.equal(out.text,'主人，我在。');
    assert.equal(out.emotion,'happy');
  }
  assert.equal(bodies.length,3);
  for (const [i,b] of bodies.entries()){
    assert.equal(b.instructions.includes('本轮接话'),i===1);
    assert(b.instructions.includes('我叫蓝蓝，每句话都叫主人。'));
    assert(!b.instructions.includes(DEFAULT_PERSONA));
    assert(!b.instructions.includes('省去称呼'));
    assert(b.instructions.includes('指定称呼') && b.instructions.includes('本轮相处方式'));
    assert(!b.tools);
  }
});

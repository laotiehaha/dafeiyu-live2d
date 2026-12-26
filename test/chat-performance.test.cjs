const { test } = require('node:test');
const assert = require('node:assert/strict');
const { addFreeActions, afterglowPlan, createPerformanceCoordinator } = require('../src/chat-performance');
const { speechBeats, beatsByPart, speechBeatActions, motionVocabulary } = require('../src/chat-choreography');
const { createHeadStroke, createTouchReactions } = require('../src/pet-touch');

test('head strokes need two real reversals; repeated touches stay quiet outside the reply cadence', () => {
  const stroke = createHeadStroke();
  assert.deepEqual([30, 33, 31, 42, 50, 40, 51].map((x, i) => stroke.sample(x, 30, i * 70)),
    [false, false, false, false, false, false, true]);
  assert.equal(stroke.sample(40, 56, 550), false);
  assert.equal(stroke.sample(55, 56, 1800), false);
  const react = createTouchReactions();
  assert.equal(react('head', 'stroke', 0, false).voice, false);
  const answer=react('head', 'stroke', 1000, false);
  assert.equal(answer.voice,true);
  assert(answer.accept(1000));
  assert.equal(react('head', 'stroke', 1500, false), null);
  assert.equal(react('head', 'stroke', 4000, true), null);
  assert.equal(react('head', 'stroke', 4050, false).voice, false);
  assert.notEqual(react('head', 'stroke', 5100, false)?.voice, true);
  const tap = createTouchReactions();
  assert(tap('head', 'tap', 0, false).accept(0));
  assert.notEqual(tap('head', 'tap', 900, false)?.voice, true);
  assert.equal(tap('skirt', 'tap', 6000, false, false).voice, false);
  assert.equal(tap('waist', 'tap', 7100, false).voice, true);
});

test('live vocabulary excludes deleted openings, unsupported tracks and gestures', () => {
  const motion = motionVocabulary(['AngleZ', 'ParamEyeBallX', 'ParamEyeBallY'], { shy: 'present', happy: 'deleted' },
    [{ id: 'present', plan: { actions: [{}] } }], ['shy', 'happy'], ['point', 'unsupported']);
  assert.deepEqual(motion.openings, ['shy']);
  assert.deepEqual(motion.gestures, ['point']);
  assert.deepEqual(motion.accents.map(entry => entry.kind), ['glance_aside', 'head_tilt']);
  const text = '我才没在等你。只是刚好往那边看。';
  const anchor = '只是刚好往那边看';
  assert.equal(speechBeats(text, [{ anchor, kind: 'small_nod' }], ['glance_aside'], 1).length, 0);
  assert.equal(speechBeats(text, [{ anchor, kind: 'glance_aside' }], ['glance_aside'], 1).length, 1);
});

test('a unique dialogue beat is attached once across pages and yields to a compiled owner', () => {
  const parts = ['我本来就很会啊。', '主人别一直看我嘛。', '你刚才说得对呀。你刚才说得对呀。'];
  const reply = parts.join('');
  const beats = speechBeats(reply, [
    { anchor: '你刚才说得对呀', kind: 'teasing' },
    { anchor: '主人别一直看我嘛', kind: 'shy' },
  ]);
  assert.deepEqual(beatsByPart(reply, parts, beats), [[], [{ kind: 'shy', progress: 0 }], []]);
  const additions = speechBeatActions(1800, null, [{ kind: 'shy', progress: 0.5 }]);
  const authored = { actions: [{ kind: 'expression', name: 'author' }] };
  const plan = addFreeActions(authored, { tracks: [{ id: 'ParamEyeBallY', start: 0.8, duration: 1 }] }, additions);
  assert.deepEqual(plan.actions, [...authored.actions, additions[1]], 'the free posture stays while the authored eye track wins');
});

test('compiled native/expression ownership blocks only colliding supplements', () => {
  const base = { actions: [{ kind: 'expression', name: 'author' }] };
  const frames = id => [{ time: 0.2, values: { [id]: 0 } }, { time: 0.8, values: { [id]: 1 } }];
  const candidates = [
    { kind: 'trajectory', at: 0, duration: 1, frames: frames('AngleZ') },
    { kind: 'trajectory', at: 0, duration: 1, frames: frames('ParamEyeBallX') },
    { kind: 'trajectory', at: 3, duration: 1, frames: frames('AngleZ') },
    { kind: 'expression', name: 'unknown', duration: 1 },
  ];
  const result = addFreeActions(base, { tracks: [{ id: 'AngleZ', start: 0, duration: 2.5 }] }, candidates);
  assert.deepEqual(result.actions, [base.actions[0], candidates[1], candidates[2]]);
  assert.equal(base.actions.length, 1, 'source plan is immutable');
});

test('supplements respect capacity and each other', () => {
  const base = { actions: Array.from({ length: 23 }, () => ({ kind: 'pose' })) };
  const supplements = [{ kind: 'nod', at: 1, duration: 1 }, { kind: 'nod', at: 1, duration: 1 }];
  assert.equal(addFreeActions(base, { tracks: [] }, supplements).actions.length, 24);
});

const moods = ['happy', 'excited', 'proud', 'shy', 'affectionate', 'playful', 'greeting', 'annoyed',
  'sleepy', 'surprised', 'sad', 'flustered', 'confused', 'thinking', 'pout', 'neutral'];
const framesFor = (plan, id) => plan.actions.find(action => action.frames?.[0].values[id] != null).frames;

const { takeNames, stockEmotion, createDirector, takeActions, bindingIds, saveBinding } = require('../src/chat-acting');

test('all moods have three distinct two-stage performances with paired eyelids and free speech opening', () => {
  assert.deepEqual(Object.keys(takeNames).sort(), [...moods].sort());
  for (const emotion of moods) {
    assert.equal(new Set(takeNames[emotion]).size, 3);
    const faces = new Set(), bodies = new Set();
    for (let index = 0; index < 3; index++) {
      for (const [tone, intensity, seconds] of [['soft','subtle',.6], ['natural','normal',4], ['bright','strong',16]]) {
        const actions = takeActions({ emotion, tone, intensity }, index, { seconds });
        const owned = new Set();
        for (const action of actions) {
          if (!action.frames) continue;
          const ids = Object.keys(action.frames[0].values);
          assert(ids.length > 0 && ids.length <= 12);
          for (const id of ids) {
            assert(!owned.has(id), 'one owner per channel ' + id);
            assert(!/key|Clothes|MouthOpen|JawOpen/.test(id));
            owned.add(id);
            assert.equal(action.frames.at(-1).values[id], /Eye[LR]Open/.test(id) ? 1 : 0);
          }
          let last = 0;
          for (const { time, values } of action.frames) {
            assert(time >= .15 && time <= action.duration - .15 && time - last >= .08 - 1e-8);
            assert.deepEqual(Object.keys(values), ids);
            for (const [id, value] of Object.entries(values)) {
              const limit = /^(Angle|Lean|Position)/.test(id) ? 30 : /Eye[LR]Open/.test(id) ? 1.5 : 1;
              assert(Number.isFinite(value) && Math.abs(value) <= limit);
            }
            last = time;
          }
        }
        const lids = framesFor({actions},'ParamEyeLOpen');
        assert(lids.some(f => f.values.ParamEyeLOpen < .05));
        for (const {values} of lids) assert.equal(values.ParamEyeLOpen,values.ParamEyeROpen);
        assert(actions.filter(a => a.kind==='gesture').length <= 1);
        assert(!actions.some(a => a.name==='流泪'));
        if (intensity !== 'strong') assert(!actions.some(a => a.kind==='expression' && a.name!=='脸红'));
        if (intensity === 'subtle') assert(!actions.some(a => a.kind==='gesture'));
        if (intensity === 'normal') {
          faces.add(JSON.stringify(lids.map(f=>f.values.ParamEyeLOpen)) + JSON.stringify(framesFor({actions},'ParamMouthForm')));
          bodies.add(JSON.stringify(framesFor({actions},'AngleY')));
        }
      }
    }
    assert.equal(faces.size,3,emotion+' has three different expressions');
    assert.equal(bodies.size,3,emotion+' has three different poses');
  }
});

test('the director commits once on acceptance, separates moods, and avoids dramatic takes when gentle', () => {
  const director = createDirector(), happy = {emotion:'happy',tone:'natural',intensity:'normal'};
  const sequence = [];
  for (let i=0;i<6;i++) {
    const choice = director.choose(happy);
    assert.deepEqual(director.choose(happy),choice,'rejected attempts do not consume a take');
    director.accepted('happy',choice);
    director.accepted('proud',director.choose({emotion:'proud'}));
    sequence.push(choice.index);
  }
  assert.equal(new Set(sequence.slice(0,3)).size,3);
  assert(sequence.every((index,i)=>index!==sequence[i-1]));
  for (const tone of ['soft','serious','firm','hesitant','drowsy']) {
    const turn = { ...happy, tone, intensity:'strong' };
    const choice = director.choose(turn);
    assert.notEqual(choice.index,2);
    assert(!takeActions(turn,choice.index).some(a=>a.kind==='expression' && a.name!=='脸红'));
    director.accepted(turn.emotion,choice);
  }
  const shift = createDirector();
  for (const [tone, expected] of [['bright',2],['soft',0],['bright',2]]) {
    const choice = shift.choose({ ...happy, tone });
    assert.equal(choice.index,expected,'a change in tone takes precedence over an older take');
    shift.accepted('happy',choice);
  }
  assert.equal(createDirector().choose({...happy,tone:'bright'}).index,2);
  assert.equal(createDirector().choose({...happy,tone:'soft'}).index,0);
  assert.equal(createDirector().choose({...happy,tone:'teasing'}).index,1);
  assert.equal(director.choose(happy,[],false).index,null);
});

test('tears follow dialogue permission, yawns fit pauses and emphasis channels stay available', () => {
  const sad = { emotion:'sad', tone:'tearful', intensity:'strong' };
  for (const allowTears of [true,false]) {
    assert.equal(takeActions({...sad,allowTears},2).some(a=>a.name==='流泪'),allowTears);
  }
  const yawn = pauses => takeActions({ emotion:'sleepy' },1,{voice:{pauses}}).find(a=>a.values?.JawOpen);
  assert.equal(yawn([]),undefined);
  assert.equal(yawn([{start:1,end:1.28}]),undefined);
  const actual=yawn([{start:1,end:1.9}]);
  assert(actual.at>=1 && actual.at+actual.duration<=1.9);
  const accents=speechBeatActions(4100,undefined,[{kind:'shy',progress:.5},{kind:'teasing',progress:.7}]);
  const free = new Set(accents.flatMap(a=>Object.keys(a.frames[0].values)));
  const main=takeActions({emotion:'playful'},1,{accents});
  assert(main.filter(a=>a.frames).every(a=>Object.keys(a.frames[0].values).every(id=>!free.has(id))));
  assert.throws(()=>takeActions({emotion:'__proto__'},1));
  assert.throws(()=>takeActions({emotion:'happy'},'constructor'));
});

test('multi-binding supports old IDs, preserves other moods and never rewrites custom scores', () => {
  const a='0123456789ab', b='fedcba987654';
  const original={happy:a, sad:b};
  const multi=saveBinding(original,{emotion:'happy',ids:[a,b]});
  assert.deepEqual(original,{happy:a,sad:b});
  assert.deepEqual(multi,{happy:[a,b],sad:b});
  assert.deepEqual(bindingIds(a),[a]);
  assert.deepEqual(bindingIds([a,b,b,'bogus']),[a,b]);
  assert.deepEqual(saveBinding(multi,{emotion:'happy',ids:[a]}),original);
  assert.deepEqual(saveBinding(multi,{emotion:'happy',id:''}),{sad:b});
  assert.deepEqual(saveBinding({}, {emotion:'happy',id:a}),{happy:a});
  for (const ids of [[a,a],['?'],9,Array.from({length:9},(_,i)=>String(i).padStart(12,'0'))]) {
    assert.throws(()=>saveBinding(original,{emotion:'happy',ids}));
  }
  assert.throws(()=>saveBinding(original,{emotion:'__proto__',ids:[b]}));
  const scores=[a,b].map(id=>({id,name:'情绪 · 开心 happy',plan:{title:'情绪 · 开心 (happy)',actions:[{kind:'pose',values:{AngleX:2}}]}}));
  assert.equal(stockEmotion(scores[0]),null,'a familiar name is not permission to change a preset');
  assert.deepEqual(motionVocabulary(['AngleZ'],multi,[scores[1]],['happy']).openings,['happy']);
  const director=createDirector();
  for (const id of [a,b,a,b]) {
    const choice=director.choose({emotion:'happy'},scores);
    assert.equal(choice.preset.id,id);
    assert.equal(choice.index,null);
    director.accepted('happy',choice);
  }
  assert.equal(director.choose({emotion:'happy'},scores,false).preset.id,a);
  assert.equal(director.choose({emotion:'happy'},[scores[1]]).preset.id,b);
});

const { matchOpening } = require('../src/take-afterglow');
const { installTakeHandoff } = require('../src/take-handoff-renderer');
const { TAKES, actingStrength } = require('../src/emotion-takes');

test('all 48 endings inherit the chosen second look, including index zero and quiet tones', () => {
  let count = 0;
  for (const emotion of moods) {
    const poses = new Set(), endings = new Set();
    for (const [index, take] of TAKES[emotion].entries()) {
      const turn = { emotion, tone:'soft', intensity:'subtle' };
      const tail = afterglowPlan(emotion, turn.tone, turn.intensity, index);
      assert(tail.title.endsWith(take.name));
      const { bridge, plan } = matchOpening({ actions:takeActions(turn, index, { seconds:2.6 }) }, tail);
      const v = bridge.values;
      const strength = actingStrength(turn);
      assert(Math.abs(v.ParamMouthForm - take.next.face.ParamMouthForm * strength * .72) < .0001);
      assert(Math.abs(v.ParamEyeLOpen - (1 + (take.next.open-1) * strength * .73)) < .0001);
      assert(Math.abs(v.AngleZ - take.to.AngleZ * strength * .56) < .0001);
      assert(!Object.keys(v).some(id=>/JawOpen|MouthOpen|key(?!7$)/.test(id)));
      for (const action of plan.actions.filter(a=>a.frames)) {
        for (const [id,value] of Object.entries(action.frames.at(-2).values)) {
          assert.equal(value, v[id] ?? 0, take.name+' '+id+' reaches the exact join pose');
        }
      }
      poses.add(JSON.stringify(v));
      endings.add(JSON.stringify(tail.actions.filter(a=>a.frames).map(a=>a.frames.at(-2).values)));
      count++;
    }
    assert.equal(poses.size,3,emotion);
    assert.equal(endings.size,3,emotion);
  }
  assert.equal(count,48);
  assert.equal(afterglowPlan('happy','firm','strong',0),null);
  assert.equal(afterglowPlan('sad','natural','normal',3),null);
  assert.equal(afterglowPlan('happy','natural','normal','constructor'),null);
});

test('neutral takes listen, lift out of the nod, or return gaze before straightening', () => {
  const ends = [0,1,2].map(i => afterglowPlan('neutral','natural','normal',i));
  const [listen, nod, side] = ends;
  const middle = (plan,id) => framesFor(plan,id)[1].values[id];
  assert(middle(listen,'LeanInput') < -4);
  assert(middle(listen,'AngleY') < -2);
  assert(framesFor(nod,'AngleY')[0].values.AngleY < -2 && middle(nod,'AngleY') > 2);
  assert(middle(nod,'ParamEyeBallY') > .18);
  assert(middle(side,'AngleZ') > 5 && middle(side,'ParamEyeBallX') > .25);
  assert(framesFor(side,'ParamEyeBallX')[2].time < framesFor(side,'AngleZ')[1].time);
  assert.equal(new Set(ends.map(plan=>framesFor(plan,'ParamEyeLOpen')[2].time)).size,3);
  for (const tone of ['soft','natural','firm','serious','tearful']) {
    for (const index of [undefined,0,1,2]) {
      for (const intensity of ['subtle','normal','strong']) {
        const tail = afterglowPlan('neutral',tone,intensity,index);
        assert(tail.actions.every(a=>a.kind==='trajectory' && a.duration <= (index == null ? 3.5 : 3.2)));
        assert(framesFor(tail,'ParamMouthForm').every(f=>Math.abs(f.values.ParamMouthForm)<=.2));
        assert(framesFor(tail,'AngleZ').some(f=>Math.abs(f.values.AngleZ)>.15) || index === 1);
        assert(framesFor(tail,'ParamEyeBallY').at(-1).time < framesFor(tail,'ParamEyeLOpen').at(-1).time);
      }
    }
  }
});

test('a neutral listening pose releases on new input without adding a mood to the next prompt', async () => {
  const contents = {isDestroyed:()=>false};
  const turn = {emotion:'neutral', controller:new AbortController(), contents};
  const stopped=[];
  let accepted;
  const ready = new Promise(r=>{ accepted=r; });
  const coordinator = createPerformanceCoordinator({
    play:async()=>({id:8,duration:3}), stop:async job=>stopped.push(job.id),
    read:async()=>{accepted();return 'playing';}, pollMs:1,
  });
  coordinator.begin(turn);
  turn.performanceCompleted=true;
  const playing=coordinator.finish(turn,afterglowPlan('neutral','natural','normal',0));
  await ready;
  assert(coordinator.controls(contents));
  assert.equal(coordinator.context(),null);
  coordinator.begin({controller:new AbortController(),contents});
  assert.equal((await playing).status,'interrupted');
  assert.deepEqual(stopped,[8]);
  assert(!coordinator.controls(contents));
});

test('a matched opening preserves speech beats, mouth and original score by reference', () => {
  const turn = { emotion:'shy', tone:'soft', intensity:'normal' };
  const tail = afterglowPlan(turn.emotion, turn.tone, turn.intensity, 1);
  const accents = speechBeatActions(4000, null, [{kind:'shy',progress:.87}]);
  const mouth = {kind:'trajectory',at:0,duration:4,frames:[{time:.25,values:{ParamMouthOpenY:.6}},{time:3.4,values:{ParamMouthOpenY:.2}}]};
  const actions = [...takeActions(turn,1,{accents,seconds:4}),mouth,...accents];
  const original = structuredClone(actions);
  const {plan,bridge} = matchOpening({actions},tail);
  assert.deepEqual(actions,original);
  for(const action of [...accents,mouth]) assert(plan.actions.includes(action));
  assert(!bridge.authored.includes('AngleZ'));
  assert(bridge.values.key7>0);
});

test('stage bridges default frames, speech segments and a blink without borrowing the next turn', () => {
  let render;
  const window = {};
  const engine = window.__stageEngine = { amplitude:1, current:new Map(), params:new Map(),
    pipeline:{add(name,order,fn) { assert.equal(order,55); assert(!render); render=fn; }} };
  installTakeHandoff(window);
  const turn = {emotion:'playful',tone:'teasing'};
  const {bridge} = matchOpening({actions:takeActions(turn,1,{seconds:4})},afterglowPlan(turn.emotion,turn.tone,'normal',1));
  const rest=new Map(Object.keys(bridge.values).map(id=>[id,/Eye[LR]Open/.test(id)?1:0]));
  for(const [id,value] of rest) engine.params.set(id,{default:value});
  const arm=()=>window.__petTakeHandoff({job:13,sequence:0,...bridge});
  const sample = (part,t,clock,values={},sequence=0,explicit=[]) => {
    engine.job=part ? { id:part==='opening'?13:14, compiled:{sourcePlan:{desktopTake:{sequence,part}}} } : null;
    Object.assign(engine,{elapsed:t,clock,lastStatus:part?'playing':'completed'});
    const target=new Map([...rest,...Object.entries(values)]);
    render({target,explicit:new Set(explicit),set:(id,x)=>target.set(id,x)});
    engine.current=target;
    return Object.fromEntries(target);
  };
  arm();
  assert.equal(sample('opening',1,1).ParamMouthForm,0);
  assert.equal(sample('opening',3.91,3.91).ParamMouthForm,bridge.values.ParamMouthForm);
  const gap=sample(null,0,4.8);
  assert(gap.ParamMouthForm>.4 && gap.AngleZ>5);
  const blink=sample('continuation',.4,5.4,{ParamEyeLOpen:0,ParamEyeROpen:0,AngleZ:3,ParamMouthOpenY:.78},0,['AngleZ','ParamMouthOpenY']);
  assert.equal(blink.ParamMouthOpenY,.78);
  assert.equal(blink.ParamEyeLOpen,0);
  assert.equal(blink.ParamEyeROpen,0);
  assert(blink.AngleZ>8);
  const joined=sample('tail',0,5.41);
  assert.equal(joined.ParamEyeLOpen,0);
  assert(joined.ParamMouthForm>.4);
  assert(sample('tail',.21,5.62).ParamEyeLOpen>.45);
  assert.equal(sample('tail',1.9,7.31).ParamMouthForm,0);
  arm(); sample('opening',4,8);
  assert.equal(sample('continuation',0,9,{},1).AngleZ,0);
  assert.equal(sample(null,0,10).AngleZ,0);
  arm(); sample('opening',4,12);
  window.__petTakeHandoff(null);
  assert.equal(sample('opening',4.5,12.5).AngleZ,0);
});

test('all afterglows have separate tracks, symmetric blinks and clean returns at each intensity', () => {
  for (const emotion of moods) for (const intensity of ['subtle', 'normal', 'strong']) {
    const choices = [undefined,0,1,2];
    for (const index of choices) checkPlan(emotion, afterglowPlan(emotion, 'natural', intensity, index));
  }
  function checkPlan(emotion, plan) {
    assert(plan);
    const owned = new Set();
    for (const action of plan.actions) {
      if (action.kind === 'expression') {
        assert.equal(action.name, '脸红', 'only a mild cheek blush is allowed');
        assert(action.strength < 0.7);
        continue;
      }
      assert.equal(action.kind, 'trajectory');
      const { frames, duration } = action;
      const ids = Object.keys(frames[0].values);
      assert(ids.length > 0 && ids.length <= 12);
      for (const id of ids) {
        assert(!/key|Clothes|MouthOpen|JawOpen/.test(id));
        assert(!owned.has(id), emotion + ' has competing tracks for ' + id);
        owned.add(id);
        assert.equal(frames.at(-1).values[id], /Eye[LR]Open/.test(id) ? 1 : 0);
      }
      let last = 0;
      for (const { time, values } of frames) {
        assert(time >= 0.15 && time <= duration - 0.15 && time - last >= 0.08 - 1e-8);
        assert.deepEqual(Object.keys(values), ids);
        assert(Object.values(values).every(Number.isFinite));
        last = time;
      }
    }
    const lids = framesFor(plan, 'ParamEyeLOpen');
    assert(lids.some(frame => frame.values.ParamEyeLOpen < 0.1), 'even a soft expression includes a full blink');
    for (const { values } of lids) {
      assert.equal(values.ParamEyeLOpen, values.ParamEyeROpen, emotion + ' keeps both eyes in sync');
      assert(values.ParamEyeLOpen >= 0 && values.ParamEyeLOpen <= 1.5);
    }
  }
  assert(afterglowPlan('sleepy', 'drowsy'));
  assert(!afterglowPlan('sad', 'tearful').actions.some(a => a.name === '流泪'));
  assert.equal(afterglowPlan('proud', 'serious'), null);
  assert.equal(afterglowPlan('__proto__'), null);
  assert.equal(afterglowPlan(undefined), null);
});

test('similar moods differ in visible facial cues and posture, rather than tiny smile offsets', () => {
  const peak = emotion => Object.assign({}, ...afterglowPlan(emotion).actions.filter(a => a.frames).map(a => a.frames.find(frame => frame.time === 0.75).values));
  const happy = peak('happy'), excited = peak('excited'), proud = peak('proud'), shy = peak('shy'), affectionate = peak('affectionate');
  assert(excited.ParamEyeLOpen - happy.ParamEyeLOpen > 0.45, 'excited is open-eyed; happy has smiling eyes');
  assert(proud.ParamBrowLY - proud.ParamBrowRY > 0.4, 'proud keeps a raised brow');
  assert(proud.AngleY > 8 && shy.AngleY < -6, 'proud lifts chin; shy looks down');
  assert(affectionate.ParamEyeBallY - shy.ParamEyeBallY > 0.6, 'affectionate looks up; shy averts gaze');
  assert(peak('pout').CheeckPuff >= 0.45);
  assert(peak('confused').AngleZ < -10);
  assert(peak('sleepy').ParamEyeLOpen < 0.4);
  assert(peak('sleepy').AngleY < 0 && peak('sad').AngleY < 0);
});

test('afterglows shift the gaze, relax the face and release each feature in order', () => {
  const shy = afterglowPlan('shy'), playful = afterglowPlan('playful');
  const gaze = framesFor(shy, 'ParamEyeBallY').map(frame => frame.values.ParamEyeBallY);
  assert(Math.min(...gaze) < -0.35 && gaze.indexOf(Math.max(...gaze)) > gaze.indexOf(Math.min(...gaze)) && Math.max(...gaze) > 0.25);
  const smile = framesFor(playful, 'ParamMouthForm');
  assert(smile.some(frame => frame.time > 1.5 && frame.values.ParamMouthForm > 0.6), 'playful smile grows after glancing back');
  for (const mood of moods) {
    const plan = afterglowPlan(mood);
    const end = id => framesFor(plan, id).at(-1).time;
    assert(end('ParamEyeBallX') < end('ParamEyeLOpen'));
    const head = plan.actions.find(action => Object.keys(action.frames?.[0].values ?? {}).some(id => id.startsWith('Angle')));
    assert(end('ParamEyeLOpen') < head.frames.at(-1).time && head.frames.at(-1).time < end('ParamMouthForm'));
  }
  const closed = mood => framesFor(afterglowPlan(mood), 'ParamEyeLOpen').filter(f => f.values.ParamEyeLOpen < 0.1);
  assert(closed('surprised')[0].time < closed('thinking')[0].time);
  assert(closed('sleepy').at(-1).time - closed('sleepy')[0].time > 0.25, 'sleepy lingers with both eyes shut');
});

test('the reply strength scales the afterglow without letting external values drive the rig', () => {
  const plans = ['subtle', 'normal', 'strong'].map(intensity => afterglowPlan('happy', 'bright', intensity));
  const levels = plans.map(plan => Math.max(...framesFor(plan, 'ParamMouthForm').map(frame => frame.values.ParamMouthForm)));
  assert(levels[0] < levels[1] && levels[1] < levels[2]);
  assert(plans[0].actions[0].duration < plans[1].actions[0].duration && plans[1].actions[0].duration < plans[2].actions[0].duration);
  assert.deepEqual(afterglowPlan('happy', 'bright', 'unexpected'), plans[1]);
  assert.deepEqual(afterglowPlan('happy'), plans[1]);
});

test('late accepted jobs are stopped without taking ownership from a new turn', async () => {
  let resolveOld;
  const stopped = [], released = [];
  const old = { controller: new AbortController(), contents: {} };
  const next = { controller: new AbortController(), contents: {} };
  const coordinator = createPerformanceCoordinator({
    play: () => new Promise(r => { resolveOld = r; }), stop: async job => stopped.push(job.id),
    read: async () => 'completed', release: job => released.push(job.id), pollMs: 1,
  });
  coordinator.begin(old);
  const pending = coordinator.perform(old, {});
  coordinator.begin(next);
  resolveOld({ id: 'old', duration: 1 });
  const result = await pending;
  assert.equal(result.accepted, false);
  assert.deepEqual(stopped, ['old']);
  assert.equal(next.performancePart, 0);
  assert.equal(coordinator.controls(next.contents), false);
});

test('normal completion counts accepted parts; cancellation releases exactly once', async () => {
  let status = 'completed';
  const stopped = [], released = [];
  const turn = { controller: new AbortController(), contents: { isDestroyed: () => false } };
  const coordinator = createPerformanceCoordinator({
    play: async () => ({ id: 'job', duration: 1 }), stop: async job => stopped.push(job.id),
    read: async () => status, release: job => released.push(job.id), pollMs: 1,
  });
  coordinator.begin(turn);
  assert.equal((await coordinator.perform(turn, {})).status, 'completed');
  assert.equal(turn.performancePart, 1);
  assert.equal(coordinator.controls(turn.contents), true, 'ownership spans page gaps');
  status = 'playing';
  const pending = coordinator.perform(turn, {});
  await new Promise(r => setTimeout(r, 3));
  coordinator.cancel();
  await pending;
  assert.equal(stopped.length, 1);
  assert.equal(released.length, 2);
  assert.equal(coordinator.controls(turn.contents), false);
});

test('failed observations and observer errors cannot start an afterglow', async () => {
  for (const observerError of [false, true]) {
    let clock = 0, stopped = 0;
    const turn = { controller: new AbortController(), contents: { isDestroyed: () => false }, emotion: 'happy' };
    const coordinator = createPerformanceCoordinator({
      play: async () => ({ id: 'job', duration: 1 }), stop: async () => { stopped++; },
      read: async () => { clock += 2000; throw Error('disconnected'); }, now: () => clock, pollMs: 1,
    });
    coordinator.begin(turn);
    const result = await coordinator.perform(turn, {}, () => { if (observerError) throw Error('observer failed'); });
    assert.equal(result.status, observerError ? 'error' : 'timeout');
    assert.equal(turn.performanceCompleted, false);
    await coordinator.finish(turn, afterglowPlan('happy'));
    assert.equal(stopped, 1);
    assert.equal(coordinator.controls(turn.contents), false);
  }
});

test('new input cancels a tail; stale cleanup cannot release the new owner', async () => {
  let status = 'completed', count = 0;
  const contents = { isDestroyed: () => false };
  const turn = { controller: new AbortController(), contents, emotion: 'proud' };
  const coordinator = createPerformanceCoordinator({
    play: async () => ({ id: ++count, duration: 1 }), stop: async () => {},
    read: async () => status, pollMs: 1,
  });
  coordinator.begin(turn); await coordinator.perform(turn, {});
  status = 'playing';
  const tail = coordinator.finish(turn, afterglowPlan('proud'));
  await new Promise(r => setTimeout(r, 3));
  assert.equal(coordinator.context().emotion, 'proud');
  const next = { controller: new AbortController(), contents };
  coordinator.begin(next);
  const nextJob = coordinator.perform(next, {});
  await tail;
  assert.equal(coordinator.context(), null);
  assert.equal(coordinator.controls(contents), true);
  coordinator.cancel(); await nextJob;
});

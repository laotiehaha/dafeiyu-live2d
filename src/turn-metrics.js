'use strict';

// All times share one monotonic clock. Spans may overlap, e.g. preview synthesis and model output.
const phases = ['tail','asr','gap','context','main','web','summary','classify','synthesis','stage','playback','transcript'];
const categories = {
  input: ['text','key','call'], status: ['active','done','cancelled','error'],
  route: ['local','screen','resume','tools','direct','offline','lookup','followup','uncertain','disabled'],
  tags: ['main','classified','local','requested','partial'],
  preview: ['none','pending','hit','text','tags','engine','layout','failed','cancelled','short','stream','disabled'],
};
const counters = ['requests','searches','classifiers','summaries','timeouts','fallbacks','plays','beats','located','compiled','executed','failed'];
const valid = n => Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
function safeTurn(value) {
  if (!value) return null;
  const row = {};
  for (const [k,choices] of Object.entries(categories)) row[k] = choices.includes(value[k]) ? value[k] : null;
  for (const k of counters) row[k] = valid(value[k]) ?? 0;
  for (const k of ['firstPlayingMs','replyMs','totalMs']) row[k] = valid(value[k]);
  row.silent = row.status !== 'active' && row.plays === 0;
  row.spans = (Array.isArray(value.spans) ? value.spans : []).slice(0,200)
    .filter(s=>s && phases.includes(s.phase) && valid(s.start)!=null)
    .map(s=>({phase:s.phase,start:valid(s.start),end:valid(s.end)}));
  return row;
}

function createTurn(input, start = performance.now(), clock = () => performance.now()) {
  const data = { input, status:'active', route:'local', preview:'none', spans:[] };
  function count(name, n=1) { if (data.status==='active') data[name]=(data[name]||0)+n; }
  function mark(name,value) { if (data.status==='active') data[name]=value; }
  function begin(phase, at=clock()) {
    if (data.status!=='active') return () => {};
    const span = {phase,start:Math.max(0,at-start)};
    data.spans.push(span);
    if (['web','main','summary','classify'].includes(phase)) count('requests');
    if (phase==='web') count('searches');
    if (phase==='classify') count('classifiers');
    if (phase==='summary') count('summaries');
    return (outcome, end=clock()) => {
      if (span.end!=null) return;
      span.end=Math.max(span.start,end-start);
      if (outcome==='timeout') count('timeouts');
      if (outcome==='failed' || outcome==='timeout') count('failed');
    };
  }
  function elapsed(key) { if (data[key]==null) mark(key,clock()-start); }
  function finish(status) {
    if (data.status==='active') {
      elapsed('totalMs');
      for (const s of data.spans) s.end ??= data.totalMs;
      if (data.preview==='pending') data.preview=status==='cancelled'?'cancelled':'stream';
      data.status=status;
    }
    return safeTurn(data);
  }
  return { begin, mark, count, elapsed, finish, snapshot:()=>safeTurn(data) };
}

module.exports = { createTurn, safeTurn };

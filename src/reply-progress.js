'use strict';

// Positions use JS string offsets, exactly like bubble pagination. The player
// confirms whole audio clips only, so an interrupted clip restarts at its head.
function beginDelivery(draft, prior) {
  const { shown = 0, started = 0, played = 0, resume = 0 } = prior || {};
  return { draft, shown, started, played, resume, cursor: resume, id: prior?.id, part: null };
}

function nextPart(progress, text, token, audio) {
  if (!progress) return;
  const start = progress.cursor;
  // A resumed page can begin with spaces trimmed by the browser paginator.
  const remaining = progress.draft.slice(start);
  const offset = remaining.startsWith(text) ? 0 : remaining.length - remaining.trimStart().length;
  if (!remaining.startsWith(text,offset)) throw Error('播报片段与原稿不符');
  progress.cursor += offset + text.length;
  progress.part = { start, offset, end: progress.cursor, token, audio };
}

function advance(progress, token, event, length) {
  const part = progress?.part;
  if (!part || part.token !== token) return false;
  const { start, end, audio } = part;
  // Later acknowledgements cannot fill an unconfirmed gap in an earlier clip.
  if (start > Math.max(progress.shown,progress.played) || start > progress.resume) return false;
  if (event === 'shown') {
    if (!Number.isSafeInteger(length) || length <= 0) return false;
    const to = start + part.offset + length;
    if (to > end) return false;
    if (to <= progress.shown && (audio || to <= progress.resume)) return false;
    progress.shown = Math.max(progress.shown,to);
    if (!audio && start <= progress.resume) progress.resume = Math.max(progress.resume,to);
  } else if (audio && event === 'started') {
    if (end <= progress.started) return false;
    progress.started = end;
  } else if (audio && event === 'ended') {
    if (end <= progress.played) return false;
    progress.started = Math.max(progress.started,end);
    progress.played = end;
    if (start <= progress.resume) progress.resume = end;
  } else return false;
  return true;
}

function presentedDelta(p) {
  const visible = p.draft.slice(0, Math.max(p.shown,p.played));
  const start = p.observed || 0;
  const added = visible.slice(start);
  if (added) p.observed = visible.length;
  return {visible, start, added};
}

// A turn owns one sequence. Screen archives only acknowledge rendered text.
function createDelivery(draft, {prior, screen=false, save}={}) {
  const p=beginDelivery(draft,prior);
  p.observed=Math.max(p.shown,p.played);
  let final;
  return {
    progress:p,
    get visible(){return draft.slice(0,p.observed)},
    part(text,token,audio){if(!final)nextPart(p,text,token,audio && !screen)},
    failed(token){
      if(!final && p.part?.token===token){p.cursor=p.part.start;p.part=null;}
    },
    receive(token,event,length){
      if(final || (screen && event!=='shown') || !advance(p,token,event,length))return false;
      save(presentedDelta(p),'playing');
      return true;
    },
    close(){
      if(!final){
        final=p.resume===draft.length?'complete':'interrupted';
        p.part=null;
        if(!screen)save(presentedDelta(p),final);
      }
      return final;
    }
  };
}

module.exports = { createDelivery, presentedDelta, beginDelivery, nextPart, advance };

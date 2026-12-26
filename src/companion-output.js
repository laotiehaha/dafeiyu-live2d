'use strict';

// Reminders already reached the system notification path. Only their speech waits.
function outputBlock(source, state) {
  if (state.listening) return 'listening';
  if (state.turn || state.audio) return 'conversation';
  if (source === 'reminder') return null;
  if (state.reminder) return 'reminder';
  if (state.call || state.composing || state.drag || state.foreground) return 'user-activity';
  if (source === 'proactive') return null; // Readiness, cooldown, and budget belong to the proactive service.
  if (!state.stage) return 'stage-unavailable';
  if (state.afterglow) return 'afterglow';
  if ((source === 'commission' || source === 'screen-auto') && (state.locked || state.suspended || state.quiet)) return 'quiet';
  if (source === 'commission' && state.watching) return 'screen-watch';
  return null;
}

const isBackgroundReply = origin => ['dsh', 'commission', 'touch'].includes(origin);

function createOutputScheduler({ stopping, tick, flush, failed }) {
  let busy = false;
  return async function run() {
    if (busy || stopping()) return;
    busy = true;
    try {
      await tick();
      if (!stopping()) flush();
    } catch (error) { failed(error); }
    finally { busy = false; }
  };
}

// Keep intentional differences visible. Passive screen comments and proactive
// speech historically check voicing, not the renderer's media-paused tail.
function admission(source,s,includeAfterglow=false) {
  const screen=source==='screen-auto', commission=source==='commission';
  if (screen && s.focused) return 'focus';
  if (source==='touch') {
    if (!s.interactive) return 'interaction-disabled';
    if (s.locked || s.suspended) return 'quiet';
    if (s.choice || s.pending) return 'user-activity';
  }
  return outputBlock(source,{
    turn:s.turn, listening:s.listening, audio:s.voicing || (!screen && s.playing), call:s.call,
    stage:s.stage && (!commission || s.stagePage),
    composing:s.card || ((commission || screen) && s.typing),
    drag:!screen && s.drag, reminder:s.reminder, afterglow:includeAfterglow && s.glow,
    foreground:commission && s.busy, locked:s.locked, suspended:s.suspended,
    quiet:s.quiet || (screen && (s.paused || s.quietMemory)), watching:s.watching,
  });
}

function proactiveActivity(s) {
  return {
    busy:Boolean(s.listening || s.turn || s.call || s.voicing || s.focused || s.watching || s.extracting),
    composing:Boolean(s.typing || s.card), reminderPending:Boolean(s.reminder),
  };
}

module.exports = { admission, proactiveActivity, createOutputScheduler, outputBlock, isBackgroundReply };

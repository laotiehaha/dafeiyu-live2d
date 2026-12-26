'use strict';

// Used after the browser's echo cancellation. VAD must agree with sustained
// microphone energy above the nearby playback envelope before we take over.
function createVoiceBargeProbe() {
  let voiced = false, evidence = [];
  return {
    frame(level, playback = 0) {
      evidence.push(level >= Math.max(0.04, playback * 1.35));
      if (evidence.length > 3) evidence.shift();
    },
    speech() { voiced = true; },
    ready() { return voiced && evidence.length === 3 && evidence.filter(Boolean).length >= 2; },
    reset() { voiced = false; evidence = []; },
  };
}

function playbackFloor(reference, now, volume) {
  if (!reference) return 0;
  const time = (now - reference.startedAt) / 1000;
  const first = Math.max(0, Math.floor((time - 0.32) / reference.step));
  const last = Math.min(reference.levels.length - 1, Math.ceil((time + 0.12) / reference.step));
  let peak = 0;
  for (let i = first; i <= last; i++) peak = Math.max(peak, reference.levels[i]);
  return peak * volume;
}

module.exports = { createVoiceBargeProbe, playbackFloor };

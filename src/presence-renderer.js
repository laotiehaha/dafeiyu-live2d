'use strict';

function presenceMode(enabled, turn, stageOwned) {
  if (!enabled) return 'off';
  if (stageOwned || turn?.performanceActive || turn?.origin === 'proactive') return 'hold';
  if (!turn) return 'idle';
  if (turn.phase === 'recording' || turn.phase === 'transcribing') return 'listen';
  if (['thinking', 'searching', 'synthesizing'].includes(turn.phase)) return 'think';
  return 'hold';
}

// Serialized into the desktop stage, where it shares the existing Live2D tick.
function installPresenceRenderer(window) {
  if (window.__petPresenceSet) return;
  const ids = ['AngleX', 'AngleY', 'AngleZ', 'PositionX', 'PositionZ', 'LeanInput', 'ParamEyeBallX', 'ParamEyeBallY'];
  const states = ['idle', 'listen', 'think'];
  const weights = [0, 0, 0];
  let mode = 'off', installed, retry, drive = 0, lean = 0;

  let touchAt = null, touchSign = 1;
  window.__petTouchPulse = direction => {
    touchAt = direction ? window.performance.now() : null;
    touchSign = direction;
    if (touchAt !== null && !installed && retry == null) attach();
  };
  function attach() {
    retry = null;
    if (mode === 'off' && touchAt === null) return;
    const engine = window.__stageEngine;
    if (installed && installed === engine) return;
    if (!engine?.pipeline?.add || !engine.params || !engine.managed) {
      retry = window.setTimeout(attach, 120);
      return;
    }
    installed = engine;
    const channels = ids.flatMap((id, index) => {
      const param = engine.params.get(id);
      if (!param || !engine.managed.has(id) || engine.physicsOutputs?.has(id)) return [];
      return [{ id, index, neutral: param.default }];
    });
    engine.pipeline.add('desktop-presence', 25, ({ phase: t, dt, target, set }) => {
      const audio = window.__petAudio;
      if (touchAt !== null) {
        const phase = (window.performance.now()-touchAt)/360;
        if (phase>=1 || engine.job || mode==='hold' || (audio && !audio.paused && !audio.ended)) touchAt=null;
        else {
          const channel=channels.find(c=>c.id==='LeanInput');
          if (channel) set(channel.id,(target.get(channel.id) ?? channel.neutral) + touchSign*3.8*Math.sin(Math.PI*phase));
          return;
        }
      }
      if (mode === 'off' || mode === 'hold' || engine.job || (audio && !audio.paused && !audio.ended)) {
        weights.fill(0);
        return;
      }
      if (!engine.idle && (mode === 'idle' || mode === 'life')) {
        weights.fill(0);
        return;
      }
      // Cap one frame's contribution after a pause and blend between postures.
      const step = 1 - Math.exp(-Math.min(dt, .05) / (mode === 'idle' ? .65 : .22));
      for (let i = 0; i < states.length; i++) weights[i] += ((mode === states[i] ? 1 : 0) - weights[i]) * step;
      lean += (drive * 2.5 - lean) * step;
      const [idle, listen, think] = weights;
      const sway = Math.sin(t * .67) + .3 * Math.sin(t * 1.11 + 1.2);
      const a = [1.35 * sway, .8 * Math.sin(t * .71), -1.05 * sway, 1.25 * sway, .6 * Math.sin(t * .54), 0,
        .105 * Math.sin(t * .61 + .6), .035 * Math.sin(t * .84)];
      const b = [.6, 2.7 + .38 * Math.sin(t * 1.5), -1.8, .35, 0, 3.8, 0, -.045];
      const c = [2.3 + .55 * Math.sin(t * 1.18), -2.5, 2.8, .7, -.4, 1.3, .17, .16];
      for (const { id, index: i, neutral } of channels) {
        if (mode === 'life' && i !== 5) continue;
        const base = target.get(id) ?? neutral;
        const tracked = i >= 6 ? engine.gaze : i !== 4 && engine.pointer;
        // In idle, let the pointer own its channels. While engaged, gently
        // bring the gaze/head off the pointer toward the conversational pose.
        const center = tracked ? (neutral - base) * (i >= 6 ? .93 : .67) * (listen + think) : 0;
        set(id, base + center + (tracked ? 0 : a[i] * idle) + b[i] * listen + c[i] * think + (i === 5 && !tracked ? lean : 0));
      }
    });
  }

  window.__petPresenceSet = (value, strength = 0) => {
    mode = value;
    drive = Math.max(-1,Math.min(1,strength));
    if (!drive || mode === 'off' || mode === 'hold') lean = 0;
    if (mode === 'life') weights.fill(0);
    if (mode === 'off' || mode === 'hold') weights.fill(0);
    if (mode === 'off' && retry !== null && retry !== undefined) {
      window.clearTimeout(retry);
      retry = null;
    } else if (mode !== 'off' && retry == null) attach();
  };
}

module.exports = { presenceMode, PRESENCE_RENDERER_JS: '(' + installPresenceRenderer.toString() + ')(window);' };

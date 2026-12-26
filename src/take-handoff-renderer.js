'use strict';

// Installed only in the desktop stage. The compiler brackets each score with
// rest frames and a 700 ms outro. Bridge those frames, not the audio clock.
function installTakeHandoff(window) {
  if (window.__petTakeHandoff) return;
  let installed, active;
  function smooth(x) {
    const t = Math.min(1, Math.max(0, x));
    return t * t * (3 - 2 * t);
  }

  function update(engine, { target, set, explicit }) {
    const state = active;
    if (!state || installed !== engine) return;
    const job = engine.job;
    const cue = job?.compiled.sourcePlan?.desktopTake;
    if (!state.started) {
      if (job?.id !== state.job) return;
      state.started = true;
    }
    if ((job && cue?.sequence !== state.sequence) || (!job && engine.lastStatus !== 'completed')) {
      active = null;
      return;
    }
    const tail = cue?.part === 'tail';
    const opening = cue?.part === 'opening';
    const t = engine.elapsed;
    const remaining = opening ? state.duration - t : 0;
    if (remaining > .96) return;

    // Keep some movement through long speech and page gaps. A real gesture
    // continues relative to this softer pose; speech opening is never owned.
    state.since ??= engine.clock;
    const age = engine.clock - state.since;
    // The normal sub-second pause needs no extra recovery. On long lines
    // soften gradually, leaving room for the speech gestures and breathing.
    const ease = smooth((age - 2.5) / 4);
    const breath = smooth(age / 2.5) * Math.sin(age * 1.65);
    if (tail && t >= 1.26) { active = null; return; }
    for (const [id, value] of state.channels) {
      const blush = id === 'key7';
      const lid = id === 'ParamEyeLOpen' || id === 'ParamEyeROpen';
      const rest = engine.params.get(id).default;
      const base = target.get(id) ?? rest;
      // The sleepy take finishes reopening later than the other looks.
      const enter = blush ? smooth((.76 - remaining) / .31)
        : id.startsWith('ParamEyeBall') ? smooth((.71 - remaining) / .15) : smooth((.53 - remaining) / .11);
      const leave = tail ? smooth((t - (blush ? .42 : state.join)) / (.4 + .43 * ease)) : 0;
      const amount = enter * (1 - leave);
      if (!amount) continue;
      const scale = blush ? 1 : engine.amplitude;
      let held = rest + (value - rest) * scale * (1 - .15 * ease + .05 * breath * ease);
      if (blush && opening) held = Math.max(held, base);
      if (id === 'AngleY') held += .55 * breath * scale;
      if (id === 'AngleZ') held -= .38 * breath * scale;
      const authored = opening && remaining >= 0 && state.authored.has(id);
      if (!tail && !authored && explicit.has(id)) {
        held = lid ? held * base : held + base - rest;
      }
      if (lid) {
        // Allow idle blinks between speech segments. If one is already in
        // flight at the cut, reopen from the displayed lid, never from rest.
        if (!tail && !explicit.has(id)) {
          if (base >= .999) state.allowBlink = true;
          if (state.allowBlink) held *= base;
        }
        if (tail) {
          state.lastOpen ??= engine.current.get('ParamEyeLOpen') ?? held;
          held += (state.lastOpen - held) * (1 - smooth(t / state.join));
        }
      }
      set(id, base + (held - base) * amount);
    }
  }

  // The main process supplies only values derived from our own take library
  // and arms the bridge only after acceptance of this specific stage job.
  window.__petTakeHandoff = spec => {
    active = null;
    const engine = window.__stageEngine;
    if (!spec || !engine?.pipeline?.add) return;
    if (installed !== engine) {
      engine.pipeline.add('desktop-take-handoff', 55, context => update(engine, context));
      installed = engine;
    }
    const channels = Object.entries(spec.values).filter(([id]) =>
      engine.params.has(id) && !engine.physicsOutputs?.has(id));
    active = { ...spec, channels, authored:new Set(spec.authored) };
  };
}

module.exports = { installTakeHandoff, TAKE_HANDOFF_JS:'(' + installTakeHandoff.toString() + ')(window);' };

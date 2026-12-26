'use strict';

// Serialized into the stage. The extra stage only drives speech opening when
// the authored job has not explicitly claimed that parameter at this instant.
function installSpeechRenderer(window) {
  if (window.__petSpeechReady) return;
  let active = null, installed = null;
  const id = 'ParamMouthOpenY';
  function clear(audio) { if (active?.audio === audio) active = null; }
  window.__petSpeechReady = () => {
    const engine = window.__stageEngine;
    if (!engine?.params?.has(id) || engine.physicsOutputs?.has(id) || !engine.pipeline?.add) return false;
    if (installed === engine) return true;
    engine.managed.add(id);
    engine.pipeline.add('desktop-speech', 35, context => {
      const speech = active;
      if (!speech || speech.audio.paused || speech.audio.ended || context.explicit.has(id) || context.explicit.has('JawOpen')) return;
      const at = speech.audio.currentTime / speech.rate;
      let value = 0;
      for (const action of speech.mouth) {
        const local = at - (action.at || 0);
        if (local < 0 || local > action.duration) continue;
        if (action.values) value = action.values[id] || 0;
        const frames = action.frames || [];
        for (let i = 0; i < frames.length; i++) {
          if (local > frames[i].time) { value = frames[i].values[id] || 0; continue; }
          const left = frames[Math.max(0, i - 1)], right = frames[i];
          const ratio = Math.max(0, Math.min(1, (local - left.time) / Math.max(.0001, right.time - left.time)));
          value = (left.values[id] || 0) + ((right.values[id] || 0) - (left.values[id] || 0)) * ratio;
          break;
        }
      }
      context.set(id, value); context.explicit.add(id);
    });
    installed = engine;
    return true;
  };
  window.__petSpeechMouth = (audio, chatId, mouth, rate) => {
    if (!window.__petSpeechReady()) return;
    active = { audio, chatId, mouth, rate };
    for (const event of ['pause', 'ended', 'error']) audio.addEventListener(event, () => clear(audio), { once: true });
  };
  window.__petStopSpeech = chatId => { if (active?.chatId === chatId) active = null; };
}

module.exports = { installSpeechRenderer, SPEECH_RENDERER_JS: '(' + installSpeechRenderer.toString() + ')(window);' };

'use strict';

// CLI 检查与管理器诊断使用同一组能力。旧版手工适配没有标记，按实际代码识别。
const checks = {
  'web/app.mjs': [
    ['stage-mode', 'const stageMode='], ['preserve', 'preserveDrawingBuffer'],
    ['fps', 'pixi.ticker.maxFPS'], ['clip-mask', 'boostClippingMask'], ['expose', '__stageEngine'],
    ['fit', "search.get('fit')==='full'"], ['cue', 'window.__petChatCue?.(cue)'],
  ],
  'web/engine.mjs': [['pointer', 'applyPointer']],
  'web/style.css': [['transparent', 'html.stage-mode', '.stage-mode #scene']],
  'server.py': [
    ['job', "route=='/api/job'"], ['stop-job', "route=='/api/stop-job'"],
    ['source', "data.get('source') or 'Codex'"],
  ],
};

function inspect(file, source) {
  return checks[file].map(([key, ...required]) => ({
    key, present: required.every(fragment => source.includes(fragment)),
    marked: source.includes('whale-pet-patch:' + key),
  }));
}

module.exports = { checks, inspect };

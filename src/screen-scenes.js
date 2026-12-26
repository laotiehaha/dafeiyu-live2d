'use strict';

const SCENE_KINDS = ['none', 'result', 'warning', 'transition', 'highlight'];
const TILE_COUNT = 12;

// The capture reader returns a 32 × 18 RGBA sample. Four by three tiles
// let a small dialog qualify without treating one blinking icon as a scene.
function sceneDifference(before, after) {
  const tiles = new Array(TILE_COUNT).fill(0);
  if (!before?.length || before.length !== after?.length) return { whole: 0, tiles };
  const tiled = before.length === 32 * 18 * 4;
  let changed = 0;
  for (let i = 0; i < before.length; i += 4) {
    const distance = Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) + Math.abs(before[i + 2] - after[i + 2]);
    if (distance < 90) continue;
    changed++;
    if (tiled) {
      const pixel = i / 4;
      const column = Math.floor((pixel % 32) / 8);
      const row = Math.floor(pixel / (32 * 6));
      tiles[row * 4 + column]++;
    }
  }
  return { whole: changed / (before.length / 4), tiles: tiles.map(count => count / 48) };
}

function distinctScene(before, after) {
  const diff = sceneDifference(before, after);
  return diff.whole >= .08 || diff.tiles.some(part => part >= .32);
}

function stableScene(baseline, previous, current) {
  if (!previous || !current) return null;
  const from = sceneDifference(baseline, previous);
  const to = sceneDifference(baseline, current);
  const between = sceneDifference(previous, current);
  if (from.whole >= .16 && to.whole >= .16 && between.whole <= .055) return 'scene';
  if (between.whole <= .13 && to.tiles.some((part, i) =>
    part >= .38 && from.tiles[i] >= .38 && between.tiles[i] <= .08)) return 'region';
  return null;
}

// One short confirmation burst per change, bounded even on continuous scrolling.
function nextSampleDelay(watch, changed, at, normal=1000) {
  if (changed && at >= (watch.nextBurst ?? 0)) {
    watch.burstLeft=2;
    watch.nextBurst=at+4000;
  }
  if (watch.burstLeft>0) { watch.burstLeft--; return Math.min(250,normal); }
  return normal;
}

function observeScene(watch,current,at,interval) {
  const shifted=distinctScene(watch.previousSample || watch.baseline,current);
  const change=stableScene(watch.baseline,watch.previousSample,current);
  // Two moving samples can coincide on a repeating list. Require one more still frame.
  const settling=watch.moving && !shifted;
  watch.moving=shifted && watch.shifted;
  watch.shifted=shifted;
  watch.delay=nextSampleDelay(watch,shifted,at,interval);
  watch.previousSample=current;
  return settling?null:change;
}

function sceneEvidence(kind, evidence) {
  if (kind === 'none' || !SCENE_KINDS.includes(kind) || typeof evidence !== 'string') return null;
  const words = evidence.trim();
  if (!words || words.length > 120) return null;
  const key = words.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  return key ? { key, kind, evidence: words } : null;
}

module.exports = { observeScene, nextSampleDelay, SCENE_KINDS, distinctScene, stableScene, sceneEvidence };

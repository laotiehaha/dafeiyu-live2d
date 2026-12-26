const test = require('node:test');
const assert = require('node:assert/strict');
const { createDragMotion } = require('../src/drag');

// A 150% display is left of the primary and starts 300 physical pixels higher.
const primary = { x: 0, y: 0, dipY: 0, scale: 1 };
const secondary = { x: -1920, y: -300, dipY: -200, scale: 1.5 };
const display = x => x < 0 ? secondary : primary;
const dipX = d => d.x / d.scale;
const matchingDip = r => display(r.x + r.width / 2);
const coordinates = {
  pointToPixels(p) {
    const d = display(p.x);
    return { x: d.x + Math.round((p.x - dipX(d)) * d.scale), y: d.y + Math.round((p.y - d.dipY) * d.scale) };
  },
  rectToPixels(r) {
    const d = matchingDip(r);
    return { x: d.x + Math.round((r.x - dipX(d)) * d.scale), y: d.y + Math.round((r.y - d.dipY) * d.scale) };
  },
  rectToDip(r) {
    const d = display(r.x + r.width / 2);
    return {
      x: dipX(d) + Math.round((r.x - d.x) / d.scale), y: d.dipY + Math.round((r.y - d.y) / d.scale),
      // Simulate Electron rounding the two edges separately in fractional scaling.
      width: Math.ceil((r.x + r.width) / d.scale) - Math.floor(r.x / d.scale),
      height: Math.ceil((r.y + r.height) / d.scale) - Math.floor(r.y / d.scale),
    };
  },
  scaleAt: r => matchingDip(r).scale,
};

test('crossing displays follows physical cursor motion and restores the exact original size on return', () => {
  const bounds = { x: 120, y: 180, width: 531, height: 950 };
  const start = { x: 210, y: 390 };
  const move = createDragMotion(bounds, start, coordinates);
  assert.equal(move(start), null);
  assert.deepEqual(move({ x: 190, y: 390 }), { ...bounds, x: 100 });
  // The pointer crosses first; keep the window's scale until the window itself crosses.
  assert.deepEqual(move({ x: -110, y: 260 }), { ...bounds, x: -255 });
  assert.deepEqual(move({ x: -420, y: 260 }), { x: -480, y: 120, width: 354, height: 633 });
  for (let i = 1; i <= 20; ++i) {
    assert.deepEqual(move({ x: -420 - i, y: 260 }), { x: -480 - i, y: 120, width: 354, height: 633 });
  }
  assert.deepEqual(move({ x: 211, y: 390 }), { ...bounds, x: 121 });
  assert.deepEqual(move(start), bounds);
  assert.equal(move(start), null);
});

test('on a fractional-scale display the drag never changes width or height', () => {
  const bounds = { x: -880, y: 80, width: 353, height: 633 };
  const move = createDragMotion(bounds, { x: -820, y: 240 }, coordinates);
  for (let i = 1; i <= 20; ++i) {
    assert.deepEqual(move({ x: -820 - i, y: 240 }), { ...bounds, x: -880 - i });
  }
});

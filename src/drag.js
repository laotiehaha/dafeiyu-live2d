'use strict';

// Anchor the grab point and window size in physical pixels for the entire drag.
// In Windows, DIP deltas aren't continuous across displays with different DPI.
function createDragMotion(bounds, cursor, { pointToPixels, rectToPixels, rectToDip, scaleAt }) {
  const start = pointToPixels(cursor);
  const origin = rectToPixels(bounds);
  const startScale = scaleAt(bounds);
  const width = Math.round(bounds.width * startScale);
  const height = Math.round(bounds.height * startScale);
  let lastPoint = cursor;
  let last = bounds;

  return (point) => {
    if (point.x === lastPoint.x && point.y === lastPoint.y) return null;
    lastPoint = point;
    const cursor = pointToPixels(point);
    const dx = cursor.x - start.x;
    const dy = cursor.y - start.y;
    // Resolve the display from the fixed physical rectangle, not the previous frame's size.
    const dip = dx || dy ? rectToDip({ x: origin.x + dx, y: origin.y + dy, width, height }) : bounds;
    const scale = scaleAt(dip);
    const next = {
      x: dip.x, y: dip.y,
      // Rect conversion can round the two edges differently on each frame. Keep size stable.
      width: scale === startScale ? bounds.width : Math.max(1, Math.round(width / scale)),
      height: scale === startScale ? bounds.height : Math.max(1, Math.round(height / scale)),
    };
    if (next.x === last.x && next.y === last.y && next.width === last.width && next.height === last.height) return null;
    last = next;
    return next;
  };
}

module.exports = { createDragMotion };

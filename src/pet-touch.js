'use strict';

// A stroke is a short back-and-forth over the calibrated head. Crossing it
// once, small pointer jitter, or an interrupted drag is not a stroke.
function createHeadStroke() {
  let first, edge, direction, reversals;
  const reset = () => { first = edge = undefined; direction = reversals = 0; };
  reset();
  return {
    reset,
    sample(x, y, now) {
      if (!first || now - first.now > 1150 || Math.abs(y - first.y) > 17) {
        reset(); first = { y, now }; edge = x; return false;
      }
      const dx = x - edge;
      if (Math.abs(dx) < 7) return false;
      const next = Math.sign(dx);
      if (direction && next !== direction) reversals++;
      edge = x; direction = next;
      if (reversals < 2) return false;
      reset(); return true;
    },
  };
}

function createTouchReactions() {
  let key, previous = -Infinity, burstStart = -Infinity, count = 0;
  let lastMotion = -Infinity, lastLine = -Infinity, pending;
  const next = new Map();
  return (zone, kind, now, busy, allowVoice = true, size = 2) => {
    if (busy) { key = pending = undefined; return null; }
    if (pending && now - pending.at < 1300) return null;
    pending = undefined;
    const head = zone === 'head' || zone === 'hair';
    const group = `${zone}:${kind}`;
    if (group !== key || now - previous > 2200 || now - burstStart > 5000) { key = group; count = 0; burstStart = now; }
    previous = now;
    count++;
    if (allowVoice && count === (kind === 'stroke' ? 2 : 1) && now - lastLine >= 5000) {
      const variant = (next.get(zone) || 0) % size;
      const ticket = pending = {at:now};
      return { head, voice:true, variant,
        accept(at) {
          if (pending!==ticket || at<now || at-now>=1300) return false;
          pending=undefined;
          lastLine=lastMotion=at;
          next.set(zone,(variant+1)%size);
          return true;
        },
        reject() {
          if (pending===ticket) { pending=key=undefined; }
        },
      };
    }
    if (now - lastMotion < 850 || count > 2) return null;
    lastMotion = now;
    return { head, voice: false, variant: kind === 'stroke' ? 1 : 0 };
  };
}

function touchEvent(p, now, seq, zones) {
  const zone = typeof p?.zone === 'string' && Object.hasOwn(zones, p.zone) ? p.zone : 'body';
  const nx = Number(p && p.nx), ny = Number(p && p.ny);
  // Coordinates follow the calibrated model silhouette, not the window.
  return { ts:new Date(now).toISOString(), seq, zone,
    nx:Number.isFinite(nx) ? nx : null, ny:Number.isFinite(ny) ? ny : null,
    calibrated:!!p?.calibrated };
}

module.exports = { touchEvent, createHeadStroke, createTouchReactions };

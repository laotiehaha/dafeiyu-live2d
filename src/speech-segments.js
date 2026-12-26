'use strict';

function chatSentenceEnds(text) {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'sentence' });
  const closing = { '“': '”', '‘': '’', '「': '」', '『': '』', '（': '）', '(': ')', '[': ']', '【': '】', '"': '"' };
  const stack = [], ends = [];
  for (const { segment, index } of segmenter.segment(text)) {
    for (const char of segment) {
      if (char === stack.at(-1)) stack.pop();
      else if (Object.hasOwn(closing, char)) stack.push(closing[char]);
    }
    const end = index + segment.length;
    if (stack.length || !/[。！？.!?]["”’」』）)】\]]*\s*$/u.test(segment)) continue;
    // A quoted question can be followed by the rest of the same sentence.
    if (/["”’」』]\s*$/u.test(segment) && /^\s*(?:然后|接着|随后|并|却|又|的时候)/u.test(text.slice(end))) continue;
    ends.push(end);
  }
  return ends;
}

// The speculative WAV prefix must end at the same sentence boundary as final playback.
function headBoundary(text, final = true) {
  const chars = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text);
  const ends = new Set(chatSentenceEnds(text));
  let candidate = 0;
  let length = 0;
  for (const { segment, index } of chars) {
    if (++length > 54) break;
    const end = index + segment.length;
    if (length < 24 || (!final && end === text.length) || !ends.has(end)) continue;
    candidate = end;
    if (length >= 36) return text.slice(0, end);
  }
  if (candidate && (final || length >= 54)) return text.slice(0, candidate);
  return null;
}

// For casual replies keep the second synthesis short enough to overlap the first playback.
function shortHead(text) {
  const total = [...text].length;
  if (total < 16 || total >= 64) return null;
  for (const end of chatSentenceEnds(text)) {
    const head = text.slice(0,end), size = [...head].length;
    if (size >= 8 && size <= 34 && total-size >= 6 && total-size <= size+3) return head;
  }
  return null;
}

function previewMismatch(preview, engine, text, tags) {
  if (preview.engine !== engine) return 'engine';
  if (preview.text !== text) return 'text';
  if (['emotion','tone','intensity'].some(key => preview.tags[key] !== tags[key])) return 'tags';
  return null;
}

function speechSegments(pages, enabled = true, quick = false) {
  const parts = [];
  for (const [page, text] of pages.entries()) {
    const head = enabled && page === 0 && [...text].length >= 64 ? headBoundary(text) : enabled && page === 0 && quick ? shortHead(text) : null;
    const values = head && head.length < text.length ? [head, text.slice(head.length)] : [text];
    values.forEach((value, i) => parts.push({ text: value, page, append: i > 0, index: parts.length }));
  }
  return parts;
}

// At most one next fragment in flight. Failures are values until the consumer
// observes them, so cancellation cannot leave an unhandled prefetch rejection.
function speechQueue(parts, prepare, signal) {
  const controller = new AbortController();
  const linked = AbortSignal.any([signal, controller.signal]);
  let next = 0, pending;
  const start = i => Promise.resolve().then(() => { linked.throwIfAborted(); return prepare(parts[i], linked); }).catch(error => ({ error }));
  return {
    signal: linked,
    async take() {
      linked.throwIfAborted();
      if (next >= parts.length) return null;
      pending ??= start(next);
      const index = next++, value = await pending;
      linked.throwIfAborted();
      pending = index + 1 < parts.length && !value.error ? start(index + 1) : null;
      return { part: parts[index], ...value };
    },
    close() { controller.abort(); },
  };
}

module.exports = { chatSentenceEnds, headBoundary, shortHead, previewMismatch, speechSegments, speechQueue };

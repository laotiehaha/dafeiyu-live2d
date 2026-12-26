'use strict';

// UTF-8 and CRLF may both be split across network reads. SSE completion is
// determined by its semantic terminal event, never by an assumed [DONE].
function sseDecoder(onEvent, limit = 2 ** 20) {
  const decoder = new TextDecoder();
  let pending = '', event = '', data = [], buffered = 0;
  function line(value) {
    if (!value) {
      if (data.length) onEvent({ event, data: data.join('\n') });
      event = ''; data = []; buffered = 0;
    } else if (!value.startsWith(':')) {
      const colon = value.indexOf(':');
      const name = colon < 0 ? value : value.slice(0, colon);
      let content = colon < 0 ? '' : value.slice(colon + 1);
      if (content.startsWith(' ')) content = content.slice(1);
      if (name === 'event') event = content;
      if (name === 'data') { data.push(content); buffered += content.length; }
      if (buffered > limit) throw Error('SSE event exceeds diagnostic limit');
    }
  }
  function drain(final = false) {
    let i = 0, start = 0;
    while (i < pending.length) {
      if (pending[i] !== '\r' && pending[i] !== '\n') { i++; continue; }
      if (pending[i] === '\r' && i + 1 === pending.length && !final) break;
      line(pending.slice(start, i));
      if (pending[i] === '\r' && pending[i + 1] === '\n') i++;
      start = ++i;
    }
    pending = pending.slice(start);
    if (pending.length > limit) throw Error('SSE line exceeds diagnostic limit');
  }
  return {
    push(bytes) { pending += decoder.decode(bytes, { stream: true }); drain(); },
    end() { pending += decoder.decode(); drain(true); /* no dispatch of unterminated events */ },
  };
}

// Read only top-level scalar fields in an unfinished JSON object. Complete
// scalar values are parsed with JSON.parse; partial text is decoded safely.
function fieldsSoFar(source) {
  const fields = {};
  let i = 0;
  const space = () => { while (/\s/.test(source[i] || '') && i < source.length) i++; };
  function string(partial) {
    const start = i++;
    for (; i < source.length; i++) {
      if (source[i] === '\\') { i++; continue; }
      if (source[i] === '"') return { value: JSON.parse(source.slice(start, ++i)), complete: true };
    }
    if (!partial) return null;
    let raw = source.slice(start + 1);
    raw = raw.replace(/\\(?:u[\da-f]{0,3})?$/iu, '');
    try { return { value: JSON.parse('"' + raw + '"'), complete: false }; } catch { return null; }
  }
  space(); if (source[i++] !== '{') return fields;
  for (;;) {
    space(); if (source[i] !== '"') return fields;
    const key = string(false); if (!key) return fields;
    space(); if (source[i++] !== ':') return fields;
    space(); if (source[i] !== '"') return fields;
    const value = string(key.value === 'text'); if (!value) return fields;
    fields[key.value] = value;
    if (!value.complete) return fields;
    space(); if (source[i++] !== ',') return fields;
  }
}


async function readResponses(response, onText, onTerminal, onRevision) {
  if (!/text\/event-stream/i.test(response.headers.get('content-type') || '') || !response.body?.getReader) throw Error('模型没有返回增量事件');
  let text = '', terminal, result, problem;
  const decoder = sseDecoder(event => {
    const data = JSON.parse(event.data), type = data.type || event.event;
    if (terminal) throw Error('模型在终止事件后继续输出');
    if (type === 'response.output_text.delta') {
      if (typeof data.delta !== 'string') throw Error('无效的增量正文');
      text += data.delta;
      if (text.length > 40000) throw Error('增量正文超过限制');
      onText?.(text);
    }
    if (['response.completed', 'response.failed', 'response.incomplete', 'error'].includes(type)) {
      terminal = type; result = data.response;
      onTerminal?.(result);
      if (type !== 'response.completed') problem = Error('模型增量响应未完整结束');
    }
  });
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      decoder.push(value);
      if (terminal) break;
    }
    decoder.end();
    if (problem) throw problem;
    if (terminal !== 'response.completed' || !result) throw Error('模型增量响应缺少成功终止事件');
    const final = result.output_text ?? result.output?.flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('\n');
    if (text && final !== text) {
      // Only a complete terminal message may replace a preview, never a partial stream.
      if (!onRevision || typeof final !== 'string' || !final.trim()) throw Error('模型增量与最终正文不一致');
      onRevision();
    }
    return result;
  } finally { await reader.cancel().catch(() => {}); }
}

module.exports = { sseDecoder, fieldsSoFar, readResponses };

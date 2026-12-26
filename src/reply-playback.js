'use strict';
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { beatsByPart } = require('./chat-choreography');
const { speechSegments, speechQueue, previewMismatch } = require('./speech-segments');

// Page boundaries control the bubble. Clip boundaries control acknowledgement.
// Whole-page mode waits for the stage at each page, whereas fragments may
// share the opening performance. All other progress and failure rules agree.
async function presentReply(turn, { text, pages, speech, segmented, quick, engine, transcript }, io) {
  const { signal } = turn.controller;
  const parts = speechSegments(pages, segmented, quick);
  const beats = beatsByPart(text, parts.map(part => part.text), turn.beats);
  const preview = turn.speechPreview;
  const mismatch = preview && (!segmented ? (!speech ? 'disabled' : engine !== 'cosyvoice3' ? 'engine' : 'layout')
    : previewMismatch(preview, engine, parts[0]?.text, turn));
  if (mismatch) {
    turn.trace?.mark('preview', pages.length > 1 && mismatch === 'text' ? 'layout' : mismatch);
    preview.controller.abort();
  }
  const queue = speech && speechQueue(parts, async (part, requestSignal) => {
    if (part.index === 0 && preview && !mismatch) {
      const ready = await preview.promise;
      turn.trace?.mark('preview', !ready ? 'layout' : ready.error ? 'failed' : 'hit');
      if (ready) return ready;
    }
    return io.prepare(turn, part.text, engine, requestSignal);
  }, signal);

  let stage, busy = false, audio = Boolean(queue);
  function fallback(error) {
    signal.throwIfAborted();
    audio = false;
    queue.close();
    turn.speechNote = '语音未能播报';
    if (!turn.screenReply) io.log('聊天语音未完成，后续沿用文字：' + error.message);
  }
  try {
    for (const part of parts) {
      signal.throwIfAborted();
      if (!io.available(turn)) { io.commit(turn); return; }
      turn.pageIndex = part.page;
      turn.speechIndex = part.index;
      let ready;
      if (audio) {
        io.phase(turn, 'synthesizing');
        ready = await queue.take();
        if (ready.error) fallback(ready.error);
      }
      await transcript;
      signal.throwIfAborted();
      if (!io.available(turn)) { io.commit(turn); return; }
      const readMs = Math.max(2500, [...part.text].length * 100);
      const voice = audio ? ready.voice : undefined;
      const ms = voice ? Math.round(voice.duration * 1000) : Math.min(6000, readMs);
      const cue = audio ? randomUUID() : undefined;
      const stageCue = busy ? undefined : cue;
      if (!busy) {
        const motion = await io.plan(ms, turn.emotion, segmented && voice ? { ...voice, mouth: [] } : voice, turn, beats[part.index]);
        signal.throwIfAborted();
        if (!io.available(turn)) { io.commit(turn); return; }
        busy = true;
        stage = io.perform(turn, motion, ms, turn.emotion, voice, stageCue).finally(() => { busy = false; });
        // An interrupt can end the loop before we await the current stage job.
        stage.catch(() => {});
      }
      if (audio) {
        let playing;
        try {
          playing = await io.start(turn, ready.said.wav, ms, cue,
            { text: part.text, ms: Math.max(2500, ms + 300), append: part.append }, ready.said.playbackRate,
            segmented ? { stageCue: stageCue ?? null, mouth: voice.mouth } : null, voice);
        } catch (error) { fallback(error); }
        signal.throwIfAborted();
        if (playing) {
          io.expressed(turn, part.text);
          io.commit(turn);
          io.phase(turn, turn.audioPending ? 'playing' : 'performing');
          io.playing(turn, part, ready, segmented);
          await playing.done;
          // Never show or re-synthesize a clip that was actually started.
          signal.throwIfAborted();
        }
      }
      if (!audio) {
        io.commit(turn);
        io.phase(turn, 'performing');
        if (await io.show(turn, part.text, readMs + 300, true, part.append)) io.expressed(turn, part.text);
        await wait(readMs, undefined, { signal });
      }
      if (!segmented) await stage;
    }
    if (stage) await stage;
  } finally {
    queue?.close?.();
    preview?.controller.abort();
  }
}
module.exports = { presentReply };

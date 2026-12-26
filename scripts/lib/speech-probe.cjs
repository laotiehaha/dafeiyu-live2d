'use strict';

// Diagnostic helpers only. They do not enable streaming in the pet.
function summary(values) {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!ordered.length) return { n: 0 };
  const middle = Math.floor(ordered.length / 2);
  return { n: ordered.length, median: Math.round(ordered.length % 2 ? ordered[middle] :
    (ordered[middle - 1] + ordered[middle]) / 2), slowest: Math.round(ordered.at(-1)) };
}

const { sseDecoder, fieldsSoFar } = require('../../src/chat-stream');

function wavInfo(wav) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw Error('Not WAV');
  let sampleRate, byteRate, channels, bits, bytes;
  for (let at = 12; at + 8 <= wav.length;) {
    const name = wav.toString('ascii', at, at + 4), size = wav.readUInt32LE(at + 4);
    if (at + 8 + size > wav.length) throw Error('Truncated WAV');
    if (name === 'fmt ') {
      channels = wav.readUInt16LE(at + 10); sampleRate = wav.readUInt32LE(at + 12);
      byteRate = wav.readUInt32LE(at + 16); bits = wav.readUInt16LE(at + 22);
    }
    if (name === 'data') bytes = size;
    at += 8 + size + (size % 2);
  }
  if (!byteRate || !bytes) throw Error('Empty WAV');
  return { sampleRate, channels, bits, audioMs: Math.round(bytes / byteRate * 1000) };
}

module.exports = { summary, sseDecoder, fieldsSoFar, wavInfo };

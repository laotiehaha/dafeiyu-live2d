'use strict';

const { TONE_STYLES } = require('./chat-choreography');

const COSY_EMOTION = {
  happy: 'happy', excited: 'happy', playful: 'happy', greeting: 'happy', surprised: 'happy',
  sad: 'sad', annoyed: 'anger', pout: 'anger',
};
const COSY_TONE_LINE = '主人，刚才那句话，我可都听见了。';
const COSY_TONE_DEMOS = {
  daily: { label: '日常', emotion: 'neutral', tone: 'natural' },
  teasing: { label: '打趣', emotion: 'playful', tone: 'teasing' },
  shy: { label: '害羞', emotion: 'shy', tone: 'hesitant' },
  serious: { label: '认真', emotion: 'neutral', tone: 'serious' },
};

function cosyProsody(emotion, tone, enabled) {
  const style = Object.hasOwn(TONE_STYLES, tone) ? TONE_STYLES[tone] : TONE_STYLES.natural;
  const conditioning = Object.hasOwn(COSY_EMOTION, emotion) ? COSY_EMOTION[emotion] : style.voiceEmotion || 'neutral';
  const base = { conditioning, rate: style.rate };
  if (!enabled || conditioning === 'sad' || conditioning === 'anger') return base;
  if (tone === 'serious' || tone === 'firm') return { conditioning: 'neutral', rate: style.rate, pauseMs: 115, at: 0.66 };
  if (tone === 'teasing' || (tone === 'natural' && emotion === 'playful')) return { conditioning: 'happy', rate: 1.07 };
  if (tone === 'hesitant' || (emotion === 'shy' && (style === TONE_STYLES.natural || tone === 'soft'))) {
    return { conditioning: 'neutral', rate: 0.92, pauseMs: 155, at: 0.43 };
  }
  return base;
}

// The local HTTP server emits canonical mono PCM16 WAVs. Add silence only
// inside a quiet interval between audible samples; copy every original sample.
function addCosyPause(wav, { pauseMs, at }) {
  if (!pauseMs || wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
      wav.toString('ascii', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16 ||
      wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2) return wav;
  const rate = wav.readUInt32LE(24);
  if (rate < 8000 || rate > 48000) return wav;
  const window = Math.round(rate / 100);
  const samples = (wav.length - 44) / 2;
  const quiet = [];
  for (let i = 0; i + window <= samples; i += window) {
    let energy = 0;
    for (let j = i; j < i + window; j++) energy += wav.readInt16LE(44 + j * 2) ** 2;
    quiet.push(Math.sqrt(energy / window) <= 256);
  }
  const first = quiet.indexOf(false), last = quiet.lastIndexOf(false);
  if (first < 0 || first === last) return wav;
  const target = first + (last - first) * at;
  let closest = Infinity, cut = null;
  for (let i = first + 1; i < last;) {
    if (!quiet[i]) { i++; continue; }
    const start = i;
    while (quiet[i]) i++;
    if (i - start < 10) continue;
    const middle = (start + i) / 2;
    const distance = Math.abs(target - middle);
    if (distance >= closest) continue;
    const center = Math.round(middle * window);
    // Splice at a near-zero crossing so the inserted quiet cannot click.
    let minimum = Infinity, best = null;
    for (let sample = center - window; sample <= center + window; sample++) {
      const offset = 44 + sample * 2;
      const level = Math.abs(wav.readInt16LE(offset - 2)) + Math.abs(wav.readInt16LE(offset));
      if (level < minimum) { minimum = level; best = offset; }
    }
    if (minimum > 32) continue;
    closest = distance;
    cut = best;
  }
  if (cut === null) return wav;
  const result = Buffer.concat([wav.subarray(0, cut), Buffer.alloc(Math.round(rate * pauseMs / 1000) * 2), wav.subarray(cut)]);
  result.writeUInt32LE(result.length - 8, 4);
  result.writeUInt32LE(result.length - 44, 40);
  return result;
}

module.exports = { cosyProsody, addCosyPause, COSY_TONE_LINE, COSY_TONE_DEMOS };

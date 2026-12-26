'use strict';

const fs = require('node:fs');
const { safeTurn } = require('./turn-metrics');
const path = require('node:path');

const { checks, inspect } = require('./stage-patch');
function stageFiles(repo, model) {
  const server = Boolean(repo && fs.existsSync(path.join(repo, 'server.py')));
  let modelFound = false;
  try { modelFound = Boolean(model && fs.readdirSync(model, { withFileTypes: true }).some(f => f.isFile() && /\.model3\.json$/i.test(f.name))); } catch {}
  let marked = 0, manual = 0, missing = 0, readable = true;
  for (const file of Object.keys(checks)) {
    let source = '';
    try { source = repo ? fs.readFileSync(path.join(repo, file), 'utf8') : ''; }
    catch { readable = false; }
    for (const step of inspect(file, source)) {
      if (!step.present) missing++;
      else if (step.marked) marked++;
      else manual++;
    }
  }
  return { server, model: modelFound, patch: !repo || !readable ? 'unavailable'
    : missing ? (marked || manual ? 'outdated' : 'missing') : manual && !marked ? 'unverified' : 'current', marked, manual, missing };
}

const oneOf = (v, choices, fallback = null) => choices.includes(v) ? v : fallback;
const ms = v => Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
const engine = v => oneOf(v, ['dashscope', 'cosyvoice3', 'kokoro']);
const failures = ['dashscope-failed', 'cosyvoice3-failed', 'kokoro-failed'];
function cosyBackend(last) {
  // Backend device can be a device name. Reduce it to a known family before retaining it.
  if (last?.backendDevice === 0) return 'cpu';
  const known = new Map([[0, 'cpu'], [1, 'metal'], [2, 'cuda'], [3, 'vulkan'], [4, 'opencl'], [99, 'gpu']]);
  if (known.has(last?.backendId)) return known.get(last.backendId);
  const id = [last?.backendId, last?.backendDevice].filter(x => typeof x === 'string').join(' ').toLowerCase();
  if (/\b(cuda|cublas|nvidia)\b/.test(id)) return 'cuda';
  if (/\bvulkan\b/.test(id)) return 'vulkan';
  if (/\bmetal\b/.test(id)) return 'metal';
  if (/\b(hip|rocm)\b/.test(id)) return 'rocm';
  if (/\b(directml|dml)\b/.test(id)) return 'directml';
  if (/\bopencl\b/.test(id)) return 'opencl';
  if (/\bgpu\b/.test(id)) return 'gpu';
  if (/\bcpu\b/.test(id)) return 'cpu';
  return last?.backendDevice === 1 ? 'gpu' : null;
}

function speechSample(s) {
  return s ? { requested: engine(s.requested), actual: engine(s.actual), elapsedMs: ms(s.elapsedMs),
    firstChunkMs: ms(s.firstChunkMs), reasons: failures.filter(r => s.reasons?.includes(r)) } : null;
}

// This is the complete export contract. Never spread config, health responses or runtime objects into it.
function diagnosticSnapshot({ version, files, port, runtime, displays, asr, tts, timing, commissions, session }) {
  const { cosy, sample, test } = tts;
  return {
    version: typeof version === 'string' && /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version) ? version : null,
    stage: { server: files.server === true, model: files.model === true,
      patch: oneOf(files.patch, ['current', 'outdated', 'missing', 'unavailable', 'unverified']),
      patchMarkers: ms(files.marked), patchUnverified: ms(files.manual), patchMissing: ms(files.missing),
      port: oneOf(port, ['reachable', 'unreachable', 'unexpected', 'pending', 'unchecked']),
      runtime: oneOf(runtime.state, ['ready', 'loading', 'unavailable']),
      webgl: oneOf(runtime.webgl, ['hardware', 'software', 'unavailable']),
      runtimeReadyMs: ms(timing.stageReady) },
    displays: displays.map(v => Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null).filter(v => v != null),
    asr: { engine: oneOf(asr.engine, ['sensevoice', 'paraformer']), model: asr.model === true,
      runtime: asr.runtime === true, vad: asr.vad === true, callActive: asr.callActive === true,
      preview: oneOf(asr.preview, ['off', 'installed', 'missing']), recent: asr.recent ? {
        elapsedMs: ms(asr.recent.elapsedMs), decodeMs: ms(asr.recent.decodeMs), releaseMs: ms(asr.recent.releaseMs), hot: asr.recent.hot === true,
      } : null },
    tts: { configured: engine(tts.configured), selected: engine(tts.selected), enabled: tts.enabled === true,
      muted: tts.muted === true, ready: tts.ready === true, cosyInstalled: tts.cosyInstalled === true,
      cosy: cosy ? { ready: cosy.ready === true, loadMs: ms(cosy.loadMs), backend: oneOf(cosy.backend, ['cuda', 'vulkan', 'metal', 'rocm', 'directml', 'opencl', 'gpu', 'cpu']), gpuRequested: cosy.gpuRequested === true,
        gpuFallback: cosy.gpuRequested === true && cosy.backend === 'cpu' } : null,
      sample: speechSample(sample), test: speechSample(test) },
    turn: safeTurn(timing.trace?.snapshot()),
    session: session && {listening:session.listening===true,active:session.active===true,waiting:ms(session.waiting),
      last:oneOf(session.last,['withdrawn','paused','timeout','failed','audio-failed','resumed'])},
    timing: { replyMs: ms(timing.reply), firstPlayingMs: ms(timing.firstPlaying), stopAckMs: ms(timing.stopAck) },
    commissions: { enabled: commissions?.enabled === true, waiting: ms(commissions?.waiting),
      sources: (commissions?.sources || []).slice(0, 8).map(row => ({
        kind: oneOf(row.kind, ['followup', 'dsh']),
        state: oneOf(row.state, ['pending', 'following', 'paused', 'completed', 'cancelled', 'expired']),
        delivery: oneOf(row.delivery, ['waiting', 'claimed', 'displayed', 'skipped', 'uncertain']),
        reason: oneOf(row.reason, ['expired', 'deadline', 'restart', 'not-shown', 'stopped', 'error', 'pause', 'cancel',
          'complete', 'reschedule', 'dismiss', 'source-lost', 'conversation', 'reminder', 'user-activity', 'stage-unavailable',
          'afterglow', 'quiet', 'screen-watch','listening']),
        waitMs: ms(row.waitMs),
      })) },
  };
}

module.exports = { stageFiles, diagnosticSnapshot, cosyBackend };

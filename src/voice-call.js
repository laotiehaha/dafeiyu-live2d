'use strict';

const { BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

const FRAME_BYTES = 2048 * 4;
const MAX_SEGMENT_BYTES = 24 * 16000 * 4;

function openVoiceCallCapture({ python, onReady, onSpeech, onPause, onSegment, onError, log, onFrame }) {
  const mic = new BrowserWindow({
    show: false,
    webPreferences: {
      partition: 'pet-voice-call', preload: path.join(__dirname, 'voice-call-preload.js'),
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const contents = mic.webContents;
  contents.session.setPermissionRequestHandler((sender, permission, callback, details) => {
    callback(!mic.isDestroyed() && sender === contents && permission === 'media' &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio');
  });
  const worker = spawn(python, ['-B', path.join(__dirname, '..', 'scripts', 'voice-activity.py')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: worker.stdout, crlfDelay: Infinity });
  let frameAt = 0;
  let closed = false, micReady = false, echoCancellation = false, vadReady = false, ready = false;
  let epoch = 0, listening = false, firstFrame;
  const modelError = '语音通话未能启动，请检查本地 Silero 模型和 sherpa-onnx 运行库。';
  const audioError = '麦克风音频处理失败，请重新开启语音通话。';
  const startup = setTimeout(() => fail('语音通话启动超时，请检查麦克风权限和本地语音模型。'), 15000);

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(startup);
    clearTimeout(firstFrame);
    lines.close();
    worker.stdin.destroy();
    worker.kill();
    if (!mic.isDestroyed()) mic.destroy();
  }
  function fail(message) {
    if (closed) return;
    close();
    onError(message);
  }
  function maybeReady() {
    if (closed || ready || !vadReady || !micReady) return;
    ready = true;
    clearTimeout(startup);
    onReady({ echoCancellation });
  }
  function setListening(on) {
    if (closed || !ready || on === listening) return;
    listening = on;
    epoch = epoch % 0xffffffff + 1;
    const reset = Buffer.alloc(5);
    reset[0] = 82; // R + uint32 epoch; audio is F + 2048 float32 samples.
    reset.writeUInt32LE(epoch, 1);
    worker.stdin.write(reset);
    contents.send('voice-call:gate', on ? epoch : 0);
    clearTimeout(firstFrame);
    if (on) firstFrame = setTimeout(() => fail(audioError), 5000);
  }
  function handle(sender, type, value) {
    if (closed || sender !== contents) return;
    if (type === 'ready') {
      echoCancellation = value?.echoCancellation === true;
      micReady = true;
      maybeReady();
    }
    else if (type === 'error') fail(value === 'device' ? '无法使用麦克风，请检查 Windows 麦克风权限和默认设备。' : audioError);
    else if (type === 'frame' && listening && value?.epoch === epoch &&
        value.pcm instanceof ArrayBuffer && value.pcm.byteLength === FRAME_BYTES) {
      clearTimeout(firstFrame);
      frameAt = performance.now();
      const frame = Buffer.from(value.pcm);
      onFrame?.(frame);
      if (!listening || value.epoch !== epoch) return;
      if (!worker.stdin.write(Buffer.concat([Buffer.from('F'), frame]))) {
        fail('本地语音检测跟不上麦克风输入，请重新开启通话。');
      }
    }
  }
  lines.on('line', line => {
    if (closed) return;
    let message;
    try { message = JSON.parse(line); } catch { return fail(modelError); }
    if (message.type === 'ready') { vadReady = true; maybeReady(); return; }
    if (!listening || message.epoch !== epoch) return;
    if (message.type === 'speech') onSpeech();
    if (message.type === 'pause' && onPause) onPause();
    if (message.type === 'segment' && typeof message.pcm === 'string' && message.pcm.length <= MAX_SEGMENT_BYTES * 4 / 3 + 4) {
      const tail = Math.min(24000,Math.max(0,Number(message.tailMs) || 0));
      onSegment(Buffer.from(message.pcm, 'base64'), frameAt - tail);
    }
  });
  worker.on('error', () => fail(modelError));
  worker.on('exit', () => fail(vadReady ? '本地语音检测已停止，请重新开启通话。' : modelError));
  worker.stdin.on('error', () => fail(modelError));
  worker.stderr.on('data', chunk => { if (!closed) log('voice VAD: ' + String(chunk).trim().slice(0, 500)); });
  mic.once('closed', () => fail(audioError));
  contents.once('render-process-gone', () => fail(audioError));
  contents.on('will-navigate', event => event.preventDefault());
  mic.loadFile(path.join(__dirname, 'voice-call.html')).then(() => {
    if (!closed) contents.send('voice-call:open');
  }).catch(() => fail(audioError));
  return { setListening, handle, close };
}

module.exports = { openVoiceCallCapture };

'use strict';

const path = require('node:path');
const { app, BrowserWindow, desktopCapturer, session } = require('electron');
const MAX_IMAGE_BYTES = 1536 * 1024;

async function windowSources(kind = 'window') {
  if (kind !== 'window' && kind !== 'screen') throw Error('请选择窗口或显示器。');
  const sources = await desktopCapturer.getSources({ types: [kind], thumbnailSize: { width: 0, height: 0 } });
  if (kind === 'screen') return sources.filter(item => item.id.startsWith('screen:'));
  const own = new Set(BrowserWindow.getAllWindows().map(win => {
    const handle = win.getNativeWindowHandle();
    return handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
  }));
  return sources.filter(item => /^window:\d+:\d+$/u.test(item.id) && item.name?.trim() && !own.has(item.id.split(':')[1]));
}

// Runs in a dedicated renderer with no preload, navigation or network access.
async function openReader(maxBytes, live) {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: live ? { frameRate: { ideal: 6, max: 8 } } : true, audio: false });
  const stop = () => stream.getTracks().forEach(track => track.stop());
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    await new Promise(resolve => video.requestVideoFrameCallback(resolve));
    const sample = document.createElement('canvas');
    sample.width = 32; sample.height = 18;
    const context = sample.getContext('2d', { willReadFrequently: true });
    const canvas = document.createElement('canvas');
    window.__petReadCapture = sampleOnly => {
      if (stream.getVideoTracks()[0]?.readyState !== 'live' || video.readyState < 2) throw Error('source-ended');
      const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
      if (width < 16 || height < 16) throw Error('empty');
      context.drawImage(video, 0, 0, 32, 18);
      const rgba = context.getImageData(0, 0, 32, 18).data;
      if (!rgba.some((value, i) => i % 4 !== 3 && value > 10)) throw Error('black');
      if (sampleOnly) return { sample: rgba };
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, width, height);
      const encodings = live ? [['image/jpeg', .83], ['image/jpeg', .72]]
        : [['image/png'], ['image/jpeg', .9], ['image/jpeg', .78]];
      for (const [type, quality] of encodings) {
        const url = canvas.toDataURL(type, quality);
        const bytes = Math.floor((url.length - url.indexOf(',') - 1) * 3 / 4) - (url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0);
        if (bytes <= maxBytes) return { url, width, height, bytes, sample: rgba };
      }
      throw Error('too-large');
    };
  } catch (error) { stop(); throw error; }
}

let running = false;
async function openCapture(selected, signal, { live = true } = {}) {
  if (running) throw Error('正在取画面，请稍等。');
  running = true;
  let capture, mediaSession;
  const protectedWindows = [];
  function protect(_event, win) {
    if (win === capture || win.isDestroyed() || win.isContentProtected()) return;
    win.setContentProtection(true);
    protectedWindows.push(win);
  }
  const startTimeout = setTimeout(() => close(), 10000);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(startTimeout);
    signal.removeEventListener('abort', close);
    mediaSession?.setDisplayMediaRequestHandler(null);
    if (capture && !capture.isDestroyed()) capture.destroy();
    app.removeListener('browser-window-created', protect);
    for (const win of protectedWindows) {
      if (!win.isDestroyed()) win.setContentProtection(false);
    }
    running = false;
  }
  signal.addEventListener('abort', close, { once: true });
  try {
    const source = (await windowSources(selected.kind)).find(item => item.id === selected.id && item.name === selected.name &&
      (!selected.displayId || item.display_id === selected.displayId));
    signal.throwIfAborted();
    if (closed || !source) throw Error('共享来源已失效，请重新选择。');
    if (selected.kind === 'screen') {
      for (const win of BrowserWindow.getAllWindows()) protect(null, win);
    }
    mediaSession = session.fromPartition('pet-single-observation');
    capture = new BrowserWindow({ show: false, webPreferences: { session: mediaSession,
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    // A shortcut can begin sharing before the manager window exists.
    if (selected.kind === 'screen') app.on('browser-window-created', protect);
    const wc = capture.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    let granted = false;
    mediaSession.setDisplayMediaRequestHandler((request, callback) => {
      if (closed || granted || wc.isDestroyed() || request.frame !== wc.mainFrame || !request.userGesture ||
          !request.videoRequested || request.audioRequested) return callback({});
      granted = true;
      callback({ video: source });
    });
    await capture.loadFile(path.join(__dirname, 'screen-capture.html'));
    signal.throwIfAborted();
    await wc.executeJavaScript(`(${openReader.toString()})(${MAX_IMAGE_BYTES}, ${live})`, true);
    signal.throwIfAborted();
    if (!granted) throw Error('capture-not-granted');
    clearTimeout(startTimeout);
    mediaSession.setDisplayMediaRequestHandler(null);
    return {
      close,
      async read(sampleOnly = false) {
        signal.throwIfAborted();
        if (closed) throw Error('共享画面已停止。');
        const timeout = setTimeout(close, 4000);
        try {
          const frame = await wc.executeJavaScript(`window.__petReadCapture(${sampleOnly === true})`);
          signal.throwIfAborted();
          return frame;
        } finally { clearTimeout(timeout); }
      },
    };
  } catch (error) {
    close();
    signal.throwIfAborted();
    if (error.message.includes('请重新选择')) throw error;
    throw Error('取不到共享画面，请重新选择来源。');
  }
}

async function captureWindow(selected, signal, { sampleOnly = false } = {}) {
  const reader = await openCapture(selected, signal, { live: false });
  try { return await reader.read(sampleOnly); }
  catch {
    signal.throwIfAborted();
    throw Error('没取得清晰画面。请让窗口保持打开，重新选择后再试。');
  } finally { reader.close(); }
}

module.exports = { windowSources, captureWindow, openCapture, MAX_IMAGE_BYTES };

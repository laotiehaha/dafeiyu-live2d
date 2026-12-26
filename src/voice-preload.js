const { ipcRenderer } = require('electron');

// 按键录音：直接按 16 kHz PCM 采样，边说边把帧发给主进程（暂定气泡），
// 松手时把整段 PCM 交给整句识别。相比原来录 webm 再解码，少一次编码/解码往返。
// 注意：voice.html 的 CSP 是 default-src 'none'，AudioWorklet 会被拦住，
// 所以这里用 ScriptProcessorNode（只收输入，不写输出，等于不监听）。
let session = null;

function release(active) {
  if (!active) return;
  active.stopped = true;
  active.source?.disconnect();
  active.node?.disconnect();
  active.stream?.getTracks().forEach(track => track.stop());
  if (active.context && active.context.state !== 'closed') void active.context.close().catch(() => {});
  if (session === active) session = null;
}

function finish(active, error) {
  if (!active || active.stopped) {
    if (error) ipcRenderer.send('voice:result', null, error);
    return;
  }
  const frames = active.chunks;
  release(active);
  if (error) return ipcRenderer.send('voice:result', null, error);
  const total = frames.reduce((sum, buffer) => sum + buffer.byteLength, 0);
  if (total < 512) return ipcRenderer.send('voice:result', null, '录音太短，请按住快捷键说话');
  const pcm = new Float32Array(total / 4);
  let offset = 0;
  for (const buffer of frames) {
    pcm.set(new Float32Array(buffer), offset);
    offset += buffer.byteLength / 4;
  }
  ipcRenderer.send('voice:result', pcm.buffer);
}

ipcRenderer.on('voice:start', async () => {
  if (session) return;
  const active = session = { chunks: [], stopped: false, stream: null, context: null, node: null, source: null };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    active.stream = stream;
    if (session !== active) return release(active);
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => finish(active, '录音中断，请检查麦克风'));
    const context = new AudioContext({ sampleRate: 16000 });
    active.context = context;
    if (context.sampleRate !== 16000) throw Error(`采样率不是 16000：${context.sampleRate}`);
    const node = context.createScriptProcessor(2048, 1, 1);
    active.node = node;
    node.onaudioprocess = (event) => {
      if (session !== active || active.stopped) return;
      const frame = new Float32Array(event.inputBuffer.getChannelData(0));
      active.chunks.push(frame.buffer);
      ipcRenderer.send('voice:frame', frame.buffer);
    };
    // source 必须留引用：只写 connect 不留变量，节点会被 GC 回收，采集中途就断了。
    active.source = context.createMediaStreamSource(stream);
    active.source.connect(node);
    node.connect(context.destination); // 只为了被拉取；不写输出，等于静音
    await context.resume();
    ipcRenderer.send('voice:recording');
  } catch (error) {
    ipcRenderer.send('voice:debug', `${error?.name || 'Error'}: ${error?.message || error}`);
    finish(active, '无法使用麦克风，请检查 Windows 麦克风权限和默认设备');
  }
});

ipcRenderer.on('voice:stop', () => {
  if (!session) return ipcRenderer.send('voice:result', null, '录音太短，请按住快捷键直到出现录音提示');
  finish(session);
});

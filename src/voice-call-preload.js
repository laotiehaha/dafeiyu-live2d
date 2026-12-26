const { ipcRenderer } = require('electron');

let stream, context, worklet, input, epoch = 0;
const send = (type, value) => ipcRenderer.send('voice-call:capture', type, value);

function release() {
  epoch = 0;
  stream?.getTracks().forEach(track => track.stop());
  if (context && context.state !== 'closed') void context.close().catch(() => {});
}

ipcRenderer.on('voice-call:gate', (_event, next) => {
  epoch = next;
  worklet?.port.postMessage(epoch);
});
window.addEventListener('pagehide', release, { once: true });

ipcRenderer.once('voice-call:open', async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => send('error', 'device'));
    context = new AudioContext({ sampleRate: 16000 });
    if (context.sampleRate !== 16000) throw Error('unexpected sample rate');
    await context.audioWorklet.addModule(new URL('voice-call-worklet.js', window.location.href));
    worklet = new AudioWorkletNode(context, 'pet-call-capture', { channelCount: 1, channelCountMode: 'explicit' });
    worklet.port.onmessage = ({ data }) => { if (epoch && data.epoch === epoch) send('frame', data); };
    worklet.onprocessorerror = () => send('error', 'audio');
    worklet.port.postMessage(epoch);
    // The processor emits only silence to the output; the microphone is never monitored.
    input = context.createMediaStreamSource(stream);
    input.connect(worklet).connect(context.destination);
    await context.resume();
    send('ready', { echoCancellation: stream.getAudioTracks()[0]?.getSettings().echoCancellation === true });
  } catch (error) {
    release();
    send('error', ['NotAllowedError', 'NotFoundError', 'NotReadableError'].includes(error.name) ? 'device' : 'audio');
  }
});

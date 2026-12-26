'use strict';
// 阿里云百炼（MaaS）CosyVoice 流式语音合成。
// 协议：wss://<host>/api-ws/v1/inference，run-task → task-started → continue-task → 二进制音频帧 → task-finished
// 返回 16 位单声道 PCM（默认 24kHz），由调用方包成 WAV。

const DEFAULT_HOST = '';
const DEFAULT_MODEL = 'cosyvoice-v3-flash';
const DEFAULT_VOICE = 'longxiaochun';
const DEFAULT_SAMPLE_RATE = 24000;

// 仅向配置的百炼业务空间或公共端点发送鉴权头。
function validHost(host) {
  return typeof host === 'string' && /^(?:[a-z0-9][a-z0-9-]*\.(?:cn-beijing|ap-southeast-1)\.maas|dashscope(?:-intl)?)\.aliyuncs\.com$/i.test(host);
}

function wsAvailable() {
  return typeof WebSocket === 'function';
}

/**
 * 合成一段文本。
 * @returns {Promise<{pcm: Buffer, sampleRate: number, ms: number, firstChunkMs: number, connectMs: number}>}
 */
function synthesize(options) {
  const {
    apiKey,
    text,
    host = DEFAULT_HOST,
    model = DEFAULT_MODEL,
    voice = DEFAULT_VOICE,
    sampleRate = DEFAULT_SAMPLE_RATE,
    volume = 55,
    rate = 1,
    pitch = 1,
    instruction,
    onChunk,
    signal,
    timeoutMs = 30000,
  } = options || {};

  if (!validHost(host)) return Promise.reject(new Error('请在语音设置中填写百炼业务空间的域名，不含协议和路径'));
  if (!apiKey) return Promise.reject(new Error('缺少百炼 API Key'));
  if (!text || !String(text).trim()) return Promise.reject(new Error('没有要合成的文本'));
  if (!wsAvailable()) return Promise.reject(new Error('当前运行时没有 WebSocket（需要 Node 22+ / Electron 35+）'));
  if (signal?.aborted) return Promise.reject(signal.reason);

  const url = `wss://${host}/api-ws/v1/inference`;
  const taskId = 'whale-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const chunks = [];
    let connectMs = 0;
    let firstChunkMs = 0;
    let settled = false;
    let ws;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      try { ws && ws.close(); } catch {}
      if (error) reject(error);
      else resolve(value);
    };

    const cancel = () => finish(signal.reason);
    const timer = setTimeout(() => finish(new Error('百炼语音合成超时')), timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });

    try {
      ws = new WebSocket(url, { headers: { Authorization: 'bearer ' + apiKey } });
    } catch (error) {
      finish(error);
      return;
    }
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      connectMs = Date.now() - startedAt;
      ws.send(JSON.stringify({
        header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
        payload: {
          task_group: 'audio',
          task: 'tts',
          function: 'SpeechSynthesizer',
          model,
          parameters: { text_type: 'PlainText', voice, format: 'pcm', sample_rate: sampleRate, volume, rate, pitch,
            ...(instruction ? { instruction } : {}) },
          input: {},
        },
      }));
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        const name = message && message.header && message.header.event;
        if (name === 'task-started') {
          ws.send(JSON.stringify({
            header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: { text: String(text) } },
          }));
          ws.send(JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          }));
        } else if (name === 'task-failed') {
          const header = message.header || {};
          finish(new Error('百炼语音合成失败：' + (header.error_message || header.error_code || '未知错误')));
        } else if (name === 'task-finished') {
          const pcm = Buffer.concat(chunks);
          if (!pcm.length) { finish(new Error('百炼没有返回音频')); return; }
          finish(null, {
            pcm,
            sampleRate,
            ms: Math.round(pcm.length / 2 / sampleRate * 1000),
            firstChunkMs,
            connectMs,
          });
        }
        return;
      }
      const buffer = Buffer.from(event.data);
      if (!buffer.length) return;
      if (!firstChunkMs) firstChunkMs = Date.now() - startedAt;
      chunks.push(buffer);
      if (onChunk) { try { onChunk(buffer, firstChunkMs); } catch {} }
    };

    ws.onerror = () => finish(new Error('百炼语音连接失败（检查网络、Key 与 workspace 域名）'));
    ws.onclose = (event) => {
      if (!settled) finish(new Error('百炼语音连接中断：' + (event.code || '') + ' ' + (event.reason || '')));
    };
  });
}

/** PCM(16 bit 单声道) → WAV 容器 */
function pcmToWav(pcm, sampleRate = DEFAULT_SAMPLE_RATE) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

module.exports = { validHost, synthesize, pcmToWav, wsAvailable, DEFAULT_HOST, DEFAULT_MODEL, DEFAULT_VOICE, DEFAULT_SAMPLE_RATE };

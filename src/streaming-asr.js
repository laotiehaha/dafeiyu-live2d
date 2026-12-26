'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

// 流式识别只服务「暂定」气泡：小声学模型出字快，但标点、数字、专名都不如整句 SenseVoice。
// 最终文本永远来自 createLocalAsr（整句解码），这里的结果一律不提交。
const STREAM_LABEL = 'sherpa-onnx 流式 Zipformer';

function createStreamingAsr({ python, log = () => {}, modelDir = '', threads = 2, onPartial = () => {} }) {
  let child = null, lines = null, ready = false, starting = null, retryAt = 0, ended = false;
  const opt = { modelDir, threads };
  const valueOf = (name) => (typeof opt[name] === 'function' ? opt[name]() : opt[name]);

  function write(text) {
    if (!child?.stdin.writable || ended) return;
    try { child.stdin.write(text); } catch { /* 进程刚退出，丢掉这一块 */ }
  }

  function stop() {
    const proc = child;
    child = null;
    ended = false;
    ready = false;
    starting = null;
    lines?.close();
    lines = null;
    if (!proc) return;
    try { proc.stdin.end(); } catch { /* already closed */ }
    try { proc.kill(); } catch { /* already gone */ }
  }

  function fail(reason) {
    if (!child) return;
    log(`${STREAM_LABEL} 不可用：${reason}，暂定文字停用`);
    retryAt = Date.now() + 30000; // 半分钟内不再反复拉起，避免拖慢录音
    stop();
  }

  function start() {
    if (ready) return Promise.resolve(true);
    if (starting) return starting;
    if (Date.now() < retryAt) return Promise.resolve(false);
    const dir = String(valueOf('modelDir') || '').trim();
    const thr = Number(valueOf('threads'));
    const args = ['-B', path.join(__dirname, '..', 'scripts', 'transcribe-local.py'), '--stream', '--threads', String(Number.isFinite(thr) && thr > 0 ? Math.round(thr) : 2)];
    if (dir) args.push('--stream-model-dir', dir);
    let proc;
    try {
      proc = spawn(python(), args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      retryAt = Date.now() + 30000;
      return Promise.resolve(false);
    }
    child = proc;
    ended = false;
    lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    const timer = setTimeout(() => fail('加载超时'), 15000);
    timer.unref?.();
    starting = new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        starting = null;
        resolve(ok);
      };
      lines.on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.type === 'ready') {
          ready = true;
          log(`${STREAM_LABEL} 就绪 ${message.loadMs} ms`);
          done(true);
          return;
        }
        if (message.type === 'partial' && ready) onPartial(String(message.text || ''));
      });
      proc.on('error', (error) => { fail(error.message); done(false); });
      proc.on('exit', () => { fail('进程已退出'); done(false); });
      // 管道对端关闭时 write 会异步抛 EPIPE；没有监听就会把主进程带崩。
      proc.stdin.on('error', () => { fail('写入失败'); done(false); });
      proc.stderr.on('data', (chunk) => { log(`${STREAM_LABEL}: ` + String(chunk).trim().slice(0, 300)); });
    });
    return starting;
  }

  return {
    warm() { return start(); },
    reset() { write(JSON.stringify({ type: 'reset' }) + '\n'); },
    push(pcm) {
      const audio = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm);
      if (audio.length < 4 || audio.length % 4) return;
      if (!ready) { void start(); return; }
      ended = false;
      write(JSON.stringify({ type: 'chunk', pcm: audio.toString('base64') }) + '\n');
    },
    end() { write(JSON.stringify({ type: 'end' }) + '\n'); ended = true; },
    stop,
    get ready() { return ready; },
  };
}

module.exports = { createStreamingAsr, STREAM_LABEL };

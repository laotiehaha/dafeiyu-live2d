'use strict';

// 识别气泡的三态与「短停顿 / 真正句尾 / 长时间无声」分支（R2-01）。
// 这里只放纯逻辑：主进程决定什么时候改气泡、什么时候等、什么时候提交。

const GAP_MS = 700;      // 一段识别结果之后，这么久内又出现语音，视为同一句里的短停顿
const IDLE_MS = 2500;    // 这么久没再听到声音，视为说完了
const SENTENCE_END = /[。！？!?…]$/;

// 气泡三态：正在听 → 暂定 → 识别到。暂定文字只显示，不提交。
function bubbleText(state, text = '') {
  if (state === 'partial') return text ? `暂定：${text}` : '正在听…';
  if (state === 'final') return text ? `识别到：${text}` : '识别到语音';
  if (state === 'failed') return text || '没有识别到语音，请再试一次';
  return '正在听…';
}

// 短停顿后接上的新片段：中文直接拼，英文/数字之间留一个空格；标点相同则不重复。
function mergeSegment(previous, next) {
  const left = String(previous || '').trim();
  const right = String(next || '').trim();
  if (!left) return right;
  if (!right) return left;
  if (/[，,。！？!?…；;：:、]$/.test(left)) return left + right;
  if (/^[A-Za-z0-9]/.test(right)) return `${left} ${right}`;
  return left + right;
}

function endsSentence(text) {
  return SENTENCE_END.test(String(text || '').trim());
}

// 拿到一段识别结果后怎么走：
//   wait   —— 短停顿，继续攒着，等下一段（或等够 GAP_MS）
//   submit —— 真正句尾，提交这一句
//   idle   —— 长时间无声，提交并回到待机
function pauseBranch({ resumed = false, waitedMs = 0, silenceMs = 0, hasPending = true, gapMs = GAP_MS, idleMs = IDLE_MS } = {}) {
  if (silenceMs >= idleMs && hasPending) return 'idle';
  if (resumed) return 'wait';
  if (waitedMs < gapMs) return 'wait';
  return 'submit';
}

// 是否值得把这次暂定文字画到气泡上：短时间内同一段文字重复就跳过。
function shouldPaintPartial(previous, next, sinceMs, minGapMs = 250) {
  const text = String(next || '').trim();
  if (!text) return false;
  if (text === previous) return false;
  if (!previous && sinceMs < 0) return true;
  return sinceMs >= minGapMs;
}

module.exports = { GAP_MS, IDLE_MS, bubbleText, mergeSegment, endsSentence, pauseBranch, shouldPaintPartial };

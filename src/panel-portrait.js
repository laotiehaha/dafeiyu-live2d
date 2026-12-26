'use strict';

// 与表演页共用情绪名称。浏览立绘完全在管理器内完成，不调用舞台或修改聊天心情。
(() => {
  const button = document.getElementById('changePortrait');
  const label = document.getElementById('portraitMood');
  const moods = new Map(Array.from(document.getElementById('chatPerformanceMood').options,
    option => [option.value, option.textContent.trim()]));
  const key = 'manager.portraits.seen';
  let seen = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) seen = [...new Set(saved.filter(id => moods.has(id)))];
  } catch { /* 无法读取本机记录时，从新一轮开始。 */ }

  async function next() {
    const last = seen.at(-1);
    // 缺图时跳过，旧图一直保留到新图解码完成。只剩上一张可用时仍能正常打开。
    while (moods.size) {
      const others = [...moods.keys()].filter(id => id !== last);
      const unseen = others.filter(id => !seen.includes(id));
      const choices = unseen.length ? unseen : others;
      const id = choices.length ? choices[Math.floor(Math.random() * choices.length)] : last;
      const image = new Image();
      image.alt = '';
      image.draggable = false;
      image.src = id === 'playful' ? '../assets/manager-whale.png' : '../assets/portraits/' + id + '.webp';
      try { await image.decode(); } catch { moods.delete(id); continue; }

      button.parentElement.querySelector('img').replaceWith(image);
      label.textContent = moods.get(id);
      button.hidden = moods.size < 2;
      if (!unseen.length) seen = [];
      seen.push(id);
      try { localStorage.setItem(key, JSON.stringify(seen)); } catch { /* 本次打开仍可切换。 */ }
      return;
    }
    button.hidden = true;
  }

  // 连点按顺序处理，避免稍晚完成的旧图覆盖新图。
  let pending = next();
  button.addEventListener('click', () => { pending = pending.then(next); });
})();

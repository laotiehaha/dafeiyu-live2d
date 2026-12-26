'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async ({ root, panel, stage, read, capture, report, until, delay }) => {
  const js = code => read(panel, code);
  const id = key => 'document.getElementById(' + JSON.stringify(key) + ')';
  const click = key => js(id(key) + '.click();void 0');
  const expect = (expr, title) => until(() => js(expr), title, 7000);
  const menu = () => global.qaShell.menu(true);
  const menuItem = (...labels) => labels.reduce((m, label) => {
    const found = (m.submenu || m).items.find(i => i.label === label);
    assert(found, 'missing context menu item ' + label);
    return found;
  }, menu());
  const shot = async file => {
    await delay(170);
    await capture(panel, path.join(root, file + '.png'));
  };

  await expect("!document.querySelector('#onTop').disabled && !document.querySelector('#saveVoice').disabled && !document.querySelector('#chatAfterglowPreview').disabled", 'settings loaded');
  const portrait = "document.querySelector('.portrait img')";
  const visibleMood = id('portraitMood') + '.textContent';
  const getMood = () => js(visibleMood);
  const ready = () => expect(portrait + '.naturalWidth > 250 && ' + visibleMood, 'portrait loaded');
  await ready();
  assert(await js(id('pagePet') + '.checked'));
  const emotions = await js("Array.from(document.querySelector('#chatPerformanceMood').options,o=>[o.value,o.textContent.trim()])");
  assert.equal(emotions.length, 16);
  const seen = new Set();
  const sources = new Set();
  const { takeNames } = require('./src/chat-acting');
  assert.deepEqual(emotions.map(([key]) => key).sort(), Object.keys(takeNames).sort());
  for (let i = 0; i < emotions.length; i++) {
    const mood = await getMood();
    const src = await js(portrait + '.src');
    const [key] = emotions.find(([,name]) => name === mood);
    assert(src.endsWith(key === 'playful' ? '/manager-whale.png' : '/portraits/' + key + '.webp'));
    assert(!seen.has(mood) && !sources.has(src), 'no repeats in one round');
    seen.add(mood);
    sources.add(src);
    if (i === 2 || i === emotions.length - 1) {
      // Recreate the document with the same on-disk Electron profile, mid-round and at the boundary.
      await panel.webContents.loadURL(panel.webContents.getURL());
      await ready();
    } else {
      await click('changePortrait');
    }
    await expect(visibleMood + '!==' + JSON.stringify(mood), 'different portrait after click or reload');
  }
  await expect("!document.querySelector('#onTop').disabled && !document.querySelector('#saveVoice').disabled && !document.querySelector('#chatAfterglowPreview').disabled", 'settings after reload');
  const initial = await getMood();
  await js("for (let n=0;n<5;n++) document.getElementById('changePortrait').click();void 0");
  await expect("JSON.parse(localStorage.getItem('manager.portraits.seen')).length===6", 'rapid portrait changes');
  const selected = await getMood();
  assert.notEqual(selected,initial);
  report('PASS 16 distinct portraits, reload mid-round and at boundary, five quick clicks');
  const all = await js("Array.from(document.querySelectorAll('.page-choice'), e=>e.id)");
  assert.equal(all.length, 11);
  const overflow = [];
  const cfg = key => js("window.petCfg.get().then(({cfg})=>cfg[" + JSON.stringify(key) + "])");
  const auto = ['chatAfterglow','chatActingVariation','chatCadence','chatLife','chatMotionVariation','chatExpressionHints','chatExpressiveBeats','chatPresenceMotion','cosyVoiceProsody'];
  for (const key of auto) {
    assert.equal(await cfg(key), true, key);
    assert.equal(await js(id(key) + ' === null'), true, 'no experiment checkbox ' + key);
  }
  assert.equal(await js("new Set([...document.querySelectorAll('[id]')].map(e=>e.id)).size === document.querySelectorAll('[id]').length"), true);
  await expect(id('petVisibility') + ".textContent==='桌面显示中'", 'pet visibility on initial load');
  assert.equal(await js("document.querySelectorAll('#chatPage details, #chatPage input[type=checkbox]').length"), 0);
  assert.equal(await js("document.querySelector('#proactiveEnabled').checked || document.querySelector('#screenEnabled').checked"), false);
  assert.equal(await js("document.querySelector('#chatPersona').closest('.page').id"), 'personaPage');
  assert.equal(await js("document.querySelector('#ttsEngine').closest('.page').id"), 'voicePage');
  assert.equal(await js("document.querySelector('#asrEngine').closest('.page').id"), 'voicePage');
  assert.equal(await js("document.querySelector('#chatVendor').closest('.page').id"), 'settingsPage');
  const layout = async (width, key) => {
    const issues = await js(`(() => {
      const pages = [...document.querySelectorAll('.page:not([hidden])')];
      if (pages.length !== 1 || pages[0].id !== document.querySelector('.page-choice:checked').getAttribute('aria-controls')) return ['wrong page'];
      const nav = document.querySelector('.page-nav');
      const nodes = [nav, pages[0], ...pages[0].querySelectorAll('button, .field, .pref, .group, .subnav, .memory-grid, .schedule-grid, .save-strip, .identity-actions')];
      return nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
        .map(el => (el.id || el.className || el.tagName) + ':' + (el.scrollWidth - el.clientWidth));
    })()`);
    if (issues.length) overflow.push([width, key, issues]);
  };
  for (const [w, h] of [[1080, 760], [640, 460]]) {
    panel.setSize(w, h);
    await delay(120);
    for (const key of all) {
      await js('document.querySelector("label[for=' + key + ']").click();void 0');
      await delay(45);
      await layout(w, key);
      if (w === 1080 && key === 'pagePet') {
        const extra = await js("document.querySelector('#petPage').scrollHeight-document.querySelector('#petPage').clientHeight");
        report('Home below fold ' + extra);
        assert(extra <= 1,'home fits default window');
      }
      if (w === 1080 || ['pagePet','pageChat','pageVoice','pagePerformance'].includes(key)) await shot(key + w);
      const tabs = await js("Array.from(document.querySelectorAll('.page:not([hidden]) .subnav button'),e=>e.getAttribute('aria-controls'))");
      for (const tab of tabs) {
        await js('document.querySelector(\'.subnav button[aria-controls="' + tab + '"]\').click();void 0');
        await delay(40);
        await layout(w, tab);
        if (w === 1080) await shot(tab);
      }
      if (tabs.length) await js('document.querySelector(".page:not([hidden]) .subnav button").click();void 0');
    }
  }
  report('LAYOUT ' + JSON.stringify(overflow));
  report('MENU ' + menu().items.map(i => i.label).join(' '));
  assert.equal(menuItem('外观与互动','窗口置顶').checked, true);
  menuItem('打开对话页…').click();
  await expect(id('pageChat') + '.checked && document.activeElement.id==="chatText"', 'chat menu');
  menuItem('设置与工具','运行诊断…').click();
  await expect(id('pageSettings') + '.checked && !' + id('diagnosticsSetup') + '.hidden', 'diagnostics menu');
  menuItem('桌宠管理器…').click();
  await expect(id('pagePet') + '.checked', 'home menu');
  assert.equal(await getMood(), selected, 'visiting another page keeps the same portrait');
  const select = (key, value) => js(id(key) + '.value=' + JSON.stringify(value) + ';' + id(key) + '.dispatchEvent(new Event("change"));void 0');
  const waitReady = () => expect("!document.getElementById('petToggle').disabled", 'pet controls ready');
  await waitReady();
  await click('onTop');
  await until(() => !stage.isAlwaysOnTop(), 'top off');
  assert.equal(menuItem('外观与互动', '窗口置顶').checked, false);
  menuItem('外观与互动','窗口置顶').click();
  await expect(id('onTop') + '.checked', 'top menu sync');
  assert(stage.isAlwaysOnTop());
  menuItem('外观与互动','智能穿透').click();
  await expect('!' + id('smart') + '.checked', 'smart menu sync');
  await waitReady();
  await select('bubblePos','bottom');
  await until(async () => await cfg('bubblePos') === 'bottom','bubble saved');
  await waitReady();
  menuItem('外观与互动','尺寸','大（480 × 860）').click();
  await expect(id('r') + '.value==="860"', 'size sync');
  await click('reset');
  await expect(id('sizeVal') + '.textContent==="380 × 680"', 'reset size');
  await select('petCursorMode', 'off');
  await expect(id('petCursorRange') + '.hidden', 'nearby range hidden');
  await waitReady();
  menuItem('隐藏桌宠').click();
  await expect(id('petToggle') + '.textContent==="显示桌宠"', 'visibility sync');
  await waitReady();
  await click('petToggle');
  await expect(id('petVisibility') + '.textContent==="桌面显示中"', 'visible');
  assert(stage.isVisible());
  report('PASS home controls share visibility, size, toggles and position with the tray');
  await js("document.querySelector('#petPage [data-page=pageChat]').click();void 0");
  await expect(id('pageChat') + '.checked && document.activeElement.id==="chatText"', 'home chat');
  await js("document.querySelector('#chatText').value='你真棒';document.querySelector('#chatSend').requestSubmit();void 0");
  await expect("document.querySelector('#chatLog').textContent.includes('嘿嘿，谢谢主人。')", 'fixture chat shown');
  await expect("document.querySelector('#chatStop').disabled", 'chat settled');
  assert(await js("document.querySelector('#performancePage #chatPerformanceInfo').textContent.includes('兴奋')"));
  assert(await js("!document.querySelector('#chatPage').innerText.includes('预设')"));
  await layout(640, 'chatHistory');
  panel.setSize(1080,760);
  await shot('chatHistory');
  await click('pagePerformance');
  await shot('actingHistory');
  await click('pageChat');
  await js("document.querySelector('#chatPage [data-page=pageSettings]').click();void 0");
  assert(await js("!document.querySelector('#modelSetup').hidden && document.querySelector('#pageSettings').checked"));
  report('PASS independent chat with local fixture, performance summary on its own page and direct model settings');
  await js("document.querySelector('[aria-controls=stageSetup]').click();void 0");
  const beforeStage = await cfg('stagePort');
  const draft = beforeStage === 61001 ? 61002 : 61001;
  await select('stagePort', draft);
  menuItem('语音播报','语音设置…').click();
  await expect(id('pageVoice') + '.checked', 'voice menu link');
  const volumeMenu = menuItem('语音播报').submenu.items.find(i => i.label.startsWith('音量'));
  volumeMenu.submenu.items.find(i => i.label === '70%').click();
  await expect(id('voiceVolume') + '.value==="70"', 'menu volume sync');
  await select('voiceVolume', 46);
  await click('saveVoice');
  await expect("!document.querySelector('#voicePage [data-restart]').hidden", 'saved voice');
  assert.equal(await cfg('stagePort'), beforeStage);
  assert.equal(await cfg('voiceVolume'), .46);
  await select('voiceVolume', 23);
  await click('pageSettings');
  assert.equal(await js(id('stagePort') + '.valueAsNumber'), draft);
  await click('save');
  await expect("!document.querySelector('#stageSetup [data-restart]').hidden", 'saved stage');
  assert.equal(await cfg('stagePort'), draft);
  assert.equal(await cfg('voiceVolume'), .46);
  await click('pageVoice');
  assert.equal(await js(id('voiceVolume') + '.value'), '23');
  assert.equal(await cfg('cosyVoiceProsody'),true);
  assert.equal(await cfg('screenEnabled'),false);
  assert.equal(await js(id('proactiveEnabled') + '.checked'),false);
  report('PASS voice and stage saves keep unrelated drafts and access choices untouched');
  assert.deepEqual(overflow, []);
};

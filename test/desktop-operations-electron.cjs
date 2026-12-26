'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { dialog, shell } = require('electron');

module.exports = async ({ root, panel, stage, read, until, report, state, send, desktopModelInputs }) => {
  const qa = global.__qaDesktopOperations;
  const fixture = path.join(root, 'desktop-fixture');
  const search = path.join(fixture, 'search'), drafts = path.join(fixture, 'drafts');
  for (const dir of [search, drafts]) fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(fixture, 'FixtureApp.exe');
  fs.writeFileSync(exe, 'fixture');
  fs.writeFileSync(path.join(search, 'PRIVATE_FILENAME.txt'), 'DO_NOT_READ_FILE_BODY');
  let chosen, approve = async () => ({ response: 1 });
  const opened = [], reviews = [];
  const original = [dialog.showOpenDialog, dialog.showMessageBox, shell.openPath];
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    if (options.title !== '保存桌宠草稿') return { response: 0 };
    reviews.push(options);
    return approve();
  };
  shell.openPath = async file => { opened.push(file); return ''; };
  const menu = label => qa.menu().submenu.find(item => item.label === label);
  const ask = async input => {
    await until(() => read(panel, "!document.getElementById('chatSendButton').disabled"), 'chat ready');
    const before = (await state()).historyRevision;
    await send(input);
    return until(async () => {
      const s = await state();
      return !s.active && s.historyRevision > before && s.history.at(-2)?.content === input ? s.history.at(-1).content : null;
    }, 'desktop local receipt', 40000);
  };
  try {
    await read(panel, 'window.petCfg.save({chatSpeech:true,chatAfterglow:false})');
    await read(stage, `window.qaDesktopAudio=0;const beforeDesktop=window.Audio;window.Audio=function(...args){const a=new beforeDesktop(...args);a.addEventListener('playing',()=>window.qaDesktopAudio++,{once:true});return a};window.Audio.prototype=beforeDesktop.prototype;void 0`);
    assert.equal(menu('开启受限桌面操作').checked, false);
    assert.match(await ask('桌面操作 打开 FixtureApp'), /先从桌宠托盘菜单开启/);
    chosen = exe; await menu('授权一个应用…').click();
    chosen = search; await menu('授权查找目录…').click();
    chosen = drafts; await menu('授权草稿目录…').click();
    await menu('开启受限桌面操作').click({ checked: true });
    assert.match(await ask('桌面操作 打开 FixtureApp'), /已请求 Windows 打开/);
    assert.deepEqual(opened, [exe]);
    const found = await ask('桌面操作 查找 PRIVATE_FILENAME');
    assert.match(found, /PRIVATE_FILENAME\.txt/);
    assert.doesNotMatch(found, /DO_NOT_READ_FILE_BODY/);
    report('PASS tray authorizes explicit scopes; disabled and exact launch routes behave correctly; search returns names only');
    const target = path.join(drafts, '交付稿.md'), body = 'PRIVATE_DRAFT_PAYLOAD';
    assert.match(await ask('桌面操作 草稿 交付稿：' + body), /交付稿\.md/);
    assert.equal(fs.existsSync(target), false);
    assert.match(await ask('桌面操作 确认保存'), /草稿已保存/);
    assert.equal(fs.readFileSync(target, 'utf8'), body);
    assert.equal(reviews[0].defaultId, 0);
    assert(reviews[0].detail.includes(target) && reviews[0].detail.includes(body));
    assert.match(await ask('桌面操作 确认保存'), /没有仍有效/);

    await ask('桌面操作 草稿 不应保存：PRIVATE_LATE_PAYLOAD');
    let accept;
    approve = () => new Promise(resolve => { accept = resolve; });
    const late = ask('桌面操作 确认保存');
    await until(() => accept, 'native approval waiting');
    await menu('撤销草稿授权').click();
    assert(reviews.at(-1).signal.aborted);
    accept({ response: 1 });
    assert.match(await late, /没有保存/);
    assert.deepEqual(fs.readdirSync(drafts), ['交付稿.md']);
    assert.equal(await read(stage, 'window.qaDesktopAudio'), 0);
    assert.equal(desktopModelInputs.length, 0);
    assert.equal(qa.history().length, 0);
    await ask('calm');
    assert.equal(desktopModelInputs.length, 1);
    assert.doesNotMatch(JSON.stringify(desktopModelInputs), /PRIVATE_|交付稿|desktop-fixture/);
    assert.doesNotMatch(JSON.stringify(qa.history()), /PRIVATE_|交付稿|桌面操作/);
    report('PASS exact native draft review, one-time save and revocation during approval; zero model, TTS and archive exposure');
  } finally {
    [dialog.showOpenDialog, dialog.showMessageBox, shell.openPath] = original;
  }
};

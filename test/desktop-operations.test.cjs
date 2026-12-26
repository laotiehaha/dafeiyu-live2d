'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDesktopOperations, parseDesktopOperation } = require('../src/desktop-operations');
const { routeCapability, executeCapability } = require('../src/chat-capabilities');

function fixture(t) {
  const base = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, 'whale-desktop-'));
  let ops;
  t.after(() => {
    ops?.close();
    const resolved = fs.realpathSync.native(dir);
    assert.equal(path.dirname(resolved), base);
    assert(path.basename(resolved).startsWith('whale-desktop-'));
    fs.rmSync(resolved, { recursive: true });
  });
  const search = path.join(dir, 'search'), drafts = path.join(dir, 'drafts'), outside = path.join(dir, 'outside');
  for (const item of [search, drafts, outside]) fs.mkdirSync(item);
  const exe = path.join(dir, 'Fixture.exe');
  fs.writeFileSync(exe, 'fixture');
  let now = 100, approve = async () => true;
  const launches = [], previews = [];
  ops = createDesktopOperations({ file: path.join(dir, 'scope.sqlite'), now: () => now,
    async openApp(target) { launches.push(target); return ''; },
    async approveDraft(args) { previews.push(args); return approve(args); },
  });
  const run = (text, signal = new AbortController().signal) => ops.run(parseDesktopOperation('桌面操作 ' + text), signal);
  return { dir, search, drafts, outside, exe, launches, previews, ops, run, advance: ms => { now += ms; }, approval: fn => { approve = fn; } };
}

test('opens only the native-selected app by exact name, without arguments; changes and removal fence the old selection', async t => {
  const f = fixture(t);
  f.ops.addApp(f.exe);
  assert.match((await f.run('打开 fixture')).text, /开启/);
  f.ops.setEnabled(true);
  for (const command of ['打开 C:/Fixture.exe', '打开 Fixture.exe --arg', '打开 Unknown', '打开 ../Fixture']) {
    assert.equal((await f.run(command)).status, 'clarify');
  }
  assert.deepEqual(f.launches, []);
  assert.equal((await f.run('打开 fixture.exe')).status, 'applied');
  assert.deepEqual(f.launches, [f.exe]);
  fs.appendFileSync(f.exe, 'updated');
  assert.equal((await f.run('打开 fixture')).status, 'clarify');
  f.ops.addApp(f.exe);
  f.ops.removeApp(f.exe);
  assert.equal((await f.run('打开 fixture')).status, 'clarify');
  assert.equal(f.launches.length, 1);
});

test('name search stays within the selected tree, skips hidden entries, and never returns contents', async t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.search, 'nested'));
  fs.writeFileSync(path.join(f.search, 'nested', '合同.md'), 'PRIVATE_FILE_CONTENT');
  fs.writeFileSync(path.join(f.search, '.合同.md'), 'hidden');
  fs.writeFileSync(path.join(f.outside, '外部合同.md'), 'outside');
  f.ops.setDirectory('search', f.search);
  f.ops.setEnabled(true);
  const result = await f.run('查找 合同');
  assert.match(result.text, /nested[\\/]合同\.md/);
  assert.doesNotMatch(result.text, /PRIVATE_FILE_CONTENT|外部合同|\.合同/);
  assert.equal((await f.run('查找 ../合同')).status, 'clarify');
  f.ops.setDirectory('search', null);
  assert.equal((await f.run('查找 合同')).status, 'clarify');
});

test('name search cannot traverse or authorize a junction to a different directory', async t => {
  const f = fixture(t), junction = path.join(f.search, '外部链接');
  fs.writeFileSync(path.join(f.outside, '外部合同.md'), 'fixture');
  try { fs.symlinkSync(f.outside, junction, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('fixture cannot create a junction in this sandbox'); throw error; }
  assert.throws(() => f.ops.setDirectory('search', junction));
  f.ops.setDirectory('search', f.search);
  f.ops.setEnabled(true);
  assert.doesNotMatch((await f.run('查找 合同')).text, /外部合同/);
});

test('draft stages exact text and path, asks through the native gate once and never overwrites', async t => {
  const f = fixture(t);
  f.ops.setDirectory('drafts', f.drafts);
  f.ops.setEnabled(true);
  const target = path.join(f.drafts, '测试稿.md');
  const body = '# 标题\n- 第一条\n- 第二条';
  assert.match((await f.run('草稿 测试稿：' + body)).text, /测试稿\.md/);
  assert(!fs.existsSync(target));
  assert.equal((await f.run('确认保存？')).status, 'read');
  assert.deepEqual(f.previews, []);
  assert.equal((await f.run('确认保存')).status, 'applied');
  assert.equal(f.previews[0].target, target);
  assert.equal(f.previews[0].body, body);
  assert.equal(fs.readFileSync(target, 'utf8'), body);
  assert.equal((await f.run('确认保存')).status, 'clarify');
  await f.run('草稿 测试稿：覆盖尝试');
  assert.match((await f.run('确认保存')).text, /原文件未动/);
  assert.equal(fs.readFileSync(target, 'utf8'), body);
  for (const name of ['../外部', 'NUL', 'a.md', '路径/稿']) assert.equal((await f.run('草稿 ' + name + '：内容')).status, 'clarify');
});

test('cancel, deadline, scope replacement, folder substitution and late dialog replies cannot write', async t => {
  const f = fixture(t);
  f.ops.setDirectory('drafts', f.drafts);
  f.ops.setEnabled(true);
  const offer = () => f.run('草稿 新稿：内容');
  (await offer()).onAborted();
  assert.equal((await f.run('确认保存')).status, 'clarify');
  await offer(); await f.run('取消');
  assert.equal((await f.run('确认保存')).status, 'clarify');
  await offer(); f.advance(120_000);
  assert.equal((await f.run('确认保存')).status, 'clarify');
  await offer(); f.ops.setDirectory('drafts', f.outside);
  assert.equal((await f.run('确认保存')).status, 'clarify');
  await offer();
  f.approval(async () => false);
  assert.match((await f.run('确认保存')).text, /没有保存/);
  await offer();
  let accept;
  f.approval(() => new Promise(resolve => { accept = resolve; }));
  const late = f.run('确认保存');
  assert.equal(typeof accept, 'function');
  f.ops.clear();
  assert(f.previews.at(-1).signal.aborted);
  accept(true);
  assert.match((await late).text, /没有保存/);
  await offer();
  fs.rmdirSync(f.outside);
  fs.mkdirSync(f.outside);
  assert.equal((await f.run('确认保存')).status, 'clarify');
  assert.deepEqual(fs.readdirSync(f.outside), []);
  assert.deepEqual(fs.readdirSync(f.drafts), []);
});

test('desktop namespace is deterministic including invalid input and rejects voice without invoking the service', async () => {
  const input = '桌面操作草稿 测试：本机数据';
  assert.equal(parseDesktopOperation(input).body, '本机数据');
  assert.equal(parseDesktopOperation('普通对话里的桌面操作'), null);
  const services = { desktopInput: 'voice', signal: new AbortController().signal,
    desktopOps: { read: () => ({ enabled: true }), run: () => assert.fail('voice operation must not execute') } };
  assert.equal(routeCapability('桌面操作 没匹配的指令', services).id, 'desktopOps');
  const result = await executeCapability(routeCapability(input, services), services);
  assert.match(result.text, /文字输入/);
});

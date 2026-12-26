'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TTL = 120_000;
const MAX_APPS = 6;
const MAX_VISITS = 2500;
const MAX_DEPTH = 4;
const MAX_RESULTS = 5;
const MAX_BODY = 600;
const badChars = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const controlsInBody = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const windows = process.platform === 'win32';
const comparable = value => windows ? value.toLowerCase() : value;
const samePath = (a, b) => comparable(path.normalize(a)) === comparable(path.normalize(b));
const localAbsolute = value => typeof value === 'string' && !badChars.test(value) && path.isAbsolute(value) &&
  (windows ? /^[a-z]:[\\/]/iu.test(value) && !value.slice(2).includes(':') : !/^\/\//u.test(value));
const label = value => value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '�');
const response = (status, text) => ({ status, text });
const reject = text => response('clarify', '主人，' + text);
const help = '主人，可以说「桌面操作 打开 notepad」「桌面操作 查找 合同」「桌面操作 草稿 备忘：正文」。权限在托盘的「桌面操作」里设置。';

function parseDesktopOperation(input) {
  const match = /^桌面操作[\s:：]*([\s\S]*)$/u.exec(input.trim());
  if (!match) return null;
  const verb = (match[1] || '').trim();
  if (!verb || verb === '权限' || verb === '查看权限') return { action: 'scope' };
  if (/^确认保存(?:草稿)?[。！!]?$/u.test(verb)) return { action: 'confirm' };
  if (/^(?:取消|放弃)(?:草稿)?[。！!]?$/u.test(verb)) return { action: 'cancel' };
  const draft = /^草稿\s*([^:：\r\n]+)[:：]([\s\S]+)$/u.exec(verb);
  if (draft) return { action: 'draft', title: draft[1].trim(), body: draft[2].trim() };
  const query = /^(打开|查找)\s*([^\r\n]+)$/u.exec(verb);
  if (query) return { action: query[1] === '打开' ? 'open' : 'find', query: query[2].trim() };
  return { action: 'help' };
}

function inspect(target, kind) {
  if (!localAbsolute(target)) throw Error('desktop-path');
  const canonical = fs.realpathSync.native(target);
  if (!localAbsolute(canonical) || !samePath(target, canonical)) throw Error('desktop-link');
  const st = fs.lstatSync(canonical, { bigint: true });
  if (st.isSymbolicLink() || !(kind === 'app' ? st.isFile() && /\.exe$/iu.test(canonical) : st.isDirectory())) throw Error('desktop-kind');
  return { path: canonical, identity: `${st.dev}:${st.ino}${kind === 'app' ? ':' + st.size + ':' + st.mtimeNs : ''}` };
}
function check(record, kind) {
  if (!record) return null;
  try {
    const item = inspect(record.path, kind);
    return item.identity === record.identity ? item.path : null;
  } catch { return null; }
}
function validDraftName(value) {
  return typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u.test(value) &&
    !/[ .]$/u.test(value) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/iu.test(value);
}
const safeQuery = value => value && [...value].length <= 80 && !badChars.test(value) && !/[\\/:*?"<>|]/u.test(value) && !value.startsWith('.');
const leaf = value => label(path.basename(value));
const nameFor = value => leaf(value).replace(/\.exe$/iu, '');

function findNames(root, query) {
  const queue = [{ directory: root, depth: 0 }], results = [];
  const needle = query.toLowerCase();
  const deadline = performance.now() + 175;
  let scanned = 0, limited = false, unreadable = false;
  while (queue.length && !limited) {
    const { directory, depth } = queue.shift();
    let handle;
    try {
      if (!samePath(fs.realpathSync.native(directory), directory)) continue;
      handle = fs.opendirSync(directory);
      let item;
      while ((item = handle.readSync())) {
        if (++scanned > MAX_VISITS || performance.now() > deadline) { limited = true; break; }
        if (item.name.startsWith('.') || badChars.test(item.name) || item.isSymbolicLink()) continue;
        const target = path.join(directory, item.name);
        if (item.isDirectory()) {
          if (depth < MAX_DEPTH) queue.push({ directory: target, depth: depth + 1 });
          else limited = 'depth';
        } else if (item.isFile() && item.name.toLowerCase().includes(needle)) {
          if (results.length === MAX_RESULTS) { limited = true; break; }
          results.push(path.relative(root, target));
        }
      }
    } catch { unreadable = true; }
    finally { handle?.closeSync(); }
    if (limited === 'depth') { unreadable = true; limited = false; }
  }
  return { results, limited: limited || unreadable };
}

function createDesktopOperations({ file, now = Date.now, openApp, approveDraft }) {
  const defaults = () => ({ enabled: false, apps: [], search: null, drafts: null });
  const recordOk = value => value && localAbsolute(value.path) && typeof value.identity === 'string';
  let db;
  function database() {
    if (db) return db;
    const { DatabaseSync } = require('node:sqlite');
    const connection = new DatabaseSync(file);
    try { connection.exec('CREATE TABLE IF NOT EXISTS desktop_scope (id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL)'); }
    catch (error) { connection.close(); throw error; }
    return (db = connection);
  }
  function read() {
    try {
      if (!db && !fs.existsSync(file)) return defaults();
      const row = database().prepare('SELECT settings FROM desktop_scope WHERE id=1').get();
      if (!row) return defaults();
      const raw = JSON.parse(row.settings);
      return { enabled: raw.enabled === true, apps: (Array.isArray(raw.apps) ? raw.apps : []).filter(recordOk).slice(0, MAX_APPS),
        search: recordOk(raw.search) ? raw.search : null, drafts: recordOk(raw.drafts) ? raw.drafts : null };
    } catch { return defaults(); }
  }
  let pending, dialogController, epoch = 0;
  function clear() {
    pending = undefined; epoch++;
    dialogController?.abort();
    dialogController = undefined;
  }
  function save(config) {
    clear();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    database().prepare('INSERT INTO desktop_scope(id,settings) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings').run(JSON.stringify(config));
  }
  return {
    clear, read,
    close() { clear(); db?.close(); db = undefined; },
    setEnabled(enabled) { save({ ...read(), enabled: enabled === true }); },
    addApp(value) {
      const config = read(), app = inspect(value, 'app');
      const alias = nameFor(app.path);
      if (!alias || !safeQuery(alias)) throw Error('desktop-alias');
      const index = config.apps.findIndex(entry => comparable(nameFor(entry.path)) === comparable(alias));
      if (index >= 0 && !samePath(config.apps[index].path, app.path)) throw Error('desktop-duplicate');
      if (index < 0 && config.apps.length >= MAX_APPS) throw Error('desktop-limit');
      if (index < 0) config.apps.push(app);
      else config.apps[index] = app;
      save(config);
    },
    removeApp(value) { const config = read(); config.apps = config.apps.filter(entry => entry.path !== value); save(config); },
    setDirectory(kind, value) {
      if (!['search', 'drafts'].includes(kind)) throw Error('desktop-scope');
      save({ ...read(), [kind]: value == null ? null : inspect(value, 'directory') });
    },
    async run(command, signal) {
      signal.throwIfAborted();
      const config = read();
      if (command.action === 'cancel') { clear(); return response('read', '好，主人，草稿提议已撤回。'); }
      if (command.action === 'help') return response('read', help);
      if (command.action === 'scope') {
        const apps = config.apps.map(item => nameFor(item.path));
        return response('read', `桌面操作${config.enabled ? '已开启' : '已关闭'}。应用：${apps.join('、') || '未授权'}；查找目录：${config.search ? leaf(config.search.path) : '未授权'}；草稿目录：${config.drafts ? leaf(config.drafts.path) : '未授权'}。`);
      }
      if (!config.enabled) return reject('请先从桌宠托盘菜单开启「桌面操作」。');
      if (command.action === 'open') {
        if (!safeQuery(command.query)) return reject('只接受已授权的应用名称，请不要输入路径或参数。');
        const alias = comparable(command.query.replace(/\.exe$/iu, ''));
        const app = config.apps.find(item => comparable(nameFor(item.path)) === alias);
        const selected = check(app, 'app');
        if (!selected) return reject('这个应用未获授权，或文件已变化，请在托盘重新选择。');
        signal.throwIfAborted();
        const error = await openApp(selected);
        return error ? reject('Windows 没有接受打开请求。可以检查应用是否仍可运行。') : response('applied', `已请求 Windows 打开「${nameFor(selected)}」。`);
      }
      if (command.action === 'find') {
        if (!safeQuery(command.query)) return reject('请输入普通文件名或一段关键词，不需要路径或通配符。');
        const root = check(config.search, 'directory');
        if (!root) return reject('查找目录未授权或已变化，请在托盘选择。');
        const { results, limited } = findNames(root, command.query);
        return response('read', results.length ? `在「${leaf(root)}」找到：\n${results.map(label).join('\n')}${limited ? '\n已到查找范围或条数上限，结果可能不全。' : ''}`
          : (limited ? '主人，已扫描的范围内没有匹配文件。可以授权更具体的目录再试。' : '主人，在获准的目录里没找到匹配文件。'));
      }
      if (command.action === 'draft') {
        clear();
        const root = check(config.drafts, 'directory');
        if (!root) return reject('草稿目录未授权或已变化，请在托盘选择。');
        if (!validDraftName(command.title) || !command.body || [...command.body].length > MAX_BODY || controlsInBody.test(command.body)) {
          return reject('草稿名用 1–40 个字母、数字或中文，可加空格、下划线或连字符。正文最多 600 字。');
        }
        const target = path.join(root, command.title + '.md');
        const draft = pending = { record: config.drafts, target, body: command.body, expiresAt: now() + TTL };
        return { ...response('read', `拟新建草稿：\n${target}\n说「桌面操作 确认保存」后，在系统窗口核对路径和正文。已有同名文件会保留。`),
          onAborted() { if (pending === draft) clear(); } };
      }
      if (command.action === 'confirm') {
        const draft = pending;
        pending = undefined;
        const valid = () => draft && draft.expiresAt > now() && JSON.stringify(read().drafts) === JSON.stringify(draft.record) &&
          read().enabled && check(draft.record, 'directory');
        if (!valid() || dialogController) return reject('没有仍有效的草稿提议。请重新发起草稿操作。');
        const revision = epoch, controller = dialogController = new AbortController();
        const confirmationSignal = AbortSignal.any([signal, controller.signal]);
        let approved;
        try { approved = await approveDraft({ target: draft.target, body: draft.body, signal: confirmationSignal }); }
        finally { if (dialogController === controller) dialogController = undefined; }
        signal.throwIfAborted();
        if (!approved || confirmationSignal.aborted || revision !== epoch || !valid()) return response('read', '本次没有保存草稿。');
        let fd;
        try {
          fd = fs.openSync(draft.target, 'wx', 0o600);
          if (!valid() || !samePath(fs.realpathSync.native(draft.target), draft.target)) throw Error('desktop-path-changed');
          fs.writeFileSync(fd, draft.body, { encoding: 'utf8' });
        } catch (error) {
          if (error.code === 'EEXIST') return reject('已有同名文件，原文件未动。换个草稿名吧。');
          return reject(fd === undefined ? '没有创建草稿，请检查目录写入权限。' : '草稿没有完整保存，请在目录里核对新文件。');
        } finally { if (fd !== undefined) fs.closeSync(fd); }
        return response('applied', `草稿已保存：\n${draft.target}`);
      }
      return response('read', help);
    },
  };
}

module.exports = { createDesktopOperations, parseDesktopOperation };

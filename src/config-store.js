'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

function parse(text) {
  const value = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('配置格式错误');
  for (const name of ['jingyuRepo','modelDir','pythonPath','voicePrepare','voiceWavDir','dshSessionsDir','moodJson','bridgeUrl']) {
    if (value[name] != null && typeof value[name] !== 'string') throw Error('配置路径格式错误');
  }
  return value;
}

function createStore(file, storage, io = fs) {
  const backup = file + '.bak';
  let cached, stamp;
  function read(refresh = false) {
    const s = io.statSync(file, {bigint:true,throwIfNoEntry:false});
    if (!s) {
      stamp = null;
      if (io.existsSync(backup)) throw Error('配置丢失');
      return null;
    }
    const id = [s.ino,s.size,s.ctimeNs,s.mtimeNs].join('/');
    if (refresh || stamp !== id) {
      const raw = io.readFileSync(file,'utf8');
      parse(raw);
      cached = raw;
      stamp = id;
    }
    return parse(cached);
  }
  function replace(dest, bytes, verify) {
    const tmp = dest + '.' + randomUUID() + '.tmp';
    const fd = io.openSync(tmp, 'wx', 0o600);
    try {
      try { io.writeFileSync(fd,bytes); io.fsyncSync(fd); }
      finally { io.closeSync(fd); }
      const actual = io.readFileSync(tmp);
      if (!actual.equals(Buffer.from(bytes))) throw Error('配置写入不完整');
      verify(actual);
      io.renameSync(tmp,dest);
      stamp = null;
    } finally { try { io.unlinkSync(tmp); } catch {} }
  }
  const decode = bytes => parse(storage.decryptString(bytes));
  function write(value) {
    replace(file, JSON.stringify(value,null,2)+'\n', b=>parse(b.toString()));
  }
  function save(value) {
    io.mkdirSync(path.dirname(file),{recursive:true});
    const previous = read(true);
    const serialized = JSON.stringify(value);
    parse(serialized);
    if (previous && JSON.stringify(previous) === serialized) return;
    if (!storage?.isEncryptionAvailable()) throw Error('系统加密不可用，已取消保存以保护配置');
    replace(backup, storage.encryptString(JSON.stringify(previous ?? value)), decode);
    write(value);
    cached = serialized;
  }
  function restore() {
    let invalid = false;
    try { read(true); } catch { invalid = true; }
    if (!invalid) throw Error('当前配置无需恢复');
    const recovered = decode(io.readFileSync(backup));
    if(io.existsSync(file)) io.renameSync(file,file+'.damaged-'+randomUUID());
    write(recovered);
    cached = JSON.stringify(recovered);
  }
  function current() {
    try { return read(); }
    catch (error) {
      // A running timer may race an external editor. Never save from this fallback.
      if (cached) return parse(cached);
      throw error;
    }
  }
  return {read, current, save, restore};
}
module.exports = {createStore};

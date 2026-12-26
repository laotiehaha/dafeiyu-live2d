'use strict';
// Startup runs outside Electron, so a native failure before main.js still has a visible explanation.
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const expected = require('../package.json').devDependencies.electron;
const reinstall = '保留旧目录。将原始 ZIP 解压到普通可写的新目录（如 %LOCALAPPDATA%\\WhalePet 下），在新目录执行 npm.cmd ci，再运行 npm.cmd run start:check。';

function fileLabel(output) {
  if(!output.trim()) return 'unknown';
  // icacls prints the principal in the Windows display language, sometimes as a SID.
  return /(?:\\(?:Low Mandatory Level|低强制级别|低強制層級|低完整性级别)|\bS-1-16-(?:0|4096)):\s*\([A-Z]+\)/i.test(output) ? 'low' : 'other';
}
function processLabel(output) {
  const id = output.match(/\bS-1-16-(\d+)\b/);
  return id ? Number(id[1]) <= 4096 ? 'low' : 'other' : 'unknown';
}
function labelOf(tool,args,parse) {
  if(process.platform!=='win32' || !process.env.SystemRoot) return 'unknown';
  const program=path.join(process.env.SystemRoot,'System32',tool);
  const result=spawnSync(program,args,{windowsHide:true,timeout:4000});
  if(result.status!==0 || !result.stdout) return 'unknown';
  const label=parse(result.stdout.toString('utf8'));
  if(label==='low' || tool!=='icacls.exe') return label;
  for (const encoding of ['gbk','big5']) {
    try { if(parse(new TextDecoder(encoding).decode(result.stdout))==='low')return 'low'; }
    catch { /* Optional legacy code pages. */ }
  }
  return label;
}
function labels(exe) {
  // Only inspect the actual image and launcher context. Existing files need not inherit the folder label.
  return {
    file:labelOf('icacls.exe',[exe],fileLabel),
    parent:labelOf('whoami.exe',['/groups','/fo','csv','/nh'],processLabel),
  };
}
function explain(result, levels={}) {
  const {status,error,signal} = result;
  if(error?.code==='ETIMEDOUT')return 'Electron 启动检查超时。请在普通终端重试 npm.cmd run start:check。';
  if(error)return '无法运行 Electron（'+(error.code||'启动错误')+'）。请检查安装是否完整，详见 RELEASE.md。';
  if(signal)return 'Electron 已被终止（'+signal+'）。';
  if(status===0)return 'Electron 未输出预期版本 v'+expected+'。请核对安装目录、依赖版本和运行环境。';
  if(!Number.isInteger(status))return 'Electron 未能正常启动。请查看 RELEASE.md 中的排障说明。';
  const code=status>>>0;
  const lines=['Electron 退出，代码 0x'+code.toString(16).padStart(8,'0').toUpperCase()+'（'+(code|0)+'）。'];
  if(code===0x80000003) {
    if(levels.file==='low')lines.push('检测到 electron.exe 带有低完整性标签，Windows 可能拒绝创建沙箱窗口站。');
    if(levels.parent==='low')lines.push('检测到启动进程处于低完整性级别。请从开始菜单新开普通 PowerShell，在应用目录重试 npm.cmd run start:check。');
    if(levels.file==='low')lines.push(reinstall);
    if(levels.file!=='low' && levels.parent!=='low')lines.push('无法确认是否由低完整性引起。请在普通终端运行 npm.cmd run start:check，按 RELEASE.md 核对文件标签。');
    lines.push('请保留系统防护和 Chromium 沙箱。');
  } else {
    lines.push('请运行 npm.cmd run start:check，并检查 data/pet.log（如有）。');
  }
  return lines.join('\n');
}
function probe(exe, version, run=spawnSync) {
  const {status,signal,error,stdout}=run(exe,['--version'],{cwd:root,encoding:'utf8',timeout:15000,windowsHide:true});
  return {ok:status===0 && !error && (stdout||'').trim()==='v'+version,status,signal,error};
}
function watch(child, detached, timeout=2500) {
  return new Promise(resolve=>{
    let timer;
    const finish=result=>{clearTimeout(timer);resolve(result)};
    child.once('error',error=>finish({ok:false,error}));
    child.once('exit',(status,signal)=>finish({ok:status===0,status,signal}));
    // Double-click should not leave a terminal open throughout the desktop session.
    if(detached)timer=setTimeout(()=>{
      child.unref();
      finish({ok:true});
    },timeout);
  });
}
function launch(exe,args,detached,run=spawn) {
  return watch(run(exe,['.',...args],{cwd:root,detached,windowsHide:true,stdio:detached?'ignore':'inherit'}),detached);
}
async function main(args) {
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22 || major===22&&minor<12)throw Error('请安装 Node.js 22.12.0 或更高版本，推荐 Node.js 24。');
  const detached=args[0]==='--detach';
  if(detached)args.shift();
  const check=args.includes('--check');
  const dep=path.join(root,'node_modules','electron');
  if(!fs.existsSync(path.join(dep,'index.js')))throw Error('本目录缺少 Electron 依赖。首次安装请在本目录运行 npm.cmd ci。升级前请保留旧目录。');
  delete process.env.ELECTRON_RUN_AS_NODE;
  let exe;
  // Electron 45 can download the platform runtime on its first require().
  try { exe=require(dep); }
  catch {throw Error('Electron 运行时尚未就绪。请检查网络和安装输出，再运行 npm.cmd run start:check。详见 RELEASE.md。');}
  const result=check ? probe(exe,expected) : await launch(exe,args,detached);
  if(!result.ok) {
    const native=(result.status>>>0)===0x80000003;
    throw Error(explain(result,native?labels(exe):{}));
  }
  if(check)console.log('启动检查通过，Electron v'+expected+' 可运行。未启动桌宠。');
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{
  console.error('[大肥鱼桌宠] '+error.message);
  process.exitCode=1;
});
module.exports={fileLabel,processLabel,explain,probe,watch,launch};

'use strict';
// Windows source archive. Every input is named, including files not yet tracked by Git.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const root = fs.realpathSync(path.join(__dirname,'..'));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const list = fs.readFileSync(path.join(__dirname,'release-files.txt'),'utf8').trim().split(/\r?\n/);
const names = new Set(list);
const fail = message => {throw new Error(message)};
const textRules = [
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/i,
  /\b(?:sk-|ghp_|github_pat_|npm_|hf_|AKIA)[a-z0-9_-]{15,}\b/i,
  /\bws-[a-z0-9-]{9,}\.[a-z0-9-]+\.maas\.aliyuncs\.com/i,
  /\b(?:api[_-]?key|access[_-]?token|authorization|secret|password)["']?\s*[:=]\s*["'](?:Bearer\s+)?[a-z0-9_.+/-]{18,}["']/i,
  /\b[A-Z]:[\\/]+(?:users|documents and settings|live2d)[\\/]+/i,
  /https?:\/\/[^/\s@]+:[^/\s@]+@/i,
];
const allowed = /^(?:(?:src|scripts|test|patch|bridge|integ|cli)\/[\w./-]+\.(?:[cm]?js|ts|json|css|html|txt|ps1|py)|assets\/(?:icon-(?:16|32|64|256)\.png|manager-whale\.png|portraits\/[\w-]+\.webp(?:\.json)?)|docs\/manager-(?:home|chat|portraits)\.png|\.gitignore|LICENSE|THIRD-PARTY\.txt|(?:README|CHANGELOG|RELEASE)\.md|(?:package(?:-lock)?|tsconfig)\.json|start-pet\.cmd)$/;
function readPublic(file) {
  if (!allowed.test(file) || /(?:^|\/)(?:\.{1,2}|data|node_modules|\.tmp[^/]*)(?:\/|$)/i.test(file)) fail('Unapproved path '+file);
  let target = root;
  for (const part of file.split('/')) {
    target = path.join(target,part);
    if (!part || fs.lstatSync(target).isSymbolicLink()) fail('Link or invalid segment '+file);
  }
  if (!fs.statSync(target).isFile() || fs.realpathSync(target) !== target) fail('Not a regular file '+file);
  const raw = fs.readFileSync(target);
  if (/\.(png|webp)$/.test(file)) return raw;
  let text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
  if (file === 'README.md') text = text.split(/^## 开发记录\r?$/m)[0].trimEnd()+'\n';
  if (file === 'CHANGELOG.md') text = text.split(/^## 未发布 · 第四轮工程收尾\r?$/m)[0].trimEnd()+'\n';
  text.split('\n').forEach((line,i)=>{
    if (textRules.some(re=>re.test(line)) || line.includes('\0')) fail('Check sensitive content in '+file+' line '+(i+1));
  });
  if (file.endsWith('.md')) {
    for (const [,href] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (href.startsWith('#') || href.startsWith('https://')) continue;
      const name = href.split('#')[0];
      if (!names.has(name) && !list.some(x=>x.startsWith(name+'/'))) fail('Missing link '+file+' -> '+name);
    }
  }
  return Buffer.from(text);
}
function inputs() {
  if (new Set(list.map(x=>x.toLowerCase())).size !== list.length) fail('Duplicate source entry');
  const files = new Map(list.map(file=>[file,readPublic(file)]));
  const pkg = JSON.parse(files.get('package.json'));
  const lock = JSON.parse(files.get('package-lock.json'));
  if (pkg.name !== 'whale-pet-shell' || !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(pkg.version) ||
      [lock,lock.packages['']].some(item=>item.version!==pkg.version) ||
      !files.get('CHANGELOG.md').toString().includes('## '+pkg.version+' · ')) fail('Check release version');
  for (const dir of ['src','src/core','src/generated','test']) {
    for (const name of fs.readdirSync(path.join(root,dir))) {
      const file = dir+'/'+name;
      if (dir==='test' ? !name.endsWith('.test.cjs') : !/\.(?:ts|js|html|css)$/.test(name)) continue;
      if (!files.has(file) || dir==='test' && !pkg.scripts.test.split(' ').includes(file)) fail('Check source and default test lists for '+file);
    }
  }
  for (const file of ['scripts/release-files.txt','scripts/release-source.cjs','LICENSE','THIRD-PARTY.txt','start-pet.cmd','scripts/start-pet.cjs','patch/apply-jingyu.mjs']) {
    if (!files.has(file)) fail('Required file missing '+file);
  }
  for (const doc of ['README.md','RELEASE.md']) {
    const text = files.get(doc)?.toString() || '';
    const heading = text.match(doc==='README.md' ? /^> \*\*(\S+) · Windows/m : /^# 大肥鱼桌宠 (\S+)/m);
    if (heading?.[1]!==pkg.version || (!pkg.version.includes('-rc.') && /源码预发布/.test(text))) fail('Check release version in '+doc);
  }
  const rows = [...files].map(([file,buf])=>sha256(buf)+'  '+file+'\n');
  files.set('MANIFEST.sha256',Buffer.from(rows.join('')));
  return {folder:pkg.name+'-'+pkg.version,files};
}
function archive(output) {
  const {folder,files} = inputs();
  if (output==='--check') {
    console.log('PASS release inputs and local links ('+(files.size-1)+' files)');
    return;
  }
  if (!output) fail('Usage: npm.cmd run release:source -- <new-output-folder> or --check');
  const dest = path.resolve(output);
  if (fs.existsSync(dest) || dest===root || dest.startsWith(root+path.sep)) fail('Choose a new directory outside the project');
  fs.mkdirSync(dest);
  for (const [name,data] of files) {
    const target = path.join(dest,folder,name);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,data,{flag:'wx'});
  }
  const tar = args=>execFileSync('tar.exe',args,{cwd:dest,windowsHide:true,encoding:'utf8'});
  const zip = folder+'.zip';
  tar(['-a','-cf',zip,folder]);
  const entries = tar(['-tf',zip]).trim().split(/\r?\n/).filter(x=>!x.endsWith('/'));
  if (entries.length!==files.size || new Set(entries).size!==files.size ||
      !entries.every(x=>x.startsWith(folder+'/') && files.has(x.slice(folder.length+1)))) fail('Unexpected ZIP contents');
  const digest = sha256(fs.readFileSync(path.join(dest,zip)));
  fs.writeFileSync(path.join(dest,'SHA256SUMS.txt'),digest+'  '+zip+'\n',{flag:'wx'});
  console.log('PASS ZIP '+files.size+' files\n'+digest+'  '+zip);
}
archive(process.argv[2]);

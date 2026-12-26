'use strict';
// Electron and the QA host load the same CommonJS files, even without a dev toolchain.
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const cfg = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const errors = [cfg.error, ...parsed.errors, ...ts.getPreEmitDiagnostics(program)].filter(Boolean);
if (errors.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(errors, {
    getCurrentDirectory: () => root, getCanonicalFileName: s => s, getNewLine: () => '\n'
  }));
  process.exit(1);
}
const output = path.join(root, 'src', 'generated');
const write = process.argv.includes('--write');
const emitted = new Set();
const result = program.emit(undefined, (name, js) => {
  if (path.dirname(path.resolve(name)) !== output) throw Error('Unexpected emit path');
  const expected = '// Generated from src/core. Run npm run core:build to update.\n' + js;
  emitted.add(path.basename(name));
  if (write) {
    fs.mkdirSync(output, {recursive:true});
    fs.writeFileSync(name, expected);
  } else if (!fs.existsSync(name) || fs.readFileSync(name, 'utf8').replace(/\r\n/g,'\n') !== expected) {
    throw Error('Run npm run core:build to refresh ' + path.basename(name));
  }
});
if (result.emitSkipped || !emitted.size) throw Error('No companion core emitted');
for (const name of fs.readdirSync(output)) {
  if (name.endsWith('.js') && !emitted.has(name)) throw Error('Unexpected output ' + name);
}
console.log('Companion core verified · ' + emitted.size + ' modules');

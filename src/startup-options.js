'use strict';
// Main-process only. Set once by an embedding entrypoint before loading main.
// No environment variables, renderer messages or command-line flags are read.
let pending, started = false;
function configure(options) {
  if (started || pending) throw Error('Startup already configured');
  pending = Object.freeze({...options});
}
function consume() {
  if (started) throw Error('Startup already consumed');
  started = true;
  const options = pending || Object.freeze({});
  pending = undefined;
  return options;
}
module.exports = { configure, consume };

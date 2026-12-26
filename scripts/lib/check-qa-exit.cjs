'use strict';
const net=require('node:net');
const {setTimeout:delay}=require('node:timers/promises');
const {port,model,pid}=JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8'));
function free(port){
  return new Promise(resolve=>{
    const server=net.createServer();
    server.once('error',()=>resolve(false));
    server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));
  });
}
(async()=>{
  for(let n=0;n<40;n++){
    await delay(100);
    try{process.kill(pid,0);continue}
    catch(error){if(error.code!=='ESRCH')throw error}
    if(await free(port) && await free(model))return;
  }
  process.exitCode=1;
})();

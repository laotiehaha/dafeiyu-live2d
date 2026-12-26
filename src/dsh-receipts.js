'use strict';
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const key=id=>createHash('sha256').update(id).digest('hex');

function openDshReceipts(file,now=Date.now) {
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS replies(id TEXT PRIMARY KEY, delivery TEXT, at INTEGER);
    UPDATE replies SET delivery='unknown' WHERE delivery='queued'`);
  const find=db.prepare('SELECT delivery FROM replies WHERE id=?');
  const claim=db.prepare("INSERT OR IGNORE INTO replies VALUES(?,'queued',?)");
  const finish=db.prepare("UPDATE replies SET delivery=? WHERE id=? AND delivery='queued'");
  const prune=db.prepare('DELETE FROM replies WHERE at<?');
  return {
    get(id){return find.get(key(id))?.delivery;},
    claim(id){prune.run(now()-86400000);return claim.run(key(id),now()).changes===1;},
    finish(id,status){return finish.run(status,key(id)).changes===1;},
    close(){db.close();}
  };
}
module.exports={openDshReceipts};

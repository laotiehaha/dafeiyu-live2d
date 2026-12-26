'use strict';

// Background plans may only interrupt a job they submitted themselves.
function createDshStage({ blocked, submit, stop, now = Date.now }) {
  let job = null, expiresAt = 0, pending = null, stopping = null, revision = 0;
  const active = () => Boolean(pending || stopping || (job && now() < expiresAt));
  function stopOwned() {
    if (stopping) return stopping;
    if (!job) return;
    const owned = job;
    job = null;
    stopping = Promise.resolve().then(() => stop(owned)).catch(() => {}).finally(() => { stopping = null; });
    return stopping;
  }
  async function pause() {
    revision++;
    await stopOwned();
    await pending;
  }
  async function play(plan, replace = false) {
    if (blocked() || pending || stopping || (!replace && job && now() < expiresAt)) return 'busy';
    const attempt = revision;
    pending = Promise.resolve().then(async () => {
      if (replace) await stopOwned();
      if (attempt !== revision || blocked()) return 'busy';
      const accepted = await submit(plan);
      if (!accepted) return 'busy';
      job = accepted;
      expiresAt = now() + accepted.duration * 1000 + 350;
      if (attempt !== revision || blocked()) {
        await stopOwned();
        return 'busy';
      }
      return 'applied';
    }).catch(() => 'busy');
    try { return await pending; } finally { pending = null; }
  }
  return { active, owns: id => Boolean(job && job.id === id), pause, play };
}

module.exports = { createDshStage };

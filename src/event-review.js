'use strict';

const { validateEventTime } = require('./event-reminder');

const eventKey = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function createEventReview({ store, available, resolve, changed, proposed, log, now = Date.now,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }) {
  let active, closed = false;
  return {
    async tick() {
      if (active || closed) return;
      try {
        const { job, expired } = store.claimReview(now());
        if (expired || job) changed();
        if (!job) return;
        if (!available()) {
          if (store.finishReview(job, 'unavailable', null, now())) changed();
          return;
        }
        const controller = new AbortController();
        active = { id: job.id, controller };
        let candidate = null, status = 'unverified';
        try {
          const { original } = job;
          const request = { event: original.eventName, offsetMs: original.offsetMs, title: original.title,
            sourceUrl: original.source.url, originalAt: original.eventAt, reviewOnly: true };
          const result = await resolve(request, { signal: controller.signal, now: now(), timeZone });
          if (!controller.signal.aborted && available()) {
            const value = validateEventTime(result.data, result.sources || [], request, now());
            if (value && value.source.url === original.source.url && eventKey(value.eventName) === eventKey(original.eventName) &&
                Math.abs(value.eventAt - original.eventAt) <= 14 * 86_400_000) {
              status = value.eventAt === original.eventAt ? 'unchanged' : 'proposed';
              if (status === 'proposed') candidate = value;
            }
          }
        } catch (error) {
          if (!controller.signal.aborted) log?.('公开事件复核未完成：' + (error.code || error.name));
        }
        if (!closed && store.finishReview(job, controller.signal.aborted ? 'unavailable' : status, candidate, now())) {
          changed();
          if (status === 'proposed' && !controller.signal.aborted) proposed?.(job.id, candidate);
        }
      } catch (error) { if (!closed) log?.('日程复核检查失败：' + (error.code || error.name)); }
      finally { active = undefined; }
    },
    interrupt(id) { if (id == null || active?.id === id) active?.controller.abort(); },
    stop() { closed = true; active?.controller.abort(); },
  };
}

module.exports = { createEventReview };

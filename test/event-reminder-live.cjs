'use strict';
const { app, safeStorage, net } = require('electron');
const fs = require('node:fs'), path = require('node:path');
app.setPath('userData', path.join(__dirname, 'data'));
app.whenReady().then(async () => {
  const root = process.env.PET_QA_SOURCE;
  const { resolveEventTime } = require(path.join(root, 'src/chat'));
  const { validateEventTime } = require(path.join(root, 'src/event-reminder'));
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'data/config.json'), 'utf8'));
  const request = { action: 'event-lookup', event: '曼联下一场比赛', offsetMs: 1800000, title: '' };
  const report = { date: new Date().toISOString(), request, createdReminders: 0, calls: [] };
  try {
    const key = safeStorage.decryptString(Buffer.from(cfg.chatConnection.encryptedKey, 'base64'));
    const now = Date.now();
    const result = await resolveEventTime(cfg.chatConnection, key, request, (url, options) => {
      if (report.calls.length >= 4) throw Error('Diagnostic request budget exhausted');
      report.calls.push(url.endsWith('/search') ? 'search' : 'extraction');
      return net.fetch(url, options);
    }, { now, timeZone: 'Asia/Shanghai' });
    report.value = validateEventTime(result.data, result.sources, request, now);
    report.extracted = result.data;
    const normal = v => String(v || '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
    report.evidenceChecks = result.data?.candidates?.map(c => ({ source: c.sourceIndex, ...Object.fromEntries(['dateQuote','timeQuote','zoneQuote'].map(k => [k, normal([result.sources[c.sourceIndex]?.title,result.sources[c.sourceIndex]?.summary,result.sources[c.sourceIndex]?.content].join('\n')).includes(normal(c[k]))])) }));
    report.sources = result.sources.map(({ title, url }) => ({ title, url }));
    report.passed = Boolean(report.value);
  } catch (error) { report.error = error.message; report.passed = false; }
  fs.writeFileSync(path.join(__dirname, 'result.json'), JSON.stringify(report, null, 2));
  app.exit(report.passed ? 0 : 1);
}).catch(() => app.exit(1));

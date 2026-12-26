'use strict';

const { safeTurn } = require('./turn-metrics');
const { createHash } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { dirname } = require('node:path');

const FX_REFERENCE = 6.7167; // CFETS USD/CNY central parity, 2026-11-10.
const DEEPSEEK = 'https://api.deepseek.com';
const deepSeekRates = {
  'deepseek-flash': [2, 0.04, 8],
  'deepseek-v4-flash': [2, 0.04, 8],
  'deepseek-v4-flash-vision-exp': [2, 0.04, 8],
  'deepseek-v4-pro': [9, 0.30, 27],
};
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const rate = value => Number.isFinite(value) && value >= 0 && value <= 1_000_000;
const dateKey = time => {
  const d = new Date(time);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

function normalizeUsage(usage, protocol) {
  if (!usage || typeof usage !== 'object') return null;
  const details = usage.input_tokens_details ?? usage.prompt_tokens_details;
  const cached = count(protocol === 'anthropic' ? usage.cache_read_input_tokens : details?.cached_tokens ?? usage.prompt_cache_hit_tokens) ?? 0;
  const written = count(protocol === 'anthropic' ? usage.cache_creation_input_tokens : details?.cache_write_tokens) ?? 0;
  const input = count(usage.input_tokens ?? usage.prompt_tokens);
  const output = count(usage.output_tokens ?? usage.completion_tokens);
  if (input === null || output === null) return null;
  const totalInput = protocol === 'anthropic' ? input + cached + written : input;
  if (!Number.isSafeInteger(totalInput) || cached + written > totalInput) return null;
  return { input: totalInput, output, cached, written };
}

function deepSeekCost(model, tokens, at) {
  const rates = Object.hasOwn(deepSeekRates, model) && deepSeekRates[model];
  if (!rates || !tokens) return null;
  const beijing = new Date(at + 8 * 3600_000);
  const weekday = beijing.getUTCDay(), hour = beijing.getUTCHours();
  const peak = weekday >= 1 && weekday <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
  const [input, cached, output] = rates;
  return ((tokens.input - tokens.cached) * input + tokens.cached * cached + tokens.output * output) / (peak ? 1e6 : 2e6);
}

function modelInfo({ vendor, base, model }) {
  if (typeof model !== 'string' || !model || model.length > 200) throw Error('无效的用量模型');
  const url = new URL(base);
  const key = createHash('sha256').update(JSON.stringify([vendor, base, model])).digest('hex');
  return { key, vendor, model, host: vendor === 'custom' ? url.host : '' };
}

function openUsage(file, { clock = Date.now } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_usage (
        day TEXT NOT NULL, model_key TEXT NOT NULL, vendor TEXT NOT NULL, model TEXT NOT NULL, host TEXT NOT NULL,
        source TEXT NOT NULL, input INTEGER, output INTEGER, cached INTEGER, written INTEGER,
        tools INTEGER NOT NULL, yuan REAL, usd REAL
      );
      CREATE INDEX IF NOT EXISTS model_usage_by_day ON model_usage(day);
      CREATE TABLE IF NOT EXISTS usage_turns (id INTEGER PRIMARY KEY, day TEXT NOT NULL, report TEXT);
      CREATE TABLE IF NOT EXISTS usage_rates (
        model_key TEXT PRIMARY KEY, input REAL NOT NULL, output REAL NOT NULL, cached REAL, written REAL
      );
    `);
    if (!db.prepare('PRAGMA table_info(model_usage)').all().some(c=>c.name==='turn_id')) db.exec('ALTER TABLE model_usage ADD COLUMN turn_id INTEGER');
    db.exec('CREATE INDEX IF NOT EXISTS usage_by_turn ON model_usage(turn_id)');
    db.exec('CREATE INDEX IF NOT EXISTS usage_turn_day ON usage_turns(day)');
  } catch (error) { db.close(); throw error; }
  const insert = db.prepare('INSERT INTO model_usage(day,model_key,vendor,model,host,source,input,output,cached,written,tools,yuan,usd,turn_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const start = db.prepare('INSERT INTO usage_turns(day) VALUES(?)');
  const finish = db.prepare('UPDATE usage_turns SET report=? WHERE id=?');
  const saveRate = db.prepare('INSERT OR REPLACE INTO usage_rates VALUES (?, ?, ?, ?, ?)');
  const removeRate = db.prepare('DELETE FROM usage_rates WHERE model_key=?');
  const knownModel = db.prepare('SELECT 1 FROM model_usage WHERE model_key=? AND input IS NOT NULL AND yuan IS NULL AND usd IS NULL LIMIT 1');
  const rateRows = db.prepare('SELECT * FROM usage_rates');
  const configurableModels = db.prepare(`SELECT DISTINCT model_key AS key, vendor, model, host FROM model_usage
    WHERE input IS NOT NULL AND yuan IS NULL AND usd IS NULL ORDER BY vendor, model, host`);
  const groups = db.prepare(`SELECT day, turn_id, u.model_key AS key, vendor, model, host, source,
    COUNT(*) AS calls, COUNT(u.input) AS measured, COALESCE(SUM(u.input),0) AS input,
    COALESCE(SUM(u.output),0) AS output, COALESCE(SUM(u.cached),0) AS cached, SUM(tools) AS tools,
    COUNT(CASE WHEN yuan IS NOT NULL OR usd IS NOT NULL OR (p.input IS NOT NULL AND u.input IS NOT NULL) THEN 1 END) AS priced,
    COALESCE(SUM(COALESCE(yuan, CASE WHEN usd IS NULL THEN
      ((u.input-u.cached-u.written)*p.input + u.output*p.output + u.cached*COALESCE(p.cached,p.input) +
        u.written*COALESCE(p.written,p.input))/1000000.0 END)),0) AS yuan,
    COALESCE(SUM(usd),0) AS usd
    FROM model_usage u LEFT JOIN usage_rates p USING(model_key)
    WHERE day BETWEEN ? AND ? GROUP BY day, turn_id, u.model_key, vendor, model, host, source`);
  const empty = () => ({ calls: 0, measured: 0, input: 0, output: 0, cached: 0, tools: 0, priced: 0, yuan: 0, usd: 0 });
  function add(target, row) {
    for (const key of Object.keys(empty())) target[key] += row[key];
  }
  function summarize(days, current) {
    if (![1, 7, 30].includes(days)) throw Error('用量日期范围无效');
    const time = new Date(clock());
    const daily = new Map(Array.from({ length: days }, (_, index) => {
      const day = dateKey(new Date(time.getFullYear(), time.getMonth(), time.getDate() - days + index + 1));
      return [day, { day, ...empty() }];
    }));
    const total = empty(), models = new Map(), sources = new Map(), turns = new Map();
    const dates = [...daily.keys()];
    // A reply started before midnight may still incur charges in today's range.
    for (const row of db.prepare(`SELECT * FROM usage_turns WHERE day BETWEEN ? AND ?
      OR id IN (SELECT turn_id FROM model_usage WHERE day BETWEEN ? AND ? AND turn_id IS NOT NULL)
      ORDER BY id DESC`).all(dates[0],dates.at(-1),dates[0],dates.at(-1))) {
      let report;
      try { report = safeTurn(JSON.parse(row.report)); } catch {}
      turns.set(row.id,{id:row.id,day:row.day,report,...empty()});
    }
    for (const row of groups.all(dates[0], dates.at(-1))) {
      const { day, key, vendor, model, host, source } = row;
      if (!models.has(key)) models.set(key, { key, vendor, model, host, ...empty() });
      if (!sources.has(source)) sources.set(source, { source, ...empty() });
      const id = row.turn_id || 0;
      if (!turns.has(id)) turns.set(id,{id,day:row.day,...empty()});
      add(turns.get(id),row);
      add(total, row);
      add(daily.get(day), row);
      add(models.get(key), row);
      add(sources.get(source), row);
    }
    const editable = configurableModels.all();
    if (current && (current.vendor !== 'deepseek' || !Object.hasOwn(deepSeekRates, current.model))) {
      const info = modelInfo(current);
      if (!editable.some(item => item.key === info.key)) editable.unshift(info);
    }
    const rates = Object.fromEntries(rateRows.all().map(({ model_key, ...values }) => [model_key, values]));
    const ranked = map => [...map.values()].sort((a, b) => b.calls - a.calls);
    return { total, turns:[...turns.values()], daily: [...daily.values()], models: ranked(models), sources: ranked(sources), editable, rates, referenceRate: FX_REFERENCE };
  }
  return {
    close: () => db.close(),
    startTurn: () => Number(start.run(dateKey(clock())).lastInsertRowid),
    finishTurn: (id,report) => finish.run(JSON.stringify(safeTurn(report)),id),
    record(entry) {
      const { vendor, model, host, key } = modelInfo(entry);
      const at = entry.at ?? clock();
      const tokens = normalizeUsage(entry.usage, entry.protocol);
      const official = vendor === 'deepseek' && entry.base === DEEPSEEK;
      const tools = official ? entry.toolCount ?? (
        (count(entry.usage?.server_tool_use?.tool_search) ?? 0) + (count(entry.usage?.server_tool_use?.tool_fetch) ?? 0)
      ) : 0;
      const usd = vendor === 'openrouter' && new URL(entry.base).hostname === 'openrouter.ai' && rate(entry.usage?.cost) ? entry.usage.cost : null;
      const baseCost = official ? deepSeekCost(model, tokens, at) : null;
      const yuan = official && (entry.toolCount !== undefined || baseCost !== null) ? (baseCost ?? 0) + tools * 0.005 : null;
      insert.run(dateKey(at), key, vendor, model, host, entry.source,
        tokens?.input ?? null, tokens?.output ?? null, tokens?.cached ?? null, tokens?.written ?? null, tools, yuan, usd, entry.turnId ?? null);
    },
    summarize,
    setRate(input, current) {
      const key = input?.key;
      if (typeof key !== 'string' || !/^[a-f\d]{64}$/u.test(key) || (!knownModel.get(key) && (!current || modelInfo(current).key !== key))) {
        throw Error('请先选择要设置单价的模型');
      }
      if (input.remove === true) { removeRate.run(key); return; }
      if (!rate(input.input) || !rate(input.output) || [input.cached, input.written].some(value => value != null && !rate(value))) {
        throw Error('请输入有效的人民币单价');
      }
      saveRate.run(key, input.input, input.output, input.cached ?? null, input.written ?? null);
    },
  };
}

module.exports = { openUsage, normalizeUsage, deepSeekCost };

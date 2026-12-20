/*
 * Observability adapters.
 *
 * Every asset in data/inventory.json names an observability provider. The
 * pipeline calls `collect(asset, ctx)` for each one and stores the result in
 * the snapshot, so the dashboard can show health next to vulnerabilities.
 *
 * Shipped providers
 *   mock        deterministic fake telemetry (default, used for the demo)
 *   prometheus  pulls range queries from a Prometheus HTTP API
 *               (set PROMETHEUS_URL; queries come from asset.observability.queries)
 *
 * To add Datadog, CloudWatch, Grafana Cloud etc., add a provider that returns
 * the same shape:
 *   { provider, status, uptimeDays, lastDeploy, lastReboot, metrics: {cpu, mem, p95ms, errorRate, rps}: [{t, v}],
 *     events: [{t, kind, text}], logs: [{t, level, text}], exploitAttempts: [{cve, count24h, blocked}] }
 */
'use strict';

const HOUR = 3600 * 1000;

function rng(seedStr) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function () {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function series(rand, now, hours, base, amp, noise, floor, ceil) {
  const out = [];
  for (let i = hours - 1; i >= 0; i--) {
    const t = now - i * HOUR;
    const hourOfDay = new Date(t).getUTCHours();
    const diurnal = Math.sin(((hourOfDay - 6) / 24) * Math.PI * 2);
    let v = base + amp * diurnal + (rand() - 0.5) * noise;
    v = Math.max(floor, Math.min(ceil, v));
    out.push({ t, v: Math.round(v * 100) / 100 });
  }
  return out;
}

const DOC_IPS = ['203.0.113.', '198.51.100.', '192.0.2.']; // RFC 5737 documentation ranges

function mock(asset, ctx) {
  const rand = rng(asset.id + ':' + new Date(ctx.now).toISOString().slice(0, 10));
  const now = ctx.now;
  const prof = asset.observability && asset.observability.profile || {};
  const load = prof.load != null ? prof.load : 0.4 + rand() * 0.3;
  const internet = /^internet/.test(asset.exposure && asset.exposure.reachability);
  const openKev = (asset.findings || []).filter((f) => f.status !== 'fixed' && ctx.kev.has(f.cve));

  const metrics = {
    cpu: series(rand, now, 48, load * 70, 15, 10, 1, 99),
    mem: series(rand, now, 48, 45 + load * 30, 4, 4, 5, 98),
    p95ms: series(rand, now, 48, prof.p95 || 120 + rand() * 200, 40, 50, 5, 5000),
    errorRate: series(rand, now, 48, prof.errors != null ? prof.errors : 0.3 + rand() * 0.6, 0.2, 0.4, 0, 100),
    rps: series(rand, now, 48, prof.rps || (internet ? 300 + rand() * 900 : 20 + rand() * 80), (prof.rps || 400) * 0.4, 40, 0, 1e6),
  };

  const lastDeploy = now - Math.floor(rand() * 20 + 1) * 24 * HOUR - Math.floor(rand() * 20) * HOUR;
  const uptimeDays = prof.uptimeDays != null ? prof.uptimeDays : Math.floor(rand() * 120) + 3;
  const lastReboot = now - uptimeDays * 24 * HOUR;

  const exploitAttempts = internet
    ? openKev.map((f) => ({ cve: f.cve, count24h: Math.floor(rand() * 400) + 20, blocked: !!f.virtualPatch || !!(asset.exposure && asset.exposure.waf && rand() > 0.5) }))
    : [];

  const ip = () => DOC_IPS[Math.floor(rand() * 3)] + Math.floor(rand() * 254 + 1);
  const logs = [];
  for (const a of exploitAttempts) {
    logs.push({ t: now - Math.floor(rand() * 6) * HOUR, level: a.blocked ? 'warn' : 'error', text: `${a.blocked ? 'WAF blocked' : 'Unblocked'} request from ${ip()} matching exploit signature for ${a.cve} (${a.count24h} in 24h)` });
  }
  if (uptimeDays > 60) logs.push({ t: now - 2 * HOUR, level: 'warn', text: `Host has not rebooted in ${uptimeDays} days; pending kernel/library updates are not active.` });
  logs.push({ t: now - 3 * HOUR, level: 'info', text: `Health check OK (${(metrics.p95ms[metrics.p95ms.length - 1].v).toFixed(0)} ms p95).` });
  if (rand() > 0.6) logs.push({ t: now - 9 * HOUR, level: 'warn', text: `Error rate spike to ${(rand() * 3 + 1.5).toFixed(1)}% for 4 minutes, recovered.` });
  logs.sort((x, y) => y.t - x.t);

  const events = [
    { t: lastDeploy, kind: 'deploy', text: `Deploy ${asset.components && asset.components[0] ? asset.components[0].name + ' ' + asset.components[0].version : ''}`.trim() },
    { t: lastReboot, kind: 'reboot', text: 'Last reboot' },
  ];
  for (const f of asset.findings || []) {
    if (f.status === 'fixed' && f.fixedAt) events.push({ t: Date.parse(f.fixedAt), kind: 'patch', text: `Patched ${f.cve}` });
    if (f.detected) events.push({ t: Date.parse(f.detected), kind: 'finding', text: `Scanner found ${f.cve}` });
  }
  events.sort((x, y) => y.t - x.t);

  const errNow = metrics.errorRate[metrics.errorRate.length - 1].v;
  const status = errNow > 2 ? 'degraded' : 'healthy';

  return { provider: 'mock', status, uptimeDays, lastDeploy, lastReboot, metrics, events: events.slice(0, 12), logs: logs.slice(0, 8), exploitAttempts };
}

async function prometheus(asset, ctx) {
  const base = process.env.PROMETHEUS_URL;
  const q = (asset.observability && asset.observability.queries) || {};
  if (!base || !Object.keys(q).length) return Object.assign(mock(asset, ctx), { provider: 'mock (prometheus not configured)' });
  const end = Math.floor(ctx.now / 1000);
  const start = end - 48 * 3600;
  const metrics = {};
  for (const [name, expr] of Object.entries(q)) {
    const url = `${base.replace(/\/+$/, '')}/api/v1/query_range?query=${encodeURIComponent(expr)}&start=${start}&end=${end}&step=3600`;
    const res = await fetch(url);
    const body = await res.json();
    const values = (body.data && body.data.result && body.data.result[0] && body.data.result[0].values) || [];
    metrics[name] = values.map(([t, v]) => ({ t: t * 1000, v: Number(v) }));
  }
  const base_ = mock(asset, ctx);
  return Object.assign(base_, { provider: 'prometheus', metrics: Object.assign(base_.metrics, metrics) });
}

const PROVIDERS = { mock, prometheus };

async function collect(asset, ctx) {
  const name = (asset.observability && asset.observability.provider) || 'mock';
  const fn = PROVIDERS[name] || mock;
  try {
    return await fn(asset, ctx);
  } catch (e) {
    return Object.assign(mock(asset, ctx), { provider: `mock (${name} failed: ${e.message})` });
  }
}

module.exports = { collect, PROVIDERS, rng };

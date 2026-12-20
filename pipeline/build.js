#!/usr/bin/env node
/*
 * AssetPatch daily pipeline.
 *
 *   1. Download today's EPSS scores (same file as
 *      `curl -sL https://epss.empiricalsecurity.com/epss_scores-current.csv.gz | gunzip -c`)
 *   2. Download the CISA Known Exploited Vulnerabilities catalog
 *   3. Join both onto every finding in data/inventory.json
 *   4. Pull observability for every asset
 *   5. Score and prioritize (lib/scoring.js), then write:
 *        data/snapshot.json   full enriched snapshot
 *        data/queue.csv       prioritized patch queue
 *        data/history.json    one row per day, for SLA / risk trends
 *        docs/data.js         snapshot for the static dashboard
 *
 * Usage
 *   node pipeline/build.js                 live feeds (falls back to the offline snapshot)
 *   node pipeline/build.js --offline       offline snapshot of real EPSS and KEV values
 *   node pipeline/build.js --epss-file f.csv.gz --kev-file kev.json
 *   node pipeline/build.js --threshold 0.05 --strict   (fail instead of falling back)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const S = require('../lib/scoring');
const obs = require('./observability');

const ROOT = path.resolve(__dirname, '..');
const EPSS_URL = 'https://epss.empiricalsecurity.com/epss_scores-current.csv.gz';
const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';

function parseArgs(argv) {
  const a = { offline: false, strict: false, threshold: S.DEFAULT_OPTIONS.epssThreshold };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--offline') a.offline = true;
    else if (k === '--strict') a.strict = true;
    else if (k === '--epss-file') a.epssFile = argv[++i];
    else if (k === '--kev-file') a.kevFile = argv[++i];
    else if (k === '--threshold') a.threshold = Number(argv[++i]);
    else if (k === '--now') a.now = Date.parse(argv[++i]);
    else if (k === '--out') a.out = argv[++i];
  }
  return a;
}

/* "-2d", "-36h", "-20d12h" relative to now, or an ISO timestamp. */
function resolveDate(v, now) {
  if (v == null) return null;
  const m = /^-(?:(\d+)d)?(?:(\d+)h)?$/.exec(String(v));
  if (m && (m[1] || m[2])) return new Date(now - (Number(m[1] || 0) * 24 + Number(m[2] || 0)) * S.HOUR).toISOString();
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new Error(`Bad date: ${v}`);
  return new Date(ms).toISOString();
}

function maybeGunzip(buf) {
  return buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf;
}

/* EPSS CSV: first line "#model_version:v2025.03.14,score_date:2026-12-19T00:00:00Z", then cve,epss,percentile */
function parseEpss(text, wanted) {
  const lines = text.split(/\r?\n/);
  const meta = {};
  let i = 0;
  if (lines[0] && lines[0].startsWith('#')) {
    for (const part of lines[0].slice(1).split(',')) {
      const idx = part.indexOf(':');
      if (idx > 0) meta[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
    i = 1;
  }
  if (lines[i] && lines[i].startsWith('cve')) i++;
  const scores = new Map();
  let total = 0;
  const buckets = { gte50: 0, gte10: 0, gte1: 0, lt1: 0 };
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const c1 = line.indexOf(',');
    const c2 = line.indexOf(',', c1 + 1);
    const cve = line.slice(0, c1);
    const epss = Number(line.slice(c1 + 1, c2));
    total++;
    if (epss >= 0.5) buckets.gte50++;
    else if (epss >= 0.1) buckets.gte10++;
    else if (epss >= 0.01) buckets.gte1++;
    else buckets.lt1++;
    if (wanted.has(cve)) scores.set(cve, { epss, percentile: Number(line.slice(c2 + 1)) });
  }
  return { meta, scores, total, buckets };
}

async function fetchBuffer(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'assetpatch-pipeline' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function loadEpss(args, wanted) {
  const sample = path.join(ROOT, 'data/sample-feeds/epss_snapshot.csv');
  if (args.epssFile) return Object.assign(parseEpss(maybeGunzip(fs.readFileSync(args.epssFile)).toString('utf8'), wanted), { source: args.epssFile, live: true });
  if (!args.offline) {
    try {
      const buf = await fetchBuffer(EPSS_URL);
      return Object.assign(parseEpss(maybeGunzip(buf).toString('utf8'), wanted), { source: EPSS_URL, live: true });
    } catch (e) {
      if (args.strict) throw e;
      console.warn(`EPSS download failed (${e.message}); using the offline snapshot`);
    }
  }
  return Object.assign(parseEpss(fs.readFileSync(sample, 'utf8'), wanted), { source: 'data/sample-feeds/epss_snapshot.csv', live: false });
}

async function loadKev(args) {
  const sample = path.join(ROOT, 'data/sample-feeds/kev_snapshot.json');
  let doc;
  let source;
  let live = true;
  if (args.kevFile) {
    doc = JSON.parse(fs.readFileSync(args.kevFile, 'utf8'));
    source = args.kevFile;
  } else if (!args.offline) {
    try {
      doc = JSON.parse((await fetchBuffer(KEV_URL)).toString('utf8'));
      source = KEV_URL;
    } catch (e) {
      if (args.strict) throw e;
      console.warn(`KEV download failed (${e.message}); using the offline snapshot`);
    }
  }
  if (!doc) {
    doc = JSON.parse(fs.readFileSync(sample, 'utf8'));
    source = 'data/sample-feeds/kev_snapshot.json';
    live = false;
  }
  const map = new Map();
  for (const v of doc.vulnerabilities || []) map.set(v.cveID, v);
  return { map, source, live, catalogVersion: doc.catalogVersion, dateReleased: doc.dateReleased, count: map.size };
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const now = args.now || Date.now();
  const inventory = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/inventory.json'), 'utf8'));

  const wanted = new Set();
  for (const a of inventory.assets) for (const f of a.findings || []) wanted.add(f.cve);

  const [epss, kev] = await Promise.all([loadEpss(args, wanted), loadKev(args)]);

  const assets = [];
  for (const a of inventory.assets) {
    const asset = JSON.parse(JSON.stringify(a));
    for (const f of asset.findings || []) {
      f.detected = resolveDate(f.detected, now);
      if (f.fixedAt) f.fixedAt = resolveDate(f.fixedAt, now);
      const e = epss.scores.get(f.cve);
      f.epss = e ? e.epss : 0;
      f.percentile = e ? e.percentile : 0;
      f.epssMissing = !e;
      const k = kev.map.get(f.cve);
      f.kev = !!k;
      if (k) {
        f.kevDateAdded = k.dateAdded;
        f.kevDueDate = k.dueDate || null;
        f.kevRansomware = k.knownRansomwareCampaignUse;
        f.kevName = k.vulnerabilityName;
      }
    }
    asset.observability = Object.assign({}, asset.observability, await obs.collect(asset, { now, kev: kev.map }));
    assets.push(asset);
  }

  const options = { epssThreshold: args.threshold, now };
  const scored = S.scoreInventory(assets, options);
  const queue = S.sortQueue(scored);
  const totalOpenRisk = queue.reduce((s, f) => s + f.risk, 0);

  // Daily history row (one per calendar day; reruns replace the day's row).
  const historyPath = path.join(ROOT, 'data/history.json');
  const history = fs.existsSync(historyPath) ? JSON.parse(fs.readFileSync(historyPath, 'utf8')) : [];
  const day = new Date(now).toISOString().slice(0, 10);
  const row = {
    date: day,
    live: epss.live && kev.live,
    epssScoreDate: epss.meta.score_date || null,
    openFindings: queue.length,
    openRisk: Math.round(totalOpenRisk * 10) / 10,
    byTier: Object.fromEntries(S.TIER_KEYS.map((t) => [t, queue.filter((f) => f.tier === t).length])),
    slaBreached: queue.filter((f) => f.sla.state === 'breached').length,
  };
  const filtered = history.filter((h) => h.date !== day);
  // Sample-feed rows are not real measurements; only keep them until a live row exists.
  const keep = row.live ? filtered.filter((h) => h.live) : filtered;
  keep.push(row);
  keep.sort((x, y) => x.date.localeCompare(y.date));

  const snapshot = {
    meta: {
      generatedAt: new Date(now).toISOString(),
      epssThreshold: args.threshold,
      epss: { source: epss.source, live: epss.live, scoreDate: epss.meta.score_date || null, modelVersion: epss.meta.model_version || null, totalCves: epss.total, buckets: epss.buckets },
      kev: { source: kev.source, live: kev.live, catalogVersion: kev.catalogVersion || null, dateReleased: kev.dateReleased || null, count: kev.count },
    },
    teams: inventory.teams,
    assets,
    history: keep.slice(-365),
  };

  const outDir = args.out ? path.resolve(args.out) : ROOT;
  fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'docs/lib'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'data/snapshot.json'), JSON.stringify(snapshot));
  fs.writeFileSync(path.join(outDir, 'data/history.json'), JSON.stringify(snapshot.history, null, 1) + '\n');
  fs.writeFileSync(path.join(outDir, 'docs/data.js'), '/* generated by pipeline/build.js - do not edit */\nwindow.ASSETPATCH_SNAPSHOT = ' + JSON.stringify(snapshot) + ';\n');
  for (const f of ['scoring.js', 'remediation.js']) fs.copyFileSync(path.join(ROOT, 'lib', f), path.join(outDir, 'docs/lib', f));
  // Cache-bust the dashboard's own files so browsers pick up each new build.
  const indexPath = path.join(ROOT, 'docs/index.html');
  if (fs.existsSync(indexPath) && outDir === ROOT) {
    const v = Date.parse(snapshot.meta.generatedAt).toString(36);
    const html = fs.readFileSync(indexPath, 'utf8').replace(/(src|href)="((?:lib\/)?[\w.-]+\.(?:js|css))(?:\?v=[\w]+)?"/g, `$1="$2?v=${v}"`);
    fs.writeFileSync(indexPath, html);
  }

  const header = ['rank', 'tier', 'risk', 'cve', 'asset', 'owner', 'reachability', 'epss', 'percentile', 'kev', 'cvss', 'component', 'installed', 'fixed', 'detected', 'sla_due', 'sla_state'];
  const rows = queue.map((f, i) => [i + 1, f.tier, f.risk, f.cve, f.assetId, f.owner, f.reachability, f.epss, f.percentile, f.kev ? 'yes' : 'no', f.cvss, f.component, f.installed, f.fixed, f.detected, new Date(f.sla.due).toISOString(), f.sla.state]);
  fs.writeFileSync(path.join(outDir, 'data/queue.csv'), [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n');

  const tierCounts = S.TIER_KEYS.map((t) => `${t}=${row.byTier[t]}`).join(' ');
  console.log(`EPSS: ${epss.live ? 'live' : 'offline snapshot'} (${epss.meta.score_date || 'n/a'}, ${epss.total} CVEs) | KEV: ${kev.live ? 'live' : 'offline snapshot'} (${kev.count} entries)`);
  console.log(`Open findings: ${queue.length} | ${tierCounts} | SLA breached: ${row.slaBreached} | open risk ${row.openRisk}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const top = queue.slice(0, 10).map((f) => `| ${f.tier} | ${f.cve} | ${f.assetId} | ${S.REACHABILITY[f.reachability].short} | ${(f.epss * 100).toFixed(1)}% | ${f.kev ? 'yes' : ''} | ${f.risk} | ${f.sla.state} |`).join('\n');
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## AssetPatch daily run ${day}\n\n${tierCounts}, SLA breached: ${row.slaBreached}\n\n| Tier | CVE | Asset | Reach | EPSS | KEV | Risk | SLA |\n|---|---|---|---|---|---|---|---|\n${top}\n`);
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { parseEpss, resolveDate, maybeGunzip };

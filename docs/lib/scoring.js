/*
 * AssetPatch scoring engine.
 *
 * One file, used by both the Node pipeline (require) and the browser
 * dashboard (<script>), so the queue in data/queue.csv and the queue on
 * screen are always computed the same way.
 *
 * Risk model
 *   exploitability  E = 1.0 if the CVE is on CISA KEV, otherwise its EPSS
 *                       probability of exploitation in the next 30 days
 *   reachability    R = how easily an attacker can reach the vulnerable
 *                       service (internet/no auth = 1.0 ... isolated = 0.05)
 *   mitigation      M = compensating controls (WAF virtual patch, vulnerable
 *                       code path not loaded)
 *   criticality     C = business criticality of the asset
 *   risk = 100 * E * R * M * C / 1.25   (0-100; 100 = KEV on a critical internet asset)
 *
 * Tiers turn risk into an SLA:
 *   P0 Emergency  KEV and reachable from the internet            24 hours
 *   P1 Critical   KEV elsewhere, or EPSS >= threshold on internet 3 days
 *   P2 High       EPSS >= threshold anywhere reachable             14 days
 *   P3 Medium     EPSS >= 1% or CVSS >= 7                          30 days
 *   P4 Low        everything else                                 90 days
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AssetPatchScoring = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const HOUR = 3600 * 1000;
  const DAY = 24 * HOUR;

  const REACHABILITY = {
    internet_unauth: { label: 'Internet, no auth', short: 'Internet', factor: 1.0, internet: true, rank: 5 },
    internet_auth: { label: 'Internet, behind auth/SSO', short: 'Internet + auth', factor: 0.6, internet: true, rank: 4 },
    vpn: { label: 'VPN / partner only', short: 'VPN', factor: 0.35, internet: false, rank: 3 },
    internal: { label: 'Internal network', short: 'Internal', factor: 0.2, internet: false, rank: 2 },
    isolated: { label: 'Isolated / air-gapped', short: 'Isolated', factor: 0.05, internet: false, rank: 1 },
  };

  const CRITICALITY = {
    critical: { label: 'Critical', factor: 1.25 },
    high: { label: 'High', factor: 1.0 },
    medium: { label: 'Medium', factor: 0.8 },
    low: { label: 'Low', factor: 0.6 },
  };

  const TIERS = {
    P0: { label: 'Emergency', slaHours: 24, jira: 'Highest', order: 0 },
    P1: { label: 'Critical', slaHours: 72, jira: 'High', order: 1 },
    P2: { label: 'High', slaHours: 14 * 24, jira: 'Medium', order: 2 },
    P3: { label: 'Medium', slaHours: 30 * 24, jira: 'Low', order: 3 },
    P4: { label: 'Low', slaHours: 90 * 24, jira: 'Lowest', order: 4 },
  };
  const TIER_KEYS = ['P0', 'P1', 'P2', 'P3', 'P4'];

  const DEFAULT_OPTIONS = {
    epssThreshold: 0.1, // 10% chance of exploitation in the next 30 days
    now: null, // ms epoch; defaults to Date.now()
  };

  function reachabilityOf(asset) {
    const key = asset && asset.exposure && asset.exposure.reachability;
    return REACHABILITY[key] ? key : 'internal';
  }

  function mitigationFactor(finding) {
    let m = 1;
    if (finding.virtualPatch) m *= 0.5; // WAF/IPS rule blocks the known exploit
    if (finding.codeReachable === false) m *= 0.3; // vulnerable code not loaded
    return m;
  }

  function exploitability(finding) {
    if (finding.kev) return 1;
    return typeof finding.epss === 'number' ? finding.epss : 0;
  }

  function riskScore(finding, asset) {
    const R = REACHABILITY[reachabilityOf(asset)].factor;
    const C = (CRITICALITY[asset.criticality] || CRITICALITY.medium).factor;
    // Divide by the top criticality factor so the worst case scores exactly 100.
    const raw = (100 * exploitability(finding) * R * mitigationFactor(finding) * C) / CRITICALITY.critical.factor;
    return Math.min(100, Math.round(raw * 10) / 10);
  }

  function shiftTier(tier, steps) {
    const i = Math.min(TIER_KEYS.length - 1, Math.max(0, TIER_KEYS.indexOf(tier) + steps));
    return TIER_KEYS[i];
  }

  function tierFor(finding, asset, options) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options);
    const reach = reachabilityOf(asset);
    const internet = REACHABILITY[reach].internet;
    const epss = finding.epss || 0;
    const t = opts.epssThreshold;

    let tier;
    if (finding.kev && internet) tier = 'P0';
    else if (finding.kev && reach !== 'isolated') tier = 'P1';
    else if (epss >= t && internet) tier = 'P1';
    else if (epss >= t && reach !== 'isolated') tier = 'P2';
    else if (finding.kev || (epss >= t / 2 && internet)) tier = 'P2';
    else if (epss >= 0.01 || (finding.cvss || 0) >= 7) tier = 'P3';
    else tier = 'P4';

    // Compensating controls buy time, never more than one tier, and never
    // below P3 for something that is actively exploited.
    if (finding.virtualPatch || finding.codeReachable === false) {
      tier = shiftTier(tier, 1);
      if (finding.kev && TIER_KEYS.indexOf(tier) > 3) tier = 'P3';
    }
    return tier;
  }

  function toMs(v) {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }

  /*
   * The SLA clock starts when we knew about the finding AND an exploit was
   * known: for KEV entries that is the later of detection and the date CISA
   * added it; for everything else it is detection.
   */
  function slaFor(finding, tier, options) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options);
    const now = opts.now || Date.now();
    const detected = toMs(finding.detected);
    const kevAdded = finding.kev ? toMs(finding.kevDateAdded) : null;
    const start = Math.max(detected || now, kevAdded || 0);
    const slaMs = TIERS[tier].slaHours * HOUR;
    const due = start + slaMs;

    if (finding.status === 'fixed') {
      const fixed = toMs(finding.fixedAt);
      const ttrMs = fixed - start;
      return { start, due, slaMs, ttrMs, met: fixed <= due, state: fixed <= due ? 'met' : 'missed', remainingMs: 0 };
    }
    const remainingMs = due - now;
    let state = 'on_track';
    if (remainingMs < 0) state = 'breached';
    else if (remainingMs < slaMs * 0.25) state = 'at_risk';
    return { start, due, slaMs, remainingMs, state, ageMs: now - start };
  }

  /* Score every finding of every asset. Returns a flat list. */
  function scoreInventory(assets, options) {
    const out = [];
    for (const asset of assets) {
      for (const f of asset.findings || []) {
        const tier = tierFor(f, asset, options);
        const risk = riskScore(f, asset);
        out.push(Object.assign({}, f, {
          id: asset.id + ':' + f.cve,
          assetId: asset.id,
          assetName: asset.name,
          owner: asset.owner,
          env: asset.env,
          criticality: asset.criticality,
          reachability: reachabilityOf(asset),
          tier,
          risk,
          sla: slaFor(f, tier, options),
        }));
      }
    }
    return out;
  }

  function sortQueue(findings) {
    return findings
      .filter((f) => f.status !== 'fixed')
      .sort((a, b) => TIERS[a.tier].order - TIERS[b.tier].order || b.risk - a.risk || (a.sla.due - b.sla.due));
  }

  /* Total open risk at a point in time, using findings' detected/fixed dates. */
  function riskAt(scored, t) {
    let total = 0;
    for (const f of scored) {
      const d = toMs(f.detected);
      const x = f.status === 'fixed' ? toMs(f.fixedAt) : null;
      if (d != null && d <= t && (x == null || x > t)) total += f.risk;
    }
    return Math.round(total * 10) / 10;
  }

  function riskSeries(scored, days, options) {
    const now = (options && options.now) || Date.now();
    const series = [];
    for (let i = days; i >= 0; i--) {
      const t = now - i * DAY;
      series.push({ t, risk: riskAt(scored, t) });
    }
    return series;
  }

  /* SLA compliance for findings closed in [from, to). */
  function slaCompliance(scored, from, to) {
    const closed = scored.filter((f) => f.status === 'fixed' && toMs(f.fixedAt) >= from && toMs(f.fixedAt) < to);
    const met = closed.filter((f) => f.sla.met).length;
    const openBreached = scored.filter((f) => f.status !== 'fixed' && f.sla.state === 'breached').length;
    return {
      closed: closed.length,
      met,
      rate: closed.length ? met / closed.length : null,
      openBreached,
    };
  }

  function mttrHours(scored, filter) {
    const closed = scored.filter((f) => f.status === 'fixed' && (!filter || filter(f)));
    if (!closed.length) return null;
    const sum = closed.reduce((s, f) => s + f.sla.ttrMs, 0);
    return sum / closed.length / HOUR;
  }

  /* Pareto: cumulative share of open risk removed by patching the queue in order. */
  function paretoCurve(queue) {
    const total = queue.reduce((s, f) => s + f.risk, 0) || 1;
    let acc = 0;
    return queue.map((f, i) => {
      acc += f.risk;
      return { n: i + 1, share: acc / total, finding: f };
    });
  }

  return {
    HOUR, DAY, REACHABILITY, CRITICALITY, TIERS, TIER_KEYS, DEFAULT_OPTIONS,
    reachabilityOf, mitigationFactor, exploitability, riskScore, tierFor, slaFor,
    scoreInventory, sortQueue, riskAt, riskSeries, slaCompliance, mttrHours, paretoCurve, toMs,
  };
});

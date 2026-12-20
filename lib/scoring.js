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
 * Priority (P0-P4) is exposure-first: the exposure tier sets the starting
 * priority, KEV moves a finding up one tier, low EPSS moves it down one,
 * and EPSS x criticality (the risk score) orders findings within a tier.
 *   P0 Emergency  24 hours    P1 Critical  3 days    P2 High  14 days
 *   P3 Medium     30 days     P4 Low       90 days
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

  /*
   * Exposure tier: how an attacker reaches the vulnerable code.
   *   1 internet-facing, pre-auth     (internet_unauth)
   *   2 internet-facing, behind auth  (internet_auth)
   *   3 internal                      (vpn, internal)
   *   4 not reachable                 (isolated, or vulnerable code not loaded)
   */
  function exposureTier(finding, asset) {
    const reach = reachabilityOf(asset);
    if (reach === 'isolated' || finding.codeReachable === false) return 4;
    if (reach === 'internet_unauth') return 1;
    if (reach === 'internet_auth') return 2;
    return 3;
  }

  const EXPOSURE_TIERS = {
    1: { label: 'Internet, pre-auth', base: 'P1' },
    2: { label: 'Internet, behind auth', base: 'P2' },
    3: { label: 'Internal', base: 'P3' },
    4: { label: 'Not reachable', base: 'P4' },
  };

  /*
   * Priority = exposure tier first, adjusted by exploitation evidence:
   *   - start from the exposure tier (1 -> P1 ... 4 -> P4)
   *   - on CISA KEV: jump up one tier (internet pre-auth + KEV = P0)
   *   - not on KEV and EPSS below the threshold: drop one tier
   *   - WAF virtual patch: drop one tier
   *   - a KEV bug is never dropped below P3, even when marked unreachable
   *     (reachability analysis can miss paths), and gets a manual-check flag
   * EPSS and asset criticality then order findings inside each tier (see riskScore).
   */
  function tierFor(finding, asset, options) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options);
    const exp = exposureTier(finding, asset);
    let i = TIER_KEYS.indexOf(EXPOSURE_TIERS[exp].base);
    if (finding.kev) i -= 1;
    else if ((finding.epss || 0) < opts.epssThreshold) i += 1;
    if (finding.virtualPatch) i += 1;
    i = Math.max(0, Math.min(TIER_KEYS.length - 1, i));
    if (finding.kev && i > 3) i = 3;
    return TIER_KEYS[i];
  }

  function needsManualCheck(finding, asset) {
    return !!finding.kev && exposureTier(finding, asset) === 4;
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
          exposureTier: exposureTier(f, asset),
          manualCheck: needsManualCheck(f, asset),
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
      .sort((a, b) => TIERS[a.tier].order - TIERS[b.tier].order || (b.kev - a.kev) || b.risk - a.risk || (b.epss - a.epss) || (a.sla.due - b.sla.due));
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
    HOUR, DAY, REACHABILITY, CRITICALITY, TIERS, TIER_KEYS, DEFAULT_OPTIONS, EXPOSURE_TIERS, exposureTier, needsManualCheck,
    reachabilityOf, mitigationFactor, exploitability, riskScore, tierFor, slaFor,
    scoreInventory, sortQueue, riskAt, riskSeries, slaCompliance, mttrHours, paretoCurve, toMs,
  };
});

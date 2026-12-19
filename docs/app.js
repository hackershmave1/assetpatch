/* AssetPatch dashboard. Plain JS, no build step, works from file:// or GitHub Pages. */
(function () {
  'use strict';

  const S = window.AssetPatchScoring;
  const R = window.AssetPatchRemediation;
  const C = window.Charts;
  const { esc, css } = C;
  const snap = window.ASSETPATCH_SNAPSHOT;
  const app = document.getElementById('app');

  const LS = {
    get(k, d) { try { const v = localStorage.getItem('assetpatch.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('assetpatch.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  const state = {
    threshold: LS.get('threshold', snap.meta.epssThreshold || 0.1),
    queueFilter: { q: '', tier: '', owner: '', reach: '', kevOnly: false, sort: 'priority' },
    assetFilter: { q: '', reach: '', owner: '' },
    tickets: LS.get('tickets', {}),
    jira: LS.get('jira', { baseUrl: '', projectKey: 'SEC', projectId: '', issueType: 'Task', issueTypeId: '', githubRepo: 'hackershmave1/assetpatch' }),
  };

  const ICON = {"alert": "<path d=\"M12 3l10 18H2L12 3z\"/><path d=\"M12 10v4M12 17.5h.01\"/>", "clock": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/>", "check": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M8 12l3 3 5-6\"/>", "zap": "<path d=\"M13 2L4 14h7l-1 8 9-12h-7l1-8z\"/>", "trend": "<path d=\"M3 17l6-6 4 4 8-8\"/><path d=\"M15 7h6v6\"/>", "globe": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18\"/>"};
  const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;
  const TIER_COLOR = (t) => css('--' + t.toLowerCase());
  const REACH_COLOR = { internet_unauth: '#ef4444', internet_auth: '#f97316', vpn: '#a855f7', internal: '#3b82f6', isolated: '#64748b' };
  const STATE_COLOR = { breached: '#ef4444', at_risk: '#f59e0b', on_track: '#22c55e' };
  const assetsById = Object.fromEntries(snap.assets.map((a) => [a.id, a]));
  const teamName = (id) => (snap.teams && snap.teams[id]) || id;

  let scored = [];
  let queue = [];
  let byAsset = {};

  function recompute() {
    const now = Date.now();
    scored = S.scoreInventory(snap.assets, { epssThreshold: state.threshold, now });
    queue = S.sortQueue(scored);
    byAsset = {};
    for (const a of snap.assets) byAsset[a.id] = { open: [], fixed: [], risk: 0, worst: null };
    for (const f of scored) {
      const b = byAsset[f.assetId];
      if (f.status === 'fixed') b.fixed.push(f);
      else {
        b.open.push(f);
        b.risk += f.risk;
        if (!b.worst || S.TIERS[f.tier].order < S.TIERS[b.worst].order) b.worst = f.tier;
      }
    }
  }

  /* ---------- formatting ---------- */
  function dur(ms) {
    const a = Math.abs(ms);
    const m = Math.round(a / 60000);
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    if (h < 48) return h + 'h ' + (m % 60 ? (m % 60) + 'm' : '');
    const d = Math.floor(h / 24);
    return d + 'd ' + (h % 24 ? (h % 24) + 'h' : '');
  }
  const ago = (t) => dur(Date.now() - t).trim() + ' ago';
  const pct = (x, d) => (x * 100).toFixed(d == null ? (x < 0.01 && x > 0 ? 2 : 1) : d) + '%';
  const hrs = (h) => (h == null ? 'n/a' : h < 48 ? Math.round(h) + 'h' : (h / 24).toFixed(1) + 'd');
  const tierBadge = (t) => `<span class="tier ${t}" data-tip="${esc(t + ' ' + S.TIERS[t].label + ' - SLA ' + hrs(S.TIERS[t].slaHours))}">${t}</span>`;
  const kevBadge = (f) => (f.kev ? `<span class="kev" data-tip="${esc('CISA KEV since ' + (f.kevDateAdded || '?') + (f.kevRansomware === 'Known' ? ' - used by ransomware' : ''))}">KEV</span>` : '');
  const reachBadge = (r) => `<span class="reach"><i style="background:${REACH_COLOR[r]}"></i>${esc(S.REACHABILITY[r].short)}</span>`;
  const stateLabel = { breached: 'Breached', at_risk: 'At risk', on_track: 'On track', met: 'Met', missed: 'Missed' };

  function countdown(f) {
    const r = f.sla.remainingMs;
    if (r < 0) return `<div class="countdown state breached">${dur(r)} over<small>due ${new Date(f.sla.due).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small></div>`;
    return `<div class="countdown state ${f.sla.state}">${dur(r)} left<small>due ${new Date(f.sla.due).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small></div>`;
  }

  function ticketBtn(f, sm) {
    const t = state.tickets[f.id];
    if (t) return `<button class="btn ${sm ? 'sm' : ''} done" data-ticket="${esc(f.id)}" data-tip="Ticket drafted ${esc(new Date(t.at).toLocaleString())}">✓ Ticketed</button>`;
    return `<button class="btn ${sm ? 'sm' : ''} primary" data-ticket="${esc(f.id)}">Create ticket</button>`;
  }

  function riskBar(f) {
    return `<div class="riskbar"><div class="bar"><span style="width:${Math.max(2, f.risk)}%;background:${TIER_COLOR(f.tier)}"></span></div><span class="mono">${f.risk.toFixed(1)}</span></div>`;
  }

  /* ---------- header ---------- */
  function renderHeader() {
    const m = snap.meta;
    const epssChip = m.epss.live
      ? `<span class="chip" data-tip="${esc('Source: ' + m.epss.source + ' | model ' + (m.epss.modelVersion || '?') + ' | ' + m.epss.totalCves.toLocaleString() + ' CVEs scored')}"><i class="dot"></i>EPSS ${esc((m.epss.scoreDate || '').slice(0, 10))}</span>`
      : `<span class="chip sample" data-tip="Live EPSS could not be downloaded when this snapshot was built. Values are offline samples until the daily GitHub Action runs."><i class="dot"></i>EPSS sample data</span>`;
    const kevChip = m.kev.live
      ? `<span class="chip" data-tip="${esc('CISA KEV catalog ' + (m.kev.catalogVersion || '') + ', ' + m.kev.count + ' entries')}"><i class="dot"></i>KEV ${esc(m.kev.catalogVersion || '')} · ${m.kev.count.toLocaleString()}</span>`
      : `<span class="chip sample" data-tip="Sample subset of the CISA KEV catalog; replaced on the first live run."><i class="dot"></i>KEV sample data</span>`;
    document.getElementById('feed').innerHTML = epssChip + kevChip + `<span class="chip" data-tip="Snapshot built">Built ${esc(ago(Date.parse(m.generatedAt)))}</span>`;
    const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5];
    const idx = steps.reduce((best, v, i) => (Math.abs(v - state.threshold) < Math.abs(steps[best] - state.threshold) ? i : best), 0);
    document.getElementById('threshold').innerHTML = `<span data-tip="Findings at or above this EPSS probability are promoted to P1/P2. Lower it to patch more, raise it to focus.">EPSS threshold</span>
      <input type="range" min="0" max="${steps.length - 1}" step="1" value="${idx}" id="thr" aria-label="EPSS threshold"><b>${pct(state.threshold, 0)}</b>`;
    document.getElementById('thr').addEventListener('input', (e) => {
      state.threshold = steps[Number(e.target.value)];
      LS.set('threshold', state.threshold);
      recompute();
      renderHeader();
      route();
    });
  }

  const CRUMB = { overview: 'Dashboard', queue: 'Patch queue', 'queue-p0': 'Emergencies', assets: 'Assets', sla: 'SLA & risk' };
  function setActiveTab(name, sub) {
    document.querySelectorAll('.nav a[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
    document.getElementById('crumbs').innerHTML = `<span>AssetPatch</span><span>›</span>${sub ? `<a href="#assets">${esc(CRUMB[name])}</a><span>›</span><b>${esc(sub)}</b>` : `<b>${esc(CRUMB[name] || '')}</b>`}`;
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('scrim').classList.remove('open');
  }

  function renderCounts() {
    const p0 = queue.filter((f) => f.tier === 'P0').length;
    document.getElementById('navQueue').textContent = queue.length;
    const n = document.getElementById('navP0');
    n.textContent = p0 || '';
    n.style.display = p0 ? '' : 'none';
    document.getElementById('navAssets').textContent = snap.assets.length;
    const b = document.getElementById('bellCount');
    b.textContent = p0 || '';
    b.style.display = p0 ? '' : 'none';
  }

  function sampleBanner() {
    if (snap.meta.epss.live && snap.meta.kev.live) return '';
    return `<div class="banner"><b>Sample feeds.</b> This snapshot was built without internet access, so EPSS and KEV values are offline samples. The daily GitHub Action replaces them with today's live EPSS scores and the current CISA KEV catalog.</div>`;
  }

  /* ---------- OVERVIEW ---------- */
  function renderOverview() {
    setActiveTab('overview');
    const now = Date.now();
    const open = queue;
    const p0 = open.filter((f) => f.tier === 'P0');
    const breached = open.filter((f) => f.sla.state === 'breached');
    const c30 = S.slaCompliance(scored, now - 30 * S.DAY, now + 1);
    const mttrInet = S.mttrHours(scored, (f) => S.REACHABILITY[f.reachability].internet && (f.kev || f.tier === 'P0'));
    const series = S.riskSeries(scored, 60, { now });
    const riskNow = series[series.length - 1].risk;
    const risk30 = series[series.length - 31].risk;
    const delta = risk30 ? (riskNow - risk30) / risk30 : 0;
    const kevInet = new Set(open.filter((f) => f.kev && S.REACHABILITY[f.reachability].internet).map((f) => f.assetId));
    const removed30 = scored.filter((f) => f.status === 'fixed' && Date.parse(f.fixedAt) > now - 30 * S.DAY);
    const removedRisk = removed30.reduce((s, f) => s + f.risk, 0);
    const trend = risk30 ? `<b class="${delta > 0 ? 'bad' : 'ok'}">${delta > 0 ? '▲' : '▼'} ${pct(Math.abs(delta), 0)}</b> open risk vs 30 days ago` : 'no open risk 30 days ago';

    const kpis = [
      { icon: 'alert', label: 'P0 emergencies', value: p0.length, sub: `${p0.filter((f) => f.sla.state === 'breached').length} past the 24h SLA`, alert: p0.length > 0 },
      { icon: 'clock', label: 'SLA breached', value: breached.length, sub: `of ${open.length} open findings`, alert: breached.length > 0 },
      { icon: 'check', label: 'SLA met, 30 days', value: c30.rate == null ? 'n/a' : pct(c30.rate, 0), sub: `${c30.met} of ${c30.closed} closed in time`, good: c30.rate >= 0.9 },
      { icon: 'zap', label: 'MTTR, internet KEV', value: hrs(mttrInet), sub: mttrInet != null && mttrInet > 24 ? `<b class="bad">${hrs(mttrInet - 24)} over</b> the 24h target` : 'within the 24h target', good: mttrInet != null && mttrInet <= 24, miss: mttrInet != null && mttrInet > 24 },
      { icon: 'trend', label: 'Risk removed, 30 days', value: removedRisk.toFixed(0), sub: `${removed30.length} fixes · ${trend}`, good: removedRisk > 0 },
      { icon: 'globe', label: 'KEV on internet assets', value: kevInet.size, sub: kevInet.size ? 'assets exposed to exploited bugs' : 'none exposed', alert: kevInet.size > 0 },
    ];

    const top = open.slice(0, 6);
    const pareto = S.paretoCurve(open);
    const n80 = (pareto.find((p) => p.share >= 0.8) || { n: open.length }).n;

    app.innerHTML = `
      ${sampleBanner()}
      <div class="page-head"><div><h1>Patch gap overview</h1><p>KEV first, then EPSS, weighted by how reachable each asset really is. ${open.length} open findings across ${snap.assets.length} assets.</p></div>
        <div class="btn-row"><button class="btn" data-bulk="P0">Tickets for all P0</button><a class="btn primary" href="#queue">Open patch queue →</a></div></div>
      <div class="grid g-kpi">${kpis.map((k) => `<div class="card kpi with-ico ${k.alert || k.miss ? 'alert' : ''} ${k.miss ? 'miss' : ''} ${k.good ? 'good' : ''}"><div class="ico">${icon(k.icon)}</div><div class="label" title="${esc(k.label)}">${k.label}</div><div class="value">${k.value}</div><div class="sub">${k.sub}</div>${k.spark ? C.sparkline(k.spark, { w: 70, h: 26, color: css('--accent') }) : ''}</div>`).join('')}</div>

      <div class="grid g-21 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Do these first</h2><p>Highest tier, then highest risk, then nearest deadline.</p></div><a href="#queue">All ${open.length} →</a></div>
          <div class="actions">${top.map((f) => `
            <div class="action">${tierBadge(f.tier)}
              <div><div class="t"><a href="#asset/${esc(f.assetId)}">${esc(f.assetName)}</a><span class="cve-line"><span class="mono">${esc(f.cve)}</span>${kevBadge(f)}</span></div>
                <div class="s">${esc(f.component)} ${esc(f.installed)} → ${esc(f.fixed || 'patched')} · ${reachBadge(f.reachability)} · EPSS ${pct(f.epss)} · risk ${f.risk.toFixed(0)}</div></div>
              ${countdown(f)}${ticketBtn(f, true)}</div>`).join('') || '<div class="empty">Nothing open. Nice.</div>'}</div></div>
        <div class="card"><div class="card-head"><div><h2>Why only these need you now</h2><p>What KEV, EPSS and reachability took off your plate.</p></div></div>${funnel()}</div>
      </div>

      <div class="grid g-2 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Priority matrix</h2><p>Exploit likelihood vs. how reachable the asset is. The shaded top-right corner is "patch now"; bottom right is likely exploited but hard to reach, so it can be scheduled.</p></div></div>${matrix()}
          <div class="legend">${S.TIER_KEYS.map((t) => `<span><i style="background:${TIER_COLOR(t)}"></i>${t} ${S.TIERS[t].label}</span>`).join('')}<span><i style="background:transparent;border:2px solid ${css('--kev')}"></i>On KEV</span><span>Size = criticality</span></div></div>
        <div class="card"><div class="card-head"><div><h2>Exposure map</h2><p>Every asset placed by how an attacker reaches it, colored by its worst open finding. Click to drill in.</p></div></div>${topology()}</div>
      </div>

      <div class="grid g-2 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Risk burndown, 60 days</h2><p>Sum of open risk using today's scores. Each drop is a patch landing.</p></div></div>
          ${C.timeChart([{ name: 'Open risk', color: css('--accent'), area: true, step: true, points: series.map((p) => ({ t: p.t, v: p.risk })) }], { yFmt: (v) => v.toFixed(0) })}
          <div class="card-foot">${removed30.length} fixes removed ${removedRisk.toFixed(0)} risk points in 30 days. Open risk ${risk30 ? (delta > 0 ? 'rose' : 'fell') + ' ' + pct(Math.abs(delta), 0) + ' (' + risk30.toFixed(0) + ' → ' + riskNow.toFixed(0) + ')' : 'is ' + riskNow.toFixed(0)}${delta > 0 ? ' because new KEV findings arrived faster than fixes' : ''}. <a href="#sla">SLA and risk detail →</a></div></div>
        <div class="card"><div class="card-head"><div><h2>Biggest wins first</h2><p>Each bar is one open finding in queue order; the line is the share of open risk removed.</p></div></div>${paretoChart(pareto)}
          <div class="card-foot"><b>${n80} patch${n80 === 1 ? '' : 'es'}</b> remove 80% of open risk.</div></div>
      </div>

      <div class="grid g-12" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Open by tier</h2></div></div><div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
          ${C.donut(S.TIER_KEYS.map((t) => ({ label: t, value: open.filter((f) => f.tier === t).length, color: TIER_COLOR(t) })), { center: open.length, sub: 'open findings' })}
          <div class="legend" style="flex-direction:column">${S.TIER_KEYS.map((t) => `<span><i style="background:${TIER_COLOR(t)}"></i><b>${open.filter((f) => f.tier === t).length}</b>&nbsp;${t} ${S.TIERS[t].label} · SLA ${hrs(S.TIERS[t].slaHours)}</span>`).join('')}</div></div></div>
        <div class="card"><div class="card-head"><div><h2>Open findings by team</h2><p>Who needs to act, split by tier.</p></div></div>${teamStack()}</div>
      </div>`;
  }

  function funnel() {
    const t = state.threshold;
    const open = queue;
    const likely = (f) => f.kev || f.epss >= t;
    const unlikely = open.filter((f) => !likely(f));
    const exploitable = open.filter(likely);
    const hard = exploitable.filter((f) => f.reachability === 'isolated' || f.codeReachable === false);
    const reachable = exploitable.filter((f) => !hard.includes(f));
    const now = reachable.filter((f) => f.tier === 'P0' || f.tier === 'P1');
    const later = reachable.filter((f) => !now.includes(f));
    const p0 = now.filter((f) => f.tier === 'P0').length;
    const examples = (list) => list.slice(0, 3).map((f) => `<a class="pill" href="#asset/${esc(f.assetId)}" data-tip="${esc(f.cve + ' on ' + f.assetName + '|' + f.tier + ' · EPSS ' + pct(f.epss) + (f.kev ? ' · KEV' : ''))}">${esc(f.assetId)}</a>`).join(' ') + (list.length > 3 ? ` <span class="muted">+${list.length - 3}</span>` : '');
    const steps = [
      { n: unlikely.length, why: `Not on KEV and EPSS below ${pct(t, 0)}`, so: 'Unlikely to be exploited soon. Patch in the normal cycle.', list: unlikely },
      { n: hard.length, why: 'Exploited or likely, but hard to reach', so: 'Isolated network or vulnerable code not loaded. Schedule, don\'t rush.', list: hard },
      { n: later.length, why: 'Reachable, but only inside the network', so: 'Behind VPN or internal with lower odds. Fix within 14 days.', list: later },
    ];
    const live = snap.meta.epss.live;
    return `<div class="triage">
      <div class="triage-head"><div><div class="big">${open.length}</div><div class="cap">open findings${live ? ` (of ${snap.meta.epss.totalCves.toLocaleString()} CVEs scored today)` : ''}</div></div>
        <div class="arrow">→</div>
        <div><div class="big hot">${now.length}</div><div class="cap">to patch now</div></div></div>
      ${steps.filter((x) => x.n).map((x) => `<div class="triage-row"><div class="minus">−${x.n}</div><div><div class="why">${esc(x.why)}</div><div class="so">${esc(x.so)}</div><div class="ex">${examples(x.list)}</div></div></div>`).join('')}
      <div class="triage-row final"><div class="minus hot">${now.length}</div><div><div class="why">Exploitable and reachable: patch now</div><div class="so">${p0} within 24 hours (P0), ${now.length - p0} within 3 days (P1).</div>
        <div class="btn-row" style="margin-top:8px"><a class="btn sm primary" href="#queue-p0">Open the ${p0} emergencies</a><a class="btn sm" href="#queue">Full queue</a></div></div></div>
      <div class="card-foot">Move the EPSS threshold at the top to see how the queue changes.</div></div>`;
  }

  function matrix() {
    const W = 600;
    const H = 300;
    const pad = { l: 118, r: 14, t: 12, b: 32 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const lx = (e) => pad.l + ((Math.log10(Math.max(1e-4, e)) + 4) / 4) * iw;
    const bands = ['isolated', 'internal', 'vpn', 'internet_auth', 'internet_unauth'];
    const by = (r) => pad.t + ih - ((bands.indexOf(r) + 0.5) / bands.length) * ih;
    let g = '';
    const tx = lx(state.threshold);
    const topY = pad.t;
    const midY = pad.t + ih * 0.4;
    g += `<rect x="${tx}" y="${topY}" width="${pad.l + iw - tx}" height="${midY - topY}" fill="${css('--p0')}" opacity="0.08"/>`;
    bands.forEach((b, i) => {
      const y = pad.t + ih - ((i + 1) / bands.length) * ih;
      g += `<line class="grid-line" x1="${pad.l}" x2="${pad.l + iw}" y1="${y}" y2="${y}"/>`;
      g += `<text x="${pad.l - 8}" y="${by(b) + 4}" text-anchor="end" class="label-2">${esc(S.REACHABILITY[b].short)}</text>`;
    });
    [1e-4, 1e-3, 1e-2, 1e-1, 1].forEach((v) => {
      g += `<line class="grid-line" x1="${lx(v)}" x2="${lx(v)}" y1="${pad.t}" y2="${pad.t + ih}"/><text x="${lx(v)}" y="${H - 14}" text-anchor="middle">${v >= 0.01 ? v * 100 + '%' : v * 100 + '%'}</text>`;
    });
    g += `<text x="${pad.l + iw / 2}" y="${H - 1}" text-anchor="middle">EPSS: probability of exploitation in the next 30 days (log scale)</text>`;
    g += `<line x1="${tx}" x2="${tx}" y1="${pad.t}" y2="${pad.t + ih}" stroke="${css('--accent')}" stroke-width="1.5" stroke-dasharray="4 3"/><text x="${tx - 6}" y="${pad.t + 12}" text-anchor="end" style="fill:${css('--accent-ink')}">EPSS threshold ${pct(state.threshold, 0)}</text>`;
    const counts = {};
    const pts = queue.slice().sort((a, b) => S.TIERS[b.tier].order - S.TIERS[a.tier].order);
    for (const f of pts) {
      const key = f.reachability;
      counts[key] = (counts[key] || 0) + 1;
      const jitter = ((counts[key] * 37) % 11) - 5;
      const cx = lx(f.epss || 1e-4);
      const cy = by(f.reachability) + jitter * 2.6;
      const r = { critical: 9, high: 7.5, medium: 6, low: 5 }[f.criticality] || 6;
      const tip = `${f.tier} · ${f.cve} on ${f.assetName}|EPSS ${pct(f.epss)}${f.kev ? ' · KEV' : ''} · risk ${f.risk.toFixed(0)}`;
      g += `<g class="node" data-asset="${esc(f.assetId)}" data-tip="${esc(tip)}"><circle cx="${cx}" cy="${cy}" r="${r}" fill="${TIER_COLOR(f.tier)}" fill-opacity="0.85" ${f.kev ? `stroke="${css('--kev')}" stroke-width="2.5"` : `stroke="${css('--panel')}" stroke-width="1"`}/></g>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="100%">${g}</svg>`;
  }

  function topology() {
    const lanes = [
      { key: 'internet_unauth', title: 'Internet, no auth', gate: 'direct' },
      { key: 'internet_auth', title: 'Internet + auth', gate: 'SSO / OAuth' },
      { key: 'vpn', title: 'VPN only', gate: 'VPN' },
      { key: 'internal', title: 'Internal', gate: 'segmentation' },
      { key: 'isolated', title: 'Isolated', gate: 'air gap' },
    ];
    return `<div class="lanes">${lanes.map((l) => {
      const list = snap.assets.filter((a) => S.reachabilityOf(a) === l.key).sort((x, y) => byAsset[y.id].risk - byAsset[x.id].risk);
      return `<div class="lane"><h4><i style="background:${REACH_COLOR[l.key]}"></i>${esc(l.title)}</h4><div class="gate">via ${esc(l.gate)} · risk ×${S.REACHABILITY[l.key].factor}</div>
        ${list.map((a) => {
          const b = byAsset[a.id];
          const col = b.worst ? TIER_COLOR(b.worst) : css('--ok');
          return `<button class="chip-asset" data-asset="${esc(a.id)}" data-tip="${esc(a.name + '|' + b.open.length + ' open · worst ' + (b.worst || 'none') + ' · risk ' + b.risk.toFixed(0))}"><i style="background:${col}"></i><span class="nm">${esc(a.id)}</span>${b.open.length ? `<b style="color:${col}">${b.open.length}</b>` : ''}</button>`;
        }).join('')}</div>`;
    }).join('')}</div>`;
  }

  function paretoChart(pareto) {
    const W = 600;
    const H = 220;
    const pad = { l: 36, r: 40, t: 12, b: 26 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    if (!pareto.length) return '<div class="empty">No open findings</div>';
    const maxR = C.niceMax(Math.max(...pareto.map((p) => p.finding.risk)));
    const bw = iw / pareto.length;
    let g = '';
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ih * i) / 4;
      g += `<line class="grid-line" x1="${pad.l}" x2="${pad.l + iw}" y1="${y}" y2="${y}"/><text x="${pad.l - 6}" y="${y + 4}" text-anchor="end">${(maxR * (1 - i / 4)).toFixed(0)}</text><text x="${pad.l + iw + 6}" y="${y + 4}">${100 - i * 25}%</text>`;
    }
    let d = '';
    pareto.forEach((p, i) => {
      const x = pad.l + i * bw;
      const h = (p.finding.risk / maxR) * ih;
      g += `<rect class="node" data-asset="${esc(p.finding.assetId)}" data-tip="${esc('#' + p.n + ' ' + p.finding.tier + ' ' + p.finding.cve + ' on ' + p.finding.assetName + '|risk ' + p.finding.risk.toFixed(1) + ' · cumulative ' + pct(p.share, 0))}" x="${x + bw * 0.12}" y="${pad.t + ih - h}" width="${bw * 0.76}" height="${h}" rx="2" fill="${TIER_COLOR(p.finding.tier)}"/>`;
      d += (i ? 'L' : 'M') + (x + bw / 2).toFixed(1) + ' ' + (pad.t + ih - p.share * ih).toFixed(1) + ' ';
    });
    const y80 = pad.t + ih * 0.2;
    g += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y80}" y2="${y80}" stroke="${css('--muted')}" stroke-dasharray="3 3"/><text x="${pad.l + 4}" y="${y80 - 4}" class="label-2">80%</text>`;
    g += `<path d="${d}" fill="none" stroke="${css('--text')}" stroke-width="2"/>`;
    g += `<text x="${pad.l + iw / 2}" y="${H - 6}" text-anchor="middle">patches, in queue order →</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" width="100%">${g}</svg>`;
  }

  function teamStack() {
    const owners = [...new Set(snap.assets.map((a) => a.owner))];
    const rows = owners
      .map((o) => ({ label: teamName(o), owner: o, parts: S.TIER_KEYS.map((t) => ({ label: t, value: queue.filter((f) => f.owner === o && f.tier === t).length, color: TIER_COLOR(t) })) }))
      .filter((r) => r.parts.some((p) => p.value))
      .sort((a, b) => b.parts[0].value * 100 + b.parts[1].value * 10 + b.parts[2].value - (a.parts[0].value * 100 + a.parts[1].value * 10 + a.parts[2].value));
    return C.hStack(rows, { w: 560, labelW: 160, rowH: 28 }) + `<div class="legend">${S.TIER_KEYS.map((t) => `<span><i style="background:${TIER_COLOR(t)}"></i>${t}</span>`).join('')}</div>`;
  }

  /* ---------- QUEUE ---------- */
  function filteredQueue() {
    const f = state.queueFilter;
    const q = f.q.trim().toLowerCase();
    let list = queue.filter((x) =>
      (!f.tier || x.tier === f.tier) && (!f.owner || x.owner === f.owner) && (!f.reach || x.reachability === f.reach) && (!f.kevOnly || x.kev) &&
      (!q || [x.cve, x.assetId, x.assetName, x.component].join(' ').toLowerCase().includes(q)));
    const sorters = {
      priority: () => 0,
      risk: (a, b) => b.risk - a.risk,
      epss: (a, b) => b.epss - a.epss,
      due: (a, b) => a.sla.due - b.sla.due,
    };
    if (f.sort !== 'priority') list = list.slice().sort(sorters[f.sort]);
    return list;
  }

  function renderQueue(tab) {
    setActiveTab(tab || (state.queueFilter.tier === 'P0' ? 'queue-p0' : 'queue'));
    const f = state.queueFilter;
    const owners = [...new Set(snap.assets.map((a) => a.owner))];
    const list = filteredQueue();
    app.innerHTML = `
      ${sampleBanner()}
      <div class="page-head"><div><h1>Patch queue</h1><p>${list.length} of ${queue.length} open findings. Sorted by tier, then risk, then deadline.</p></div>
        <div class="btn-row"><button class="btn" id="exportCsv">Export CSV</button><button class="btn" data-bulk="P0">Tickets for all P0</button><button class="btn" data-bulk="P1">Tickets for all P1</button></div></div>
      <div class="card">
        <div class="filters">
          <input type="search" id="fq" placeholder="Search CVE, asset, component" value="${esc(f.q)}">
          <select id="ft"><option value="">All tiers</option>${S.TIER_KEYS.map((t) => `<option ${f.tier === t ? 'selected' : ''} value="${t}">${t} ${S.TIERS[t].label}</option>`).join('')}</select>
          <select id="fo"><option value="">All teams</option>${owners.map((o) => `<option ${f.owner === o ? 'selected' : ''} value="${esc(o)}">${esc(teamName(o))}</option>`).join('')}</select>
          <select id="fr"><option value="">Any reachability</option>${Object.keys(S.REACHABILITY).map((r) => `<option ${f.reach === r ? 'selected' : ''} value="${r}">${esc(S.REACHABILITY[r].label)}</option>`).join('')}</select>
          <label><input type="checkbox" id="fk" ${f.kevOnly ? 'checked' : ''}> KEV only</label>
          <span class="spacer"></span>
          <label>Sort <select id="fs">${[['priority', 'Priority'], ['risk', 'Risk'], ['epss', 'EPSS'], ['due', 'Due date']].map(([v, l]) => `<option ${f.sort === v ? 'selected' : ''} value="${v}">${l}</option>`).join('')}</select></label>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>#</th><th>Tier</th><th>Finding</th><th>Asset</th><th class="num">EPSS · CVSS</th><th>Risk</th><th>SLA</th><th></th></tr></thead>
          <tbody>${list.map((x, i) => `
            <tr class="row-link" data-asset="${esc(x.assetId)}">
              <td class="muted">${i + 1}</td><td>${tierBadge(x.tier)}</td>
              <td class="finding-cell"><span class="cve-line"><span class="mono">${esc(x.cve)}</span>${kevBadge(x)}</span><div class="sub-line">${esc(x.component)} ${esc(x.installed)} → ${esc(x.fixed || '?')}${x.virtualPatch ? ' · <span class="pill">WAF virtual patch</span>' : ''}${x.codeReachable === false ? ' · <span class="pill">code path not loaded</span>' : ''}</div></td>
              <td class="asset-cell"><b>${esc(x.assetName)}</b><div class="sub-line">${reachBadge(x.reachability)} · ${esc(teamName(x.owner))}</div></td>
              <td class="num" data-tip="${esc('EPSS percentile ' + (x.percentile * 100).toFixed(1))}">${pct(x.epss)}<div class="sub-line">CVSS ${x.cvss != null ? x.cvss.toFixed(1) : '-'}</div></td>
              <td>${riskBar(x)}</td>
              <td class="sla-cell">${countdown(x)}</td>
              <td>${ticketBtn(x, true)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No findings match these filters.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    const bind = (id, key, ev, fn) => document.getElementById(id).addEventListener(ev || 'change', (e) => { state.queueFilter[key] = fn ? fn(e.target) : e.target.value; renderQueue(); if (id === 'fq') { const el = document.getElementById('fq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    bind('fq', 'q', 'input');
    bind('ft', 'tier');
    document.getElementById('ft').addEventListener('change', () => { if (location.hash === '#queue-p0') history.replaceState(null, '', '#queue'); });
    bind('fo', 'owner');
    bind('fr', 'reach');
    bind('fk', 'kevOnly', 'change', (t) => t.checked);
    bind('fs', 'sort');
    document.getElementById('exportCsv').addEventListener('click', () => {
      const head = ['rank', 'tier', 'risk', 'cve', 'kev', 'epss', 'asset', 'owner', 'reachability', 'component', 'installed', 'fixed', 'sla_due', 'sla_state'];
      const rows = list.map((x, i) => [i + 1, x.tier, x.risk, x.cve, x.kev, x.epss, x.assetId, x.owner, x.reachability, x.component, x.installed, x.fixed, new Date(x.sla.due).toISOString(), x.sla.state]);
      download('assetpatch-queue.csv', [head, ...rows].map((r) => r.map((v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\n'), 'text/csv');
    });
  }

  /* ---------- ASSETS ---------- */
  function renderAssets() {
    setActiveTab('assets');
    const f = state.assetFilter;
    const owners = [...new Set(snap.assets.map((a) => a.owner))];
    const q = f.q.trim().toLowerCase();
    const list = snap.assets
      .filter((a) => (!f.reach || S.reachabilityOf(a) === f.reach) && (!f.owner || a.owner === f.owner) && (!q || [a.id, a.name, a.product, a.vendor].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => byAsset[b.id].risk - byAsset[a.id].risk);
    app.innerHTML = `
      <div class="page-head"><div><h1>Assets</h1><p>${snap.assets.length} assets. Sorted by open risk. Click any asset for vulnerabilities, exposure path and live health.</p></div></div>
      <div class="filters">
        <input type="search" id="aq" placeholder="Search assets" value="${esc(f.q)}">
        <select id="ar"><option value="">Any reachability</option>${Object.keys(S.REACHABILITY).map((r) => `<option ${f.reach === r ? 'selected' : ''} value="${r}">${esc(S.REACHABILITY[r].label)}</option>`).join('')}</select>
        <select id="ao"><option value="">All teams</option>${owners.map((o) => `<option ${f.owner === o ? 'selected' : ''} value="${esc(o)}">${esc(teamName(o))}</option>`).join('')}</select>
      </div>
      <div class="asset-grid">${list.map((a) => {
        const b = byAsset[a.id];
        const o = a.observability || {};
        const reach = S.reachabilityOf(a);
        const strip = S.TIER_KEYS.map((t) => { const n = b.open.filter((x) => x.tier === t).length; return n ? `<span style="flex:${n};background:${TIER_COLOR(t)}"></span>` : ''; }).join('');
        return `<div class="card asset-card" data-asset="${esc(a.id)}">
          <div class="top"><div><div class="name">${esc(a.name)}</div><div class="meta">${esc(a.id)} · ${esc(a.vendor && a.vendor !== 'in-house' ? a.vendor + ' ' : '')}${esc(a.product || '')}</div></div>${b.worst ? tierBadge(b.worst) : '<span class="pill">clean</span>'}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${reachBadge(reach)}<span class="pill">${esc(a.env)}</span><span class="pill">${esc((S.CRITICALITY[a.criticality] || {}).label || a.criticality)}</span><span class="pill">${esc(teamName(a.owner))}</span></div>
          ${strip ? `<div class="tier-strip">${strip}</div>` : ''}
          <div class="stats"><div><b>${b.open.length}</b>open</div><div><b>${b.risk.toFixed(0)}</b>risk</div><div><b>${b.open.filter((x) => x.kev).length}</b>KEV</div><div><b><span class="health ${o.status === 'degraded' ? 'degraded' : ''}"></span></b>${esc(o.status || 'n/a')}</div>
            <div style="margin-left:auto;text-align:right">${o.metrics && o.metrics.rps ? C.sparkline(o.metrics.rps.slice(-24), { w: 80, h: 26, color: css('--accent') }) + '<div class="spark-label">traffic, 24h</div>' : ''}</div></div>
        </div>`;
      }).join('')}</div>`;
    const bind = (id, key, ev) => document.getElementById(id).addEventListener(ev || 'change', (e) => { state.assetFilter[key] = e.target.value; renderAssets(); if (id === 'aq') { const el = document.getElementById('aq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    bind('aq', 'q', 'input');
    bind('ar', 'reach');
    bind('ao', 'owner');
  }

  function pathDiagram(a, b) {
    const path = (a.exposure && a.exposure.path) || ['Network', a.id];
    const W = 760;
    const n = path.length;
    const boxW = Math.min(170, (W - 20 - (n - 1) * 40) / n);
    const gap = n > 1 ? (W - 20 - n * boxW) / (n - 1) : 0;
    const H = 110;
    const worst = b.worst ? TIER_COLOR(b.worst) : css('--ok');
    const reach = S.reachabilityOf(a);
    let g = `<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${css('--muted')}"/></marker></defs>`;
    path.forEach((p, i) => {
      const x = 10 + i * (boxW + gap);
      const last = i === n - 1;
      const first = i === 0;
      g += `<rect x="${x}" y="30" width="${boxW}" height="44" rx="10" fill="${last ? css('--panel-2') : first ? 'transparent' : css('--bg-2')}" stroke="${last ? worst : css('--line')}" stroke-width="${last ? 2 : 1}" ${first ? 'stroke-dasharray="4 3"' : ''}/>`;
      const label = p.length > 26 ? p.slice(0, 25) + '…' : p;
      g += `<text x="${x + boxW / 2}" y="56" text-anchor="middle" class="${last ? 'label-strong' : 'label-2'}" style="font-size:11.5px">${esc(label)}</text>`;
      if (i < n - 1) {
        const x1 = x + boxW + 4;
        const x2 = x + boxW + gap - 4;
        g += `<line x1="${x1}" x2="${x2}" y1="52" y2="52" stroke="${css('--muted')}" stroke-width="1.5" marker-end="url(#arr)" ${reach === 'isolated' ? 'stroke-dasharray="2 5"' : ''}/>`;
      }
    });
    const ann = [];
    ann.push(`auth: ${a.exposure && a.exposure.auth ? a.exposure.auth : 'unknown'}`);
    if (a.exposure && a.exposure.waf) ann.push('WAF in path');
    if (a.exposure && a.exposure.ports && a.exposure.ports.length) ann.push('ports ' + a.exposure.ports.join(', '));
    g += `<text x="10" y="18" class="label-2">${esc(S.REACHABILITY[reach].label)} · reachability factor ×${S.REACHABILITY[reach].factor}</text>`;
    g += `<text x="10" y="98" class="label-2">${esc(ann.join(' · '))}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" width="100%">${g}</svg>`;
  }

  function renderAsset(id) {
    const a = assetsById[id];
    setActiveTab('assets', a ? a.name : id);
    if (!a) { app.innerHTML = `<div class="empty">No asset called ${esc(id)}. <a href="#assets">Back to assets</a></div>`; return; }
    const b = byAsset[id];
    const o = a.observability || {};
    const m = o.metrics || {};
    const reach = S.reachabilityOf(a);
    const openSorted = S.sortQueue(b.open);
    const metricDefs = [
      ['cpu', 'CPU', (v) => v.toFixed(0) + '%', css('--accent')],
      ['mem', 'Memory', (v) => v.toFixed(0) + '%', '#a855f7'],
      ['p95ms', 'Latency p95', (v) => v.toFixed(0) + ' ms', '#14b8a6'],
      ['errorRate', 'Error rate', (v) => v.toFixed(2) + '%', css('--bad')],
      ['rps', 'Requests / s', (v) => v.toFixed(0), css('--ok')],
    ];
    const vulnComponents = new Set(b.open.map((f) => f.component));
    app.innerHTML = `
      <div class="detail-head"><div><h1 style="font-size:22px">${esc(a.name)}</h1>
        <div class="dim">${esc(a.vendor && a.vendor !== 'in-house' ? a.vendor + ' ' : '')}${esc(a.product || '')} · ${esc(a.type)} · owner ${esc(teamName(a.owner))}</div>
        <div class="badges">${b.worst ? tierBadge(b.worst) : '<span class="pill">no open findings</span>'}${reachBadge(reach)}<span class="pill">${esc(a.env)}</span><span class="pill">criticality: ${esc(a.criticality)}</span><span class="pill"><span class="health ${o.status === 'degraded' ? 'degraded' : ''}"></span>&nbsp;${esc(o.status || 'n/a')}</span><span class="pill">telemetry: ${esc(o.provider || 'n/a')}</span></div></div>
        <div class="btn-row">${b.open.length ? `<button class="btn primary" data-ticket-asset="${esc(a.id)}">Create ticket for all ${b.open.length} findings</button>` : ''}</div></div>

      <div class="grid g-kpi" style="margin-top:16px">
        ${[['Open findings', b.open.length, `${b.open.filter((f) => f.kev).length} on KEV`], ['Open risk', b.risk.toFixed(0), `${b.fixed.length} fixed to date`], ['SLA breached', b.open.filter((f) => f.sla.state === 'breached').length, 'of open findings'], ['Uptime', (o.uptimeDays != null ? o.uptimeDays + 'd' : 'n/a'), o.uptimeDays > 60 ? 'reboot overdue: patches may not be active' : 'since last reboot'], ['Last deploy', o.lastDeploy ? Math.round((Date.now() - o.lastDeploy) / S.DAY) + 'd ago' : 'n/a', o.lastDeploy ? new Date(o.lastDeploy).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''], ['Exploit attempts 24h', (o.exploitAttempts || []).reduce((s, x) => s + x.count24h, 0), (o.exploitAttempts || []).some((x) => !x.blocked) ? '<b class="bad">some not blocked</b>' : (o.exploitAttempts || []).length ? 'all blocked by the WAF' : 'none seen']]
          .map(([l, v, s], i) => `<div class="card kpi ${(i === 2 && v > 0) || (i === 5 && (o.exploitAttempts || []).some((x) => !x.blocked)) ? 'alert' : ''}"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${s}</div></div>`).join('')}
      </div>

      <div class="card" style="margin-top:16px"><div class="card-head"><div><h2>Exposure path</h2><p>How traffic reaches this asset. This is what drives the reachability factor in its risk score.</p></div></div>${pathDiagram(a, b)}</div>

      <div class="card" style="margin-top:16px"><div class="card-head"><div><h2>Open findings</h2><p>Each ticket comes prefilled with the fix, interim mitigations and verification steps.</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Tier</th><th>CVE</th><th>Component</th><th class="num">EPSS</th><th class="num">CVSS</th><th>Risk</th><th>SLA</th><th></th></tr></thead>
        <tbody>${openSorted.map((f) => `<tr><td>${tierBadge(f.tier)}</td><td><span class="mono">${esc(f.cve)}</span> ${kevBadge(f)}${f._note ? `<div class="sub-line">${esc(f._note)}</div>` : ''}</td><td>${esc(f.component)}<div class="sub-line">${esc(f.installed)} → ${esc(f.fixed || '?')} · ${esc((R.PLAYBOOKS[f.remediation] || {}).label || f.remediation)}</div></td><td class="num">${pct(f.epss)}</td><td class="num">${f.cvss != null ? f.cvss.toFixed(1) : '-'}</td><td>${riskBar(f)}</td><td>${countdown(f)}</td><td>${ticketBtn(f, true)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No open findings on this asset.</td></tr>'}</tbody></table></div>
        ${b.fixed.length ? `<div class="card-foot">Fixed: ${b.fixed.map((f) => `<span class="mono">${esc(f.cve)}</span> <span class="state ${f.sla.state}">${stateLabel[f.sla.state]} SLA</span> in ${hrs(f.sla.ttrMs / S.HOUR)}`).join(' · ')}</div>` : ''}
      </div>

      <div class="card" style="margin-top:16px"><div class="card-head"><div><h2>Health, last 48 hours</h2><p>From ${esc(o.provider || 'n/a')}. Use it to pick a patch window and to confirm nothing regressed after the change.</p></div></div>
        <div class="grid g-3">${metricDefs.filter(([k]) => m[k] && m[k].length).map(([k, label, fmt, col]) => {
          const pts = m[k];
          const last = pts[pts.length - 1].v;
          const avg = pts.reduce((s, p) => s + p.v, 0) / pts.length;
          const low = pts.reduce((best, p) => (p.v < best.v ? p : best), pts[0]);
          return `<div class="metric-tile"><div class="metric-name"><span>${label}</span><span class="muted">avg ${fmt(avg)}</span></div><div class="metric-val">${fmt(last)}</div>${C.sparkline(pts, { w: 300, h: 56, color: col })}${k === 'rps' ? `<div class="card-foot">Quietest hour: ${new Date(low.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${fmt(low.v)}) - a good patch window.</div>` : ''}</div>`;
        }).join('')}</div>
      </div>

      <div class="grid g-2 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Exploit activity and logs</h2><p>Signals that an open finding is being targeted right now.</p></div></div>
          ${(o.exploitAttempts || []).map((x) => `<div class="attempt"><div><span class="mono">${esc(x.cve)}</span> · ${x.count24h} attempts in 24h</div><span class="state ${x.blocked ? 'at_risk' : 'breached'}">${x.blocked ? 'blocked by WAF' : 'NOT blocked'}</span></div>`).join('') || '<div class="note">No exploit attempts observed for open KEV findings on this asset.</div>'}
          <div class="logs" style="margin-top:12px">${(o.logs || []).map((l) => `<div class="${l.level}">${esc(new Date(l.t).toLocaleString())} ${l.level.toUpperCase()} ${esc(l.text)}</div>`).join('') || '<div class="info">No logs.</div>'}</div></div>
        <div class="card"><div class="card-head"><div><h2>Timeline</h2></div></div>
          <ul class="timeline">${(o.events || []).map((e) => `<li><span class="when">${esc(new Date(e.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span><span class="ic ${e.kind}"></span><span>${esc(e.text)}</span></li>`).join('')}</ul>
          <h3 style="margin-top:14px">Software inventory</h3>
          <table style="margin-top:6px"><tbody>${(a.components || []).map((c) => `<tr><td>${esc(c.name)}</td><td class="mono">${esc(c.version)}</td><td class="muted">${esc(c.type)}</td><td>${vulnComponents.has(c.name) ? '<span class="state breached">vulnerable</span>' : '<span class="state on_track">ok</span>'}</td></tr>`).join('')}</tbody></table></div>
      </div>`;
  }

  /* ---------- SLA & RISK ---------- */
  function renderSla() {
    setActiveTab('sla');
    const now = Date.now();
    const fixed = scored.filter((f) => f.status === 'fixed');
    const rules = {
      P0: 'On KEV and reachable from the internet',
      P1: `On KEV (not internet), or EPSS ≥ ${pct(state.threshold, 0)} on an internet asset`,
      P2: `EPSS ≥ ${pct(state.threshold, 0)} elsewhere, KEV on isolated assets, or mitigated P1`,
      P3: 'EPSS ≥ 1% or CVSS ≥ 7',
      P4: 'Everything else',
    };
    const tierRows = S.TIER_KEYS.map((t) => {
      const o = queue.filter((f) => f.tier === t);
      const c = fixed.filter((f) => f.tier === t && Date.parse(f.fixedAt) > now - 90 * S.DAY);
      const met = c.filter((f) => f.sla.met).length;
      return { t, o, c, met, rate: c.length ? met / c.length : null, mttr: S.mttrHours(scored, (f) => f.tier === t) };
    });

    const weeks = 8;
    const weekStarts = Array.from({ length: weeks }, (_, i) => now - (weeks - i) * 7 * S.DAY);
    const weekLabel = (t) => C.fmtDay(t);
    const removed = weekStarts.map((ws) => fixed.filter((f) => { const x = Date.parse(f.fixedAt); return x >= ws && x < ws + 7 * S.DAY; }));
    const series = S.riskSeries(scored, 60, { now });
    const openCount = Array.from({ length: 61 }, (_, i) => {
      const t = now - (60 - i) * S.DAY;
      return { t, v: scored.filter((f) => Date.parse(f.detected) <= t && (f.status !== 'fixed' || Date.parse(f.fixedAt) > t)).length };
    });
    const live = (snap.history || []).filter((h) => h.live);
    const breached = queue.filter((f) => f.sla.state === 'breached').sort((a, b) => a.sla.remainingMs - b.sla.remainingMs);
    const owners = [...new Set(snap.assets.map((a) => a.owner))];
    const teamRows = owners.map((o) => {
      const of = queue.filter((f) => f.owner === o);
      return { label: teamName(o), parts: ['breached', 'at_risk', 'on_track'].map((s) => ({ label: stateLabel[s], value: of.filter((f) => f.sla.state === s).length, color: STATE_COLOR[s] })) };
    }).filter((r) => r.parts.some((p) => p.value)).sort((a, b) => b.parts[0].value - a.parts[0].value);
    const totalRemoved = removed.flat().reduce((s, f) => s + f.risk, 0);

    app.innerHTML = `
      ${sampleBanner()}
      <div class="page-head"><div><h1>SLA and risk reduction</h1><p>Are we patching fast enough, and is exposure going down?</p></div></div>
      <div class="card"><div class="card-head"><div><h2>SLA policy and performance</h2><p>SLA clock starts at the later of detection and the date an exploit was known (KEV date added).</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Tier</th><th>Rule</th><th>SLA</th><th class="num">Open</th><th>Open status</th><th class="num">Closed 90d</th><th class="num">Compliance</th><th class="num">MTTR</th></tr></thead>
        <tbody>${tierRows.map((r) => `<tr><td>${tierBadge(r.t)}</td><td>${esc(rules[r.t])}</td><td class="nowrap">${hrs(S.TIERS[r.t].slaHours)}</td><td class="num">${r.o.length}</td>
          <td class="nowrap"><span class="state breached">${r.o.filter((f) => f.sla.state === 'breached').length} breached</span> · <span class="state at_risk">${r.o.filter((f) => f.sla.state === 'at_risk').length} at risk</span> · <span class="state on_track">${r.o.filter((f) => f.sla.state === 'on_track').length} on track</span></td>
          <td class="num">${r.c.length}</td><td class="num"><b style="color:${r.rate == null ? 'inherit' : r.rate >= 0.9 ? css('--ok') : r.rate >= 0.7 ? css('--warn') : css('--bad')}">${r.rate == null ? 'n/a' : pct(r.rate, 0)}</b></td><td class="num">${hrs(r.mttr)}</td></tr>`).join('')}</tbody></table></div></div>

      <div class="grid g-2 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Time to fix, as a share of the SLA</h2><p>Mean time to remediate per tier. Over 100% means the tier misses its SLA on average.</p></div></div>
          ${C.vBars(tierRows.map((r) => ({ label: r.t, value: r.mttr == null ? 0 : (r.mttr / S.TIERS[r.t].slaHours) * 100, target: 100, color: r.mttr != null && r.mttr > S.TIERS[r.t].slaHours ? css('--bad') : TIER_COLOR(r.t), valueLabel: r.mttr == null ? 'no data' : hrs(r.mttr) + ' / ' + hrs(S.TIERS[r.t].slaHours), title: r.mttr == null ? 'nothing closed yet' : Math.round((r.mttr / S.TIERS[r.t].slaHours) * 100) + '% of SLA' })), { yFmt: (v) => Math.round(v) + '%', yMax: Math.max(150, C.niceMax(Math.max(...tierRows.map((r) => (r.mttr == null ? 0 : (r.mttr / S.TIERS[r.t].slaHours) * 100))))) })}</div>
        <div class="card"><div class="card-head"><div><h2>Open SLA status by team</h2><p>Who is behind, and by how much.</p></div></div>${C.hStack(teamRows, { w: 460, labelW: 150, rowH: 28 })}
          <div class="legend">${['breached', 'at_risk', 'on_track'].map((s) => `<span><i style="background:${STATE_COLOR[s]}"></i>${stateLabel[s]}</span>`).join('')}</div></div>
      </div>

      <div class="grid g-2 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Risk removed per week</h2><p>Risk points of the findings closed each week.</p></div></div>
          ${C.vBars(removed.map((list, i) => ({ label: weekLabel(weekStarts[i]), value: list.reduce((s, f) => s + f.risk, 0), color: css('--ok'), title: list.map((f) => f.cve).join(', ') || 'nothing closed', valueLabel: list.length ? list.reduce((s, f) => s + f.risk, 0).toFixed(0) : '' })), { yFmt: (v) => v.toFixed(0) })}
          <div class="card-foot">${totalRemoved.toFixed(0)} risk points removed in ${weeks} weeks by closing ${removed.flat().length} findings.</div></div>
        <div class="card"><div class="card-head"><div><h2>Open risk and open findings</h2><p>Risk (left axis) should fall faster than the count (right axis): that means the right things are being patched first.</p></div></div>
          ${C.timeChart([{ name: 'Open risk', color: css('--accent'), area: true, step: true, points: series.map((p) => ({ t: p.t, v: p.risk })) }, { name: 'Open findings', color: css('--p2'), dash: true, step: true, axis: 'right', points: openCount }], { yFmt: (v) => v.toFixed(0), y2Fmt: (v) => v.toFixed(0) })}
          <div class="legend"><span><i style="background:${css('--accent')}"></i>Open risk</span><span><i style="background:${css('--p2')}"></i>Open findings</span></div></div>
      </div>

      <div class="grid g-2 top" style="margin-top:16px">
        <div class="card"><div class="card-head"><div><h2>Breached right now</h2><p>${breached.length} finding${breached.length === 1 ? '' : 's'} past SLA. Escalate or apply the interim mitigation from the ticket.</p></div></div>
          <div class="table-wrap"><table><tbody>${breached.map((f) => `<tr class="row-link" data-asset="${esc(f.assetId)}"><td>${tierBadge(f.tier)}</td><td><span class="mono">${esc(f.cve)}</span> ${kevBadge(f)}<div class="sub-line">${esc(f.assetName)} · ${esc(teamName(f.owner))}</div></td><td>${countdown(f)}</td><td>${ticketBtn(f, true)}</td></tr>`).join('') || '<tr><td class="empty">Nothing breached.</td></tr>'}</tbody></table></div></div>
        <div class="card"><div class="card-head"><div><h2>Daily pipeline runs</h2><p>One row per day from the scheduled job, using that day's live EPSS and KEV.</p></div></div>
          ${live.length > 1 ? C.timeChart([{ name: 'Open risk', color: css('--accent'), area: true, step: true, points: live.map((h) => ({ t: Date.parse(h.date), v: h.openRisk })) }, { name: 'SLA breached', color: css('--bad'), axis: 'right', points: live.map((h) => ({ t: Date.parse(h.date), v: h.slaBreached })) }], { yFmt: (v) => v.toFixed(0), y2Fmt: (v) => v.toFixed(0) }) : `<div class="note">${live.length ? 'One live run so far.' : 'No live runs yet.'} The daily GitHub Action adds a row each morning; a trend appears after the second run. Until then the charts above reconstruct history from each finding's detected and fixed dates.</div>`}
          ${live.length ? `<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Date</th><th>EPSS date</th><th class="num">Open</th><th class="num">Risk</th><th class="num">P0</th><th class="num">Breached</th></tr></thead><tbody>${live.slice(-7).reverse().map((h) => `<tr><td>${esc(h.date)}</td><td>${esc((h.epssScoreDate || '').slice(0, 10))}</td><td class="num">${h.openFindings}</td><td class="num">${h.openRisk}</td><td class="num">${h.byTier.P0}</td><td class="num">${h.slaBreached}</td></tr>`).join('')}</tbody></table></div>` : ''}</div>
      </div>`;
  }

  /* ---------- TICKETS ---------- */
  const modal = document.getElementById('modal');
  let current = null;

  function ticketOpts() {
    return { epssDate: (snap.meta.epss.scoreDate || 'sample').slice(0, 10), kevVersion: snap.meta.kev.catalogVersion || 'sample', link: location.href.split('#')[0] + '#asset/' };
  }

  function buildFor(f) {
    const a = assetsById[f.assetId];
    const o = ticketOpts();
    o.link += a.id;
    return R.buildTicket(f, a, o);
  }

  function combine(findings) {
    const a = assetsById[findings[0].assetId];
    const parts = findings.map(buildFor);
    const top = findings[0];
    return {
      summary: `[${top.tier}] Patch ${findings.length} vulnerabilities on ${a.name} - first due ${R.fmtDate(Math.min(...findings.map((f) => f.sla.due)))}`,
      priority: S.TIERS[top.tier].jira,
      dueDate: R.fmtDate(Math.min(...findings.map((f) => f.sla.due))),
      labels: [...new Set(parts.flatMap((p) => p.labels))],
      jiraWiki: parts.map((p) => `h2. ${p.summary}\n${p.jiraWiki}`).join('\n\n----\n\n'),
      markdown: parts.map((p) => `## ${p.summary}\n${p.markdown}`).join('\n\n---\n\n'),
    };
  }

  function openTicket(findings) {
    const t = findings.length === 1 ? buildFor(findings[0]) : combine(findings);
    current = { findings, ticket: t, mode: 'jira' };
    renderModal();
    modal.classList.add('open');
  }

  function currentTicketFromForm() {
    const t = Object.assign({}, current.ticket);
    t.summary = document.getElementById('tSummary').value;
    t.priority = document.getElementById('tPriority').value;
    t.dueDate = document.getElementById('tDue').value;
    t.labels = document.getElementById('tLabels').value.split(/[\s,]+/).filter(Boolean);
    if (current.mode === 'jira') t.jiraWiki = document.getElementById('tBody').value;
    else t.markdown = document.getElementById('tBody').value;
    return t;
  }

  function renderModal() {
    const t = current.ticket;
    const cfg = state.jira;
    const f0 = current.findings[0];
    modal.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">
      <div class="modal-head"><div><h2 id="mTitle">Create remediation ticket</h2><div class="muted" style="font-size:12.5px">${current.findings.length === 1 ? `${esc(f0.cve)} on ${esc(f0.assetName)}` : `${current.findings.length} findings on ${esc(f0.assetName)}`} · prefilled from KEV, EPSS, reachability and the ${esc((R.PLAYBOOKS[f0.remediation] || {}).label || '')} playbook</div></div>
        <div class="btn-row"><div class="seg"><button data-mode="jira" class="${current.mode === 'jira' ? 'on' : ''}">Jira</button><button data-mode="github" class="${current.mode === 'github' ? 'on' : ''}">GitHub issue</button></div><button class="icon-btn" data-close aria-label="Close">✕</button></div></div>
      <div class="modal-body">
        <div class="field"><label for="tSummary">Summary</label><input id="tSummary" value="${esc(t.summary)}"></div>
        <div class="fields-row">
          <div class="field"><label for="tPriority">Priority</label><select id="tPriority">${['Highest', 'High', 'Medium', 'Low', 'Lowest'].map((p) => `<option ${p === t.priority ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
          <div class="field"><label for="tDue">Due date (SLA)</label><input id="tDue" type="date" value="${esc(t.dueDate)}"></div>
          <div class="field"><label for="tLabels">Labels</label><input id="tLabels" value="${esc(t.labels.join(' '))}"></div>
        </div>
        <div class="field"><label for="tBody">Description (${current.mode === 'jira' ? 'Jira wiki markup' : 'Markdown'})</label><textarea id="tBody">${esc(current.mode === 'jira' ? t.jiraWiki : t.markdown)}</textarea></div>
        ${current.mode === 'jira' && !cfg.baseUrl ? `<div class="note">Set your Jira site and project in <a href="#" data-settings>settings</a> to open the prefilled Create screen directly. Until then you can copy the description or the API payload.</div>` : ''}
      </div>
      <div class="modal-foot"><div class="btn-row">
          <button class="btn" data-act="copy">Copy description</button>
          ${current.mode === 'jira' ? '<button class="btn" data-act="curl">Copy curl (REST API)</button><button class="btn" data-act="json">Copy / download payload</button>' : ''}
          <button class="btn" data-settings>Settings</button></div>
        <div class="btn-row">${current.mode === 'jira' && !cfg.baseUrl ? '<button class="btn primary" data-settings>Set Jira site to open</button>' : `<a class="btn primary" id="openLink" data-act="open" target="_blank" rel="noopener" href="${esc(ticketUrl(t))}">${current.mode === 'jira' ? 'Open in Jira' : 'Open GitHub issue'} ↗</a>`}</div></div></div>`;
  }

  function ticketUrl(t) {
    return current.mode === 'jira' ? R.jiraCreateUrl(t, state.jira) : R.githubIssueUrl(t, state.jira.githubRepo);
  }

  function markTicketed() {
    for (const f of current.findings) state.tickets[f.id] = { at: Date.now(), via: current.mode };
    LS.set('tickets', state.tickets);
  }

  modal.addEventListener('click', async (e) => {
    if (e.target === modal || e.target.closest('[data-close]')) { modal.classList.remove('open'); route(); return; }
    const mode = e.target.closest('[data-mode]');
    if (mode) { current.ticket = currentTicketFromForm(); current.mode = mode.dataset.mode; renderModal(); return; }
    if (e.target.closest('[data-settings]')) { e.preventDefault(); openSettings(); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const t = currentTicketFromForm();
    const payload = R.jiraPayload(t, state.jira);
    if (act.dataset.act === 'copy') { await copy(current.mode === 'jira' ? t.jiraWiki : t.markdown); toast('Description copied'); }
    if (act.dataset.act === 'curl') { await copy(R.curlCommand(payload, state.jira)); toast('curl command copied. Set JIRA_EMAIL and JIRA_API_TOKEN first.'); }
    if (act.dataset.act === 'json') { await copy(JSON.stringify(payload, null, 2)); download(`${current.findings[0].assetId}-${current.findings[0].cve}.jira.json`, JSON.stringify(payload, null, 2), 'application/json'); markTicketed(); toast('Payload copied and downloaded. Post it with: node pipeline/jira.js file.json'); }
    if (act.dataset.act === 'open') {
      // A real link (not window.open) so it works inside sandboxed frames too.
      act.href = ticketUrl(t);
      markTicketed();
      toast('Opened prefilled ' + (current.mode === 'jira' ? 'Jira' : 'GitHub') + ' form in a new tab');
    }
  });

  function bulkTickets(tier) {
    const list = queue.filter((f) => f.tier === tier);
    if (!list.length) { toast(`No open ${tier} findings`); return; }
    const issueUpdates = list.map((f) => R.jiraPayload(buildFor(f), state.jira));
    current = { findings: list, ticket: null, mode: 'bulk' };
    const body = JSON.stringify({ issueUpdates }, null, 2);
    const base = (state.jira.baseUrl || 'https://your-company.atlassian.net').replace(/\/+$/, '');
    modal.innerHTML = `<div class="modal"><div class="modal-head"><div><h2>${list.length} ${tier} tickets</h2><div class="muted" style="font-size:12.5px">One ticket per finding, ready for Jira's bulk create endpoint.</div></div><button class="icon-btn" data-close aria-label="Close">✕</button></div>
      <div class="modal-body"><table><tbody>${list.map((f) => `<tr><td>${tierBadge(f.tier)}</td><td class="mono">${esc(f.cve)}</td><td>${esc(f.assetName)}</td><td>${countdown(f)}</td></tr>`).join('')}</tbody></table>
        <div class="note">Post with <span class="mono">node pipeline/jira.js bulk.json</span>, or: <span class="mono">curl -u "$JIRA_EMAIL:$JIRA_API_TOKEN" -H 'Content-Type: application/json' -X POST ${esc(base)}/rest/api/2/issue/bulk -d @bulk.json</span></div></div>
      <div class="modal-foot"><span></span><div class="btn-row"><button class="btn primary" id="bulkDl">Copy / download bulk payload</button></div></div></div>`;
    modal.classList.add('open');
    document.getElementById('bulkDl').addEventListener('click', () => {
      copy(body);
      download(`assetpatch-${tier}-bulk.json`, body, 'application/json');
      for (const f of list) state.tickets[f.id] = { at: Date.now(), via: 'bulk' };
      LS.set('tickets', state.tickets);
      toast('Bulk payload copied and downloaded');
    });
  }

  function openSettings() {
    const c = state.jira;
    modal.innerHTML = `<div class="modal" style="width:min(560px,100%)"><div class="modal-head"><h2>Ticketing settings</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
      <div class="modal-body">
        <div class="field"><label>Jira site URL</label><input id="sBase" placeholder="https://your-company.atlassian.net" value="${esc(c.baseUrl)}"></div>
        <div class="fields-row"><div class="field"><label>Project key</label><input id="sKey" value="${esc(c.projectKey)}"></div><div class="field"><label>Project id (for Create URL)</label><input id="sPid" placeholder="10001" value="${esc(c.projectId)}"></div><div class="field"><label>Issue type id</label><input id="sItid" placeholder="10002" value="${esc(c.issueTypeId)}"></div></div>
        <div class="field"><label>Issue type name (API payload)</label><input id="sIt" value="${esc(c.issueType)}"></div>
        <div class="field"><label>GitHub repo for issues (owner/repo)</label><input id="sGh" value="${esc(c.githubRepo)}"></div>
        <div class="note">Saved in this browser only. No credentials are stored here; API calls use <span class="mono">JIRA_API_TOKEN</span> from your shell or CI secrets.</div></div>
      <div class="modal-foot"><span></span><button class="btn primary" id="sSave">Save</button></div></div>`;
    modal.classList.add('open');
    document.getElementById('sSave').addEventListener('click', () => {
      state.jira = { baseUrl: val('sBase'), projectKey: val('sKey'), projectId: val('sPid'), issueTypeId: val('sItid'), issueType: val('sIt') || 'Task', githubRepo: val('sGh') };
      LS.set('jira', state.jira);
      toast('Settings saved');
      if (current && current.ticket) { renderModal(); } else { modal.classList.remove('open'); }
    });
  }
  const val = (id) => document.getElementById(id).value.trim();

  /* ---------- utils ---------- */
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }
  let toastTimer;
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.style.display = 'block';
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = 'none'; }, 2600);
  }

  /* tooltips */
  const tip = document.getElementById('tooltip');
  document.addEventListener('mousemove', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (!el) { tip.style.display = 'none'; return; }
    const [h, ...rest] = el.getAttribute('data-tip').split('|');
    tip.innerHTML = `<b>${esc(h)}</b>${rest.length ? '<br>' + rest.map(esc).join('<br>') : ''}`;
    tip.style.display = 'block';
    const x = Math.min(window.innerWidth - tip.offsetWidth - 10, e.clientX + 14);
    const y = Math.min(window.innerHeight - tip.offsetHeight - 10, e.clientY + 14);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  });

  /* global clicks */
  document.addEventListener('click', (e) => {
    if (modal.contains(e.target)) return;
    const tk = e.target.closest('[data-ticket]');
    if (tk) { e.stopPropagation(); const f = scored.find((x) => x.id === tk.dataset.ticket); if (f) openTicket([f]); return; }
    const ta = e.target.closest('[data-ticket-asset]');
    if (ta) { openTicket(S.sortQueue(byAsset[ta.dataset.ticketAsset].open)); return; }
    const bk = e.target.closest('[data-bulk]');
    if (bk) { bulkTickets(bk.dataset.bulk); return; }
    const chip = e.target.closest('button.chip-asset[data-asset]');
    if (chip) { location.hash = '#asset/' + chip.dataset.asset; return; }
    if (e.target.closest('a, button, input, select, label')) return;
    const as = e.target.closest('[data-asset]');
    if (as) { location.hash = '#asset/' + as.dataset.asset; }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal.classList.contains('open')) { modal.classList.remove('open'); route(); } });
  document.getElementById('settingsBtn').addEventListener('click', (e) => { e.preventDefault(); current = null; openSettings(); });
  document.getElementById('navToggle').addEventListener('click', () => { document.getElementById('sidebar').classList.add('open'); document.getElementById('scrim').classList.add('open'); });
  document.getElementById('scrim').addEventListener('click', () => { document.getElementById('sidebar').classList.remove('open'); document.getElementById('scrim').classList.remove('open'); });
  const gs = document.getElementById('globalSearch');
  gs.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    state.queueFilter = Object.assign({}, state.queueFilter, { q: gs.value, tier: '' });
    if (location.hash === '#queue') renderQueue(); else location.hash = '#queue';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.matches('input, textarea, select')) { e.preventDefault(); gs.focus(); }
  });
  document.getElementById('themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.dataset.theme = cur === 'light' ? 'dark' : 'light';
    LS.set('theme', document.documentElement.dataset.theme);
    themeIcon();
    route();
  });

  /* ---------- router ---------- */
  function route() {
    const h = location.hash.replace(/^#/, '') || 'overview';
    tip.style.display = 'none';
    renderCounts();
    if (!h.startsWith('queue')) gs.value = '';
    else gs.value = state.queueFilter.q || '';
    if (h === 'queue-p0') { state.queueFilter.tier = 'P0'; renderQueue('queue-p0'); return; }
    if (h.startsWith('asset/')) renderAsset(decodeURIComponent(h.slice(6)));
    else if (h === 'queue') renderQueue();
    else if (h === 'assets') renderAssets();
    else if (h === 'sla') renderSla();
    else renderOverview();
  }
  window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

  function themeIcon() {
    const light = (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')) === 'light';
    const b = document.getElementById('themeBtn');
    b.innerHTML = light
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M21 13A9 9 0 1111 3a7 7 0 0010 10z"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
    b.setAttribute('aria-label', light ? 'Switch to dark mode' : 'Switch to light mode');
  }
  const savedTheme = LS.get('theme', null);
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  themeIcon();
  recompute();
  renderHeader();
  route();
  setInterval(() => { if (!modal.classList.contains('open') && !document.activeElement.matches('input, select, textarea')) { recompute(); route(); } }, 60000);
})();

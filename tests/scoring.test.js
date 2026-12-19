'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/scoring');
const R = require('../lib/remediation');
const { parseEpss, resolveDate } = require('../pipeline/build');

const NOW = Date.parse('2026-12-19T12:00:00Z');
const asset = (reachability, extra) => Object.assign({ id: 'a', name: 'A', owner: 't', env: 'prod', criticality: 'high', exposure: { reachability } }, extra);
const finding = (extra) => Object.assign({ cve: 'CVE-1', component: 'x', installed: '1', fixed: '2', status: 'open', detected: new Date(NOW - 3600e3).toISOString(), remediation: 'os_patch', epss: 0.02, cvss: 7.5 }, extra);

test('KEV on an internet asset is a P0 emergency', () => {
  assert.equal(S.tierFor(finding({ kev: true }), asset('internet_unauth')), 'P0');
  assert.equal(S.tierFor(finding({ kev: true }), asset('internet_auth')), 'P0');
});

test('the same KEV bug behind the VPN or internally drops to P1, isolated to P2', () => {
  assert.equal(S.tierFor(finding({ kev: true }), asset('vpn')), 'P1');
  assert.equal(S.tierFor(finding({ kev: true }), asset('internal')), 'P1');
  assert.equal(S.tierFor(finding({ kev: true }), asset('isolated')), 'P2');
});

test('high EPSS is prioritized by reachability', () => {
  const f = finding({ epss: 0.4 });
  assert.equal(S.tierFor(f, asset('internet_unauth')), 'P1');
  assert.equal(S.tierFor(f, asset('internal')), 'P2');
  assert.ok(S.riskScore(f, asset('internet_unauth')) > S.riskScore(f, asset('internet_auth')));
  assert.ok(S.riskScore(f, asset('internet_auth')) > S.riskScore(f, asset('vpn')));
  assert.ok(S.riskScore(f, asset('vpn')) > S.riskScore(f, asset('isolated')));
});

test('threshold moves findings between tiers', () => {
  const f = finding({ epss: 0.07 });
  assert.equal(S.tierFor(f, asset('internal'), { epssThreshold: 0.1 }), 'P3');
  assert.equal(S.tierFor(f, asset('internal'), { epssThreshold: 0.05 }), 'P2');
});

test('compensating controls drop one tier but KEV never below P3', () => {
  assert.equal(S.tierFor(finding({ kev: true, virtualPatch: true }), asset('internet_unauth')), 'P1');
  assert.equal(S.tierFor(finding({ kev: true, codeReachable: false }), asset('isolated')), 'P3');
});

test('risk is 100 for KEV on a critical internet asset', () => {
  assert.equal(S.riskScore(finding({ kev: true }), asset('internet_unauth', { criticality: 'critical' })), 100);
});

test('SLA clock starts at the later of detection and KEV date added', () => {
  const det = NOW - 10 * S.DAY;
  const f = finding({ kev: true, detected: new Date(det).toISOString(), kevDateAdded: new Date(NOW - 2.5 * S.DAY).toISOString() });
  const sla = S.slaFor(f, 'P1', { now: NOW });
  assert.equal(sla.start, NOW - 2.5 * S.DAY);
  assert.equal(sla.state, 'at_risk');
  const late = S.slaFor(finding({ detected: new Date(NOW - 2 * S.DAY).toISOString() }), 'P0', { now: NOW });
  assert.equal(late.state, 'breached');
});

test('fixed findings report met / missed and feed MTTR', () => {
  const det = NOW - 5 * S.DAY;
  const met = finding({ status: 'fixed', detected: new Date(det).toISOString(), fixedAt: new Date(det + 10 * S.HOUR).toISOString() });
  const scored = S.scoreInventory([asset('internet_unauth', { findings: [Object.assign({ kev: true }, met)] })], { now: NOW });
  assert.equal(scored[0].sla.state, 'met');
  assert.equal(Math.round(S.mttrHours(scored)), 10);
});

test('risk series drops when a finding is fixed', () => {
  const a = asset('internet_unauth', { findings: [finding({ kev: true, status: 'fixed', detected: new Date(NOW - 10 * S.DAY).toISOString(), fixedAt: new Date(NOW - 5 * S.DAY).toISOString() })] });
  const scored = S.scoreInventory([a], { now: NOW });
  assert.ok(S.riskAt(scored, NOW - 7 * S.DAY) > 0);
  assert.equal(S.riskAt(scored, NOW - 1 * S.DAY), 0);
});

test('EPSS CSV parser reads the header and picks wanted CVEs', () => {
  const csv = '#model_version:v2025.03.14,score_date:2026-12-19T00:00:00+0000\ncve,epss,percentile\nCVE-1,0.5,0.99\nCVE-2,0.001,0.2\n';
  const out = parseEpss(csv, new Set(['CVE-2']));
  assert.equal(out.meta.model_version, 'v2025.03.14');
  assert.equal(out.total, 2);
  assert.deepEqual(out.scores.get('CVE-2'), { epss: 0.001, percentile: 0.2 });
  assert.equal(out.scores.has('CVE-1'), false);
});

test('relative dates resolve against the run time', () => {
  assert.equal(resolveDate('-1d12h', NOW), new Date(NOW - 36 * S.HOUR).toISOString());
  assert.equal(resolveDate('2026-01-02T00:00:00Z', NOW), '2026-01-02T00:00:00.000Z');
});

test('ticket has summary, Jira priority, due date and remediation steps', () => {
  const a = asset('internet_unauth', { name: 'Gateway', vendor: 'Citrix', product: 'ADC', exposure: { reachability: 'internet_unauth', ha: true } });
  const f = S.scoreInventory([Object.assign(a, { findings: [finding({ cve: 'CVE-2023-4966', kev: true, kevDateAdded: '2023-10-18', remediation: 'vendor_hotfix' })] })], { now: NOW })[0];
  const t = R.buildTicket(f, a);
  assert.match(t.summary, /^\[P0\] Patch CVE-2023-4966 on Gateway/);
  assert.equal(t.priority, 'Highest');
  assert.match(t.jiraWiki, /kill all active and persistent sessions/);
  assert.match(t.jiraWiki, /passive HA node first/);
  const p = R.jiraPayload(t, { projectKey: 'SEC' });
  assert.equal(p.fields.project.key, 'SEC');
  assert.equal(p.fields.duedate, t.dueDate);
  assert.match(R.jiraCreateUrl(t, { baseUrl: 'https://x.atlassian.net/' }), /^https:\/\/x\.atlassian\.net\/secure\/CreateIssueDetails!init\.jspa\?/);
});

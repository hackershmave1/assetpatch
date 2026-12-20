#!/usr/bin/env node
/*
 * Create Jira issues from payloads exported by the dashboard.
 *
 *   node pipeline/jira.js ticket.jira.json            dry run: prints what would be sent
 *   node pipeline/jira.js ticket.jira.json --send     creates the issue
 *   node pipeline/jira.js assetpatch-P0-bulk.json --send   bulk create
 *   node pipeline/jira.js --tier P0 [--send]          build payloads straight from data/snapshot.json
 *
 * Environment: JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT_KEY (default SEC)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const S = require('../lib/scoring');
const R = require('../lib/remediation');

function fromSnapshot(tier) {
  const snap = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data/snapshot.json'), 'utf8'));
  const byId = Object.fromEntries(snap.assets.map((a) => [a.id, a]));
  const queue = S.sortQueue(S.scoreInventory(snap.assets, { epssThreshold: snap.meta.epssThreshold })).filter((f) => !tier || f.tier === tier);
  const cfg = { projectKey: process.env.JIRA_PROJECT_KEY || 'SEC' };
  const opts = { epssDate: (snap.meta.epss.scoreDate || 'sample').slice(0, 10), kevVersion: snap.meta.kev.catalogVersion || 'sample' };
  return { issueUpdates: queue.map((f) => R.jiraPayload(R.buildTicket(f, byId[f.assetId], opts), cfg)) };
}

async function main() {
  const args = process.argv.slice(2);
  const send = args.includes('--send');
  const tierIdx = args.indexOf('--tier');
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--tier');
  let body;
  if (tierIdx >= 0) body = fromSnapshot(args[tierIdx + 1]);
  else if (file) body = JSON.parse(fs.readFileSync(file, 'utf8'));
  else {
    console.error('usage: node pipeline/jira.js <payload.json> [--send] | --tier P0 [--send]');
    process.exit(2);
  }
  const bulk = Array.isArray(body.issueUpdates);
  const count = bulk ? body.issueUpdates.length : 1;
  const summaries = (bulk ? body.issueUpdates : [body]).map((p) => p.fields.summary);

  if (!send) {
    console.log(`Dry run: would create ${count} issue(s):`);
    for (const s of summaries) console.log('  - ' + s);
    console.log('\nAdd --send (with JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN set) to create them.');
    return;
  }
  const base = (process.env.JIRA_BASE_URL || '').replace(/\/+$/, '');
  const { JIRA_EMAIL, JIRA_API_TOKEN } = process.env;
  if (!base || !JIRA_EMAIL || !JIRA_API_TOKEN) {
    console.error('Set JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN.');
    process.exit(2);
  }
  const res = await fetch(`${base}/rest/api/2/issue${bulk ? '/bulk' : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64') },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Jira returned HTTP ${res.status}:`, JSON.stringify(out, null, 2));
    process.exit(1);
  }
  const issues = bulk ? out.issues || [] : [out];
  for (const i of issues) console.log(`Created ${i.key}  ${base}/browse/${i.key}`);
  if (bulk && out.errors && out.errors.length) console.error('Some issues failed:', JSON.stringify(out.errors, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

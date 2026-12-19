# AssetPatch

A mock asset inventory that closes the patch gap: every day it pulls **EPSS** and the **CISA KEV** catalog, joins them onto the assets you own, weighs each finding by **how reachable the asset really is**, and turns thousands of CVEs into a short, SLA-driven patch queue with one-click remediation tickets.

Open `docs/index.html` in a browser (no server or build step needed), or serve `docs/` with GitHub Pages.

| View | What you can do there |
|---|---|
| **Overview** | KPIs (P0s, SLA breaches, compliance, MTTR, open risk trend), "do these first" list, noise-to-queue funnel, priority matrix, exposure map, risk burndown, Pareto of biggest wins |
| **Patch queue** | Filter and sort every open finding, export CSV, create single or bulk tickets |
| **Assets** | Inventory cards ranked by risk; drill into any asset for its exposure path, findings, 48h health metrics, exploit attempts, logs, timeline and software inventory |
| **SLA & risk** | SLA policy and compliance per tier, MTTR vs target, SLA status by team, risk removed per week, breached list, daily pipeline history |

The **EPSS threshold** slider in the header re-tiers everything live.

## How it works

```mermaid
flowchart LR
  EPSS["EPSS daily CSV<br/>epss.empiricalsecurity.com"] --> B
  KEV["CISA KEV JSON"] --> B
  INV["data/inventory.json<br/>assets, exposure, findings"] --> B
  OBS["Observability provider<br/>mock / Prometheus / ..."] --> B
  B["pipeline/build.js<br/>(GitHub Action, daily)"] --> SNAP["data/snapshot.json<br/>docs/data.js"]
  B --> Q["data/queue.csv"]
  B --> H["data/history.json"]
  SNAP --> UI["docs/ dashboard"]
  UI --> J["Jira / GitHub issue<br/>prefilled remediation"]
```

`pipeline/build.js` downloads the same file as

```bash
curl -sL https://epss.empiricalsecurity.com/epss_scores-current.csv.gz | gunzip -c
```

plus `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`, enriches every finding, collects observability, scores the inventory with `lib/scoring.js` (the same file the browser uses, so the CSV queue and the on-screen queue always agree) and commits the result. With no internet access it falls back to the clearly labelled samples in `data/sample-feeds/`; the scheduled run uses `--strict` so it never commits sample data.

## Scoring model

```
exploitability  E = 1.0 if on CISA KEV, else EPSS (probability of exploitation in 30 days)
reachability    R = internet/no auth 1.0 · internet + auth 0.6 · VPN 0.35 · internal 0.2 · isolated 0.05
mitigation      M = × 0.5 WAF virtual patch · × 0.3 vulnerable code path not loaded
criticality     C = critical 1.25 · high 1.0 · medium 0.8 · low 0.6
risk            = 100 × E × R × M × C / 1.25        (0-100)
```

| Tier | Rule | SLA |
|---|---|---|
| **P0 Emergency** | On KEV and reachable from the internet | 24 hours |
| **P1 Critical** | On KEV (not internet), or EPSS ≥ threshold on an internet asset | 3 days |
| **P2 High** | EPSS ≥ threshold elsewhere, KEV on an isolated asset, or a mitigated P1 | 14 days |
| **P3 Medium** | EPSS ≥ 1% or CVSS ≥ 7 | 30 days |
| **P4 Low** | Everything else | 90 days |

Compensating controls drop a finding one tier, but an actively exploited (KEV) bug never goes below P3. The **SLA clock** starts at the later of detection and the date CISA added the CVE to KEV, matching "patch internet-facing systems within 24 hours of an exploit becoming available".

**Measuring it:** SLA compliance = closed findings fixed before their due date; MTTR = mean time from SLA clock start to fix; open risk = sum of risk over open findings, reconstructed per day from detected/fixed dates and also recorded daily in `data/history.json`.

## Tickets

Every **Create ticket** button builds a prefilled ticket from the finding, the asset and a remediation playbook (`lib/remediation.js`):

- why it is prioritized (KEV date, EPSS, reachability, criticality, risk removed)
- ordered remediation steps for the fix type (vendor hotfix with HA order, OS package + reboot, image rebuild + rolling deploy, dependency upgrade)
- CVE-specific follow-ups, for example killing sessions after patching Citrix Bleed or hunting for web shells after MOVEit
- interim mitigations if the SLA cannot be met, verification and rollback

From the dialog you can open Jira's Create screen prefilled, open a prefilled GitHub issue, copy a `curl` for the Jira REST API, or download the payload. Configure your Jira site and project under ⚙ (stored in your browser only). To post payloads from the command line:

```bash
export JIRA_BASE_URL=https://your-company.atlassian.net JIRA_EMAIL=you@company.com JIRA_API_TOKEN=...
node pipeline/jira.js --tier P0            # dry run from the latest snapshot
node pipeline/jira.js --tier P0 --send     # create the issues (bulk endpoint)
node pipeline/jira.js ticket.jira.json --send
```

## Run it

```bash
npm run build            # live feeds (falls back to samples if offline)
npm run build:offline    # sample feeds
npm test                 # scoring, parser, ticket and dashboard smoke tests
npm run serve            # http://localhost:8080
```

Node 20+ and no dependencies. The daily workflow is `.github/workflows/daily.yml` (06:30 UTC, or run it by hand with a custom threshold).

## Making it real

- **Inventory:** replace `data/inventory.json` with an export from your CMDB, cloud asset inventory or scanner. Each asset needs `exposure.reachability` (`internet_unauth`, `internet_auth`, `vpn`, `internal`, `isolated`) and its findings (`cve`, `component`, `installed`, `fixed`, `detected`, `status`, `remediation`). ISO dates and relative dates (`-2d`, `-36h`) both work.
- **Reachability:** derive it from security groups / firewall rules, load balancer listeners and auth config instead of setting it by hand.
- **Observability:** add a provider in `pipeline/observability.js` (Datadog, CloudWatch, Grafana) returning the documented shape; `prometheus` is included and reads `PROMETHEUS_URL` plus per-asset queries.
- **Automation:** for low-risk asset classes, wire the P0/P1 queue straight into your patch automation instead of a ticket; manual approval is now the main source of delay.

All assets, findings, telemetry and IP addresses in this repo are fictional (logs use RFC 5737 documentation ranges).

# AssetPatch

A mock asset inventory that closes the patch gap: every day it pulls **EPSS** and the **CISA KEV** catalog, joins them onto the assets you own, weighs each finding by **how reachable the asset really is**, and turns thousands of CVEs into a short, SLA-driven patch queue with one-click remediation tickets.

Open `docs/index.html` in a browser (no server or build step needed), or serve `docs/` with GitHub Pages.

| View | What you can do there |
|---|---|
| **Overview** | KPIs (P0s, SLA breaches, compliance, MTTR, open risk trend), "do these first" list, exposure-tier triage breakdown, priority matrix, exposure map, risk burndown, Pareto of biggest wins |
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

## Prioritization framework

AssetPatch ranks by **exposure first**, then by exploitation evidence, then by how much the asset matters. The rule lives in `tierFor()` in `lib/scoring.js` and is covered by `tests/scoring.test.js`.

1. **Start from the exposure tier**: how an attacker reaches the vulnerable code.

   | Exposure tier | Meaning | Starting priority |
   |---|---|---|
   | 1 | Internet-facing, pre-auth | P1 |
   | 2 | Internet-facing, behind auth | P2 |
   | 3 | Internal (VPN or internal network) | P3 |
   | 4 | Not reachable (isolated network, or the vulnerable code is not loaded) | P4 |

2. **KEV jumps a finding up one tier.** A bug on CISA KEV is being exploited now, so KEV on an internal server (P2) outranks a non-KEV, low-EPSS bug behind auth (P3), and KEV on a pre-auth internet asset is the P0 emergency.
3. **Low EPSS drops a finding one tier** (not on KEV and EPSS below the threshold, 10% by default and adjustable in the header). A WAF virtual patch also drops one tier.
4. **An unreachable KEV bug is never dropped.** It is held at P3 instead of P4 and flagged "Check reachability", because reachability analysis can miss a path.
5. **Inside a tier, EPSS and asset criticality set the order**, through the risk score below. The same pre-auth bug on the payments API sorts ahead of the marketing site.

```
exploitability  E = 1.0 if on CISA KEV, else EPSS (probability of exploitation in 30 days)
reachability    R = internet/no auth 1.0 · internet + auth 0.6 · VPN 0.35 · internal 0.2 · isolated 0.05
mitigation      M = × 0.5 WAF virtual patch · × 0.3 vulnerable code path not loaded
criticality     C = critical 1.25 · high 1.0 · medium 0.8 · low 0.6
risk            = 100 × E × R × M × C / 1.25        (0-100)
```

Queue order: priority tier, then KEV first, then risk, then EPSS, then due date.

| Priority | Typical findings | SLA |
|---|---|---|
| **P0 Emergency** | Internet pre-auth and on KEV | 24 hours |
| **P1 Critical** | Internet pre-auth, or behind auth and on KEV | 3 days |
| **P2 High** | Behind auth with EPSS ≥ threshold, internal on KEV, or a mitigated P1 | 14 days |
| **P3 Medium** | Internal, behind auth with low EPSS, or KEV marked unreachable (manual check) | 30 days |
| **P4 Low** | Not reachable, or internal with low EPSS and not on KEV | 90 days |

The **SLA clock** starts at the later of detection and the date CISA added the CVE to KEV, matching "patch internet-facing systems within 24 hours of an exploit becoming available".

## The demo data

The company and its assets are fictional, but every finding is a **real CVE** (mostly from 2025: CitrixBleed 2, React2Shell, the Next.js middleware bypass, GoAnywhere MFT, SAP NetWeaver Visual Composer, WSUS, IngressNightmare, Redis "RediShell" and others) on the kind of asset a real enterprise runs it on. KEV status and EPSS scores are the real values, read on 2026-12-20 from the FIRST EPSS API and NVD's CISA KEV fields, and stored in `data/sample-feeds/` (see its README for per-CVE dates). The daily workflow replaces them with the full live feeds.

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
npm run build            # live feeds (falls back to the offline snapshot)
npm run build:offline    # offline snapshot of real EPSS and KEV values
npm test                 # scoring, parser, ticket and dashboard smoke tests
npm run serve            # http://localhost:8080
```

Node 20+ and no dependencies. The daily workflow is `.github/workflows/daily.yml` (06:30 UTC, or run it by hand with a custom threshold).

## Making it real

- **Inventory:** replace `data/inventory.json` with an export from your CMDB, cloud asset inventory or scanner. Each asset needs `exposure.reachability` (`internet_unauth`, `internet_auth`, `vpn`, `internal`, `isolated`) and its findings (`cve`, `component`, `installed`, `fixed`, `detected`, `status`, `remediation`). ISO dates and relative dates (`-2d`, `-36h`) both work.
- **Reachability:** derive it from security groups / firewall rules, load balancer listeners and auth config instead of setting it by hand.
- **Observability:** add a provider in `pipeline/observability.js` (Datadog, CloudWatch, Grafana) returning the documented shape; `prometheus` is included and reads `PROMETHEUS_URL` plus per-asset queries.
- **Automation:** for low-risk asset classes, wire the P0/P1 queue straight into your patch automation instead of a ticket; manual approval is now the main source of delay.

All assets, telemetry and IP addresses in this repo are fictional (logs use RFC 5737 documentation ranges). The CVEs and their scores are real.

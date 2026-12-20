/*
 * AssetPatch remediation playbooks and ticket builder.
 *
 * Turns a scored finding (from scoring.js) plus its asset into a ticket that
 * tells the owning team exactly what to do: the fix, the order to do it in,
 * interim mitigations if the SLA cannot be met, and how to prove it is done.
 * Output works for Jira (REST payload or the "create issue" URL) and for
 * GitHub issues.
 */
(function (root, factory) {
  const api = factory(root.AssetPatchScoring || (typeof require === 'function' ? require('./scoring') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AssetPatchRemediation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (S) {
  'use strict';

  /* How each kind of fix is rolled out. */
  const PLAYBOOKS = {
    vendor_hotfix: {
      label: 'Vendor firmware / hotfix',
      steps: (f, a) => [
        `Download the vendor build that fixes ${f.cve} (${f.fixed || 'see vendor advisory'}) and verify its checksum.`,
        a.exposure && a.exposure.ha ? `Patch the passive HA node first, fail over, then patch the former primary.` : `Schedule a short maintenance window; this appliance has no HA partner, so plan for downtime.`,
        `Apply the update to ${a.name} (${a.vendor || ''} ${a.product || ''}) and confirm the running version reports ${f.fixed || 'the fixed build'}.`,
      ],
    },
    os_patch: {
      label: 'OS package update',
      steps: (f, a) => [
        `Update ${f.component} from ${f.installed} to ${f.fixed || 'the latest patched release'} through the normal package channel (unattended-upgrades / dnf-automatic / WSUS).`,
        f.needsReboot !== false ? `Reboot ${a.name} (kernel or core library change). Drain it from the load balancer first if it serves traffic.` : `Restart the services that load ${f.component}; no reboot is needed.`,
        `Turn on automatic security updates for this host if they are off, so the next fix lands without a ticket.`,
      ],
    },
    image_rebuild: {
      label: 'Container image rebuild',
      steps: (f, a) => [
        `Bump ${f.component} to ${f.fixed || 'a patched version'} in the Dockerfile / dependency manifest (or update the base image tag).`,
        `Rebuild the image in CI; the scanner step should show ${f.cve} as resolved before the image is pushed.`,
        `Roll out with a rolling update on ${a.name}; watch error rate and latency during the rollout.`,
      ],
    },
    dependency_upgrade: {
      label: 'Application dependency upgrade',
      steps: (f, a) => [
        `Upgrade ${f.component} from ${f.installed} to ${f.fixed || 'the patched release'} in the lock file.`,
        `Run the test suite and the CI dependency scan; ${f.cve} should no longer be reported.`,
        `Deploy ${a.name} through the normal pipeline (canary first if available).`,
      ],
    },
    config: {
      label: 'Configuration change',
      steps: (f, a) => [
        `Apply the configuration change from the vendor advisory for ${f.cve} on ${a.name}.`,
        `Commit the change to configuration management so it is not reverted by the next deploy.`,
      ],
    },
  };

  /* Extra steps for well-known CVEs where patching alone is not enough. */
  const CVE_NOTES = {
    'CVE-2025-5777': {
      interim: 'No safe interim mitigation; upgrade the NetScaler firmware.',
      after: 'After upgrading all appliances in the HA pair, kill all active ICA and PCoIP sessions (kill icaconnection -all, kill pcoipConnection -all). Session tokens read from memory stay valid otherwise.',
    },
    'CVE-2025-53770': {
      interim: 'Enable AMSI integration in Full Mode and run Defender on every SharePoint server.',
      after: 'After the update, rotate the ASP.NET machine keys (Update-SPMachineKey) and restart IIS on every server, then hunt for spinstall0.aspx. Stolen keys keep working otherwise.',
    },
    'CVE-2025-55182': {
      interim: 'Add a WAF rule that blocks malformed React Server Components action payloads until the rebuild ships.',
      after: 'Rebuild and redeploy every service that bundles react-server-dom-*, not only the storefront.',
    },
    'CVE-2025-31324': {
      interim: 'Block /developmentserver/metadatauploader at the web dispatcher, or disable the Visual Composer application.',
      after: 'Check the servlet_jsp work directories for unexpected .jsp files; web shells survive the patch.',
    },
    'CVE-2025-1974': {
      interim: 'Disable the validating admission webhook, or restrict who can reach it with a NetworkPolicy, until the controller is upgraded.',
      after: 'Re-enable the admission webhook after the upgrade.',
    },
    'CVE-2025-59287': {
      interim: 'Block inbound TCP 8530 and 8531 to the WSUS server from everything except the hosts it serves.',
      after: 'Reboot the server; the out-of-band update needs it.',
    },
    'CVE-2023-4966': {
      interim: 'No safe interim mitigation; patch is required.',
      after: 'After patching, kill all active and persistent sessions (kill aaa session -all, kill icaconnection -all, kill rdp connection -all, kill pcoipConnection -all, clear lb persistentSessions). Stolen session tokens stay valid otherwise.',
    },
    'CVE-2024-3400': {
      interim: 'Apply the Threat Prevention signature for this CVE with vulnerability protection on the GlobalProtect interface.',
      after: 'Run the vendor compromise check; if indicators are found, follow the vendor\'s factory-reset guidance and rotate secrets on the device.',
    },
    'CVE-2021-44228': {
      interim: 'Remove the JndiLookup class from the classpath (zip -q -d log4j-core-*.jar org/apache/logging/log4j/core/lookup/JndiLookup.class) and block outbound LDAP/RMI from this host.',
      after: 'Search logs for ${jndi: patterns since the detection date and review outbound connections.',
    },
    'CVE-2023-34362': {
      interim: 'Disable HTTP and HTTPS traffic to the MOVEit Transfer environment until patched.',
      after: 'Hunt for unexpected .aspx files (for example human2.aspx) in the wwwroot folder and review new or unknown user accounts; rotate service credentials.',
    },
    'CVE-2024-6387': {
      interim: 'Set LoginGraceTime 0 in sshd_config (prevents the race; exposes sshd to connection exhaustion) and restrict port 22 to known source ranges.',
    },
    'CVE-2023-44487': {
      interim: 'Limit concurrent HTTP/2 streams and stream resets per connection at the edge (WAF/CDN rule), or disable HTTP/2 on this listener.',
    },
    'CVE-2024-3094': {
      interim: 'Downgrade xz-utils / liblzma to 5.4.6 (an unaffected version) immediately.',
      after: 'Treat the host as potentially compromised if sshd was exposed while the backdoored version was installed.',
    },
    'CVE-2024-21762': {
      interim: 'Disable SSL VPN on the FortiGate until patched (disabling web mode alone is not enough).',
      after: 'Review the device for indicators of compromise and rotate VPN user credentials.',
    },
    'CVE-2023-46604': {
      interim: 'Block access to the OpenWire port (61616) from anything but known producers/consumers.',
      after: 'Look for unexpected child processes of the ActiveMQ Java process.',
    },
    'CVE-2024-4577': {
      interim: 'Apply the vendor-published mod_rewrite rule blocking the soft-hyphen argument injection, or move off PHP-CGI to PHP-FPM.',
    },
    'CVE-2024-23897': {
      interim: 'Disable the Jenkins CLI (remove the CLI endpoint access) until patched.',
      after: 'Rotate any secrets readable from the Jenkins controller file system (credentials.xml, secrets/).',
    },
    'CVE-2022-22965': {
      interim: 'Set disallowedFields on WebDataBinder for class.*, Class.*, *.class.*, *.Class.* as an interim control.',
    },
  };

  function fmtDate(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function fmtDuration(ms) {
    const neg = ms < 0;
    const h = Math.abs(ms) / S.HOUR;
    const s = h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`;
    return neg ? `${s} overdue` : s;
  }

  function pct(x) {
    return (x * 100).toFixed(x < 0.01 ? 2 : 1) + '%';
  }

  /*
   * Build a structured ticket. `f` is a scored finding, `a` its asset.
   * Returns { summary, priority, dueDate, labels, sections[], plain, jiraWiki, markdown }.
   */
  function buildTicket(f, a, options) {
    const opts = options || {};
    const tier = S.TIERS[f.tier];
    const reach = S.REACHABILITY[f.reachability];
    const play = PLAYBOOKS[f.remediation] || PLAYBOOKS.dependency_upgrade;
    const notes = CVE_NOTES[f.cve] || {};
    const due = fmtDate(f.sla.due);

    const why = [
      f.kev ? `On the CISA Known Exploited Vulnerabilities catalog since ${f.kevDateAdded || 'unknown date'}${f.kevRansomware === 'Known' ? ' (used in ransomware campaigns)' : ''}.` : null,
      `EPSS: ${pct(f.epss || 0)} chance of exploitation in the next 30 days (percentile ${((f.percentile || 0) * 100).toFixed(0)}).`,
      `Reachability: ${reach.label}${a.exposure && a.exposure.waf ? ', behind a WAF' : ''}.`,
      `Asset criticality: ${(S.CRITICALITY[a.criticality] || {}).label || a.criticality}. CVSS ${f.cvss != null ? f.cvss : 'n/a'}.`,
      `Risk score ${f.risk} / 100. Patching this removes ${f.risk} points from the open risk total.`,
    ].filter(Boolean);

    const steps = play.steps(f, a).slice();
    if (notes.after) steps.push(notes.after);

    const interim = [];
    if (notes.interim) interim.push(notes.interim);
    if (reach.internet) interim.push(`Restrict ingress to ${a.name} to known source ranges or put it behind the VPN until patched.`);
    if (!f.virtualPatch && a.exposure && a.exposure.waf) interim.push(`Enable the WAF virtual-patch rule for ${f.cve} (drops this finding one tier while the fix is scheduled).`);
    if (!interim.length) interim.push('Monitor for exploitation attempts; no specific interim control is published.');

    const verify = [
      `Rescan ${a.name}; ${f.cve} must no longer be reported for ${f.component}.`,
      `Confirm the running version is ${f.fixed || 'the fixed release'}.`,
      `Check the asset's dashboard in AssetPatch: error rate and latency back to baseline for 30 minutes after the change.`,
    ];

    const rollback = f.remediation === 'image_rebuild' || f.remediation === 'dependency_upgrade'
      ? 'Redeploy the previous image / release tag.'
      : 'Restore from the pre-change snapshot or reinstall the previous package version; keep the interim mitigation in place if you roll back.';

    const summary = `[${f.tier}] Patch ${f.cve} on ${a.name} (${f.component}) - due ${due}`;
    const labels = ['assetpatch', f.tier.toLowerCase(), f.kev ? 'cisa-kev' : null, `epss-${Math.round((f.epss || 0) * 100)}`, a.owner, f.reachability.replace('_', '-')].filter(Boolean);

    const sections = [
      { title: 'Why this is prioritized', items: why },
      { title: `Remediation: ${play.label}`, items: steps, ordered: true },
      { title: 'If the SLA cannot be met (interim mitigation)', items: interim },
      { title: 'Verification', items: verify },
      { title: 'Rollback', items: [rollback] },
    ];

    const header = [
      `Asset: ${a.name} (${a.id}) | env: ${a.env} | owner: ${a.owner}`,
      `Component: ${f.component} ${f.installed} -> ${f.fixed || 'patched release'}`,
      `Priority: ${f.tier} ${tier.label} | SLA ${tier.slaHours < 48 ? tier.slaHours + ' hours' : tier.slaHours / 24 + ' days'} | due ${due} (${fmtDuration(f.sla.remainingMs != null ? f.sla.remainingMs : 0)})`,
      opts.link ? `AssetPatch: ${opts.link}` : null,
    ].filter(Boolean);

    const toJira = () => header.map((h) => `*${h.split(':')[0]}:*${h.slice(h.indexOf(':') + 1)}`).join('\n') + '\n\n' +
      sections.map((s) => `h3. ${s.title}\n` + s.items.map((i) => `${s.ordered ? '#' : '*'} ${i}`).join('\n')).join('\n\n') +
      `\n\n_Generated by AssetPatch from EPSS ${opts.epssDate || ''} and CISA KEV ${opts.kevVersion || ''}._`;

    const toMarkdown = () => header.map((h) => `**${h.split(':')[0]}:**${h.slice(h.indexOf(':') + 1)}`).join('  \n') + '\n\n' +
      sections.map((s) => `### ${s.title}\n` + s.items.map((i, n) => `${s.ordered ? n + 1 + '.' : '-'} ${i}`).join('\n')).join('\n\n') +
      `\n\n_Generated by AssetPatch from EPSS ${opts.epssDate || ''} and CISA KEV ${opts.kevVersion || ''}._`;

    return {
      summary,
      priority: tier.jira,
      dueDate: due,
      labels,
      header,
      sections,
      jiraWiki: toJira(),
      markdown: toMarkdown(),
    };
  }

  /* Jira REST v2 create-issue payload. */
  function jiraPayload(ticket, cfg) {
    const c = cfg || {};
    return {
      fields: {
        project: { key: c.projectKey || 'SEC' },
        issuetype: { name: c.issueType || 'Task' },
        summary: ticket.summary,
        description: ticket.jiraWiki,
        priority: { name: ticket.priority },
        duedate: ticket.dueDate,
        labels: ticket.labels.map((l) => l.replace(/\s+/g, '-')),
      },
    };
  }

  /* Jira "Create issue" screen, prefilled. Works on Jira Server/DC and Cloud. */
  function jiraCreateUrl(ticket, cfg) {
    const c = cfg || {};
    const base = (c.baseUrl || 'https://your-company.atlassian.net').replace(/\/+$/, '');
    const q = new URLSearchParams({
      pid: c.projectId || '',
      issuetype: c.issueTypeId || '',
      summary: ticket.summary,
      description: ticket.jiraWiki,
      priority: c.priorityIds && c.priorityIds[ticket.priority] ? c.priorityIds[ticket.priority] : '',
      duedate: ticket.dueDate,
      labels: ticket.labels.join(' '),
    });
    return `${base}/secure/CreateIssueDetails!init.jspa?${q.toString()}`;
  }

  function githubIssueUrl(ticket, repo) {
    const q = new URLSearchParams({ title: ticket.summary, body: ticket.markdown, labels: ticket.labels.slice(0, 4).join(',') });
    return `https://github.com/${repo || 'OWNER/REPO'}/issues/new?${q.toString()}`;
  }

  function curlCommand(payload, cfg) {
    const base = ((cfg && cfg.baseUrl) || 'https://your-company.atlassian.net').replace(/\/+$/, '');
    const body = JSON.stringify(payload).replace(/'/g, "'\\''");
    return `curl -sS -u "$JIRA_EMAIL:$JIRA_API_TOKEN" -H 'Content-Type: application/json' \\\n  -X POST '${base}/rest/api/2/issue' \\\n  -d '${body}'`;
  }

  return { PLAYBOOKS, CVE_NOTES, buildTicket, jiraPayload, jiraCreateUrl, githubIssueUrl, curlCommand, fmtDate, fmtDuration, pct };
});

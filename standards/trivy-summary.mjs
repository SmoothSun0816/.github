#!/usr/bin/env node
// Turns a Trivy JSON report into the weekly non-blocking summary. See ADR-0001.
//
//   node trivy-summary.mjs trivy.json
//
// Splits every finding on whether a fix exists, because that is the line the
// blocking tier draws: fixable criticals stop a PR, everything else lands here.
// A report that does not separate them is useless - "3 criticals" tells you
// nothing about whether you can act today.

import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const path = process.argv[2] ?? 'trivy.json';

if (!existsSync(path)) {
  console.error(`::error::${path} does not exist - the scan produced nothing, which is not the same as finding nothing`);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(readFileSync(path, 'utf8'));
} catch (e) {
  console.error(`::error::${path} is not valid JSON - refusing to report a clean image`);
  console.error(e.message);
  process.exit(1);
}

// Same guard as the npm audit parser. An unreadable scan must never be
// indistinguishable from a clean one.
if (!Object.prototype.hasOwnProperty.call(report, 'Results')) {
  console.error('::error::Trivy JSON has no Results key - refusing to report a clean image');
  console.error(JSON.stringify(report).slice(0, 500));
  process.exit(1);
}

const ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const counts = {};
const fixableCriticals = [];

for (const result of report.Results ?? []) {
  for (const v of result.Vulnerabilities ?? []) {
    const sev = (v.Severity ?? 'UNKNOWN').toUpperCase();
    const fixed = Boolean(v.FixedVersion);
    counts[sev] ??= { fixed: 0, unfixed: 0 };
    counts[sev][fixed ? 'fixed' : 'unfixed'] += 1;
    if (sev === 'CRITICAL' && fixed) {
      fixableCriticals.push(`${v.PkgName} ${v.InstalledVersion} → ${v.FixedVersion} (${v.VulnerabilityID})`);
    }
  }
}

const total = Object.values(counts).reduce((s, c) => s + c.fixed + c.unfixed, 0);

const L = [];
if (total === 0) {
  L.push('No image advisories this week.');
} else {
  L.push('| Severity | Fix available | No fix upstream |');
  L.push('|---|---:|---:|');
  for (const sev of ORDER) {
    const c = counts[sev];
    if (c) L.push(`| ${sev} | ${c.fixed} | ${c.unfixed} |`);
  }
  L.push('');
  if (fixableCriticals.length > 0) {
    L.push('**Fixable criticals — these block pull requests, so fix them first:**');
    L.push('');
    for (const f of fixableCriticals.slice(0, 20)) L.push(`- ${f}`);
    if (fixableCriticals.length > 20) L.push(`- …and ${fixableCriticals.length - 20} more`);
    L.push('');
  }
  L.push('Everything in the "no fix upstream" column is not actionable today. It is here to be visible, not to be cleared — rebuild when a patched base image ships.');
}

const summary = L.join('\n');
writeFileSync('docker-summary.md', summary);
console.log(summary);

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `total=${total}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
}

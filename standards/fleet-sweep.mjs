#!/usr/bin/env node
// Which repos have stopped reporting?
//
// conformance.yml makes each repo check itself. That closes the stub-drift gap,
// but it has a hole of its own: if a repo stops calling conformance - the job is
// deleted, the stub is removed, the workflow is disabled, the schedule quietly
// stops - the checker goes silent, and silence is indistinguishable from health.
// That is the same absence-shaped failure as everything else this standard has
// been bitten by: a startup_failure that emits no check runs, a hook that exists
// but never runs, a required check that never reports.
//
// So this sweeps from the outside. It is the one place a cross-repo view is
// cheap, and the only check here that cannot be done by a repo about itself.
//
// Runs two ways, same code:
//
//   locally     node standards/fleet-sweep.mjs        # uses your gh auth
//   scheduled   .github/workflows/fleet-sweep.yml     # uses a fleet token
//
// It prints a markdown report and sets `findings` on GITHUB_OUTPUT. Filing the
// issue is the workflow's job, so running it locally has no side effects.

import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';

const STALE_DAYS = Number(process.env.STALE_DAYS ?? '10'); // weekly cadence + slack
const NOW = Date.now();

function die(msg, detail) {
  console.error(`::error::${msg}`);
  if (detail) console.error(String(detail).slice(0, 800));
  process.exit(1);
}

function gh(path, { allow404 = false } = {}) {
  try {
    const out = execFileSync('gh', ['api', path, '--cache', '0'], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (e) {
    const stderr = e.stderr ?? '';
    if (allow404 && /HTTP 404|Not Found/i.test(stderr)) return null;
    throw new Error(`gh api ${path} failed: ${stderr || e.message}`);
  }
}

// ---------- enumerate ----------
//
// Failing here must be loud. A sweep that cannot see the fleet and reports
// "everything is healthy" is worse than no sweep: it manufactures confidence.

let me, repos;
try {
  me = gh('user');
  repos = gh('/user/repos?affiliation=owner&per_page=100');
} catch (e) {
  die(
    'cannot enumerate repositories - refusing to report fleet health. ' +
      'In CI this usually means FLEET_TOKEN is missing, expired, or lacks metadata:read.',
    e.message,
  );
}
if (!Array.isArray(repos) || repos.length === 0) {
  die('repository listing came back empty - refusing to report an all-clear on a fleet of zero');
}

const OWNER = process.env.FLEET_OWNER || me.login;
const SELF = `${OWNER}/.github`;

// ---------- inspect ----------

const consumers = [];
const nonConsumers = [];
const unreadable = [];

for (const repo of repos) {
  if (repo.archived || repo.fork) continue;
  if (repo.full_name === SELF) continue;

  let entries;
  try {
    entries = gh(`repos/${repo.full_name}/contents/.github/workflows`, { allow404: true });
  } catch (e) {
    unreadable.push({ repo: repo.full_name, why: e.message });
    continue;
  }
  if (!Array.isArray(entries)) {
    nonConsumers.push({ repo: repo.full_name, why: 'no .github/workflows' });
    continue;
  }

  let callsStandard = false;
  let conformanceWorkflow = null;

  for (const entry of entries.filter((f) => /\.ya?ml$/.test(f.name))) {
    let body;
    try {
      const file = gh(`repos/${repo.full_name}/contents/${entry.path}`);
      body = Buffer.from(file.content, 'base64').toString('utf8');
    } catch (e) {
      unreadable.push({ repo: repo.full_name, why: `${entry.path}: ${e.message}` });
      continue;
    }
    if (body.includes(`${OWNER}/.github/.github/workflows/`)) callsStandard = true;
    if (/conformance\.yml@/.test(body)) conformanceWorkflow = entry.name;
  }

  if (!callsStandard) {
    nonConsumers.push({ repo: repo.full_name, why: 'does not call the shared workflows' });
    continue;
  }
  consumers.push({ repo: repo.full_name, conformanceWorkflow });
}

// ---------- has it actually reported? ----------

const findings = [];
const healthy = [];

for (const c of consumers) {
  if (!c.conformanceWorkflow) {
    findings.push({
      repo: c.repo,
      kind: 'not wired',
      detail: 'Consumes the shared workflows but never calls `conformance.yml`, so it has never been measured against the standard.',
      fix: 'Add a `conformance` job to its `scheduled.yml`, with `permissions: { contents: read, issues: write }`.',
    });
    continue;
  }

  let runs;
  try {
    runs = gh(`repos/${c.repo}/actions/workflows/${c.conformanceWorkflow}/runs?per_page=1`);
  } catch (e) {
    unreadable.push({ repo: c.repo, why: `runs: ${e.message}` });
    continue;
  }

  const last = runs?.workflow_runs?.[0];
  if (!last) {
    findings.push({
      repo: c.repo,
      kind: 'never run',
      detail: `\`${c.conformanceWorkflow}\` is wired up but has no runs at all.`,
      fix: 'Dispatch it once. A scheduled workflow that has never run is not evidence of anything.',
    });
    continue;
  }

  const ageDays = Math.floor((NOW - Date.parse(last.created_at)) / 86_400_000);

  if (last.conclusion && last.conclusion !== 'success') {
    findings.push({
      repo: c.repo,
      kind: `last run ${last.conclusion}`,
      detail: `Most recent run was ${ageDays}d ago and ended \`${last.conclusion}\`. [Run](${last.html_url})`,
      fix: 'A startup_failure here reports no check runs at all - open the run and read the top of the log.',
    });
    continue;
  }

  if (ageDays > STALE_DAYS) {
    findings.push({
      repo: c.repo,
      kind: 'stale',
      detail: `Last reported ${ageDays} days ago (threshold ${STALE_DAYS}). Schedules are disabled automatically after 60 days without repo activity. [Run](${last.html_url})`,
      fix: 'Dispatch it manually to confirm it still works, then find out why the schedule stopped.',
    });
    continue;
  }

  healthy.push({ ...c, ageDays });
}

// ---------- report ----------

const L = [];
L.push(`Swept ${repos.length} repositories owned by \`${OWNER}\`. ${consumers.length} consume the shared workflows.`);
L.push('');

if (findings.length === 0) {
  L.push(`**Every consumer is reporting.** Most recent check-in: ${healthy.length ? Math.min(...healthy.map((h) => h.ageDays)) : '-'}d ago, oldest ${healthy.length ? Math.max(...healthy.map((h) => h.ageDays)) : '-'}d.`);
} else {
  L.push(`**${findings.length} ${findings.length === 1 ? 'repo is' : 'repos are'} not reporting.**`);
  L.push('');
  L.push('| Repo | Problem | Detail |');
  L.push('|---|---|---|');
  for (const f of findings) L.push(`| \`${f.repo}\` | ${f.kind} | ${f.detail} |`);
  L.push('');
  for (const f of findings) L.push(`- **${f.repo}** — ${f.fix}`);
  L.push('');
}

if (healthy.length > 0) {
  L.push('<details><summary>Reporting normally</summary>');
  L.push('');
  for (const h of healthy) L.push(`- \`${h.repo}\` — ${h.ageDays}d ago`);
  L.push('');
  L.push('</details>');
  L.push('');
}

if (unreadable.length > 0) {
  L.push('> **Partially blind.** These could not be read, so their status is unknown rather than good:');
  L.push('>');
  for (const u of unreadable) L.push(`> - \`${u.repo}\` — ${u.why}`);
  L.push('');
}

if (nonConsumers.length > 0) {
  L.push('<details><summary>Not consumers (no action)</summary>');
  L.push('');
  for (const n of nonConsumers) L.push(`- \`${n.repo}\` — ${n.why}`);
  L.push('');
  L.push('</details>');
}

const summary = L.join('\n');
writeFileSync('fleet-summary.md', summary);
console.log(summary);

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `findings=${findings.length}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `unreadable=${unreadable.length}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
}

#!/usr/bin/env node
// Continuous half of the standard: does this repo still match the manifest?
//
// Run from the root of the repo being checked. The manifest and the evaluator
// are read from a checkout of the .github repo, so both ride @v1 - which is the
// point: @v1 propagates the insides of reusable workflows but not the stubs
// that call them, so the checker has to be the thing that travels.
//
// The other runner is adopt/scripts/audit-repo.mjs, one-shot and local. Both
// import checks.mjs and read this same manifest, so a check cannot exist for
// one and be invisible to the other - which is exactly how scheduled.yml ended
// up in neither list.
//
// Exits 0 even when it finds violations. This is the non-blocking tier: it
// files an issue, it does not fail your build. It exits NON-zero only when the
// checker itself could not run, because a conformance check that silently
// passes because it could not read its own manifest is the same class of bug as
// everything it is looking for.

import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeContext, evaluate, applies, notApplicableReason } from './checks.mjs';

const REPO = process.cwd();
// fileURLToPath rather than import.meta.dirname, which needs Node 20.11+. The
// caller's runner Node version is not ours to assume.
const MANIFEST = process.argv[2] ?? fileURLToPath(new URL('manifest.json', import.meta.url));

function die(msg, detail) {
  console.error(`::error::${msg}`);
  if (detail) console.error(detail);
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
} catch (e) {
  die(`cannot read the standards manifest at ${MANIFEST} - refusing to report conformance`, e.message);
}
if (!Array.isArray(manifest.checks) || manifest.checks.length === 0) {
  die('manifest has no checks - refusing to report a false all-clear');
}

const branches = (process.env.REPO_BRANCHES ?? '').split(',').map((b) => b.trim()).filter(Boolean);
const ctx = makeContext(REPO, { branches });

// The ratchet, reused from adopt/. A check listed in permanentExceptions is a
// decision someone recorded with a reason and a date, not an oversight.
const exceptions = new Map();
const baselinePath = join(REPO, '.standards-baseline.json');
if (existsSync(baselinePath)) {
  try {
    const b = JSON.parse(readFileSync(baselinePath, 'utf8'));
    for (const e of b.permanentExceptions ?? []) if (e?.check) exceptions.set(e.check, e);
  } catch (e) {
    console.error(`::warning::.standards-baseline.json is present but unparseable (${e.message}) - no exceptions applied`);
  }
}

// `runners` omitted means both. Adoption-only checks opt out here rather than
// this runner keeping its own list of what to ignore.
const mine = manifest.checks.filter((c) => (c.runners ?? ['conformance', 'audit']).includes('conformance'));

const violations = [];
const excepted = [];
const passed = [];
const skipped = [];

for (const check of mine) {
  if (!applies(check, ctx)) {
    skipped.push({ check, reason: notApplicableReason(check) });
    continue;
  }
  let result;
  try {
    result = evaluate(check, ctx);
  } catch (e) {
    die(`check "${check.id}" could not be evaluated - refusing to report conformance`, e.message);
  }
  if (result.ok) {
    (result.skipped ? skipped : passed).push({ check, reason: result.skipped });
  } else if (exceptions.has(check.id)) {
    excepted.push({ check, result, exception: exceptions.get(check.id) });
  } else {
    violations.push({ check, result });
  }
}

const L = [];
L.push(`Checked against standard \`${manifest.standard}\` (updated ${manifest.updated}).`);
L.push('');

if (violations.length === 0) {
  L.push('**This repo conforms.** Nothing to do.');
} else {
  L.push(`**${violations.length} conformance ${violations.length === 1 ? 'gap' : 'gaps'}.** Most of these live in caller stubs, so no retag can fix them for you — each has to be applied here.`);
  L.push('');
  for (const { check, result } of violations) {
    L.push(`### ${check.title}`);
    L.push('');
    L.push(`\`${check.id}\``);
    L.push('');
    L.push(`**Found:** ${result.detail}`);
    L.push('');
    L.push(`**Why it matters:** ${check.why}`);
    L.push('');
    L.push(`**Fix:** ${check.fix}`);
    L.push('');
  }
}

if (excepted.length > 0) {
  L.push('---');
  L.push('');
  L.push('### Accepted, not fixed');
  L.push('');
  L.push('Recorded in `.standards-baseline.json` as deliberate:');
  L.push('');
  for (const { check, exception } of excepted) {
    L.push(`- \`${check.id}\` — ${exception.reason ?? 'no reason recorded'} _(decided ${exception.decidedOn ?? 'undated'})_`);
  }
  L.push('');
}

L.push('---');
L.push('');
L.push(`<sub>${passed.length} passed, ${violations.length} failed, ${excepted.length} accepted, ${skipped.length} not applicable. ${manifest.checks.length - mine.length} adoption-only check(s) not run here — see \`adopt/scripts/audit-repo.mjs\`.</sub>`);

const summary = L.join('\n');
writeFileSync(join(REPO, 'conformance-summary.md'), summary);
console.log(summary);
for (const { check, result } of violations) console.log(`::warning::${check.id}: ${result.detail}`);

if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `violations=${violations.length}\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');

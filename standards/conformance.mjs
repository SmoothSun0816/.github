#!/usr/bin/env node
// Evaluates a consuming repo's CALLER STUBS against standards/manifest.json.
//
// Run from the root of the repo being checked. The manifest and this script are
// read from a checkout of the .github repo, so both ride @v1 - which is the
// whole point: @v1 propagates the insides of reusable workflows but not the
// stubs that call them, so the checker has to be the thing that travels.
//
// Exits 0 even when it finds violations. This is the non-blocking tier: it
// files an issue, it does not fail your build. It exits NON-zero only when the
// checker itself could not run, because a conformance check that silently
// passes because it could not read its own manifest is the same class of bug as
// everything it is looking for.

import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = process.cwd();
// fileURLToPath rather than import.meta.dirname, which needs Node 20.11+. The
// caller's runner Node version is not ours to assume.
const MANIFEST = process.argv[2] ?? fileURLToPath(new URL('manifest.json', import.meta.url));
const WORKFLOW_DIR = '.github/workflows';

function die(msg, detail) {
  console.error(`::error::${msg}`);
  if (detail) console.error(detail);
  process.exit(1);
}

// ---------- inputs ----------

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

// The ratchet, reused from adopt/. A check listed in permanentExceptions is a
// decision someone recorded with a reason and a date, not an oversight.
let exceptions = new Map();
const baselinePath = join(REPO, '.standards-baseline.json');
if (existsSync(baselinePath)) {
  try {
    const b = JSON.parse(readFileSync(baselinePath, 'utf8'));
    for (const e of b.permanentExceptions ?? []) {
      if (e?.check) exceptions.set(e.check, e);
    }
  } catch (e) {
    console.error(`::warning::.standards-baseline.json is present but unparseable (${e.message}) - no exceptions applied`);
  }
}

// ---------- helpers ----------

const read = (p) => (existsSync(join(REPO, p)) ? readFileSync(join(REPO, p), 'utf8') : null);

const workflowFiles = existsSync(join(REPO, WORKFLOW_DIR))
  ? readdirSync(join(REPO, WORKFLOW_DIR))
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => `${WORKFLOW_DIR}/${f}`)
  : [];

const rx = (p) => new RegExp(p, 'm');

// Does the repo contain a file with this name, anywhere? Used by checks that
// only apply to repos of a certain shape - a Dockerfile can live at the root or
// under apps/<service>/, and asking "is this a container project?" has no
// cheaper answer.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', 'target', 'vendor', '.venv', '.standards-src']);
function repoContains(name, dir = REPO, depth = 0) {
  if (depth > 6) return false; // deep enough for a monorepo, shallow enough to stay quick
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      if (repoContains(name, join(dir, e.name), depth + 1)) return true;
    } else if (e.name === name || e.name.startsWith(`${name}.`)) {
      return true;
    }
  }
  return false;
}

// ---------- check kinds ----------

function evaluate(check) {
  switch (check.kind) {
    case 'fileExists':
      return read(check.path) !== null
        ? { ok: true }
        : { ok: false, detail: `\`${check.path}\` is missing.` };

    case 'fileMatches': {
      const body = read(check.path);
      if (body === null) {
        // A separate presence check owns "should this file exist at all?".
        return check.onlyIfExists ? { ok: true, skipped: 'file not present' } : { ok: false, detail: `\`${check.path}\` is missing.` };
      }
      return rx(check.pattern).test(body)
        ? { ok: true }
        : { ok: false, detail: `\`${check.path}\` does not match \`${check.pattern}\`.` };
    }

    // "Any file that calls X must also contain Y" - the escalated-permission
    // shape, where the requirement travels with the call rather than the file.
    case 'pairedMatch': {
      const trigger = rx(check.trigger);
      const require = rx(check.require);
      const callers = workflowFiles.filter((f) => trigger.test(read(f) ?? ''));
      if (callers.length === 0) return { ok: true, skipped: 'nothing calls it' };
      const bad = callers.filter((f) => !require.test(read(f) ?? ''));
      return bad.length === 0
        ? { ok: true }
        : { ok: false, detail: `${bad.map((f) => `\`${f}\``).join(', ')} calls it without matching \`${check.require}\`.` };
    }

    case 'anyFileMatches': {
      const re = rx(check.pattern);
      return workflowFiles.some((f) => re.test(read(f) ?? ''))
        ? { ok: true }
        : { ok: false, detail: `No workflow matches \`${check.pattern}\`.` };
    }

    // At most one directory under `parent` may match `namePattern`. Matching is
    // done against real directory entries rather than by probing paths, because
    // probing is wrong on a case-insensitive filesystem: existsSync('docs/adr')
    // is true on Windows when only docs/ADRs exists, which would report a split
    // that is not there.
    case 'atMostOneDirMatching': {
      const parent = join(REPO, check.parent);
      let found = [];
      try {
        const re = new RegExp(check.namePattern, 'i');
        found = readdirSync(parent, { withFileTypes: true })
          .filter((e) => e.isDirectory() && re.test(e.name))
          .map((e) => `${check.parent}/${e.name}`);
      } catch {
        return { ok: true, skipped: `no ${check.parent}/ directory` };
      }
      if (found.length === 0) return { ok: true, skipped: `nothing under ${check.parent}/ matches` };
      return found.length === 1
        ? { ok: true }
        : { ok: false, detail: `${found.length} of them: ${found.map((f) => `\`${f}\``).join(', ')}.` };
    }

    case 'noFileMatches': {
      const re = new RegExp(check.pattern, 'gm');
      const hits = [];
      for (const f of workflowFiles) {
        const m = (read(f) ?? '').match(re);
        if (m) hits.push(`\`${f}\` (${[...new Set(m)].join(', ')})`);
      }
      return hits.length === 0 ? { ok: true } : { ok: false, detail: hits.join('; ') };
    }

    default:
      die(`unknown check kind "${check.kind}" in check "${check.id}" - the manifest is newer than this script`);
  }
}

function applies(check) {
  if (check.when?.repoContains && !repoContains(check.when.repoContains)) return false;

  const want = check.when?.branchesInclude;
  if (!want) return true;
  if (branches.length === 0) return false; // cannot confirm; do not invent a finding
  return want.every((b) => branches.includes(b));
}

function notApplicableReason(check) {
  if (check.when?.repoContains) return `only applies to repos containing a ${check.when.repoContains}`;
  if (check.when?.branchesInclude) return `only applies to repos with branches: ${check.when.branchesInclude.join(' + ')}`;
  return 'not applicable';
}

// ---------- run ----------

const violations = [];
const excepted = [];
const passed = [];
const skipped = [];

for (const check of manifest.checks) {
  if (!applies(check)) {
    skipped.push({ check, reason: notApplicableReason(check) });
    continue;
  }
  const result = evaluate(check);
  if (result.ok) {
    (result.skipped ? skipped : passed).push({ check, reason: result.skipped });
    continue;
  }
  if (exceptions.has(check.id)) {
    excepted.push({ check, result, exception: exceptions.get(check.id) });
    continue;
  }
  violations.push({ check, result });
}

// ---------- report ----------

const L = [];
L.push(`Checked against standard \`${manifest.standard}\` (updated ${manifest.updated}).`);
L.push('');

if (violations.length === 0) {
  L.push('**This repo conforms.** Nothing to do.');
} else {
  L.push(`**${violations.length} conformance ${violations.length === 1 ? 'gap' : 'gaps'}.** These live in caller stubs, so no retag can fix them for you — each has to be applied here.`);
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
L.push(`<sub>${passed.length} passed, ${violations.length} failed, ${excepted.length} accepted, ${skipped.length} not applicable.</sub>`);

const summary = L.join('\n');
writeFileSync(join(REPO, 'conformance-summary.md'), summary);

console.log(summary);
for (const { check, result } of violations) {
  console.log(`::warning::${check.id}: ${result.detail}`);
}

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `violations=${violations.length}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
}

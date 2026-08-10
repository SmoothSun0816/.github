#!/usr/bin/env node
// Structural budgets, ratcheted. See docs/adr/0003.
//
//   node structure-check.mjs                 # check against .standards-baseline.json
//   node structure-check.mjs --init          # write today's numbers as the baseline
//
// Three properties, measured separately, because "not scalable" is not one
// problem: navigability, coupling, testability. ember-studio has excellent
// coupling (146 functions behind 6 public items) and poor navigability (a
// 5,048-line file). A single score would have averaged those together and
// pointed at the wrong fix.
//
// What BLOCKS today is navigability only. Coupling and testability are measured
// and reported but not gated, because no threshold for them has been calibrated
// against real data yet, and a budget invented from received wisdom is a budget
// that fights normal work and then gets deleted. ADR-0003 says enforcement is
// earned; this is that rule applied to itself.
//
// Exits 0 when there is no baseline, so a repo can adopt this by measuring
// first and gating later.

import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, extname, relative } from 'node:path';

const REPO = process.cwd();
const INIT = process.argv.includes('--init');
const BASELINE_PATH = join(REPO, '.standards-baseline.json');

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', 'dist', 'build', '.next', 'out', 'vendor',
  '.venv', '__pycache__', '.standards-src', 'coverage', '.nx', '.turbo',
]);

// Per-language probes. Deliberately crude: these are proxies, and a proxy that
// is stable matters more than one that is clever. A regex that flaps between
// runs would make the ratchet unusable.
const LANGS = {
  '.rs':    { fn: /^\s*(pub\s+)?(async\s+)?(unsafe\s+)?fn\s/gm,        pub: /^\s*pub(\s|\()/gm,               internal: /^\s*use\s+crate::/gm },
  '.ts':    { fn: /^\s*(export\s+)?(async\s+)?function\s|^\s*\w+\s*\([^)]*\)\s*\{/gm, pub: /^\s*export\s/gm,  internal: /^\s*import\s.*from\s+['"][.@]/gm },
  '.tsx':   { fn: /^\s*(export\s+)?(async\s+)?function\s/gm,           pub: /^\s*export\s/gm,                 internal: /^\s*import\s.*from\s+['"][.@]/gm },
  '.js':    { fn: /^\s*(export\s+)?(async\s+)?function\s/gm,           pub: /^\s*export\s/gm,                 internal: /^\s*import\s.*from\s+['"][.@]/gm },
  '.mjs':   { fn: /^\s*(export\s+)?(async\s+)?function\s/gm,           pub: /^\s*export\s/gm,                 internal: /^\s*import\s.*from\s+['"][.@]/gm },
  '.py':    { fn: /^\s*(async\s+)?def\s/gm,                            pub: /^\s*(async\s+)?def\s+(?!_)/gm,   internal: /^\s*from\s+\./gm },
  '.svelte':{ fn: /^\s*(export\s+)?(async\s+)?function\s/gm,           pub: /^\s*export\s/gm,                 internal: /^\s*import\s.*from\s+['"][.@]/gm },
  '.vue':   { fn: /^\s*(export\s+)?(async\s+)?function\s/gm,           pub: /^\s*export\s/gm,                 internal: /^\s*import\s.*from\s+['"][.@]/gm },
};

const TEST_RE = /(^|[./\\])(tests?|__tests__|spec)[/\\]|\.(test|spec)\.[jt]sx?$|(^|[/\\])test_[^/\\]+\.py$|_test\.(rs|py|go)$/i;

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out);
    } else if (LANGS[extname(e.name)]) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

function count(re, text) {
  return (text.match(new RegExp(re.source, re.flags)) ?? []).length;
}

function measure(budget) {
  const files = [];
  let publicItems = 0;
  let crossModuleEdges = 0;
  let sourceFiles = 0;
  let testFiles = 0;

  for (const abs of walk(REPO)) {
    const rel = relative(REPO, abs).split('\\').join('/');
    let text;
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const lang = LANGS[extname(abs)];
    const lines = text.split('\n').length;
    const isTest = TEST_RE.test(rel);

    if (isTest) testFiles += 1;
    else {
      sourceFiles += 1;
      publicItems += count(lang.pub, text);
      crossModuleEdges += count(lang.internal, text);
    }

    files.push({ path: rel, lines, functions: count(lang.fn, text), isTest });
  }

  const overBudget = files.filter((f) => !f.isTest && f.lines > budget);
  return {
    files,
    metrics: {
      filesOverBudget: overBudget.length,
      largestFile: files.reduce((m, f) => Math.max(m, f.lines), 0),
      publicItems,
      crossModuleEdges,
      sourceFiles,
      testFiles,
    },
  };
}

// ---------- baseline ----------

let baseline = {};
if (existsSync(BASELINE_PATH)) {
  try {
    baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  } catch (e) {
    console.error(`::error::.standards-baseline.json is unparseable - refusing to guess. ${e.message}`);
    process.exit(1);
  }
}

const structure = baseline.structure ?? null;
const budget = structure?.budget?.fileLines ?? Number(process.env.FILE_LINE_BUDGET ?? '500');
const exempt = new Set((structure?.exemptions ?? []).map((e) => e.path));

const { files, metrics } = measure(budget);

// ---------- --init ----------

if (INIT) {
  const perFile = {};
  for (const f of files) if (!f.isTest && f.lines > budget) perFile[f.path] = f.lines;
  baseline.structure = {
    recordedOn: new Date().toISOString().slice(0, 10),
    targetZeroBy: structure?.targetZeroBy ?? null,
    note: 'Accepted structural debt. Files listed may only shrink. targetZeroBy is required for this to be a ratchet rather than an amnesty.',
    budget: { fileLines: budget },
    overBudgetFiles: perFile,
    metrics,
    exemptions: structure?.exemptions ?? [],
  };
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`Wrote structure baseline: ${metrics.filesOverBudget} file(s) over ${budget} lines, largest ${metrics.largestFile}.`);
  if (!baseline.structure.targetZeroBy) {
    console.log('::warning::targetZeroBy is null. Without a date this baseline certifies the status quo forever - it is an amnesty, not a ratchet.');
  }
  process.exit(0);
}

// ---------- report ----------

const L = [];
L.push('| Property | Metric | Now | Baseline |');
L.push('|---|---|---:|---:|');
const b = structure?.metrics ?? {};
const row = (prop, name, now, was) => L.push(`| ${prop} | ${name} | ${now} | ${was ?? '—'} |`);
row('Navigability', `files over ${budget} lines`, metrics.filesOverBudget, b.filesOverBudget);
row('', 'largest file', metrics.largestFile, b.largestFile);
row('Coupling', 'public items', metrics.publicItems, b.publicItems);
row('', 'cross-module imports', metrics.crossModuleEdges, b.crossModuleEdges);
row('Testability', 'test files', metrics.testFiles, b.testFiles);
row('', 'source files', metrics.sourceFiles, b.sourceFiles);
L.push('');
L.push('_Coupling and testability are measured, not gated. No threshold for them has been calibrated against real data, and a budget invented from received wisdom fights normal work and then gets deleted._');

if (!structure) {
  L.push('');
  L.push('**No structure baseline recorded.** Nothing is gated. Run `node structure-check.mjs --init` to record today, then set a `targetZeroBy`.');
  const summary = L.join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  process.exit(0);
}

// ---------- the ratchet ----------

const violations = [];
const was = structure.overBudgetFiles ?? {};

for (const f of files) {
  if (f.isTest || exempt.has(f.path)) continue;
  const prior = was[f.path];

  if (f.lines > budget && prior === undefined) {
    violations.push(`\`${f.path}\` is ${f.lines} lines, over the ${budget}-line budget, and is not in the baseline. New files start under budget.`);
  } else if (prior !== undefined && f.lines > prior) {
    violations.push(`\`${f.path}\` grew from ${prior} to ${f.lines} lines. Accepted debt may shrink, never grow.`);
  }
}

if (metrics.filesOverBudget > (b.filesOverBudget ?? Infinity)) {
  violations.push(`Files over budget rose from ${b.filesOverBudget} to ${metrics.filesOverBudget}.`);
}

if (violations.length > 0) {
  L.push('');
  L.push(`## ${violations.length} structural regression(s)`);
  L.push('');
  for (const v of violations) L.push(`- ${v}`);
  L.push('');
  L.push('Split the file. Same module, same public surface, more files — that is the navigability fix and it is reversible. Do not reach for a crate or a package boundary unless the coupling numbers above say to.');
  L.push('');
  L.push('If this file is a registry or generated and legitimately grows, add it to `exemptions` in `.standards-baseline.json` with a reason and a date.');
}

const summary = L.join('\n');
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');

if (violations.length > 0) {
  for (const v of violations) console.log(`::error::${v.replace(/`/g, '')}`);
  process.exit(1);
}
console.log('\nNo structural regression.');

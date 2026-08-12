// The one evaluator. Both runners import this, so a check behaves identically
// whether it is asked at adoption time or in CI six months later.
//
//   conformance.mjs        - continuous, runs in the repo's own CI
//   adopt/audit-repo.mjs   - one-shot, run locally against any repo path
//
// Before this existed there were two hardcoded lists of checks that overlapped
// but were not the same. Neither knew about the other, so a check added to one
// was simply absent from the other - which is how scheduled.yml came to be in
// neither, and how two repos went months with no security report at all.
//
// Declarative kinds cover most checks. Anything needing real logic uses
// kind: "custom" with a named function below, so the manifest stays the single
// list even when a check cannot be expressed as a regex.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', 'dist', 'build', '.next', 'out', 'vendor',
  '.venv', '__pycache__', '.standards-src', 'coverage', '.nx', '.turbo',
]);

// ---------- context ----------

export function makeContext(root, { branches = [] } = {}) {
  const abs = (p) => join(root, p);
  const read = (p) => {
    try {
      return readFileSync(abs(p), 'utf8');
    } catch {
      return null;
    }
  };
  const ctx = {
    root,
    branches,
    exists: (p) => existsSync(abs(p)),
    read,
    json: (p) => {
      const t = read(p);
      if (t === null) return null;
      try {
        return JSON.parse(t);
      } catch {
        return null;
      }
    },
    listDir: (p) => {
      try {
        return readdirSync(abs(p), { withFileTypes: true });
      } catch {
        return null;
      }
    },
    workflowFiles: () => {
      const dir = '.github/workflows';
      const entries = ctx.listDir(dir);
      if (!entries) return [];
      return entries.filter((e) => e.isFile() && /\.ya?ml$/.test(e.name)).map((e) => `${dir}/${e.name}`);
    },
    // Walks the repo once per name pattern. Bounded depth so a monorepo does
    // not turn a cheap question into a slow one.
    findFile: (test, dir = root, depth = 0) => {
      if (depth > 6) return null;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return null;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (SKIP_DIRS.has(e.name)) continue;
          const hit = ctx.findFile(test, join(dir, e.name), depth + 1);
          if (hit) return hit;
        } else if (test(e.name, join(dir, e.name))) {
          return join(dir, e.name);
        }
      }
      return null;
    },
  };
  return ctx;
}

const rx = (p, flags = 'm') => new RegExp(p, flags);

// ---------- custom checks ----------
//
// Named functions, referenced from the manifest by `fn`. These exist because
// some questions genuinely are not a regex, not because the manifest is
// insufficient. Each returns { ok } or { ok: false, detail }.

export const CUSTOM = {
  // Every external action pinned to a 40-hex SHA. Internal reusable workflow
  // calls are exempt: they are covered by reusable-refs-pinned, which wants @v1
  // rather than a SHA so a retag actually reaches consumers.
  actionsPinned(ctx) {
    const files = ctx.workflowFiles();
    if (files.length === 0) return { ok: false, detail: 'No workflows at all.' };
    const bad = [];
    for (const f of files) {
      for (const u of (ctx.read(f) ?? '').match(/uses:\s*\S+/g) ?? []) {
        if (u.includes('./') || u.includes('/.github/')) continue;
        if (!u.includes('@')) continue;
        if (!/@[0-9a-f]{40}/.test(u)) bad.push(`\`${f}\`: ${u.replace(/uses:\s*/, '')}`);
      }
    }
    return bad.length === 0
      ? { ok: true }
      : { ok: false, detail: `${bad.length} unpinned: ${[...new Set(bad)].slice(0, 4).join(', ')}` };
  },

  // At least one real ADR, in whichever single directory the repo uses.
  // 0000-template.md does not count - shipping a template as evidence of a
  // decision is the thing the kickoff gate exists to prevent.
  hasRealAdr(ctx) {
    const parent = ctx.listDir('docs');
    if (!parent) return { ok: false, detail: 'No `docs/` directory.' };
    const dirs = parent.filter((e) => e.isDirectory() && /^(adrs?|architecture-decisions|decisions|design-decisions)$/i.test(e.name));
    if (dirs.length === 0) return { ok: false, detail: 'No ADR directory under `docs/`.' };
    for (const d of dirs) {
      const files = (ctx.listDir(`docs/${d.name}`) ?? []).filter((e) => e.isFile());
      const real = files.some((e) => /^(adr-)?\d{3,4}-/.test(e.name) && !/^0{3,4}-template\.md$/.test(e.name));
      if (real) return { ok: true };
    }
    return { ok: false, detail: 'ADR directory exists but holds no numbered decision.' };
  },

  hasTests(ctx) {
    const hit = ctx.findFile((name) => /\.(test|spec)\.[tj]sx?$/.test(name) || /^test_.*\.py$/.test(name) || /_test\.(rs|go|py)$/.test(name));
    if (hit) return { ok: true };
    // Rust keeps unit tests inline behind #[cfg(test)] rather than in files.
    const inline = ctx.findFile((name, full) => extname(name) === '.rs' && /#\[cfg\(test\)\]/.test(readSafe(full)));
    return inline ? { ok: true } : { ok: false, detail: 'No test files and no #[cfg(test)] modules.' };
  },

  securityHeaders(ctx) {
    const candidates = ['next.config.mjs', 'next.config.js', 'next.config.ts', 'middleware.ts', 'vercel.json'];
    const blob = candidates.map((p) => ctx.read(p) ?? '').join('\n');
    return /Strict-Transport-Security|Content-Security-Policy/.test(blob)
      ? { ok: true }
      : { ok: false, detail: 'No HSTS or CSP found in the usual places.' };
  },
};

function readSafe(p) {
  try {
    return statSync(p).size > 512_000 ? '' : readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}

// ---------- when ----------

export function applies(check, ctx) {
  const when = check.when;
  if (!when) return true;

  if (when.repoContains) {
    const hit = ctx.findFile((name) => name === when.repoContains || name.startsWith(`${when.repoContains}.`));
    if (!hit) return false;
  }
  if (when.branchesInclude) {
    if (ctx.branches.length === 0) return false; // cannot confirm; do not invent a finding
    if (!when.branchesInclude.every((b) => ctx.branches.includes(b))) return false;
  }
  if (when.anyPathExists && !when.anyPathExists.some((p) => ctx.exists(p))) return false;
  return true;
}

export function notApplicableReason(check) {
  const w = check.when ?? {};
  if (w.repoContains) return `only applies to repos containing a ${w.repoContains}`;
  if (w.branchesInclude) return `only applies to repos with branches: ${w.branchesInclude.join(' + ')}`;
  if (w.anyPathExists) return `only applies when one of ${w.anyPathExists.join(', ')} exists`;
  return 'not applicable';
}

// ---------- evaluate ----------

export function evaluate(check, ctx) {
  switch (check.kind) {
    case 'fileExists':
      return ctx.exists(check.path) ? { ok: true } : { ok: false, detail: `\`${check.path}\` is missing.` };

    case 'anyPathExists': {
      const hit = check.paths.some((p) => ctx.exists(p));
      return hit ? { ok: true } : { ok: false, detail: `None of ${check.paths.map((p) => `\`${p}\``).join(', ')} exist.` };
    }

    case 'fileMatches': {
      const body = ctx.read(check.path);
      if (body === null) {
        return check.onlyIfExists
          ? { ok: true, skipped: 'file not present' }
          : { ok: false, detail: `\`${check.path}\` is missing.` };
      }
      return rx(check.pattern).test(body)
        ? { ok: true }
        : { ok: false, detail: `\`${check.path}\` does not match \`${check.pattern}\`.` };
    }

    // Any one of these paths matching is enough. For settings that can live in
    // several files depending on the framework.
    case 'anyPathMatches': {
      const blob = check.paths.map((p) => ctx.read(p) ?? '').join('\n');
      return rx(check.pattern).test(blob)
        ? { ok: true }
        : { ok: false, detail: `No match for \`${check.pattern}\` in ${check.paths.map((p) => `\`${p}\``).join(', ')}.` };
    }

    case 'jsonPath': {
      const doc = ctx.json(check.path);
      if (doc === null) return { ok: false, detail: `\`${check.path}\` is missing or unparseable.` };
      const value = check.pointer.split('.').reduce((o, k) => (o == null ? o : o[k]), doc);
      return value != null && value !== false && value !== ''
        ? { ok: true }
        : { ok: false, detail: `\`${check.path}\` has no \`${check.pointer}\`.` };
    }

    // "Any workflow calling X must also contain Y" - the escalated-permission
    // shape, where the requirement travels with the call site.
    case 'pairedMatch': {
      const trigger = rx(check.trigger);
      const need = rx(check.require);
      const callers = ctx.workflowFiles().filter((f) => trigger.test(ctx.read(f) ?? ''));
      if (callers.length === 0) return { ok: true, skipped: 'nothing calls it' };
      const bad = callers.filter((f) => !need.test(ctx.read(f) ?? ''));
      return bad.length === 0
        ? { ok: true }
        : { ok: false, detail: `${bad.map((f) => `\`${f}\``).join(', ')} calls it without matching \`${check.require}\`.` };
    }

    case 'anyFileMatches': {
      const re = rx(check.pattern);
      return ctx.workflowFiles().some((f) => re.test(ctx.read(f) ?? ''))
        ? { ok: true }
        : { ok: false, detail: `No workflow matches \`${check.pattern}\`.` };
    }

    case 'noFileMatches': {
      const hits = [];
      for (const f of ctx.workflowFiles()) {
        const m = (ctx.read(f) ?? '').match(rx(check.pattern, 'gm'));
        if (m) hits.push(`\`${f}\` (${[...new Set(m)].join(', ')})`);
      }
      return hits.length === 0 ? { ok: true } : { ok: false, detail: hits.join('; ') };
    }

    // Matching is against real directory entries, never by probing paths:
    // existsSync('docs/adr') is true on a case-insensitive filesystem when only
    // docs/ADRs exists, and a check that invents findings gets muted faster
    // than one that misses them.
    case 'atMostOneDirMatching': {
      const entries = ctx.listDir(check.parent);
      if (!entries) return { ok: true, skipped: `no ${check.parent}/ directory` };
      const re = rx(check.namePattern, 'i');
      const found = entries.filter((e) => e.isDirectory() && re.test(e.name)).map((e) => `${check.parent}/${e.name}`);
      if (found.length === 0) return { ok: true, skipped: `nothing under ${check.parent}/ matches` };
      return found.length === 1
        ? { ok: true }
        : { ok: false, detail: `${found.length} of them: ${found.map((f) => `\`${f}\``).join(', ')}.` };
    }

    case 'custom': {
      const fn = CUSTOM[check.fn];
      if (!fn) throw new Error(`unknown custom check "${check.fn}" in "${check.id}"`);
      return fn(ctx);
    }

    default:
      throw new Error(`unknown check kind "${check.kind}" in "${check.id}" - the manifest is newer than this evaluator`);
  }
}

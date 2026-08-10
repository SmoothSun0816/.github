#!/usr/bin/env node
// The static half of the container tier from ADR-0001. Runs before any image is
// built, because these are the checks that need no build and should fail fast.
//
//   node dockerfile-checks.mjs [path/to/Dockerfile ...]
//
// Blocking:
//   - every FROM pinned by digest (or scratch, or a previous build stage)
//   - a non-root USER
//   - .dockerignore exists and excludes .env*
//
// Warning only:
//   - build-time ARG/ENV that looks like a secret
//
// That last one is a warning on purpose. gitleaks scans the repository, not
// image layers, so a secret baked in at build time is invisible to it AND to
// the pre-commit hook. A name-based guess is the only cheap signal available,
// and name-based guesses are wrong often enough that blocking on them would
// train you to bypass the gate. ADR-0001 says this half is discipline, not
// enforcement; this is the nudge, not the control.

import { existsSync, readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) files.push('Dockerfile');

const problems = [];
const warnings = [];

// A secret-shaped NAME with a literal value. `ARG TOKEN` with no default is how
// you pass a build secret properly-ish; `ENV TOKEN=abc123` bakes it into a layer.
// No \b around these. `_` is a word character, so \bTOKEN\b does not match
// inside API_TOKEN - which is the single most likely name this will ever see.
const SECRETISH = /(SECRET|TOKEN|PASSWORD|PASSWD|APIKEY|API_KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)/i;

for (const file of files) {
  if (!existsSync(file)) {
    problems.push(`\`${file}\` does not exist.`);
    continue;
  }
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);

  const stages = new Set();
  const froms = [];
  const users = [];

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const n = i + 1;

    const from = line.match(/^FROM\s+(.+)$/i);
    if (from) {
      // Strip flags like --platform=$BUILDPLATFORM before reading the image.
      const rest = from[1].replace(/--\S+\s+/g, '').trim();
      const [image, ...tail] = rest.split(/\s+/);
      const asIdx = tail.findIndex((t) => /^AS$/i.test(t));
      if (asIdx !== -1 && tail[asIdx + 1]) stages.add(tail[asIdx + 1].toLowerCase());
      froms.push({ image, line: n });
    }

    const user = line.match(/^USER\s+(\S+)/i);
    if (user) users.push({ user: user[1], line: n });

    const kv = line.match(/^(ARG|ENV)\s+(.+)$/i);
    if (kv && SECRETISH.test(kv[2]) && kv[2].includes('=')) {
      warnings.push(`\`${file}:${n}\` — \`${kv[1].toUpperCase()}\` assigns a value to a secret-shaped name. Build args and env values persist in image layers; gitleaks does not scan layers. Inject at runtime instead.`);
    }
  });

  if (froms.length === 0) problems.push(`\`${file}\` has no FROM instruction.`);

  for (const { image, line } of froms) {
    const base = image.toLowerCase();
    if (base === 'scratch') continue;
    if (stages.has(base)) continue; // multi-stage: FROM builder
    if (/@sha256:[0-9a-f]{64}$/i.test(image)) continue;
    problems.push(
      `\`${file}:${line}\` — \`FROM ${image}\` is not pinned by digest. A tag is a moving pointer under someone else's control; this is the same supply-chain edge as an unpinned action. Use \`image@sha256:<digest>\` and let Renovate move it.`,
    );
  }

  if (users.length === 0) {
    problems.push(`\`${file}\` never sets USER, so the container runs as root.`);
  } else {
    const last = users[users.length - 1];
    if (/^(root|0)$/i.test(last.user)) {
      problems.push(`\`${file}:${last.line}\` — final USER is \`${last.user}\`. Run as an unprivileged user.`);
    }
  }
}

// .dockerignore is repo-level, checked once.
if (!existsSync('.dockerignore')) {
  problems.push(
    '`.dockerignore` is missing. Without it the whole build context is sent to the daemon, so `.env` can be copied into an image by a careless `COPY . .` — a leak neither gitleaks nor the pre-commit hook can see, because it never enters the repository.',
  );
} else {
  const ignore = readFileSync('.dockerignore', 'utf8').split(/\r?\n/).map((l) => l.trim());
  if (!ignore.some((l) => l === '.env' || l === '.env*' || l === '**/.env' || l === '**/.env*' || l === '.env.*')) {
    problems.push('`.dockerignore` does not exclude `.env*`. Add `.env*`.');
  }
}

for (const w of warnings) console.log(`::warning::${w.replace(/`/g, '')}`);

if (problems.length === 0) {
  console.log(`Dockerfile checks passed (${files.join(', ')}).`);
  if (warnings.length) console.log(`${warnings.length} warning(s) above — not blocking.`);
  process.exit(0);
}

console.log(`## ${problems.length} blocking Dockerfile problem(s)\n`);
for (const p of problems) {
  console.log(`- ${p}`);
  console.log(`::error::${p.replace(/`/g, '')}`);
}
process.exit(1);

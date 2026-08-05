# .github

Org-wide defaults and reusable CI for every project.

Two jobs:

1. **Community health files** — GitHub applies `.github/ISSUE_TEMPLATE/`,
   `PULL_REQUEST_TEMPLATE.md` and `SECURITY.md` from this repo as defaults to
   every repo you own that doesn't define its own. Set once, inherit forever.
2. **Reusable workflows** — called from each repo by a short stub. Fix a
   workflow here and every repo gets the fix on its next run.

## Calling a workflow

```yaml
jobs:
  verify:
    uses: SmoothSun0816/.github/.github/workflows/verify.yml@v1
```

The doubled `.github/.github/` is correct: repo name, then the directory inside
it.

## Versioning

Everything is called at `@v1`, a tag you move deliberately:

```bash
git tag -f v1 && git push -f origin v1
```

Never point a caller at `@main`. That's not a version, it's a live wire into
every repo you own. Test a change by pointing **one** repo's stub at `@main`
temporarily, then move the tag once it's proven.

## Workflows

| File | Blocking? | What |
|---|---|---|
| `verify.yml` | Yes | typecheck, lint, test, build |
| `security.yml` | Yes | gitleaks, critical prod-dep audit |
| `codeql.yml` | Yes (threshold set in repo settings) | Static analysis |
| `kickoff-gate.yml` | Yes | Required decisions recorded |
| `protected-paths.yml` | Yes | No unlabelled CI/migration/ADR edits |
| `branch-drift.yml` | Scheduled | `main` ahead of `dev` |
| `security-report.yml` | Scheduled | Everything non-blocking, filed as issues |

All actions are pinned to full commit SHAs. Renovate bumps them. See
[docs/security-policy.md](docs/security-policy.md) for why.

## Docs

- [Security policy](docs/security-policy.md) — what blocks and why
- [Git workflow](docs/git-workflow.md) — branches, the loop, drift
- [ADRs](docs/adr/) — when to write one, and when not to

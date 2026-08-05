# Git workflow

## Branches

- `main` — production. Protected. Deploys to the live domain.
- `dev` — integration. Protected. Deploys to `dev.<domain>`.
- `feature/*`, `fix/*` — ephemeral. Get a Vercel preview URL per PR.

`main` is production (rather than the reverse) because every tool assumes the
default branch is the important one: Renovate targets it, CodeQL baselines
against it, Vercel defaults its production branch to it. Inverting that means
fighting five tools forever.

## The loop

```
feature/thing  --PR-->  dev  --release PR-->  main
     |                   |                      |
  preview URL      dev.<domain>            production
```

1. Branch off `dev`.
2. PR into `dev`. Full gate stack runs. Preview URL appears on the PR.
3. Merge. `dev.<domain>` updates. **Verify here against real infrastructure.**
4. Release PR from `dev` into `main`. Same checks.
5. Merge. Production deploys.

## Drift

A hotfix straight to `main` does not exist in `dev`, and the next release
silently reverts it. `branch-drift.yml` runs daily and fails loudly when `main`
has commits `dev` doesn't. Back-merge immediately, don't let it sit.

## Commits

Imperative mood: "Add X", "Fix Y". Small and focused. Never force-push a
protected branch. Never rewrite published history.

## Secrets

Never in the repo. `.env` is gitignored, `.env.example` is committed and is the
contract. Real values live in Vercel's environment variable settings, scoped to
the right environment and branch.

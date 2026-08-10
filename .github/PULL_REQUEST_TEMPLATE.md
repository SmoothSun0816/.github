## What and why

<!-- One or two sentences. What changes, and what problem it solves. -->

## Decisions

- [ ] No new one-way doors, or an ADR is included in this PR
- [ ] `docs/kickoff.md` still accurate (update it if this changed a decision)

## Checks

- [ ] `npm run verify` passes locally
- [ ] Tested against `dev.<domain>` if this touches anything deployed
- [ ] No new secrets in the diff; `.env.example` updated if new vars exist
- [ ] Migrations are expand/contract (additive now, destructive in a later PR)

## Labels

Add `infra-change` if this touches `.github/`, `.husky/`, `.gitleaks.toml`,
`migrations/`, `docs/adr/`, `.env*`, `CODEOWNERS` or `renovate.json`.
Add `spike` only if this is throwaway work with an expiry date in the README.

# Security policy — what blocks, what doesn't, and why

The failure mode this policy exists to prevent is not "missed a CVE". It is
**a permanently red CI that you stop reading**, because that costs you the
signal *and* trains you to merge past checks.

## Blocking tier — stops a merge into `dev` or `main`

| Check | Threshold | Where configured |
|---|---|---|
| gitleaks | Any hit, no exceptions | `security.yml` |
| GitHub push protection | Any hit | Repo settings (see checklist) |
| Semgrep OSS | ERROR severity | `sast.yml` |
| osv-scanner | Any known vuln in the lockfile | `deps.yml` |
| `npm audit` | Critical, production deps only | `security.yml` (`--omit=dev --audit-level=critical`) |
| Kickoff gate | Required items unticked, or no ADR | `kickoff-gate.yml` |
| Protected paths | Unlabelled edit to CI, hooks, scanner config, migrations, ADRs or env | `protected-paths.yml` |

## Non-blocking tier — weekly issue, triage on your own time

Everything moderate-and-below. Everything confined to `devDependencies`.
Filed by `security-report.yml` every Monday with a `security` label.

Non-blocking is not "ignore". If the same advisory appears three weeks running,
either fix it or write down why you won't.

## Private repos and the Advanced Security paywall

CodeQL, GitHub secret scanning, push protection and `dependency-review-action`
are free on **public** repos only. On private repos they require GitHub Advanced
Security, which requires a Team plan and is billed per active committer.

For a solo developer that is **~$34/month for code scanning alone** ($4 Team +
$30 Code Security), or ~$53/month with Secret Protection. That is £300–500 a
year to scan hobby projects. Not worth it.

This template therefore defaults to free equivalents that work on private repos:

| Paywalled | Free replacement | Where |
|---|---|---|
| CodeQL | Semgrep OSS | `sast.yml` |
| Secret scanning | gitleaks | `security.yml` |
| Push protection | gitleaks pre-commit hook | `.husky/pre-commit` |
| `dependency-review-action` | osv-scanner | `deps.yml` |
| Dependabot alerts | **still free on private repos** — keep them on | Repo settings |

**What you actually lose:** the Security tab. SARIF upload to GitHub code
scanning is itself a paid feature on private repos, so findings fail the job and
live in the CI log rather than in a dashboard with dismissal tracking and
historical trends. On a solo repo that dashboard was never doing much work.

**What you gain over the paid version, oddly:** the pre-commit hook stops a
secret *before it is committed*. GitHub push protection only catches it as it
leaves your machine. Earlier is better — once a secret reaches GitHub you must
rotate it regardless of whether you force-push it away.

**Revisit when:** a second person starts committing, or a project goes
commercial and its security posture becomes someone else's problem to audit.

## Supply chain

All GitHub Actions are pinned to a **full commit SHA**, not a tag. Tags are
mutable; an attacker who compromises an action repo can move `v4` to point at
their own code and every workflow that trusts the tag runs it. Renovate is
configured to bump the SHAs and update the trailing `# vN` comment.

## What none of this catches

**Authorization.** No scanner will tell you that user A can read user B's
records. There is no tool for this. It is the single most likely way a solo
project gets breached, and it is why the authz ownership model is a required,
blocking item in `docs/kickoff.md`.

**Migrations.** Staged verification runs against the production database on a
Hobby-plan setup. Expand/contract discipline is the only protection: additive
change ships first, destructive change ships in a later PR, after the old code
is gone.

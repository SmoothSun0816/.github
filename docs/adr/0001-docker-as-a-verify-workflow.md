# ADR-0001: Docker joins as a verify workflow, not a template fork

**Status:** Accepted
**Date:** 2026-08-10
**Review by:** When a third project needs a container image, or when the first
container serves production traffic — whichever comes first.

**Implemented by:** `verify-docker.yml` (blocking), `docker-report.yml`
(weekly), `standards/dockerfile-checks.mjs`, `standards/trivy-summary.mjs`, and
the `docker-verify-wired` / `docker-report-wired` checks in
`standards/manifest.json`. No repository has a Dockerfile yet, so nothing is
wired up anywhere — the checks stay dormant until one appears, at which point
conformance asks for the stubs.

## Context

Two workloads already exist that Vercel Hobby cannot host. `kinkwriter` has
`apps/workers`, a Python package with its own `pyproject.toml` and test runner,
and `apps/quill-local`. Neither is a Next.js serverless function, and neither
becomes one. A container runtime is the obvious answer and the question is what
that does to this standard.

The constraints that actually decide this:

- **Solo.** Every mechanism here has to survive being maintained by one person
  who is also writing the product. Two of anything is the expensive option.
- **Private repos, £0 for security tooling.** Advanced Security is paywalled, so
  the container tier has to be free tools that work on private repos, same as
  gitleaks and Semgrep OSS already are.
- **A precedent already exists.** `verify-tauri.yml` sits alongside `verify.yml`
  in this repo. When a second stack turned up, the answer was a second verify
  workflow on the same security layer, not a second template. Decision 1 says
  the same thing about mobile: "forks later off the same security layer."
- **This month's evidence.** Four repos silently drifted from the standard in
  ways `@v1` could not reach. A second template is a second thing to keep in
  step, and the demonstrated failure mode of this system is things quietly
  falling out of step.

No Dockerfile exists in any repo yet. This is a door being approached, not one
already walked through, which is the cheapest moment to decide.

## Decision

**Docker is a stack, not a variant of the standard.** No `template-docker`.

Add `verify-docker.yml` to this repo as a reusable workflow, following
`verify-tauri.yml`. Projects that need a container get the stub; projects that
don't are unaffected. `Dockerfile`, `.dockerignore` and any compose file live in
the project that needs them, not in `template-web`.

The container security tier extends decision 5 rather than replacing it:

| Check | Tool | Blocks? |
|---|---|---|
| Dockerfile lint, ERROR only | hadolint | **Yes** |
| Base image pinned by digest | grep, in-workflow | **Yes** |
| `.dockerignore` present and excludes `.env*` | grep, in-workflow | **Yes** |
| Container does not run as root | grep for `USER`, in-workflow | **Yes** |
| Image CVEs, CRITICAL **with a fix available** | Trivy | **Yes** |
| Image CVEs, CRITICAL with no upstream fix | Trivy | Weekly issue |
| Image CVEs, HIGH and below | Trivy | Weekly issue |

The fix-available split is the load-bearing part. A CRITICAL in a base image
with no patched version is not something a PR can clear, and a gate that cannot
be cleared is a gate that gets bypassed or deleted — which this project has
already watched happen to gates whose escape hatch did not work. Unfixable
criticals go to the weekly tier where they are visible and tracked, not to the
blocking tier where they would stop all work and then be turned off.

**Platform choice is deliberately not decided here.** Where containers run —
Fly, Railway, Cloud Run, a VPS — is a separate one-way door and gets its own ADR
when there is a real workload to host. This ADR decides only how Docker enters
the standard.

## Alternatives considered

| Option | Why not |
|---|---|
| Fork `template-web` → `template-docker` | Two skeletons to keep in step, maintained by one person. The failure mode this system has actually demonstrated is silent divergence, and a fork institutionalises it. Revisit only if a third container project appears and the *skeleton* — not the CI — is what differs. |
| Docker baked into `template-web` as a default | Every generated project would carry a Dockerfile it does not use, and an unused Dockerfile rots into a liability: unpinned base, unpatched CVEs, and a scan that is either noise or switched off. |
| Docker as an opt-in module in `template-web`, added by `bootstrap.sh` | Closest rival, and the likely eventual answer. Premature at n=1: the module would be designed from a single example. Rule of three — build it when the second project needs it and the shape is known. |
| Trivy blocking on all CRITICALs | Unfixable base-image CRITICALs would block every PR with no action available. See above; this is how gates get deleted. |
| Grype instead of Trivy | Equivalent for this purpose. Trivy has the better SARIF and exit-code story for the fix-available split, which is the one thing this tier depends on. Two-way door; swap it if it disappoints. |
| Keep everything on Vercel, no containers | Not available. A Python worker is not a Next.js route. |

## Consequences

**Easier.** One template, one security layer, one thing to keep current.
Projects opt in with a stub, exactly as they do for Tauri. Existing repos are
untouched: no Dockerfile, no new checks, no noise.

**Harder, and worth being honest about:**

- **Decision 7 does not survive the trip.** The `dev` branch with a pinned Vercel
  domain and branch-scoped environment variables is a Vercel mechanism. Whatever
  hosts a container needs its own answer for preview environments, branch-scoped
  secrets, and a `/api/health` equivalent — and it will not be free the way
  Hobby is. Any project mixing Vercel and containers now has **two** deploy
  targets, two sets of environment variables, and two places a secret can be
  wrong.
- **Migrations get worse before better.** The README already concedes that on
  Hobby, migration verification runs against the production database, and that
  expand/contract is the only protection. A container platform with real
  environments could fix that properly. Until it is chosen, containers add a
  second deploy path over the same unprotected database.
- **A new secret-leak surface that gitleaks does not cover.** gitleaks scans the
  repository. It does not scan image layers. A secret passed via `ARG` or `ENV`
  at build time persists in the image whether or not it appears in the repo, and
  the pre-commit hook will never see it. The `.dockerignore` check is the cheap
  half of the answer; the discipline — runtime secrets injected by the platform,
  never baked — is the rest, and it is not enforceable by a scanner.
- **`conformance.yml` needs a new check.** "A repo containing a `Dockerfile`
  must call `verify-docker.yml`" is exactly the caller-stub shape the manifest
  exists for, and without it a project can add a Dockerfile and silently get no
  container scanning at all. This is the failure this whole month was about.
- **Base images need Renovate.** Pinning by digest is only safe if something
  moves the digest. Renovate handles Docker digests as it already handles action
  SHAs; if that is not enabled per repo, pinning quietly becomes freezing on a
  stale, unpatched base — strictly worse than a floating tag.

**Live with:** container scanning is slower than everything else in `verify`,
and image builds will dominate CI time on the projects that use them.

## Security implications

The attack surface grows by the base image and everything in it. Today the
dependency tier reasons about `package-lock.json`; a container adds an entire OS
userland that no current check looks at, which is precisely why Trivy blocks on
fixable criticals rather than being advisory.

Pinning by digest is the same argument already accepted for GitHub Actions: a
tag is a moving pointer under someone else's control, and `FROM node:22` is a
supply-chain edge exactly like `uses: actions/checkout@v4`. This project already
pins actions to SHAs; not pinning base images would be inconsistent.

Running as non-root is cheap and blocking because the cost of getting it wrong
is a container escape being the difference between reading one process's memory
and owning the host.

Publishing to a registry, when it comes, needs `packages: write` — an escalated
permission that every caller stub must grant explicitly, and that this repo's
contract job requires be documented with a `CALLERS MUST GRANT` note. That
failure mode is well understood here now: omit it and the run dies as
`startup_failure`, emitting no check runs at all.

Not addressed, deliberately: image signing and SBOM attestation. Both are real,
neither is warranted for a solo project with no external consumers of its
images. Revisit if an image is ever published for someone else to run.

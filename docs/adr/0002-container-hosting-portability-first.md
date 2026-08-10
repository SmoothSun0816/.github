# ADR-0002: Container hosting is chosen for exit cost, not features

**Status:** Proposed
**Date:** 2026-08-10
**Review by:** Before the first paying user, or the first time a provider asks a
question about content — whichever comes first.

## Context

ADR-0001 decided how Docker enters the standard and deliberately left where
containers run to this one. There is now a real workload to host.

`kinkwriter` is an end-to-end encrypted writing tool. Its architecture already
separates an `edge` layer from a `plaintext-zone` layer, `crypto` holds a
libsignal monopoly, and a `sentinel-egress` CI gate exists to police what leaves
the plaintext zone. The server-side plaintext work is FastAPI plus Celery: an
inference router proxy and media handling. There is no GPU requirement, because
**inference is on-device by default** with a cloud provider as fallback —
`featherless.ai` is the current candidate.

Three constraints decide this, and only the first is technical:

**1. The plaintext zone is the crown jewel.** It is the one place decrypted user
writing exists on infrastructure you control. Everything else in the system is
built to keep plaintext away from servers; this is the exception, and it should
be treated as one.

**2. Acceptable-use policy is an availability risk, not a footnote.** This is
adult creative writing. It is lawful, and it is also restricted or prohibited by
the acceptable-use policies of several major clouds and most hosted-inference
APIs. Enforcement at that tier is not a warning and a grace period; it is
account-level suspension, frequently without warning and occasionally taking
unrelated services on the same account with it. A platform decision that ignores
this optimises latency and price against a risk that can end the product in an
afternoon.

**3. The owner has not decided on jurisdiction, and has no budget ceiling yet.**
Both of those are luxuries that expire. Residency becomes expensive to change
the day there are users; "no budget constraint" ends at the first invoice.

## Decision

**Choose container hosting on exit cost. Treat every provider as temporary.**

Concretely, four rules:

1. **Plain OCI containers only.** No provider-specific runtime primitives for
   anything in the plaintext zone — no proprietary function runtimes, no
   platform-only queue or cron bindings, no build systems that exist on one
   host. The test: the whole plaintext zone must come up under
   `docker compose up` on a laptop. That is simultaneously the local dev story,
   the disaster-recovery plan, and the proof that the exit is real.

2. **The data layer is provider-independent from day one.** Postgres and Redis
   come from services that are not the compute host, so losing the compute host
   is a redeploy and not a migration. Compute is the thing most likely to be
   taken away from you, and it is also the cheapest thing to move — but only if
   the state does not move with it.

3. **Exactly one sanctioned cloud inference provider at a time**, named in the
   project's own ADR, reached only through the router proxy, and on the
   sentinel-egress allowlist. Adding a second provider is an ADR, not a config
   change, because each one is another organisation whose content policy applies
   to decrypted user writing.

4. **Verify the acceptable-use policy in writing before committing**, for both
   the compute host and the inference provider, and record the date and the
   quoted clause in the project ADR. Re-check at the review trigger above.

**Default provider for new container workloads: an EU-region managed container
host, recorded per project.** EU because a privacy-forward product with likely
UK/EU users should not have to argue about GDPR later, and because residency is
the constraint that is cheapest to be right about now and most expensive to fix
after launch. Each project names its actual provider in its own ADR; the
standard requires the four rules above, not a particular logo.

**Vercel keeps the web edge and never touches plaintext.** It stays the deploy
target for the `edge` layer, under decision 7 exactly as written.

## Alternatives considered

| Option | Why not |
|---|---|
| Pick the best provider on features and price now | The dominant risk here is not performance, it is being ejected. Optimising the wrong variable. |
| Google Cloud Run / Azure Container Apps | Excellent products with acceptable-use policies that make this category of content a live termination risk, on accounts that often hold unrelated services. |
| A raw VPS you administer (Hetzner et al.) | Cheapest, EU, single-tenant, and gives real egress control via host firewall — genuinely attractive. Rejected as the *default* because PREREQUISITES is explicit that a solo project does not need a server to babysit, and patching, backups and uptime become your problem forever. Named as the standing fallback if a managed host ejects you: rule 1 is what makes that a weekend rather than a rewrite. |
| Self-host inference on GPU | No longer required. Inference is on-device by default; a cloud fallback covers users without capable hardware, at a fraction of always-on GPU cost. Revisit only if on-device proves unviable. |
| Keep everything on Vercel | A FastAPI/Celery plaintext zone is not a Next.js route. Not available. |
| Multi-cloud from day one | Solo project. Two of everything to maintain, to buy the same portability that rule 1 buys for free. |

## Consequences

**Easier.** Provider ejection becomes an incident, not an extinction event. Local
development and production are the same artefacts. Nothing in the plaintext zone
depends on a vendor's control plane.

**Harder, and this is the half that will bite:**

- **Decision 7 does not survive the trip, and this ADR does not fully replace
  it.** The `dev` branch pinned to a Vercel domain with branch-scoped
  environment variables is a Vercel mechanism. Container hosts have their own
  preview story or none at all. Any project spanning both now has **two deploy
  targets, two sets of environment variables, and two places a secret can be
  wrong** — and the second one has no equivalent of Vercel's branch scoping to
  stop a dev secret reaching production. Until a project writes down how its
  container previews work, it does not have previews.

- **Portability is a tax you pay continuously.** The managed queue, the managed
  cron, the one-click integration — each will be more convenient than the
  portable option, every single time, and each is a small payment against the
  exit. Rule 1 will feel like pedantry right up until the afternoon it is the
  only reason the product still exists.

- **Runtime egress control is not solved by this ADR.** `sentinel-egress` is a
  CI gate: it proves the code does not reach where it should not. It does not
  stop a running container making an outbound connection. Managed container
  hosts generally do not offer per-app egress allowlisting; a VPS does. So today
  the allowlist is enforced in the router proxy and verified in CI, which means
  **a dependency with a network side effect could exfiltrate plaintext without
  tripping anything**. That is a real, named gap, and it is the strongest
  argument for the VPS fallback becoming the default later.

- **"No jurisdiction requirement" is a decision being made by default.** Choosing
  EU now costs nothing. Discovering you needed it after launch costs a
  migration of the exact data you least want to move twice.

**Live with:** managed container hosting is more expensive per unit of compute
than a VPS, and the plaintext zone will be the least elastic part of the system.

## Security implications

The plaintext zone is where end-to-end encryption stops being end-to-end. Every
other decision in this product exists to keep decrypted writing off servers;
this workload is the deliberate exception, and hosting it is therefore a
security decision that happens to look like an ops decision.

**What the host can see.** Any managed host can, in principle, read the memory
and disk of your containers. No provider tier changes that; single-tenant
hardware narrows it, encryption at rest does not (the host holds the keys). The
honest mitigation is minimising what is in the zone and how long it stays:
process, do not store; no plaintext in logs; no plaintext in error reporting.
Sentry is in this stack and will happily capture a stack frame containing user
text unless it is configured not to.

**What leaves the zone.** Cloud fallback inference sends decrypted writing to a
third party. That is not a leak, it is the feature — but it means the sanctioned
provider is part of the trust boundary and its retention and training policy is
part of your security posture. Rule 3 keeps that boundary countable at exactly
one.

**Content policy as a security property.** Unusually, the acceptable-use policy
is a security control here: a provider that terminates the account destroys
availability, and a rushed emergency migration of the plaintext zone is exactly
the circumstance in which a mistake exposes data. Rules 1 and 2 exist so that
migration can be boring.

Not addressed: confidential computing / enclaves for the plaintext zone. Real,
and disproportionate for a solo pre-launch product. Revisit if the zone ever
holds plaintext at rest rather than in flight.

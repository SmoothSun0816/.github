# ADR-0002: Two classes of container, and hosting chosen for exit cost

**Status:** Accepted
**Date:** 2026-08-10
**Review by:** Before the first paying user, or before the first appliance image
is published to anyone outside the team — whichever comes first.

## Context

ADR-0001 decided how Docker enters the standard and left where containers run to
this one. Reading `kinkwriter`'s product specs rather than its scaffold changes
the question, because there is not one container story here. There are two, and
they have almost nothing in common.

**What `kinkwriter` actually is.** An end-to-end encrypted writing platform where
the server cannot read story ciphertext. Context assembly happens on the client
precisely because of that: the client decrypts, assembles the prompt in memory,
and calls the model. The hosted backend holds account metadata, subscription
state and ciphertext it cannot open.

**Inference has three modes**, in descending order of exposure:

| Mode | Where the prompt is decrypted | Who else sees it |
|---|---|---|
| Cloud (current default) | KinkWriter's proxy | OpenAI or Anthropic |
| Featherless | KinkWriter's proxy | Featherless, which states it does not log prompts |
| Local | The couple's own hardware | Nobody — traffic never touches KinkWriter infrastructure |

**Local is an appliance, not a deployment.** `KinkWriter Local` is server-side
software the couple installs on hardware they own — a mini PC, a Mac Mini, or a
NAS. It is distributed as `.dmg`, `.exe`, `.deb`/`.rpm`, **and a Docker image**.
It binds to the LAN only; remote access is Tailscale or Cloudflare Tunnel, and
that traffic never passes through KinkWriter's infrastructure. Models are
downloaded by the appliance directly; KinkWriter is not in the model supply
chain.

So the two classes are:

- **Class A — services you operate.** The account/sync backend, and the
  inference proxy. These you deploy, patch and can roll back within minutes.
- **Class B — the appliance image you publish.** Runs on hardware you do not
  own, on home networks you cannot reach, updated when the user decides to
  update. You cannot patch it. You can only ship a new one and hope.

ADR-0001 deferred image signing and SBOM attestation on the stated grounds that
this is "a solo project with no external consumers of its images". **That premise
is false**, and was false when written — Class B exists in the spec. This ADR
corrects it rather than editing a decided record.

## Decision

### Class A — hosting chosen for exit cost

1. **Plain OCI containers only.** No provider-specific runtime primitives. The
   test: the whole thing comes up under `docker compose up` on a laptop. That is
   the local dev story, the disaster-recovery plan, and the proof the exit is
   real, all at once.
2. **The data layer does not live on the compute host**, so losing compute is a
   redeploy rather than a migration.
3. **The inference proxy is its own deployable.** It is the single place
   plaintext exists on infrastructure you control, and it must not be
   co-located with the account and sync services that are deliberately unable to
   read anything. Different blast radius, different secrets, different egress
   allowlist.
4. **Verify the acceptable-use policy in writing before committing**, for the
   host and for each inference provider, quoting the clause with a date. This is
   lawful adult content that several major clouds restrict, where enforcement is
   account-level suspension rather than a warning.
5. **Default to EU regions**, recorded per project. Residency is cheapest to be
   right about now and most expensive to fix once there are users.

Vercel keeps the web edge under decision 7 and never touches plaintext.

### Class B — the appliance image is a supplied product

6. **Published images are signed, with an SBOM and build provenance.** Cosign
   plus SLSA provenance from the publishing workflow. This is not ceremony: the
   image runs unattended on a stranger's home network, and the only thing
   standing between a typosquatted registry tag and their bedroom is whether the
   signature verifies.
7. **A published image is minimal and non-root**, with no build toolchain, no
   package manager, and no shell it does not need. Every megabyte is attack
   surface you cannot patch.
8. **A documented update path, and a documented end-of-support date.** Class B
   CVEs cannot be hot-fixed. If there is no way to tell users to update and no
   date after which an image is known-stale, then old versions run forever and
   are indistinguishable from current ones.
9. **Publishing requires `packages: write` and is a separate workflow from
   `verify-docker.yml`.** Building and scanning is not publishing; only tagged
   releases publish.

### One sanctioned cloud provider at a time

10. **Each inference provider is named in the project's own ADR**, reached only
    through the proxy, and on the sentinel-egress allowlist. Adding one is an
    ADR, not a config change — each is another organisation whose content policy
    and retention policy apply to decrypted user writing.

## Alternatives considered

| Option | Why not |
|---|---|
| One container policy for both classes | They differ in the only dimension that matters: whether you can fix a mistake. Class A rolls back in minutes; Class B is on someone else's NAS until they choose to update. Treating them alike either over-engineers A or under-protects B. |
| Skip signing and SBOM for the appliance | ADR-0001's reasoning, on a premise that is not true. Users pull an image and run it with access to their home network and their most private writing. Unsigned distribution is the wrong default at any team size. |
| Pick the Class A host on features and price | The dominant risk is ejection, not latency. Optimising the wrong variable. |
| Google Cloud Run / Azure Container Apps | Good products whose acceptable-use policies make this content category a live termination risk, often on accounts holding unrelated services. |
| A VPS you administer | Cheapest, EU, single-tenant, and the only realistic way to get true runtime egress allowlisting via host firewall. Rejected as *default* because PREREQUISITES is explicit that a solo project should not be babysitting a server. Named as the standing fallback — rule 1 makes that a weekend, not a rewrite. |
| Self-host inference for Class A | Unnecessary. Heavy compute is either on the couple's appliance or at Featherless. The proxy is I/O-bound. |
| Ship only native installers, no Docker image | The spec already promises a Docker image for NAS users, and NAS owners are exactly the audience most likely to self-host. Removing it is a product decision, not an infrastructure one. |

## Consequences

**Easier.** Provider ejection becomes an incident rather than an extinction
event. Local development and production are the same artefacts. The proxy's
blast radius is bounded by being its own deployable.

**Harder, and this is the half that matters:**

- **You are now a software supplier, with the obligations that implies.** A
  critical CVE in a published appliance image cannot be fixed by you. It is
  fixed when each user updates. That means a real release channel, real version
  reporting, and an honest end-of-support policy — none of which exist yet, and
  all of which are ongoing work rather than one-time setup.

- **Decision 7 does not survive, and this ADR does not replace it.** Container
  hosts have no equivalent of Vercel's branch-scoped environment variables. A
  project spanning both has two deploy targets and two places a secret can be
  wrong, and only one of them has a mechanism to stop a dev secret reaching
  production. Until a project writes down how its container previews work, it
  does not have previews.

- **`sentinel-egress` cannot stop runtime egress.** It is a CI gate: it proves
  the *code* does not reach where it should not. It cannot stop a running
  container opening a socket. Managed hosts generally do not offer per-app
  egress allowlisting; a VPS does. So today the allowlist is enforced in the
  proxy and verified in CI, which means **a dependency with a network side
  effect could exfiltrate plaintext without tripping anything**. This is the
  strongest argument for the VPS fallback eventually becoming the default, and
  it is worse for the proxy than for anything else because the proxy is where
  plaintext lives.

- **Portability is a continuous tax.** The managed queue and the one-click
  integration will be more convenient than the portable option every single
  time. Rule 1 feels like pedantry right up until the afternoon it is the only
  reason the product still exists.

- **Tailscale is in the appliance's remote path.** Not in the plaintext path —
  traffic is encrypted and never touches KinkWriter — but it is a third party
  the product recommends, and its availability becomes part of the couple's
  experience of a feature marketed on independence.

**Live with:** managed container hosting costs more per unit of compute than a
VPS, and Class B releases are slower and more ceremonious than Class A deploys.

## Security implications

**The proxy is where end-to-end stops being end-to-end.** Every other decision in
this product exists to keep decrypted writing off servers; the proxy is the
deliberate exception, and the spec already commits to disclosing that to users.
Rule 3 exists so that the exception is one small, separately-deployed, separately
-scoped service rather than a property of the whole backend.

**What the host can see.** Any managed host can in principle read the memory and
disk of your containers. No tier changes that; encryption at rest does not, since
the host holds the keys. The honest mitigation is minimising residency: process,
never store, never log. Sentry is in this stack and will capture a stack frame
containing user text unless configured not to — that configuration is
load-bearing, not hygiene.

**Class B is a supply-chain surface pointed at people's homes.** An appliance
image is unattended software with LAN access, running next to everything else on
a home network, holding the decrypted output of the most private thing the
product does. Signing, provenance and a minimal base are proportionate to that,
and the "solo project" argument for skipping them confuses the size of the team
with the size of the consequence.

**Content policy is a security property here.** A provider that terminates the
account destroys availability, and a rushed emergency migration of the plaintext
proxy is exactly the circumstance in which a mistake exposes data. Rules 1 and 2
exist so that migration can be boring.

Not addressed: confidential computing for the proxy. Real, and disproportionate
while the proxy holds plaintext only in flight. Revisit if it ever holds it at
rest.

# ADR-0003: "Not scalable" is three different problems, measured separately

**Status:** Accepted
**Date:** 2026-08-10
**Review by:** When a third repo needs structural work, or when any repo's
budget has ratcheted to zero — whichever comes first.

**Implemented by:** `.github/workflows/structure.yml`,
`standards/structure-check.mjs`, and the `structure-wired` check in
`standards/manifest.json`.

Navigability is gated. **Coupling and testability are measured and reported but
not gated**, because no threshold for either has been calibrated against real
data, and a budget invented from received wisdom fights normal work and then
gets deleted. This ADR says enforcement is earned; that rule applies to this ADR
too. Calibrate from the fleet's reported numbers, then gate.

## Context

`ember-studio` is being refactored because the code "isn't scalable". That is a
true statement and a useless one to act on, because it names a symptom shared by
several unrelated causes with opposite fixes. Measuring first changed what the
fix should be.

**What `ember-studio` actually looks like** (38 Rust files, 24,595 lines):

| Metric | Value | Reads as |
|---|---|---|
| Median file length | 389 lines | Healthy |
| Files over 500 lines | 13 of 38 | Drifting |
| Largest file, `bliss/session.rs` | 5,048 lines | The problem |
| Public items in that file | **6** | Excellent |
| Functions in that file | 146 | The problem again |
| Cross-module `use crate::` edges, whole crate | under 40 | Excellent |
| `#[tauri::command]` in one `commands.rs` | 68 | A registry, not a module |

The instinct on seeing a 5,048-line file is "split it into crates so the
compiler enforces boundaries". **That would have been the wrong fix.** A module
with 146 functions behind 6 public items is not leaking; it is
well-encapsulated and simply too long to read. Encapsulation is already good.
Navigability is not. Those are different problems, and crates fix the one this
repo does not have.

**The other pole is already in the fleet.** `kinkwriter` pre-empted coupling with
Nx tags, `@nx/enforce-module-boundaries`, and a boundary-proof gate whose stated
principle is "an untested boundary rule is treated as no rule". That is the
right machinery — for a polyglot monorepo with a crypto module that must stay a
monopoly. Applying it to a single-crate Tauri app would be ceremony.

So the standard needs to distinguish, not prescribe.

## Decision

**Measure three properties separately, budget each, and ratchet all three.
Mandate heavyweight enforcement only when the measurement says it is needed.**

### The three properties

| Property | Metric | Fix when it degrades |
|---|---|---|
| **Navigability** | Lines per file; functions per file | Split the file. Same module, same public surface, more files. |
| **Coupling** | Public items per module; cross-module import edges | Enforce boundaries in the toolchain — Nx tags, Cargo workspace crates, dependency-cruiser. |
| **Testability** | Test files per source module; can a unit be exercised without starting the app | Extract the pure core from the I/O shell. |

They are independent. A repo can be excellent at one and failing another, which
is exactly the state `ember-studio` is in, and reporting a single "code health"
number would have hidden it.

### Budgets ratchet, they do not cap

Recorded in `.standards-baseline.json`, reusing `adopt/`'s existing mechanism:

- A file **already** over budget may not grow. It may only shrink.
- A **new** file must start under budget.
- The **count** of over-budget files may not increase.

No absolute limit is imposed on existing code. `session.rs` at 5,048 lines is
accepted with a date; what is refused is 5,049. This is the same ratchet the
security tier already uses, for the same reason: turning a limit on everywhere
at once makes the repo unmergeable, and the limit gets deleted by Friday.

### Enforcement is earned, not assumed

A repo is required to adopt toolchain-enforced boundaries — Nx tags, a Cargo
workspace, dependency-cruiser — **when its coupling metric crosses the budget**,
not before. `kinkwriter` crossed it on day one by design, because a crypto
monopoly is a security boundary and those do not wait for evidence.
`ember-studio` has not crossed it, and should not be made to pay for machinery
it does not need.

Security boundaries are exempt from this and are enforced from the first commit
regardless of size. A boundary that exists to stop key material crossing a
package edge is not a scaling concern.

### Refactor order, when a budget is breached

1. **Split the file before splitting the crate.** Splitting `session.rs` into
   five files inside `bliss/` changes nothing about coupling and everything
   about reviewability. It is also reversible, which crate extraction is not.
2. **Extract a crate only when the coupling metric says so.** Otherwise the
   compiler is enforcing a boundary nobody was crossing.
3. **A command registry is not a module.** 68 `#[tauri::command]` in one file is
   a routing table; split it by feature, as `commands_play.rs` and
   `commands_hub.rs` already do. The pattern exists in the repo — it just was
   not followed for the rest.

## Alternatives considered

| Option | Why not |
|---|---|
| A hard line limit (300, 500, whatever) | Instantly unmergeable for `ember-studio`, and the limit gets deleted rather than met. The ratchet gets the same destination without the cliff. |
| Mandate Nx-style boundary enforcement everywhere | Prescribes `kinkwriter`'s cure for `ember-studio`'s different disease. PREREQUISITES already warns against guides that solve somebody else's problem. |
| One "code health" score | Averages away exactly the distinction that mattered here — excellent encapsulation, poor navigability. A single number would have pointed at crates. |
| Leave it to review | This standard's whole premise is that unenforced rules rot. Nothing fails when a file grows by 40 lines, which is precisely how it reaches 5,048. |
| Cyclomatic complexity | Correlates with the same thing length does, costs a per-language tool, and argues about thresholds. Length and function count are cruder, free, and unambiguous. |
| Block on every breach immediately | Same trap as the container tier: a gate that cannot be cleared today is a gate that gets bypassed. Regression blocks; existing debt reports. |

## Consequences

**Easier.** The refactor has a finish line and a direction. Each PR either
improves a number or is refused for making it worse, and nobody has to argue
about whether a given file is "too long" in the abstract.

**Harder:**

- **Three numbers is more to maintain than one.** The check has to be cheap and
  boringly reliable or it will be muted like any other noisy gate.
- **The budget is a judgement call and will be wrong at first.** Set it from the
  fleet's actual medians rather than from received wisdom, and expect to move
  it once.
- **Ratcheting only works if the baseline is honest.** A baseline written to
  make today pass is a baseline that certifies the status quo forever. It needs
  a `targetZeroBy` date like the existing accepted-debt entries, or it is not a
  ratchet, it is amnesty.
- **This measures structure, not design.** Nothing here catches a bad
  abstraction, a leaky interface that happens to be small, or a module split
  along the wrong seam. Those stay a review problem and this ADR does not
  pretend otherwise.
- **`commands.rs` will fight the file budget.** Generated or registry-shaped
  files legitimately grow. They need an exemption path, which is the same
  `permanentExceptions` mechanism, with a reason.

**Live with:** the metrics are proxies. A 400-line file can be worse than a
900-line one. The defence is that they are proxies which move in the right
direction under the right fixes, and which cost nothing to compute.

## Security implications

Mostly none — this is a maintainability control.

One real interaction: **a security boundary must never be subject to a scaling
ratchet.** `kinkwriter`'s rule that only `packages/crypto` imports libsignal is
enforced from the first commit and proven by fixtures. If a structural budget
ever implies relaxing or deferring a boundary of that kind, the boundary wins
and the budget is the thing that gets an exception.

Second, smaller: long files hide things. A 5,048-line file is one nobody reads
end to end, which is where a subtle change to an authorization check survives
review. That is an argument for the navigability budget, not an argument that
the budget is a security control.

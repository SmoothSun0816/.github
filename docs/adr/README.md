# Architecture Decision Records

## Write one only for one-way doors

A one-way door is expensive or impossible to reverse: language, database engine,
auth provider, hosting model, native vs cross-platform, anything that shapes
your data model.

Everything else is a two-way door. Two-way doors deserve a coin flip and a line
in `CONTEXT.md`, not an afternoon and a document.

If you've spent more than half an hour deciding, it's probably a two-way door
and you should pick one.

## Format

Copy `0000-template.md`, number it sequentially, commit it in the PR that makes
the decision real. Never edit a decided ADR — supersede it with a new one and
link back.

## The gate

`kickoff-gate.yml` fails until `docs/adr/` contains at least one real ADR. That
is deliberate: every project has at least one decision worth defending later,
and if you can't name it, you haven't started thinking yet.

# Round 2: expand and challenge

**Date:** 19 December 2026

## Input

The owner's answers to Q1 to Q5, the earlier private design, claude-dash, `utilities`, and documentation on usage limits, `claude-code-action` and Codex.

## The owner's answers

1. The earlier design comes from the same conversation and can be used. `claude-code-action` may supersede this repository, whose purpose was to share the idea and its usage. claude-dash could be the UI.
2. Use `claude -p` with the subscription. Per-token billing is a cost risk. Running out of a window is fine: wait, then continue.
3. Run it on the NAS, in a container.
4. `utilities` is a candidate for the first repository.
5. Astra and Sol are OpenAI models.

## What changed

| Concept | Change |
|---|---|
| capacity (was budgets) | Rewritten: usage windows instead of dollars, pausing instead of stopping |
| runner | Credential proxy dropped. Three phases instead of one container |
| identities | Mechanics written: broker, publisher, refused paths |
| roles | Claude only on public repositories. Private plugins are loaded, not copied |
| workflow | Pauses aren't failures; the approach is questioned after a second failure |
| dashboard | New. First written as a change to claude-dash; the owner corrected this the same day: the Forge reuses parts, and claude-dash stays as it is |
| run-records | Daily copy added |

## The challenge

The concept was tested against `claude-code-action` in [alternatives.md](../source/alternatives.md). The Forge stands, for narrower reasons than before. The case was argued in one session, not by separate reviewers.

## Churn

Runner and capacity changed heavily, because the owner's answers replaced their main assumption. The rest were refined.

# Round 1: broad strokes

**Date:** 19 December 2026

## Input

The brief (not published), the March 2026 posts, the 2025 code, the state of the GitHub organisation, and current platform documentation.

## Output

Ten concepts, each with a problem, a first design, acceptance criteria and open questions. All 🔴 Exploring.

## How the concepts were drawn

| Source | Concepts |
|---|---|
| The brief: identities, permissions, protection, run records | identities, gates, run-records |
| The posts: state machine, roles, talking through issues, cost | workflow, roles, human-interaction, budgets |
| The 2025 code: webhook, trust check, tmux | triggers, runner |
| Private repositories being on Gitea | git-hosts |

## Where this departs from the sources

1. Runs hold no git token. The brief gave each runner its own (D2).
2. Review and QA are required checks, not approvals (D3).
3. Short runs instead of twelve standing agents, and code instead of a boss agent (D1, D4).
4. Polling before webhooks (D5).
5. Gitea is in scope (D6).

## Left out, on purpose

Shared memory between agents, Slack, a dashboard, local models, several hosts, and agents that design or release. Each can return when the first slice shows a need.

## Conventions

One README per concept, as in the company's other recent design workspace, rather than separate `problem.md` and `design.md` files.

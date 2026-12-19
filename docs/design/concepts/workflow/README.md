# Workflow

**Level:** 🛣️ Highway · **Complexity:** 🟧 Complex · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

If a model decides what happens next, a confused or manipulated model can skip review, loop forever or merge its own work. The steps must hold whatever any model says.

## Design

A state machine in ordinary code owns every transition. Models work inside a state and return a result; they never choose the next state.

```mermaid
stateDiagram-v2
  [*] --> received
  received --> triage: trusted or approved
  received --> waiting: needs the owner
  waiting --> triage: owner approves
  triage --> rejected: out of scope
  triage --> blocked: needs information
  triage --> specify: accepted
  specify --> build: criteria and tests set
  build --> checking: PR published
  checking --> review: CI passed
  checking --> build: CI failed
  build --> blocked: coder is stuck
  review --> build: findings
  review --> qa: passed
  qa --> build: failed
  qa --> ready: passed
  ready --> merged: owner merges
  ready --> checking: new commit
  blocked --> triage: answered
  build --> escalated: limit reached
  merged --> [*]
  rejected --> [*]
  escalated --> [*]
```

This is the full design. The first slice uses a shorter path, and any item can be stopped by removing its label: see [mechanics/transitions.md](mechanics/transitions.md).

- **Two stores, one truth each.** The git host is the truth for issues, commits, pull requests and checks. A local SQLite database holds the state, attempts, runs and spend.
- **Rework is limited.** After 3 failed attempts (starting value) the item is escalated to the owner with its history. Review and QA failures share the count.
- **Results belong to a commit.** A new commit discards earlier review and QA results.
- **Safe to restart.** Each step is recorded before it starts and has a key, so a crash can't publish the same thing twice.
- **Waiting for a usage limit is not a state.** It pauses the queue and leaves items where they are ([capacity](../capacity/README.md)).
- **A repeated failure changes the question.** If a second attempt fails for the same reason as the first, the next run is asked whether the approach is wrong. It may block the item instead of trying again.
- **Blocked means ended.** The run stops and its container goes. A later run starts from the issue thread and the branch.
- **Tests first.** `specify` writes acceptance criteria, and tests where the repository allows. If the coder changes those tests, the review is told.

## Changes from the Forge post

- Twelve standing agents become short runs started when needed. Nothing idles, so there's no container to pause.
- The boss becomes code, plus a small triage run.
- Rework returns to `build`, not `design`. Wrong criteria are a reason to block.

## Acceptance criteria

1. WHEN a model's output asks for a transition the current state doesn't allow, the orchestrator SHALL ignore the request and record it.
2. WHEN the head commit changes after review or QA, the item SHALL return to `checking`.
3. WHEN the attempt limit is reached, the item SHALL be escalated and no further run started.
4. WHEN the orchestrator restarts mid-step, it SHALL finish or repeat that step without a duplicate comment, push or pull request.
5. WHEN the label is removed, or the issue or pull request is closed, any run for it SHALL end and nothing further SHALL be published.

## Depends on

[git-hosts](../git-hosts/README.md), [runner](../runner/README.md), [gates](../gates/README.md), [capacity](../capacity/README.md)

## Open questions

- Does the owner approve the criteria before `build`, always or only for larger changes? Not needed for the first slice, where the issue is the specification.

Decided in Round 3: plain TypeScript with a transition table, no library.

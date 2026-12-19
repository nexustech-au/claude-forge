# Workflow mechanics: transitions, data and recovery

## First slice

The owner's label is the triage, and the issue text is the specification. `triage`, `specify` and `qa` are added when their roles are built.

```mermaid
stateDiagram-v2
  [*] --> received: owner labels the issue
  received --> waiting: text edited after the label
  waiting --> received: labelled again
  received --> build
  build --> checking: pull request published
  build --> blocked: coder has a question
  blocked --> build: answered
  checking --> review: CI passed
  checking --> build: CI failed
  review --> build: findings
  review --> ready: passed
  ready --> checking: new commit
  ready --> build: conflicts with main
  ready --> merged: owner merges
  build --> escalated: limit reached
  merged --> [*]
```

From any state, removing the label, closing the issue or closing the pull request moves the item to `stopped`.

## Transition table

Events come from the git host, a finished run or a limit. A run's result is an event with fixed values; it never names a state. Any pair not listed is ignored and recorded.

| State | Event | Guard | Next | Counts as a failed attempt |
|---|---|---|---|---|
| received | picked up | text unchanged since the label | build | |
| received, build, blocked | issue text edited | | waiting | |
| waiting | labelled again | by someone with write access | received | |
| build | patch accepted | publisher's checks and verify pass | checking | |
| build | verify failed, or no valid result | attempts left | build | Yes |
| build | question | | blocked | |
| build | patch touches a refused path | | escalated | |
| blocked | answer | comment by someone with write access | build | |
| checking | CI passed | for the current commit | review | |
| checking | CI failed | attempts left | build | Yes |
| checking | conflicts with `main` | | build | |
| review | no valid result | attempts left | review | Yes |
| review | passed | for the current commit | ready | |
| review | findings | attempts left | build | Yes |
| ready | new commit | | checking | |
| ready | conflicts with `main` | | build | |
| ready | merged | | merged | |
| any | attempt or run limit reached | | escalated | |
| any | label removed, issue or pull request closed | not merged | stopped | |
| escalated, stopped | labelled again | | received, counts reset | |

A run that stops at a usage limit isn't an event. The run stays open and continues later.

## A person's own pull request

The Forge reviews it and never changes it: `checking`, `review`, then `ready` or `returned`. A new commit goes back to `checking` with a fresh allowance of attempts. Failed CI stays in `checking` and uses no review. The `forge-skip` label moves it to `stopped` and posts a neutral check on each commit.

## Data

One SQLite file, used only by the orchestrator.

| Table | Holds |
|---|---|
| `item` | Repository, issue, state, approved text hash, approver, label event id, branch, pull request, head commit, attempts, runs |
| `run` | Item, role, role version, model, effort, base commit, session id, container name, status, start and end, working time, usage, outcome |
| `action` | Outbox: item, run, kind, unique key, payload, status, link |
| `event` | Every event applied or ignored, with the state before and after |
| `pause` | Why the queue is paused and until when |

There is no cursor: each poll compares the git host's current state with the database, so an outage misses nothing.

A state change, its event and any actions it causes are written in one transaction.

## Crash recovery

On start, before polling:

1. **Runs marked open:** remove the container and start the step again as a new run. It doesn't count as a failed attempt. A run's files only leave its container at the end, so there is nothing to attach to.
2. **Actions not marked done:** look on the git host first, using the action's key, then do it if it's missing. Keys are the branch and commit for a push, the branch for a pull request, the commit and name for a check, and a hidden run id for a comment.
3. **Containers and work folders with no open run:** remove them.

## Rules found in Round 3

- **Edits between the label and the next poll.** The approved hash is taken at polling time, so an author could change the text in that minute. The orchestrator compares the issue's last edit time with the label's time. A later edit sends the item to `waiting`.
- **Someone else pushes to a `forge/*` branch.** Their commit is kept. The item goes back to `checking`, and the next coder run starts from it.
- **`main` moves on.** Nothing happens unless the pull request conflicts. Then the coder gets the merged files with conflict markers in them, and the publisher pushes the result as a merge commit. It never force-pushes.
- **The coder weakens the checks.** Verify runs commands from the base branch's Forge configuration, but those can call `package.json` scripts the coder can edit. If a change touches tests, test configuration or scripts, the reviewer is told and must accept it explicitly.

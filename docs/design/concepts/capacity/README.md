# Capacity

**Level:** 🔧 Plumbing · **Complexity:** 🟨 Moderate · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

Called `budgets` in Round 1. The Forge runs on a Claude subscription (D8), so the limit is usage windows, not dollars.

## Problem

A subscription has a five-hour and a weekly limit. Reaching one is normal: the work should wait and then carry on. A run that loops is different. It would use up a whole week and produce nothing.

## Design

**Reaching a limit pauses; it never fails an item.**

```mermaid
flowchart TD
  A[Run reaches a limit] --> B[Run ends, its session is kept]
  B --> C[Queue is paused until the reset time]
  C --> D[Run resumes in a new container]
```

- The reset time comes from the `rate_limit_event` that `claude -p` prints, as seen in [spike S2](../../source/spike-s2.md).
- The orchestrator resumes with `--resume <session id>`, passing the same options again.
- Claude Code can also wait in place. That isn't used: it would hold a container for hours inside a run that has a time limit.
- The whole queue pauses, because every run shares one subscription. The reset time is stored, so a restart doesn't lose it.
- A pause doesn't count as a failed attempt or against the run's time limit.
- **No quiet change of model.** If a model has its own limit, the run waits. It never falls back to a weaker one.

**No per-token billing, ever**

- `ANTHROPIC_API_KEY` is never set in a run, because `claude -p` always uses it when present. The orchestrator refuses to start if it finds one.
- Usage credits are turned off in the Claude account settings. Only the owner can do this. The same event reports whether extra usage is allowed, so the Forge pauses and tells the owner if it ever is.

**Stopping loops**

| Limit | Starting value |
|---|---|
| Runs at once | 1 |
| Turns per run | 60 |
| Working time per run | 45 minutes, not counting waits |
| Failed attempts per item | 3, then escalated |
| Runs per item, all roles | 12, then escalated |

One command stops everything.

## Acceptance criteria

1. WHEN a limit is reached, the item SHALL keep its state and attempts, and continue after the reset without the owner doing anything.
2. WHEN `ANTHROPIC_API_KEY` is present in the environment, the orchestrator SHALL refuse to start.
3. WHEN an item reaches its run or attempt limit, it SHALL be escalated.
4. WHEN the owner stops the system, all runs SHALL end and nothing further SHALL be published.

## Validation

[Spike S2](../../source/spike-s2.md) proved resuming in a new container. What `claude -p` prints and returns at an actual limit is still untested.

## Open questions

- The Forge shares the owner's subscription, so it can use up a window while the owner is working. Is a schedule wanted, such as overnight only? Default: no schedule.

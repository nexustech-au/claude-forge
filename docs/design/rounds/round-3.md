# Round 3: find conflicts

**Date:** 20 December 2026

## Input

Spikes [S1](../source/spike-s1.md) and [S2](../source/spike-s2.md), and a read of all concepts together. The flow from label to merge was traced by hand. The scenario planner was not run.

## Conflicts

| # | Conflict | Resolution |
|---|---|---|
| 1 | The runner kept one Claude config folder per item, so the reviewer could load the coder's session. Roles forbids that | One folder per run. A resumed run keeps its own |
| 2 | Gates promised the owner can merge with the Forge off. The S1 rulesets have no bypass on the checks | The owner turns off `forge-checks`, which GitHub records |
| 3 | The owner's own pull requests would be blocked by `forge/review` | Q9, answered: the Forge reviews them too, unless labelled `forge-skip` (D18) |
| 4 | Gates needs CI to pass, but the workflow had no state for CI | `checking` added before `review`, so failed CI costs no review |
| 5 | The owner must be able to stop an item from a phone, but nothing stopped one | `stopped`, by removing the label or closing the issue or pull request |
| 6 | Two ways to wait for a usage limit, one of them inside a run that has a time limit | One way: end, pause the queue, resume in a new container |
| 7 | The first slice has no support or QA role, but the workflow needed both | A shorter path for the first slice |
| 8 | An issue could be edited between the label and the next poll | Compare edit and label times |
| 9 | "Exactly one notification" can't be guaranteed through a crash | At least one; a repeat only after a crash |
| 10 | Keys were to go straight to the NAS. They were saved on the owner's computer | Moved to podman secrets at deployment, then deleted from the computer |

## Written

[Workflow mechanics](../concepts/workflow/mechanics/transitions.md): transition table, data and crash recovery.

## Churn

Workflow changed most, as expected when its mechanics were written. Runner and capacity got simpler. No concept was added or dropped.

# Lessons from the earlier Forge design

A private design from February 2026 came from the same thinking as the Forge post. It reached six design rounds and wasn't built. The owner agreed on 19 December 2026 that its ideas can be used here. This page records lessons, not its text.

## Kept

| Idea | Where |
|---|---|
| Only the orchestrator changes state; models return checked JSON | [workflow](../concepts/workflow/README.md) |
| The decision-making agent is called when needed, not always running | [workflow](../concepts/workflow/README.md) |
| Running out of subscription is a normal state | [capacity](../concepts/capacity/README.md) |
| Review in order of cost, stopping at the first failure | [roles](../concepts/roles/README.md) |
| A limit of three rework cycles | [capacity](../concepts/capacity/README.md) |

## Failures it predicted, and the answer here

| Predicted failure | Answer |
|---|---|
| State split between the git board, the database and a message queue | One database, and the git host for its own facts. No queue, no board |
| Replaying events creates duplicate work | Each action is recorded before it happens, and looked up before a retry |
| Agents write to workflow files or `.env` | Refused paths, checked by trusted code |
| A dozen long-lived tokens expire or need rotating by hand | Three GitHub Apps with one-hour tokens; few Gitea bots |
| Reviewers who see only the diff miss broken callers | The reviewer gets the whole repository |
| Three failed cycles on a wrong approach | The approach is questioned after the second |
| Quiet fallback to a weaker model | No fallback |
| Runs exhaust the server's memory | Limits on every container, one run at a time |
| One disk failure loses everything | Daily copy, tested restore |
| Non-blocking remarks pile up and are ignored | Findings block, or aren't posted |

**Not answered yet:** many small changes can each pass review while the codebase gets worse. One suggestion is a periodic review of everything the Forge has merged. It needs real merges first.

## Left behind

The message bus, a shared knowledge store, several sites, local models, Slack, and pools of accounts. That design grew from 12 concepts to about 20 without being built. This one stays small until a slice works.

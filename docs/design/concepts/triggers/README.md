# Triggers and trust

**Level:** 🛣️ Highway · **Complexity:** 🟧 Complex · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

The first repositories are public, so anyone can open an issue. Each one could spend money, and its text reaches a model that can write code.

## Design

**Polling first.** Every minute the orchestrator asks the git host what changed. A missed webhook has to be found this way anyway, so this part is needed either way, and it means no public endpoint. Webhooks can be added later as a hint to poll sooner.

**Who can start work**

| Source | Result |
|---|---|
| The owner applies the `forge` label | Starts |
| A collaborator with write access applies it | Starts |
| Anyone else opens an issue | Nothing runs. The owner sees it in the normal issue list |
| A comment that mentions the Forge, from someone without write access | Ignored |

- Read access is never enough.
- **Approval covers fixed text.** The orchestrator stores a hash of the title and body when the label is applied. If either changes, the item waits for approval again. An edit made after the label but before the next poll counts as a change.
- **Outside text is data.** It is passed to a run in a file marked as untrusted, never in a command line or as instructions. Later comments from people without write access are left out unless the owner includes them.
- This doesn't make prompt injection impossible. The design assumes it will sometimes work, and limits what a fooled run can reach ([runner](../runner/README.md)).

## Acceptance criteria

1. WHEN someone without write access opens or comments on an issue, the orchestrator SHALL NOT start a run.
2. WHEN an approved issue's title or body changes before `build`, the item SHALL return to `waiting`.
3. Issue text containing shell syntax SHALL reach the run unchanged and SHALL NOT be executed.
4. WHEN polling resumes after an outage, every labelled issue SHALL be picked up exactly once.

## Depends on

[git-hosts](../git-hosts/README.md), [workflow](../workflow/README.md)

## Open questions

- Should support triage run on outsiders' issues? It can only comment, but it costs money per issue. Lean: not at first.

# Forge design workspace (CDS)

The design for rebooting `claude-orchestra` as the Forge: AI agents that do the routine part of software delivery (triage, fix, review, test) on Nexus Technology's own repositories, with a person deciding what gets merged and released.

**Start with [STATUS.md](STATUS.md)**: coverage, decisions, open questions and next steps.

## The design in one paragraph

Ordinary code runs a state machine over issues and pull requests. At each step it may start one short-lived agent run in a container. The run gets a checkout and instructions, and returns a result. It never holds a git token. The whole system runs in containers on a NAS, on a Claude subscription, and waits when a usage limit is reached. Trusted code checks the result and publishes it under that role's own identity, so the history shows which role did what. Review and QA results are required checks, and a person merges.

## Sources

| Source | Use |
|---|---|
| The brief (not published) | The brief: one identity per role, least privilege, separate review and QA, an audit trail |
| [The Forge](https://daniel.bryar.com.au/posts/2026/03/the-forge/) (March 2026) | The vision: the delivery lifecycle as a state machine, roles, and the issue thread as the record |
| [The Economics of an AI Workshop](https://daniel.bryar.com.au/posts/2026/03/economics-of-an-ai-workshop/) (March 2026) | Matching model cost to the role |
| [`source/platform-facts.md`](source/platform-facts.md) | What GitHub, Gitea and Claude Code support, checked on 19 December 2026 |
| [`source/alternatives.md`](source/alternatives.md) | Why not just use `claude-code-action` |
| [`source/earlier-design.md`](source/earlier-design.md) | Lessons from the February 2026 design |
| [`source/existing-code.md`](source/existing-code.md) | What the 2025 code does, and what to keep |

From here on, the concepts are the source of truth. Where they differ from a source, STATUS.md records the decision.

## Layout

```
docs/design/
  README.md                  this file
  STATUS.md                  coverage, decisions, questions
  CONVENTIONS.md             terms and writing rules
  concepts/<name>/README.md  problem, design, acceptance criteria, open questions
  concepts/<name>/mechanics/ detail, for the Critical concepts
  rounds/                    what each round changed
  source/                    findings the design rests on
```

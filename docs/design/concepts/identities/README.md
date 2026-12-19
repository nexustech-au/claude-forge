# Identities

**Level:** 🛣️ Highway · **Complexity:** 🟥 Critical · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

Automated work currently appears under the owner's account. Nobody can tell which changes a person made, and an agent holds everything that person can do.

## Design

One identity per role on each git host: a GitHub App per role, and a Gitea bot account per role. Every published action uses the matching one.

```mermaid
flowchart LR
  R["Run, no git token"] -->|result| O[Orchestrator]
  O --> P[Publisher]
  P -->|role and repository| B[Token broker]
  B -->|short-lived token| P
  P -->|as the role| G["GitHub or Gitea"]
  K[("App keys, bot tokens")] --> B
```

**Runs never receive a git token.** The brief proposed giving each runner its own. A run executes code from the repository, including code another run just wrote, so anything in its container can be taken. With publishing in trusted code, a fooled reviewer can produce a wrong review but can't push, merge or post as someone else.

| Role | GitHub App permissions | Why |
|---|---|---|
| Coder | Contents: write, Pull requests: write, Issues: write | Push `forge/*` branches, open pull requests, comment on issues until support exists |
| Reviewer | Pull requests: write, Checks: write, Contents: read | Post findings and the review check |
| QA | Checks: write, Contents: read | Post the QA check |
| Support | Issues: write | Triage comments, questions, labels |

- No App gets administration, organisation, secrets or **workflows** permission.
- App keys are podman secrets, readable only by the orchestrator container. Each token is narrowed to one repository and the permissions needed, and is discarded after use.
- Gitea tokens are long-lived and can't be limited to a repository. Each bot is added only to repositories in scope, and tokens are rotated on a schedule.
- The owner registers each App, because GitHub requires a person to confirm it.
- A commit names the role as its author and carries the run id and the person who approved the work.

Details: [mechanics/publishing.md](mechanics/publishing.md).

## Acceptance criteria

1. Each role's action SHALL appear under that role's identity, never the owner's.
2. A process inside a run's container SHALL NOT be able to find any git host credential.
3. WHEN the reviewer's or QA's token is used to push or merge, the git host SHALL refuse.
4. Revoking one role SHALL leave the others working.

## Validation

Spike S1 confirmed criterion 3, separate attribution and checks tied to an App ([results](../../source/spike-s1.md)). It also confirmed criterion 4 for a revoked token.

## Open questions

None. Support gets its own App when that role is built.

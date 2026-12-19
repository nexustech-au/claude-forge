# Conventions

## Terms

| Term | Meaning |
|---|---|
| **Forge** | This system. Never used for GitHub or Gitea |
| **git host** | GitHub or Gitea |
| **orchestrator** | The trusted process: state machine, token broker and publisher. Ordinary code, no model |
| **role** | Coder, reviewer, QA, support. A configuration, not a standing agent |
| **run** | One execution of one role on one work item, in its own container |
| **work item** | An issue being worked on, and its pull request once there is one |
| **publisher** | The part of the orchestrator that writes to a git host |
| **owner** | The person who approves and merges |

## Rules

- Concept directories are lowercase-with-hyphens. Each has one `README.md`; add `mechanics/` when a Complex or Critical concept needs it.
- Diagrams are Mermaid. Folder trees and short chains can be text.
- Roles have plain names. Display names are labels for software and never imply a human employee.
- **This repository is public.** No host addresses, private repository contents, personal details, App private keys or tokens. Material from a private project needs its owners' agreement and an entry in STATUS.md first.
- A fact about an outside platform needs a link or a spike. Mark untested behaviour as untested.

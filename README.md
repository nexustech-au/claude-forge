# The Forge

A small, self-hosted engine room for AI coding help, built for one developer. Label a GitHub issue, and Claude writes the change, a second Claude reviews it, and you decide whether to merge it.

[Nexus Technology](https://github.com/nexustech-au) uses it on its own repositories. To run your own, [start here](forge/README.md).

```mermaid
flowchart LR
  I[Labelled issue] --> C[Coder writes the change]
  C --> V[Checks run with no network]
  V --> P[Pull request and CI]
  P --> R{Reviewer}
  R -->|problems| C
  R -->|passed| M[You merge]
```

## How it works

- **Ordinary code runs the process.** Claude writes and reviews, but can't skip a step.
- **Each role has its own GitHub App,** so the history shows which one did what. Reviewer can't push, and only an admin can merge.
- **Each run gets a locked-down container.** It has no GitHub token, and while Claude is working it can reach only the Claude API. Trusted code checks the result before publishing it.
- **It runs on a Claude subscription,** using `claude -p`, and won't start if an API key is set. At a usage limit it waits for the reset, then carries on.
- **It reviews your own pull requests too,** unless you tell it not to.

## See it work

| Request | Result |
|---|---|
| [Accept a BSB written with spaces around the hyphen](https://github.com/nexustech-au/utilities/issues/7) | [The pull request](https://github.com/nexustech-au/utilities/pull/8). Reviewer found that the first version was very slow on long input, and Coder fixed it |

## Kept simple on purpose

- One developer, one Claude subscription, one host.
- One run at a time, across all its repositories. Other work waits its turn.
- GitHub and Claude only. No dashboard: you work from issues, pull requests and alerts.

## Find your way around

| | |
|---|---|
| [`forge/`](forge/README.md) | The code, and how to run it and add a repository |
| [`docs/design/`](docs/design/README.md) | The design, its decisions, and the tests behind them |
| [`apps/`](apps) | The GitHub Apps' permissions, registered with [`scripts/register-apps.ts`](scripts/register-apps.ts) |

## Before the Forge

This repository began in 2025 as Claude Agent Orchestra, a webhook server that started Claude Code in tmux. [That code](https://github.com/nexustech-au/claude-orchestra/tree/3c57715647bd19f4944d58cc9c10b6cc9f6bdc14) is still in the history. **Don't deploy it:** text in a GitHub issue can run commands on the server ([details](docs/design/source/existing-code.md)).

If you only want to mention `@claude` on an issue, use [claude-code-action](https://github.com/anthropics/claude-code-action).

## Licence

[Apache 2.0](LICENSE)

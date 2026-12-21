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
- **It can release them.** Label a pull request `forge-release`, and the Forge checks it's ready, picks the version, writes the notes and asks you. Merging it starts your publish workflow.

## See it work

| Request | Result |
|---|---|
| [Accept a BSB written with spaces around the hyphen](https://github.com/nexustech-au/utilities/issues/7) | [The pull request](https://github.com/nexustech-au/utilities/pull/8). Reviewer found that the first version was very slow on long input, and Coder fixed it |

## Kept simple on purpose

- One developer, one Claude subscription, one host.
- One run at a time, across all its repositories. Other work waits its turn.
- GitHub and Claude only. No dashboard: you work from issues, pull requests and alerts.

## What you need

- **A GitHub organisation.** Personal accounts aren't supported. If you work alone, [create a free organisation](https://docs.github.com/en/organizations/collaborating-with-groups-in-organizations/creating-a-new-organization-from-scratch) and publish your projects under it.
- **Public repositories,** or a paid GitHub plan for private ones. The rules that stop unreviewed merges need it.
- **A Claude subscription,** and a Linux host that runs containers.

## Find your way around

| | |
|---|---|
| [`forge/`](forge/README.md) | The code, and how to run it and add a repository |
| [`docs/design/`](docs/design/README.md) | The design, its decisions, and the tests behind them |
| [`apps/`](apps) | The GitHub Apps' permissions, registered with [`scripts/register-apps.ts`](scripts/register-apps.ts) |
| [`scripts/setup-repo.ts`](scripts/setup-repo.ts) | Adds the branch rules and labels to a repository |

## Licence

[Apache 2.0](LICENSE)

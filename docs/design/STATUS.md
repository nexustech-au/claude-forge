# Forge design status

**Current round:** 3 (find conflicts), complete.
**Updated:** 20 December 2026

The first slice is built in [`forge/`](../../forge/README.md) and runs on the NAS, for `forge-sandbox` and `utilities`. The three GitHub Apps are registered, and both rulesets are active on both repositories. The NAS has a `forge` user for the runner. No Gitea setting has been changed.

## Coverage

| Concept | Level | Complexity | Status | Design | Notes |
|---|---|---|---|---|---|
| [workflow](concepts/workflow/README.md) | 🛣️ | 🟧 | 🟠 Evolving | 🟡 Partial | Transition table, data and recovery written |
| [triggers](concepts/triggers/README.md) | 🛣️ | 🟧 | 🟠 Evolving | 🟡 Partial | Polling first; write access needed to start work |
| [identities](concepts/identities/README.md) | 🛣️ | 🟥 | 🟠 Evolving | 🟡 Partial | Broker and publisher mechanics written. S1 passed |
| [git-hosts](concepts/git-hosts/README.md) | 🔧 | 🟨 | 🟠 Evolving | 🟡 Partial | GitHub first, designed for Gitea too |
| [runner](concepts/runner/README.md) | 🔧 | 🟥 | 🟠 Evolving | 🟡 Partial | Three phases on the NAS. S2 mostly passed |
| [roles](concepts/roles/README.md) | 🏘️ | 🟨 | 🟠 Evolving | 🟡 Partial | Claude only on public repositories |
| [gates](concepts/gates/README.md) | 🛣️ | 🟧 | 🟠 Evolving | 🟡 Partial | Required checks; the owner merges. S1 passed |
| [capacity](concepts/capacity/README.md) | 🔧 | 🟨 | 🟠 Evolving | 🟡 Partial | Was `budgets`. Wait for the reset, then continue |
| [run-records](concepts/run-records/README.md) | 🔧 | 🟨 | 🟠 Evolving | 🟡 Partial | Linked to the git host by run id |
| [human-interaction](concepts/human-interaction/README.md) | 🏘️ | 🟦 | 🟠 Evolving | 🟡 Partial | The issue thread and ntfy |
| [releases](concepts/releases/README.md) | 🏘️ | 🟨 | 🟠 Evolving | 🟡 Partial | Label, release round, proposal, merge, publish workflow (D20) |
| [dashboard](concepts/dashboard/README.md) | 🏗️ | 🟨 | 🔴 Exploring | 🔴 Concept | Out of scope (D19) |

**Level:** 🛣️ Highway, 🔧 Plumbing, 🏘️ Neighborhood, 🏗️ Building.
**Complexity:** 🟦 Simple, 🟨 Moderate, 🟧 Complex, 🟥 Critical.
**Status:** 🔴 Exploring, 🟠 Evolving, 🟡 Stable, 🟢 Converged, ⚠️ Conflicting.

## Decisions

| # | Decision | Reason | By |
|---|---|---|---|
| D1 | Code runs the workflow; models work inside a step | A fooled model can't skip a gate | Proposed |
| D2 | Runs never hold a git token; trusted code publishes for them | Anything in a run's container can be taken | Proposed |
| D3 | Review and QA are required checks, not approvals | S1: a check can be tied to one App, and the reviewer App's approval did not count | Proposed |
| D4 | Roles are short runs, not standing agents | Nothing idles, and each starts clean | Proposed |
| D5 | Poll first, add webhooks later if needed | Recovery needs polling anyway; no public endpoint | Proposed |
| D6 | GitHub and Gitea both in scope, GitHub first | Private repositories are on Gitea | Proposed |
| D7 | The owner merges and releases | The brief's release gate | Proposed |
| D8 | `claude -p` on the subscription, never per-token billing | Cost control. Anthropic's docs don't clearly cover unattended company use | Owner |
| D9 | At a usage limit, wait and continue | Running out is expected | Owner |
| D10 | Runs on the NAS, in containers | The owner's host | Owner |
| D11 | Ideas from the earlier private design can be used | Same conversation | Owner |
| D12 | OpenAI models only on private repositories | OpenAI's guidance on ChatGPT logins, and D8 rules out an API key | Proposed |
| D13 | This repository becomes the Forge (mk2); plain `@claude` help is left to `claude-code-action` | [alternatives.md](source/alternatives.md) | Owner |
| D14 | The Forge has its own board and reuses parts of claude-dash, which stays as it is | It was built for local sessions | Owner |
| D15 | At a usage limit, a run ends and later resumes in a new container; no waiting in place | One mechanism, tested in S2 | Proposed |
| D16 | Two rulesets: checks nobody can bypass, and merging only admins can do | Tested in S1 | Proposed |
| D17 | The first slice goes label, build, CI, review, merge | Support and QA come later | Proposed |
| D18 | The Forge reviews pull requests from people with write access, unless labelled `forge-skip` | Answer to Q9 | Owner |
| D19 | Scope is a simple, deployable tool for one developer. QA and support roles, Gitea, a dashboard, parallel runs and several accounts are out. Replaces D6 and D14 | It should stay easy to run | Owner |
| D20 | The QA role becomes a release role, with one strict process. The `forge-release` label starts a round once CI and the review pass: a light model checks the release is ready, picks each package's level from its history and writes the notes. Code bumps the versions and posts the proposal; merging is the approval. Only one layout, tag form and publish workflow are supported | The owner's request: "keep the release process strict" | Owner |

## Questions for the owner

None open.

## Spikes

| # | Proves | State |
|---|---|---|
| S1 | Attribution per App, checks tied to an App, whether App approvals count, whether merging can be limited to the owner | Passed, see [results](source/spike-s1.md) |
| S2 | Phase isolation and network limits on the NAS, behaviour at a usage limit, resuming in a new container | Isolation run, see [results](source/spike-s2.md). The first slice added a size limit on the work folder and runs the orchestrator in a container. Left: reaching a real usage limit |
| S3 | The same identities on Gitea: bot accounts, merge allowlist | Not needed (D19) |

## First slice

`nexustech-au/utilities`, one run at a time: the owner labels an issue, the coder opens a pull request under its own identity, the reviewer posts a required check, and the owner merges.

It suits the joining checklist: public, its pull request CI has read-only permissions and names no secrets, and publishing to npm is a separate workflow started by a release. Both rulesets protect `main`, and its tests pass without a network ([S2](source/spike-s2.md)).

Nothing larger is planned (D19). The concepts still describe the wider design, including parts that won't be built here.

## Next

The first slice took [a sandbox issue](https://github.com/nexustech-au/forge-sandbox/issues/3) from label to [a reviewed pull request](https://github.com/nexustech-au/forge-sandbox/pull/4) on 20 December 2026, in about three minutes. It also reviews people's own pull requests (D18) and sends alerts through ntfy. It now works on `utilities` too: [the first issue](https://github.com/nexustech-au/utilities/issues/7) became [a pull request](https://github.com/nexustech-au/utilities/pull/8), and the reviewer sent it back for a slow regular expression.

It was built earlier than CDS allows: no concept has converged, and the scenario and simulation gates haven't run. The owner asked to go ahead, and the riskiest parts had been tested. Both gates were meant to run before QA, support or Gitea were added, which D19 rules out.

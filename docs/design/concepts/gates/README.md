# Gates

**Level:** 🛣️ Highway · **Complexity:** 🟧 Complex · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

Separate identities restrict nothing unless the repository enforces the rules. On 19 December 2026 most of the organisation's public repositories, this one included, had no protection on `main`.

## Design

The git host enforces the gates, so a bug in the Forge can't get past them.

| Gate | How it's enforced on `main` |
|---|---|
| Changes go through a pull request | Direct pushes blocked |
| CI passes | Required checks |
| Review passed | Required check `forge/review`, accepted only from the reviewer App |
| QA passed | Required check `forge/qa`, accepted only from the QA App |
| A person agreed | The owner merges. No role merges |

- **Checks, not approvals.** The reviewer App's approval did not count in [spike S1](../../source/spike-s1.md). A check tied to one App did, and it belongs to one commit.
- **Pull requests the Forge didn't write** need these checks too. One by someone with write access is reviewed automatically. The `forge-skip` label makes the reviewer App post `forge/review` as neutral instead, saying the Forge didn't review it. A neutral check satisfies a required one ([test](https://github.com/nexustech-au/forge-sandbox/pull/2)). One from an outsider, a fork or a bot isn't reviewed yet, and needs the `forge-skip` label to get through.
- **If the Forge is off**, the owner turns off the `forge-checks` ruleset. GitHub keeps a history of that.
- **Release is separate.** A QA pass allows a merge and nothing more. Where merging deploys automatically, merging is the release approval, and the pull request says so.
- **CI secrets.** The coder's pull requests come from branches in the same repository, so their tests run in CI with whatever secrets that job can see. A repository joins only when its pull request jobs have none.

## Joining checklist

A repository is added by configuration, and the orchestrator checks: protection as above, no secrets in pull request jobs, a test command that works from a clean checkout, and the Apps installed on it.

## Acceptance criteria

1. WHEN either Forge check is missing, failed or for an older commit, merging SHALL be blocked by the git host.
2. A `forge/review` check posted by any other identity SHALL NOT satisfy the gate (GitHub).
3. No role's identity SHALL be able to merge to `main`.
4. The owner SHALL be able to merge with the Forge switched off, and the bypass SHALL be visible.

## Validation

[Spike S1](../../source/spike-s1.md) passed criteria 2 and 3, and has the two rulesets to use. A neutral check satisfies a required one ([test](https://github.com/nexustech-au/forge-sandbox/pull/2)).

## Open questions

None.

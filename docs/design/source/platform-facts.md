# Platform facts

Checked against documentation on 19 December 2026. Nothing here has been tested live. "Not documented" means it wasn't found in the pages read.

## GitHub

| Fact | Effect on the design |
|---|---|
| Whether an App's approving review counts as a required approval is not documented, and [community reports conflict](https://github.com/orgs/community/discussions/181487) | Don't rely on it. It did not count in [spike S1](spike-s1.md) |
| A required check can be tied to one App, in [branch protection](https://docs.github.com/en/rest/branches/branch-protection) (`app_id`) and [rulesets](https://docs.github.com/en/rest/repos/rules) (`integration_id`) | Review and QA are gated by checks |
| [Merging needs Contents: write; reviewing needs Pull requests: write](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps) | Reviewer and QA can't merge |
| [Installation tokens last 1 hour and can be narrowed by repository and permission](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) | One narrowed token per publish |
| [Events made with an installation token trigger workflows](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) | The coder's pull requests run CI, so CI must not expose secrets to them |
| On the Free plan, [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) and [branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) cover public repositories only | Private GitHub repositories are out of scope on this plan |
| [Commits made through the API as an App are signed](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification). No automatic signing was found for `git push` | Open question in git-hosts |

## Gitea

| Fact | Effect on the design |
|---|---|
| No equivalent to GitHub Apps was found. [Version 28 added token-only bot accounts](https://github.com/go-gitea/gitea/pull/38966) | One bot account per role |
| [Tokens are scoped by area, not by repository](https://github.com/go-gitea/gitea/issues/28649) | Add each bot only to the repositories it needs |
| [Protected branches](https://docs.gitea.com/usage/access-control/protected-branches) have push, merge and approval allowlists, and required checks matched by name | The merge allowlist holds only the owner |
| Tying a check to one poster is not documented | Acceptable only because no run holds a token |
| [Webhooks are signed with HMAC-SHA256; with no secret set, the header is sent empty](https://docs.gitea.com/usage/repository/webhooks) | Reject empty signatures |

## Claude Code

| Fact | Effect on the design |
|---|---|
| [`claude setup-token` makes a one-year subscription token for CI and scripts](https://code.claude.com/docs/en/authentication) | How runs sign in |
| [Subscription limits assume "ordinary, individual usage"; products and services built on the Agent SDK should use API keys](https://code.claude.com/docs/en/legal-and-compliance) | The docs don't say whether a company's own unattended runs are covered. The owner chose the subscription knowing this (D8) |
| [`ANTHROPIC_API_KEY` is always used by `claude -p` when present](https://code.claude.com/docs/en/authentication) | Never set |
| [`CLAUDE_CODE_RETRY_WATCHDOG` keeps a run waiting for a usage limit](https://code.claude.com/docs/en/env-vars), with a [maximum wait](https://code.claude.com/docs/en/errors) | Not used: runs end and resume instead (D15) |
| [`--resume` works for `claude -p` sessions if the config directory is kept](https://code.claude.com/docs/en/sessions) | Long waits resume in a new container |
| A proxy that adds a subscription token is not documented | The token is in the agent container |
| [`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` removes credentials from commands Claude starts](https://code.claude.com/docs/en/env-vars) | Left off: it fails in a locked-down container ([spike S2](spike-s2.md)) |
| ["Bash sandboxing isn't a security boundary"](https://code.claude.com/docs/en/sandboxing) | Every run gets containers |
| [A container doesn't stop a malicious project taking credentials inside it](https://code.claude.com/docs/en/devcontainer) | Separate phases |
| [JSON output](https://code.claude.com/docs/en/headless) gives the session id, usage and structured output. API failures can still say `success`, so check `is_error` | The run result contract |

## OpenAI Codex

| Fact | Effect on the design |
|---|---|
| [A ChatGPT login shouldn't be used for automation on public or open-source repositories](https://learn.chatgpt.com/docs/auth/ci-cd-auth) | OpenAI models only on private repositories (D12) |
| [Models are `gpt-6.3-astra` and `gpt-6.2-sol`](https://learn.chatgpt.com/docs/models) | Recorded for later |

## Existing products that overlap

| Product | Fit |
|---|---|
| [claude-code-action](https://code.claude.com/docs/en/github-actions) | The strongest alternative. See [alternatives.md](alternatives.md) |
| [Managed Code Review](https://code.claude.com/docs/en/code-review) | Team and Enterprise only, posts as Anthropic's App, no choice of model |
| [Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web) and [scheduled tasks](https://code.claude.com/docs/en/routines) | Act under a person's account, which is what the brief wants to end |
| [Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) | Beta, API key. Git identity and Gitea support not documented |

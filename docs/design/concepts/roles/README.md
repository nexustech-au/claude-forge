# Roles

**Level:** 🏘️ Neighborhood · **Complexity:** 🟨 Moderate · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

Each role needs its own instructions, model, effort and tools. The brief gives examples, but some of the model names couldn't be matched to a provider.

## Design

A role is a versioned file: instructions, model, effort, allowed tools, result schema and limits. Changing one is a reviewed change.

| Role | States | Starting model and effort | Writes code |
|---|---|---|---|
| Support | `triage` | Sonnet, medium | No |
| Coder | `specify`, `build` | Opus, medium | Yes |
| Reviewer | `review` | Fable, high | No |
| QA | `qa` | Sonnet, medium | No |

- These are starting values to measure, not conclusions. Full model ids are pinned in configuration.
- **Coder and reviewer use different models**, as the brief asks. That may catch more mistakes, but it isn't independence. Tests and the owner still matter.
- **The reviewer starts fresh.** It gets the criteria and the diff, not the coder's explanation.
- **QA runs the tests; the model interprets them.** The exit code decides pass or fail, and the model can't turn a failure into a pass.
- **Cheap checks first:** build, lint, tests, then model review. A failure stops there.
- **Short instructions of its own.** The public repository ships a small role file for each role. A deployment can also load private plugins from a local folder. The `project-management` plugin is used that way and not copied, because it has no licence and belongs to its author.
- **The reviewer can read the whole repository**, not only the diff, so it can follow callers of changed code.
- **Reviews end in a decision.** Each finding is either blocking or not posted. A list of optional remarks gets ignored.

Design and release stay with the owner for now. The brief separates release from QA, and nothing here can deploy.

## Other providers

The brief's "Astra" and "Sol" are OpenAI models, documented on 19 December 2026 as `gpt-6.3-astra` and `gpt-6.2-sol`, and run with `codex exec`. [OpenAI says not to use a ChatGPT login for automation on public or open-source repositories](https://learn.chatgpt.com/docs/auth/ci-cd-auth), and an API key is billed per token. So on public repositories every role uses Claude. OpenAI models can be added for private repositories on Gitea.

## Acceptance criteria

1. Every run SHALL record the role file version, the full model id and the effort it used.
2. WHEN the tests fail, the QA result SHALL be a failure whatever the model says.
3. The reviewer's input SHALL NOT include the coder's conversation, and no run SHALL start with another run's Claude config folder.

## Open questions

- Are local models worth it for triage? Lean: later, once real costs are known.

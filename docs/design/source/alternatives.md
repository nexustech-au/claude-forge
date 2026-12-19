# Should the Forge exist?

The strongest alternative is Anthropic's [claude-code-action](https://github.com/anthropics/claude-code-action) in GitHub Actions, with one GitHub App per role. Compared on 19 December 2026 from documentation; neither was run.

## The case for the action

- No server to run, patch or secure. Each job gets a new virtual machine, and minutes are free for public repositories.
- It answers `@claude`, checks for write access, accepts a custom App token and a subscription token, and is maintained by Anthropic.
- Split into two jobs, one to run the agent and one to publish, it can also keep git tokens away from the agent.
- It replaces everything the 2025 code did.

## The case for the Forge

| Need | Action | Forge |
|---|---|---|
| Wait days for a weekly limit, then continue | A hosted job ends after [6 hours](https://docs.github.com/en/actions/reference/limits); needs a scheme to restart it | Built in |
| One queue across repositories sharing one subscription | Each repository runs on its own | Built in |
| Private repositories on Gitea | Not supported | Second adapter |
| Runs on the NAS | [GitHub advises against self-hosted runners for public repositories](https://docs.github.com/en/actions/reference/security/secure-use) | Yes |
| Where the subscription token is | A secret in every repository | One place |
| Attempt limits and a full record per item | Spread over labels, comments and expiring logs | One database |

## Result

- **For "mention `@claude` and get help", use the action.** This repository stops offering that, and its README should say so.
- **For the Forge, build it**, because the owner's requirements (one subscription shared by everything, waiting for limits, Gitea, the NAS) are what the action lacks.
- **What would change this:** dropping Gitea and accepting per-token billing. The action with three Apps would then be enough.

## What stays shareable

The repository's purpose was to share the idea and how to use it. It becomes the Forge itself: one container image, role files, App manifests and this design. Anyone can run it with their own subscription and Apps. Nexus Technology's own settings live outside the repository.

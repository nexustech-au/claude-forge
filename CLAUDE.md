# CLAUDE.md

The Forge turns labelled GitHub issues into reviewed pull requests. Start with `README.md`, then `forge/README.md` to run it and `docs/design/STATUS.md` for decisions.

## Layout

- `forge/src/`: `machine.ts` (every state change), `db.ts` (SQLite), `orchestrator.ts` (the process), `release.ts` (versions and tags), `git.ts` (checks and publishes patches), `github.ts`, `runner.ts` (podman), `roles.ts`
- `forge/image/`: the container each run uses, and its network proxy
- `forge/roles/`: the instructions Coder, Reviewer and Release get
- `forge/test/`: tests with real git repositories and stand-ins for GitHub, podman and Claude
- `docs/design/`: the design; read `CONVENTIONS.md` there before editing it

## Commands

Run these in `forge/`: `bun install`, `bun run check`, `bun test`.

## Rules

- This repository is public. Keep out host addresses, private repositories' contents, personal details and secrets.
- Code decides every state change. A model's output is only ever data to check.
- A run never gets a git token. Only the orchestrator publishes.
- Never use `ANTHROPIC_API_KEY` or per-token billing.
- Never force-push. Publish through the action queue in `db.ts`, so a crash can't repeat an action.
- When behaviour changes, update the tests and the matching design page in the same pull request. Base pull requests on `main`.

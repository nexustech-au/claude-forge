# The 2025 code

About 1,050 lines of TypeScript on Bun and Hono, last changed in October 2025. A GitHub webhook containing `@claude` creates a workspace, starts Claude Code in tmux, and posts a comment. Read on 19 December 2026; not run, and its tests were not run. It has since been removed; the paths below are in [its last version](https://github.com/nexustech-au/claude-orchestra/tree/3c57715647bd19f4944d58cc9c10b6cc9f6bdc14).

## Don't deploy it

| Problem | Where |
|---|---|
| Issue text is written into a bash script. Only double quotes are escaped on the launch line, and nothing is escaped on the log line, so `$(...)` or backticks in an issue run on the host | `src/services/workspace.ts`, `createLaunchScript` |
| Anyone with any access to the repository, including read, counts as trusted | `src/services/github.ts`, `checkUserPermission` |
| Approving a request re-reads the issue body, so it can change between being read and being approved | `src/routes/webhook.ts`, `handleApprovalCommand` |
| The model API key is written into the launch script, and the agent shares the host's `gh` login and filesystem | `src/services/workspace.ts` |
| Workspaces and sessions are named by type and number without the repository, so issue 42 in two repositories collides | `src/services/claude.ts` |
| The `pull_requests` event in the documentation doesn't exist; the code handles `pull_request` | `CLAUDE.md` |

## Keep

- The idea that a trusted person must approve a request from an outsider.
- Signature checking, and the webhook tests as a starting point, if webhooks are added ([triggers](../concepts/triggers/README.md)).
- Bun and TypeScript with validated configuration.

## Retire

tmux as the process manager, the generated launch script, the nginx, certbot and systemd deployment scripts, the shared token, and the README's claims ("production ready", "fully tested").

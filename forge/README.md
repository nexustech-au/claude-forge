# The Forge

Turns a labelled GitHub issue into a reviewed pull request. You approve the work with a label, and you merge it. Design: [docs/design](../docs/design/README.md).

1. Someone with write access adds the `forge` label to an issue.
2. The coder writes the change in a locked-down container. The repository's checks run again with no network, then a pull request opens.
3. When CI passes, the reviewer reads the change and posts the `forge/review` check. Problems go back to the coder, up to three times.
4. You merge. GitHub lets only an admin do that.

**To stop an item,** remove the label, or close the issue or the pull request. **To answer a question,** reply on the issue. **To retry,** remove the label and add it again.

## Run it

It needs a Linux host with rootless podman 4.9 and a user of its own, without `sudo` and with lingering on.

1. Register the Apps with `bun scripts/register-apps.ts <org>`, and install them on the repositories.
2. As the Forge's user on the host, store three podman secrets: `forge-coder-key` and `forge-reviewer-key` (the Apps' private keys), and `claude-oauth` (from `claude setup-token`).
3. Run `deploy/deploy.sh user@host`. The first run copies `deploy/config.example.json` to `~/.config/forge/config.json` on the host. Edit it there for your own Apps and repositories, and deploy again.

Never set `ANTHROPIC_API_KEY`: the Forge refuses to start, because runs would then be billed per token.

| On the host | |
|---|---|
| `podman exec forge bun src/main.ts status` | What it's doing |
| `podman exec forge bun src/main.ts stop` | End any run within a minute and publish nothing more |
| `podman exec forge bun src/main.ts start` | Carry on, and clear any pause |
| `journalctl --user -u forge -f` | The log |

## Add a repository

The Forge won't work on a repository until its base branch has both rulesets from [the test results](../docs/design/source/spike-s1.md). It can't check the next part, so you must: **pull request jobs in CI must have no secrets**, because the coder's code runs there.

Then add it to `repos`: `name`, `base`, `verify` (commands that pass with no network), `ci` (check names), and `prepare` if it has dependencies, such as `bun install --frozen-lockfile --ignore-scripts`.

## Not built yet

- Reviewing pull requests the Forge didn't write, and the `forge-skip` label. Until then, a repository that requires `forge/review` blocks everyone else's pull requests.
- QA and support roles, Gitea, the dashboard.
- Deleting old transcripts, and a daily copy of the database.

## Develop

`bun install`, `bun run check`, `bun test`. The tests use real git repositories, with stand-ins for GitHub, podman and Claude.

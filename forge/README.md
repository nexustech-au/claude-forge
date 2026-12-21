# The Forge

Turns a labelled GitHub issue into a reviewed pull request. You approve the work with a label, and you merge it. Design: [docs/design](../docs/design/README.md).

1. Someone with write access adds the `forge` label to an issue. The Forge checks about once a minute, and comments on the issue when it picks it up.
2. The coder writes the change in a locked-down container. The repository's checks run again with no network, then a pull request opens.
3. When CI passes, the reviewer reads the change and posts the `forge/review` check. Problems go back to the coder, up to three times.
4. You merge. GitHub lets only an admin do that.

**Your own pull requests** are reviewed too, once CI passes, if you have write access and the branch is in the same repository. The Forge never changes them. Push a commit to get another review, or add the `forge-skip` label to let it through without one. Pull requests from forks and bots need that label.

**To stop an item,** remove the label, or close the issue or the pull request. **To answer a question,** reply on the issue. **To retry,** remove the label and add it again.

## Run it

It needs a GitHub organisation (not a personal account), and a Linux host with rootless podman 4.9 and a user of its own, without `sudo` and with lingering on.

1. Register the Apps with `bun scripts/register-apps.ts <org>`, and install them on the repositories. It prints the `id`, `botId` and `slug` of each, for step 3.
2. As the Forge's user on the host, store four podman secrets: `forge-coder-key` and `forge-reviewer-key` (the Apps' private keys), `claude-oauth` (from `claude setup-token`), and `forge-ntfy` (an ntfy token that can only write to the Forge's topic).
3. Run `deploy/deploy.sh user@host`. The first run only puts an example at `~/.config/forge/config.json` on the host. Fill in your own Apps, repositories and ntfy address there, then run it again to start the Forge.

Never set `ANTHROPIC_API_KEY`: the Forge refuses to start, because runs would then be billed per token.

| On the host | |
|---|---|
| `podman exec forge bun src/main.ts status` | What it's doing |
| `podman exec forge bun src/main.ts stop` | End any run within a minute and publish nothing more |
| `podman exec forge bun src/main.ts start` | Carry on, and clear any pause |
| `journalctl --user -u forge -f` | The log |

## Add a repository

The Forge won't work on a repository until its default branch is protected. From the top of this repository, logged in to `gh` as an admin of the one you're adding:

```
bun scripts/setup-repo.ts your-org/your-repo --ci test          # shows what it would do
bun scripts/setup-repo.ts your-org/your-repo --ci test --apply  # does it
```

`--ci` is the name of a check that must pass before merging; repeat it for more. The script adds the `forge` and `forge-skip` labels and two rulesets:

| Ruleset | What it does | Who can bypass it |
|---|---|---|
| `forge-checks` | Requires a pull request, your CI checks and the reviewer's check. No force pushes | Nobody. If the Forge is down, turn this ruleset off to merge |
| `forge-owner-merges` | Stops the Apps merging | Admins, by ticking the bypass box on the pull request |

Neither the script nor the Forge can check the next part, so you must: **pull request jobs in CI must have no secrets**, because the coder's code runs there.

Then install both Apps on it. Add it to the `repos` list in `~/.config/forge/config.json` on the host, and restart the Forge with `systemctl --user restart forge`. Each entry has: `name`, `base`, `verify` (commands that pass with no network), `ci` (check names), and `prepare` if it has dependencies, such as `bun install --frozen-lockfile --ignore-scripts`.

## Releases

Optional. With a release App and a `release` entry for a repository, a pull request labelled `forge-release:patch`, `forge-release:minor` or `forge-release:major` is released when you merge it:

1. The Forge adds a commit to the pull request that bumps the version of each package it changes, and a `forge/release` check saying what will be released.
2. After you merge, Claude writes the notes, and the Forge creates a GitHub release for each package on the merge commit.
3. Your publish workflow runs as usual. The Forge reports how it went on the pull request.

To turn it on:

1. Register the release App with `scripts/register-apps.ts`, install it on the repository, and store its key as the podman secret `forge-release-key`.
2. Run `scripts/setup-repo.ts` with `--release`. It adds the labels, and a tag ruleset that lets only the release App and admins create release tags.
3. In the config, add `apps.release` and `roles.release` (a small model is enough), and to the repository:

```json
"release": {
  "workflow": "publish.yml",
  "packages": [{ "path": "packages/*" }],
  "note": "Approve it on npm with 2FA to make it available."
}
```

`workflow` is the file that a published GitHub release starts. Each package is a folder with a `package.json` or `Cargo.toml`, and `/*` means every folder in it. Tags are `<folder>-v<version>` unless a package sets `tag`, such as `"au-einvoice-v{version}"`. Versions must be plain `x.y.z`.

## Not built yet

- Deleting old transcripts, and a daily copy of the database.

## Develop

`bun install`, `bun run check`, `bun test`. The tests use real git repositories, with stand-ins for GitHub, podman and Claude.

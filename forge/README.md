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

Optional, and deliberately strict. Add the `forge-release` label to a pull request:

1. When CI and the review have passed, a release round runs: a light model checks the packages are ready to release, picks the level for each from the commits since its last release, and writes the notes.
2. If it's ready, the Forge adds a commit setting the new versions, and comments with each package's version, level, reason, tag and notes. Reply `patch`, `minor` or `major` to change the level. If it isn't ready, it lists the problems, and a new commit checks again.
3. Merging is your approval. The Forge creates a GitHub release for each package on the merge commit, which starts `publish.yml`, and reports how it went.

Nothing is released if the pull request is merged before the proposal, or with commits added after it.

The repository must follow one layout:

- packages in `packages/<dir>` with a `package.json`, or `crates/<dir>` with a `Cargo.toml`, or one package at the top. Private packages are left out.
- tags are the package's name without its npm scope, then `-v` and the version, such as `au-tax-v1.2.0`. Versions are plain `x.y.z`.
- `.github/workflows/publish.yml` runs on `release: published` and does the publishing.

To turn it on:

1. Register the release App with `scripts/register-apps.ts`, install it on the repository, and store its key as the podman secret `forge-release-key`.
2. Run `scripts/setup-repo.ts` with `--release`. It adds the label, and a tag ruleset that lets only the release App and admins create release tags.
3. In the config, add `apps.release`, and `roles.release` with a light model, such as `{ "model": "claude-haiku-5-5", "effort": "low", "maxTurns": 30 }`. For the repository, add `"release": true`, or `"release": { "note": "..." }` to add a line to the message after a release, such as what still needs your approval.

## Not built yet

- Deleting old transcripts, and a daily copy of the database.

## Develop

`bun install`, `bun run check`, `bun test`. The tests use real git repositories, with stand-ins for GitHub, podman and Claude.

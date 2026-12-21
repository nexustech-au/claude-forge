# Releases

**Level:** 🏘️ Neighborhood · **Complexity:** 🟨 Moderate · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

Releasing a package meant bumping its version by hand, then creating a GitHub release with the right tag so the publish workflow would run. That's routine, and a mistyped tag or a forgotten lockfile entry fails the release.

## Design

The owner adds a release label to a pull request before merging it: `forge-release:patch`, `forge-release:minor` or `forge-release:major`. The release App does the rest, and the repository's own publish workflow still does the publishing.

```mermaid
flowchart LR
  L[Release label] --> V[Version commit on the pull request]
  V --> C["forge/release check: what will be released"]
  C --> M[Owner merges]
  M --> N[Claude writes the notes]
  N --> R["GitHub release per package, tagged on the merge commit"]
  R --> W[Publish workflow runs]
  W --> T[Result on the pull request, and an alert]
```

- **Which packages.** Each package folder in the repository's `release` config that the pull request changes. Its version on the base branch is bumped by the label's level, and the tag follows the folder's template, `{dir}-v{version}` by default.
- **The version commit.** Trusted code changes the version in `package.json` or `Cargo.toml`, and the package's own entry in `bun.lock` or `Cargo.lock` if it records the old version. Nothing else changes. It's pushed to the pull request's branch as the release App, never forced. If the review had already passed, the reviewer's check carries over to it rather than reviewing again.
- **Before the merge,** the `forge/release` check lists each package, version and tag, or says why it can't be released: a tag that exists, more than one label, a fork, or no package changed. It isn't required, so it never blocks a merge.
- **After the merge,** the versions in the merged code must match the plan, and no tag may exist yet. Then a short run writes the notes from the pull request and its diff. If it fails, the pull request's title is used.
- **The release** is a GitHub release on the merge commit, created by the release App. Releases made by an App start workflows, so the repository's `release: published` workflow runs as it does for a person. Registries that stage or need approval, such as npm with 2FA, still wait for the owner.
- **Tags are protected.** A tag ruleset lets only the release App and admins create, move or delete `*-v*` tags. Coder can push branches, so without it, Coder could create a tag.

| Role | GitHub App permissions | Why |
|---|---|---|
| Release | Contents: write, Pull requests: write, Checks: write, Actions: read | Version commits and releases, comments, the `forge/release` check, reading the publish workflow's result |

## Acceptance criteria

1. WHEN someone with write access adds one release label to a pull request from the same repository, the Forge SHALL add at most one version commit, changing only versions.
2. The Forge SHALL NOT create a release from a pull request that wasn't merged, or whose merged versions differ from the plan.
3. WHEN the publish workflow finishes, the Forge SHALL report its result on the pull request.
4. Only the release App and admins SHALL be able to create release tags.

## Validation

Tested with real git repositories and a stand-in for GitHub, including the version commit, the carried-over review, refusals and a failed workflow. GitHub accepted the tag ruleset on the sandbox. Not yet run against GitHub end to end.

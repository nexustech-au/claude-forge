# Releases

**Level:** 🏘️ Neighborhood · **Complexity:** 🟨 Moderate · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

Releasing a package meant judging the version by hand, bumping it, writing notes, then creating a GitHub release with the right tag so the publish workflow would run. That's routine, and a mistyped tag, a forgotten lockfile entry or a wrong level makes a bad release.

## Design

One process, kept strict on purpose. Repositories that don't fit it are refused with the reason, rather than supported with options.

```mermaid
flowchart LR
  L[forge-release label] --> G{CI and review passed?}
  G -->|yes| R["Release round: ready? level? notes?"]
  R -->|not ready| P[Problems listed]
  P -->|new commit| G
  R -->|ready| V[Version commit and proposal]
  V -->|reply patch, minor or major| V
  V --> M[Owner merges]
  M --> T["GitHub release per package, on the merge commit"]
  T --> W[publish.yml runs]
  W --> O[Result on the pull request, and an alert]
```

**The convention**
- Packages are in `packages/<dir>` (a `package.json`) or `crates/<dir>` (a `Cargo.toml`), or the repository is one package. Private packages are left out.
- A tag is the package's name without its npm scope, `-v`, and a plain `x.y.z` version: `au-tax-v1.2.0`.
- `.github/workflows/publish.yml` runs on a published release and does the publishing. Registries that stage or need approval, such as npm with 2FA, still wait for the owner.

**Before the merge**
- The label counts only from someone with write access, on a pull request from the same repository.
- The round waits until CI and the review have passed on the pull request's head, so it checks what would be merged.
- A light model runs once, in the same locked container as the other roles, with dependencies installed. It gets each package's version, last release tag and commits since, and the pull request's diff. It checks the release as a release (build, what would be published, exports, README), picks each package's level by semver, and writes the notes. Its answer is checked: it must cover exactly the changed packages, and "ready" must agree with its list of problems.
- Code then bumps each version from the base branch's, in the manifest and the package's own lockfile entry, as the release App, and never forced. The review carries over to that commit instead of running again. The proposal comment lists each package's old and new version, level, reason, tag and notes. It ends by telling the owner how to merge: reload the page and tick the bypass box. GitHub doesn't show that box after a push until the page is reloaded.
- A reply of `patch`, `minor` or `major` from someone with write access changes the level for every package, with a new version commit. Any other new commit starts the round again.

**After the merge**
- Merging is the approval. The merged head must be exactly the proposed commit, the versions must match, and the tags must not exist. Otherwise nothing is released, and the pull request says why.
- The release App creates a GitHub release per package on the merge commit, with the proposed notes. Releases made by an App start workflows, so `publish.yml` runs as it does for a person. The Forge reports the result.

**Tags are protected.** A tag ruleset lets only the release App and admins create, move or delete `*-v*` tags. Coder can push branches, so without it, Coder could create a tag.

| Role | GitHub App permissions | Why |
|---|---|---|
| Release | Contents: write, Pull requests: write, Checks: write, Actions: read | Version commits and releases, comments, the `forge/release` check, reading the publish workflow's result |

## Acceptance criteria

1. WHEN someone with write access adds `forge-release`, the round SHALL NOT start until CI and the review have passed on the head.
2. IF the round finds problems, the Forge SHALL list them and change nothing.
3. The version commit SHALL change only versions.
4. The Forge SHALL NOT release a pull request merged before the proposal, or with commits after it.
5. WHEN the publish workflow finishes, the Forge SHALL report its result on the pull request.
6. Only the release App and admins SHALL be able to create release tags.

## Validation

Tested with real git repositories and a stand-in for GitHub: the full flow, a changed level, the carried-over review, not ready, refusals and the three ways a merge releases nothing. The version edits were checked against copies of both real repositories' manifests and lockfiles. GitHub accepted the tag ruleset on the sandbox. Not yet run against GitHub end to end.

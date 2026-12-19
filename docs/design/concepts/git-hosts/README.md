# Git hosts

**Level:** 🔧 Plumbing · **Complexity:** 🟨 Moderate · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

Public repositories are on GitHub and private ones on Gitea. The brief covers GitHub only. The two differ in identity, checks and protection.

## Design

One small interface with an adapter for each host: list changes since a cursor, read an issue and its thread, push a branch, open a pull request, comment, set a check, and read branch protection. The workflow never calls a host directly.

| | GitHub | Gitea |
|---|---|---|
| Identity | App per role | Bot account per role |
| Token | 1 hour, one repository | Long-lived, limited by membership |
| Review and QA gate | Check tied to the App | Commit status by name |
| Who can merge | Anyone with write access, once checks pass | Merge allowlist: owner only |

**Publishing a branch safely.** The run's `.git` directory is untrusted: its hooks and config can run commands. The publisher takes only a patch, applies it to its own clean clone with hooks off, checks it, then pushes. It refuses:

- changes to CI workflows, or to files that control the Forge
- files that look like secrets
- symlinks that point outside the repository
- any branch outside `forge/*`

**GitHub first.** The Gitea adapter comes after the first slice works, but the interface is designed against both now.

## Acceptance criteria

1. A hook or git config planted by a run SHALL NOT execute in the publisher.
2. A patch touching a refused path SHALL be rejected and escalated.
3. The workflow SHALL pass the same tests against both adapters.
4. WHEN a repository lacks the required protection, the orchestrator SHALL refuse to work on it and say what is missing.

## Open questions

- Push with git (unsigned), or create commits through GitHub's API (signed as the App)?
- The coder App needs Contents: write, which also allows merging. A ruleset that restricts updates stopped it merging in [spike S1](../../source/spike-s1.md); the owner can still merge, by ticking GitHub's bypass box.

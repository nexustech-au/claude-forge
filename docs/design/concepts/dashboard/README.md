# Dashboard

**Level:** 🏗️ Building · **Complexity:** 🟨 Moderate · **Status:** 🔴 Exploring · **Design:** 🔴 Concept only

## Problem

Issue threads show one item at a time. Seeing what is running, waiting or paused across repositories needs one page.

## Design

The Forge serves its own small board. It copies the parts of [claude-dash](https://github.com/nexustech-au/claude-dash) that suit it. **claude-dash itself stays as it is.** The two have no connection when running.

| From claude-dash | In the Forge |
|---|---|
| The card layout, and columns that become swipeable on a phone | Reused, with work items instead of sessions |
| Waiting on you, Working, Idle | Waiting on you (`blocked`, `ready`, `escalated`), Running, Queued or paused |
| The header usage meters | A "paused until" notice. `claude -p` has no documented way to report usage percentages |
| Markdown in the last message, the filter box | Reused |
| Typing into macOS Terminal, reading `~/.claude` | Left out: runs have no Terminal, and the Forge has its own database |

- The page has no public port. It is reached over the owner's private network.
- **Read only at first.** Answers and approvals stay on the git host, where they are recorded under the owner's own login. A stop button is the first likely exception.
- Copied files say where they came from, as claude-dash's licence requires.

## Acceptance criteria

1. The board SHALL show every open work item with its repository, issue, state and role.
2. The board SHALL NOT serve transcripts or credentials.
3. No change to claude-dash SHALL be needed.

## Open questions

- Which parts are worth copying as they are, and which are quicker to rewrite? Decided when it is built, after the first slice.

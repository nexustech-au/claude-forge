# Human interaction

**Level:** 🏘️ Neighborhood · **Complexity:** 🟦 Simple · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

The owner's attention is the scarcest thing in the system. Frequent prompts stop being read, and a stuck item that says nothing is worse.

## Design

The issue thread is the conversation. There is no separate chat. A read-only board of its own comes later ([dashboard](../dashboard/README.md)).

| The Forge needs | Where it appears |
|---|---|
| An answer to a question | A comment on the issue, and a push notification |
| A merge | The pull request, with a short summary, and a push notification |
| Help with an escalated item | A comment with the history, and a push notification |
| Nothing | No notification |

- Push notifications use the company's existing ntfy service. They carry the repository and issue number, not the content.
- A question says what was tried, what is needed and what happens next.
- The pull request summary says what changed, how it was tested, what the review found, and whether merging deploys.
- Comments identify themselves as automated.

## Left out for now

- **Slack.** In the Forge post; nobody here needs it yet.

## Acceptance criteria

1. Every `blocked`, `ready` and `escalated` item SHALL produce a notification, repeated only if a crash interrupts sending it.
2. The owner SHALL be able to answer, approve and stop an item from a phone, using only the git host.

## Open questions

- Is a daily summary useful?

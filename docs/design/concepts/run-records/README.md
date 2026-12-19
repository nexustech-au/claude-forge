# Run records

**Level:** 🔧 Plumbing · **Complexity:** 🟨 Moderate · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

An identity shows which role acted. It doesn't show which run, on whose approval, with which model, or on what evidence.

## Design

One record per run and one per published action, in the orchestrator's database:

- **Run:** id, role and role version, model id, effort, repository, work item, commit, start and end, outcome, usage, time spent waiting, session id
- **Action:** run id, identity used, what was published and its link
- **Person:** who approved the work, what text they approved (by hash), and any bypass

The run id also appears in the commit, the comment and the check, so the record can be found from the git host and the reverse.

- Public comments carry the result and the run id, never a transcript.
- Transcripts can contain anything the run read. They stay on the host, readable only by the orchestrator's account, and are deleted after 30 days (starting value). Records are kept.
- The database is copied off the NAS's main pool daily, and restoring it is tested. Losing it loses the audit trail.
- Runs can't write records. The orchestrator does, from what it observed.

This follows the shape argued for in [Who Authorised the Bot](https://daniel.bryar.com.au/posts/2026/08/who-authorised-the-bot/): the agent, the person it acted for, and what was authorised.

## Acceptance criteria

1. For any Forge commit on `main`, the record SHALL show the run, model, reviewer run, QA run and approving person.
2. Records and public comments SHALL NOT contain a credential.
3. A published action without a run record SHALL be reported as a fault.

## Open questions

- Is OpenTelemetry useful here, or is the database enough? Lean: database only.

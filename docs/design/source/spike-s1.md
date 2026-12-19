# Spike S1: identities and gates on GitHub

Run on 19 December 2026 in the public test repository [forge-sandbox](https://github.com/nexustech-au/forge-sandbox), on [PR #1](https://github.com/nexustech-au/forge-sandbox/pull/1). Each App's token was narrowed to that repository. The test ruleset is still active there.

| Question | Result |
|---|---|
| Does each action show its own App? | Yes. The commit and pull request are by `nexustech-forge-coder[bot]`, the review by `nexustech-forge-reviewer[bot]`. The commit, made through the API, is marked verified |
| Can a check be tied to one App? | Yes. QA posted a passing `forge/review`; GitHub refused the merge because it "was not set by the expected GitHub app" |
| Does that need `statuses: write` or a recent check run? | No, not through the API. The ruleset was accepted with `checks: write` only, before any check had run |
| Does an App's approval count? | No, for this App. It has `contents: read`. With one approval required, the decision stayed `REVIEW_REQUIRED` after the App approved. An App with `contents: write` was not tried |
| Can the reviewer or QA push or merge? | No, both refused (403) |
| Can the coder write to `main` directly? | No, refused by the ruleset |
| Can the coder add a workflow file? | No, refused (403) |
| Can the coder post checks or approve its own pull request? | No |
| Can merging be limited to the owner? | The coder was refused with every check green, using a "restrict updates" rule that repository admins can bypass through a pull request. The owner merged by ticking GitHub's bypass box |
| Does cutting off one role leave the others working? | Yes. After QA's token was revoked, QA got 401 and the other two still worked. Suspending a whole App was not tried |

## Rulesets for a repository joining the Forge

Two, both on the default branch:

| Ruleset | Rules | Bypass |
|---|---|---|
| `forge-checks` | No deletion or force push; pull request required, no approvals; `forge/review` and `forge/qa` pinned to their Apps | None, not even the owner |
| `forge-owner-merges` | Restrict updates | Repository admins, through a pull request only |

One ruleset with a bypass would also let the owner skip failing checks. With two, GitHub's bypass box means only "the owner approves this merge". The first slice has no QA role, so it pins `forge/review` alone.

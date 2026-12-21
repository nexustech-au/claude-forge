/** The workflow. Code decides every transition; a model's output is only ever one of these events. */
export type State =
  | "received" | "waiting" | "build" | "blocked" | "checking" | "review" | "returned" | "ready"
  | "merged" | "stopped" | "escalated";

export type Event =
  | "picked_up" | "text_changed" | "labelled" | "patch_accepted" | "attempt_failed" | "question" | "refused"
  | "answered" | "ci_passed" | "ci_failed" | "review_passed" | "review_findings" | "returned_to_author" | "new_commit" | "conflict"
  | "merged" | "withdrawn" | "limit_reached";

export interface Step { next: State; failedAttempt?: true }

const ACTIVE: State[] = ["received", "waiting", "build", "blocked", "checking", "review", "returned", "ready"];

const TABLE: Partial<Record<State, Partial<Record<Event, Step>>>> = {
  received: { picked_up: { next: "build" }, text_changed: { next: "waiting" } },
  waiting: { labelled: { next: "received" } },
  build: {
    patch_accepted: { next: "checking" },
    attempt_failed: { next: "build", failedAttempt: true },
    question: { next: "blocked" },
    refused: { next: "escalated" },
    text_changed: { next: "waiting" },
  },
  blocked: { answered: { next: "build" }, text_changed: { next: "waiting" } },
  checking: {
    ci_passed: { next: "review" },
    ci_failed: { next: "build", failedAttempt: true },
    conflict: { next: "build" },
  },
  review: {
    review_passed: { next: "ready" },
    review_findings: { next: "build", failedAttempt: true },
    attempt_failed: { next: "review", failedAttempt: true },
    returned_to_author: { next: "returned" },
    new_commit: { next: "checking" },
  },
  // A person's own pull request, waiting for them to fix it.
  returned: { new_commit: { next: "checking" } },
  ready: { new_commit: { next: "checking" }, conflict: { next: "build" } },
  escalated: { labelled: { next: "received" }, new_commit: { next: "checking" } },
  stopped: { labelled: { next: "received" }, new_commit: { next: "checking" } },
};

export const isActive = (s: State): boolean => ACTIVE.includes(s);

/** The step for an event, or null when the event means nothing in this state. */
export function step(state: State, event: Event): Step | null {
  if (event === "merged") return isActive(state) || state === "escalated" ? { next: "merged" } : null;
  if (event === "withdrawn") return isActive(state) || state === "escalated" ? { next: "stopped" } : null;
  if (event === "limit_reached") return isActive(state) ? { next: "escalated" } : null;
  return TABLE[state]?.[event] ?? null;
}

/** A release, from the label on a pull request to the publish workflow's result. */
export type ReleaseState = "waiting" | "round" | "proposed" | "invalid" | "merged" | "released" | "done" | "failed" | "withdrawn";

const RELEASE: Record<ReleaseState, ReleaseState[]> = {
  // Waiting for CI and the review to pass on the pull request's head.
  waiting: ["waiting", "round", "invalid", "withdrawn", "failed"],
  // The release agent's round is due or running.
  round: ["waiting", "proposed", "invalid", "withdrawn", "failed"],
  // The version commit and proposal are posted. Merging is the approval.
  proposed: ["proposed", "waiting", "merged", "withdrawn", "failed"],
  invalid: ["waiting", "invalid", "withdrawn", "failed"],
  withdrawn: ["waiting"],
  merged: ["released", "failed"],
  released: ["done", "failed"],
  done: [],
  failed: [],
};
export const canMove = (from: ReleaseState, to: ReleaseState): boolean => RELEASE[from].includes(to);

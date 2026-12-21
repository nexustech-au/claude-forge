import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { type Event, type ReleaseState, type State, canMove, isActive, step } from "./machine";

export interface Work { tree: string; parents: string[]; conflicts: string[] }
export interface Item {
  id: number; repo: string;
  /** `issue`: the Forge writes the change. `pull`: a person did, and the Forge only reviews it. Numbers never clash on GitHub. */
  kind: "issue" | "pull"; issue: number; state: State; title: string; text_hash: string; approver: string;
  label_event: number; round: number; branch: string; pr: number | null; head: string | null;
  work: string | null; feedback: string | null; blocked_at: string | null; attempts: number; runs: number;
}
export interface Run {
  id: string; item: number; role: string; role_hash: string; model: string; effort: string; base: string;
  session: string; status: "open" | "paused" | "done" | "failed" | "lost"; started: string; ended: string | null;
  outcome: string | null; usage: string | null; input: string;
}
export type ActionKind = "push" | "pr" | "comment" | "review" | "check" | "notify" | "release";
export interface Action { id: number; item: number; run: string | null; kind: ActionKind; payload: string; status: string; tries: number; link: string | null }
export interface NewAction { kind: ActionKind; run?: string; payload: Record<string, unknown> }

export interface Release {
  id: number; repo: string; pr: number; item: number; level: string; approver: string; state: ReleaseState;
  /** JSON: the packages, their versions, tags and notes. `head` is the commit the round checked; `bump` the version commit on it. */
  plan: string | null; head: string | null; bump: string | null; bump_parent: string | null; merge: string | null; notes: string | null; detail: string | null; at: string;
}
export type ReleaseFields = Partial<Pick<Release, "level" | "approver" | "plan" | "head" | "bump" | "bump_parent" | "merge" | "notes" | "detail">>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS item (
  id INTEGER PRIMARY KEY, repo TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'issue', issue INTEGER NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL,
  text_hash TEXT NOT NULL, approver TEXT NOT NULL, label_event INTEGER NOT NULL, round INTEGER NOT NULL DEFAULT 1,
  branch TEXT NOT NULL, pr INTEGER, head TEXT, work TEXT, feedback TEXT, blocked_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0, runs INTEGER NOT NULL DEFAULT 0, UNIQUE (repo, issue));
CREATE TABLE IF NOT EXISTS run (
  id TEXT PRIMARY KEY, item INTEGER NOT NULL REFERENCES item, role TEXT NOT NULL, role_hash TEXT NOT NULL,
  model TEXT NOT NULL, effort TEXT NOT NULL, base TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL,
  started TEXT NOT NULL, ended TEXT, outcome TEXT, usage TEXT, input TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS action (
  id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES item, run TEXT, kind TEXT NOT NULL, payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting', tries INTEGER NOT NULL DEFAULT 0, link TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS event (
  id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES item, name TEXT NOT NULL, before TEXT NOT NULL,
  after TEXT, detail TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pause (reason TEXT PRIMARY KEY, until INTEGER);
CREATE TABLE IF NOT EXISTS release (
  id INTEGER PRIMARY KEY, repo TEXT NOT NULL, pr INTEGER NOT NULL, item INTEGER NOT NULL REFERENCES item, level TEXT NOT NULL,
  approver TEXT NOT NULL, state TEXT NOT NULL, plan TEXT, head TEXT, bump TEXT, bump_parent TEXT, merge TEXT, notes TEXT, detail TEXT,
  at TEXT NOT NULL, UNIQUE (repo, pr));
`;

const now = () => new Date().toISOString();
export type ItemFields = Partial<Pick<Item, "title" | "text_hash" | "approver" | "label_event" | "round" | "branch" | "pr" | "head" | "work" | "feedback" | "blocked_at" | "attempts" | "runs">>;

export class Store {
  readonly db: Database;
  constructor(path: string, private limits: { attempts: number; runs: number }) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    const columns = this.db.query("PRAGMA table_info(item)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "kind")) this.db.exec("ALTER TABLE item ADD COLUMN kind TEXT NOT NULL DEFAULT 'issue'");
  }

  item(id: number): Item { return this.db.query("SELECT * FROM item WHERE id = ?").get(id) as Item; }
  find(repo: string, issue: number): Item | null { return this.db.query("SELECT * FROM item WHERE repo = ? AND issue = ?").get(repo, issue) as Item | null; }
  items(...states: State[]): Item[] {
    return (this.db.query("SELECT * FROM item ORDER BY id").all() as Item[]).filter((i) => (states.length ? states.includes(i.state) : true));
  }
  active(repo: string): Item[] { return this.items().filter((i) => i.repo === repo && (isActive(i.state) || i.state === "escalated")); }

  add(i: Pick<Item, "repo" | "issue" | "title" | "text_hash" | "approver" | "label_event" | "branch">, actions: NewAction[] = []): Item {
    return this.db.transaction(() => {
      this.db.query(`INSERT INTO item (repo, issue, state, title, text_hash, approver, label_event, branch)
        VALUES ($repo, $issue, 'received', $title, $text_hash, $approver, $label_event, $branch)`).run(i);
      const item = this.find(i.repo, i.issue) as Item;
      for (const a of actions) this.queue(item.id, a);
      return item;
    }).immediate();
  }

  /** `stopped` holds a pull request the Forge isn't reviewing, so a release has an item to belong to. */
  addPull(p: { repo: string; number: number; title: string; author: string; branch: string; head: string }, state: "checking" | "stopped" = "checking"): Item {
    this.db.query(`INSERT INTO item (repo, kind, issue, pr, state, title, text_hash, approver, label_event, branch, head)
      VALUES ($repo, 'pull', $number, $number, $state, $title, '', $author, 0, $branch, $head)`).run({ ...p, state });
    return this.find(p.repo, p.number) as Item;
  }

  set(id: number, fields: ItemFields): void {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.db.query(`UPDATE item SET ${keys.map((k) => `${k} = $${k}`).join(", ")} WHERE id = $id`).run({ ...fields, id } as Record<string, string | number | null>);
  }

  /**
   * Applies an event. The state, the event and the actions it causes are saved together or not at all.
   * Returns the new state, or null if the event was ignored.
   */
  apply(id: number, event: Event, fields: ItemFields = {}, actions: NewAction[] = [], detail = ""): State | null {
    return this.db.transaction(() => {
      const item = this.item(id);
      const s = step(item.state, event);
      let next = s?.next ?? null;
      if (s) {
        const attempts = (fields.attempts ?? item.attempts) + (s.failedAttempt ? 1 : 0);
        if (s.failedAttempt && attempts >= this.limits.attempts) next = "escalated";
        this.set(id, { ...fields, attempts });
        this.db.query("UPDATE item SET state = ? WHERE id = ?").run(next, id);
        for (const a of actions) this.queue(id, a);
        if (next === "escalated" || next === "blocked" || next === "ready" || next === "returned") this.queue(id, { kind: "notify", payload: { state: next } });
        if (next === "escalated") this.queue(id, { kind: "comment", payload: { escalated: true, reason: detail || event } });
      }
      this.db.query("INSERT INTO event (item, name, before, after, detail, at) VALUES (?, ?, ?, ?, ?, ?)").run(id, event, item.state, next, detail.slice(0, 2000), now());
      return next;
    }).immediate();
  }

  queue(item: number, a: NewAction): void {
    const payload = { key: randomUUID(), ...a.payload };
    this.db.query("INSERT INTO action (item, run, kind, payload, at) VALUES (?, ?, ?, ?, ?)").run(item, a.run ?? null, a.kind, JSON.stringify(payload), now());
  }
  waitingActions(): Action[] { return this.db.query("SELECT * FROM action WHERE status = 'waiting' ORDER BY id").all() as Action[]; }
  actionDone(id: number, link: string | null): void { this.db.query("UPDATE action SET status = 'done', link = ? WHERE id = ?").run(link, id); }
  actionFailed(id: number, giveUp: boolean): void { this.db.query("UPDATE action SET tries = tries + 1, status = ? WHERE id = ?").run(giveUp ? "failed" : "waiting", id); }
  dropActions(item: number, run: string | null): void { this.db.query("UPDATE action SET status = 'dropped' WHERE item = ? AND run IS ? AND status = 'waiting'").run(item, run); }

  /** Starts a run, or returns null if the item has used up its runs. */
  startRun(r: Pick<Run, "item" | "role" | "role_hash" | "model" | "effort" | "base" | "input">): Run | null {
    const item = this.item(r.item);
    if (item.runs >= this.limits.runs) return null;
    const id = randomUUID();
    this.db.transaction(() => {
      this.set(r.item, { runs: item.runs + 1 });
      this.db.query(`INSERT INTO run (id, item, role, role_hash, model, effort, base, session, status, started, input)
        VALUES ($id, $item, $role, $role_hash, $model, $effort, $base, $id, 'open', $started, $input)`).run({ ...r, id, started: now() });
    }).immediate();
    return this.run(id);
  }
  run(id: string): Run { return this.db.query("SELECT * FROM run WHERE id = ?").get(id) as Run; }
  runs(status: Run["status"]): Run[] { return this.db.query("SELECT * FROM run WHERE status = ? ORDER BY started").all(status) as Run[]; }
  endRun(id: string, status: Run["status"], outcome: string, usage: unknown = null): void {
    this.db.query("UPDATE run SET status = ?, outcome = ?, usage = COALESCE(?, usage), ended = ? WHERE id = ?").run(status, outcome.slice(0, 4000), usage ? JSON.stringify(usage) : null, now(), id);
  }
  reopenRun(id: string): void { this.db.query("UPDATE run SET status = 'open' WHERE id = ?").run(id); }

  releases(repo?: string): Release[] {
    return (this.db.query("SELECT * FROM release ORDER BY id").all() as Release[]).filter((r) => !repo || r.repo === repo);
  }
  release(id: number): Release { return this.db.query("SELECT * FROM release WHERE id = ?").get(id) as Release; }
  findRelease(repo: string, pr: number): Release | null { return this.db.query("SELECT * FROM release WHERE repo = ? AND pr = ?").get(repo, pr) as Release | null; }
  addRelease(r: Pick<Release, "repo" | "pr" | "item" | "level" | "approver">): Release {
    this.db.query("INSERT INTO release (repo, pr, item, level, approver, state, at) VALUES ($repo, $pr, $item, $level, $approver, 'waiting', $at)").run({ ...r, at: now() });
    return this.findRelease(r.repo, r.pr) as Release;
  }
  /** Moves a release on, with any actions it causes, all or nothing. Refuses a move the table doesn't allow. */
  moveRelease(id: number, to: ReleaseState, fields: ReleaseFields = {}, actions: NewAction[] = []): void {
    this.db.transaction(() => {
      const r = this.release(id);
      if (!canMove(r.state, to)) throw new Error(`A release can't go from ${r.state} to ${to}`);
      const all: Record<string, string | number | null> = { ...fields, state: to, at: to === r.state ? r.at : now(), id };
      this.db.query(`UPDATE release SET ${Object.keys(all).filter((k) => k !== "id").map((k) => `${k} = $${k}`).join(", ")} WHERE id = $id`).run(all);
      for (const a of actions) this.queue(r.item, { ...a, payload: { ...a.payload, release: id } });
    }).immediate();
  }

  pause(reason: string, until: number | null): void { this.db.query("INSERT INTO pause (reason, until) VALUES (?, ?) ON CONFLICT (reason) DO UPDATE SET until = excluded.until").run(reason, until); }
  unpause(reason: string): void { this.db.query("DELETE FROM pause WHERE reason = ?").run(reason); }
  pauses(at = Date.now()): { reason: string; until: number | null }[] {
    this.db.query("DELETE FROM pause WHERE until IS NOT NULL AND until <= ?").run(at);
    return this.db.query("SELECT * FROM pause").all() as { reason: string; until: number | null }[];
  }
}

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "../src/config";
import { Store } from "../src/db";
import { GitRepo } from "../src/git";
import type { Approval, Check, Comment, GitHost, Conclusion, Issue, OpenPull, Pull, WorkflowRun } from "../src/github";
import { Orchestrator } from "../src/orchestrator";
import type { AgentInput, AgentOutcome, Runner } from "../src/runner";

export const TOKEN = "not-a-real-token-abcdefghijklmnopqrstuvwxyz-0123456789";
export const REPO = "example/widgets";

export function sh(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, env: { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  if (p.exitCode) throw new Error(`git ${args.join(" ")}: ${p.stderr}`);
  return p.stdout.toString().trim();
}
export function write(dir: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
}
/** A bare "remote" and a working copy someone could push from. */
export function remote(files: Record<string, string> = { "a.txt": "one\n" }) {
  const root = mkdtempSync(join(tmpdir(), "forge-test-"));
  const bare = join(root, "remote.git"), work = join(root, "work");
  mkdirSync(work);
  sh(root, "init", "-q", "--bare", "-b", "main", bare);
  sh(work, "init", "-q", "-b", "main");
  write(work, files);
  sh(work, "add", "-A"); sh(work, "commit", "-q", "-m", "start"); sh(work, "remote", "add", "origin", bare); sh(work, "push", "-q", "origin", "main");
  return { root, bare, work, head: (b: string) => sh(bare, "rev-parse", b), push(files: Record<string, string>, branch = "main") { sh(work, "fetch", "-q"); sh(work, "checkout", "-q", "-B", branch, `origin/${branch}`); write(work, files); sh(work, "add", "-A"); sh(work, "commit", "-q", "-m", "more"); sh(work, "push", "-q", "origin", branch); return sh(work, "rev-parse", "HEAD"); } };
}
/** A patch that would turn one set of files into another. */
export function patch(before: Record<string, string>, after: Record<string, string | null>, setup?: (dir: string) => void): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "forge-patch-"));
  sh(dir, "init", "-q"); write(dir, before); sh(dir, "add", "-A"); sh(dir, "commit", "-q", "--allow-empty", "-m", "x");
  for (const [f, t] of Object.entries(after)) t === null ? sh(dir, "rm", "-q", f) : write(dir, { [f]: t });
  setup?.(dir);
  sh(dir, "add", "-A", "-f");
  return Buffer.from(`${sh(dir, "diff", "--cached", "--binary", "HEAD")}\n`);
}

export class FakeHost implements GitHost {
  issues = new Map<number, Issue>();
  approvals = new Map<number, Approval>();
  edited = new Map<number, number>();
  writers = new Set(["owner"]);
  thread: Comment[] = [];
  pulls: (Pull & { branch: string; body: string; title: string })[] = [];
  people: OpenPull[] = [];
  posted: { kind: string; n: number; body: string; key: string }[] = [];
  forgeChecks: { commit: string; conclusion: Conclusion; key: string; name?: string; role?: string; title?: string; summary?: string }[] = [];
  tags = new Set<string>();
  releases: { tag: string; commit: string; name: string; body: string }[] = [];
  runs: (WorkflowRun & { commit: string })[] = [];
  /** Merged pull requests: their merge commit, and their head when merged. */
  merged = new Map<number, string>();
  mergedHead = new Map<number, string>();
  ci: Record<string, "pass" | "fail"> = {};
  ciDefault: "pass" | "fail" | null = "pass";
  missing: string[] = [];
  failOnce = new Set<string>();
  constructor(private head: (branch: string) => string) {}

  private maybeFail(what: string) { if (this.failOnce.delete(what)) throw new Error(`${what} failed after it happened`); }
  add(n: number, title: string, body: string, actor = "owner"): void {
    this.issues.set(n, { number: n, title, body, open: true, labels: ["forge"], author: "stranger" });
    this.approvals.set(n, { eventId: n * 100, actor, isBot: false, at: 1000 });
  }
  relabel(n: number): void { const a = this.approvals.get(n) as Approval; this.approvals.set(n, { ...a, eventId: a.eventId + 1, at: Date.now() }); (this.issues.get(n) as Issue).labels = ["forge"]; }
  async labelled(_: string, label: string) { return [...this.issues.values()].filter((i) => i.open && i.labels.includes(label)).map((i) => ({ ...i })); }
  async issue(_: string, n: number) { return { ...(this.issues.get(n) as Issue) }; }
  async approval(_: string, n: number) { return this.approvals.get(n) ?? null; }
  async editedAt(_: string, n: number) { return this.edited.get(n) ?? 0; }
  async canWrite(_: string, login: string) { return this.writers.has(login); }
  async comments() { return this.thread; }
  async pull(_: string, n: number): Promise<Pull> {
    const mine = this.people.find((x) => x.number === n);
    if (mine || this.merged.has(n)) return { number: n, open: !!mine, merged: this.merged.has(n), head: mine ? this.head(mine.branch) : (this.mergedHead.get(n) ?? ""), mergeable: true, url: "u", mergeCommit: this.merged.get(n) ?? null };
    const p = this.pulls.find((x) => x.number === n) as (typeof this.pulls)[0]; if (p.open) p.head = this.head(p.branch); return { ...p };
  }
  async openPulls() { return this.people.map((p) => ({ ...p, head: this.head(p.branch) })); }
  /** Opens a person's pull request from a branch that's already pushed. */
  person(n: number, branch: string, extra: Partial<OpenPull> = {}): OpenPull {
    const p = { number: n, title: "Mine", author: "owner", isBot: false, branch, base: "main", head: "", labels: [], draft: false, local: true, ...extra };
    this.people.push(p);
    this.issues.set(n, { number: n, title: p.title, body: "Why", open: true, labels: [], author: p.author });
    return p;
  }
  async openPull(_: string, p: { branch: string; title: string; body: string }) {
    let found = this.pulls.find((x) => x.open && x.branch === p.branch);
    if (!found) { found = { number: 50 + this.pulls.length, open: true, merged: false, head: this.head(p.branch), mergeable: true, url: "pr-url", branch: p.branch, body: p.body, title: p.title }; this.pulls.push(found); }
    this.maybeFail("openPull");
    return found;
  }
  async comment(_: string, n: number, body: string, key: string) { if (!this.posted.some((x) => x.key === key)) this.posted.push({ kind: "comment", n, body, key }); this.maybeFail("comment"); return "link"; }
  async review(_: string, n: number, _commit: string, body: string, key: string) { if (!this.posted.some((x) => x.key === key)) this.posted.push({ kind: "review", n, body, key }); return "link"; }
  async check(_: string, c: { commit: string; name: string; conclusion: Conclusion; key: string; role?: string }) { if (!this.forgeChecks.some((x) => x.key === c.key)) this.forgeChecks.push(c); return "link"; }
  async tagExists(_: string, tag: string) { return this.tags.has(tag); }
  async createRelease(_: string, r: { tag: string; commit: string; name: string; body: string }) { if (!this.tags.has(r.tag)) { this.tags.add(r.tag); this.releases.push(r); } return `release-${r.tag}`; }
  async workflowRuns(_: string, _w: string, commit: string) { return this.runs.filter((r) => r.commit === commit); }
  async checks(_: string, commit: string): Promise<Check[]> {
    const r = this.ci[commit] ?? this.ciDefault;
    const forged: Check = { name: "test", app: "someone-else", done: true, passed: true };
    const review = this.forgeChecks.filter((c) => c.commit === commit && (c.name ?? "forge/review") === "forge/review").map((c) => ({ name: "forge/review", app: "reviewer", done: true, passed: c.conclusion !== "failure" }));
    return [...(r ? [forged, { name: "test", app: "github-actions", done: true, passed: r === "pass" }] : [forged]), ...review];
  }
  async missingProtection() { return this.missing; }
  async token() { return "host-token"; }
}

export class FakeRunner implements Runner {
  agents: AgentInput[] = [];
  next: (AgentOutcome | ((i: AgentInput) => AgentOutcome | Promise<AgentOutcome>))[] = [];
  verifyResults: { ok: boolean; log: string }[] = [];
  killed: string[] = [];
  async prepare() { return { ok: true, log: "", deps: null }; }
  async agent(i: AgentInput): Promise<AgentOutcome> { this.agents.push(i); const n = this.next.shift(); if (!n) throw new Error("No result was planned for this run"); return typeof n === "function" ? n(i) : n; }
  async verify() { return this.verifyResults.shift() ?? { ok: true, log: "" }; }
  async kill(id: string) { this.killed.push(id); }
  async clean() {}
  forget() {}
}

export function setup(files: Record<string, string> = { "a.txt": "one\n" }) {
  const origin = remote(files);
  const config: Config = {
    label: "forge", skipLabel: "forge-skip", pollSeconds: 1, dataDir: origin.root, image: "x", claudeTokenFile: "",
    apps: { coder: { id: 1, botId: 11, slug: "coder", key: "" }, reviewer: { id: 2, botId: 22, slug: "reviewer", key: "" }, release: { id: 3, botId: 33, slug: "release", key: "" } },
    roles: { coder: { model: "c", effort: "medium", maxTurns: 9 }, reviewer: { model: "r", effort: "high", maxTurns: 9 }, release: { model: "n", effort: "low", maxTurns: 5 } },
    releaseLabel: "forge-release",
    limits: { attempts: 3, runs: 12, minutes: 1 }, repos: [{ name: REPO, base: "main", verify: ["bun test"], ci: ["test"] }],
  };
  const host = new FakeHost(origin.head), runner = new FakeRunner();
  const store = new Store(join(origin.root, "forge.sqlite"), config.limits);
  const git = new GitRepo(join(origin.root, "git"), REPO, origin.bare);
  const notes: string[] = [];
  const quiet = { info() {}, warn() {}, error() {} };
  const make = () => new Orchestrator({ config, store, host, runner, git: () => git, claudeToken: TOKEN, log: quiet, notify: async (t) => { notes.push(t); } });
  return { origin, config, host, runner, store, git, notes, make, forge: make() };
}
export const done = (p: Uint8Array, extra: object = {}): AgentOutcome => ({ kind: "done", patch: p, usage: {}, extraUsage: false, result: { outcome: "done", title: "Change a", summary: "Changed it.", testing: "Ran the tests.", ...extra } });
export const reviewed = (findings: object[] = []): AgentOutcome => ({ kind: "done", patch: new Uint8Array(), usage: {}, extraUsage: false, result: { decision: findings.length ? "findings" : "pass", summary: "Looked at it.", findings } });

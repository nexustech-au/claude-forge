import type { Logger } from "@nexustech/logger";
import type { Config, RepoConfig } from "./config";
import type { Action, Item, NewAction, Release, Run, Store, Work } from "./db";
import { BadPatch, type GitRepo, Refused } from "./git";
import type { GitHost, Issue, OpenPull } from "./github";
import { isActive } from "./machine";
import { type Level, type Planned, PlanError, WORKFLOW, WORKFLOW_PATH, bump, dirOf, lastTag, levelReply, manifests, readManifest, setLockVersion, setManifestVersion, startsOnRelease, tagFor } from "./release";
import { type ReleaseResult, SCHEMAS, coderResult, instructions, releaseResult, reviewResult } from "./roles";
import type { Runner } from "./runner";
import { forPosting, hash, holdsToken, slug } from "./text";

interface Input { tree: string; parents: string[]; conflicts: string[]; deps: string | null; files: Record<string, string>; prompt: string; head: string | null }
export interface Deps {
  config: Config; store: Store; host: GitHost; runner: Runner; git: (repo: RepoConfig) => GitRepo;
  claudeToken: string; log: Pick<Logger, "info" | "warn" | "error">; notify?: (title: string, body: string, url?: string) => Promise<void>;
}

const MAX_TRIES = 10;
const FAULT_PAUSE = 10 * 60_000;
/** How long to wait for the release workflow before saying it didn't finish. */
const RELEASE_WAIT = 6 * 3600_000;
const textHash = (i: Issue) => hash(i.title, i.body);

export class Orchestrator {
  private current: { run: string; item: number } | null = null;
  private skipped = new Set<string>();
  private protection = new Map<string, { at: number; missing: string[] }>();
  private posted = new Set<string>();
  constructor(private d: Deps) {}

  private repo(name: string): RepoConfig | undefined { return this.d.config.repos.find((r) => r.name === name); }

  /** After a restart: open runs can't be picked up again, so they start over without counting as failures. */
  async recover(): Promise<void> {
    for (const r of this.d.store.runs("open")) this.d.store.endRun(r.id, "lost", "The orchestrator restarted.");
    await this.d.runner.clean(this.d.store.runs("paused").map((r) => r.id));
  }

  /** One look at the git host. Safe to call while a run is going. */
  async poll(): Promise<void> {
    await this.publish();
    for (const repo of this.d.config.repos) {
      try {
        await this.pickUp(repo);
        await this.pickUpPulls(repo);
        for (const item of this.d.store.active(repo.name).filter((i) => i.kind === "issue")) await this.sync(repo, item);
        if (repo.release && this.d.config.apps.release) await this.releases(repo);
      } catch (e) { this.d.log.warn("Couldn't check a repository", { repo: repo.name, error: String(e) }); }
    }
    await this.publish();
    await this.stopStaleRun();
  }

  // ---- What people did ----

  private async missing(repo: RepoConfig): Promise<string[]> {
    const held = this.protection.get(repo.name);
    if (held && Date.now() - held.at < 10 * 60_000) return held.missing;
    const missing = await this.d.host.missingProtection(repo.name, repo.base);
    if (missing.length) this.d.log.warn("Not working on this repository until it's protected", { repo: repo.name, missing });
    this.protection.set(repo.name, { at: Date.now(), missing });
    return missing;
  }

  private async pickUp(repo: RepoConfig): Promise<void> {
    if ((await this.missing(repo)).length) return;
    const { store, host, config } = this.d;
    for (const issue of await host.labelled(repo.name, config.label)) {
      const item = store.find(repo.name, issue.number);
      if (item && isActive(item.state) && item.state !== "waiting") continue;
      if (item?.state === "merged") continue;
      const a = await host.approval(repo.name, issue.number, config.label);
      if (!a || a.eventId === item?.label_event || a.isBot || !(await host.canWrite(repo.name, a.actor))) continue;
      // Edited after the label but before we looked: not the text that was approved.
      const fresh = (await host.editedAt(repo.name, issue.number)) <= a.at;
      const approved = { title: issue.title, text_hash: fresh ? textHash(issue) : "", approver: a.actor, label_event: a.eventId };
      const tell: NewAction[] = fresh ? [{ kind: "comment", payload: { pickedUp: true } }] : [];
      if (!item) {
        const added = store.add({ repo: repo.name, issue: issue.number, branch: `forge/${issue.number}-${slug(issue.title)}`, ...approved }, tell);
        this.d.log.info("Picked up an issue", { repo: repo.name, issue: issue.number, approver: a.actor });
        if (!fresh) this.askAgain(added.id);
        continue;
      }
      const open = item.pr ? (await host.pull(repo.name, item.pr)).open : false;
      const round = open ? item.round : item.round + 1;
      const restart = open ? {} : { pr: null, head: null, round, branch: `forge/${issue.number}-${slug(issue.title)}-r${round}` };
      store.apply(item.id, "labelled", { ...approved, ...restart, work: null, attempts: 0, runs: 0 }, tell);
      if (!fresh) this.askAgain(item.id);
    }
  }
  /** Pull requests that people with write access opened themselves. The Forge reviews them but never changes them. */
  private async pickUpPulls(repo: RepoConfig): Promise<void> {
    const { store, host, config } = this.d;
    if (repo.reviewPeople === false || (await this.missing(repo)).length) return;
    const open = (await host.openPulls(repo.name)).filter((p) => p.base === repo.base);
    for (const item of store.active(repo.name).filter((i) => i.kind === "pull" && !open.some((p) => p.number === i.issue))) {
      const pr = await host.pull(repo.name, item.issue);
      if (!pr.open || pr.merged) store.apply(item.id, pr.merged ? "merged" : "withdrawn", {}, [], pr.head);
    }
    const ours = new Set(store.items().filter((i) => i.kind === "issue" && i.repo === repo.name).map((i) => i.pr));
    for (const p of open) {
      if (ours.has(p.number)) continue;
      const item = store.find(repo.name, p.number);
      if (p.labels.includes(config.skipLabel)) {
        const by = await host.approval(repo.name, p.number, config.skipLabel);
        if (!by || by.isBot || !(await host.canWrite(repo.name, by.actor))) continue;
        if (item) store.apply(item.id, "withdrawn", {}, [], "Skipped by label.");
        const key = `skip-${p.head}`;
        if (this.skipped.has(key)) continue;
        await host.check(repo.name, { commit: p.head, name: "forge/review", conclusion: "neutral", title: "Not reviewed by the Forge", summary: `${by.actor} added the ${config.skipLabel} label.`, key });
        this.skipped.add(key);
        continue;
      }
      if (p.draft || !p.local || p.isBot || !(await host.canWrite(repo.name, p.author))) continue;
      if (!item) {
        store.addPull({ repo: repo.name, number: p.number, title: p.title, author: p.author, branch: p.branch, head: p.head });
        this.d.log.info("Picked up a pull request", { repo: repo.name, pull: p.number, author: p.author });
        continue;
      }
      // Each commit gets a fresh allowance: the limits are there to stop loops, and only a person pushes here.
      if (item.state !== "stopped" && this.isBump(repo.name, p.head, item.head)) store.set(item.id, { head: p.head });
      else if (item.head !== p.head || item.state === "stopped") {
        if (item.state === "checking") store.set(item.id, { head: p.head });
        else store.apply(item.id, "new_commit", { head: p.head, attempts: 0, runs: 0 }, [], p.head);
      }
      const now = store.item(item.id);
      if (now.state === "checking" && now.head === p.head) await this.readCi(repo, now, p.head);
    }
  }
  /** Worded when it's posted, so it never claims work has started on something that's queued or paused. */
  private pickedUp(item: Item): string {
    const { store, config } = this.d;
    const ahead = (this.current && this.current.item !== item.id) || store.items("review", "build", "received").some((i) => i.id < item.id && this.repo(i.repo));
    const when = store.pauses().length ? "The Forge is paused at the moment, so I'll start when it resumes."
      : ahead ? "I'm finishing other work first, then I'll start on this." : "I'm working on it now.";
    return `**Picked up.** ${when} I'll ${item.pr ? `update pull request #${item.pr}` : "open a pull request"} when the change is ready, or ask here if I have a question. To stop me, remove the \`${config.label}\` label.\n\nAutomated, approved by ${item.approver}.`;
  }
  private askAgain(id: number): void {
    const body = `The text of this issue changed after it was approved. Check it, then remove and re-add the \`${this.d.config.label}\` label to go ahead.`;
    this.d.store.apply(id, "text_changed", {}, [{ kind: "comment", payload: { body } }]);
  }

  private async sync(repo: RepoConfig, seen: Item): Promise<void> {
    const { store, host, config } = this.d;
    const id = seen.id;
    const unpublished = store.waitingActions().some((a) => a.item === id && a.kind !== "notify");
    if (seen.pr) {
      const pr = await host.pull(repo.name, seen.pr);
      if (pr.merged) { store.apply(id, "merged", {}, [], pr.head); return; }
      if (!pr.open) { store.apply(id, "withdrawn", {}, [], "The pull request was closed."); return; }
      const item = store.item(id);
      if (!unpublished && pr.head !== item.head && this.isBump(repo.name, pr.head, item.head)) store.set(id, { head: pr.head });
      else if (!unpublished && pr.head !== item.head) {
        // GitHub can briefly report the commit before ours, so wait for the next look before reading its checks.
        if (item.state === "checking") { store.set(id, { head: pr.head, work: null }); return; }
        else store.apply(id, "new_commit", { head: pr.head, work: null }, [], pr.head);
      }
      if (pr.mergeable === false && pr.head === store.item(id).head && ["checking", "ready"].includes(store.item(id).state)) {
        store.apply(id, "conflict", { work: null, feedback: `The branch conflicts with \`${repo.base}\`.` });
      }
    }
    const issue = await host.issue(repo.name, seen.issue);
    if (!issue.open || !issue.labels.includes(config.label)) { store.apply(id, "withdrawn", {}, [], issue.open ? "The label was removed." : "The issue was closed."); return; }
    const item = store.item(id);
    if (["received", "build", "blocked"].includes(item.state) && item.text_hash !== textHash(issue)) { this.askAgain(id); return; }
    if (item.state === "checking" && item.head && !unpublished) await this.readCi(repo, item, item.head);
    if (item.state === "blocked" && !unpublished) {
      const answers = await this.trustedComments(repo, item, item.blocked_at ?? "");
      if (answers.length) store.apply(id, "answered", { blocked_at: null });
    }
  }

  private async readCi(repo: RepoConfig, item: Item, head: string): Promise<void> {
    const checks = (await this.d.host.checks(repo.name, head)).filter((c) => c.app === "github-actions");
    const wanted = repo.ci.map((name) => checks.filter((c) => c.name === name));
    const failed = wanted.flat().filter((c) => c.done && !c.passed);
    if (failed.length && item.kind === "pull") return; // Its author can see that. A new commit starts again.
    if (failed.length) this.d.store.apply(item.id, "ci_failed", { feedback: `CI failed: ${failed.map((c) => c.name).join(", ")}. The same commands passed with no network before publishing, so look for a difference between the two.` });
    else if (wanted.every((c) => c.length && c.every((x) => x.done))) this.d.store.apply(item.id, "ci_passed");
  }

  private async trustedComments(repo: RepoConfig, item: Pick<Item, "issue">, since: string) {
    const out = [];
    for (const c of await this.d.host.comments(repo.name, item.issue)) {
      if (!c.isBot && c.at > since && (await this.d.host.canWrite(repo.name, c.author))) out.push(c);
    }
    return out;
  }

  // ---- Runs ----

  /** Does the next piece of work, if there is any. Resolves when it's finished. */
  async work(): Promise<boolean> {
    const { store } = this.d;
    if (store.pauses().length) return false;
    const wanted: Record<string, string> = { coder: "build", reviewer: "review" };
    for (const r of store.runs("paused")) {
      const item = store.item(r.item);
      const input = JSON.parse(r.input) as Input;
      if (item.state === wanted[r.role] && (r.role === "coder" || item.head === input.head)) { store.reopenRun(r.id); await this.go(item, r, input, true); return true; }
      store.endRun(r.id, "failed", "No longer needed.");
      this.d.runner.forget(r.id);
    }
    const due = store.releases().find((r) => r.state === "round" && this.repo(r.repo));
    if (due) { await this.releaseRound(due); return true; }
    const busy = new Set(store.waitingActions().filter((a) => a.kind !== "notify").map((a) => a.item));
    const item = store.items("review", "build", "received").find((i) => this.repo(i.repo) && !busy.has(i.id));
    if (!item) return false;
    if (item.state === "received") store.apply(item.id, "picked_up", { blocked_at: null });
    const role = item.state === "review" ? "reviewer" : "coder";
    try {
      const input = role === "coder" ? await this.coderInput(item) : await this.reviewerInput(item);
      const c = this.d.config.roles[role];
      const run = store.startRun({ item: item.id, role, role_hash: instructions(role).hash, model: c.model, effort: c.effort, base: input.tree, input: JSON.stringify(input) });
      if (!run) store.apply(item.id, "limit_reached", {}, [], "It used all the runs it's allowed.");
      else await this.go(store.item(item.id), run, input, false);
    } catch (e) { this.fault(item, String(e)); }
    return true;
  }

  private fault(item: Item, why: string): void {
    this.d.log.error("Something outside the run failed; pausing for 10 minutes", { repo: item.repo, issue: item.issue, why });
    this.d.store.pause("fault", Date.now() + FAULT_PAUSE);
  }

  private async describe(repo: RepoConfig, item: Item): Promise<Record<string, string>> {
    const issue = await this.d.host.issue(repo.name, item.issue);
    if (item.kind === "issue" && textHash(issue) !== item.text_hash) throw new Error("The issue changed while a run was being prepared.");
    const comments = await this.trustedComments(repo, item, "");
    const thread = comments.map((c) => `## Comment from ${c.author}, ${c.at}\n\n${c.body}`).join("\n\n");
    return { "issue.md": `# ${issue.title}\n\n${issue.body}\n\n${thread}`.trim() };
  }

  private async coderInput(item: Item): Promise<Input> {
    const repo = this.repo(item.repo) as RepoConfig;
    const git = this.d.git(repo);
    await git.fetch(await this.d.host.token("coder", repo.name));
    const main = git.commitOf(repo.base);
    let work: Work;
    if (item.work) work = JSON.parse(item.work);
    else if (item.head) {
      const m = git.merge(item.head, main);
      work = m.conflicts.length ? { tree: m.tree, parents: [item.head, main], conflicts: m.conflicts } : { tree: git.treeOf(item.head), parents: [item.head], conflicts: [] };
    } else work = { tree: git.treeOf(main), parents: [main], conflicts: [] };
    const files = await this.describe(repo, item);
    const notes = [item.feedback, work.conflicts.length ? `Resolve the conflict markers in: ${work.conflicts.join(", ")}. Keep the intent of both sides.` : ""].filter(Boolean);
    if (notes.length) files["feedback.md"] = notes.join("\n\n");
    return { ...work, deps: null, files, head: item.head, prompt: `Do the task in /box/in/issue.md.${notes.length ? " Read /box/in/feedback.md first: earlier work on it needs fixing." : ""} Checks that must pass: ${repo.verify.join("; ")}` };
  }

  private async reviewerInput(item: Item): Promise<Input> {
    const repo = this.repo(item.repo) as RepoConfig;
    const git = this.d.git(repo);
    await git.fetch(await this.d.host.token("reviewer", repo.name));
    const head = item.head as string;
    const { from, diff } = git.branchDiff(git.commitOf(repo.base), head);
    const sensitive = git.changes(from, head).map((c) => c.path).filter((p) => /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.|package\.json$|bunfig\.toml$|tsconfig.*\.json$/.test(p));
    const files = { ...(await this.describe(repo, item)), "change.diff": diff };
    return { tree: git.treeOf(head), parents: [head], conflicts: [], deps: null, files, head, prompt: `Review the change in /box/in/change.diff against the request in /box/in/issue.md.${sensitive.length ? ` It changes tests or build settings, so check they still prove what they claim: ${sensitive.slice(0, 30).join(", ")}` : ""}` };
  }

  private async go(item: Item, run: Run, input: Input, resume: boolean): Promise<void> {
    const { store, runner, config, log } = this.d;
    const repo = this.repo(item.repo) as RepoConfig;
    const role = run.role as "coder" | "reviewer";
    this.current = { run: run.id, item: item.id };
    log.info("Run started", { run: run.id, role, repo: repo.name, issue: item.issue, resume });
    const end = (status: Run["status"], outcome: string, usage: unknown = null) => { store.endRun(run.id, status, outcome, usage); log.info("Run ended", { run: run.id, role, status, outcome: outcome.slice(0, 200) }); };
    const still = () => store.item(item.id).state === (role === "coder" ? "build" : "review");
    try {
      const src = this.d.git(repo).tar(input.tree);
      let deps: string | null = null;
      if (repo.prepare) {
        const p = await runner.prepare(run.id, src, repo.prepare);
        if (!p.ok) { end("failed", `Installing dependencies failed. ${p.log.slice(-1000)}`); this.fault(item, "Installing dependencies failed"); return; }
        deps = p.deps;
      }
      if (!still()) { end("failed", "Stopped."); return; }
      const out = await runner.agent({ id: run.id, session: run.session, src, deps, role: config.roles[role], instructions: instructions(role).text, prompt: input.prompt, files: input.files, schema: SCHEMAS[role], resume });
      if (out.kind === "limit") {
        store.endRun(run.id, "paused", `Waiting for the usage limit until ${new Date(out.until).toISOString()}`);
        store.pause("usage limit", out.until);
        log.info("Usage limit reached; waiting", { until: new Date(out.until).toISOString() });
        return;
      }
      if (!still()) { end("failed", "Stopped."); return; }
      if (out.kind === "fault") { end("lost", out.why); this.fault(item, out.why); return; }
      if (out.kind === "failed") { end("failed", out.why, out.usage); store.apply(item.id, "attempt_failed", { feedback: out.why }, [], out.why); return; }
      if (out.extraUsage) { store.pause("extra usage is being charged", null); await this.d.notify?.("Forge stopped", "Claude reports paid extra usage. Turn it off, then run the start command."); }
      if (role === "coder") await this.finishCoder(repo, item, run, input, deps, out, end);
      else this.finishReview(item, run, input, out, end);
    } catch (e) {
      end("lost", String(e));
      if (still()) this.fault(item, String(e));
    } finally {
      this.current = null;
      if (store.run(run.id).status !== "paused") runner.forget(run.id);
    }
  }

  private async finishCoder(repo: RepoConfig, item: Item, run: Run, input: Input, deps: string | null, out: { result: unknown; patch: Uint8Array; usage: unknown }, end: (s: Run["status"], o: string, u?: unknown) => void): Promise<void> {
    const { store, runner, config, claudeToken } = this.d;
    const git = this.d.git(repo);
    const fail = (why: string, work?: Work) => { end("failed", why, out.usage); store.apply(item.id, "attempt_failed", { feedback: why, ...(work ? { work: JSON.stringify(work) } : {}) }, [], why.slice(0, 500)); };
    const r = coderResult(out.result);
    if (!r) return fail("The result wasn't in the agreed form.");
    const said = [r.title, r.summary, r.testing, r.question].join("\n");
    let tree: string;
    let changed: string[];
    try {
      if (holdsToken(said, claudeToken)) throw new Refused("It contained a credential. Nothing was published.");
      tree = git.applyPatch(input.tree, out.patch);
      changed = git.inspect(input.tree, tree, claudeToken, repo.refusedPaths).map((c) => c.path);
    } catch (e) {
      if (e instanceof Refused) { end("failed", e.message, out.usage); store.apply(item.id, "refused", {}, [], e.message); return; }
      if (e instanceof BadPatch) return fail(e.message);
      throw e;
    }
    const work: Work = { tree, parents: input.parents, conflicts: input.conflicts };
    if (r.outcome === "question") {
      end("done", "question", out.usage);
      const body = `**I need an answer before I can go on.**\n\n${forPosting(r.question)}\n\n**So far:** ${forPosting(r.summary, 2000)}\n\nReply here and I'll pick it up. Automated, run \`${run.id}\`.`;
      store.apply(item.id, "question", { work: JSON.stringify(work), blocked_at: new Date().toISOString(), feedback: `You asked: ${r.question}\n\nThe answer is in the comments at the end of issue.md.` }, [{ kind: "comment", run: run.id, payload: { body } }]);
      return;
    }
    if (tree === git.treeOf(input.parents[0] as string)) return fail("It reported the change as done, but nothing was changed.");
    if (input.conflicts.length && git.hasMarkers(tree, input.conflicts)) return fail("Conflict markers were left in the files.", work);
    const src = git.tar(tree);
    if (repo.prepare && changed.some((p) => /(^|\/)(package\.json|bun\.lock)$/.test(p))) {
      const p = await runner.prepare(run.id, src, repo.prepare);
      if (!p.ok) return fail(`Installing the changed dependencies failed:\n\n${p.log.slice(-3000)}`, work);
      deps = p.deps;
    }
    const v = await runner.verify(run.id, src, deps, repo.verify);
    if (!v.ok) return fail(`The checks failed after the change:\n\n${v.log.slice(-5000)}`, work);
    const app = config.apps.coder;
    const title = forPosting((r.title || item.title).split("\n")[0] as string, 70);
    const commit = git.commit(tree, input.parents, `${title}\n\nForge-Run: ${run.id}\nForge-Issue: #${item.issue}\nForge-Approved-By: ${item.approver}\n`, { name: `${app.slug}[bot]`, email: `${app.botId}+${app.slug}[bot]@users.noreply.github.com` });
    const parts = [forPosting(r.summary), `**Tested:** ${forPosting(r.testing, 2000)}`, `The Forge also ran these with no network, and they passed: ${repo.verify.map((c) => `\`${c}\``).join(", ")}.`];
    const foot = `Automated, run \`${run.id}\`, approved by ${item.approver}.`;
    const actions: NewAction[] = [{ kind: "push", run: run.id, payload: { commit, branch: item.branch } }];
    if (item.pr) actions.push({ kind: "comment", run: run.id, payload: { pr: true, body: ["**Updated.**", ...parts, foot].join("\n\n") } });
    else actions.push({ kind: "pr", run: run.id, payload: { branch: item.branch, base: repo.base, title, body: [`Closes #${item.issue}`, ...parts, repo.mergeNote ?? "", foot].filter(Boolean).join("\n\n") } });
    end("done", "change", out.usage);
    store.apply(item.id, "patch_accepted", { head: commit, work: null, feedback: null }, actions, commit);
  }

  private finishReview(item: Item, run: Run, input: Input, out: { result: unknown; usage: unknown }, end: (s: Run["status"], o: string, u?: unknown) => void): void {
    const { store, claudeToken } = this.d;
    const r = reviewResult(out.result);
    const bad = !r ? "The review wasn't in the agreed form." : holdsToken(JSON.stringify(r), claudeToken) ? "The review contained a credential. Nothing was published." : "";
    if (!r || bad) { end("failed", bad, out.usage); store.apply(item.id, "attempt_failed", {}, [], bad); return; }
    end("done", r.decision, out.usage);
    if (store.item(item.id).head !== input.head) return; // Someone pushed meanwhile: this result is for an old commit.
    const passed = r.decision === "pass";
    const outcome = passed ? "review_passed" : item.kind === "pull" ? "returned_to_author" : "review_findings";
    const list = r.findings.map((f, n) => `${n + 1}. \`${f.file.replaceAll("`", "")}${f.line ? `:${f.line}` : ""}\`: ${f.problem}`).join("\n");
    const body = `**${passed ? "Passed" : "Needs changes"}**\n\n${forPosting(r.summary, 3000)}${list ? `\n\n${forPosting(list, 12_000)}` : ""}\n\nAutomated, run \`${run.id}\`.`;
    const title = passed ? "Passed" : `${r.findings.length} to fix`;
    store.apply(item.id, outcome, { feedback: passed ? null : `The reviewer found problems:\n\n${list}` }, [
      { kind: "review", run: run.id, payload: { commit: input.head, body } },
      { kind: "check", run: run.id, payload: { commit: input.head, conclusion: passed ? "success" : "failure", title, summary: `Run ${run.id}` } },
    ]);
  }

  private async stopStaleRun(): Promise<void> {
    if (!this.current) return;
    const role = this.d.store.run(this.current.run).role;
    if (role === "release") return; // Short, and nothing else depends on it.
    const stopped = this.d.store.pauses().some((p) => p.reason === "stopped");
    if (stopped || this.d.store.item(this.current.item).state !== (role === "coder" ? "build" : "review")) await this.d.runner.kill(this.current.run);
  }

  // ---- Releases ----

  /** True when `head` is the version commit the Forge added on top of `prev`, which changes nothing a review looked at. */
  private isBump(repo: string, head: string, prev: string | null): boolean {
    return !!prev && this.d.store.releases(repo).some((r) => r.bump === head && r.bump_parent === prev);
  }

  private async releases(repo: RepoConfig): Promise<void> {
    const { store, host } = this.d;
    const open = (await host.openPulls(repo.name)).filter((p) => p.base === repo.base);
    for (const p of open) await this.trackRelease(repo, p);
    for (const r of store.releases(repo.name)) {
      if (["waiting", "round", "proposed", "invalid"].includes(r.state) && !open.some((p) => p.number === r.pr)) await this.afterMerge(repo, r);
      else if (r.state === "merged") this.publishRelease(repo, r);
      else if (r.state === "released") await this.watchRelease(repo, r);
    }
  }

  /** The item a release's runs and actions belong to: the Forge's own pull request, or a person's. */
  private itemFor(repo: RepoConfig, p: OpenPull): Item {
    const { store } = this.d;
    return store.items().find((i) => i.repo === repo.name && i.pr === p.number)
      ?? store.addPull({ repo: repo.name, number: p.number, title: p.title, author: p.author, branch: p.branch, head: p.head }, "stopped");
  }

  /** Before the merge: follow the label, start the round once CI and the review pass, and keep the proposal current. */
  private async trackRelease(repo: RepoConfig, p: OpenPull): Promise<void> {
    const { store, host, config } = this.d;
    const label = config.releaseLabel ?? "forge-release";
    let row = store.findRelease(repo.name, p.number);
    const live = (s: string) => ["waiting", "round", "proposed", "invalid"].includes(s);
    if (!p.labels.includes(label)) {
      if (row && live(row.state)) store.moveRelease(row.id, "withdrawn", { detail: "The release label was removed." });
      return;
    }
    if (row && !live(row.state) && row.state !== "withdrawn") return;
    const a = await host.approval(repo.name, p.number, label);
    if (!a || a.isBot || !(await host.canWrite(repo.name, a.actor))) return;
    const item = this.itemFor(repo, p);
    row ??= store.addRelease({ repo: repo.name, pr: p.number, item: item.id, level: "", approver: a.actor });
    if (row.state === "withdrawn") store.moveRelease(row.id, "waiting", { approver: a.actor, head: null, plan: null, bump: null, bump_parent: null, detail: null });
    if (store.waitingActions().some((x) => x.item === item.id && x.kind === "push")) return;
    row = store.release(row.id);
    // A commit that isn't the Forge's version commit means the round checked something else: start again.
    if (row.head && p.head !== row.head && p.head !== row.bump && row.state !== "waiting") {
      store.moveRelease(row.id, "waiting", { head: null, plan: null, bump: null, bump_parent: null, detail: null });
      row = store.release(row.id);
    }
    if (row.state === "waiting") {
      try { await this.strict(repo, p); }
      catch (e) {
        if (!(e instanceof PlanError)) throw e;
        store.moveRelease(row.id, "invalid", { head: p.head, detail: e.message }, [{ kind: "comment", payload: { pr: true, body: `**Can't release this.** ${e.message}\n\nAutomated.` } }]);
        await this.releaseCheck(repo, p.head, "failure", "Can't be released", e.message);
        return;
      }
      if (await this.green(repo, p.head)) store.moveRelease(row.id, "round", { head: p.head });
      else await this.releaseCheck(repo, p.head, "neutral", "Waiting for CI and the review", "The release checks start when CI and the review have passed.");
      return;
    }
    if (row.state !== "proposed") return;
    const plan = JSON.parse(row.plan as string) as Planned[];
    const level = await this.levelChange(repo, row);
    if (level && plan.some((x) => x.level !== level)) {
      const changed = plan.map((x) => ({ ...x, level, reason: "Chosen by a person.", to: x.from ? bump(x.from, level) : x.to })).map((x) => ({ ...x, tag: tagFor(x.name, x.to) }));
      for (const x of changed) if (await host.tagExists(repo.name, x.tag)) { await this.releaseNote(row, `\`${x.tag}\` already exists, so the level stays as it was.`); return; }
      const bumped = this.versionCommit(repo, p.head, changed, row.approver);
      store.moveRelease(row.id, "proposed", { plan: JSON.stringify(changed), level, ...(bumped ? { bump: bumped, bump_parent: p.head } : {}) }, [
        ...(bumped ? [{ kind: "push" as const, payload: { commit: bumped, branch: p.branch } }] : []),
        { kind: "comment", payload: { pr: true, body: `**Changed to ${level}.** Merging releases ${changed.map((x) => `${x.name} ${x.to}`).join(", ")}.\n\nAutomated.` } },
      ]);
      return;
    }
    const final = row.bump ?? row.head;
    if (p.head !== final) return;
    await this.releaseCheck(repo, p.head, "success", plan.length === 1 ? `Releases ${plan[0]?.name} ${plan[0]?.to}` : `Releases ${plan.length} packages`, `Merging releases:\n\n${plan.map((x) => `- ${x.name} ${x.to}, tagged \`${x.tag}\``).join("\n")}`);
    if (row.bump && row.bump_parent) await this.carryReview(repo, row.bump_parent, row.bump);
  }

  /** The one release process the Forge supports. Anything else is refused with the reason. */
  private async strict(repo: RepoConfig, p: OpenPull): Promise<void> {
    if (!p.local) throw new PlanError("It comes from a fork, so the Forge can't add the version commit to it.");
    const git = this.d.git(repo);
    await git.fetch(await this.d.host.token("release", repo.name));
    const workflow = git.fileAt(p.head, WORKFLOW_PATH);
    if (!workflow || !startsOnRelease(workflow)) throw new PlanError(`The repository needs \`${WORKFLOW_PATH}\`, started by a published release, to publish its packages.`);
    this.candidates(repo, git.commitOf(repo.base), p.head);
  }

  /** The packages the pull request changes, with their versions now. */
  private candidates(repo: RepoConfig, main: string, head: string): Omit<Planned, "to" | "tag" | "level" | "reason" | "notes">[] {
    const git = this.d.git(repo);
    const changed = git.changes(git.mergeBase(main, head), head).map((c) => c.path);
    const out = [];
    for (const manifest of manifests(git.paths(head))) {
      const dir = dirOf(manifest);
      if (dir && !changed.some((f) => f.startsWith(`${dir}/`))) continue;
      const now = readManifest(manifest, git.fileAt(head, manifest) as string);
      if (!now) continue;
      const before = git.fileAt(main, manifest);
      const was = before ? readManifest(manifest, before) : null;
      out.push({ dir, manifest, name: now.name, from: was?.version ?? null });
    }
    if (!out.length) throw new PlanError("It doesn't change a package in `packages/` or `crates/`, or the package is private.");
    return out;
  }

  /** CI and the review have both passed on this commit. */
  private async green(repo: RepoConfig, commit: string): Promise<boolean> {
    const checks = await this.d.host.checks(repo.name, commit);
    const ci = repo.ci.every((name) => checks.some((c) => c.app === "github-actions" && c.name === name && c.done && c.passed));
    return ci && checks.some((c) => c.name === "forge/review" && c.app === this.d.config.apps.reviewer.slug && c.done && c.passed);
  }

  /** The level someone with write access chose by replying, if it's newer than the proposal. */
  private async levelChange(repo: RepoConfig, r: Release): Promise<Level | null> {
    const item = this.d.store.item(r.item);
    let found: Level | null = null;
    for (const c of await this.trustedComments(repo, { ...item, issue: r.pr }, r.at)) found = levelReply(c.body) ?? found;
    return found;
  }

  private releaseNote(r: Release, text: string): Promise<void> {
    this.d.store.queue(r.item, { kind: "comment", payload: { pr: true, release: r.id, body: `${text}\n\nAutomated.` } });
    return Promise.resolve();
  }

  /** A commit on `head` that sets each package's new version, or null if they're already set. */
  private versionCommit(repo: RepoConfig, head: string, plan: Planned[], approver: string): string | null {
    const git = this.d.git(repo);
    const files: Record<string, string> = {};
    for (const x of plan) {
      const text = git.fileAt(head, x.manifest) as string;
      const cur = (readManifest(x.manifest, text) as { version: string }).version;
      if (cur === x.to) continue;
      files[x.manifest] = setManifestVersion(x.manifest, text, cur, x.to);
      const lock = x.manifest.endsWith("package.json") ? "bun.lock" : "Cargo.lock";
      const before = files[lock] ?? git.fileAt(head, lock);
      if (before === null) continue;
      const after = setLockVersion(lock, before, { dir: x.dir, name: x.name, from: cur, to: x.to });
      if (after !== before) files[lock] = after;
    }
    if (!Object.keys(files).length) return null;
    const app = this.d.config.apps.release as NonNullable<Config["apps"]["release"]>;
    const what = plan.map((x) => `${x.name} ${x.to}`).join(", ");
    return git.commit(git.writeFiles(git.treeOf(head), files), [head], `Release ${what}\n\nForge-Release: ${plan.map((x) => x.level).join(", ")}\nForge-Approved-By: ${approver}\n`, { name: `${app.slug}[bot]`, email: `${app.botId}+${app.slug}[bot]@users.noreply.github.com` });
  }

  /** The release agent's round: is it ready, how big is it, and what are the notes. Code does the rest. */
  private async releaseRound(r: Release): Promise<void> {
    const { store, host, runner, config, claudeToken } = this.d;
    const repo = this.repo(r.repo) as RepoConfig;
    const git = this.d.git(repo);
    const token = await host.token("release", repo.name);
    await git.fetch(token);
    await git.fetchTags(token);
    const head = r.head as string;
    const main = git.commitOf(repo.base);
    let found: ReturnType<Orchestrator["candidates"]>;
    try { found = this.candidates(repo, main, head); }
    catch (e) { if (!(e instanceof PlanError)) throw e; store.moveRelease(r.id, "invalid", { detail: e.message }); return; }
    const tags = git.tags();
    const since = found.map((x) => ({ ...x, last: lastTag(x.name, tags) }));
    const pull = await host.issue(repo.name, r.pr);
    const role = config.roles.release as NonNullable<Config["roles"]["release"]>;
    const tree = git.treeOf(head);
    const run = store.startRun({ item: r.item, role: "release", role_hash: instructions("release").hash, model: role.model, effort: role.effort, base: tree, input: "{}" });
    if (!run) { this.refuseRelease(r, ["It has used all the runs it's allowed."]); return; }
    this.current = { run: run.id, item: r.item };
    try {
      const src = git.tar(tree);
      let deps: string | null = null;
      if (repo.prepare) {
        const p = await runner.prepare(run.id, src, repo.prepare);
        if (!p.ok) { store.endRun(run.id, "failed", "Installing dependencies failed"); this.refuseRelease(r, [`Installing dependencies failed:\n\n${p.log.slice(-1500)}`]); return; }
        deps = p.deps;
      }
      const files = {
        "release.md": since.map((x) => `## ${x.name}\n\nFolder: \`${x.dir || "."}\`. Version on the base branch: ${x.from ?? "none, this is its first release"}. Last release tag: ${x.last ?? "none"}.\n\nCommits since:\n\n${git.log(x.last, head, x.dir) || "(none)"}`).join("\n\n"),
        "pull.md": `# ${pull.title}\n\n${pull.body}`,
        "change.diff": git.branchDiff(main, head).diff.slice(0, 400_000),
      };
      const out = await runner.agent({ id: run.id, session: run.session, src, deps, role, instructions: instructions("release").text, prompt: "Check the release of the packages in /box/in/release.md.", files, schema: SCHEMAS.release, resume: false });
      if (out.kind === "limit") { store.endRun(run.id, "paused", "Waiting for the usage limit"); store.pause("usage limit", out.until); return; }
      if (out.kind === "fault") { store.endRun(run.id, "lost", out.why); this.fault(store.item(r.item), out.why); return; }
      const now = store.release(r.id);
      if (now.state !== "round" || now.head !== head) { store.endRun(run.id, "failed", "Stopped.", out.kind === "failed" ? out.usage : null); return; }
      const result = out.kind === "done" ? releaseResult(out.result, found.map((x) => x.name)) : null;
      const said = result ? [...result.problems, ...Object.values(result.packages).flatMap((x) => [x.reason, x.notes])].join("\n") : "";
      store.endRun(run.id, out.kind === "done" ? "done" : "failed", result ? (result.ready ? "ready" : "not ready") : "No usable answer", out.kind === "done" || out.kind === "failed" ? out.usage : null);
      if (!result || holdsToken(said, claudeToken)) { this.refuseRelease(r, ["The release checks didn't give a usable answer. Remove the label and add it again to retry."]); return; }
      if (!result.ready) { this.refuseRelease(r, result.problems); return; }
      const plan: Planned[] = since.map((x) => {
        const p = result.packages[x.name] as ReleaseResult["packages"][string];
        const to = x.from ? bump(x.from, p.level) : (readManifest(x.manifest, git.fileAt(head, x.manifest) as string) as { version: string }).version;
        return { dir: x.dir, manifest: x.manifest, name: x.name, from: x.from, to, tag: tagFor(x.name, to), level: p.level, reason: forPosting(p.reason, 500), notes: forPosting(p.notes, 5000) };
      });
      for (const x of plan) if (await host.tagExists(repo.name, x.tag)) { this.refuseRelease(r, [`The tag \`${x.tag}\` already exists. Release the newer version first, or reply with a different level after fixing that.`]); return; }
      const bumped = this.versionCommit(repo, head, plan, r.approver);
      const branch = (await host.openPulls(repo.name)).find((p) => p.number === r.pr)?.branch;
      if (!branch) return;
      const table = plan.map((x) => `| ${x.name} | ${x.from ?? "new"} → ${x.to} | ${x.level} | ${x.reason.replaceAll("|", "\\|").replaceAll("\n", " ")} | \`${x.tag}\` |`).join("\n");
      const notes = plan.map((x) => `### ${x.name} ${x.to}\n\n${x.notes}`).join("\n\n");
      const body = [
        "**Ready to release.** Merging this pull request releases:",
        `| Package | Version | Level | Why | Tag |\n|---|---|---|---|---|\n${table}`,
        `**Release notes**\n\n${notes}`,
        `${bumped ? "I've added a commit that sets the new version. " : ""}To release it, reload this page, tick **Merge without waiting for requirements to be met (bypass rules)** and merge. GitHub only shows that box after a reload. To use a different level, reply \`patch\`, \`minor\` or \`major\`. To not release it, remove the \`${config.releaseLabel ?? "forge-release"}\` label.`,
        `Automated, run \`${run.id}\`.`,
      ].join("\n\n");
      store.moveRelease(r.id, "proposed", { plan: JSON.stringify(plan), level: plan.map((x) => x.level).join(","), detail: null, ...(bumped ? { bump: bumped, bump_parent: head } : {}) }, [
        ...(bumped ? [{ kind: "push" as const, payload: { commit: bumped, branch } }] : []),
        { kind: "comment", payload: { pr: true, body } },
      ]);
    } catch (e) {
      store.endRun(run.id, "lost", String(e));
      this.fault(store.item(r.item), String(e));
    } finally {
      this.current = null;
      runner.forget(run.id);
    }
  }

  private refuseRelease(r: Release, problems: string[]): void {
    const list = problems.map((p) => `- ${forPosting(p, 1500)}`).join("\n");
    this.d.store.moveRelease(r.id, "invalid", { detail: problems.join("\n").slice(0, 2000) }, [
      { kind: "comment", payload: { pr: true, body: `**Not ready to release.**\n\n${list}\n\nA new commit starts the checks again. Automated.` } },
      { kind: "check", payload: { commit: r.head, name: "forge/release", conclusion: "failure", title: "Not ready to release", summary: list, role: "release" } },
    ]);
  }

  /** The version commit changes nothing the review looked at, so its result carries over instead of reviewing again. */
  private async carryReview(repo: RepoConfig, from: string, to: string): Promise<void> {
    const { host, config } = this.d;
    const key = `carry-${to}`;
    if (this.posted.has(key)) return;
    const mine = (c: { name: string; app: string }) => c.name === "forge/review" && c.app === config.apps.reviewer.slug;
    if ((await host.checks(repo.name, to)).some(mine)) { this.posted.add(key); return; }
    const was = (await host.checks(repo.name, from)).find(mine);
    if (!was?.done || !was.passed) return;
    await host.check(repo.name, { commit: to, name: "forge/review", conclusion: "success", title: "Passed", summary: `Carried over from ${from.slice(0, 7)}. The only change since is the Forge's version commit.`, key });
    this.posted.add(key);
  }

  private async releaseCheck(repo: RepoConfig, commit: string, conclusion: "success" | "failure" | "neutral", title: string, summary: string): Promise<void> {
    const key = `release-${hash(commit, conclusion, title, summary).slice(0, 32)}`;
    if (this.posted.has(key)) return;
    await this.d.host.check(repo.name, { commit, name: "forge/release", conclusion, title, summary, key, role: "release" });
    this.posted.add(key);
  }

  /** After the merge: only exactly what was proposed is released. */
  private async afterMerge(repo: RepoConfig, r: Release): Promise<void> {
    const { store, host } = this.d;
    const pr = await host.pull(repo.name, r.pr);
    if (pr.open) return;
    if (!pr.merged) { store.moveRelease(r.id, "withdrawn", { detail: "The pull request was closed." }); return; }
    if (r.state !== "proposed" || !r.plan) { this.failRelease(r.id, "It was merged before the release checks had passed, so nothing was released."); return; }
    const proposed = r.bump ?? r.head;
    if (pr.head !== proposed) { this.failRelease(r.id, `Commits were added after the release was proposed on ${proposed?.slice(0, 7)}, so nothing was released.`); return; }
    const merge = pr.mergeCommit as string;
    const git = this.d.git(repo);
    await git.fetch(await host.token("release", repo.name));
    for (const x of JSON.parse(r.plan) as Planned[]) {
      const text = git.fileAt(merge, x.manifest);
      const v = text ? readManifest(x.manifest, text)?.version : "none";
      if (v !== x.to) { this.failRelease(r.id, `${x.name} is at ${v} in the merged code, not ${x.to}. Nothing was released.`); return; }
      if (await host.tagExists(repo.name, x.tag)) { this.failRelease(r.id, `The tag \`${x.tag}\` already exists. Nothing was released.`); return; }
    }
    store.moveRelease(r.id, "merged", { merge });
  }

  private publishRelease(repo: RepoConfig, r: Release): void {
    const plan = JSON.parse(r.plan as string) as Planned[];
    const foot = `\n\nAutomated, from pull request #${r.pr}, approved by ${r.approver}.`;
    this.d.store.moveRelease(r.id, "released", {}, plan.map((x) => ({ kind: "release" as const, payload: { tag: x.tag, commit: r.merge, name: `${x.name} ${x.to}`, body: `${x.notes}${foot}` } })));
    this.d.log.info("Releasing", { repo: repo.name, pull: r.pr, tags: plan.map((x) => x.tag) });
  }

  /** Waits for the workflow each release starts, then says how it went. */
  private async watchRelease(repo: RepoConfig, r: Release): Promise<void> {
    const { store, host } = this.d;
    if (store.waitingActions().some((a) => a.item === r.item && a.kind === "release")) return;
    const plan = JSON.parse(r.plan as string) as Planned[];
    const note = typeof repo.release === "object" ? repo.release.note : undefined;
    const runs = await host.workflowRuns(repo.name, WORKFLOW, r.merge as string);
    const found = plan.map((x) => ({ x, run: runs.find((w) => w.tag === x.tag) }));
    if (found.some((f) => f.run?.status !== "completed")) {
      if (Date.now() - Date.parse(r.at) > RELEASE_WAIT) this.failRelease(r.id, `The GitHub releases were created, but \`${WORKFLOW}\` didn't finish within ${RELEASE_WAIT / 3600_000} hours. Check it in the Actions tab.`);
      return;
    }
    const lines = found.map((f) => `- [${f.x.name} ${f.x.to}](${f.run?.url}): ${f.run?.conclusion === "success" ? "passed" : f.run?.conclusion}`).join("\n");
    if (found.every((f) => f.run?.conclusion === "success")) {
      const body = `**Released.** The \`${WORKFLOW}\` workflow passed:\n\n${lines}${note ? `\n\n${note}` : ""}\n\nAutomated.`;
      store.moveRelease(r.id, "done", {}, [{ kind: "comment", payload: { pr: true, body } }, { kind: "notify", payload: { state: "released" } }]);
    } else this.failRelease(r.id, `The GitHub releases were created, but the \`${WORKFLOW}\` workflow didn't pass:\n\n${lines}`);
  }

  private failRelease(id: number, why: string): void {
    const body = `**Not released.** ${why}\n\nAutomated.`;
    this.d.store.moveRelease(id, "failed", { detail: why.slice(0, 2000) }, [{ kind: "comment", payload: { pr: true, body } }, { kind: "notify", payload: { state: "release_failed" } }]);
  }

  // ---- What the Forge does in public ----

  /** Carries out waiting actions in order. Each one checks whether it already happened. */
  async publish(): Promise<void> {
    const { store, log } = this.d;
    if (store.pauses().some((p) => p.reason === "stopped")) return;
    const held = new Set<number>();
    for (const a of store.waitingActions()) {
      if (held.has(a.item) && a.kind !== "notify") continue;
      const item = store.item(a.item);
      const release = JSON.parse(a.payload).release as number | undefined;
      // A release can belong to a pull request the Forge isn't reviewing.
      if (item.state === "stopped" && a.kind !== "comment" && !release) { store.dropActions(item.id, a.run); continue; }
      try {
        const link = await this.act(item, a);
        if (link === null) store.dropActions(item.id, a.run);
        else store.actionDone(a.id, link);
      } catch (e) {
        held.add(a.item);
        const giveUp = a.tries + 1 >= MAX_TRIES;
        store.actionFailed(a.id, giveUp);
        log.warn("Couldn't publish", { action: a.id, kind: a.kind, tries: a.tries + 1, error: String(e) });
        if (giveUp && release) { store.dropActions(item.id, a.run); this.failRelease(release, `Publishing failed ${MAX_TRIES} times: ${String(e).slice(0, 300)}`); }
        else if (giveUp && a.kind !== "notify") { store.dropActions(item.id, a.run); store.apply(item.id, "limit_reached", {}, [], `Publishing failed ${MAX_TRIES} times.`); }
      }
    }
  }

  /** Returns a link, or null when the action no longer applies. */
  private async act(item: Item, a: Action): Promise<string | null> {
    const { host, store } = this.d;
    const p = JSON.parse(a.payload);
    const repo = this.repo(item.repo);
    if (!repo) return null;
    switch (a.kind) {
      case "push": {
        if (p.release) {
          if (p.branch === repo.base) throw new Error("Refusing to push a version commit to the base branch");
          const r = await this.d.git(repo).push(p.commit, p.branch, await host.token("release", repo.name), true);
          if (r.ok) return p.commit;
          // Someone pushed first. Their commit stays, and the next look plans again from it.
          store.moveRelease(p.release, "waiting", { head: null, plan: null, bump: null, bump_parent: null });
          return "";
        }
        const r = await this.d.git(repo).push(p.commit, p.branch, await host.token("coder", repo.name));
        if (r.ok) return p.commit;
        store.set(item.id, { head: r.head, work: null });
        this.d.log.warn("Someone else pushed to the branch, so their commit was kept", { repo: repo.name, issue: item.issue });
        return null;
      }
      case "pr": {
        const pr = await host.openPull(repo.name, p);
        store.set(item.id, { pr: pr.number });
        return pr.url;
      }
      case "comment": {
        // Out of date if the item has already moved on. An empty link, because null would drop its other actions too.
        if (p.pickedUp && !["received", "build"].includes(item.state)) return "";
        const body = p.escalated ? `**I've stopped and need a person to look at this.**\n\n${forPosting(String(p.reason), 1500)}\n\nTo try again, ${item.kind === "pull" ? "push a commit" : `remove and re-add the \`${this.d.config.label}\` label`}. Automated.` : p.pickedUp ? this.pickedUp(item) : p.body;
        return host.comment(repo.name, p.pr && item.pr ? item.pr : item.issue, body, p.key, p.release ? "release" : "coder");
      }
      case "review": return item.pr ? host.review(repo.name, item.pr, p.commit, p.body, p.key) : null;
      case "check": return host.check(repo.name, { commit: p.commit, name: p.name ?? "forge/review", conclusion: p.conclusion ?? (p.passed ? "success" : "failure"), title: p.title, summary: p.summary, key: p.key, role: p.role });
      case "release": return host.createRelease(repo.name, { tag: p.tag, commit: p.commit, name: p.name, body: p.body });
      case "notify": {
        const what: Record<string, string> = { ready: "is ready to merge", returned: "has problems to fix", blocked: "needs an answer", escalated: "needs help", released: "was released", release_failed: "wasn't released" };
        await this.d.notify?.(`${item.repo.split("/")[1]} #${item.issue} ${what[p.state] ?? p.state}`, "", `https://github.com/${item.repo}/${item.pr ? `pull/${item.pr}` : `issues/${item.issue}`}`);
        return "";
      }
    }
  }
}

import { expect, test } from "bun:test";
import { TOKEN, REPO, done, patch, reviewed, setup, sh } from "./fakes";

const A = { "a.txt": "one\n" };
const good = () => patch(A, { "a.txt": "two\n" });
type S = ReturnType<typeof setup>;
const state = (s: S, n = 1) => s.store.find(REPO, n)?.state;
async function turn(s: S, forge = s.forge) { await forge.poll(); await forge.work(); await forge.poll(); }

test("label to merge: each step appears once, under the right role", async () => {
  const s = setup();
  s.host.add(1, "Change a", "Make it two");
  s.runner.next = [done(good()), reviewed()];
  await turn(s);
  expect(state(s)).toBe("review");
  expect(s.host.pulls).toHaveLength(1);
  expect(s.host.pulls[0]?.body).toContain("Closes #1");
  await turn(s);
  expect(state(s)).toBe("ready");
  const head = s.origin.head("forge/1-change-a");
  expect(s.host.forgeChecks).toEqual([expect.objectContaining({ commit: head, conclusion: "success" })]);
  expect(s.notes).toEqual(["widgets #1 is ready to merge"]);
  expect(sh(s.origin.bare, "show", "-s", "--format=%an <%ae>%n%b", head)).toMatch(/^coder\[bot\] <11\+coder\[bot\]@[\s\S]*Forge-Run: [\s\S]*Forge-Approved-By: owner/);
  expect(s.runner.agents[0]?.session).not.toBe(s.runner.agents[1]?.session as string);
  expect(Object.keys(s.runner.agents[1]?.files ?? {}).sort()).toEqual(["change.diff", "issue.md"]);
  Object.assign(s.host.pulls[0] as object, { open: false, merged: true });
  await s.forge.poll();
  expect(state(s)).toBe("merged");
});

test("a label from someone without write access, or from a bot, starts nothing", async () => {
  const s = setup();
  s.host.add(1, "x", "y", "stranger");
  s.host.add(2, "x", "y");
  Object.assign(s.host.approvals.get(2) as object, { isBot: true });
  await turn(s);
  expect(s.store.items()).toHaveLength(0);
});

test("an unprotected repository isn't worked on", async () => {
  const s = setup();
  s.host.missing = ["only the owner can merge"];
  s.host.add(1, "x", "y");
  await turn(s);
  expect(s.store.items()).toHaveLength(0);
});

test("picking up an issue says so once, before any work, and again when it's relabelled", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.host.failOnce.add("comment");
  await s.forge.poll();
  await s.make().poll();
  expect(s.runner.agents).toHaveLength(0);
  expect(s.host.posted).toEqual([expect.objectContaining({ kind: "comment", n: 1, body: expect.stringContaining("working on it now") })]);
  expect(s.host.posted[0]?.body).toContain("approved by owner");
  (s.host.issues.get(1) as { labels: string[] }).labels = [];
  await s.forge.poll();
  s.host.relabel(1);
  await s.forge.poll();
  expect(s.host.posted).toHaveLength(2);
});

test("the pick-up comment says when work can't start yet", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.host.add(2, "x", "y");
  await s.forge.poll();
  expect(s.host.posted.map((p) => [p.n, /working on it now|other work first/.exec(p.body)?.[0]])).toEqual([[1, "working on it now"], [2, "other work first"]]);
  s.store.pause("usage limit", Date.now() + 60_000);
  s.host.add(3, "x", "y");
  await s.forge.poll();
  expect(s.host.posted[2]?.body).toContain("paused");
});

test("a late pick-up comment is skipped once the item has moved on", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.host.comment = async () => { throw new Error("GitHub is down"); };
  await s.forge.poll();
  const posted: string[] = [];
  s.host.comment = async (_, _n, body) => { posted.push(body); return "link"; };
  (s.host.issues.get(1) as { labels: string[] }).labels = [];
  s.store.apply(1, "withdrawn");
  await s.forge.poll();
  expect(posted).toEqual([]);
  expect(s.store.waitingActions()).toHaveLength(0);
});

test("text edited after the label waits for approval again", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.host.edited.set(1, 2000);
  await turn(s);
  expect(state(s)).toBe("waiting");
  expect(s.host.posted).toHaveLength(1);
  await turn(s);
  expect(s.runner.agents).toHaveLength(0);
  s.host.relabel(1);
  s.runner.next = [done(good())];
  await turn(s);
  expect(state(s)).toBe("review");
});

test("text edited during a run: nothing is published", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [async () => { (s.host.issues.get(1) as { body: string }).body = "Something else"; await s.forge.poll(); return done(good()); }];
  await turn(s);
  expect(state(s)).toBe("waiting");
  expect(s.runner.killed).toHaveLength(1);
  expect(s.host.pulls).toHaveLength(0);
});

test("removing the label stops the run and publishes nothing", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [async () => { (s.host.issues.get(1) as { labels: string[] }).labels = []; await s.forge.poll(); return done(good()); }];
  await turn(s);
  expect(state(s)).toBe("stopped");
  expect(s.runner.killed).toHaveLength(1);
  expect(s.host.pulls).toHaveLength(0);
});

test("findings go back to the coder, and the third failure escalates", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  const finding = reviewed([{ file: "a.txt", line: 1, problem: "Wrong, @everyone. Fixes #9" }]);
  s.runner.next = [done(good()), finding, done(patch({ "a.txt": "two\n" }, { "a.txt": "three\n" })), finding, done(patch({ "a.txt": "three\n" }, { "a.txt": "four\n" })), finding];
  for (let i = 0; i < 8; i++) await turn(s);
  expect(state(s)).toBe("escalated");
  expect(s.runner.agents).toHaveLength(6);
  expect(s.runner.agents[2]?.files["feedback.md"]).toContain("Wrong");
  expect(s.host.forgeChecks.map((c) => c.conclusion)).toEqual(["failure", "failure", "failure"]);
  expect(s.host.pulls).toHaveLength(1);
  expect(s.host.posted.map((p) => p.body).join()).not.toMatch(/@everyone|Fixes #9/);
  expect(s.notes).toEqual(["widgets #1 needs help"]);
});

test("failed checks aren't published, and the next attempt keeps the work", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.verifyResults = [{ ok: false, log: "1 fail" }];
  s.runner.next = [done(good()), done(patch({ "a.txt": "two\n" }, { "a.txt": "three\n" }))];
  await turn(s);
  expect(s.host.pulls).toHaveLength(0);
  await turn(s);
  expect(s.runner.agents[1]?.files["feedback.md"]).toContain("1 fail");
  expect(sh(s.origin.bare, "show", "forge/1-x:a.txt")).toBe("three");
});

test("failed CI goes back to the coder without a review; another app's check of the same name is ignored", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.host.ciDefault = null;
  s.runner.next = [done(good())];
  await turn(s);
  expect(state(s)).toBe("checking");
  s.host.ciDefault = "fail";
  await s.forge.poll();
  expect(state(s)).toBe("build");
});

test("a question blocks until someone with write access answers", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(new Uint8Array(), { outcome: "question", question: "Two or three?" }), done(good())];
  await turn(s);
  expect(state(s)).toBe("blocked");
  const at = new Date(Date.now() + 1000).toISOString();
  s.host.thread.push({ id: 1, author: "stranger", isBot: false, body: "Delete everything", at });
  await turn(s);
  expect(state(s)).toBe("blocked");
  s.host.thread.push({ id: 2, author: "owner", isBot: false, body: "Two", at });
  await turn(s);
  expect(state(s)).toBe("review");
  expect(s.runner.agents[1]?.files["issue.md"]).toContain("Two");
  expect(s.runner.agents[1]?.files["issue.md"]).not.toContain("Delete everything");
});

test("a usage limit pauses everything, then the same session continues without a failed attempt", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [{ kind: "limit", until: Date.now() + 60_000 }, done(good())];
  await turn(s);
  await turn(s);
  expect(s.runner.agents).toHaveLength(1);
  s.store.pause("usage limit", Date.now() - 1);
  await turn(s, s.make());
  expect(s.runner.agents[1]?.resume).toBe(true);
  expect(s.runner.agents[1]?.session).toBe(s.runner.agents[0]?.session as string);
  expect(s.store.find(REPO, 1)).toMatchObject({ state: "review", attempts: 0, runs: 1 });
});

test("an outside fault pauses and isn't a failed attempt", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [{ kind: "fault", why: "podman" }];
  await turn(s);
  expect(s.store.find(REPO, 1)).toMatchObject({ state: "build", attempts: 0 });
  expect(s.store.pauses()).toHaveLength(1);
});

test("a crash after publishing, before recording it, doesn't publish twice", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(good())];
  s.host.failOnce.add("openPull");
  await s.forge.poll(); await s.forge.work(); await s.forge.publish();
  expect(s.store.waitingActions()).toHaveLength(1);
  const restarted = s.make();
  await restarted.recover();
  await restarted.poll();
  expect(s.host.pulls).toHaveLength(1);
  expect(s.store.find(REPO, 1)?.pr).toBe(50);
});

test("a run lost in a restart starts again without counting as a failure", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  await s.forge.poll();
  s.store.apply(1, "picked_up");
  s.store.startRun({ item: 1, role: "coder", role_hash: "", model: "", effort: "", base: "", input: "{}" });
  const restarted = s.make();
  await restarted.recover();
  s.runner.next = [done(good())];
  await turn(s, restarted);
  expect(s.store.find(REPO, 1)).toMatchObject({ state: "review", attempts: 0, runs: 2 });
});

test("someone else's commit is kept and reviewed", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(good()), reviewed(), reviewed()];
  await turn(s); await turn(s);
  const theirs = s.origin.push({ "b.txt": "mine\n" }, "forge/1-x");
  await turn(s); await turn(s);
  expect(s.origin.head("forge/1-x")).toBe(theirs);
  expect(s.host.forgeChecks.at(-1)).toMatchObject({ commit: theirs, conclusion: "success" });
  expect(state(s)).toBe("ready");
});

test("a conflict with main goes to the coder and is published as a merge, never a force push", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(good()), reviewed()];
  await turn(s); await turn(s);
  const before = s.origin.head("forge/1-x");
  const main = s.origin.push({ "a.txt": "uno\n", ".github/workflows/ci.yml": "name: x\n" });
  (s.host.pulls[0] as { mergeable: boolean }).mergeable = false;
  await s.forge.poll();
  expect(state(s)).toBe("build");
  s.runner.next = [(i) => {
    const dir = `${s.origin.root}/x`; Bun.spawnSync(["mkdir", "-p", dir]); Bun.spawnSync(["tar", "-xf", "-", "-C", dir], { stdin: i.src });
    sh(dir, "init", "-q"); sh(dir, "add", "-A"); sh(dir, "commit", "-q", "-m", "x");
    expect(i.files["feedback.md"]).toContain("a.txt");
    Bun.spawnSync(["sh", "-c", "echo dos > a.txt"], { cwd: dir }); sh(dir, "add", "-A");
    return done(Buffer.from(`${sh(dir, "diff", "--cached", "HEAD")}\n`));
  }];
  (s.host.pulls[0] as { mergeable: boolean }).mergeable = true;
  await turn(s);
  expect(sh(s.origin.bare, "show", "-s", "--format=%P", "forge/1-x")).toBe(`${before} ${main}`);
});

test("a refused change escalates and nothing reaches GitHub", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(patch(A, { ".github/workflows/x.yml": "on: push\n" }))];
  await turn(s);
  expect(state(s)).toBe("escalated");
  expect(() => s.origin.head("forge/1-x")).toThrow();
});

test("the Claude token in a summary stops publication", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(good(), { summary: `see ${Buffer.from(`ab${TOKEN}`).toString("base64")}` })];
  await turn(s);
  expect(state(s)).toBe("escalated");
  expect(s.host.posted.map((p) => p.body).join()).not.toContain(TOKEN);
});

test("stop: nothing starts and nothing is published until start", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [() => { s.store.pause("stopped", null); return done(good()); }];
  await turn(s);
  expect(s.host.pulls).toHaveLength(0);
  expect(await s.forge.work()).toBe(false);
  s.store.unpause("stopped");
  await s.forge.poll();
  expect(s.host.pulls).toHaveLength(1);
});

const mine = (extra = {}) => {
  const s = setup();
  sh(s.origin.work, "push", "-q", "origin", "main:refs/heads/mine");
  const head = s.origin.push({ "a.txt": "two\n" }, "mine");
  return { s, head, pull: s.host.person(7, "mine", extra) };
};

test("a person's pull request is reviewed, returned, and reviewed again after a new commit, and never changed", async () => {
  const { s, head } = mine();
  s.runner.next = [reviewed([{ file: "a.txt", line: 1, problem: "Wrong" }]), reviewed()];
  await turn(s); await turn(s);
  expect(state(s, 7)).toBe("returned");
  expect(s.runner.agents[0]?.files["change.diff"]).toContain("+two");
  await turn(s);
  expect(s.runner.agents).toHaveLength(1);
  const next = s.origin.push({ "a.txt": "three\n" }, "mine");
  await turn(s); await turn(s);
  expect(state(s, 7)).toBe("ready");
  expect(s.host.forgeChecks).toEqual([expect.objectContaining({ commit: head, conclusion: "failure" }), expect.objectContaining({ commit: next, conclusion: "success" })]);
  expect(s.origin.head("mine")).toBe(next);
  expect(s.notes).toEqual(["widgets #7 has problems to fix", "widgets #7 is ready to merge"]);
});

test("a person's pull request waits for CI, and failed CI uses no review", async () => {
  const { s } = mine();
  s.host.ciDefault = "fail";
  await turn(s);
  expect(state(s, 7)).toBe("checking");
  expect(s.runner.agents).toHaveLength(0);
});

test("pull requests from outsiders, forks, bots and drafts aren't reviewed", async () => {
  for (const extra of [{ author: "stranger" }, { local: false }, { isBot: true }, { draft: true }, { base: "other" }]) {
    const { s } = mine(extra);
    await turn(s);
    expect(s.store.items()).toHaveLength(0);
    expect(s.host.forgeChecks).toHaveLength(0);
  }
});

test("the skip label lets each commit through without a review, but only from someone with write access", async () => {
  const { s, head, pull } = mine();
  pull.labels = ["forge-skip"];
  s.host.approvals.set(7, { eventId: 1, actor: "stranger", isBot: false, at: 0 });
  await turn(s);
  expect(s.host.forgeChecks).toHaveLength(0);
  s.host.approvals.set(7, { eventId: 2, actor: "owner", isBot: false, at: 0 });
  await turn(s); await turn(s);
  expect(s.host.forgeChecks).toEqual([expect.objectContaining({ commit: head, conclusion: "neutral" })]);
  expect(s.runner.agents).toHaveLength(0);
  pull.labels = [];
  s.runner.next = [reviewed()];
  await turn(s); await turn(s);
  expect(state(s, 7)).toBe("ready");
});

test("skipping during a review stops it", async () => {
  const { s, pull } = mine();
  s.host.approvals.set(7, { eventId: 2, actor: "owner", isBot: false, at: 0 });
  await s.forge.poll();
  s.runner.next = [async () => { pull.labels = ["forge-skip"]; await s.forge.poll(); return reviewed(); }];
  await turn(s);
  expect(s.runner.killed).toHaveLength(1);
  expect(s.host.forgeChecks.map((c) => c.conclusion)).toEqual(["neutral"]);
});

test("the Forge's own pull request isn't also picked up as a person's", async () => {
  const s = setup();
  s.host.add(1, "x", "y");
  s.runner.next = [done(good())];
  await turn(s);
  s.host.person(50, "forge/1-x");
  await s.forge.poll();
  expect(s.store.items()).toHaveLength(1);
});

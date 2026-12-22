import { expect, test } from "bun:test";
import { bump, lastTag, levelReply, manifests, readManifest, setLockVersion, setManifestVersion, tagFor } from "../src/release";
import { releaseResult } from "../src/roles";
import { REPO, done, patch, reviewed, setup, sh } from "./fakes";

const PKG = (v: string) => `{\n  "name": "@x/a",\n  "version": "${v}",\n  "type": "module"\n}\n`;
const LOCK = (v: string) => `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "root",\n    },\n    "packages/a": {\n      "name": "@x/a",\n      "version": "${v}",\n    },\n  },\n}\n`;
const PUBLISH = "on:\n  release:\n    types: [published]\n";
const FILES = {
  "package.json": '{ "name": "root", "private": true, "workspaces": ["packages/*"] }\n', "bun.lock": LOCK("1.1.0"), ".github/workflows/publish.yml": PUBLISH,
  "packages/a/package.json": PKG("1.1.0"), "packages/a/index.ts": "export const a = 1;\n", "packages/b/package.json": '{ "name": "@x/b", "version": "2.0.0" }\n',
};
type S = ReturnType<typeof setup>;
const answer = (result: object) => ({ kind: "done" as const, patch: new Uint8Array(), usage: {}, extraUsage: false, result });
const ready = (level = "minor") => answer({ ready: true, problems: [], packages: [{ name: "@x/a", level, reason: "Adds a new export.", notes: "Adds `b`." }] });

function releasing(s = setup(FILES), extra = {}) {
  s.config.repos[0] && (s.config.repos[0].release = { note: "Approve it on npm." });
  sh(s.origin.bare, "tag", "a-v1.1.0", "main");
  sh(s.origin.work, "push", "-q", "origin", "main:refs/heads/feat");
  const head = s.origin.push({ "packages/a/index.ts": "export const a = 2;\n" }, "feat");
  const pull = s.host.person(7, "feat", { labels: ["forge-release"], ...extra });
  s.host.approvals.set(7, { eventId: 1, actor: "owner", isBot: false, at: 0 });
  return { s, head, pull };
}
async function turn(s: S) { await s.forge.poll(); await s.forge.work(); await s.forge.poll(); }
/** Until nothing more happens: the review, then the release round. */
async function settle(s: S) { for (let i = 0; i < 4; i++) await turn(s); }
const show = (s: S, rev: string) => sh(s.origin.bare, "show", "-s", "--format=%P %an", rev);
const lastSaid = (s: S) => s.host.posted.at(-1)?.body ?? "";

test("label, review, release round, version commit and proposal; a reply changes the level; merging releases it", async () => {
  const { s, head } = releasing();
  s.runner.next = [reviewed(), ready()];
  await settle(s);
  expect(s.runner.agents.map((a) => a.files["release.md"] ? "release" : "review")).toEqual(["review", "release"]);
  expect(s.runner.agents[1]?.files["release.md"]).toMatch(/Version on the base branch: 1\.1\.0\. Last release tag: a-v1\.1\.0\.[\s\S]*more/);
  const bumped = s.origin.head("feat");
  expect(show(s, bumped)).toBe(`${head} release[bot]`);
  expect(sh(s.origin.bare, "show", `${bumped}:packages/a/package.json`)).toBe(PKG("1.2.0").trim());
  expect(sh(s.origin.bare, "show", `${bumped}:bun.lock`)).toBe(LOCK("1.2.0").trim());
  expect(lastSaid(s)).toMatch(/^\*\*Ready to release\.\*\*[\s\S]*\| @x\/a \| 1\.1\.0 → 1\.2\.0 \| minor \| Adds a new export\. \| `a-v1\.2\.0` \|[\s\S]*### @x\/a 1\.2\.0\n\nAdds `b`\./);
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: bumped, name: "forge/release", conclusion: "success" }));
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: bumped, name: "forge/review", key: `carry-${bumped}` }));

  // A stranger's reply is ignored; yours changes the level.
  const later = new Date(Date.now() + 5000).toISOString();
  s.host.thread.push({ id: 1, author: "owner", isBot: false, body: "major", at: later }, { id: 2, author: "stranger", isBot: false, body: "patch", at: later });
  await s.forge.poll(); await s.forge.poll();
  const major = s.origin.head("feat");
  expect(show(s, major)).toBe(`${bumped} release[bot]`);
  expect(sh(s.origin.bare, "show", `${major}:packages/a/package.json`)).toBe(PKG("2.0.0").trim());
  expect(s.host.posted.some((p) => p.body.startsWith("**Changed to major.** Merging releases @x/a 2.0.0."))).toBe(true);
  expect(s.runner.agents).toHaveLength(2);

  // You merge.
  sh(s.origin.bare, "update-ref", "refs/heads/main", major);
  s.host.people = [];
  s.host.merged.set(7, major);
  s.host.mergedHead.set(7, major);
  await s.forge.poll(); await s.forge.poll();
  expect(s.host.releases).toEqual([{ tag: "a-v2.0.0", commit: major, name: "@x/a 2.0.0", body: "Adds `b`.\n\nAutomated, from pull request #7, approved by owner." }]);
  s.host.runs.push({ tag: "a-v2.0.0", status: "completed", conclusion: "success", url: "run-url", commit: major });
  await s.forge.poll();
  expect(lastSaid(s)).toMatch(/^\*\*Released\.\*\*[\s\S]*\[@x\/a 2\.0\.0\]\(run-url\): passed[\s\S]*Approve it on npm\./);
  expect(s.notes).toContain("widgets #7 was released");
  await turn(s);
  expect(s.host.releases).toHaveLength(1);
});

test("on the Forge's own reviewed pull request, the round adds the version and the review carries over", async () => {
  const s = setup(FILES);
  s.host.add(1, "Change a", "Make it two");
  s.runner.next = [done(patch(FILES, { "packages/a/index.ts": "export const a = 2;\n" })), reviewed()];
  await turn(s); await turn(s);
  const reviewedHead = s.origin.head("forge/1-change-a");
  releasing(s);
  s.host.people = [];
  s.host.person(50, "forge/1-change-a", { author: "coder[bot]", isBot: true, labels: ["forge-release"] });
  s.host.approvals.set(50, { eventId: 1, actor: "owner", isBot: false, at: 0 });
  s.runner.next = [ready("patch")];
  await settle(s);
  const bumped = s.origin.head("forge/1-change-a");
  expect(show(s, bumped)).toBe(`${reviewedHead} release[bot]`);
  expect(s.runner.agents).toHaveLength(3);
  expect(s.store.find(REPO, 1)).toMatchObject({ state: "ready", head: bumped });
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: bumped, name: "forge/review", key: `carry-${bumped}` }));
});

test("not ready: the problems are listed, nothing changes, and a new commit checks again", async () => {
  const { s, head } = releasing();
  s.runner.next = [reviewed(), answer({ ready: false, problems: ["The README still describes the old export."], packages: [{ name: "@x/a", level: "minor", reason: "", notes: "" }] })];
  await settle(s);
  expect(s.origin.head("feat")).toBe(head);
  expect(lastSaid(s)).toMatch(/^\*\*Not ready to release\.\*\*\n\n- The README still describes the old export\./);
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: head, name: "forge/release", conclusion: "failure" }));
  s.origin.push({ "packages/a/README.md": "New.\n" }, "feat");
  s.runner.next = [reviewed(), ready()];
  await settle(s);
  expect(s.runner.agents).toHaveLength(4);
  expect(lastSaid(s)).toMatch(/^\*\*Ready to release\.\*\*/);
  expect(lastSaid(s)).toContain("reload this page, tick **Merge without waiting for requirements to be met (bypass rules)** and merge");
});

test("a version whose tag already exists isn't proposed", async () => {
  const { s, head } = releasing();
  s.host.tags.add("a-v1.2.0");
  s.runner.next = [reviewed(), ready()];
  await settle(s);
  expect(s.origin.head("feat")).toBe(head);
  expect(lastSaid(s)).toMatch(/^\*\*Not ready to release\.\*\*\n\n- The tag `a-v1\.2\.0` already exists/);
});

test("anything outside the one release process is refused with the reason, before any run", async () => {
  const cases: [string, (r: ReturnType<typeof releasing>) => void, RegExp][] = [
    ["no publish workflow", (r) => { r.s.origin.push({ ".github/workflows/publish.yml": "on: push\n" }, "feat"); }, /needs `\.github\/workflows\/publish\.yml`/],
    ["fork", (r) => { r.pull.local = false; }, /from a fork/],
    ["no package", (r) => { r.s.origin.push({ "packages/a/index.ts": "export const a = 1;\n", "x.txt": "x\n" }, "feat"); }, /doesn't change a package/],
  ];
  for (const [name, change, why] of cases) {
    const r = releasing(setup(FILES), { draft: true });
    change(r);
    await r.s.forge.poll();
    expect(r.s.runner.agents, name).toHaveLength(0);
    expect(r.s.host.forgeChecks, name).toEqual([expect.objectContaining({ name: "forge/release", conclusion: "failure", summary: expect.stringMatching(why) })]);
    expect(r.s.host.posted.at(-1)?.body, name).toMatch(/^\*\*Can't release this\.\*\*/);
  }
  const r = releasing(setup(FILES), { draft: true });
  r.s.host.approvals.set(7, { eventId: 1, actor: "stranger", isBot: false, at: 0 });
  await r.s.forge.poll();
  expect(r.s.store.releases()).toHaveLength(0);
});

test("nothing is released if it's merged too early, after a later commit, or the publish workflow fails", async () => {
  for (const kind of ["early", "later commit", "workflow"]) {
    const { s } = releasing();
    s.runner.next = [reviewed(), ready()];
    if (kind === "early") await s.forge.poll();
    else await settle(s);
    let merged = s.origin.head("feat");
    if (kind === "later commit") merged = s.origin.push({ "packages/a/index.ts": "export const a = 3;\n" }, "feat");
    sh(s.origin.bare, "update-ref", "refs/heads/main", merged);
    s.host.people = [];
    s.host.merged.set(7, merged);
    s.host.mergedHead.set(7, merged);
    await s.forge.poll(); await s.forge.poll();
    s.host.runs.push({ tag: "a-v1.2.0", status: "completed", conclusion: "failure", url: "run-url", commit: merged });
    await s.forge.poll();
    expect(lastSaid(s), kind).toMatch(kind === "workflow" ? /^\*\*Not released\.\*\*[\s\S]*didn't pass/ : kind === "early" ? /^\*\*Not released\.\*\* It was merged before the release checks had passed/ : /^\*\*Not released\.\*\* Commits were added after the release was proposed/);
    expect(s.host.releases, kind).toHaveLength(kind === "workflow" ? 1 : 0);
    expect(s.notes, kind).toContain("widgets #7 wasn't released");
  }
});

test("the round's answer must cover exactly the packages, and agree with itself", () => {
  const ok = { ready: true, problems: [], packages: [{ name: "a", level: "patch", reason: "Fixes.", notes: "Fixes." }] };
  expect(releaseResult(ok, ["a"])).toEqual({ ready: true, problems: [], packages: { a: { level: "patch", reason: "Fixes.", notes: "Fixes." } } });
  expect(releaseResult(ok, ["a", "b"])).toBeNull();
  expect(releaseResult({ ...ok, packages: [{ ...ok.packages[0], name: "c" }] }, ["a"])).toBeNull();
  expect(releaseResult({ ...ok, problems: ["x"] }, ["a"])).toBeNull();
  expect(releaseResult({ ...ok, packages: [{ ...ok.packages[0], level: "huge" }] }, ["a"])).toBeNull();
  expect(releaseResult({ ready: false, problems: ["x"], packages: [] }, ["a"])?.ready).toBe(false);
});

test("versions, tags and manifests follow the one convention", () => {
  expect([bump("0.2.1", "patch"), bump("0.2.1", "minor"), bump("0.2.1", "major"), bump("1.9.9", "minor")]).toEqual(["0.2.2", "0.3.0", "1.0.0", "1.10.0"]);
  expect(() => bump("1.0.0-beta.1", "patch")).toThrow("isn't a plain");
  expect([tagFor("@nexustech/au-einvoice", "0.3.0"), tagFor("nexustech-peppol", "0.2.0")]).toEqual(["au-einvoice-v0.3.0", "nexustech-peppol-v0.2.0"]);
  expect(lastTag("@x/a", ["a-v1.9.0", "a-v1.10.0", "ab-v9.0.0", "a-v2.0.0-beta", "b-v3.0.0"])).toBe("a-v1.10.0");
  expect(manifests(["package.json", "packages/a/package.json", "packages/a/test/package.json", "crates/c/Cargo.toml", "vendor/x/Cargo.toml", "Cargo.toml"])).toEqual(["package.json", "packages/a/package.json", "crates/c/Cargo.toml", "Cargo.toml"]);
  expect([readManifest("package.json", '{ "name": "r", "private": true }'), readManifest("Cargo.toml", "[workspace]\nmembers = []\n")]).toEqual([null, null]);
  expect([levelReply(" Minor "), levelReply("`patch`"), levelReply("minor please")]).toEqual(["minor", "patch", null]);
  const cargo = '[package]\nname = "c"\nversion = "0.1.0"\n\n[dependencies]\nx = { version = "0.1.0" }\n';
  expect(setManifestVersion("c/Cargo.toml", cargo, "0.1.0", "0.2.0")).toBe(cargo.replace('version = "0.1.0"\n\n', 'version = "0.2.0"\n\n'));
  expect(() => readManifest("Cargo.toml", '[package]\nname = "c"\nversion.workspace = true\n')).toThrow("workspace");
  const lock = '[[package]]\nname = "c"\nversion = "0.1.0"\nsource = "registry+x"\n\n[[package]]\nname = "c"\nversion = "0.1.0"\ndependencies = []\n';
  expect(setLockVersion("Cargo.lock", lock, { dir: "c", name: "c", from: "0.1.0", to: "0.2.0" })).toBe(lock.replace('version = "0.1.0"\ndependencies', 'version = "0.2.0"\ndependencies'));
  expect(() => setManifestVersion("package.json", '{ "version": "1.0.0", "x": { "version": "1.0.0" } }', "2.0.0", "3.0.0")).toThrow("safely");
});

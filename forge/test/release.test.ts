import { expect, test } from "bun:test";
import { bump, readManifest, setLockVersion, setManifestVersion } from "../src/release";
import { REPO, done, patch, reviewed, setup, sh } from "./fakes";

const PKG = (v: string) => `{\n  "name": "@x/a",\n  "version": "${v}",\n  "type": "module"\n}\n`;
const LOCK = (v: string) => `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "root",\n    },\n    "packages/a": {\n      "name": "@x/a",\n      "version": "${v}",\n    },\n  },\n}\n`;
const FILES = { "package.json": '{ "name": "root", "workspaces": ["packages/*"] }\n', "bun.lock": LOCK("1.1.0"), "packages/a/package.json": PKG("1.1.0"), "packages/a/index.ts": "export const a = 1;\n", "packages/b/package.json": '{ "name": "@x/b", "version": "2.0.0" }\n' };
const notes = (text: string) => ({ kind: "done" as const, patch: new Uint8Array(), usage: {}, extraUsage: false, result: { notes: text } });

function releasing(extra = {}) {
  const s = setup(FILES);
  (s.config.repos[0] as { release?: object }).release = { workflow: "publish.yml", packages: [{ path: "packages/*" }], note: "Approve it on npm." };
  sh(s.origin.work, "push", "-q", "origin", "main:refs/heads/feat");
  const head = s.origin.push({ "packages/a/index.ts": "export const a = 2;\n" }, "feat");
  const pull = s.host.person(7, "feat", { labels: ["forge-release:minor"], ...extra });
  s.host.approvals.set(7, { eventId: 1, actor: "owner", isBot: false, at: 0 });
  return { s, head, pull };
}
async function turn(s: ReturnType<typeof setup>) { await s.forge.poll(); await s.forge.work(); await s.forge.poll(); }
const show = (s: ReturnType<typeof setup>, rev: string) => sh(s.origin.bare, "show", "-s", "--format=%P %an", rev);

test("a release label adds one version commit, then the merge is tagged, noted and reported", async () => {
  const { s, head } = releasing();
  s.runner.next = [reviewed()];
  await turn(s); await turn(s);
  const bumped = s.origin.head("feat");
  expect(show(s, bumped)).toBe(`${head} release[bot]`);
  expect(sh(s.origin.bare, "show", `${bumped}:packages/a/package.json`)).toBe(PKG("1.2.0").trim());
  expect(sh(s.origin.bare, "show", `${bumped}:bun.lock`)).toBe(LOCK("1.2.0").trim());
  expect(sh(s.origin.bare, "diff", "--name-only", head, bumped).split("\n").sort()).toEqual(["bun.lock", "packages/a/package.json"]);
  expect(s.runner.agents).toHaveLength(1);
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: bumped, name: "forge/release", conclusion: "success", role: "release" }));
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: bumped, name: "forge/review", conclusion: "success" }));

  // You merge.
  sh(s.origin.bare, "update-ref", "refs/heads/main", bumped);
  s.host.people = [];
  s.host.merged.set(7, bumped);
  s.runner.next = [notes("Adds the thing.")];
  await turn(s); await s.forge.poll();
  expect(s.runner.agents[1]?.files["release.md"]).toContain("@x/a: 1.1.0 to 1.2.0");
  expect(s.host.releases).toEqual([{ tag: "a-v1.2.0", commit: bumped, name: "@x/a 1.2.0", body: expect.stringMatching(/^Adds the thing\.\n\nAutomated, from pull request #7, approved by owner\.$/) }]);

  s.host.runs.push({ tag: "a-v1.2.0", status: "completed", conclusion: "success", url: "run-url", commit: bumped });
  await s.forge.poll();
  expect(s.host.posted.at(-1)?.body).toMatch(/^\*\*Released\.\*\*[\s\S]*\[@x\/a 1\.2\.0\]\(run-url\): passed[\s\S]*Approve it on npm\./);
  expect(s.notes).toContain("widgets #7 was released");
  await turn(s);
  expect(s.host.releases).toHaveLength(1);
});

test("the version commit on a reviewed pull request carries the review over instead of reviewing again", async () => {
  const s = setup(FILES);
  (s.config.repos[0] as { release?: object }).release = { workflow: "publish.yml", packages: [{ path: "packages/*" }] };
  s.host.add(1, "Change a", "Make it two");
  s.runner.next = [done(patch(FILES, { "packages/a/index.ts": "export const a = 2;\n" })), reviewed()];
  await turn(s); await turn(s);
  expect(s.store.find(REPO, 1)?.state).toBe("ready");
  const reviewedHead = s.origin.head("forge/1-change-a");
  s.host.person(50, "forge/1-change-a", { author: "coder[bot]", isBot: true, labels: ["forge-release:patch"] });
  s.host.approvals.set(50, { eventId: 1, actor: "owner", isBot: false, at: 0 });
  await turn(s); await turn(s);
  const bumped = s.origin.head("forge/1-change-a");
  expect(show(s, bumped)).toBe(`${reviewedHead} release[bot]`);
  expect(s.runner.agents).toHaveLength(2);
  expect(s.store.find(REPO, 1)).toMatchObject({ state: "ready", head: bumped });
  expect(s.host.forgeChecks).toContainEqual(expect.objectContaining({ commit: bumped, name: "forge/review", conclusion: "success", key: `carry-${bumped}` }));
});

test("a release that can't happen says why, and changes nothing", async () => {
  const cases: [string, (r: ReturnType<typeof releasing>) => void, RegExp][] = [
    ["tag taken", (r) => { r.s.host.tags.add("a-v1.2.0"); }, /a-v1\.2\.0` already exists/],
    ["two labels", (r) => { r.pull.labels.push("forge-release:patch"); }, /more than one release label/],
    ["fork", (r) => { r.pull.local = false; }, /from a fork/],
    ["no package", (r) => { sh(r.s.origin.work, "checkout", "-q", "feat"); r.s.origin.push({ "packages/a/index.ts": "export const a = 1;\n", "x.txt": "x\n" }, "feat"); }, /doesn't change any package/],
  ];
  for (const [name, change, why] of cases) {
    const r = releasing({ draft: true });
    change(r);
    const before = r.s.origin.head("feat");
    await r.s.forge.poll();
    expect(r.s.origin.head("feat"), name).toBe(before);
    expect(r.s.host.forgeChecks, name).toEqual([expect.objectContaining({ name: "forge/release", conclusion: "failure", summary: expect.stringMatching(why) })]);
  }
});

test("a label from someone without write access is ignored", async () => {
  const { s, head } = releasing({ draft: true });
  s.host.approvals.set(7, { eventId: 1, actor: "stranger", isBot: false, at: 0 });
  await s.forge.poll();
  expect(s.origin.head("feat")).toBe(head);
  expect(s.host.forgeChecks).toHaveLength(0);
  expect(s.store.releases()).toHaveLength(0);
});

test("a failed publish workflow, or a version changed before the merge, is reported and nothing more happens", async () => {
  for (const kind of ["workflow", "version"]) {
    const { s } = releasing({ draft: true });
    await s.forge.poll(); await s.forge.poll();
    let merged = s.origin.head("feat");
    if (kind === "version") merged = s.origin.push({ "packages/a/package.json": PKG("9.0.0") }, "feat");
    sh(s.origin.bare, "update-ref", "refs/heads/main", merged);
    s.host.people = [];
    s.host.merged.set(7, merged);
    s.runner.next = [notes("Notes.")];
    await turn(s); await s.forge.poll();
    s.host.runs.push({ tag: "a-v1.2.0", status: "completed", conclusion: "failure", url: "run-url", commit: merged });
    await s.forge.poll();
    expect(s.host.posted.at(-1)?.body, kind).toMatch(kind === "version" ? /^\*\*Not released\.\*\* @x\/a is at 9\.0\.0/ : /^\*\*Not released\.\*\*[\s\S]*didn't pass/);
    expect(s.host.releases, kind).toHaveLength(kind === "version" ? 0 : 1);
    expect(s.notes, kind).toContain("widgets #7 wasn't released");
    expect(s.store.releases()[0]?.state, kind).toBe("failed");
  }
});

test("versions bump by semver, and only the version changes in a manifest", () => {
  expect([bump("0.2.1", "patch"), bump("0.2.1", "minor"), bump("0.2.1", "major"), bump("1.9.9", "minor")]).toEqual(["0.2.2", "0.3.0", "1.0.0", "1.10.0"]);
  expect(() => bump("1.0.0-beta.1", "patch")).toThrow("isn't a plain");
  const cargo = '[package]\nname = "c"\nversion = "0.1.0"\n\n[dependencies]\nx = { version = "0.1.0" }\n';
  expect(setManifestVersion("c/Cargo.toml", cargo, "0.1.0", "0.2.0")).toBe(cargo.replace('version = "0.1.0"\n\n', 'version = "0.2.0"\n\n'));
  expect(() => readManifest("Cargo.toml", '[package]\nname = "c"\nversion.workspace = true\n')).toThrow("workspace");
  const lock = '[[package]]\nname = "c"\nversion = "0.1.0"\nsource = "registry+x"\n\n[[package]]\nname = "c"\nversion = "0.1.0"\ndependencies = []\n';
  expect(setLockVersion("Cargo.lock", lock, { dir: "c", name: "c", from: "0.1.0", to: "0.2.0" })).toBe(lock.replace('version = "0.1.0"\ndependencies', 'version = "0.2.0"\ndependencies'));
  expect(() => setManifestVersion("package.json", '{ "version": "1.0.0", "x": { "version": "1.0.0" } }', "2.0.0", "3.0.0")).toThrow("safely");
});

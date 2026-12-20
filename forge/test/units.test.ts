import { expect, test } from "bun:test";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { GitRepo, Refused } from "../src/git";
import { GitHub } from "../src/github";
import { step } from "../src/machine";
import { reviewResult } from "../src/roles";
import { readStream } from "../src/runner";
import { forPosting, holdsToken, slug } from "../src/text";
import { rulesets } from "../../scripts/setup-repo";
import { TOKEN, patch, remote, sh } from "./fakes";

async function repo(files: Record<string, string> = { "a.txt": "one\n" }) {
  const o = remote(files);
  const g = new GitRepo(mkdtempSync(join(tmpdir(), "forge-git-")), "x/y", o.bare);
  await g.fetch("t");
  return { o, g, base: g.treeOf(g.commitOf("main")) };
}
const before = { "a.txt": "one\n" };

test("an event that a state doesn't allow is ignored", () => {
  expect(step("build", "review_passed")).toBeNull();
  expect(step("received", "patch_accepted")).toBeNull();
  expect(step("merged", "withdrawn")).toBeNull();
  expect(step("stopped", "answered")).toBeNull();
});

for (const path of [".github/workflows/x.yml", "sub/.GitHub/x", "CLAUDE.md", "docs/claude.md", ".claude/settings.json", ".env", "x/.env.local", "k.PEM", ".npmrc", ".gitattributes", "sub/.gitattributes"]) {
  test(`refuses a change to ${path}`, async () => {
    const { g, base } = await repo();
    const tree = g.applyPatch(base, patch(before, { [path]: "x\n" }));
    expect(() => g.inspect(base, tree, TOKEN)).toThrow(Refused);
  });
}
test("refuses links, tokens and secrets, and allows an ordinary change", async () => {
  const { g, base } = await repo();
  const check = (p: Uint8Array) => g.inspect(base, g.applyPatch(base, p), TOKEN);
  expect(() => check(patch(before, {}, (d) => symlinkSync("/etc/passwd", join(d, "l"))))).toThrow("link");
  expect(() => check(patch(before, { "b.txt": `x${TOKEN}y\n` }))).toThrow("credential");
  for (const pad of ["", "a", "ab"]) expect(() => check(patch(before, { "b.txt": `${Buffer.from(pad + TOKEN).toString("base64")}\n` }))).toThrow("credential");
  expect(() => check(patch(before, { "b.txt": `${["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ")}\n` }))).toThrow("secret");
  expect(check(patch(before, { ".env.example": "A=\n", "a.txt": null, "src/b.ts": "1\n" }))).toHaveLength(3);
});
test("a patch can't write outside the repository", async () => {
  const { g, base } = await repo();
  for (const p of ["../x", ".git/hooks/pre-commit", "/tmp/x"]) {
    expect(() => g.applyPatch(base, Buffer.from(`diff --git a/${p} b/${p}\nnew file mode 100755\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1 @@\n+x\n`))).toThrow();
  }
});
test("files can't be hidden from review with export rules", async () => {
  const { g, base } = await repo({ "a.txt": "one\n", ".gitattributes": "a.txt export-ignore\n" });
  const p = Bun.spawnSync(["tar", "-tf", "-"], { stdin: g.tar(base) });
  expect(p.stdout.toString()).toContain("a.txt");
});
test("push never forces, and only to forge branches", async () => {
  const { o, g } = await repo();
  const main = g.commitOf("main");
  const who = { name: "n", email: "e@example.com" };
  const tree = g.applyPatch(g.treeOf(main), patch(before, { "b.txt": "x\n" }));
  const c = g.commit(tree, [main], "m", who);
  expect(await g.push(c, "forge/1-x", "t")).toEqual({ ok: true });
  expect(await g.push(c, "forge/1-x", "t")).toEqual({ ok: true });
  const other = g.commit(tree, [main], "other", who);
  expect(await g.push(other, "forge/1-x", "t")).toEqual({ ok: false, head: c });
  expect(sh(o.bare, "rev-parse", "forge/1-x")).toBe(c);
  expect(g.push(c, "main", "t")).rejects.toThrow();
});

const limit = (status: string, resetsAt = 2000) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status, resetsAt, isUsingOverage: false } });
const result = (o: object) => JSON.stringify({ type: "result", is_error: false, ...o });
test("reads what Claude printed", () => {
  expect(readStream([limit("allowed"), result({ structured_output: { a: 1 } })].join("\n"), 0)).toMatchObject({ kind: "done", result: { a: 1 } });
  expect(readStream(result({ result: '{"a":1}' }), 0)).toMatchObject({ kind: "done", result: { a: 1 } });
  expect(readStream([limit("rejected"), result({ is_error: true })].join("\n"), 1, 1000)).toEqual({ kind: "limit", until: 2_060_000 });
  expect(readStream(limit("rejected"), 1, 1000)).toMatchObject({ kind: "limit" });
  expect(readStream(result({ is_error: true, subtype: "error_max_turns" }), 1)).toMatchObject({ kind: "failed" });
  expect(readStream(result({ is_error: true, api_error_status: 529 }), 1)).toMatchObject({ kind: "fault" });
  expect(readStream("garbage", 1)).toMatchObject({ kind: "fault" });
});
test("a review can't pass with findings, or fail without any", () => {
  const f = { file: "a", line: 1, problem: "p" };
  expect(reviewResult({ decision: "pass", summary: "s", findings: [f] })).toBeNull();
  expect(reviewResult({ decision: "findings", summary: "s", findings: [] })).toBeNull();
  expect(reviewResult({ decision: "pass", summary: "s", findings: [] })).not.toBeNull();
});
test("text helpers", () => {
  expect(slug("Fix `$(rm -rf /)` now!")).toBe("fix-rm-rf-now");
  expect(slug("修复")).toBe("change");
  expect(holdsToken(`+${TOKEN.slice(0, 20)}\n+${TOKEN.slice(20)}`, TOKEN)).toBe(true);
  expect(holdsToken("nothing here", TOKEN)).toBe(false);
  expect(forPosting("closes example/x#3 <!-- forge:1 --> @a")).not.toMatch(/closes example|<!--|@a/);
});

test("the example configuration won't start until it's filled in", () => {
  expect(() => loadConfig(join(import.meta.dir, "../deploy/config.example.json"))).toThrow("missing the coder app");
});

test("the rulesets the setup script adds are the ones the Forge asks for", async () => {
  let rules: unknown[] = [];
  const api = Bun.serve({ port: 0, fetch: () => Response.json(rules) });
  const app = { id: 7, botId: 1, slug: "x", key: "" };
  const github = new GitHub({ coder: app, reviewer: app }, `http://localhost:${api.port}`);
  github.token = async () => "t";
  expect(await github.missingProtection("a/b", "main")).toHaveLength(4);
  rules = rulesets(["test"], 7).flatMap((r) => r.rules);
  expect(await github.missingProtection("a/b", "main")).toEqual([]);
  rules = rulesets(["test"], 8).flatMap((r) => r.rules);
  expect(await github.missingProtection("a/b", "main")).toHaveLength(1);
  await api.stop(true);
});

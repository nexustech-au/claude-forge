import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { holdsToken, looksSecret } from "./text";

const REFUSED = [".github/", ".gitea/", ".claude/", "claude.md", "codeowners", "docs/codeowners", ".npmrc", ".mcp.json", ".gitmodules", ".gitattributes"];
const MAX_FILES = 100;
const MAX_DIFF = 1_000_000;

export interface Change { path: string; mode: string; status: string }
export class Refused extends Error {}
export class BadPatch extends Error {}

/**
 * The publisher's own copy of a repository. It has no working files: patches are applied to git's
 * index only, so nothing in a patch is ever run, checked out or followed here.
 */
export class GitRepo {
  private dir: string;
  constructor(private root: string, name: string, private url: string) {
    mkdirSync(root, { recursive: true });
    this.dir = join(root, `${name.replace("/", "__")}.git`);
    if (!existsSync(this.dir)) this.sync(["init", "-q", "--bare", this.dir], {}, false);
  }

  private env(extra: Record<string, string>, token?: string): Record<string, string> {
    const config: [string, string][] = [["core.hooksPath", "/dev/null"], ["core.symlinks", "true"], ["protocol.ext.allow", "never"], ["gc.auto", "0"]];
    if (token) config.push(["http.extraHeader", `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`]);
    const out: Record<string, string> = {
      PATH: process.env.PATH ?? "", HOME: this.root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: String(config.length), ...extra,
    };
    config.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
    return out;
  }
  private sync(args: string[], opts: { env?: Record<string, string>; input?: Uint8Array; token?: string; ok?: number[] } = {}, inRepo = true): { out: Buffer; code: number } {
    const p = Bun.spawnSync(["git", ...(inRepo ? ["--git-dir", this.dir] : []), ...args], { env: this.env(opts.env ?? {}, opts.token), stdin: opts.input ?? null, maxBuffer: 256_000_000 });
    if (!(opts.ok ?? [0]).includes(p.exitCode)) throw new Error(`git ${args[0]} failed: ${p.stderr.toString().slice(0, 500)}`);
    return { out: p.stdout, code: p.exitCode };
  }
  private async net(args: string[], token: string): Promise<{ out: string; err: string; code: number }> {
    const p = Bun.spawn(["git", "--git-dir", this.dir, ...args], { env: this.env({}, token), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 180_000 });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { out, err, code: await p.exited };
  }
  private text(...args: string[]): string { return this.sync(args).out.toString().trim(); }

  async fetch(token: string): Promise<void> {
    const r = await this.net(["fetch", "-q", "--prune", "--no-tags", "--no-recurse-submodules", this.url, "+refs/heads/*:refs/heads/*"], token);
    if (r.code) throw new Error(`git fetch failed: ${r.err.slice(0, 500)}`);
  }
  /** Release tags, needed to find each package's last release. */
  async fetchTags(token: string): Promise<void> {
    const r = await this.net(["fetch", "-q", "--no-recurse-submodules", this.url, "+refs/tags/*:refs/tags/*"], token);
    if (r.code) throw new Error(`git fetch failed: ${r.err.slice(0, 500)}`);
  }
  tags(): string[] { return this.text("for-each-ref", "--format=%(refname:strip=2)", "refs/tags").split("\n").filter(Boolean); }
  /** One line per commit that touched the folder, newest first. */
  log(from: string | null, to: string, dir: string, max = 100): string {
    return this.text("log", "--no-merges", `--max-count=${max}`, "--format=%h %as %s", from ? `${from}..${to}` : to, "--", dir || ".");
  }
  commitOf(branch: string): string { return this.text("rev-parse", "--verify", `refs/heads/${branch}^{commit}`); }
  treeOf(rev: string): string { return this.text("rev-parse", "--verify", `${rev}^{tree}`); }

  /** Combines two commits. Files that clash are left with conflict markers in the tree. */
  merge(ours: string, theirs: string): { tree: string; conflicts: string[] } {
    const r = this.sync(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs], { ok: [0, 1] });
    const [tree, ...files] = r.out.toString().split("\0").filter(Boolean);
    return { tree: tree as string, conflicts: r.code ? files : [] };
  }

  private withIndex<T>(tree: string, fn: (env: Record<string, string>) => T): T {
    const tmp = mkdtempSync(join(this.root, "index-"));
    try {
      const env = { GIT_INDEX_FILE: join(tmp, "index") };
      this.sync(["read-tree", tree], { env });
      return fn(env);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  applyPatch(tree: string, patch: Uint8Array): string {
    if (!patch.length) return tree;
    if (patch.length > 4 * MAX_DIFF) throw new BadPatch("The change is too large.");
    return this.withIndex(tree, (env) => {
      try { this.sync(["apply", "--cached", "--whitespace=nowarn", "-"], { env, input: patch }); }
      catch { throw new BadPatch("The change couldn't be applied."); }
      return this.sync(["write-tree"], { env }).out.toString().trim();
    });
  }

  changes(from: string, to: string): Change[] {
    const parts = this.sync(["diff-tree", "-r", "-z", "--raw", "--no-renames", from, to]).out.toString().split("\0");
    const out: Change[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [, mode = "", , , status = ""] = (parts[i] as string).split(" ");
      out.push({ path: parts[i + 1] as string, mode, status });
    }
    return out;
  }
  diff(from: string, to: string): string {
    return this.sync(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", from, to]).out.toString();
  }
  /** The branch's own changes, leaving out anything that only arrived on the base. */
  branchDiff(base: string, head: string): { from: string; diff: string } {
    const from = this.text("merge-base", base, head);
    return { from, diff: this.diff(from, head) };
  }

  /** Stops a change that a run must never make. */
  inspect(from: string, to: string, claudeToken: string, extraRefused: string[] = []): Change[] {
    const changes = this.changes(from, to);
    if (changes.length > MAX_FILES) throw new Refused(`It changes ${changes.length} files; the limit is ${MAX_FILES}.`);
    const refused = [...REFUSED, ...extraRefused.map((p) => p.toLowerCase())];
    for (const c of changes) {
      const p = c.path.toLowerCase();
      const name = p.split("/").at(-1) as string;
      const env = /^\.env($|\.)/.test(name) && name !== ".env.example";
      if (env || name === ".dev.vars" || /\.(pem|key)$/.test(name) || refused.some((r) => (r.endsWith("/") ? p.startsWith(r) || p.includes(`/${r}`) : p === r || name === r))) {
        throw new Refused(`It changes \`${c.path.replaceAll("`", "")}\`, which only the owner may change.`);
      }
      if (c.status !== "D" && !["100644", "100755"].includes(c.mode)) throw new Refused("It adds a link or submodule.");
    }
    const diff = this.sync(["diff", "--text", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", from, to]).out;
    if (diff.length > MAX_DIFF) throw new Refused("The change is too large.");
    const text = diff.toString("latin1");
    const added = text.split("\n").filter((l) => l.startsWith("+")).map((l) => l.slice(1)).join("\n");
    if (holdsToken(added, claudeToken) || holdsToken(changes.map((c) => c.path).join("\n"), claudeToken)) throw new Refused("It contained a credential. Nothing was published.");
    if (looksSecret(added)) throw new Refused("It adds something that looks like a secret.");
    return changes;
  }
  hasMarkers(tree: string, files: string[]): boolean {
    return files.some((f) => {
      const r = this.sync(["cat-file", "blob", `${tree}:${f}`], { ok: [0, 128] });
      return r.code === 0 && /^(<{7} |>{7} )/m.test(r.out.toString());
    });
  }

  /** Every file path in a tree. */
  paths(rev: string): string[] { return this.sync(["ls-tree", "-r", "-z", "--name-only", rev]).out.toString().split("\0").filter(Boolean); }
  /** A file's text, or null if it isn't there. */
  fileAt(rev: string, path: string): string | null {
    const r = this.sync(["cat-file", "blob", `${rev}:${path}`], { ok: [0, 128] });
    return r.code ? null : r.out.toString();
  }
  mergeBase(a: string, b: string): string { return this.text("merge-base", a, b); }
  /** A new tree with these files' text replaced. Each must already be an ordinary file. */
  writeFiles(tree: string, files: Record<string, string>): string {
    return this.withIndex(tree, (env) => {
      for (const [path, text] of Object.entries(files)) {
        const mode = this.text("ls-tree", tree, "--", path).split(" ")[0];
        if (mode !== "100644" && mode !== "100755") throw new Error(`${path} isn't an ordinary file`);
        const blob = this.sync(["hash-object", "-w", "--stdin"], { input: Buffer.from(text) }).out.toString().trim();
        this.sync(["update-index", "--cacheinfo", `${mode},${blob},${path}`], { env });
      }
      return this.sync(["write-tree"], { env }).out.toString().trim();
    });
  }

  commit(tree: string, parents: string[], message: string, who: { name: string; email: string }): string {
    const env = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email };
    return this.sync(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-F", "-"], { env, input: Buffer.from(message) }).out.toString().trim();
  }
  /** Never forces. Returns the branch's real head if someone else has moved it. */
  async push(commit: string, branch: string, token: string, anyBranch = false): Promise<{ ok: true } | { ok: false; head: string }> {
    // A release pushes its version commit to a person's branch; everything else only to the Forge's own.
    const allowed = anyBranch ? /^(?!.*\.\.)(?!-)[\w./-]+$/.test(branch) : /^forge\/[a-z0-9-]+$/.test(branch);
    if (!allowed) throw new Error(`Refusing to push to ${branch}`);
    const remote = async () => (await this.net(["ls-remote", this.url, `refs/heads/${branch}`], token)).out.split("\t")[0] ?? "";
    if ((await remote()) === commit) return { ok: true };
    const r = await this.net(["push", "-q", this.url, `${commit}:refs/heads/${branch}`], token);
    if (!r.code) return { ok: true };
    const head = (await remote()).trim();
    if (head === commit) return { ok: true };
    if (head && /rejected|fetch first|non-fast-forward/.test(r.err)) return { ok: false, head };
    throw new Error(`git push failed: ${r.err.slice(0, 500)}`);
  }

  /** The tree's files as a tar, without git's export rules, which a change could use to hide files. */
  tar(tree: string): Uint8Array {
    const tmp = mkdtempSync(join(this.root, "files-"));
    try {
      this.withIndex(tree, (env) => this.sync(["--work-tree", tmp, "checkout-index", "-a", "-f"], { env }));
      const p = Bun.spawnSync(["tar", "-cf", "-", "-C", tmp, "."], { maxBuffer: 1_000_000_000, env: { PATH: process.env.PATH ?? "", COPYFILE_DISABLE: "1" } });
      if (p.exitCode) throw new Error("tar failed");
      return p.stdout;
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
}

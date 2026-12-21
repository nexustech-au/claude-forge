import { createSign } from "node:crypto";
import type { App, Role } from "./config";
import { marker } from "./text";

export interface Issue { number: number; title: string; body: string; open: boolean; labels: string[]; author: string }
export interface Approval { eventId: number; actor: string; isBot: boolean; at: number }
export interface Comment { id: number; author: string; isBot: boolean; body: string; at: string }
export interface Pull { number: number; open: boolean; merged: boolean; head: string; mergeable: boolean | null; url: string; mergeCommit?: string | null }
/** An open pull request. `local` means its branch is in the repository itself, not a fork. */
export interface OpenPull { number: number; title: string; author: string; isBot: boolean; branch: string; base: string; head: string; labels: string[]; draft: boolean; local: boolean }
export type Conclusion = "success" | "failure" | "neutral";
export interface Check { name: string; app: string; done: boolean; passed: boolean }
/** A run of the release workflow. `tag` is the release it ran for. */
export interface WorkflowRun { tag: string; status: string; conclusion: string | null; url: string }

/** What the workflow needs from a git host. GitHub is the only one so far; tests use a fake. */
export interface GitHost {
  labelled(repo: string, label: string): Promise<Issue[]>;
  issue(repo: string, n: number): Promise<Issue>;
  approval(repo: string, n: number, label: string): Promise<Approval | null>;
  editedAt(repo: string, n: number): Promise<number>;
  canWrite(repo: string, login: string): Promise<boolean>;
  comments(repo: string, n: number): Promise<Comment[]>;
  pull(repo: string, n: number): Promise<Pull>;
  openPulls(repo: string): Promise<OpenPull[]>;
  openPull(repo: string, p: { branch: string; base: string; title: string; body: string }): Promise<Pull>;
  comment(repo: string, n: number, body: string, key: string, role?: Role): Promise<string>;
  review(repo: string, n: number, commit: string, body: string, key: string): Promise<string>;
  check(repo: string, c: { commit: string; name: string; conclusion: Conclusion; title: string; summary: string; key: string; role?: Role }): Promise<string>;
  tagExists(repo: string, tag: string): Promise<boolean>;
  /** Publishes a GitHub release, creating its tag. Returns the existing one if the tag already has a release. */
  createRelease(repo: string, r: { tag: string; commit: string; name: string; body: string }): Promise<string>;
  workflowRuns(repo: string, workflow: string, commit: string): Promise<WorkflowRun[]>;
  checks(repo: string, commit: string): Promise<Check[]>;
  /** What protection is missing from the base branch. Empty means it's ready. */
  missingProtection(repo: string, base: string): Promise<string[]>;
  token(role: Role, repo: string): Promise<string>;
}

export class GitHubError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Json = any; // GitHub's responses, narrowed as soon as they're read
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

export class GitHub implements GitHost {
  private tokens = new Map<string, { token: string; until: number }>();
  constructor(private apps: Partial<Record<Role, App>>, private api = "https://api.github.com") {}

  private app(role: Role): App {
    const a = this.apps[role];
    if (!a) throw new Error(`No ${role} App is configured`);
    return a;
  }

  private jwt(role: Role): string {
    const t = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: t - 60, exp: t + 540, iss: String(this.app(role).id) })}`;
    return `${body}.${createSign("RSA-SHA256").update(body).sign(this.app(role).key).toString("base64url")}`;
  }

  /** A short-lived token for one role, limited to one repository. */
  async token(role: Role, repo: string): Promise<string> {
    const key = `${role} ${repo}`;
    const held = this.tokens.get(key);
    if (held && held.until > Date.now()) return held.token;
    const jwt = this.jwt(role);
    const installation = await this.send(jwt, "GET", `/repos/${repo}/installation`);
    const t = await this.send(jwt, "POST", `/app/installations/${installation.id}/access_tokens`, { repositories: [repo.split("/")[1]] });
    this.tokens.set(key, { token: t.token, until: Date.parse(t.expires_at) - 10 * 60_000 });
    return t.token;
  }

  private async send(token: string, method: string, path: string, body?: unknown): Promise<Json> {
    const r = await fetch(this.api + path, {
      method, signal: AbortSignal.timeout(30_000), body: body === undefined ? null : JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "forge" },
    });
    const text = await r.text();
    const json = text ? JSON.parse(text) : null;
    if (!r.ok) throw new GitHubError(r.status, `${method} ${path}: ${r.status} ${json?.message ?? ""}`);
    return json;
  }
  private async as(role: Role, repo: string, method: string, path: string, body?: unknown): Promise<Json> {
    return this.send(await this.token(role, repo), method, `/repos/${repo}${path}`, body);
  }
  private async all(role: Role, repo: string, path: string): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page <= 20; page++) {
      const rows = await this.as(role, repo, "GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      out.push(...rows);
      if (rows.length < 100) return out;
    }
    throw new Error(`Too many results for ${path}`);
  }

  private toIssue(i: Json): Issue {
    return { number: i.number, title: i.title, body: i.body ?? "", open: i.state === "open", labels: i.labels.map((l: Json) => l.name), author: i.user.login };
  }
  private toPull(p: Json): Pull {
    return { number: p.number, open: p.state === "open", merged: Boolean(p.merged ?? p.merged_at), head: p.head.sha, mergeable: p.mergeable ?? null, url: p.html_url, mergeCommit: p.merge_commit_sha ?? null };
  }

  async labelled(repo: string, label: string): Promise<Issue[]> {
    const rows = await this.all("coder", repo, `/issues?state=open&labels=${encodeURIComponent(label)}`);
    return rows.filter((i) => !i.pull_request).map((i) => this.toIssue(i));
  }
  async issue(repo: string, n: number): Promise<Issue> { return this.toIssue(await this.as("coder", repo, "GET", `/issues/${n}`)); }

  async approval(repo: string, n: number, label: string): Promise<Approval | null> {
    const last = (await this.all("coder", repo, `/issues/${n}/events`)).filter((e) => e.event === "labeled" && e.label?.name === label).at(-1);
    return last?.actor ? { eventId: last.id, actor: last.actor.login, isBot: last.actor.type === "Bot", at: Date.parse(last.created_at) } : null;
  }
  async editedAt(repo: string, n: number): Promise<number> {
    const [owner, name] = repo.split("/");
    const q = await this.send(await this.token("coder", repo), "POST", "/graphql", {
      query: "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){lastEditedAt}}}", variables: { o: owner, r: name, n },
    });
    if (!q.data?.repository?.issue) throw new Error(`Couldn't read when issue ${n} was edited`);
    const renamed = (await this.all("coder", repo, `/issues/${n}/events`)).filter((e) => e.event === "renamed").map((e) => Date.parse(e.created_at));
    return Math.max(0, Date.parse(q.data.repository.issue.lastEditedAt ?? "1970-01-01T00:00:00Z"), ...renamed);
  }
  async canWrite(repo: string, login: string): Promise<boolean> {
    try {
      const p = await this.as("coder", repo, "GET", `/collaborators/${encodeURIComponent(login)}/permission`);
      return p.permission === "admin" || p.permission === "write";
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return false;
      throw e;
    }
  }
  async comments(repo: string, n: number): Promise<Comment[]> {
    return (await this.all("coder", repo, `/issues/${n}/comments`)).map((c) => ({ id: c.id, author: c.user?.login ?? "", isBot: c.user?.type === "Bot", body: c.body ?? "", at: c.created_at }));
  }

  async pull(repo: string, n: number): Promise<Pull> { return this.toPull(await this.as("coder", repo, "GET", `/pulls/${n}`)); }
  async openPulls(repo: string): Promise<OpenPull[]> {
    return (await this.all("reviewer", repo, "/pulls?state=open")).map((p) => ({
      number: p.number, title: p.title, author: p.user?.login ?? "", isBot: p.user?.type === "Bot", branch: p.head.ref, base: p.base.ref, head: p.head.sha,
      labels: p.labels.map((l: Json) => l.name), draft: Boolean(p.draft), local: p.head.repo?.full_name === repo,
    }));
  }
  async openPull(repo: string, p: { branch: string; base: string; title: string; body: string }): Promise<Pull> {
    const found = await this.as("coder", repo, "GET", `/pulls?state=open&head=${encodeURIComponent(`${repo.split("/")[0]}:${p.branch}`)}`);
    return this.toPull(found[0] ?? await this.as("coder", repo, "POST", "/pulls", { head: p.branch, base: p.base, title: p.title, body: p.body }));
  }

  async comment(repo: string, n: number, body: string, key: string, role: Role = "coder"): Promise<string> {
    const found = (await this.all(role, repo, `/issues/${n}/comments`)).find((c) => c.user?.type === "Bot" && c.body?.includes(marker(key)));
    return (found ?? await this.as(role, repo, "POST", `/issues/${n}/comments`, { body: `${body}\n\n${marker(key)}` })).html_url;
  }
  async review(repo: string, n: number, commit: string, body: string, key: string): Promise<string> {
    const found = (await this.all("reviewer", repo, `/pulls/${n}/reviews`)).find((c) => c.user?.type === "Bot" && c.body?.includes(marker(key)));
    return (found ?? await this.as("reviewer", repo, "POST", `/pulls/${n}/reviews`, { commit_id: commit, event: "COMMENT", body: `${body}\n\n${marker(key)}` })).html_url;
  }
  async check(repo: string, c: { commit: string; name: string; conclusion: Conclusion; title: string; summary: string; key: string; role?: Role }): Promise<string> {
    const role = c.role ?? "reviewer";
    const list = await this.as(role, repo, "GET", `/commits/${c.commit}/check-runs?per_page=100&check_name=${encodeURIComponent(c.name)}`);
    const found = list.check_runs.find((r: Json) => r.external_id === c.key);
    return (found ?? await this.as(role, repo, "POST", "/check-runs", {
      name: c.name, head_sha: c.commit, status: "completed", conclusion: c.conclusion, external_id: c.key, output: { title: c.title, summary: c.summary },
    })).html_url;
  }
  async checks(repo: string, commit: string): Promise<Check[]> {
    const list = await this.as("coder", repo, "GET", `/commits/${commit}/check-runs?per_page=100&filter=latest`);
    return list.check_runs.map((r: Json) => ({ name: r.name, app: r.app?.slug ?? "", done: r.status === "completed", passed: ["success", "neutral", "skipped"].includes(r.conclusion) }));
  }

  async tagExists(repo: string, tag: string): Promise<boolean> {
    try { await this.as("release", repo, "GET", `/git/ref/tags/${encodeURIComponent(tag)}`); return true; }
    catch (e) { if (e instanceof GitHubError && e.status === 404) return false; throw e; }
  }
  async createRelease(repo: string, r: { tag: string; commit: string; name: string; body: string }): Promise<string> {
    try { return (await this.as("release", repo, "GET", `/releases/tags/${encodeURIComponent(r.tag)}`)).html_url; }
    catch (e) { if (!(e instanceof GitHubError && e.status === 404)) throw e; }
    return (await this.as("release", repo, "POST", "/releases", { tag_name: r.tag, target_commitish: r.commit, name: r.name, body: r.body })).html_url;
  }
  async workflowRuns(repo: string, workflow: string, commit: string): Promise<WorkflowRun[]> {
    const list = await this.as("release", repo, "GET", `/actions/workflows/${encodeURIComponent(workflow)}/runs?event=release&head_sha=${commit}&per_page=100`);
    return list.workflow_runs.map((r: Json) => ({ tag: r.head_branch ?? "", status: r.status, conclusion: r.conclusion ?? null, url: r.html_url }));
  }

  async missingProtection(repo: string, base: string): Promise<string[]> {
    const rules: Json[] = await this.as("coder", repo, "GET", `/rules/branches/${encodeURIComponent(base)}`);
    const missing: string[] = [];
    for (const [type, what] of [["pull_request", "changes must go through a pull request"], ["non_fast_forward", "no force pushes"], ["update", "only the owner can merge"]] as const) {
      if (!rules.some((r) => r.type === type)) missing.push(what);
    }
    const pinned = rules.flatMap((r) => r.parameters?.required_status_checks ?? []).some((c: Json) => c.context === "forge/review" && c.integration_id === this.app("reviewer").id);
    if (!pinned) missing.push("forge/review must be required from the reviewer App");
    return missing;
  }
}

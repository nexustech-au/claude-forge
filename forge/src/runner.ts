import { createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { RoleConfig } from "./config";

export interface AgentInput {
  id: string; session: string; src: Uint8Array; deps: string | null; role: RoleConfig; instructions: string; prompt: string;
  files: Record<string, string>; schema: object; resume: boolean;
}
export type AgentOutcome =
  | { kind: "done"; result: unknown; patch: Uint8Array; usage: unknown; extraUsage: boolean }
  | { kind: "limit"; until: number }
  | { kind: "failed"; why: string; usage: unknown }
  /** Something outside the run broke, such as podman or Claude's service. Not the run's fault. */
  | { kind: "fault"; why: string };

export interface Runner {
  prepare(id: string, src: Uint8Array, command: string): Promise<{ ok: boolean; log: string; deps: string | null }>;
  agent(input: AgentInput): Promise<AgentOutcome>;
  verify(id: string, src: Uint8Array, deps: string | null, commands: string[]): Promise<{ ok: boolean; log: string }>;
  kill(id: string): Promise<void>;
  /** Removes every container and file left by runs that aren't in the list. */
  clean(keep: string[]): Promise<void>;
  forget(id: string): void;
}

const NETS = {
  prepare: { net: "forge-prepare", subnet: "10.89.201.0/24", proxy: "10.89.201.2", allow: "registry.npmjs.org" },
  agent: { net: "forge-agent", subnet: "10.89.202.0/24", proxy: "10.89.202.2", allow: "api.anthropic.com" },
} as const;
const LOCKED = ["--read-only", "--cap-drop=all", "--security-opt=no-new-privileges"];

interface StreamEvent {
  type: string; is_error?: boolean; subtype?: string; result?: string; structured_output?: unknown; usage?: unknown; api_error_status?: number | null;
  rate_limit_info?: { status?: string; resetsAt?: number; isUsingOverage?: boolean };
}

/** Reads what `claude -p` printed. Its text never decides anything; only these fields do. */
export function readStream(stream: string, code: number, now = Date.now()): Exclude<AgentOutcome, { kind: "done" }> | { kind: "done"; result: unknown; usage: unknown; extraUsage: boolean } {
  let result: StreamEvent | undefined;
  let rejectedUntil = 0, extraUsage = false;
  for (const line of stream.split("\n")) {
    let e: StreamEvent;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type === "rate_limit_event") {
      rejectedUntil = e.rate_limit_info?.status === "rejected" ? (e.rate_limit_info.resetsAt ?? 0) * 1000 || now + 30 * 60_000 : 0;
      extraUsage ||= Boolean(e.rate_limit_info?.isUsingOverage);
    }
    if (e?.type === "result") result = e;
  }
  const usage = result?.usage ?? null;
  if (rejectedUntil && (!result || result.is_error)) return { kind: "limit", until: Math.max(rejectedUntil, now) + 60_000 };
  if (!result) return { kind: "fault", why: `Claude ended without a result (exit ${code}).` };
  if (result.is_error) {
    const why = String(result.result ?? result.subtype ?? "error").slice(0, 500);
    if (result.api_error_status === 429) return { kind: "limit", until: now + 30 * 60_000 };
    return result.api_error_status ? { kind: "fault", why } : { kind: "failed", why, usage };
  }
  let value = result.structured_output;
  if (value === undefined) try { value = JSON.parse(result.result ?? ""); } catch { return { kind: "failed", why: "The result wasn't in the agreed form.", usage }; }
  return { kind: "done", result: value, usage, extraUsage };
}

export class Podman implements Runner {
  private ready = false;
  constructor(private opts: { dir: string; image: string; minutes: number }) { mkdirSync(join(opts.dir, "runs"), { recursive: true }); }

  private async podman(...args: string[]): Promise<{ code: number; out: string; err: string }> {
    const p = Bun.spawn(["podman", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 120_000 });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out, err };
  }
  private async must(...args: string[]): Promise<void> {
    const r = await this.podman(...args);
    if (r.code) throw new Error(`podman ${args[0]} ${args[1] ?? ""}: ${r.err.slice(0, 500)}`);
  }

  /** Each phase's own network, with no DNS and no way out except that phase's proxy. */
  private async network(): Promise<void> {
    const up = this.ready ? (await this.podman("ps", "--format", "{{.Names}}")).out.split("\n") : [];
    if (this.ready && Object.values(NETS).every((n) => up.includes(`${n.net}-proxy`))) return;
    if ((await this.podman("network", "exists", "forge-out")).code) await this.must("network", "create", "forge-out");
    for (const n of Object.values(NETS)) {
      if ((await this.podman("network", "exists", n.net)).code) await this.must("network", "create", "--internal", "--disable-dns", "--subnet", n.subnet, n.net);
      await this.podman("rm", "-f", "-t", "1", `${n.net}-proxy`);
      await this.must("run", "-d", "--name", `${n.net}-proxy`, ...LOCKED, "--memory=256m", "--pids-limit=64", "--network", "forge-out", "--network", `${n.net}:ip=${n.proxy}`, "-e", `ALLOW=${n.allow}`, this.opts.image, "/forge/proxy.ts");
    }
    await Bun.sleep(1500);
    this.ready = true;
  }

  private dir(id: string): string { const d = join(this.opts.dir, "runs", id); mkdirSync(d, { recursive: true }); return d; }

  private async box(id: string, phase: "prepare" | "agent" | "verify", files: Record<string, string | Uint8Array>, copies: Record<string, string | null>, job: object, minutes: number): Promise<{ tar: string; timedOut: boolean; err: string }> {
    await this.network();
    const dir = this.dir(id);
    const input = mkdtempSync(join(dir, "in-"));
    const tar = join(dir, `${phase}.tar`);
    try {
      for (const [name, data] of Object.entries({ ...files, "job.json": JSON.stringify({ mode: phase, commands: [], args: [], ...job }) })) writeFileSync(join(input, name), data);
      for (const [name, from] of Object.entries(copies)) if (from && existsSync(from)) await Bun.write(join(input, name), Bun.file(from));
      const name = `forge-run-${id}`;
      await this.podman("rm", "-f", "-t", "1", name);
      const net = phase === "verify" ? ["--network", "none"] : ["--network", NETS[phase].net, "--add-host", `proxy:${NETS[phase].proxy}`, "-e", "HTTPS_PROXY=http://proxy:8888", "-e", "HTTP_PROXY=http://proxy:8888"];
      const claude = phase === "agent" ? ["--secret", "claude-oauth,type=env,target=CLAUDE_CODE_OAUTH_TOKEN", "-e", "CLAUDE_CONFIG_DIR=/box/cfg", "-e", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"] : [];
      const pack = Bun.spawn(["tar", "-cf", "-", "-C", input, "."], { stdout: "pipe", env: { PATH: process.env.PATH ?? "", COPYFILE_DISABLE: "1" } });
      const p = Bun.spawn(["podman", "run", "--rm", "-i", "--name", name, ...LOCKED, "--user", "1000:1000", "--memory=5g", "--memory-swap=5g", "--pids-limit=512", "--cpus=3",
        "--tmpfs", "/box:rw,exec,nosuid,nodev,size=3g,mode=1777", ...net, ...claude, "-e", "CI=1", this.opts.image, "/forge/entry.ts"], { stdin: pack.stdout, stdout: "pipe", stderr: "pipe" });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; void this.kill(id); }, minutes * 60_000);
      const [err] = await Promise.all([new Response(p.stderr).text(), pipeline(Readable.fromWeb(p.stdout as never), createWriteStream(tar))]);
      await p.exited;
      clearTimeout(timer);
      return { tar, timedOut, err: err.slice(-1000) };
    } finally { rmSync(input, { recursive: true, force: true }); }
  }
  /** Reads one named file out of a run's tar, without unpacking it. */
  private member(tar: string, name: string, max = 20_000_000): Uint8Array | null {
    if (!existsSync(tar) || !statSync(tar).size) return null;
    const p = Bun.spawnSync(["tar", "-xOf", tar, name], { maxBuffer: max, stderr: "ignore" });
    return p.exitCode === 0 ? p.stdout : null;
  }
  private async keep(tar: string, name: string, to: string): Promise<void> {
    const p = Bun.spawn(["tar", "-xOf", tar, name], { stdout: Bun.file(to), stderr: "ignore" });
    if (await p.exited) rmSync(to, { force: true });
  }

  private async commands(id: string, phase: "prepare" | "verify", src: Uint8Array, deps: string | null, commands: string[]) {
    const b = await this.box(id, phase, { "src.tar": src }, { "deps.tar": deps }, { commands }, 15);
    const code = this.member(b.tar, "code"), log = this.member(b.tar, "log");
    if (b.timedOut) return { ok: false, log: "Stopped after 15 minutes.", tar: b.tar };
    if (!code || !log) return { ok: false, log: `The container failed. ${b.err}`, tar: b.tar };
    return { ok: Buffer.from(code).toString() === "0", log: Buffer.from(log).toString().slice(-8000), tar: b.tar };
  }
  async prepare(id: string, src: Uint8Array, command: string) {
    const r = await this.commands(id, "prepare", src, null, [command]);
    const deps = join(this.dir(id), "deps.tar");
    if (r.ok) await this.keep(r.tar, "deps.tar", deps);
    rmSync(r.tar, { force: true });
    return { ok: r.ok, log: r.log, deps: r.ok && existsSync(deps) ? deps : null };
  }
  async verify(id: string, src: Uint8Array, deps: string | null, commands: string[]) {
    const r = await this.commands(id, "verify", src, deps, commands);
    rmSync(r.tar, { force: true });
    return { ok: r.ok, log: r.log };
  }

  async agent(i: AgentInput): Promise<AgentOutcome> {
    const dir = this.dir(i.id);
    const session = join(dir, "session.tar"), patch = join(dir, "patch");
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", i.role.model, "--effort", i.role.effort, "--max-turns", String(i.role.maxTurns),
      ...(i.resume ? ["--resume", i.session] : ["--session-id", i.session]), "--json-schema", JSON.stringify(i.schema), "--append-system-prompt", i.instructions,
      "--setting-sources", "user", "--strict-mcp-config", "--permission-prompts", "none", "--add-dir", "/box/in",
      "--allowedTools", "Bash,Read,Edit,Write,Glob,Grep", "--disallowedTools", "WebFetch,WebSearch"];
    let b: { tar: string; timedOut: boolean; err: string };
    try {
      b = await this.box(i.id, "agent", { "src.tar": i.src, "prompt.md": i.resume ? "Continue from where you stopped." : i.prompt, ...i.files }, { "deps.tar": i.deps, ...(i.resume ? { "session.tar": session, patch } : {}) }, { args }, this.opts.minutes);
    } catch (e) { return { kind: "fault", why: String(e).slice(0, 500) }; }
    if (b.timedOut) return { kind: "failed", why: `Stopped after ${this.opts.minutes} minutes.`, usage: null };
    const stream = this.member(b.tar, "stream", 100_000_000), change = this.member(b.tar, "patch");
    if (!stream || !change) return { kind: "fault", why: `The container failed. ${b.err}` };
    writeFileSync(join(dir, "stream.jsonl"), stream, { mode: 0o600 });
    const out = readStream(Buffer.from(stream).toString(), Number(Buffer.from(this.member(b.tar, "code") ?? []).toString() || 1));
    if (out.kind === "limit") {
      await this.keep(b.tar, "session.tar", session);
      writeFileSync(patch, change);
    }
    rmSync(b.tar, { force: true });
    return out.kind === "done" ? { ...out, patch: change } : out;
  }

  async kill(id: string): Promise<void> { await this.podman("rm", "-f", "-t", "2", `forge-run-${id}`); }
  async clean(keep: string[]): Promise<void> {
    const names = (await this.podman("ps", "-a", "--format", "{{.Names}}")).out.split("\n").filter((n) => n.startsWith("forge-run-"));
    for (const n of names) await this.podman("rm", "-f", "-t", "1", n);
    const { readdirSync } = await import("node:fs");
    for (const d of readdirSync(join(this.opts.dir, "runs"))) if (!keep.includes(d)) this.forget(d);
  }
  /** Deletes a finished run's working files. Only its transcript stays. */
  forget(id: string): void {
    const dir = join(this.opts.dir, "runs", id);
    for (const f of ["session.tar", "patch", "deps.tar", "prepare.tar", "agent.tar", "verify.tar"]) rmSync(join(dir, f), { force: true });
  }
}

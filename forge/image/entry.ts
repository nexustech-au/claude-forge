/**
 * Runs inside a run's container. Files arrive as a tar on stdin and leave as a tar on stdout, so
 * nothing on the host is mounted. Everything it returns is treated as untrusted.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const IN = "/box/in", OUT = "/box/out", WORK = "/box/work", CFG = "/box/cfg";
for (const d of [IN, OUT, WORK, CFG, "/box/home"]) mkdirSync(d, { recursive: true });

const sh = (cmd: string[], opts: { cwd?: string; input?: string; out?: string } = {}) => {
  const p = Bun.spawnSync(cmd, {
    cwd: opts.cwd ?? WORK, stdin: opts.input ? Bun.file(opts.input) : "ignore",
    stdout: opts.out ? Bun.file(opts.out) : "pipe", stderr: opts.out ? Bun.file(`${opts.out}.err`) : "pipe",
  });
  return { code: p.exitCode, text: `${p.stdout ?? ""}${p.stderr ?? ""}` };
};
const must = (cmd: string[], opts = {}) => { const r = sh(cmd, opts); if (r.code) throw new Error(`${cmd[0]} ${cmd[1] ?? ""}: ${r.text.slice(0, 500)}`); return r.text; };

const unpack = Bun.spawn(["tar", "-xf", "-", "-C", IN], { stdin: "inherit" });
if (await unpack.exited) throw new Error("Couldn't read the input");
const job = JSON.parse(readFileSync(`${IN}/job.json`, "utf8")) as { mode: "prepare" | "agent" | "verify"; commands: string[]; args: string[] };
must(["tar", "-xf", `${IN}/src.tar`]);

const send: string[] = [];
const shell = (commands: string[]) => {
  let log = "", code = 0;
  for (const c of commands) {
    const r = sh(["sh", "-c", `${c} 2>&1`]);
    log += `$ ${c}\n${r.text.slice(-20_000)}\n[exit ${r.code}]\n`;
    code = r.code ?? 1;
    if (code) break;
  }
  writeFileSync(`${OUT}/log`, log);
  writeFileSync(`${OUT}/code`, String(code));
  send.push("log", "code");
};

if (job.mode === "agent") {
  const git = (...a: string[]) => must(["git", "-c", "user.name=forge", "-c", "user.email=forge@localhost", ...a]).trim();
  git("init", "-q");
  writeFileSync(`${WORK}/.git/info/exclude`, "node_modules\n");
  git("add", "-A", "-f");
  git("commit", "-q", "--allow-empty", "-m", "Starting point");
  const start = git("rev-parse", "HEAD");
  if (existsSync(`${IN}/deps.tar`)) must(["tar", "-xf", `${IN}/deps.tar`]);
  if (existsSync(`${IN}/patch`) && readFileSync(`${IN}/patch`).length) must(["git", "apply", "--whitespace=nowarn", `${IN}/patch`]);
  if (existsSync(`${IN}/session.tar`)) must(["tar", "-xf", `${IN}/session.tar`, "-C", CFG]);
  const r = sh(["claude", ...job.args], { input: `${IN}/prompt.md`, out: `${OUT}/stream` });
  writeFileSync(`${OUT}/code`, String(r.code));
  git("add", "-A");
  sh(["git", "diff", "--cached", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", start], { out: `${OUT}/patch` });
  must(["tar", "-cf", `${OUT}/session.tar`, "-C", CFG, "."]);
  send.push("stream", "stream.err", "code", "patch", "session.tar");
} else {
  if (existsSync(`${IN}/deps.tar`)) must(["tar", "-xf", `${IN}/deps.tar`]);
  shell(job.commands);
  if (job.mode === "prepare") {
    must(["sh", "-c", `find . -name node_modules -type d -prune -print0 | tar --null -T - -cf ${OUT}/deps.tar`]);
    send.push("deps.tar");
  }
}
const pack = Bun.spawn(["tar", "-cf", "-", "-C", OUT, ...send], { stdout: "inherit" });
process.exit(await pack.exited);

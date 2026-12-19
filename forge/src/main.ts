import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "@nexustech/logger";
import { type RepoConfig, loadConfig } from "./config";
import { Store } from "./db";
import { GitRepo } from "./git";
import { GitHub } from "./github";
import { Orchestrator } from "./orchestrator";
import { Podman } from "./runner";

const config = loadConfig(process.env.FORGE_CONFIG ?? "/etc/forge/config.json");
mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
const store = new Store(join(config.dataDir, "forge.sqlite"), config.limits);
const command = process.argv[2] ?? "run";

if (command === "stop") {
  store.pause("stopped", null);
  console.log("Stopping. Any run ends within a minute, and nothing more is published.");
} else if (command === "start") {
  store.db.exec("DELETE FROM pause");
  console.log("Started.");
} else if (command === "status") {
  for (const p of store.pauses()) console.log(`Paused: ${p.reason}${p.until ? `, until ${new Date(p.until).toISOString()}` : ""}`);
  for (const r of store.runs("open")) console.log(`Running: ${r.role}, since ${r.started}`);
  for (const i of store.items()) console.log(`${i.repo}#${i.issue}  ${i.state}  attempts ${i.attempts}, runs ${i.runs}${i.pr ? `, pull request ${i.pr}` : ""}`);
} else if (command === "run") {
  const log = createLogger("forge");
  const claudeToken = readFileSync(config.claudeTokenFile, "utf8").trim();
  if (claudeToken.length < 20) throw new Error("The Claude token file is empty");
  const repos = new Map<string, GitRepo>();
  const git = (r: RepoConfig) => {
    let g = repos.get(r.name);
    if (!g) repos.set(r.name, (g = new GitRepo(join(config.dataDir, "git"), r.name, `https://github.com/${r.name}.git`)));
    return g;
  };
  const ntfyToken = config.ntfyTokenFile ? readFileSync(config.ntfyTokenFile, "utf8").trim() : "";
  const notify = async (title: string, body: string, url?: string) => {
    if (!config.ntfyUrl) return;
    const r = await fetch(config.ntfyUrl, { method: "POST", body: body || title, headers: { title, ...(ntfyToken ? { authorization: `Bearer ${ntfyToken}` } : {}), ...(url ? { click: url } : {}) }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`ntfy answered ${r.status}`);
  };
  const forge = new Orchestrator({ config, store, host: new GitHub(config.apps), runner: new Podman({ dir: config.dataDir, image: config.image, minutes: config.limits.minutes }), git, claudeToken, log, notify });
  let stopping = false;
  for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => { stopping = true; log.info("Shutting down"); setTimeout(() => process.exit(0), 500); });
  await forge.recover();
  log.info("Forge started", { repos: config.repos.map((r) => r.name) });
  let working: Promise<unknown> | null = null;
  while (!stopping) {
    try { await forge.poll(); } catch (e) { log.error("Poll failed", { error: String(e) }); }
    working ??= forge.work().catch((e) => log.error("Work failed", { error: String(e) })).finally(() => { working = null; });
    await Bun.sleep(config.pollSeconds * 1000);
  }
} else {
  console.error("Use: run, stop, start or status");
  process.exit(2);
}

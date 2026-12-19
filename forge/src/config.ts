import { readFileSync } from "node:fs";

export type Role = "coder" | "reviewer";
/** `botId` is the App's user id on GitHub, which ties a commit to it. */
export interface App { id: number; botId: number; slug: string; key: string }
export interface RoleConfig { model: string; effort: string; maxTurns: number }
export interface RepoConfig {
  name: string;
  base: string;
  /** Installs dependencies, with the package registry reachable. Leave out if there are none. */
  prepare?: string;
  /** Each runs with no network. Any failure fails the attempt. */
  verify: string[];
  /** Names of the CI checks that must pass before review. */
  ci: string[];
  refusedPaths?: string[];
  /** Set to false to leave people's own pull requests alone. */
  reviewPeople?: boolean;
  /** Shown on the pull request, so the owner knows what merging does. */
  mergeNote?: string;
}
export interface Config {
  label: string;
  /** On a pull request, lets it through without a review. */
  skipLabel: string;
  pollSeconds: number;
  dataDir: string;
  image: string;
  claudeTokenFile: string;
  ntfyUrl?: string;
  ntfyTokenFile?: string;
  apps: Record<Role, App>;
  roles: Record<Role, RoleConfig>;
  limits: { attempts: number; runs: number; minutes: number };
  repos: RepoConfig[];
}

export function loadConfig(path: string): Config {
  if (process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is set. The Forge runs on the subscription only, so it won't start.");
  const c = JSON.parse(readFileSync(path, "utf8")) as Config & { apps: Record<Role, App & { keyFile: string }> };
  for (const role of ["coder", "reviewer"] as const) {
    if (!c.apps?.[role]?.id || !c.apps[role].botId || !c.roles?.[role]?.model) throw new Error(`Configuration is missing the ${role} app or role`);
    c.apps[role].key = readFileSync(c.apps[role].keyFile, "utf8");
  }
  for (const r of c.repos ?? []) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r.name)) throw new Error(`Bad repository name: ${r.name}`);
    if (!r.base || !r.verify?.length || !r.ci?.length) throw new Error(`${r.name} needs base, verify and ci`);
  }
  if (!c.repos?.length) throw new Error("No repositories configured");
  return c;
}

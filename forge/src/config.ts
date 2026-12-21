import { readFileSync } from "node:fs";
import type { ReleaseConfig } from "./release";

export type Role = "coder" | "reviewer" | "release";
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
  /** Lets a pull request with a release label be released when it's merged. Needs the release App. */
  release?: ReleaseConfig & {
    /** Added to the message saying the release worked, such as what still needs approving. */
    note?: string;
  };
}
export interface Config {
  label: string;
  /** On a pull request, lets it through without a review. */
  skipLabel: string;
  /** Followed by patch, minor or major. Default `forge-release:`. */
  releaseLabel?: string;
  pollSeconds: number;
  dataDir: string;
  image: string;
  claudeTokenFile: string;
  ntfyUrl?: string;
  ntfyTokenFile?: string;
  apps: Record<"coder" | "reviewer", App> & { release?: App };
  roles: Record<"coder" | "reviewer", RoleConfig> & { release?: RoleConfig };
  limits: { attempts: number; runs: number; minutes: number };
  repos: RepoConfig[];
}

export function loadConfig(path: string): Config {
  if (process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is set. The Forge runs on the subscription only, so it won't start.");
  const c = JSON.parse(readFileSync(path, "utf8")) as Config & { apps: Record<string, App & { keyFile: string }> };
  const roles = ["coder", "reviewer", ...(c.apps?.release || c.repos?.some((r) => r.release) ? ["release"] : [])] as Role[];
  for (const role of roles) {
    const app = c.apps?.[role] as (App & { keyFile: string }) | undefined;
    if (!app?.id || !app.botId || !c.roles?.[role]?.model) throw new Error(`Configuration is missing the ${role} app or role`);
    app.key = readFileSync(app.keyFile, "utf8");
  }
  c.releaseLabel ??= "forge-release:";
  for (const r of c.repos ?? []) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r.name)) throw new Error(`Bad repository name: ${r.name}`);
    if (!r.base || !r.verify?.length || !r.ci?.length) throw new Error(`${r.name} needs base, verify and ci`);
    if (r.release && (!/^[\w.-]+\.ya?ml$/.test(r.release.workflow ?? "") || !r.release.packages?.length)) throw new Error(`${r.name} needs a release workflow file and packages`);
  }
  if (!c.repos?.length) throw new Error("No repositories configured");
  return c;
}

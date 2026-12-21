/**
 * The one release process the Forge supports, kept strict on purpose:
 * - packages live in `packages/<dir>` (a `package.json`) or `crates/<dir>` (a `Cargo.toml`), or the repository is one package;
 * - a package's tag is its name without the npm scope, then `-v` and the version, such as `au-tax-v1.2.0`;
 * - `.github/workflows/publish.yml` runs when a GitHub release is published, and does the publishing.
 * Pure functions: nothing here touches git or GitHub.
 */

export type Level = "patch" | "minor" | "major";
export const LEVELS: Level[] = ["patch", "minor", "major"];
export const WORKFLOW = "publish.yml";
export const WORKFLOW_PATH = `.github/workflows/${WORKFLOW}`;

/** What one package's release will be, once the round has decided. */
export interface Planned { dir: string; manifest: string; name: string; from: string | null; to: string; tag: string; level: Level; reason: string; notes: string }

export class PlanError extends Error {}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const parse = (v: string) => SEMVER.exec(v)?.slice(1).map(Number) as [number, number, number] | undefined;

export function bump(version: string, level: Level): string {
  const v = parse(version);
  if (!v) throw new PlanError(`The version ${version} isn't a plain x.y.z version, so it can't be bumped.`);
  const [a, b, c] = v;
  if (level === "major") return `${a + 1}.0.0`;
  if (level === "minor") return `${a}.${b + 1}.0`;
  return `${a}.${b}.${c + 1}`;
}

export const tagFor = (name: string, version: string) => `${name.replace(/^@[^/]+\//, "")}-v${version}`;

/** The newest of a package's release tags, from every tag in the repository. */
export function lastTag(name: string, tags: string[]): string | null {
  const prefix = tagFor(name, "");
  const ours = tags.filter((t) => t.startsWith(prefix) && parse(t.slice(prefix.length)));
  const key = (t: string) => parse(t.slice(prefix.length)) as [number, number, number];
  return ours.sort((x, y) => key(y)[0] - key(x)[0] || key(y)[1] - key(x)[1] || key(y)[2] - key(x)[2])[0] ?? null;
}

/** The manifests that could be packages, given every file path in the tree. */
export function manifests(paths: string[]): string[] {
  return paths.filter((p) => /^(package\.json|Cargo\.toml|packages\/[^/]+\/package\.json|crates\/[^/]+\/Cargo\.toml)$/.test(p));
}
export const dirOf = (manifest: string) => (manifest.includes("/") ? manifest.slice(0, manifest.lastIndexOf("/")) : "");

/** The package's name and version, or null if it isn't released: a private package, or a workspace with no package of its own. */
export function readManifest(file: string, text: string): { name: string; version: string } | null {
  if (file.endsWith("package.json")) {
    const j = JSON.parse(text) as { name?: unknown; version?: unknown; private?: unknown };
    if (j.private === true) return null;
    if (typeof j.name !== "string" || typeof j.version !== "string") throw new PlanError(`${file} has no name or version.`);
    return { name: j.name, version: j.version };
  }
  if (!/^\[package\]\s*$/m.test(text)) return null;
  const pkg = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? "";
  if (/^publish\s*=\s*false/m.test(pkg)) return null;
  if (/^version\.workspace\s*=/m.test(pkg)) throw new PlanError(`${file} takes its version from the workspace, which the Forge doesn't change.`);
  const name = /^name\s*=\s*"([^"]+)"/m.exec(pkg)?.[1];
  const version = /^version\s*=\s*"([^"]+)"/m.exec(pkg)?.[1];
  if (!name || !version) throw new PlanError(`${file} has no name or version.`);
  return { name, version };
}

/** Sets the version in a manifest, changing nothing else. */
export function setManifestVersion(file: string, text: string, from: string, to: string): string {
  let out: string;
  if (file.endsWith("package.json")) {
    out = text.replace(new RegExp(`^(\\s*"version"\\s*:\\s*")${escape(from)}(")`, "m"), `$1${to}$2`);
    const before = JSON.parse(text), after = JSON.parse(out);
    if (after.version !== to || JSON.stringify({ ...before, version: to }) !== JSON.stringify(after)) throw new PlanError(`Couldn't change the version in ${file} safely.`);
  } else {
    out = text.replace(/^(\[package\]\s*$[\s\S]*?^version\s*=\s*")([^"]+)(")/m, (all, a, v, b) => (v === from ? `${a}${to}${b}` : all));
    if (readManifest(file, out)?.version !== to) throw new PlanError(`Couldn't change the version in ${file} safely.`);
  }
  return out;
}

/** Updates a lockfile's own entry for the package, if it records the old version. Otherwise leaves it. */
export function setLockVersion(file: string, text: string, p: { dir: string; name: string; from: string; to: string }): string {
  if (file === "bun.lock") {
    const re = new RegExp(`("${escape(p.dir)}"\\s*:\\s*\\{\\s*"name"\\s*:\\s*"${escape(p.name)}"\\s*,\\s*"version"\\s*:\\s*")${escape(p.from)}(")`);
    return text.replace(re, `$1${p.to}$2`);
  }
  // Cargo.lock: the [[package]] entry with this name and no source is the workspace's own crate.
  return text.replace(new RegExp(`(\\[\\[package\\]\\]\\nname = "${escape(p.name)}"\\nversion = ")${escape(p.from)}("\\n(?!source))`), `$1${p.to}$2`);
}

function escape(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** A person's reply choosing a different level: the whole comment is the word. */
export function levelReply(body: string): Level | null {
  const w = body.trim().replace(/^`|`$/g, "").toLowerCase();
  return LEVELS.includes(w as Level) ? (w as Level) : null;
}

/** True when the workflow runs on a published release. */
export const startsOnRelease = (yaml: string) => /^\s*release\s*:/m.test(yaml) && /published/.test(yaml);

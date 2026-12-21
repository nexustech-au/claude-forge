/** Working out what a release changes. Pure functions: nothing here touches git or GitHub. */

export type Level = "patch" | "minor" | "major";
export const LEVELS: Level[] = ["patch", "minor", "major"];

/** A package that can be released: a folder with a `package.json` or a `Cargo.toml`. */
export interface PackageConfig {
  /** The folder, such as `packages/au-tax`. A final `/*` means every folder in it. */
  path: string;
  /** The tag, with `{dir}` for the folder's name and `{version}`. Default `{dir}-v{version}`. */
  tag?: string;
}
export interface ReleaseConfig {
  /** The workflow file that a published release starts, such as `publish.yml`. */
  workflow: string;
  packages: PackageConfig[];
}

export interface Planned { dir: string; manifest: string; name: string; from: string; to: string; tag: string }

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function bump(version: string, level: Level): string {
  const m = SEMVER.exec(version);
  if (!m) throw new PlanError(`The version ${version} isn't a plain x.y.z version, so it can't be bumped.`);
  const [a, b, c] = m.slice(1).map(Number) as [number, number, number];
  if (level === "major") return `${a + 1}.0.0`;
  if (level === "minor") return `${a}.${b + 1}.0`;
  return `${a}.${b}.${c + 1}`;
}

export class PlanError extends Error {}

/** The folders a release can come from, given every file path in the tree. */
export function packageDirs(config: ReleaseConfig, paths: string[]): { dir: string; manifest: string; tag: string }[] {
  const out: { dir: string; manifest: string; tag: string }[] = [];
  for (const p of config.packages) {
    const wild = p.path.endsWith("/*");
    const root = wild ? p.path.slice(0, -2) : p.path;
    for (const file of paths) {
      const m = /^(.*)\/(package\.json|Cargo\.toml)$/.exec(file);
      if (!m) continue;
      const dir = m[1] as string;
      const fits = wild ? dir.startsWith(`${root}/`) && !dir.slice(root.length + 1).includes("/") : dir === root;
      if (fits && !out.some((o) => o.dir === dir)) out.push({ dir, manifest: file, tag: p.tag ?? "{dir}-v{version}" });
    }
  }
  return out;
}

export const tagFor = (template: string, dir: string, version: string) => template.replaceAll("{dir}", dir.split("/").at(-1) as string).replaceAll("{version}", version);

/** The package's name and version, read from its manifest. */
export function readManifest(file: string, text: string): { name: string; version: string } {
  if (file.endsWith("package.json")) {
    const j = JSON.parse(text) as { name?: unknown; version?: unknown };
    if (typeof j.name !== "string" || typeof j.version !== "string") throw new PlanError(`${file} has no name or version.`);
    return { name: j.name, version: j.version };
  }
  const pkg = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? "";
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
    if (readManifest(file, out).version !== to) throw new PlanError(`Couldn't change the version in ${file} safely.`);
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

/** The label's level, or why the labels can't be used. */
export function levelFrom(labels: string[], prefix: string): Level | PlanError | null {
  const found = labels.filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length));
  if (!found.length) return null;
  if (found.length > 1) return new PlanError(`It has more than one release label: ${found.join(", ")}. Keep one.`);
  return LEVELS.includes(found[0] as Level) ? (found[0] as Level) : new PlanError(`\`${prefix}${found[0]}\` isn't a release label. Use patch, minor or major.`);
}

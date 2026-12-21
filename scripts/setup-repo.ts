// Gets a repository ready for the Forge: two rulesets and two labels, and with --release, the release labels and a rule
// that only the release App and admins can make release tags.
//
//   bun scripts/setup-repo.ts <org>/<repo> --ci <check name> [--ci <another>] [--release] [--reviewer-app <id>] [--release-app <id>] [--apply]
//
// Without --apply it only says what it would do. It uses your `gh` login, which must be an admin of the
// repository. It never changes a ruleset or label that's already there, so it's safe to run again.

import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const DEFAULT_BRANCH = { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } };

/** Two, because one ruleset with a bypass would let an admin skip failing checks as well as merge. */
export function rulesets(ci: string[], reviewerApp: number) {
  return [
    {
      name: "forge-checks", target: "branch", enforcement: "active", conditions: DEFAULT_BRANCH, bypass_actors: [],
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        { type: "pull_request", parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: true, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } },
        { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: [...ci.map((context) => ({ context })), { context: "forge/review", integration_id: reviewerApp }] } },
      ],
    },
    {
      // 5 is GitHub's id for the repository admin role. Admins merge by ticking the bypass box on a pull request.
      name: "forge-owner-merges", target: "branch", enforcement: "active", conditions: DEFAULT_BRANCH,
      bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
      rules: [{ type: "update" }],
    },
  ];
}

/** Release tags, such as au-tax-v1.2.0, can only be made by the release App and admins, and never moved or deleted. */
export function tagRuleset(releaseApp: number) {
  return {
    name: "forge-release-tags", target: "tag", enforcement: "active",
    conditions: { ref_name: { include: ["refs/tags/*-v*"], exclude: [] } },
    bypass_actors: [{ actor_id: releaseApp, actor_type: "Integration", bypass_mode: "always" }, { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
    rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
  };
}

const RELEASE_LABELS = [
  { name: "forge-release:patch", color: "0e8a16", description: "Release this as a patch when it's merged" },
  { name: "forge-release:minor", color: "0e8a16", description: "Release this as a minor version when it's merged" },
  { name: "forge-release:major", color: "b60205", description: "Release this as a major version when it's merged" },
];

const LABELS = [
  { name: "forge", color: "5319e7", description: "Approved for the Forge to work on" },
  { name: "forge-skip", color: "c5def5", description: "Let this pull request through without a Forge review" },
];

function stop(why: string): never { console.error(why); process.exit(1); }

async function gh(path: string, body?: unknown) {
  const p = Bun.spawn(["gh", "api", path, ...(body ? ["--method", "POST", "--input", "-"] : [])], { stdin: body ? new Blob([JSON.stringify(body)]) : "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code) stop(`GitHub refused ${path}: ${err.trim() || out.trim()}`);
  return JSON.parse(out);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { ci: { type: "string", multiple: true }, "reviewer-app": { type: "string" }, "release-app": { type: "string" }, release: { type: "boolean" }, apply: { type: "boolean" }, force: { type: "boolean" } } });
  const name = positionals[0] ?? "";
  const ci = values.ci ?? [];
  if (!/^[\w.-]+\/[\w.-]+$/.test(name) || !ci.length) stop("usage: bun scripts/setup-repo.ts <org>/<repo> --ci <check name> [--ci <another>] [--reviewer-app <id>] [--apply]");

  const saved = async (role: string, given: string | undefined) => {
    const f = Bun.file(join(process.env.FORGE_KEY_DIR ?? join(homedir(), ".config", "forge", "apps"), `${role}.json`));
    const id = Number(given ?? ((await f.exists()) ? (await f.json()).id : 0));
    if (!Number.isInteger(id) || id <= 0) stop(`No ${role} App found. Run scripts/register-apps.ts first, or pass --${role}-app <id>.`);
    return id;
  };
  const app = await saved("reviewer", values["reviewer-app"]);
  const releaseApp = values.release ? await saved("release", values["release-app"]) : 0;

  const repo = await gh(`repos/${name}`);
  if (repo.owner.type !== "Organization") stop(`${repo.owner.login} is a personal account. The Forge needs the repository to be in an organisation.`);
  if (!repo.permissions?.admin) stop(`Your gh login isn't an admin of ${name}.`);

  // A required check that never reports would block every merge.
  const runs = await gh(`repos/${name}/commits/${encodeURIComponent(repo.default_branch)}/check-runs?per_page=100`);
  const seen = [...new Set<string>(runs.check_runs.filter((r: { app?: { slug?: string } }) => r.app?.slug === "github-actions").map((r: { name: string }) => r.name))];
  const apply = values.apply ?? false;
  const unseen = ci.filter((c) => !seen.includes(c));
  if (unseen.length) {
    const msg = `No check named ${unseen.map((c) => `"${c}"`).join(" or ")} has run on the latest ${repo.default_branch} commit. ${seen.length ? `Checks seen there: ${seen.join(", ")}` : "No GitHub Actions checks were seen there"}. A required check that never runs would block every merge.`;
    if (apply && !values.force) stop(`${msg}\nNothing was changed. Fix --ci, or add --force if the check is new.`);
    console.warn(`${msg}\n`);
  }
  const rules: { name: string }[] = await gh(`repos/${name}/rulesets?includes_parents=false&per_page=100`);
  const labels: { name: string }[] = await gh(`repos/${name}/labels?per_page=100`);
  let todo = 0;
  const each = async (kind: string, path: string, wanted: { name: string }[], have: { name: string }[]) => {
    for (const w of wanted) {
      if (have.some((h) => h.name === w.name)) { console.log(`Already there, not changed: ${kind} ${w.name}`); continue; }
      todo++;
      if (apply) await gh(path, w);
      console.log(`${apply ? "Added" : "Would add"}: ${kind} ${w.name}`);
    }
  };
  await each("label", `repos/${name}/labels`, [...LABELS, ...(releaseApp ? RELEASE_LABELS : [])], labels);
  await each("ruleset", `repos/${name}/rulesets`, [...rulesets(ci, app), ...(releaseApp ? [tagRuleset(releaseApp)] : [])], rules);

  if (!apply && todo) { console.log("\nNothing was changed. Add --apply to do it."); return; }
  console.log(`
Still to do:
1. Make sure CI jobs that run on pull requests have no secrets. Coder's code runs in them.
2. Install the Coder and Reviewer Apps on ${name}.
3. On the Forge's host, add this to the "repos" list in ~/.config/forge/config.json. Change "verify" to
   the commands that check this repository: they must pass with no network. Then restart the Forge with
   systemctl --user restart forge

${JSON.stringify({ name, base: repo.default_branch, prepare: "bun install --frozen-lockfile --ignore-scripts", verify: ["bun test"], ci, ...(releaseApp ? { release: { workflow: "publish.yml", packages: [{ path: "packages/*" }] } } : {}) }, null, 2)}${releaseApp ? `

   "release" names the workflow a published GitHub release starts, and the folders that hold packages.
   Tags are "<folder>-v<version>" unless a package gives its own, such as { "path": "packages/peppol", "tag": "au-einvoice-v{version}" }.
4. Install the Release App on ${name} too.` : ""}`);
}

if (import.meta.main) await main();

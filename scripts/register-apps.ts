// Registers the Forge's GitHub Apps from apps/*.json (docs/design/concepts/identities).
//
//   bun scripts/register-apps.ts <github-org>
//
// Open the printed address and press one button per role. GitHub asks you to confirm, then
// sends a one-time code back here, which is exchanged for the App's id and private key.
// Keys are saved outside the repository, readable only by you, and are never printed.

import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Release is optional: register it only if the Forge will make releases.
const ROLES = ["coder", "reviewer", "release"] as const;
type Role = (typeof ROLES)[number];

const org = process.argv[2] ?? "";
if (!/^[a-z0-9-]+$/i.test(org)) {
  console.error("usage: bun scripts/register-apps.ts <github-org>");
  process.exit(1);
}
const account = await fetch(`https://api.github.com/users/${org}`, { headers: { "user-agent": "forge-register-apps" } }).then((r) => r.json() as Promise<{ type?: string }>, () => null);
if (account?.type === "User") {
  console.error(`${org} is a personal account. The Forge needs an organisation: create a free one, and keep your repositories there.`);
  process.exit(1);
}
const port = Number(process.env.PORT ?? 7391);
const origin = `http://localhost:${port}`;
const keyDir = process.env.FORGE_KEY_DIR ?? join(homedir(), ".config", "forge", "apps");
await mkdir(keyDir, { recursive: true, mode: 0o700 });
await chmod(keyDir, 0o700);

const states = new Map<string, Role>();
const exists = (path: string) => stat(path).then(() => true, () => false);
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Register the Forge's GitHub Apps</title>
<style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}
section{border:1px solid #8886;border-radius:8px;padding:1rem;margin:1rem 0}button{font:inherit;padding:.5rem 1rem}</style>
${body}</html>`,
    {
      status,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
    },
  );
}

async function home(): Promise<Response> {
  let body = `<h1>Register the Forge's GitHub Apps</h1><p>Owner: <b>${escapeHtml(org)}</b>. Register each App, then install it on the test repository only.</p>`;
  for (const role of ROLES) {
    const manifest = await Bun.file(new URL(`../apps/${role}.json`, import.meta.url)).json();
    // App names are unique across GitHub, and at most 34 characters.
    manifest.name = `${org.slice(0, 33 - manifest.name.length)} ${manifest.name}`;
    const permissions = Object.entries(manifest.default_permissions).map(([k, v]) => `${k}: ${v}`).join(", ");
    body += `<section><h2>${escapeHtml(manifest.name)}</h2><p>${escapeHtml(permissions)}</p>`;
    if (await exists(join(keyDir, `${role}.json`))) {
      const { slug } = await Bun.file(join(keyDir, `${role}.json`)).json();
      const link = `https://github.com/organizations/${org}/settings/apps/${encodeURIComponent(slug)}/installations`;
      body += `<p>Registered. <a href="${link}" target="_blank" rel="noreferrer">Install it</a></p></section>`;
      continue;
    }
    const state = crypto.randomUUID();
    states.set(state, role);
    const value = escapeHtml(JSON.stringify({ ...manifest, redirect_url: `${origin}/callback` }));
    body += `<form method="post" action="https://github.com/organizations/${org}/settings/apps/new?state=${state}">
<input type="hidden" name="manifest" value="${value}"><button>Register ${role}</button></form></section>`;
  }
  return page(body);
}

async function callback(url: URL): Promise<Response> {
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const role = states.get(state);
  if (!role || !/^[\w-]+$/.test(code)) return page("<h1>Unexpected request</h1><p>Go back and start again.</p>", 400);
  states.delete(state);

  const res = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
    method: "POST",
    headers: { accept: "application/vnd.github+json", "user-agent": "forge-register-apps" },
  });
  if (!res.ok) return page(`<h1>GitHub refused the code (${res.status})</h1><p>Codes expire after an hour. Start again.</p>`, 502);

  // The client and webhook secrets in the reply aren't needed, so they aren't kept.
  const app = (await res.json()) as { id: number; slug: string; pem: string; owner?: { login?: string } };
  await writeFile(join(keyDir, `${role}.pem`), app.pem, { mode: 0o600, flag: "wx" });
  // The key is already safe, and GitHub gives it only once, so a failed lookup here isn't fatal.
  const bot = await fetch(`https://api.github.com/users/${encodeURIComponent(`${app.slug}[bot]`)}`, { headers: { "user-agent": "forge-register-apps" } })
    .then(async (r) => (r.ok ? ((await r.json()) as { id: number }).id : null), () => null);
  await writeFile(
    join(keyDir, `${role}.json`),
    `${JSON.stringify({ role, id: app.id, botId: bot, slug: app.slug, owner: app.owner?.login }, null, 2)}\n`,
    { mode: 0o600, flag: "wx" },
  );
  console.log(`registered ${role}: "id": ${app.id}, "botId": ${bot ?? `(see "id" at https://api.github.com/users/${app.slug}%5Bbot%5D)`}, "slug": "${app.slug}"`);
  return Response.redirect(`${origin}/`, 303);
}

Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.headers.get("host") !== `localhost:${port}`) return new Response("wrong host", { status: 403 });
    if (req.method !== "GET") return new Response("not allowed", { status: 405 });
    if (url.pathname === "/") return home();
    if (url.pathname === "/callback") return callback(url);
    return new Response("not found", { status: 404 });
  },
});
console.log(`Open ${origin}/  (keys go to ${keyDir})`);

import { createHash } from "node:crypto";

export const hash = (...parts: string[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export const slug = (title: string): string =>
  title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "change";

/** The token itself, and the parts of it that survive base64 at each of the three byte alignments. */
export function tokenForms(token: string): string[] {
  const forms = [token];
  for (let pad = 0; pad < 3; pad++) {
    const raw = Buffer.concat([Buffer.alloc(pad), Buffer.from(token)]);
    const whole = raw.toString("base64").replace(/=+$/, "");
    const core = whole.slice(pad === 0 ? 0 : 4, -2);
    forms.push(core, core.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return [...new Set(forms)].filter((f) => f.length >= 12);
}

export const holdsToken = (text: string, token: string): boolean => {
  const joined = text.replace(/\r?\n[+ -]?/g, "");
  return tokenForms(token).some((f) => text.includes(f) || joined.includes(f));
};

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bgithub_pat_\w{30,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bnpm_[A-Za-z0-9]{30,}/, /\bxox[abpr]-[\w-]{20,}/,
];
export const looksSecret = (text: string): boolean => SECRETS.some((r) => r.test(text));

/** Makes a model's text safe to post: no mentions, no hidden comments, no closing keywords, limited length. */
export function forPosting(text: string, max = 6000): string {
  const clean = text
    .replace(/<!--|-->/g, "")
    .replaceAll("@", "@\u200b")
    .replace(/\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(:?\s+)(?=[\w./-]*#\d|https?:)/gi, "$1\u200b$2");
  return clean.length > max ? `${clean.slice(0, max)}\n\n(Shortened.)` : clean;
}

export const marker = (id: string): string => `<!-- forge:${id} -->`;

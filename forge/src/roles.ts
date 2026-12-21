import { readFileSync } from "node:fs";
import type { Role } from "./config";
import { hash } from "./text";

const text = { type: "string" } as const;
export const SCHEMAS = {
  coder: {
    type: "object", additionalProperties: false, required: ["outcome", "summary", "testing"],
    properties: { outcome: { type: "string", enum: ["done", "question"] }, title: { ...text, description: "A short pull request title" }, summary: text, testing: text, question: text },
  },
  reviewer: {
    type: "object", additionalProperties: false, required: ["decision", "summary", "findings"],
    properties: {
      decision: { type: "string", enum: ["pass", "findings"] }, summary: text,
      findings: { type: "array", items: { type: "object", additionalProperties: false, required: ["file", "problem"], properties: { file: text, line: { type: "integer" }, problem: text } } },
    },
  },
  release: {
    type: "object", additionalProperties: false, required: ["ready", "problems", "packages"],
    properties: {
      ready: { type: "boolean" },
      problems: { type: "array", items: text, description: "What must be fixed before releasing. Empty when ready" },
      packages: {
        type: "array",
        items: {
          type: "object", additionalProperties: false, required: ["name", "level", "reason", "notes"],
          properties: { name: text, level: { type: "string", enum: ["patch", "minor", "major"] }, reason: { ...text, description: "One sentence: why this level" }, notes: { ...text, description: "The release notes, in Markdown" } },
        },
      },
    },
  },
} as const;

export interface ReleaseResult { ready: boolean; problems: string[]; packages: Record<string, { level: "patch" | "minor" | "major"; reason: string; notes: string }> }
/** The round's answer, or null if it doesn't cover exactly these packages, or contradicts itself. */
export function releaseResult(v: unknown, names: string[]): ReleaseResult | null {
  const r = v as Record<string, unknown> | null;
  if (!r || typeof r.ready !== "boolean" || !Array.isArray(r.problems) || !Array.isArray(r.packages)) return null;
  const problems = r.problems.map(str).map((p) => p.trim()).filter(Boolean);
  if (r.ready === problems.length > 0) return null;
  const packages: ReleaseResult["packages"] = {};
  for (const p of r.packages as Record<string, unknown>[]) {
    const name = str(p?.name), level = p?.level, reason = str(p?.reason).trim(), notes = str(p?.notes).trim();
    if (!names.includes(name) || packages[name] || !["patch", "minor", "major"].includes(level as string)) return null;
    if (r.ready && (!reason || !notes || notes.length > 5000 || reason.length > 500)) return null;
    packages[name] = { level: level as "patch" | "minor" | "major", reason, notes };
  }
  if (r.ready && Object.keys(packages).length !== names.length) return null;
  return { ready: r.ready, problems, packages };
}

export interface CoderResult { outcome: "done" | "question"; title: string; summary: string; testing: string; question: string }
export interface ReviewResult { decision: "pass" | "findings"; summary: string; findings: { file: string; line: number | null; problem: string }[] }

const str = (v: unknown) => (typeof v === "string" ? v : "");
export function coderResult(v: unknown): CoderResult | null {
  const r = v as Record<string, unknown> | null;
  if (!r || (r.outcome !== "done" && r.outcome !== "question") || !str(r.summary)) return null;
  if (r.outcome === "question" && !str(r.question)) return null;
  return { outcome: r.outcome, title: str(r.title), summary: str(r.summary), testing: str(r.testing), question: str(r.question) };
}
/** A pass with findings, or findings with none listed, contradicts itself and isn't accepted. */
export function reviewResult(v: unknown): ReviewResult | null {
  const r = v as Record<string, unknown> | null;
  if (!r || (r.decision !== "pass" && r.decision !== "findings") || !str(r.summary) || !Array.isArray(r.findings)) return null;
  const findings = r.findings.map((f) => ({ file: str(f?.file), line: Number.isInteger(f?.line) ? (f.line as number) : null, problem: str(f?.problem) })).filter((f) => f.problem);
  if ((r.decision === "pass") !== (findings.length === 0)) return null;
  return { decision: r.decision, summary: str(r.summary), findings };
}

export function instructions(role: Role): { text: string; hash: string } {
  const t = readFileSync(new URL(`../roles/${role}.md`, import.meta.url), "utf8");
  return { text: t, hash: hash(t, JSON.stringify(SCHEMAS[role])).slice(0, 12) };
}

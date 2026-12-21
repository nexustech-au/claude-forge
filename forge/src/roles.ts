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
    type: "object", additionalProperties: false, required: ["notes"],
    properties: { notes: { ...text, description: "The release notes, in Markdown" } },
  },
} as const;

/** Release notes, or null if they're missing or too long to be notes. */
export function releaseResult(v: unknown): string | null {
  const n = str((v as Record<string, unknown> | null)?.notes).trim();
  return n && n.length <= 5000 ? n : null;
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

import { createHash } from 'crypto';
import { type Fs } from './media.ts';

export const KINDS = ['missed_word', 'changed_word', 'garbled', 'wrong_language', 'onscreen_text_mismatch', 'spelled_letters', 'other'] as const;
export const SEVERITIES = ['high', 'medium', 'low'] as const;

export type Issue = {
  t_s: number; kind: (typeof KINDS)[number]; expected: string; heard_or_seen: string; severity: (typeof SEVERITIES)[number];
};

/** One issue as the model returned it: every field is untrusted until validated. */
type RawIssue = { t_s?: unknown; kind?: unknown; expected?: unknown; heard_or_seen?: unknown; severity?: unknown };

export type Report = {
  version: 1;
  video: string;
  sha256: string;
  script: string;
  model: string;
  verdict: 'PASS' | 'FLAG';
  issues: Issue[];
  /** blocking issues pass 1 reported that an independent second pass did not repeat */
  unconfirmed: Issue[];
  /** issues whose timestamp is outside the measured file: recorded with the reason, never counted */
  out_of_range: Array<{ issue: Issue; reason: string }>;
  passes: number;
  summary: string;
  usage: { promptTokens: number; outputTokens: number; totalTokens: number };
  createdAt: string;
};

export const CONFIRM_WINDOW_S = 15;

export function sha256Text(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/** FLAG when any counted issue is high or medium. The verdict is computed here, never taken from the model's word. */
export function verdictFromIssues(issues: Issue[]): 'PASS' | 'FLAG' {
  return issues.some((i) => i.severity === 'high' || i.severity === 'medium') ? 'FLAG' : 'PASS';
}

/** Validate the model's answer. Throws on anything malformed: an unreadable answer must never become a PASS. */
export function parseAnswer(raw: string): { issues: Issue[]; summary: string } {
  let obj: { issues?: unknown; summary?: unknown } | null;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error(`model answer is not JSON: ${raw.slice(0, 200)}`);
  }
  if (!obj || !Array.isArray(obj.issues)) throw new Error('model answer has no issues array');
  const issues = (obj.issues as RawIssue[]).map((i, n) => {
    if (!(KINDS as readonly unknown[]).includes(i?.kind) || !(SEVERITIES as readonly unknown[]).includes(i?.severity)
      || typeof i?.t_s !== 'number' || typeof i?.expected !== 'string' || typeof i?.heard_or_seen !== 'string') {
      throw new Error(`model issue #${n} is malformed: ${JSON.stringify(i).slice(0, 200)}`);
    }
    return { t_s: i.t_s as number, kind: i.kind as Issue['kind'], expected: i.expected as string, heard_or_seen: i.heard_or_seen as string, severity: i.severity as Issue['severity'] };
  });
  return { issues, summary: typeof obj.summary === 'string' ? obj.summary : '' };
}

export const isBlocking = (i: Issue) => i.severity === 'high' || i.severity === 'medium';

/** A single pass is noisy, so a blocking issue only counts when a second independent pass reports the same kind of
 * issue within 15 s of it. The match is one-to-one: one second-pass answer can confirm one first-pass issue, and the
 * nearest pair in time is matched first, so two defects close together cannot both be confirmed by the same answer. */
export function confirmIssues(first: Issue[], second: Issue[]): { confirmed: Issue[]; unconfirmed: Issue[] } {
  const blocking = first.filter(isBlocking);
  const pairs: Array<{ a: number; b: number; d: number }> = [];
  for (let a = 0; a < blocking.length; a++) {
    for (let b = 0; b < second.length; b++) {
      const d = Math.abs(second[b].t_s - blocking[a].t_s);
      if (second[b].kind === blocking[a].kind && d <= CONFIRM_WINDOW_S) pairs.push({ a, b, d });
    }
  }
  pairs.sort((x, y) => x.d - y.d); // nearest in time first
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  for (const p of pairs) {
    if (usedA.has(p.a) || usedB.has(p.b)) continue;
    usedA.add(p.a);
    usedB.add(p.b);
  }
  const confirmed: Issue[] = [];
  const unconfirmed: Issue[] = [];
  for (const i of first) {
    if (!isBlocking(i)) { confirmed.push(i); continue; }
    (usedA.has(blocking.indexOf(i)) ? confirmed : unconfirmed).push(i);
  }
  return { confirmed, unconfirmed };
}

export function reportPath(video: string): string {
  return `${video}.qa.json`;
}

/** The upload gate. It passes only when the report exists, says PASS, and belongs to THIS file's bytes. */
export function assertQaPass(video: string, fs: Fs): Report {
  const rp = reportPath(video);
  if (!fs.exists(rp)) throw new Error(`no QA report for ${video}. Run the QA pass first.`);
  let r: Report;
  try {
    r = JSON.parse(fs.read(rp)) as Report;
  } catch {
    throw new Error(`QA report ${rp} is unreadable`);
  }
  if (r.verdict !== 'PASS') throw new Error(`QA report for ${video} is ${r.verdict}, not PASS`);
  const actual = fs.sha256(video);
  if (r.sha256 !== actual) {
    throw new Error(`QA report is for a different file (report sha256 ${String(r.sha256).slice(0, 12)}, this file ${actual.slice(0, 12)}). Re-run the QA pass.`);
  }
  return r;
}

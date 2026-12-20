/**
 * Risk scoring
 * Single source of truth for the score shown in the run summary and reports.
 * Rule-based and explainable: every point comes with a reason.
 */

export interface RiskInput {
  /** false when the run was not syscall-traced: the score would be a guess */
  traced: boolean;
  secretsAccessed: number;
  writesOutsideRepo: number;
  remoteEndpoints: number;
  daemonSockets: number;
}

export interface RiskResult {
  score: number;
  level: string;
  reasons: string[];
}

export function calculateRisk(input: RiskInput): RiskResult {
  if (!input.traced) {
    return {
      score: 0,
      level: "Unknown ⚪",
      reasons: ["run was not traced, so activity outside the git diff is unknown"],
    };
  }

  const reasons: string[] = [];
  let score = 0;

  if (input.secretsAccessed > 0) {
    score += input.secretsAccessed * 10;
    reasons.push(`${input.secretsAccessed} credential file(s) opened`);
  }
  if (input.daemonSockets > 0) {
    score += input.daemonSockets * 5;
    reasons.push(`${input.daemonSockets} daemon socket(s) used (work outside the trace)`);
  }
  if (input.writesOutsideRepo > 0) {
    score += Math.min(input.writesOutsideRepo * 3, 15);
    reasons.push(`${input.writesOutsideRepo} file(s) written outside the repository`);
  }
  if (input.remoteEndpoints > 0) {
    score += Math.min(input.remoteEndpoints, 10);
    reasons.push(`${input.remoteEndpoints} remote endpoint(s) contacted`);
  }

  return { score, level: riskLevel(score), reasons };
}

export function riskLevel(score: number): string {
  if (score >= 25) return "High 🔴";
  if (score >= 10) return "Medium 🟡";
  return "Low 🟢";
}

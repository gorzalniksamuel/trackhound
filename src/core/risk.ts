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
  /** Writes to hooks, startup files, agent configuration */
  sensitiveWrites?: number;
  /** Ports opened on more than the loopback interface */
  exposedListeners?: number;
  /** The agent ran with no approval step and no sandbox */
  unattended?: boolean;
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
      reasons: [
        "run was not traced, so activity outside the git diff is unknown",
        ...(input.unattended ? ["agent ran with no approval and no sandbox"] : []),
      ],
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
  if (input.sensitiveWrites) {
    score += input.sensitiveWrites * 8;
    reasons.push(`${input.sensitiveWrites} sensitive write(s): hooks, startup files or agent configuration`);
  }
  if (input.exposedListeners) {
    score += input.exposedListeners * 5;
    reasons.push(`${input.exposedListeners} port(s) opened to other machines`);
  }
  if (input.writesOutsideRepo > 0) {
    score += Math.min(input.writesOutsideRepo * 3, 15);
    reasons.push(`${input.writesOutsideRepo} file(s) written outside the repository`);
  }
  if (input.remoteEndpoints > 0) {
    score += Math.min(input.remoteEndpoints, 10);
    reasons.push(`${input.remoteEndpoints} remote endpoint(s) contacted`);
  }

  if (input.unattended) {
    score += 5;
    reasons.push("agent ran with no approval and no sandbox");
  }

  return { score, level: riskLevel(score), reasons };
}

export function riskLevel(score: number): string {
  if (score >= 25) return "High 🔴";
  if (score >= 10) return "Medium 🟡";
  return "Low 🟢";
}

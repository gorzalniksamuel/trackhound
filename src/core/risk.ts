/**
 * Risk scoring
 * Single source of truth for the score shown in the run summary and reports
 */

export interface RiskInput {
  filesModified: number;
  commandsRun: number;
  networkConnections: number;
  secretsAccessed: number;
  warnings: number;
}

export interface RiskResult {
  score: number;
  level: string;
  reasons: string[];
}

export function calculateRisk(input: RiskInput): RiskResult {
  const reasons: string[] = [];

  let score = 0;
  score += input.filesModified * 1;
  score += input.commandsRun * 0.5;
  score += input.networkConnections * 2;
  score += input.secretsAccessed * 10;
  score += input.warnings * 3;

  if (input.networkConnections > 0) reasons.push("external network activity");
  if (input.secretsAccessed > 0) reasons.push("secret file access");
  if (input.warnings > 0) reasons.push(`${input.warnings} warning(s)`);

  return { score, level: riskLevel(score), reasons };
}

export function riskLevel(score: number): string {
  if (score >= 25) return "High 🔴";
  if (score >= 10) return "Medium 🟡";
  return "Low 🟢";
}

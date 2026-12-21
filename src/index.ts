/**
 * Trackhound public API
 */

export { Trackhound } from "./core/trackhound.js";
export { calculateRisk, riskLevel } from "./core/risk.js";
export { ActivityCollector, classify, secretCategory, defaultZoneContext } from "./core/activity.js";
export { detectTracer, readTrace, LineAssembler, TraceInterpreter } from "./recorders/syscall-tracer.js";
export { snapshotTree, diffTrees } from "./recorders/git-tree.js";
export { ReportGenerator } from "./reports/report-generator.js";
export { VERSION } from "./version.js";
export { createDashboardServer } from "./dashboard/server.js";
export { findRuns, loadRun, buildTimeline } from "./dashboard/data.js";
export * from "./types/index.js";

export { AGENT_PROFILES, detectAgent, assessPosture } from "./agents/profiles.js";
export type { AgentProfile, Posture } from "./agents/profiles.js";
export { parseSessionLog, sessionLogFormat } from "./agents/transcripts.js";
export type { SessionLog, ToolCall } from "./agents/transcripts.js";

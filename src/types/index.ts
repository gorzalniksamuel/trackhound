/**
 * Trackhound Types
 */

import type { Activity } from "../core/activity.js";
import type { FileChange } from "../recorders/git-tree.js";

export type { Activity, FileChange };

export interface TrackhoundOptions {
  name?: string;
  agent?: string;
  /** Set false to run without the syscall tracer (git diff only) */
  trace?: boolean;
}

export interface RunResult {
  runId: string;
  durationMs: number;
  exitCode: number;
  warnings: string[];
}

export interface GitInfo {
  isRepo: boolean;
  branch?: string;
  commit?: string;
  dirty?: boolean;
}

/** What this run can and cannot vouch for. */
export interface Coverage {
  /** Process tree traced at the syscall level */
  syscalls: boolean;
  tracer?: string;
  /** Exact before/after snapshot of the working tree */
  gitSnapshot: boolean;
  notes: string[];
}

export interface RunSummary {
  filesChanged: number;
  commandsRun: number;
  filesRead: number;
  filesWritten: number;
  writesOutsideRepo: number;
  secretsAccessed: number;
  remoteEndpoints: number;
  daemonSockets: number;
  riskScore: number;
  riskLevel: string;
  riskReasons: string[];
}

export interface RunManifest {
  schema: string;
  run: {
    id: string;
    name?: string;
    timestamp: string;
    durationMs: number;
    exitCode: number;
  };
  agent: {
    name: string;
    command: string[];
  };
  repo: {
    root: string;
    git: GitInfo;
  };
  coverage: Coverage;
  summary: RunSummary;
  warnings: string[];
}

/** Everything a report is built from; stored as manifest.json + activity.json */
export interface RunRecord {
  manifest: RunManifest;
  activity: Activity | null;
  changes: FileChange[] | null;
}

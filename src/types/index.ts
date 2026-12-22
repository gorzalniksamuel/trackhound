/**
 * Trackhound Types
 */

import type { Activity, SensitiveWrite } from "../core/activity.js";
import type { Posture } from "../agents/profiles.js";
import type { SessionLogFormat, SessionSettings, ToolCall, TokenUsage } from "../agents/transcripts.js";
import type { FileChange } from "../recorders/git-tree.js";

export type { Activity, FileChange, Posture, SensitiveWrite, ToolCall };

export interface TrackhoundOptions {
  name?: string;
  agent?: string;
  /** Set false to run without the syscall tracer (git diff only) */
  trace?: boolean;
  /** Where the record is kept: in the project (default) or in the user's own store */
  store?: "project" | "central";
  /** Print nothing: the terminal belongs to the agent */
  quiet?: boolean;
  /**
   * For agents recorded automatically. The agent's exit is reported through
   * `onAgentDone` as soon as it happens; processes it left running are
   * neither waited for in the foreground nor stopped.
   */
  detach?: boolean;
  onAgentDone?: (exitCode: number) => void;
  /** The process of a session that was already running when recording began */
  attachedPid?: number;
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
  /** Tool calls listed in the agent's own session log; absent when no log was found */
  toolCalls?: number;
  /** What the person typed, per the agent's session log */
  prompts?: number;
  /** Files that are only the agent's own housekeeping (see FileActivity.internal) */
  internalFiles?: number;
  sensitiveWrites?: number;
  exposedListeners?: number;
  backgroundProcesses?: number;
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
    /** Approval and sandbox settings; present for agents Trackhound knows */
    posture?: Posture;
    /** The agent's own session log, when it wrote one during the run */
    session?: { format: SessionLogFormat; path: string; settings: SessionSettings; usage?: TokenUsage };
  };
  repo: {
    root: string;
    git: GitInfo;
  };
  coverage: Coverage;
  summary: RunSummary;
  sensitiveWrites?: SensitiveWrite[];
  warnings: string[];
}

/** Everything a report is built from; stored as manifest.json + activity.json */
export interface RunRecord {
  manifest: RunManifest;
  activity: Activity | null;
  changes: FileChange[] | null;
  toolCalls?: ToolCall[] | null;
}

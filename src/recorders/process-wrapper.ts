/**
 * Process Wrapper
 * Runs the agent attached to the user's terminal and reports how it ended.
 */

import { spawn, ChildProcess } from "child_process";
import { readFileSync } from "fs";
import { constants as osConstants } from "os";

/** Shell convention: a process killed by signal N exits with 128 + N. */
export function exitCodeFor(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  if (signal) return 128 + (osConstants.signals[signal] ?? 0);
  return 0;
}

export class ProcessWrapper {
  private child?: ChildProcess;

  /**
   * @param viaTracer true when argv starts a tracer that runs the agent as
   *   its child; signals are then delivered to the agent, not the tracer.
   */
  spawn(argv: string[], options: { cwd: string; viaTracer: boolean }): Promise<number> {
    this.viaTracer = options.viaTracer;

    return new Promise((resolve, reject) => {
      // stdio is inherited: the agent talks to the real terminal, so
      // interactive agents behave exactly as they do without trackhound.
      this.child = spawn(argv[0], argv.slice(1), {
        cwd: options.cwd,
        stdio: "inherit",
        shell: false,
      });

      this.child.on("close", (code, signal) => resolve(exitCodeFor(code, signal)));
      this.child.on("error", (err: NodeJS.ErrnoException) => {
        reject(err.code === "ENOENT" ? new Error(`Command not found: ${argv[0]}`) : err);
      });
    });
  }

  private viaTracer = false;

  kill(signal: NodeJS.Signals): void {
    if (!this.child?.pid) return;

    if (this.viaTracer) {
      // strace shields itself from fatal signals while it writes its log;
      // signal the agent (its child) and strace follows it out.
      const targets = childPids(this.child.pid);
      if (targets.length > 0) {
        for (const pid of targets) {
          try {
            process.kill(pid, signal);
          } catch {
            // already gone
          }
        }
        return;
      }
    }
    this.child.kill(signal);
  }

  isRunning(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }
}

function childPids(pid: number): number[] {
  try {
    return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf-8")
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

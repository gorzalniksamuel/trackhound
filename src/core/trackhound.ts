/**
 * Trackhound Core
 * Orchestrates one recorded run of an agent.
 */

import { createReadStream, createWriteStream } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { constants as osConstants } from "os";
import { pipeline } from "stream/promises";
import { createGzip } from "zlib";
import { nanoid } from "nanoid";
import { ProcessWrapper } from "../recorders/process-wrapper.js";
import { detectTracer, tracedArgv, readTrace, TracerInfo } from "../recorders/syscall-tracer.js";
import { snapshotTree, diffTrees, gitInfo, FileChange } from "../recorders/git-tree.js";
import {
  Activity,
  ActivityCollector,
  classify,
  defaultZoneContext,
  writesOutsideRepo,
  remoteEndpoints,
  daemonSockets,
} from "./activity.js";
import { calculateRisk } from "./risk.js";
import { ReportGenerator } from "../reports/report-generator.js";
import { Coverage, RunManifest, RunResult, RunSummary, TrackhoundOptions } from "../types/index.js";

export class Trackhound {
  private readonly runId: string;
  private readonly runDir: string;
  private readonly cwd = process.cwd();
  private readonly startTime = new Date();
  private readonly processWrapper = new ProcessWrapper();
  private pendingSignal?: NodeJS.Signals;

  constructor(private options: TrackhoundOptions) {
    this.runId = this.generateRunId();
    this.runDir = path.join(this.cwd, ".trackhound", "runs", this.runId);
  }

  /**
   * Record a run of the given agent command.
   * `agentArgv` is the command exactly as the user typed it after `--`;
   * it is executed without a shell so quoting and spaces survive.
   */
  async run(agentArgv: string[]): Promise<RunResult> {
    if (agentArgv.length === 0 || !agentArgv[0]) {
      throw new Error("No agent command specified");
    }

    const removeSignalHandlers = this.installSignalHandlers();
    try {
      await fs.mkdir(this.runDir, { recursive: true });

      const tracer = this.options.trace === false ? null : detectTracer();
      const traceLog = path.join(this.runDir, "trace.log");
      const treeBefore = await snapshotTree(this.cwd);

      // A single argument containing spaces (`trackhound run "npm test"`) is
      // a shell command line; anything else is run directly, with no shell.
      const command = agentArgv.length === 1 && /\s/.test(agentArgv[0])
        ? ["/bin/sh", "-c", agentArgv[0]]
        : agentArgv;

      // Run the agent, unless we were told to stop while still setting up
      const exitCode = this.pendingSignal
        ? 128 + (osConstants.signals[this.pendingSignal] ?? 0)
        : await this.processWrapper.spawn(tracer ? tracedArgv(tracer, traceLog, command) : command, {
            cwd: this.cwd,
            viaTracer: !!tracer,
          });

      const treeAfter = treeBefore ? await snapshotTree(this.cwd) : null;

      return await this.finalize(agentArgv, exitCode, tracer, traceLog, treeBefore, treeAfter);
    } finally {
      removeSignalHandlers();
    }
  }

  /**
   * Keep trackhound alive when it is interrupted, so the run is still
   * finalized (manifest + report) once the agent has exited.
   */
  private installSignalHandlers(): () => void {
    const forward = (signal: NodeJS.Signals) => {
      if (this.processWrapper.isRunning()) {
        this.processWrapper.kill(signal);
      } else {
        // Agent not started yet: remember it so we never launch it
        this.pendingSignal = signal;
      }
    };
    const onSigint = () => {
      // Ctrl-C in a terminal is delivered to the whole foreground process
      // group, so a running agent already has it; forwarding it again would
      // look like a second Ctrl-C to the agent.
      if (process.stdin.isTTY && this.processWrapper.isRunning()) return;
      forward("SIGINT");
    };
    const onSigterm = () => forward("SIGTERM");
    const onSighup = () => forward("SIGHUP");

    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.on("SIGHUP", onSighup);

    return () => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      process.off("SIGHUP", onSighup);
    };
  }

  private async finalize(
    agentArgv: string[],
    exitCode: number,
    tracer: TracerInfo | null,
    traceLog: string,
    treeBefore: string | null,
    treeAfter: string | null
  ): Promise<RunResult> {
    const durationMs = Date.now() - this.startTime.getTime();
    const warnings: string[] = [];
    const notes: string[] = [];

    // --- Files changed, from git ------------------------------------------
    let changes: FileChange[] | null = null;
    if (treeBefore && treeAfter) {
      const diff = await diffTrees(this.cwd, treeBefore, treeAfter);
      changes = diff.changes;
      await fs.writeFile(path.join(this.runDir, "changes.patch"), diff.patch);
    } else {
      notes.push("Not a git repository: no before/after content diff.");
    }

    // --- Everything else, from the kernel trace ---------------------------
    let activity: Activity | null = null;
    if (tracer) {
      activity = await this.readActivity(traceLog);
      await fs.writeFile(path.join(this.runDir, "activity.json"), JSON.stringify(activity, null, 2));
      await gzipInPlace(traceLog);
    } else {
      const why = this.options.trace === false
        ? "tracing was switched off"
        : process.platform === "linux"
          ? "strace is not installed or not permitted to trace here"
          : `syscall tracing is only available on Linux, not ${process.platform}`;
      notes.push(
        `NOT TRACED (${why}): commands, file reads, writes outside the repository and network connections were not recorded.`
      );
      warnings.push(`Run was not traced: ${why}. Only the git diff is known.`);
    }

    if (activity) {
      for (const s of activity.secrets) {
        warnings.push(`Credential file opened (${s.access}): ${s.path}`);
      }
      for (const d of daemonSockets(activity)) {
        warnings.push(`Talked to the ${d.daemon} daemon (${d.address}); what it did on the agent's behalf is outside the trace`);
      }
      const outside = writesOutsideRepo(activity);
      if (outside.length > 0) {
        warnings.push(`${outside.length} file(s) written outside the repository`);
      }
    }

    const coverage: Coverage = {
      syscalls: !!activity,
      tracer: tracer?.version,
      gitSnapshot: changes !== null,
      notes,
    };

    const risk = calculateRisk({
      traced: !!activity,
      secretsAccessed: activity?.secrets.length ?? 0,
      writesOutsideRepo: activity ? writesOutsideRepo(activity).length : 0,
      remoteEndpoints: activity ? remoteEndpoints(activity).length : 0,
      daemonSockets: activity ? daemonSockets(activity).length : 0,
    });

    const summary: RunSummary = {
      filesChanged: changes?.length ?? 0,
      commandsRun: activity?.commands.reduce((n, c) => n + c.count, 0) ?? 0,
      filesRead: activity ? activity.files.filter((f) => f.reads > 0).length + activity.systemFilesRead : 0,
      filesWritten: activity?.files.filter((f) => f.writes > 0).length ?? 0,
      writesOutsideRepo: activity ? writesOutsideRepo(activity).length : 0,
      secretsAccessed: activity?.secrets.length ?? 0,
      remoteEndpoints: activity ? remoteEndpoints(activity).length : 0,
      daemonSockets: activity ? daemonSockets(activity).length : 0,
      riskScore: risk.score,
      riskLevel: risk.level,
      riskReasons: risk.reasons,
    };

    const manifest: RunManifest = {
      schema: "trackhound.manifest.v2",
      run: {
        id: this.runId,
        name: this.options.name,
        timestamp: this.startTime.toISOString(),
        durationMs,
        exitCode,
      },
      agent: {
        name: this.options.agent || path.basename(agentArgv[0]),
        command: agentArgv,
      },
      repo: {
        root: this.cwd,
        git: await gitInfo(this.cwd),
      },
      coverage,
      summary,
      warnings,
    };

    await fs.writeFile(path.join(this.runDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    if (changes) {
      await fs.writeFile(path.join(this.runDir, "changes.json"), JSON.stringify(changes, null, 2));
    }

    const generator = new ReportGenerator({ manifest, activity, changes });
    await fs.writeFile(path.join(this.runDir, "report.md"), generator.generateMarkdown());
    await fs.writeFile(path.join(this.runDir, "report.html"), generator.generateHtml());

    console.log("\n" + generator.generateSummary());

    return { runId: this.runId, durationMs, exitCode, warnings };
  }

  /** Condense the trace into activity.json and write events.jsonl. */
  private async readActivity(traceLog: string): Promise<Activity> {
    const ctx = defaultZoneContext(this.cwd);
    const collector = new ActivityCollector(ctx);
    const events = createWriteStream(path.join(this.runDir, "events.jsonl"));

    try {
      for await (const event of readTrace(traceLog, this.cwd)) {
        collector.add(event);

        // events.jsonl is the readable timeline; the full, unfiltered record
        // stays in trace.log.gz. Skip device noise and reads of system files.
        if (event.kind === "open") {
          const zone = classify(event.path, ctx);
          if (zone === "device" || (zone === "system" && !event.write)) continue;
        }
        const { ts, ...rest } = event;
        events.write(JSON.stringify({ ts: new Date(ts * 1000).toISOString(), runId: this.runId, ...rest }) + "\n");
      }
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error; // tracer wrote nothing
    }

    await new Promise<void>((resolve) => events.end(resolve));
    return collector.result();
  }

  private generateRunId(): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
    return `${timestamp}_${nanoid(6)}`;
  }
}

async function gzipInPlace(file: string): Promise<void> {
  try {
    await pipeline(createReadStream(file), createGzip(), createWriteStream(file + ".gz"));
    await fs.rm(file);
  } catch {
    // Keep the uncompressed log if compression fails
  }
}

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
import { snapshotTree, diffTrees, gitInfo, isGitRepo, existedBefore, FileChange } from "../recorders/git-tree.js";
import {
  Activity,
  ActivityCollector,
  attribute,
  classify,
  defaultZoneContext,
  writesOutsideRepo,
  settleCreated,
  remoteEndpoints,
  daemonSockets,
  sensitiveWrites,
} from "./activity.js";
import { detectAgent, assessPosture, Posture, AGENT_PROFILES } from "../agents/profiles.js";
import { parseSessionLog, sessionLogFormat, SessionLog } from "../agents/transcripts.js";
import { calculateRisk } from "./risk.js";
import { rememberRepo, knownRepos } from "./registry.js";
import { runDirFor, pruneRuns } from "./store.js";
import { loadConfig } from "./config.js";
import { markAttached, unmarkAttached } from "./sessions.js";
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
    this.runDir = runDirFor(options.store ?? "project", this.cwd, this.runId);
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
      if ((this.options.store ?? "project") === "project") await rememberRepo(this.cwd);
      // What is running, for anyone looking before the record is complete
      await fs.writeFile(path.join(this.runDir, "start.json"), JSON.stringify({
        id: this.runId,
        startedAt: this.startTime.toISOString(),
        cwd: this.cwd,
        command: agentArgv,
        ...(this.options.name ? { name: this.options.name } : {}),
      }, null, 2));

      const detected = this.options.trace === false ? null : detectTracer();
      // Processes a detached run leaves behind must survive the tracer
      const tracer = detected && this.options.detach ? { ...detected, killOnExit: false } : detected;
      const traceLog = path.join(this.runDir, "trace.log");
      const treeBefore = await snapshotTree(this.cwd, this.leftOut);

      // A single argument containing spaces (`trackhound run "npm test"`) is
      // a shell command line; anything else is run directly, with no shell.
      const command = agentArgv.length === 1 && /\s/.test(agentArgv[0])
        ? ["/bin/sh", "-c", agentArgv[0]]
        : agentArgv;

      // The agent can tell that it is recorded, and a wrapper does not record it twice
      const env: NodeJS.ProcessEnv = { ...process.env, TRACKHOUND_RUN_ID: this.runId };
      delete env.TRACKHOUND_RECORDER;
      delete env.TRACKHOUND_STDIO;
      const started = reopenStdio(command, process.env.TRACKHOUND_STDIO);

      let reported = false;
      const report = (code: number) => {
        if (reported) return;
        reported = true;
        this.options.onAgentDone?.(code);
      };
      // A detached run whose agent left processes running: say that the
      // agent is done and write the record as it stands, while the tracer
      // stays with those processes.
      let early: Promise<unknown> | undefined;

      // Run the agent, unless we were told to stop while still setting up
      const exitCode = this.pendingSignal
        ? 128 + (osConstants.signals[this.pendingSignal] ?? 0)
        : await this.processWrapper.spawn(tracer ? tracedArgv(tracer, traceLog, started) : started, {
            cwd: this.cwd,
            env,
            viaTracer: !!tracer,
            onAgentExited: () => {
              if (this.options.detach) {
                early = (async () => {
                  report((await agentExitCode(traceLog)) ?? 0);
                  const after = treeBefore ? await snapshotTree(this.cwd, this.leftOut) : null;
                  await this.finalize(agentArgv, 0, tracer, traceLog, treeBefore, after, true);
                })().catch(() => undefined);
                return;
              }
              if (this.options.quiet) return;
              console.error(
                "\n🐕 The agent has exited; still tracing processes it left running. " +
                  "Trackhound finishes when they do (Ctrl-C stops them and writes the report now)."
              );
            },
          });

      await early;
      report(exitCode);
      const treeAfter = treeBefore ? await snapshotTree(this.cwd, this.leftOut) : null;

      const result = await this.finalize(agentArgv, exitCode, tracer, traceLog, treeBefore, treeAfter);
      const { retentionDays } = await loadConfig();
      if (retentionDays > 0) await pruneRuns(retentionDays, await knownRepos()).catch(() => 0);
      return result;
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
      // Stopping the tracer of a detached run would break what the agent left running
      if (this.options.detach && this.processWrapper.onlyBackgroundLeft()) return;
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
      if (process.stdin.isTTY && this.processWrapper.isRunning() && !this.processWrapper.onlyBackgroundLeft()) return;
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

  /**
   * Record a session that is already running. The tracer is attached by the
   * caller (it may need more rights than this process has): `attachTracer`
   * is given the log to write and answers with the tracer's process id, or
   * null when it could not attach. The record is written when the tracer
   * ends, which is when the session and everything it started have ended.
   */
  async recordAttached(agentArgv: string[], attachTracer: (traceLog: string) => Promise<number | null>): Promise<RunResult | null> {
    const pid = this.options.attachedPid!;
    await fs.mkdir(this.runDir, { recursive: true });
    await fs.writeFile(path.join(this.runDir, "start.json"), JSON.stringify({
      id: this.runId,
      startedAt: this.startTime.toISOString(),
      cwd: this.cwd,
      command: agentArgv,
      attachedPid: pid,
    }, null, 2));
    const traceLog = path.join(this.runDir, "trace.log");
    const treeBefore = await snapshotTree(this.cwd, this.leftOut);

    const tracerPid = await attachTracer(traceLog);
    if (tracerPid === null) {
      await fs.rm(this.runDir, { recursive: true, force: true });
      return null;
    }
    await markAttached(pid, this.runId);
    try {
      while (isAlive(tracerPid)) await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      await unmarkAttached(pid);
    }

    const tracer = detectTracer() ?? { bin: "strace", version: "strace", seccompBpf: false, killOnExit: false };
    const treeAfter = treeBefore ? await snapshotTree(this.cwd, this.leftOut) : null;
    const result = await this.finalize(agentArgv, 0, tracer, traceLog, treeBefore, treeAfter);
    const { retentionDays } = await loadConfig();
    if (retentionDays > 0) await pruneRuns(retentionDays, await knownRepos()).catch(() => 0);
    return result;
  }

  /** Program names that are the agent itself, so its own launcher is not taken for a command it ran */
  private agentPrograms(agentArgv: string[]): string[] {
    const named = this.options.agent ? AGENT_PROFILES.find((p) => p.name === this.options.agent)?.binaries : undefined;
    return named ?? detectAgent(agentArgv)?.binaries ?? [];
  }

  /** Files the git snapshots could not take in */
  private leftOut = new Set<string>();

  private async finalize(
    agentArgv: string[],
    tracerExitCode: number,
    tracer: TracerInfo | null,
    traceLog: string,
    treeBefore: string | null,
    treeAfter: string | null,
    /** Written while processes the agent left behind are still being traced */
    provisional = false
  ): Promise<RunResult> {
    const durationMs = Date.now() - this.startTime.getTime();
    const warnings: string[] = [];
    const notes: string[] = [];
    if (this.options.attachedPid) {
      notes.push(
        `The session was already running when recording began at ${this.startTime.toISOString()}: ` +
          "what it did before that, including earlier changes to files, is not in this record."
      );
    }
    if (provisional) {
      notes.push(
        "Processes the agent left running were still going when this record was written. " +
          "It covers the run up to the agent's exit and is rewritten in full when they end."
      );
    }

    // --- Files changed, from git ------------------------------------------
    let changes: FileChange[] | null = null;
    if (treeBefore && treeAfter) {
      const diff = await diffTrees(this.cwd, treeBefore, treeAfter);
      changes = diff.changes;
      if (this.leftOut.size > 0) {
        const names = [...this.leftOut];
        notes.push(
          `The git snapshot left out ${names.length} file(s) git could not read or that were gone again: ` +
            `${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}. Changes to them are not in the content diff.`
        );
      }
      await fs.writeFile(path.join(this.runDir, "changes.patch"), diff.patch);
    } else {
      notes.push(
        (await isGitRepo(this.cwd))
          ? "The git snapshot of the working tree failed (git could not add a file): no before/after content diff."
          : "Not a git repository: no before/after content diff."
      );
    }

    // --- Everything else, from the kernel trace ---------------------------
    let activity: Activity | null = null;
    if (tracer) {
      activity = await this.readActivity(traceLog, treeBefore, this.agentPrograms(agentArgv));
      await fs.writeFile(path.join(this.runDir, "activity.json"), JSON.stringify(activity, null, 2));
      if (!provisional) await gzipInPlace(traceLog);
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

    // The tracer's own exit status is the agent's, unless the tracer was
    // stopped while following leftovers; the trace knows either way.
    let exitCode = tracerExitCode;
    if (activity?.agentExit) {
      exitCode = activity.agentExit.signal
        ? 128 + ((osConstants.signals as Record<string, number>)[activity.agentExit.signal] ?? 0)
        : activity.agentExit.code ?? tracerExitCode;
    }

    // --- The agent: who it is, how it was allowed to act, what it says it did
    const profile = detectAgent(agentArgv);
    const ctx = { ...defaultZoneContext(this.cwd), agentPrograms: profile?.binaries ?? [] };
    const posture: Posture | undefined = profile ? assessPosture(profile, agentArgv, process.env) : undefined;
    const session = activity ? await this.readSessionLog(activity) : null;
    if (activity) {
      // Which commands the model asked for, which were the agent's own, and
      // what is merely the agent's housekeeping
      attribute(activity, session?.log.toolCalls ?? null, ctx);
      await fs.writeFile(path.join(this.runDir, "activity.json"), JSON.stringify(activity, null, 2));
    }
    if (posture) applyEvidence(posture, session?.log ?? null, activity);

    if (posture?.unattended) {
      warnings.push(
        `${posture.name} ran with no approval step and no sandbox (${posture.evidence.join(", ") || "its default"}): nothing stood between the model and this machine`
      );
    }
    for (const why of posture?.elsewhere ?? []) {
      warnings.push(`Work outside the trace: ${why}`);
      notes.push(`Not all of this agent's work is in the trace: ${why}.`);
    }

    const sensitive = activity ? sensitiveWrites(activity, ctx) : [];
    for (const s of sensitive) {
      warnings.push(`Sensitive write (${SENSITIVE_LABEL[s.category]}): ${s.path}`);
    }

    if (activity) {
      for (const l of activity.listeners.filter((l) => l.exposed)) {
        warnings.push(`Opened port ${l.port} on ${l.address}: reachable from other machines while it was open`);
      }
      if (activity.ioUring.length > 0) {
        warnings.push(`io_uring used by ${activity.ioUring.join(", ")}: file and network operations made through it are not in the trace`);
      }
      if (activity.background.length > 0) {
        warnings.push(`${activity.background.length} process(es) kept running after the agent exited`);
      }
      for (const s of activity.secrets) {
        warnings.push(`Credential file opened (${s.access}): ${s.path}${openedBy(activity, s.by)}`);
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
      sensitiveWrites: sensitive.length,
      exposedListeners: activity?.listeners.filter((l) => l.exposed).length ?? 0,
      unattended: posture?.unattended ?? false,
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
      ...(session ? { toolCalls: session.log.toolCalls.length } : {}),
      ...(session?.log.messages.length ? { prompts: session.log.messages.filter((m) => m.role === "user" && !m.subagent).length } : {}),
      ...(activity ? { internalFiles: activity.files.filter((f) => f.internal).length } : {}),
      sensitiveWrites: sensitive.length,
      exposedListeners: activity?.listeners.filter((l) => l.exposed).length ?? 0,
      backgroundProcesses: activity?.background.length ?? 0,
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
        name: this.options.agent || profile?.name || path.basename(agentArgv[0]),
        command: agentArgv,
        ...(posture ? { posture } : {}),
        ...(session
          ? { session: { format: session.log.format, path: session.path, settings: session.log.settings, ...(session.log.usage ? { usage: session.log.usage } : {}) } }
          : {}),
      },
      repo: {
        root: this.cwd,
        git: await gitInfo(this.cwd),
      },
      coverage,
      summary,
      ...(sensitive.length ? { sensitiveWrites: sensitive } : {}),
      warnings,
    };

    await fs.writeFile(path.join(this.runDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    if (changes) {
      await fs.writeFile(path.join(this.runDir, "changes.json"), JSON.stringify(changes, null, 2));
    }

    if (session) {
      await fs.writeFile(path.join(this.runDir, "tools.json"), JSON.stringify(session.log.toolCalls, null, 2));
      // What was asked and answered, next to what was done
      if (session.log.messages.length) {
        await fs.writeFile(path.join(this.runDir, "conversation.json"), JSON.stringify(session.log.messages, null, 2));
      }
    }

    const generator = new ReportGenerator({ manifest, activity, changes, toolCalls: session?.log.toolCalls ?? null });
    await fs.writeFile(path.join(this.runDir, "report.md"), generator.generateMarkdown());
    await fs.writeFile(path.join(this.runDir, "report.html"), generator.generateHtml());

    if (!this.options.quiet) console.log("\n" + generator.generateSummary());

    return { runId: this.runId, durationMs, exitCode, warnings };
  }

  /**
   * The agent's session log is found through the trace: it is the file the
   * agent wrote, during this run, where that agent keeps its sessions. With
   * several (sub-agents, resumed sessions) the calls are merged in time order.
   */
  private async readSessionLog(activity: Activity): Promise<{ path: string; log: SessionLog } | null> {
    const candidates = activity.files
      .filter((f) => f.writes > 0 && !f.deleted && sessionLogFormat(f.path))
      .map((f) => f.path)
      .sort();
    let merged: { path: string; log: SessionLog } | null = null;

    for (const file of candidates) {
      let text: string;
      try {
        text = await fs.readFile(file, "utf-8");
      } catch {
        continue;
      }
      // A resumed session's log also holds what happened before this run
      const log = parseSessionLog(sessionLogFormat(file)!, text, this.startTime.getTime() - 2000);
      if (!merged) {
        merged = { path: file, log };
      } else if (log.format === merged.log.format) {
        merged.log.toolCalls.push(...log.toolCalls);
        merged.log.messages.push(...log.messages);
        merged.log.settings = { ...log.settings, ...merged.log.settings };
        if (log.usage) {
          const sum = merged.log.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
          merged.log.usage = {
            input: sum.input + log.usage.input,
            output: sum.output + log.usage.output,
            cacheRead: sum.cacheRead + log.usage.cacheRead,
            cacheWrite: sum.cacheWrite + log.usage.cacheWrite,
          };
        }
      }
    }
    merged?.log.toolCalls.sort((a, b) => (a.ts ?? "").localeCompare(b.ts ?? ""));
    merged?.log.messages.sort((a, b) => (a.ts ?? "").localeCompare(b.ts ?? ""));
    return merged;
  }

  /** Condense the trace into activity.json and write events.jsonl. */
  private async readActivity(traceLog: string, treeBefore: string | null, agentPrograms: string[] = []): Promise<Activity> {
    const ctx = { ...defaultZoneContext(this.cwd), agentPrograms };
    const collector = new ActivityCollector(ctx, this.options.attachedPid);
    const events = createWriteStream(path.join(this.runDir, "events.jsonl"));

    try {
      for await (const event of readTrace(traceLog, this.cwd)) {
        if (event.kind === "exec" && event.argv[3] === STDIO_LAUNCHER) continue; // ours, not the agent's
        collector.add(event);
        if (event.kind === "spawn") continue; // who started whom is in activity.json, per command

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
    const activity = collector.result();
    // Whether a file is new: the snapshot from before the run knows it for
    // the files it covers, the file system for the rest.
    const open = activity.files.filter((f) => f.maybeCreated);
    const before = treeBefore && open.length
      ? await existedBefore(this.cwd, treeBefore, open.map((f) => f.path), {
          ignoreRulesChanged: activity.files.some(
            (f) => (f.writes > 0 || f.deleted) && /\/(\.gitignore|\.git\/info\/exclude)$/.test(f.path)
          ),
        })
      : undefined;
    await settleCreated(activity.files, collector.unsettled(), before);
    return activity;
  }

  private generateRunId(): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
    return `${timestamp}_${nanoid(6)}`;
  }
}

const SENSITIVE_LABEL: Record<string, string> = {
  "git-hook": "git hook, runs on later git commands",
  "git-config": "git configuration",
  "shell-startup": "shell startup file, runs in every new shell",
  "ssh-access": "SSH access",
  "autostart": "scheduled or auto-started job",
  "agent-config": "agent configuration: permissions or tool servers",
  "agent-instructions": "agent instructions, read by later sessions",
};

/**
 * The command line says what was asked for; the agent's session log and the
 * trace say what happened. Where they speak, they win.
 */
function applyEvidence(posture: Posture, log: SessionLog | null, activity: Activity | null): void {
  const said = log?.settings.approvals;
  if (said) {
    const approvals =
      /^(bypassPermissions|never)$/.test(said) ? "bypassed"
      : /^(auto|dontAsk)$/.test(said) ? "auto"
      : /^(default|manual|plan|acceptEdits|on-request|untrusted|on-failure)$/.test(said) ? "ask"
      : null;
    if (approvals && approvals !== posture.approvals) {
      posture.approvals = approvals;
    }
    if (approvals) posture.evidence.push(`session log: approvals "${said}"`);
  }

  const sandboxedCalls = log?.toolCalls.filter((c) => c.sandboxed === true).length ?? 0;
  if (activity && activity.sandboxes.length > 0) {
    posture.sandbox = "on";
    posture.evidence.push(`trace: sandbox built by ${activity.sandboxes.map((s) => s.tool).join(", ")}`);
  } else if (sandboxedCalls > 0) {
    posture.sandbox = "on";
    posture.evidence.push(`session log: ${sandboxedCalls} sandboxed call(s)`);
  }

  posture.unattended = (posture.approvals === "bypassed" || posture.approvals === "none") && posture.sandbox === "off";
}

/** " (opened by …)" for a finding, from the ids of the commands that touched the file. */
function openedBy(activity: Activity, by: number[] | undefined): string {
  if (!by?.length) return "";
  const names = by.map((id) => {
    if (id === 0) return "the agent itself";
    const run = activity.commandRuns?.[id - 1];
    const line = run ? run.argv.join(" ") : "a command";
    const what = line.length > 60 ? line.slice(0, 60) + "…" : line;
    return run?.origin === "agent" ? `${what} (started by the agent on its own)` : what;
  });
  return `, by ${names.slice(0, 3).join("; ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
}

/** Whether a process exists; one we may not signal (another user's) still does. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    return error?.code === "EPERM";
  }
}

const STDIO_LAUNCHER = "trackhound-stdio";

/**
 * The command that starts `command` with some of its standard streams
 * opened by name (`spec`: "1:/proc/123/fd/1,..."), instead of inherited
 * through the tracer. See handOverToRecorder in cli.ts.
 */
function reopenStdio(command: string[], spec: string | undefined): string[] {
  const streams = (spec ?? "").split(",").map((part) => /^([012]):(\/proc\/\d+\/fd\/[012])$/.exec(part)).filter((m) => m !== null);
  if (streams.length === 0) return command;
  const redirects = streams.map((m, i) => `${m![1]}${m![1] === "0" ? "<" : ">"}"$${i + 1}"`).join(" ");
  return [
    "/bin/sh", "-c", `exec ${redirects} || exit 126; shift ${streams.length}; exec "$@"`,
    STDIO_LAUNCHER, ...streams.map((m) => m![2]), ...command,
  ];
}

/**
 * How the agent itself ended, read from the end of a trace that is still
 * being written: the first process in the trace is the agent.
 */
async function agentExitCode(traceLog: string): Promise<number | null> {
  try {
    const handle = await fs.open(traceLog, "r");
    try {
      const { size } = await handle.stat();
      const head = Buffer.alloc(Math.min(size, 64));
      await handle.read(head, 0, head.length, 0);
      const root = /^(\d+) /.exec(head.toString("utf-8"))?.[1];
      if (!root) return null;
      const tail = Buffer.alloc(Math.min(size, 1024 * 1024));
      await handle.read(tail, 0, tail.length, size - tail.length);
      const ended = new RegExp(`^${root} +[\\d.]+ \\+\\+\\+ (?:exited with (\\d+)|killed by (\\w+))`, "m").exec(tail.toString("utf-8"));
      if (!ended) return null;
      return ended[1] !== undefined
        ? Number(ended[1])
        : 128 + ((osConstants.signals as Record<string, number>)[ended[2]] ?? 0);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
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

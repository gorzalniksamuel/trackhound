#!/usr/bin/env node
/**
 * Trackhound CLI
 * Sniff out what your AI agent is doing
 */

import { Command } from "commander";
import chalk from "chalk";
import * as fs from "fs/promises";
import * as path from "path";
import { Trackhound } from "./core/trackhound.js";
import { ReportGenerator, formatDuration } from "./reports/report-generator.js";
import { RunManifest, RunRecord } from "./types/index.js";
import { VERSION } from "./version.js";
import { createDashboardServer } from "./dashboard/server.js";
import { knownRepos } from "./core/registry.js";
import { spawn } from "child_process";
import { closeSync, fstatSync, openSync, writeSync } from "fs";
import * as fsSync from "fs";
import * as os from "os";
import { constants as osConstants } from "os";
import { fileURLToPath } from "url";
import { centralRunsDir, shimDir, stateDir } from "./core/paths.js";
import { enableAgent, disableAgent, wrappedAgents, agentStatus, addToProfile, removeFromProfile, profileReady } from "./core/shims.js";
import { descendants, listSessions } from "./core/sessions.js";
import { AGENT_PROFILES } from "./agents/profiles.js";
import { loadConfig, saveConfig } from "./core/config.js";
import { installService } from "./core/service.js";
import { attachArgv, detectTracer } from "./recorders/syscall-tracer.js";
import type { AddressInfo } from "net";

const program = new Command();

program
  .name("trackhound")
  .description("Sniff out what your AI agent is doing")
  .version(VERSION)
  // Lets everything after the agent command reach the agent untouched,
  // e.g. `trackhound run codex --model x` without needing `--`.
  .enablePositionalOptions();

program
  .command("run")
  .description("Record an agent session")
  .option("-n, --name <name>", "Assign a name to this run")
  .option("-a, --agent <agent>", "Agent name for the report (defaults to the command name)")
  .option("--no-trace", "Do not trace syscalls; record the git diff only")
  .option("--store <where>", "Keep the record in the project (\"project\", default) or in your own store, outside the project (\"central\")")
  .option("-q, --quiet", "Print nothing: the terminal belongs to the agent")
  .option("--auto", "As the automatic wrappers run it: quiet, central store, and return as soon as the agent exits")
  .argument("<command...>", "Agent command to run")
  .passThroughOptions()
  .action(async (args: string[], options) => {
    if (args.length === 0 || !args[0].trim()) {
      console.error(chalk.red("Error: No agent command specified"));
      process.exit(1);
    }
    const store = options.store ?? (options.auto ? "central" : "project");
    if (store !== "project" && store !== "central") {
      console.error(chalk.red(`Not a store: ${store} (use "project" or "central")`));
      process.exit(1);
    }
    const quiet = !!(options.quiet || options.auto);

    // An automatic run is split in two: this process gives the shell its
    // prompt back the moment the agent exits, the recorder finishes the
    // record behind it.
    if (options.auto && !process.env.TRACKHOUND_RECORDER) return handOverToRecorder();

    if (!quiet) console.error(chalk.blue("🐕 Trackhound"), "- Sniffing out agent behavior...\n");

    const trackhound = new Trackhound({
      name: options.name,
      agent: options.agent,
      trace: options.trace,
      store,
      quiet,
      detach: !!options.auto,
      onAgentDone: options.auto ? tellForeground : undefined,
    });

    try {
      const result = await trackhound.run(args);

      if (!quiet) {
        console.log("\n" + chalk.green("✅ Recording complete!"));
        console.log(chalk.gray(`Run ID: ${result.runId}`));
        console.log(chalk.gray(`Duration: ${formatDuration(result.durationMs)}`));
        console.log(chalk.gray(`View report: trackhound report ${result.runId}`));
        console.log(chalk.gray("In the browser: trackhound dashboard"));
      }

      // Exit with the agent's own status so scripts and CI see its failures
      process.exitCode = result.exitCode;
    } catch (error: any) {
      console.error(chalk.red("\n❌ Recording failed:"), error.message || error);
      tellForeground(1);
      process.exit(1);
    }
  });

program
  .command("attach")
  .description("Record sessions that are already running, from now until they end (usually needs sudo)")
  .argument("[pids...]", "Process ids of the sessions")
  .option("--all", "Every agent session that is not recorded yet")
  .option("--agent <name>", "With --all: only sessions of this agent, such as claude")
  .action(async (pidArgs: string[], options: { all?: boolean; agent?: string }) => {
    await logAttach(null, options.agent, `started: attach ${[...pidArgs, ...(options.all ? ["--all"] : [])].join(" ")}`);
    if (process.platform !== "linux") {
      console.error(chalk.red("Attaching to a running session works on Linux only."));
      process.exit(1);
    }
    const tracer = detectTracer();
    if (!tracer) {
      console.error(chalk.red("strace is not installed or may not trace here (for example: sudo apt install strace)."));
      await logAttach(null, options.agent, "stopped: no usable strace");
      process.exit(1);
    }
    const names = [...new Set([...AGENT_PROFILES.flatMap((p) => p.binaries), ...(await wrappedAgents())])];
    const sessions = await listSessions(names);
    // With sudo, "every session" means those of the person who called it
    const caller = process.env.SUDO_UID ? Number(process.env.SUDO_UID) : process.getuid?.();
    const ownerOf = async (pid: number) => (await fs.stat(`/proc/${pid}`).catch(() => null))?.uid;

    const targets: Array<{ pid: number; agent?: string; recorded: boolean }> = [];
    if (options.all) {
      for (const s of sessions) {
        if (options.agent && s.agent !== options.agent) continue;
        if (process.getuid?.() === 0 && !process.env.SUDO_UID) targets.push(s);
        else if ((await ownerOf(s.pid)) === caller) targets.push(s);
      }
    }
    for (const arg of pidArgs) {
      const pid = Number(arg);
      if (!Number.isInteger(pid) || pid <= 0 || (await ownerOf(pid)) === undefined) {
        console.error(chalk.red(`No such process: ${arg}`));
        process.exitCode = 1;
        continue;
      }
      const known = sessions.find((s) => s.pid === pid);
      targets.push(known ?? { pid, recorded: false });
    }
    if (!options.all && pidArgs.length === 0) {
      console.error(chalk.red("Which session? Give process ids (see: trackhound agents) or --all."));
      process.exit(1);
    }

    const open = targets.filter((t) => !t.recorded);
    for (const t of targets.filter((t) => t.recorded)) {
      console.log(chalk.gray(`${t.pid} is already being recorded`));
      await logAttach(t.pid, t.agent, "already recorded");
    }
    if (open.length === 0 && !process.exitCode && !targets.some((t) => t.recorded && pidArgs.includes(String(t.pid)))) {
      console.log("Nothing to attach to: no agent session is running unrecorded.");
      await logAttach(null, options.agent, `nothing to attach to (${sessions.length} session(s) seen, ${sessions.filter((s) => !s.recorded).length} unrecorded; caller uid ${caller})`);
    }

    const refused: number[] = [];
    for (const target of open) {
      const outcome = await attachTo(target.pid, target.agent, tracer);
      await logAttach(target.pid, target.agent, outcome.ok ? `recording (${outcome.cwd})` : `${outcome.denied ? "refused" : "failed"}: ${outcome.reason}`);
      if (outcome.ok) console.log(chalk.green(`Recording ${target.agent ?? "process"} ${target.pid} from now on`) + chalk.gray(` (${outcome.cwd})`));
      else if (outcome.denied) refused.push(target.pid);
      else {
        console.error(chalk.red(`Could not attach to ${target.pid}: ${outcome.reason}`));
        process.exitCode = 1;
      }
    }
    if (refused.length) {
      console.error(chalk.red(`This system does not let you attach to running processes (${refused.join(", ")}).`));
      console.error(`Run it once with more rights: sudo ${process.execPath} ${fileURLToPath(import.meta.url)} attach ${options.all ? `--all${options.agent ? ` --agent ${options.agent}` : ""}` : refused.join(" ")}`);
      process.exitCode = 1;
    }
    if (open.length > refused.length) {
      console.log(chalk.gray("An attached session runs somewhat slower until it ends. What it did before now is not recorded."));
    }
  });

// The part of `attach` that keeps the record; started by it, as the session's owner
program
  .command("attach-record", { hidden: true })
  .argument("<pid>")
  .option("--agent <name>")
  .action(async (pidArg: string, options: { agent?: string }) => {
    const pid = Number(pidArg);
    const argv = (await fs.readFile(`/proc/${pid}/cmdline`, "utf-8")).split("\0").filter(Boolean);
    const profile = options.agent ? AGENT_PROFILES.find((p) => p.binaries.includes(options.agent!)) : undefined;
    const trackhound = new Trackhound({ store: "central", quiet: true, attachedPid: pid, agent: profile?.name ?? options.agent });
    await trackhound.recordAttached(argv, (traceLog) => new Promise<number | null>((resolve) => {
      let answer = "";
      process.stdin.on("data", (chunk) => {
        answer += chunk;
        const m = /^(tracer (\d+)|failed)$/m.exec(answer);
        if (m) resolve(m[2] ? Number(m[2]) : null);
      });
      process.stdin.on("end", () => resolve(null));
      process.stdout.write(`ready ${traceLog}\n`);
    }));
    process.exit(0);
  });

program
  .command("setup")
  .description("Record every session of the agents installed here, in one step")
  .option("--dashboard", "Also keep the dashboard running as a user service (Linux with systemd)")
  .option("-p, --port <port>", "Port of that dashboard", "8796")
  .option("--host <address>", "Address that dashboard binds to", "127.0.0.1")
  .option("--no-manage", "That dashboard only shows; it changes no settings")
  .option("--no-profile", "Do not add the wrappers to the PATH in your shell startup files")
  .action(async (options: { dashboard?: boolean; port: string; host: string; manage?: boolean; profile?: boolean }) => {
    const cli = fileURLToPath(import.meta.url);
    if (process.platform !== "linux") {
      console.log(chalk.yellow("Sessions are traced on Linux only; elsewhere a recording holds the git diff."));
    } else if (!detectTracer()) {
      console.log(chalk.yellow("strace is not installed or may not trace here: recordings would hold the git diff only. Install it (for example: sudo apt install strace) and run setup again."));
    }
    const installed = (await agentStatus()).filter((a) => a.path);
    if (installed.length === 0) {
      console.log("No known agent (claude, codex, gemini, …) is installed for this user yet. Run setup again once one is, or name any command: trackhound agents enable <command>");
    }
    for (const agent of installed) {
      await enableAgent(agent.name, cli);
      console.log(chalk.green(`Recording every ${agent.name} session`) + chalk.gray(` (${agent.path})`));
    }
    if (installed.length && options.profile !== false) {
      const changed = await addToProfile();
      if (changed.length) console.log(chalk.gray(`Added the wrappers to the PATH in ${changed.join(", ")}`));
      console.log(chalk.gray("Applies to shells opened from now on. For this shell: ") + `export PATH="${shimDir()}:$PATH"`);
    }
    if (options.dashboard) {
      try {
        const file = await installService({ node: process.execPath, cli, port: Number(options.port), host: options.host, manage: options.manage !== false });
        console.log(chalk.green(`Dashboard running at http://${options.host}:${options.port}`) + chalk.gray(` (${file})`));
      } catch (error: any) {
        console.error(chalk.yellow(error.message));
      }
    } else {
      console.log(`See what they do: ${chalk.bold("trackhound dashboard --manage --open")}`);
    }
    console.log(chalk.gray("Undo: trackhound agents disable --all"));
  });

program
  .command("settings")
  .description("Show or change how long records are kept")
  .option("--keep-days <days>", "Remove finished records older than this many days; 0 keeps everything")
  .option("--json", "Print the settings as JSON")
  .action(async (options: { keepDays?: string; json?: boolean }) => {
    let config = await loadConfig();
    if (options.keepDays !== undefined) {
      const days = Number(options.keepDays);
      if (!Number.isInteger(days) || days < 0) {
        console.error(chalk.red(`Not a number of days: ${options.keepDays}`));
        process.exit(1);
      }
      config = await saveConfig({ ...config, retentionDays: days });
    }
    if (options.json) return console.log(JSON.stringify(config, null, 2));
    console.log(`Records are kept: ${config.retentionDays ? `${config.retentionDays} days` : "forever"}`);
    console.log(chalk.gray(`Automatic recordings are in ${centralRunsDir()}`));
  });

program
  .command("agents")
  .description("Record agents automatically: show, enable or disable their wrappers")
  .argument("[action]", "enable or disable (default: show the status)")
  .argument("[names...]", "Agent commands, such as claude or codex")
  .option("--all", "With disable: every agent, and take the wrappers off the PATH of new shells")
  .option("--no-profile", "With enable: do not add the wrappers to the PATH in your shell startup files")
  .option("--json", "Print the status as JSON")
  .action(async (action: string | undefined, names: string[], options: { all?: boolean; profile?: boolean; json?: boolean }) => {
    const cli = fileURLToPath(import.meta.url);
    if (action === "enable") {
      if (names.length === 0) {
        console.error(chalk.red("Which agent? For example: trackhound agents enable claude codex"));
        process.exit(1);
      }
      for (const name of names) {
        try {
          const real = await enableAgent(name, cli);
          console.log(chalk.green(`Recording every ${name} session`) + chalk.gray(` (${real})`));
        } catch (error: any) {
          console.error(chalk.red(error.message));
          process.exitCode = 1;
        }
      }
      if (options.profile !== false && !process.exitCode) {
        const changed = await addToProfile();
        if (changed.length) console.log(chalk.gray(`Added the wrappers to the PATH in ${changed.join(", ")}`));
        console.log(chalk.gray("Applies to shells opened from now on. For this shell: ") + `export PATH="${shimDir()}:$PATH"`);
      }
      return;
    }
    if (action === "disable") {
      const targets = options.all ? await wrappedAgents() : names;
      if (targets.length === 0 && !options.all) {
        console.error(chalk.red("Which agent? For example: trackhound agents disable claude, or --all"));
        process.exit(1);
      }
      for (const name of targets) {
        if (await disableAgent(name)) console.log(`No longer recording ${name}`);
        else console.log(chalk.gray(`${name} was not being recorded`));
      }
      if (options.all) {
        const changed = await removeFromProfile();
        if (changed.length) console.log(chalk.gray(`Removed the wrappers from the PATH in ${changed.join(", ")}`));
      }
      return;
    }
    if (action !== undefined) {
      console.error(chalk.red(`Unknown action: ${action} (use enable or disable)`));
      process.exit(1);
    }

    const agents = await agentStatus();
    const status = {
      agents,
      pathReady: await profileReady(),
      wrappers: shimDir(),
      sessions: await listSessions(agents.map((a) => a.name)),
    };
    if (options.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    console.log(chalk.bold("\nAgents on this machine\n"));
    if (agents.length === 0) console.log(chalk.gray("  No known agent is installed."));
    for (const a of agents) {
      console.log(`  ${a.recording ? chalk.green("● recording") : chalk.gray("○ not recorded")}  ${a.name}  ${chalk.gray(a.path ?? "not installed")}`);
    }
    if (agents.some((a) => a.recording) && !status.pathReady) {
      console.log(chalk.yellow(`\n  The wrappers are not on the PATH of new shells. Run "trackhound agents enable <name>" again, or add ${shimDir()} to PATH yourself.`));
    }
    console.log(chalk.bold("\nSessions running now\n"));
    if (status.sessions.length === 0) console.log(chalk.gray("  None."));
    for (const s of status.sessions) {
      console.log(`  ${s.recorded ? chalk.green("● recorded") : chalk.yellow("○ not recorded")}  ${s.agent}  pid ${s.pid}  ${chalk.gray(s.cwd ?? "")}`);
    }
    if (status.sessions.some((s) => !s.recorded)) {
      console.log(chalk.gray("\n  A session that is already running cannot be picked up; it is recorded from its next start."));
    }
    console.log();
  });

program
  .command("report")
  .description("Show the report of a recorded session")
  .argument("[run-id]", "Run ID (defaults to latest)")
  .option("--html", "Write the HTML report and print its path")
  .option("--json", "Print the manifest as JSON")
  .action(async (runId: string | undefined, options: { html?: boolean; json?: boolean }) => {
    const targetRunId = runId || (await getLatestRunId());

    if (!targetRunId) {
      console.error(chalk.red("No runs found. Run 'trackhound run' first."));
      process.exit(1);
    }

    const record = await loadRun(targetRunId);
    if (!record) {
      console.error(chalk.red(`Run not found: ${targetRunId}`));
      process.exit(1);
    }

    const generator = new ReportGenerator(record);

    if (options.json) {
      console.log(JSON.stringify(record.manifest, null, 2));
    } else if (options.html) {
      const htmlPath = path.join(await runDirOf(targetRunId), "report.html");
      await fs.writeFile(htmlPath, generator.generateHtml());
      console.log(chalk.green(`HTML report: ${htmlPath}`));
    } else {
      console.log(generator.generateMarkdown());
    }
  });

program
  .command("list")
  .description("List recorded sessions")
  .option("--json", "Output as JSON")
  .action(async (options: { json?: boolean }) => {
    const runs = await listRuns();

    if (options.json) {
      console.log(JSON.stringify(runs, null, 2));
      return;
    }

    if (runs.length === 0) {
      console.log(chalk.gray("No recorded runs found."));
      return;
    }

    console.log(chalk.bold("\nRecorded Sessions:\n"));
    runs.forEach((run, i) => {
      const indicator = i === 0 ? chalk.cyan("→ ") : "  ";
      const date = new Date(run.timestamp).toLocaleString();
      const agentName = run.agent ? chalk.gray(`[${run.agent}]`) : "";
      console.log(`${indicator}${chalk.white(run.id)} ${chalk.gray(date)} ${agentName} ${run.risk ?? ""}`);
      if (run.name) {
        console.log(`     ${chalk.gray(run.name)}`);
      }
    });
    console.log();
  });

program
  .command("dashboard")
  .description("Serve a read-only web view of the recorded sessions")
  .option("-p, --port <port>", "Port to listen on", "8796")
  .option("--host <address>", "Address to bind to; records hold command lines and paths, so keep it private", "127.0.0.1")
  .option("-d, --dir <path...>", "Directories to look for runs in, with the directories directly inside them (default: here and everywhere runs were recorded)")
  .option("--open", "Open the dashboard in the browser")
  .option("--manage", "Let the page switch the recording of agents on and off and change settings; anyone who can reach it can then do so")
  .action(async (options: { port: string; host: string; dir?: string[]; open?: boolean; manage?: boolean }) => {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(chalk.red(`Not a port number: ${options.port}`));
      process.exit(1);
    }
    const dirs = [...new Set((options.dir ?? [process.cwd(), ...(await knownRepos())]).map((d) => path.resolve(d)))];
    const server = createDashboardServer({ dirs, manage: !!options.manage, cli: fileURLToPath(import.meta.url) });
    server.on("error", (error: NodeJS.ErrnoException) => {
      console.error(chalk.red(error.code === "EADDRINUSE" ? `Port ${port} on ${options.host} is already in use.` : error.message));
      process.exit(1);
    });
    server.listen(port, options.host, () => {
      const address = server.address() as AddressInfo;
      const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
      console.log(`🐕 Trackhound dashboard: http://${host}:${address.port}`);
      console.log(chalk.gray(`   Showing runs under ${[centralRunsDir(), ...dirs].join(", ")}`));
      if (options.manage) console.log(chalk.gray("   Agents and settings can be changed from the page."));
      if (options.open) openInBrowser(`http://${host}:${address.port}`);
    });
  });

/** Hand the address to the user's browser; the dashboard works without it. */
function openInBrowser(url: string): void {
  const command = process.env.BROWSER
    ? [process.env.BROWSER, url]
    : process.platform === "darwin" ? ["open", url]
    : process.platform === "win32" ? ["cmd", "/c", "start", "", url]
    : ["xdg-open", url];
  try {
    const child = spawn(command[0], command.slice(1), { stdio: "ignore", detached: true });
    child.on("error", () => console.error(chalk.yellow(`Could not open a browser; go to ${url}`)));
    child.unref();
  } catch {
    console.error(chalk.yellow(`Could not open a browser; go to ${url}`));
  }
}

interface PasswdEntry { name: string; gid: number; home: string }

/**
 * Keep a line about every attach attempt in attach.log, in the state folder
 * of the person the session belongs to (with sudo: the one who called it), so
 * a refusal or failure can be looked at after the terminal is gone.
 */
async function logAttach(pid: number | null, agent: string | undefined, result: string): Promise<void> {
  const uid = process.geteuid?.();
  // One attempt is one line: newlines and other control characters in names or paths are written escaped
  // eslint-disable-next-line no-control-regex
  const clean = (text: string) => text.replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  const via = process.env.SUDO_UID ? ` via sudo from uid ${clean(process.env.SUDO_UID)}` : "";
  const line = `${new Date().toISOString()} ${pid === null ? "-" : `pid ${pid}`} ${clean(agent ?? "process")} ${clean(result)} (as uid ${uid}${via})\n`;
  try {
    let owner = uid;
    if (uid === 0) {
      const of = pid === null ? null : (await fs.stat(`/proc/${pid}`).catch(() => null))?.uid;
      owner = of ?? (process.env.SUDO_UID ? Number(process.env.SUDO_UID) : 0);
    }
    if (uid === 0 && owner !== 0) {
      // As root: write as the owner, with the owner's own rights, so a link in their
      // home can never lead root to write to or hand over a file that is not theirs
      const entry = await passwdEntry(owner!);
      if (!entry) return;
      asUser(entry.name, owner!, entry.gid, () => appendPrivately(path.join(entry.home, ".local", "state", "trackhound"), line));
    } else {
      appendPrivately(stateDir(), line);
    }
  } catch {
    // Keeping the log never stops an attach
  }
}

/**
 * Append to attach.log in dir, readable by its owner alone: never through a
 * symbolic or hard link, and never into a pipe or anything else not a plain file.
 */
function appendPrivately(dir: string, line: string): void {
  fsSync.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = fsSync.constants;
  const fd = fsSync.openSync(path.join(dir, "attach.log"), O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
  try {
    const st = fsSync.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return;
    fsSync.fchmodSync(fd, 0o600);
    const bytes = Buffer.from(line);
    for (let done = 0; done < bytes.length; ) done += fsSync.writeSync(fd, bytes, done);
  } finally {
    fsSync.closeSync(fd);
  }
}

/** Run work (synchronously, so nothing else runs meanwhile) with the effective ids of another user, then become root again. */
function asUser(name: string, uid: number, gid: number, work: () => void): void {
  const groups = process.getgroups!();
  try {
    (process as NodeJS.Process & { initgroups(user: string, extraGroup: number): void }).initgroups(name, gid);
    process.setegid!(gid);
    process.seteuid!(uid);
    work();
  } finally {
    process.seteuid!(0);
    process.setegid!(0);
    process.setgroups!(groups);
  }
}

async function passwdEntry(uid: number): Promise<PasswdEntry | null> {
  const parse = (text: string) => {
    for (const line of text.split("\n")) {
      const f = line.split(":");
      if (f.length >= 6 && Number(f[2]) === uid) return { name: f[0], gid: Number(f[3]), home: f[5] };
    }
    return null;
  };
  const local = parse(await fs.readFile("/etc/passwd", "utf-8").catch(() => ""));
  if (local) return local;
  const { spawnSync } = await import("child_process");
  return parse(spawnSync("getent", ["passwd", String(uid)], { encoding: "utf-8" }).stdout ?? "");
}

/**
 * Attach the tracer to one running session. The tracer runs with this
 * process's rights; the part that keeps the record runs as the session's
 * owner, so the record lands in the owner's history and nothing in the
 * owner's files ends up belonging to root.
 */
async function attachTo(
  pid: number,
  agent: string | undefined,
  tracer: NonNullable<ReturnType<typeof detectTracer>>
): Promise<{ ok: true; cwd: string } | { ok: false; denied?: boolean; reason: string }> {
  const owner = await fs.stat(`/proc/${pid}`).catch(() => null);
  const cwd = await fs.readlink(`/proc/${pid}/cwd`).catch(() => null);
  if (!owner) return { ok: false, reason: "it has ended" };
  if (!cwd) return { ok: false, denied: true, reason: "not permitted" };

  let identity: { uid?: number; gid?: number } = {};
  let env: NodeJS.ProcessEnv = { ...process.env };
  if (process.getuid?.() === 0 && owner.uid !== 0) {
    const entry = await passwdEntry(owner.uid);
    if (!entry) return { ok: false, reason: `the user with id ${owner.uid} is unknown` };
    identity = { uid: owner.uid, gid: entry.gid };
    env = { PATH: process.env.PATH, HOME: entry.home, USER: entry.name, LOGNAME: entry.name, LANG: process.env.LANG };
  }

  const cli = fileURLToPath(import.meta.url);
  const recorder = spawn(process.execPath, [cli, "attach-record", String(pid), ...(agent ? ["--agent", agent] : [])], {
    cwd, env, ...identity, detached: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const traceLog = await new Promise<string | null>((resolve) => {
    let out = "";
    recorder.stdout!.on("data", (chunk) => {
      out += chunk;
      const m = /^ready (.+)$/m.exec(out);
      if (m) resolve(m[1]);
    });
    recorder.on("exit", () => resolve(null));
    recorder.on("error", () => resolve(null));
  });
  if (!traceLog) return { ok: false, reason: "the record could not be started" };

  const errFile = path.join(os.tmpdir(), `trackhound-attach-${process.pid}-${pid}.err`);
  const errFd = openSync(errFile, "w");
  const pids = [pid, ...(await descendants(pid))];
  const strace = spawn(tracer.bin, attachArgv(tracer, traceLog, pids).slice(1), { detached: true, stdio: ["ignore", "ignore", errFd] });
  closeSync(errFd);
  const early = await new Promise<boolean>((resolve) => {
    strace.on("exit", () => resolve(true));
    strace.on("error", () => resolve(true));
    setTimeout(() => resolve(false), 1200);
  });
  const said = await fs.readFile(errFile, "utf-8").catch(() => "");
  await fs.rm(errFile, { force: true });

  if (early || !strace.pid) {
    recorder.stdin!.end("failed\n");
    const denied = /not permitted|EPERM|ptrace_scope/i.test(said);
    return { ok: false, denied, reason: said.trim().split("\n")[0] || "the tracer ended at once" };
  }
  recorder.stdin!.end(`tracer ${strace.pid}\n`);
  recorder.stdout!.destroy();
  recorder.unref();
  strace.unref();
  return { ok: true, cwd };
}

/** Tell the foreground half of an automatic run that the agent is done. */
let toldForeground = false;
function tellForeground(exitCode: number): void {
  if (!process.env.TRACKHOUND_RECORDER || toldForeground) return;
  toldForeground = true;
  try {
    writeSync(3, `exit ${exitCode}\n`);
  } catch {
    // The foreground is already gone
  }
}

/**
 * The foreground half of an automatic run: start the recorder with the same
 * arguments and leave with the agent's exit status as soon as it is known.
 */
function handOverToRecorder(): void {
  // The tracer may outlive the agent, and whatever it holds open stays open.
  // A pipe (a script capturing the output) must not be among that, or its
  // reader would wait: the recorder gets no copy, and the agent opens the
  // pipe again by its name under /proc.
  const reopen: string[] = [];
  const stdio: Array<"inherit" | "ignore" | "pipe"> = [0, 1, 2].map((fd) => {
    let isPipe = false;
    try {
      // Reopening by name needs /proc
      isPipe = process.platform === "linux" && fstatSync(fd).isFIFO();
    } catch {
      // closed
    }
    if (!isPipe) return "inherit";
    reopen.push(`${fd}:/proc/${process.pid}/fd/${fd}`);
    return "ignore";
  });
  const recorder = spawn(process.execPath, process.argv.slice(1), {
    stdio: [...stdio, "pipe"],
    env: { ...process.env, TRACKHOUND_RECORDER: "1", TRACKHOUND_STDIO: reopen.join(",") },
  });
  // Ctrl-C reaches the agent through the terminal; this process just waits
  process.on("SIGINT", () => undefined);
  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => recorder.kill(signal));
  }
  let buffered = "";
  recorder.stdio[3]!.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf-8");
    const m = /^exit (\d+)$/m.exec(buffered);
    if (m) process.exit(Number(m[1]));
  });
  recorder.on("error", (error) => {
    console.error(chalk.red("trackhound: could not start the recorder:"), error.message);
    process.exit(1);
  });
  recorder.on("exit", (code, signal) => {
    process.exit(code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1));
  });
}

/** The run stores this command looks in: this project first, then the user's own. */
function runRoots(): string[] {
  return [path.join(process.cwd(), ".trackhound", "runs"), centralRunsDir()];
}

async function runDirOf(runId: string): Promise<string> {
  for (const root of runRoots()) {
    const dir = path.join(root, runId);
    if (await fs.stat(dir).then(() => true, () => false)) return dir;
  }
  return path.join(runRoots()[0], runId);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8")) as T;
  } catch {
    return null;
  }
}

async function loadRun(runId: string): Promise<RunRecord | null> {
  const dir = await runDirOf(runId);
  const manifest = await readJson<RunManifest>(path.join(dir, "manifest.json"));
  if (!manifest) return null;
  if (manifest.schema !== "trackhound.manifest.v2") {
    console.error(chalk.red(`Run ${runId} was recorded by an older Trackhound (${manifest.schema}) and cannot be shown.`));
    process.exit(1);
  }
  return {
    manifest,
    activity: await readJson(path.join(dir, "activity.json")),
    changes: await readJson(path.join(dir, "changes.json")),
    toolCalls: await readJson(path.join(dir, "tools.json")),
  };
}

async function getLatestRunId(): Promise<string | null> {
  for (const root of runRoots()) {
    try {
      const latest = (await fs.readdir(root)).filter((e) => !e.startsWith(".")).sort().reverse()[0];
      if (latest) return latest;
    } catch {
      // nothing recorded there
    }
  }
  return null;
}

async function listRuns(): Promise<Array<{ id: string; name?: string; timestamp: string; agent?: string; risk?: string }>> {
  const runs = [];
  for (const root of runRoots()) {
    const entries = await fs.readdir(root).catch(() => [] as string[]);
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const manifest = await readJson<RunManifest>(path.join(root, entry, "manifest.json"));
      if (!manifest?.run) continue;
      runs.push({
        id: manifest.run.id,
        name: manifest.run.name,
        timestamp: manifest.run.timestamp,
        agent: manifest.agent?.name,
        risk: manifest.summary?.riskLevel,
      });
    }
  }
  return runs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

// Handle unhandled arguments
if (process.argv.length <= 2) {
  program.help();
}

program.parse();

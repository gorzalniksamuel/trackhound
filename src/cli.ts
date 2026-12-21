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
  .argument("<command...>", "Agent command to run")
  .passThroughOptions()
  .action(async (args: string[], options) => {
    if (args.length === 0 || !args[0].trim()) {
      console.error(chalk.red("Error: No agent command specified"));
      process.exit(1);
    }

    console.error(chalk.blue("🐕 Trackhound"), "- Sniffing out agent behavior...\n");

    const trackhound = new Trackhound({
      name: options.name,
      agent: options.agent,
      trace: options.trace,
    });

    try {
      const result = await trackhound.run(args);

      console.log("\n" + chalk.green("✅ Recording complete!"));
      console.log(chalk.gray(`Run ID: ${result.runId}`));
      console.log(chalk.gray(`Duration: ${formatDuration(result.durationMs)}`));
      console.log(chalk.gray(`View report: trackhound report ${result.runId}`));

      // Exit with the agent's own status so scripts and CI see its failures
      process.exitCode = result.exitCode;
    } catch (error: any) {
      console.error(chalk.red("\n❌ Recording failed:"), error.message || error);
      process.exit(1);
    }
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
      const htmlPath = path.join(runsPath(), targetRunId, "report.html");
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
  .option("-d, --dir <path...>", "Directories to look for runs in, with the directories directly inside them (default: here)")
  .action(async (options: { port: string; host: string; dir?: string[] }) => {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(chalk.red(`Not a port number: ${options.port}`));
      process.exit(1);
    }
    const dirs = (options.dir ?? [process.cwd()]).map((d) => path.resolve(d));
    const server = createDashboardServer({ dirs });
    server.on("error", (error: NodeJS.ErrnoException) => {
      console.error(chalk.red(error.code === "EADDRINUSE" ? `Port ${port} on ${options.host} is already in use.` : error.message));
      process.exit(1);
    });
    server.listen(port, options.host, () => {
      const address = server.address() as AddressInfo;
      const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
      console.log(`🐕 Trackhound dashboard: http://${host}:${address.port}`);
      console.log(chalk.gray(`   Showing runs under ${dirs.join(", ")}`));
    });
  });

function runsPath(): string {
  return path.join(process.cwd(), ".trackhound", "runs");
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8")) as T;
  } catch {
    return null;
  }
}

async function loadRun(runId: string): Promise<RunRecord | null> {
  const dir = path.join(runsPath(), runId);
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
  try {
    const entries = await fs.readdir(runsPath());
    return entries.filter((e) => !e.startsWith(".")).sort().reverse()[0] || null;
  } catch {
    return null;
  }
}

async function listRuns(): Promise<Array<{ id: string; name?: string; timestamp: string; agent?: string; risk?: string }>> {
  let entries: string[];
  try {
    entries = await fs.readdir(runsPath());
  } catch {
    return [];
  }

  const runs = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const manifest = await readJson<RunManifest>(path.join(runsPath(), entry, "manifest.json"));
    if (!manifest?.run) continue;
    runs.push({
      id: manifest.run.id,
      name: manifest.run.name,
      timestamp: manifest.run.timestamp,
      agent: manifest.agent?.name,
      risk: manifest.summary?.riskLevel,
    });
  }
  return runs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

// Handle unhandled arguments
if (process.argv.length <= 2) {
  program.help();
}

program.parse();

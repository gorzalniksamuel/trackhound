import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { calculateRisk } from "./core/risk.js";

// The tests drive the built CLI, exactly as an installed user would run it.
// `npm test` builds first.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");
const PKG_VERSION = JSON.parse(
  fs.readFileSync(path.resolve(path.dirname(CLI), "../package.json"), "utf-8")
).version as string;

function readManifest(cwd: string): any {
  const runs = path.join(cwd, ".trackhound", "runs");
  const [run] = fs.readdirSync(runs);
  return JSON.parse(fs.readFileSync(path.join(runs, run, "manifest.json"), "utf-8"));
}

describe("trackhound cli", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "trackhound-test-"));
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it("starts and reports the package version", () => {
    const res = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf-8" });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(PKG_VERSION);
  });

  it("passes quoted arguments to the agent unchanged", () => {
    const res = spawnSync(
      process.execPath,
      [CLI, "run", "--", process.execPath, "-e", 'console.log("hello  (world)")'],
      { cwd, encoding: "utf-8" }
    );
    expect(res.stdout).toContain("hello  (world)");
    expect(res.status).toBe(0);
    expect(readManifest(cwd).agent.command).toEqual([
      process.execPath,
      "-e",
      'console.log("hello  (world)")',
    ]);
  });

  it("passes agent flags through without needing --", () => {
    const res = spawnSync(
      process.execPath,
      [CLI, "run", process.execPath, "--eval", "console.log('flag ok')"],
      { cwd, encoding: "utf-8" }
    );
    expect(res.stdout).toContain("flag ok");
    expect(res.status).toBe(0);
  });

  it("exits with the agent's exit code and records it", () => {
    const res = spawnSync(
      process.execPath,
      [CLI, "run", "--", process.execPath, "-e", "process.exit(3)"],
      { cwd, encoding: "utf-8" }
    );
    expect(res.status).toBe(3);
    expect(readManifest(cwd).run.exitCode).toBe(3);
  });

  it("fails cleanly when the agent command does not exist", () => {
    const res = spawnSync(process.execPath, [CLI, "run", "--", "no-such-agent-binary-xyz"], {
      cwd,
      encoding: "utf-8",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Command not found: no-such-agent-binary-xyz");
    expect(res.stderr).not.toContain("Unhandled");
  });

  it("shows the same risk score in the summary and the report", () => {
    const run = spawnSync(
      process.execPath,
      [CLI, "run", "--", process.execPath, "-e", "0"],
      { cwd, encoding: "utf-8" }
    );
    const summaryScore = run.stdout.match(/Risk Score:\s+([\d.]+)/)?.[1];
    expect(summaryScore).toBeDefined();

    const report = spawnSync(process.execPath, [CLI, "report"], { cwd, encoding: "utf-8" });
    expect(report.stdout).toContain(`**${summaryScore} points**`);
    expect(report.stdout).toContain(`Trackhound v${PKG_VERSION}`);
  });

  it("still writes the manifest when interrupted", async () => {
    const child = spawn(
      process.execPath,
      [CLI, "run", "--", process.execPath, "-e", "console.log('ready'); setTimeout(() => {}, 60000)"],
      { cwd, stdio: ["ignore", "pipe", "pipe"] }
    );

    await new Promise<void>((resolve) => {
      child.stdout.on("data", (d: Buffer) => {
        if (d.toString().includes("ready")) resolve();
      });
    });
    child.kill("SIGTERM");

    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(status).toBe(128 + os.constants.signals.SIGTERM);
    expect(readManifest(cwd).run.exitCode).toBe(128 + os.constants.signals.SIGTERM);
  }, 20000);
});

describe("calculateRisk", () => {
  it("is low for an idle run and high once a secret and warnings are involved", () => {
    const idle = calculateRisk({
      filesModified: 0, commandsRun: 1, networkConnections: 0, secretsAccessed: 0, warnings: 0,
    });
    expect(idle.score).toBe(0.5);
    expect(idle.level).toContain("Low");

    const risky = calculateRisk({
      filesModified: 2, commandsRun: 1, networkConnections: 1, secretsAccessed: 2, warnings: 2,
    });
    expect(risky.score).toBe(30.5);
    expect(risky.level).toContain("High");
    expect(risky.reasons).toContain("secret file access");
  });
});

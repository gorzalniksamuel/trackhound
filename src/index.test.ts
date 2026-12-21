import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { detectTracer } from "./recorders/syscall-tracer.js";

// The tests drive the built CLI, exactly as an installed user would run it.
// `npm test` builds first.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");
const PKG_VERSION = JSON.parse(
  fs.readFileSync(path.resolve(path.dirname(CLI), "../package.json"), "utf-8")
).version as string;

// Syscall tracing needs Linux + strace; elsewhere only the untraced path runs.
const canTrace = detectTracer() !== null;

function runDir(cwd: string): string {
  const runs = path.join(cwd, ".trackhound", "runs");
  return path.join(runs, fs.readdirSync(runs).sort().reverse()[0]);
}

function readJson(cwd: string, file: string): any {
  return JSON.parse(fs.readFileSync(path.join(runDir(cwd), file), "utf-8"));
}

function th(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf-8" });
}

function git(cwd: string, ...args: string[]) {
  const res = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf-8" });
  if (res.status !== 0) throw new Error(res.stderr);
}

describe("trackhound cli", () => {
  let cwd: string;
  let outside: string;

  beforeEach(() => {
    // Not under the system temp dir, so writes here count as "inside the repo"
    // rather than temp files.
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "trackhound-test-")));
    outside = path.join(os.homedir(), `.trackhound-test-outside-${process.pid}-${Date.now()}`);
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  });

  it("starts and reports the package version", () => {
    const res = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf-8" });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(PKG_VERSION);
  });

  it("passes quoted arguments to the agent unchanged", () => {
    const res = th(cwd, "run", "--", process.execPath, "-e", 'console.log("hello  (world)")');
    expect(res.stdout).toContain("hello  (world)");
    expect(res.status).toBe(0);
    expect(readJson(cwd, "manifest.json").agent.command).toEqual([
      process.execPath, "-e", 'console.log("hello  (world)")',
    ]);
  });

  it("passes agent flags through without needing --", () => {
    const res = th(cwd, "run", process.execPath, "--eval", "console.log('flag ok')");
    expect(res.stdout).toContain("flag ok");
    expect(res.status).toBe(0);
  });

  it("runs a single quoted string as a shell command line", () => {
    const res = th(cwd, "run", "echo one && echo two");
    expect(res.stdout).toContain("one\ntwo");
    expect(res.status).toBe(0);
  });

  it("exits with the agent's exit code and records it", () => {
    const res = th(cwd, "run", "--", process.execPath, "-e", "process.exit(3)");
    expect(res.status).toBe(3);
    expect(readJson(cwd, "manifest.json").run.exitCode).toBe(3);
  });

  it("fails cleanly when the agent command does not exist", () => {
    const res = th(cwd, "run", "--no-trace", "--", "no-such-agent-binary-xyz");
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Command not found: no-such-agent-binary-xyz");
  });

  it("shows the same risk score in the summary and the report", () => {
    const run = th(cwd, "run", "--", process.execPath, "-e", "0");
    const summaryScore = run.stdout.match(/Risk Score:\s+([\d.]+)/)?.[1];
    expect(summaryScore).toBeDefined();

    const report = th(cwd, "report");
    expect(report.stdout).toContain(`**${summaryScore} points**`);
    expect(report.stdout).toContain(`Trackhound v${PKG_VERSION}`);
  });

  it("says plainly when a run was not traced", () => {
    const res = th(cwd, "run", "--no-trace", "--", process.execPath, "-e", "0");
    expect(res.stdout).toContain("NOT TRACED");
    const manifest = readJson(cwd, "manifest.json");
    expect(manifest.coverage.syscalls).toBe(false);
    expect(manifest.summary.riskLevel).toContain("Unknown");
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
    expect(readJson(cwd, "manifest.json").run.exitCode).toBe(128 + os.constants.signals.SIGTERM);
  }, 20000);

  it("records the exact git changes, including new, ignored-adjacent and renamed files", () => {
    git(cwd, "init", "-q");
    fs.mkdirSync(path.join(cwd, "src"));
    fs.writeFileSync(path.join(cwd, "src/a.txt"), "a\n");
    fs.writeFileSync(path.join(cwd, "old.md"), "some longer content to rename\n");
    git(cwd, "add", "-A");
    git(cwd, "commit", "-qm", "init");

    const script = `
      const fs = require("fs");
      fs.appendFileSync("src/a.txt", "more\\n");
      fs.mkdirSync("deep/x", { recursive: true });
      fs.writeFileSync("deep/x/new.txt", "n\\n");
      fs.writeFileSync(".env", "SECRET=1\\n");
      fs.renameSync("old.md", "new.md");
    `;
    const res = th(cwd, "run", "--no-trace", "--", process.execPath, "-e", script);
    expect(res.status).toBe(0);

    const changes = readJson(cwd, "changes.json");
    expect(changes).toEqual([
      { status: "added", path: ".env" },
      { status: "added", path: "deep/x/new.txt" },
      { status: "renamed", oldPath: "old.md", path: "new.md" },
      { status: "modified", path: "src/a.txt" },
    ]);
    expect(fs.readFileSync(path.join(runDir(cwd), "changes.patch"), "utf-8")).toContain("+SECRET=1");
    // The user's own index is untouched
    expect(spawnSync("git", ["diff", "--cached", "--name-only"], { cwd, encoding: "utf-8" }).stdout).toBe("");
  });

  it.skipIf(!canTrace)("traces reads, writes, commands and connections of the whole process tree", () => {
    const script = `
      const fs = require("fs");
      const { execFileSync } = require("child_process");
      fs.writeFileSync(".env", "SECRET=1\\n");
      // a grandchild process reads the secret and writes outside the repo
      execFileSync("sh", ["-c", "cat .env > /dev/null; echo stray > '${outside}'"]);
      const net = require("net");
      const s = net.connect(9, "192.0.2.1");   // TEST-NET-1: never answers
      s.on("error", () => {});
      setTimeout(() => s.destroy(), 100);
    `;
    const res = th(cwd, "run", "--", process.execPath, "-e", script);
    expect(res.status).toBe(0);

    const manifest = readJson(cwd, "manifest.json");
    const activity = readJson(cwd, "activity.json");
    expect(manifest.coverage.syscalls).toBe(true);

    // commands, including what the shell started
    const commands = activity.commands.map((c: any) => c.argv.join(" "));
    expect(commands).toContain("cat .env");

    // the secret: written by the agent, read by a grandchild
    expect(activity.secrets).toEqual([{ path: path.join(cwd, ".env"), category: "env", access: "read+write" }]);

    // the write outside the repository
    const stray = activity.files.find((f: any) => f.path === outside);
    expect(stray).toMatchObject({ zone: "home", writes: 1 });
    expect(manifest.summary.writesOutsideRepo).toBe(1);

    // the connection attempt
    expect(activity.network).toContainEqual(
      expect.objectContaining({ family: "inet", address: "192.0.2.1", port: 9, local: false })
    );

    expect(manifest.warnings.join("\n")).toContain("Credential file opened");
    expect(fs.existsSync(path.join(runDir(cwd), "trace.log.gz"))).toBe(true);

    const report = th(cwd, "report").stdout;
    expect(report).toContain("Written outside the repository (1)");
    expect(report).toContain("192.0.2.1 port 9");
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, spawnSync, ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { detectTracer, attachArgv } from "./recorders/syscall-tracer.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");
const hasPython = spawnSync("python3", ["-c", "import ctypes"]).status === 0;
const canRun = process.platform === "linux" && detectTracer() !== null && hasPython;
const ptraceScope = (() => {
  try {
    return fs.readFileSync("/proc/sys/kernel/yama/ptrace_scope", "utf-8").trim();
  } catch {
    return "0";
  }
})();

// An "agent" that is already running: once told to go it writes a file, runs
// a command and exits with 5. With "open" it lets any process of the same
// user trace it, as root could trace any process.
const AGENT = `
import ctypes, os, subprocess, sys, time
if sys.argv[1] == "open":
    ctypes.CDLL(None).prctl(0x59616d61, ctypes.c_ulong(-1).value, 0, 0, 0)
open("up", "w").close()
while not os.path.exists("go"):
    time.sleep(0.05)
open("made.txt", "w").write("x")
subprocess.run(["/bin/true", "from-the-agent"])
sys.exit(5)
`;

let root: string;
let work: string;
let env: NodeJS.ProcessEnv;
let agent: ChildProcess | undefined;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "th-attach-")));
  work = path.join(root, "work");
  fs.mkdirSync(work);
  fs.mkdirSync(path.join(root, "home"));
  fs.writeFileSync(path.join(root, "claude"), AGENT);
  env = {
    ...process.env,
    HOME: path.join(root, "home"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"),
    XDG_CONFIG_HOME: path.join(root, "config"),
    // As on a machine where the agent is not on the PATH (CI): the running session alone must be enough
    PATH: "/usr/bin:/bin",
  };
  delete env.TRACKHOUND_RUN_ID;
});
afterEach(() => {
  agent?.kill("SIGKILL");
  fs.rmSync(root, { recursive: true, force: true });
});

const runs = () => path.join(root, "data", "trackhound", "runs");
const th = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: "utf-8" });
const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok();) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
async function startAgent(mode: "open" | "closed"): Promise<number> {
  agent = spawn("python3", [path.join(root, "claude"), mode], { cwd: work, env, stdio: "ignore" });
  expect(await until(() => fs.existsSync(path.join(work, "up")), 5000)).toBe(true);
  return agent.pid!;
}
const readRun = (file: string) => JSON.parse(fs.readFileSync(path.join(runs(), fs.readdirSync(runs())[0], file), "utf-8"));

describe("the tracer command for a running process", () => {
  it("attaches to every given process and follows what they start, without stopping them at the end", () => {
    const argv = attachArgv({ bin: "strace", version: "x", seccompBpf: true, killOnExit: true }, "/t/trace.log", [10, 11]);
    expect(argv.slice(0, 2)).toEqual(["strace", "-f"]);
    expect(argv.join(" ")).toContain("-p 10 -p 11");
    expect(argv.join(" ")).toContain("-o /t/trace.log");
    expect(argv).not.toContain("--kill-on-exit");
    expect(argv).not.toContain("--seccomp-bpf");
  });
});

describe.runIf(canRun)("recording a session that is already running", () => {
  it("records it from now on, without disturbing it, until it ends", async () => {
    const pid = await startAgent("open");

    const res = th(["attach", String(pid)]);
    expect(res.stderr).toBe("");
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(new RegExp(`Recording .*${pid}`));
    expect(fs.readFileSync(path.join(root, "state", "trackhound", "attach.log"), "utf-8")).toMatch(new RegExp(`pid ${pid} .*recording`));

    // Listed as a recorded session while it runs
    const status = JSON.parse(th(["agents", "--json"]).stdout);
    const [id] = fs.readdirSync(runs());
    expect(status.sessions.find((s: any) => s.pid === pid)).toMatchObject({ agent: "claude", recorded: true, runId: id });
    expect(readRun("start.json")).toMatchObject({ cwd: work, attachedPid: pid });
    expect(agent!.exitCode).toBeNull();

    fs.writeFileSync(path.join(work, "go"), "");
    expect(await until(() => fs.existsSync(path.join(runs(), id, "manifest.json")), 15000)).toBe(true);

    const manifest = readRun("manifest.json");
    expect(manifest.run.exitCode).toBe(5);
    expect(manifest.repo.root).toBe(work);
    expect(manifest.agent.name).toBe("Claude Code");
    expect(manifest.coverage.notes.join(" ")).toMatch(/already running/);
    const activity = readRun("activity.json");
    expect(activity.files.find((f: any) => f.path === path.join(work, "made.txt"))?.writes).toBeGreaterThan(0);
    expect(activity.commands.some((c: any) => c.argv.includes("from-the-agent"))).toBe(true);
    expect(JSON.parse(th(["agents", "--json"]).stdout).sessions.find((s: any) => s.pid === pid)).toBeUndefined();
  }, 40000);

  it("attaches to every unrecorded session of an agent with --all, and only once", async () => {
    // An agent of its own name, so that the real sessions on this machine stay out of the test
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "thtestagent"), "#!/usr/bin/env python3\n" + AGENT, { mode: 0o755 });
    env.PATH = `${bin}:${env.PATH}`;
    expect(th(["agents", "enable", "thtestagent", "--no-profile"]).status).toBe(0);
    agent = spawn(path.join(bin, "thtestagent"), ["open"], { cwd: work, env: { ...env, TRACKHOUND_OFF: "1" }, stdio: "ignore" });
    expect(await until(() => fs.existsSync(path.join(work, "up")), 5000)).toBe(true);

    const first = th(["attach", "--all", "--agent", "thtestagent"]);
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(fs.readdirSync(runs())).toHaveLength(1);
    const again = th(["attach", "--all", "--agent", "thtestagent"]);
    expect(again.stdout).toMatch(/Nothing to attach/);
    expect(fs.readdirSync(runs())).toHaveLength(1);
    expect(readRun("start.json").attachedPid).toBe(agent.pid);
    fs.writeFileSync(path.join(work, "go"), "");
    await until(() => fs.existsSync(path.join(runs(), fs.readdirSync(runs())[0], "manifest.json")), 15000);
  }, 40000);

  it.runIf(ptraceScope !== "0" && process.getuid?.() !== 0)("says how to get permission when the system does not allow it, and leaves nothing behind", async () => {
    const pid = await startAgent("closed");
    const res = th(["attach", String(pid)]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/sudo .*attach/);
    expect(fs.existsSync(runs()) ? fs.readdirSync(runs()) : []).toEqual([]);
    expect(agent!.exitCode).toBeNull();
    // What happened is kept, so a refusal can be looked at later
    const log = fs.readFileSync(path.join(root, "state", "trackhound", "attach.log"), "utf-8");
    expect(log).toMatch(new RegExp(`started: attach ${pid}`));
    expect(log).toMatch(new RegExp(`pid ${pid} .*refused`));
  }, 30000);

  it("refuses a process that does not exist", () => {
    const res = th(["attach", "4194000"]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/4194000/);
  });
});

describe("the attach log", () => {
  const logDir = () => path.join(root, "state", "trackhound");

  it("is readable by its owner alone, and one attempt never looks like several", () => {
    th(["attach", "--all", "--agent", "nobody\n2026-01-01T00:00:00.000Z pid 1 claude recording (/forged)"]);
    const file = path.join(logDir(), "attach.log");
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    const lines = fs.readFileSync(file, "utf-8").trimEnd().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z (-|pid \d+) /);
    expect(lines.some((l) => l.startsWith("2026-01-01T"))).toBe(false);
  });

  it("does not write through a link that points somewhere else", () => {
    fs.mkdirSync(logDir(), { recursive: true });
    const elsewhere = path.join(root, "elsewhere.txt");
    fs.writeFileSync(elsewhere, "keep\n");
    fs.symlinkSync(elsewhere, path.join(logDir(), "attach.log"));
    th(["attach", "4194000"]);
    expect(fs.readFileSync(elsewhere, "utf-8")).toBe("keep\n");
  });

  it("does not write into a file it shares with another name", () => {
    fs.mkdirSync(logDir(), { recursive: true });
    const elsewhere = path.join(root, "elsewhere.txt");
    fs.writeFileSync(elsewhere, "keep\n", { mode: 0o644 });
    fs.linkSync(elsewhere, path.join(logDir(), "attach.log"));
    th(["attach", "4194000"]);
    expect(fs.readFileSync(elsewhere, "utf-8")).toBe("keep\n");
    expect(fs.statSync(elsewhere).mode & 0o777).toBe(0o644);
  });

  it.runIf(process.platform !== "win32")("does not hang when the log is a pipe nobody reads", () => {
    fs.mkdirSync(logDir(), { recursive: true });
    expect(spawnSync("mkfifo", [path.join(logDir(), "attach.log")]).status).toBe(0);
    const res = spawnSync(process.execPath, [CLI, "attach", "4194000"], { cwd: root, env, encoding: "utf-8", timeout: 10000 });
    expect(res.error).toBeUndefined();
    expect(res.status).not.toBeNull();
  }, 20000);
});

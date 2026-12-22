import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { listSessions } from "./core/sessions.js";
import { pruneRuns } from "./core/store.js";
import { loadConfig, saveConfig } from "./core/config.js";

import { detectTracer } from "./recorders/syscall-tracer.js";

const canTrace = detectTracer() !== null;
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");

let root: string;
let env: NodeJS.ProcessEnv;
let work: string;
let realBin: string;

/** Everything Trackhound keeps for a user lives below `root` in these tests. */
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "th-setup-")));
  work = path.join(root, "work");
  realBin = path.join(root, "realbin");
  fs.mkdirSync(work);
  fs.mkdirSync(realBin);
  fs.mkdirSync(path.join(root, "home"));
  env = {
    ...process.env,
    HOME: path.join(root, "home"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"),
    XDG_CONFIG_HOME: path.join(root, "config"),
    PATH: `${realBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
  };
  delete env.TRACKHOUND_RUN_ID;
  delete env.TRACKHOUND_OFF;
  // A stand-in for an agent: says what it was given
  fs.writeFileSync(path.join(realBin, "fakeagent"), '#!/bin/sh\necho "real:$*"\necho "run=${TRACKHOUND_RUN_ID:-none}"\nexit 3\n', { mode: 0o755 });
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const th = (args: string[], extra: NodeJS.ProcessEnv = {}, cwd = work) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf-8" });
const central = () => path.join(root, "data", "trackhound", "runs");
const shimDir = () => path.join(root, "data", "trackhound", "bin");
const centralRuns = () => (fs.existsSync(central()) ? fs.readdirSync(central()) : []);

describe("where a run is kept", () => {
  it("keeps it in the user's own store, not in the project, when asked to", () => {
    const res = th(["run", "--store", "central", "--no-trace", "--", process.execPath, "-e", "0"]);
    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(work, ".trackhound"))).toBe(false);
    const [id] = centralRuns();
    const manifest = JSON.parse(fs.readFileSync(path.join(central(), id, "manifest.json"), "utf-8"));
    expect(manifest.repo.root).toBe(work);
  });

  it("notes at the start what is being run and where", () => {
    th(["run", "--no-trace", "--name", "nightly", "--", process.execPath, "-e", "0"]);
    const runs = path.join(work, ".trackhound", "runs");
    const start = JSON.parse(fs.readFileSync(path.join(runs, fs.readdirSync(runs)[0], "start.json"), "utf-8"));
    expect(start).toMatchObject({ cwd: work, command: [process.execPath, "-e", "0"], name: "nightly" });
    expect(Date.parse(start.startedAt)).toBeGreaterThan(0);
  });

  it("tells the agent it is being recorded", () => {
    const res = th(["run", "--no-trace", "--quiet", "--", "fakeagent", "x"]);
    expect(res.stdout).toMatch(/^real:x\nrun=\d{4}-\d{2}-\d{2}T/);
  });

  it("stays out of the agent's output in quiet mode", () => {
    const res = th(["run", "--quiet", "--no-trace", "--", "fakeagent", "a", "b c"]);
    expect(res.status).toBe(3);
    expect(res.stdout.split("\n")[0]).toBe("real:a b c");
    expect(res.stdout.split("\n").filter(Boolean)).toHaveLength(2);
    expect(res.stderr).toBe("");
  });
});

describe("recording an agent automatically", () => {
  const viaShim = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    spawnSync("fakeagent", args, { cwd: work, env: { ...env, PATH: `${shimDir()}:${env.PATH}`, ...extra }, encoding: "utf-8" });

  it("puts a wrapper in front of the agent that records every call", () => {
    const res = th(["agents", "enable", "fakeagent", "--no-profile"]);
    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(shimDir(), "fakeagent"))).toBe(true);

    const run = viaShim(["hello", "big world"]);
    expect(run.status).toBe(3);
    expect(run.stdout.split("\n")[0]).toBe("real:hello big world");
    expect(run.stderr).toBe("");
    expect(centralRuns()).toHaveLength(1);
    const manifest = JSON.parse(fs.readFileSync(path.join(central(), centralRuns()[0], "manifest.json"), "utf-8"));
    expect(manifest.agent.command).toEqual([path.join(realBin, "fakeagent"), "hello", "big world"]);
    expect(manifest.repo.root).toBe(work);
  });

  it.runIf(canTrace)("gives the prompt back when the agent exits, and neither waits for nor stops what it left running", async () => {
    fs.writeFileSync(path.join(realBin, "fakeagent"), "#!/bin/sh\nsleep 6 >/dev/null 2>&1 &\necho $! > bg.pid\necho said\nexit 4\n", { mode: 0o755 });
    th(["agents", "enable", "fakeagent", "--no-profile"]);

    // As a script would call it: the output captured through a pipe
    const started = Date.now();
    const run = spawnSync("sh", ["-c", 'out=$(fakeagent); echo "status=$? out=$out"'], {
      cwd: work, env: { ...env, PATH: `${shimDir()}:${env.PATH}` }, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"],
    });
    expect(run.stdout).toBe("status=4 out=said\n");
    expect(Date.now() - started).toBeLessThan(4500);
    const bg = Number(fs.readFileSync(path.join(work, "bg.pid"), "utf-8"));
    expect(() => process.kill(bg, 0)).not.toThrow();

    const manifestOf = () => {
      const [id] = centralRuns();
      const file = id && path.join(central(), id, "manifest.json");
      return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf-8")) : null;
    };
    const until = async (ok: () => boolean, ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end && !ok();) await new Promise((r) => setTimeout(r, 200));
      return ok();
    };
    // A first record while the process it left is still running
    expect(await until(() => !!manifestOf(), 4000)).toBe(true);
    expect(manifestOf().run.exitCode).toBe(4);
    expect(manifestOf().coverage.notes.join(" ")).toMatch(/left running/);
    expect(() => process.kill(bg, 0)).not.toThrow();

    // And the complete one once it has ended by itself
    expect(await until(() => fs.existsSync(path.join(central(), centralRuns()[0], "trace.log.gz")), 12000)).toBe(true);
    expect(manifestOf().coverage.notes.join(" ")).not.toMatch(/left running/);
    expect(manifestOf().run.exitCode).toBe(4);
  }, 30000);

  it("does not record a second time inside a recorded run, or when switched off for a call", () => {
    th(["agents", "enable", "fakeagent", "--no-profile"]);
    expect(viaShim(["x"], { TRACKHOUND_RUN_ID: "outer" }).stdout).toBe("real:x\nrun=outer\n");
    expect(viaShim(["x"], { TRACKHOUND_OFF: "1" }).stdout).toBe("real:x\nrun=none\n");
    expect(centralRuns()).toHaveLength(0);
  });

  it("still runs the agent when Trackhound itself is gone", () => {
    th(["agents", "enable", "fakeagent", "--no-profile"]);
    const shim = path.join(shimDir(), "fakeagent");
    fs.writeFileSync(shim, fs.readFileSync(shim, "utf-8").split(CLI).join("/nonexistent/cli.js"));
    expect(viaShim(["x"]).stdout.split("\n")[0]).toBe("real:x");
  });

  it("says so when the real agent cannot be found", () => {
    th(["agents", "enable", "fakeagent", "--no-profile"]);
    fs.rmSync(path.join(realBin, "fakeagent"));
    const res = viaShim(["x"]);
    expect(res.status).toBe(127);
    expect(res.stderr).toMatch(/fakeagent/);
  });

  it("refuses an agent that is not installed", () => {
    const res = th(["agents", "enable", "nosuchagent", "--no-profile"]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/nosuchagent/);
  });

  it("lists agents and takes the wrapper away again", () => {
    th(["agents", "enable", "fakeagent", "--no-profile"]);
    const status = JSON.parse(th(["agents", "--json"]).stdout);
    expect(status.agents.find((a: any) => a.name === "fakeagent")).toMatchObject({ recording: true, path: path.join(realBin, "fakeagent") });

    expect(th(["agents", "disable", "fakeagent"]).status).toBe(0);
    expect(fs.existsSync(path.join(shimDir(), "fakeagent"))).toBe(false);
    expect(JSON.parse(th(["agents", "--json"]).stdout).agents.find((a: any) => a.name === "fakeagent")).toBeUndefined();
  });

  it("puts the wrappers on the PATH of new shells, once, and removes that again", () => {
    const bashrc = path.join(root, "home", ".bashrc");
    fs.writeFileSync(bashrc, "# mine\n");
    th(["agents", "enable", "fakeagent"]);
    th(["agents", "enable", "fakeagent"]);
    const text = fs.readFileSync(bashrc, "utf-8");
    expect(text.startsWith("# mine\n")).toBe(true);
    expect(text.split(shimDir()).length - 1).toBeGreaterThan(0);
    expect(text.match(/>>> trackhound >>>/g)).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, "home", ".profile"), "utf-8")).toContain(shimDir());
    expect(JSON.parse(th(["agents", "--json"]).stdout).pathReady).toBe(true);

    // A new shell finds the wrapper first
    const which = spawnSync("bash", ["-c", `. ${bashrc}; command -v fakeagent`], { env, encoding: "utf-8" });
    expect(which.stdout.trim()).toBe(path.join(shimDir(), "fakeagent"));

    th(["agents", "disable", "--all"]);
    expect(fs.readFileSync(bashrc, "utf-8")).toBe("# mine\n");
    expect(JSON.parse(th(["agents", "--json"]).stdout).pathReady).toBe(false);
  });
});

describe("setting everything up in one step", () => {
  it("records every installed agent it knows", () => {
    fs.writeFileSync(path.join(realBin, "claude"), "#!/bin/sh\necho claude-real\n", { mode: 0o755 });
    fs.writeFileSync(path.join(realBin, "codex"), "#!/bin/sh\necho codex-real\n", { mode: 0o755 });
    const res = th(["setup"], { PATH: `${realBin}:${path.dirname(process.execPath)}` });
    expect(res.status).toBe(0);
    expect(fs.readdirSync(shimDir()).sort()).toEqual(["claude", "codex"]);
    expect(fs.readFileSync(path.join(root, "home", ".profile"), "utf-8")).toContain(shimDir());
    expect(res.stdout).toMatch(/trackhound dashboard/);
  });

  it("finds agents in the usual per-user places even when PATH does not list them, as in a service", () => {
    const local = path.join(root, "home", ".local", "bin");
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    const bare = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
    const status = JSON.parse(th(["agents", "--json"], bare).stdout);
    expect(status.agents).toEqual([{ name: "claude", path: path.join(local, "claude"), recording: false }]);
    expect(th(["agents", "enable", "claude", "--no-profile"], bare).status).toBe(0);
  });

  it("says so when no agent is installed, and fails nothing", () => {
    const res = th(["setup"], { PATH: `${realBin}:${path.dirname(process.execPath)}` });
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/No known agent/);
    expect(fs.existsSync(path.join(root, "home", ".profile"))).toBe(false);
  });

  it("changes how long records are kept from the command line", () => {
    expect(JSON.parse(th(["settings", "--keep-days", "30", "--json"]).stdout)).toEqual({ retentionDays: 30 });
    expect(th(["settings"]).stdout).toMatch(/30 days/);
    expect(th(["settings", "--keep-days", "soon"]).status).not.toBe(0);
  });
});

describe("agent sessions running on this machine", () => {
  it("finds them and tells recorded ones from unrecorded ones", async () => {
    const bin = path.join(realBin, "sleepyagent");
    fs.writeFileSync(bin, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
    fs.copyFileSync("/bin/sleep", path.join(realBin, "nativeagent"));
    fs.chmodSync(path.join(realBin, "nativeagent"), 0o755);
    const plain = spawn(path.join(realBin, "nativeagent"), ["30"], { cwd: work, env, stdio: "ignore" });
    const recorded = spawn(path.join(realBin, "nativeagent"), ["30"], { cwd: work, env: { ...env, TRACKHOUND_RUN_ID: "2026-12-20T10-00-00_aaaaaa" }, stdio: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 300));
      const sessions = await listSessions(["nativeagent"]);
      const mine = (pid?: number) => sessions.find((s) => s.pid === pid);
      expect(mine(plain.pid)).toMatchObject({ agent: "nativeagent", cwd: work, recorded: false });
      expect(mine(recorded.pid)).toMatchObject({ recorded: true, runId: "2026-12-20T10-00-00_aaaaaa" });
      expect(Date.parse(mine(plain.pid)!.startedAt)).toBeGreaterThan(Date.now() - 60000);
    } finally {
      plain.kill();
      recorded.kill();
    }
  });
});

describe("settings and how long records are kept", () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = { c: process.env.XDG_CONFIG_HOME, d: process.env.XDG_DATA_HOME, s: process.env.XDG_STATE_HOME };
    process.env.XDG_CONFIG_HOME = path.join(root, "config");
    process.env.XDG_DATA_HOME = path.join(root, "data");
    process.env.XDG_STATE_HOME = path.join(root, "state");
  });
  afterEach(() => {
    process.env.XDG_CONFIG_HOME = saved.c;
    process.env.XDG_DATA_HOME = saved.d;
    process.env.XDG_STATE_HOME = saved.s;
  });

  const record = (dir: string, id: string, finished = true) => {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    fs.writeFileSync(path.join(dir, id, finished ? "manifest.json" : "trace.log"), "{}");
  };

  it("keeps everything by default, and remembers a changed setting", async () => {
    expect(await loadConfig()).toEqual({ retentionDays: 0 });
    await saveConfig({ retentionDays: 30 });
    expect(await loadConfig()).toEqual({ retentionDays: 30 });
  });

  it("ignores a settings file it cannot read and values that make no sense", async () => {
    fs.mkdirSync(path.join(root, "config", "trackhound"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "trackhound", "config.json"), '{"retentionDays": -4, "other": 1}');
    expect(await loadConfig()).toEqual({ retentionDays: 0 });
    fs.writeFileSync(path.join(root, "config", "trackhound", "config.json"), "not json");
    expect(await loadConfig()).toEqual({ retentionDays: 0 });
  });

  it("removes finished records older than the limit, in the store and in projects", async () => {
    const now = Date.parse("2026-12-22T12:00:00.000Z");
    const project = path.join(work, ".trackhound", "runs");
    record(central(), "2026-11-01T10-00-00_aaaaaa");
    record(central(), "2026-12-20T10-00-00_bbbbbb");
    record(central(), "2026-10-01T10-00-00_cccccc", false);
    record(project, "2026-11-02T10-00-00_dddddd");
    fs.mkdirSync(path.join(central(), "not-a-run"));

    expect(await pruneRuns(30, [work], now)).toBe(2);
    expect(fs.readdirSync(central()).sort()).toEqual(["2026-10-01T10-00-00_cccccc", "2026-12-20T10-00-00_bbbbbb", "not-a-run"]);
    expect(fs.readdirSync(project)).toEqual([]);
    expect(await pruneRuns(0, [work], now)).toBe(0);
  });

  it("applies the limit after each run", () => {
    record(central(), "2020-01-01T10-00-00_aaaaaa");
    fs.mkdirSync(path.join(root, "config", "trackhound"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "trackhound", "config.json"), '{"retentionDays": 7}');
    th(["run", "--store", "central", "--no-trace", "--quiet", "--", process.execPath, "-e", "0"]);
    expect(centralRuns().some((id) => id.startsWith("2020-"))).toBe(false);
    expect(centralRuns()).toHaveLength(1);
  });
});

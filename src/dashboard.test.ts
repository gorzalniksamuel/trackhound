import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { spawn, spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { findRuns, loadRun, loadEvents, buildTimeline, liveActivity } from "./dashboard/data.js";
import { rememberRepo, knownRepos } from "./core/registry.js";
import { createDashboardServer } from "./dashboard/server.js";

let root: string;

function manifest(id: string, timestamp: string, extra: Record<string, unknown> = {}) {
  return {
    schema: "trackhound.manifest.v2",
    run: { id, timestamp, durationMs: 4000, exitCode: 0 },
    agent: { name: "Claude Code", command: ["claude", "-p", "fix it"] },
    repo: { root: "/x", git: { isRepo: true } },
    coverage: { syscalls: true, gitSnapshot: true, notes: [] },
    summary: { filesChanged: 1, commandsRun: 2, riskScore: 3, riskLevel: "Low 🟢", riskReasons: [] },
    warnings: [],
    ...extra,
  };
}

/** A finished run under `<repo>/.trackhound/runs/<id>`. */
function finished(repo: string, id: string, timestamp: string, files: Record<string, string> = {}): string {
  const dir = path.join(repo, ".trackhound", "runs", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest(id, timestamp)));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

/** A run whose agent is still going: a trace log, no manifest yet. */
function recording(repo: string, id: string, trace: string[]): string {
  const dir = path.join(repo, ".trackhound", "runs", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "trace.log"), trace.join("\n") + "\n");
  return dir;
}

function event(ts: string, rest: Record<string, unknown>): string {
  return JSON.stringify({ ts, runId: "r", pid: 1, ...rest });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "th-dash-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("finding runs", () => {
  it("lists the runs of a repository, newest first", async () => {
    finished(root, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");
    finished(root, "2026-12-20T11-00-00_bbbbbb", "2026-12-20T11:00:00.000Z");

    const runs = await findRuns([root]);

    expect(runs.map((r) => r.id)).toEqual(["2026-12-20T11-00-00_bbbbbb", "2026-12-20T10-00-00_aaaaaa"]);
    expect(runs[0]).toMatchObject({
      state: "finished",
      repo: root,
      agent: "Claude Code",
      command: ["claude", "-p", "fix it"],
      timestamp: "2026-12-20T11:00:00.000Z",
      durationMs: 4000,
      exitCode: 0,
    });
    expect(runs[0].summary?.riskLevel).toBe("Low 🟢");
  });

  it("also finds the repositories directly inside a given directory", async () => {
    finished(path.join(root, "proj-a"), "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");
    finished(path.join(root, "proj-b"), "2026-12-20T12-00-00_cccccc", "2026-12-20T12:00:00.000Z");
    fs.mkdirSync(path.join(root, "no-runs-here"));

    const runs = await findRuns([root]);

    expect(runs.map((r) => path.basename(r.repo))).toEqual(["proj-b", "proj-a"]);
  });

  it("lists a repository once even when it is reachable twice", async () => {
    const repo = path.join(root, "proj-a");
    finished(repo, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");

    expect(await findRuns([root, repo])).toHaveLength(1);
  });

  it("shows a run that is still being recorded, with its start time taken from the id", async () => {
    recording(root, "2026-12-20T13-30-05_dddddd", ['7 1.0 execve("/usr/bin/sh", ["sh"], 0x1 /* 2 vars */) = 0']);

    const [run] = await findRuns([root]);

    expect(run).toMatchObject({
      id: "2026-12-20T13-30-05_dddddd",
      state: "recording",
      timestamp: "2026-12-20T13:30:05.000Z",
    });
    expect(run.traceBytes).toBeGreaterThan(0);
  });

  it("returns nothing for a directory without runs or one that does not exist", async () => {
    expect(await findRuns([root, path.join(root, "missing")])).toEqual([]);
  });

  it("skips a run directory whose manifest is not readable JSON", async () => {
    const dir = finished(root, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");
    fs.writeFileSync(path.join(dir, "manifest.json"), "{ not json");

    expect(await findRuns([root])).toEqual([]);
  });
});

describe("the activity timeline", () => {
  it("counts events per time slice, split by what they were", async () => {
    const file = path.join(root, "events.jsonl");
    fs.writeFileSync(file, [
      event("2026-12-20T10:00:00.000Z", { kind: "exec", path: "/bin/sh", argv: ["sh"] }),
      event("2026-12-20T10:00:01.000Z", { kind: "open", path: "/r/a", read: true, write: false }),
      event("2026-12-20T10:00:01.500Z", { kind: "open", path: "/r/b", read: false, write: true }),
      event("2026-12-20T10:00:09.000Z", { kind: "connect", family: "inet", address: "1.2.3.4", port: 443 }),
      event("2026-12-20T10:00:10.000Z", { kind: "delete", path: "/r/b" }),
    ].join("\n") + "\n");

    const t = await buildTimeline(file, 10);

    expect(t.start).toBe("2026-12-20T10:00:00.000Z");
    expect(t.end).toBe("2026-12-20T10:00:10.000Z");
    expect(t.sliceMs).toBe(1000);
    expect(t.series.commands).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(t.series.reads).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(t.series.writes).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 1]); // the delete lands in the last slice
    expect(t.series.network).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(t.total).toBe(5);
  });

  it("puts everything in one slice when all events share a timestamp", async () => {
    const file = path.join(root, "events.jsonl");
    fs.writeFileSync(file, event("2026-12-20T10:00:00.000Z", { kind: "exec", path: "/bin/sh", argv: ["sh"] }) + "\n");

    const t = await buildTimeline(file, 10);

    expect(t.series.commands.reduce((a, b) => a + b, 0)).toBe(1);
    expect(t.series.commands).toHaveLength(10);
  });

  it("is empty for a missing or empty file, and ignores lines that are not JSON", async () => {
    expect((await buildTimeline(path.join(root, "nope.jsonl"), 10)).total).toBe(0);

    const file = path.join(root, "events.jsonl");
    fs.writeFileSync(file, "garbage\n" + event("2026-12-20T10:00:00.000Z", { kind: "exec", path: "/bin/sh", argv: [] }) + "\n");
    expect((await buildTimeline(file, 10)).total).toBe(1);
  });
});

describe("a run in progress", () => {
  it("reads the growing trace: counts so far and the latest events", async () => {
    const dir = recording(root, "2026-12-20T13-30-05_dddddd", [
      '7 1766237405.0 execve("/usr/bin/sh", ["sh", "-c", "curl x"], 0x1 /* 2 vars */) = 0',
      `7 1766237406.0 openat(AT_FDCWD<${root}>, "out.txt", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 3<${root}/out.txt>`,
      '7 1766237407.0 connect(3<TCP:[10]>, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("93.184.216.34")}, 16) = 0',
    ]);

    const live = await liveActivity(path.join(dir, "trace.log"), root);

    expect(live.counts).toEqual({ commands: 1, reads: 0, writes: 1, network: 1, other: 0 });
    expect(live.recent.map((e) => e.kind)).toEqual(["exec", "open", "connect"]);
    expect(live.recent[0].ts).toBe(new Date(1766237405000).toISOString());
  });

  it("keeps only the latest events when there are many", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => `7 ${1766237405 + i}.0 execve("/usr/bin/true", ["true", "${i}"], 0x1 /* 2 vars */) = 0`);
    const dir = recording(root, "2026-12-20T13-30-05_dddddd", lines);

    const live = await liveActivity(path.join(dir, "trace.log"), root, 50);

    expect(live.counts.commands).toBe(120);
    expect(live.recent).toHaveLength(50);
    expect((live.recent.at(-1) as any).argv).toEqual(["true", "119"]);
  });
});

describe("loading one run", () => {
  it("returns the record with its timeline", async () => {
    finished(root, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z", {
      "activity.json": JSON.stringify({ commands: [{ argv: ["sh"], path: "/bin/sh", count: 1 }] }),
      "changes.json": JSON.stringify([{ status: "modified", path: "calc.py" }]),
      "tools.json": JSON.stringify([{ ts: null, tool: "Bash", detail: "ls", failed: false }]),
      "conversation.json": JSON.stringify([{ ts: null, role: "user", text: "list the files" }]),
      "events.jsonl": event("2026-12-20T10:00:00.000Z", { kind: "exec", path: "/bin/sh", argv: ["sh"] }) + "\n",
    });

    const run = await loadRun([root], "2026-12-20T10-00-00_aaaaaa");
    expect(run?.conversation).toEqual([{ ts: null, role: "user", text: "list the files" }]);

    expect(run?.state).toBe("finished");
    expect(run?.manifest?.agent.name).toBe("Claude Code");
    expect(run?.activity?.commands).toHaveLength(1);
    expect(run?.changes).toEqual([{ status: "modified", path: "calc.py" }]);
    expect(run?.toolCalls?.[0].tool).toBe("Bash");
    expect(run?.timeline?.total).toBe(1);
  });

  it("returns live activity for a run that is still recording", async () => {
    recording(root, "2026-12-20T13-30-05_dddddd", ['7 1.0 execve("/usr/bin/sh", ["sh"], 0x1 /* 2 vars */) = 0']);

    const run = await loadRun([root], "2026-12-20T13-30-05_dddddd");

    expect(run?.state).toBe("recording");
    expect(run?.live?.counts.commands).toBe(1);
  });

  it("knows only runs it found itself: no paths, no unknown ids", async () => {
    finished(root, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");

    expect(await loadRun([root], "nope")).toBeNull();
    expect(await loadRun([root], "../runs/2026-12-20T10-00-00_aaaaaa")).toBeNull();
    expect(await loadRun([root], "")).toBeNull();
  });
});

describe("the event log of a run", () => {
  const id = "2026-12-20T10-00-00_aaaaaa";
  const at = (s: number) => `2026-12-20T10:00:${String(s).padStart(2, "0")}.000Z`;

  beforeEach(() => {
    const lines = [
      event(at(0), { kind: "exec", path: "/usr/bin/git", argv: ["git", "status"] }),
      event(at(1), { kind: "open", path: "/repo/a.py", read: true, write: false, create: false }),
      event(at(2), { kind: "open", path: "/repo/a.py", read: false, write: true, create: false }),
      event(at(3), { kind: "connect", family: "inet", address: "1.2.3.4", port: 443 }),
      event(at(4), { kind: "exec", path: "/usr/bin/python3", argv: ["python3", "a.py"] }),
    ];
    finished(root, id, at(0), { "events.jsonl": lines.join("\n") + "\n" });
  });

  it("returns the events in order, without the run id", async () => {
    const log = (await loadEvents([root], id, {}))!;
    expect(log.total).toBe(5);
    expect(log.matched).toBe(5);
    expect(log.events.map((e: any) => e.kind)).toEqual(["exec", "open", "open", "connect", "exec"]);
    expect(log.events[0]).not.toHaveProperty("runId");
  });

  it("filters by kind, text and time window", async () => {
    expect((await loadEvents([root], id, { kinds: ["commands"] }))!.events.map((e: any) => e.argv[0])).toEqual(["git", "python3"]);
    expect((await loadEvents([root], id, { q: "a.py -python3" }))!.matched).toBe(2);
    const window = await loadEvents([root], id, { from: Date.parse(at(2)), to: Date.parse(at(4)) });
    expect(window!.events.map((e: any) => e.kind)).toEqual(["open", "connect"]);
    expect(window!.total).toBe(5);
  });

  it("pages through the matches", async () => {
    const page = (await loadEvents([root], id, { offset: 3, limit: 1 }))!;
    expect(page.matched).toBe(5);
    expect(page.events.map((e: any) => e.kind)).toEqual(["connect"]);
  });

  it("knows nothing of unknown runs", async () => {
    expect(await loadEvents([root], "nope", {})).toBeNull();
  });
});

describe("the list of known repositories", () => {
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = path.join(root, "state");
  });
  afterEach(() => {
    process.env.XDG_STATE_HOME = saved;
  });

  it("remembers where runs were recorded, each once", async () => {
    const repo = path.join(root, "repo");
    finished(repo, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");
    await rememberRepo(repo);
    await rememberRepo(repo);
    expect(await knownRepos()).toEqual([repo]);
  });

  it("forgets repositories whose records are gone", async () => {
    const gone = path.join(root, "gone");
    fs.mkdirSync(gone);
    await rememberRepo(gone);
    expect(await knownRepos()).toEqual([]);
  });

  it("is empty, not an error, before anything was recorded", async () => {
    expect(await knownRepos()).toEqual([]);
  });
});

describe("the dashboard server", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    finished(root, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z", {
      "changes.patch": "diff --git a/calc.py b/calc.py\n-old\n+new\n",
      "events.jsonl": event("2026-12-20T10:00:00.000Z", { kind: "exec", path: "/bin/sh", argv: ["sh"] }) + "\n",
    });
    server = createDashboardServer({ dirs: [root] });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("serves the page", async () => {
    const res = await fetch(base + "/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Trackhound");
  });

  it("serves the list of runs", async () => {
    const res = await fetch(base + "/api/runs");
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.json() as any;
    expect(body.runs.map((r: any) => r.id)).toEqual(["2026-12-20T10-00-00_aaaaaa"]);
    expect(body.dirs).toEqual([root]);
  });

  it("serves one run, and its patch as text", async () => {
    const run = await (await fetch(base + "/api/runs/2026-12-20T10-00-00_aaaaaa")).json() as any;
    expect(run.manifest.run.id).toBe("2026-12-20T10-00-00_aaaaaa");
    expect(run.timeline.total).toBe(1);

    const patch = await fetch(base + "/api/runs/2026-12-20T10-00-00_aaaaaa/patch");
    expect(patch.headers.get("content-type")).toContain("text/plain");
    expect(await patch.text()).toContain("+new");
  });

  it("serves the event log with the filters given in the query", async () => {
    const log = await (await fetch(base + "/api/runs/2026-12-20T10-00-00_aaaaaa/events?kinds=commands&q=sh&limit=10")).json() as any;
    expect(log).toMatchObject({ total: 1, matched: 1 });
    expect(log.events[0].argv).toEqual(["sh"]);
    const none = await (await fetch(base + "/api/runs/2026-12-20T10-00-00_aaaaaa/events?kinds=network")).json() as any;
    expect(none.matched).toBe(0);
    expect((await fetch(base + "/api/runs/nope/events")).status).toBe(404);
  });

  it("answers 404 for unknown runs, traversal attempts and unknown paths", async () => {
    expect((await fetch(base + "/api/runs/nope")).status).toBe(404);
    expect((await fetch(base + "/api/runs/..%2F..%2Fetc")).status).toBe(404);
    expect((await fetch(base + "/api/runs/%2e%2e/patch")).status).toBe(404);
    expect((await fetch(base + "/etc/passwd")).status).toBe(404);
  });

  it("only answers reads", async () => {
    expect((await fetch(base + "/api/runs", { method: "POST" })).status).toBe(405);
  });

  it("tells browsers not to cache or embed it", async () => {
    const res = await fetch(base + "/api/runs");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("trackhound dashboard", () => {
  const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");

  it("starts the server on localhost, prints its address and serves the given directory", async () => {
    finished(root, "2026-12-20T10-00-00_aaaaaa", "2026-12-20T10:00:00.000Z");
    const child = spawn(process.execPath, [CLI, "dashboard", "--port", "0", "--dir", root], { stdio: ["ignore", "pipe", "pipe"] });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let out = "";
        child.stdout.on("data", (chunk) => {
          out += chunk;
          const m = /http:\/\/127\.0\.0\.1:\d+/.exec(out);
          if (m) resolve(m[0]);
        });
        child.on("exit", () => reject(new Error("exited early: " + out)));
      });
      const body = await (await fetch(url + "/api/runs")).json() as any;
      expect(body.runs).toHaveLength(1);
    } finally {
      child.kill();
    }
  });
});

describe("trackhound dashboard, set up from the command line", () => {
  const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");

  const started = (child: ReturnType<typeof spawn>) => new Promise<string>((resolve, reject) => {
    let out = "";
    child.stdout!.on("data", (chunk) => {
      out += chunk;
      const m = /http:\/\/127\.0\.0\.1:\d+/.exec(out);
      if (m) resolve(m[0]);
    });
    child.on("exit", () => reject(new Error("exited early: " + out)));
  });

  it("without --dir shows every repository runs were recorded in, from anywhere", async () => {
    const repo = fs.realpathSync(fs.mkdtempSync(path.join(root, "repo-")));
    const env = { ...process.env, XDG_STATE_HOME: path.join(root, "state") };
    const run = spawnSync(process.execPath, [CLI, "run", "--no-trace", "--", process.execPath, "-e", "0"], { cwd: repo, env, encoding: "utf-8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("trackhound dashboard");

    const elsewhere = fs.mkdtempSync(path.join(root, "elsewhere-"));
    const child = spawn(process.execPath, [CLI, "dashboard", "--port", "0"], { cwd: elsewhere, env, stdio: ["ignore", "pipe", "pipe"] });
    try {
      const body = await (await fetch((await started(child)) + "/api/runs")).json() as any;
      expect(body.runs.map((r: any) => r.repo)).toEqual([repo]);
    } finally {
      child.kill();
    }
  });

  it("opens the browser when asked", async () => {
    const seen = path.join(root, "opened.txt");
    const browser = path.join(root, "browser.sh");
    fs.writeFileSync(browser, `#!/bin/sh\necho "$1" > "${seen}"\n`, { mode: 0o755 });
    const child = spawn(process.execPath, [CLI, "dashboard", "--port", "0", "--dir", root, "--open"], {
      env: { ...process.env, BROWSER: browser }, stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const url = await started(child);
      for (let i = 0; i < 50 && !fs.existsSync(seen); i++) await new Promise((r) => setTimeout(r, 100));
      expect(fs.readFileSync(seen, "utf-8").trim()).toBe(url);
    } finally {
      child.kill();
    }
  });

  it("serves a page whose script parses", async () => {
    const child = spawn(process.execPath, [CLI, "dashboard", "--port", "0", "--dir", root], { stdio: ["ignore", "pipe", "pipe"] });
    try {
      const page = await (await fetch(await started(child))).text();
      const script = /<script>([\s\S]*)<\/script>/.exec(page)![1];
      expect(() => new Function(script)).not.toThrow();
      expect(script).toContain("function filterRuns(");
    } finally {
      child.kill();
    }
  });
});

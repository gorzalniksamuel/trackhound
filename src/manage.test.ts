import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { findRuns, loadRun } from "./dashboard/data.js";
import { createDashboardServer } from "./dashboard/server.js";
import { filterRuns, timeRange } from "./dashboard/filters.js";
import { serviceUnit } from "./core/service.js";

let root: string;
let saved: NodeJS.ProcessEnv;
const central = () => path.join(root, "data", "trackhound", "runs");

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "th-manage-")));
  saved = { ...process.env };
  process.env.HOME = path.join(root, "home");
  process.env.XDG_DATA_HOME = path.join(root, "data");
  process.env.XDG_STATE_HOME = path.join(root, "state");
  process.env.XDG_CONFIG_HOME = path.join(root, "config");
  fs.mkdirSync(path.join(root, "home"));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin", "claude"), "#!/bin/sh\n", { mode: 0o755 });
  process.env.PATH = `${path.join(root, "bin")}:${saved.PATH}`;
});
afterEach(() => {
  for (const key of ["HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "PATH"]) process.env[key] = saved[key];
  fs.rmSync(root, { recursive: true, force: true });
});

function finished(id: string, repo: string) {
  fs.mkdirSync(path.join(central(), id), { recursive: true });
  fs.writeFileSync(path.join(central(), id, "manifest.json"), JSON.stringify({
    schema: "trackhound.manifest.v2",
    run: { id, timestamp: "2026-12-20T10:00:00.000Z", durationMs: 1000, exitCode: 0 },
    agent: { name: "Claude Code", command: ["claude"] },
    repo: { root: repo },
    summary: { riskLevel: "Low 🟢" },
  }));
}

describe("history kept outside the projects", () => {
  it("lists runs from the user's own store under the directory they ran in", async () => {
    finished("2026-12-20T10-00-00_aaaaaa", "/srv/shop");
    const runs = await findRuns([]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: "2026-12-20T10-00-00_aaaaaa", repo: "/srv/shop", state: "finished", agent: "Claude Code" });
    expect((await loadRun([], "2026-12-20T10-00-00_aaaaaa"))?.manifest?.repo.root).toBe("/srv/shop");
  });

  it("shows what a run in progress is running, and where", async () => {
    const id = "2026-12-21T09-00-00_bbbbbb";
    fs.mkdirSync(path.join(central(), id), { recursive: true });
    fs.writeFileSync(path.join(central(), id, "trace.log"), "");
    fs.writeFileSync(path.join(central(), id, "start.json"), JSON.stringify({
      id, startedAt: "2026-12-21T09:00:00.123Z", cwd: "/srv/api", command: ["/usr/bin/codex", "exec", "x"],
    }));
    const [run] = await findRuns([]);
    expect(run).toMatchObject({
      state: "recording", repo: "/srv/api", command: ["/usr/bin/codex", "exec", "x"], agent: "Codex CLI", timestamp: "2026-12-21T09:00:00.123Z",
    });
  });

  it("sees a record that was rewritten", async () => {
    finished("2026-12-20T10-00-00_aaaaaa", "/srv/shop");
    await findRuns([]);
    const file = path.join(central(), "2026-12-20T10-00-00_aaaaaa", "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf-8"));
    manifest.run.exitCode = 7;
    fs.writeFileSync(file, JSON.stringify(manifest));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect((await findRuns([]))[0].exitCode).toBe(7);
  });
});

describe("filtering runs by time", () => {
  const at = (iso: string) => ({ id: iso, repo: "/r", state: "finished", timestamp: iso });
  const runs = [at("2026-12-22T11:00:00.000Z"), at("2026-12-21T08:00:00.000Z"), at("2026-12-01T08:00:00.000Z")];

  it("keeps the runs started inside the window", () => {
    const from = Date.parse("2026-12-21T00:00:00.000Z");
    const to = Date.parse("2026-12-22T00:00:00.000Z");
    expect(filterRuns(runs, { from, to }).map((r) => r.id)).toEqual(["2026-12-21T08:00:00.000Z"]);
    expect(filterRuns(runs, { from })).toHaveLength(2);
    expect(filterRuns(runs, { to })).toHaveLength(2);
  });

  it("turns the usual choices into a window", () => {
    const now = Date.parse("2026-12-22T12:00:00.000Z");
    expect(timeRange("24h", now)).toEqual({ from: now - 86400000, to: null });
    expect(timeRange("7d", now)).toEqual({ from: now - 7 * 86400000, to: null });
    expect(timeRange("30d", now)).toEqual({ from: now - 30 * 86400000, to: null });
    const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    expect(timeRange("today", now)).toEqual({ from: midnight.getTime(), to: null });
    expect(timeRange("yesterday", now)).toEqual({ from: midnight.getTime() - 86400000, to: midnight.getTime() });
    expect(timeRange("", now)).toEqual({ from: null, to: null });
  });
});

describe("managing recording from the dashboard", () => {
  let server: Server;
  let url: string;
  const start = async (manage: boolean) => {
    server = createDashboardServer({ dirs: [], manage, cli: "/opt/trackhound/cli.js" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const shim = () => path.join(root, "data", "trackhound", "bin", "claude");

  it("tells what is installed, recorded and running, and what the settings are", async () => {
    await start(false);
    const system = await (await fetch(url + "/api/system")).json();
    expect(system.manage).toBe(false);
    expect(system.agents.find((a: any) => a.name === "claude")).toEqual({ name: "claude", path: path.join(root, "bin", "claude"), recording: false });
    expect(system.settings).toEqual({ retentionDays: 0 });
    expect(system.store).toBe(central());
    expect(Array.isArray(system.sessions)).toBe(true);
    expect(system.pathReady).toBe(false);
    expect(system.attachCommand).toBe(`sudo ${process.execPath} /opt/trackhound/cli.js attach --all`);
  });

  it("changes nothing unless it was started to manage", async () => {
    await start(false);
    expect((await post("/api/agents/claude", { recording: true })).status).toBe(403);
    expect((await post("/api/settings", { retentionDays: 30 })).status).toBe(403);
    expect(fs.existsSync(shim())).toBe(false);
  });

  it("switches recording of an agent on and off", async () => {
    await start(true);
    const on = await post("/api/agents/claude", { recording: true });
    expect(on.status).toBe(200);
    expect((await on.json()).agents.find((a: any) => a.name === "claude").recording).toBe(true);
    expect(fs.readFileSync(shim(), "utf-8")).toContain("/opt/trackhound/cli.js");
    expect(fs.readFileSync(path.join(root, "home", ".profile"), "utf-8")).toContain("trackhound");

    const off = await post("/api/agents/claude", { recording: false });
    expect((await off.json()).agents.find((a: any) => a.name === "claude").recording).toBe(false);
    expect(fs.existsSync(shim())).toBe(false);
  });

  it("refuses agents that are not installed and names that are not commands", async () => {
    await start(true);
    expect((await post("/api/agents/nosuchagent", { recording: true })).status).toBe(400);
    expect((await post("/api/agents/..%2F..%2Fx", { recording: true })).status).toBe(400);
  });

  it("saves how long records are kept", async () => {
    await start(true);
    const res = await post("/api/settings", { retentionDays: 30 });
    expect((await res.json()).settings).toEqual({ retentionDays: 30 });
    expect((await (await fetch(url + "/api/system")).json()).settings).toEqual({ retentionDays: 30 });
  });

  it("takes changes only from its own page", async () => {
    await start(true);
    expect((await post("/api/settings", { retentionDays: 30 }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await post("/api/settings", { retentionDays: 30 }, { Origin: url })).status).toBe(200);
    const form = await fetch(url + "/api/settings", { method: "POST", headers: { "Content-Type": "text/plain" }, body: '{"retentionDays":1}' });
    expect(form.status).toBe(415);
    const big = await post("/api/settings", { retentionDays: 1, pad: "x".repeat(20000) });
    expect(big.status).toBe(413);
    expect((await fetch(url + "/api/settings", { method: "DELETE" })).status).toBe(405);
  });
});

describe("the dashboard as a service", () => {
  it("describes a user service that keeps the dashboard running", () => {
    const unit = serviceUnit({ node: "/usr/bin/node", cli: "/opt/th/cli.js", port: 8796, host: "127.0.0.1", manage: true });
    expect(unit).toContain("ExecStart=/usr/bin/node /opt/th/cli.js dashboard --port 8796 --host 127.0.0.1 --manage");
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("WantedBy=default.target");
    expect(serviceUnit({ node: "/usr/bin/node", cli: "/opt/th/cli.js", port: 1, host: "::1", manage: false })).not.toContain("--manage");
  });
});

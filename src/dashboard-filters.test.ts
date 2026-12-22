import { describe, it, expect } from "vitest";
import {
  matches, riskOf, filterRuns, runFacets, fileMarks, filterFiles, filterCommands, filterNetwork,
  eventSeries, eventLabel, eventDetail, matchesEvent, runFlags, outsideWrites, sensitiveLabel,
} from "./dashboard/filters.js";
import { PAGE } from "./dashboard/page.js";

const run = (over: object) => ({
  id: "2026-12-20T10-00-00_aaaaaa", repo: "/code/shop", state: "finished", timestamp: "2026-12-20T10:00:00.000Z",
  agent: "Claude Code", command: ["claude", "-p", "fix the cart"], summary: { riskLevel: "Low 🟢", riskScore: 2 }, ...over,
});

describe("text search", () => {
  it("needs every word, in any order and any case", () => {
    expect(matches("git commit -m Init", "init GIT")).toBe(true);
    expect(matches("git commit", "git push")).toBe(false);
    expect(matches("anything", "  ")).toBe(true);
  });

  it("leaves out what a word with a minus in front matches", () => {
    expect(matches("/home/u/.claude/x.json", ".json -.claude")).toBe(false);
    expect(matches("/repo/x.json", ".json -.claude")).toBe(true);
  });
});

describe("filtering the run list", () => {
  const runs = [
    run({}),
    run({ id: "b", agent: "Codex", repo: "/code/api", command: ["codex", "exec", "add tests"], summary: { riskLevel: "High 🔴" } }),
    run({ id: "c", state: "recording", agent: undefined, command: undefined, summary: undefined }),
    run({ id: "d", name: "nightly refactor", summary: { riskLevel: "Unknown ⚪ (not traced)" } }),
  ];

  it("reads the risk of a run", () => {
    expect(runs.map(riskOf)).toEqual(["low", "high", "recording", "unknown"]);
  });

  it("filters by text over agent, command, repository and name", () => {
    expect(filterRuns(runs, { q: "cart" }).map((r) => r.id)).toEqual(["2026-12-20T10-00-00_aaaaaa", "d"]);
    expect(filterRuns(runs, { q: "api codex" }).map((r) => r.id)).toEqual(["b"]);
    expect(filterRuns(runs, { q: "nightly" }).map((r) => r.id)).toEqual(["d"]);
  });

  it("filters by risk, agent and repository together", () => {
    expect(filterRuns(runs, { risk: "high" }).map((r) => r.id)).toEqual(["b"]);
    expect(filterRuns(runs, { agent: "Claude Code", repo: "/code/shop", risk: "unknown" }).map((r) => r.id)).toEqual(["d"]);
    expect(filterRuns(runs, {})).toHaveLength(4);
  });

  it("lists what there is to filter by", () => {
    expect(runFacets(runs)).toEqual({
      agents: ["Claude Code", "Codex"],
      repos: ["/code/api", "/code/shop"],
      risks: ["recording", "high", "low", "unknown"],
    });
  });
});

describe("what needs a look", () => {
  const flagged = run({ id: "f", summary: { riskLevel: "High 🔴", secretsAccessed: 2, sensitiveWrites: 1, writesOutsideRepo: 0, exposedListeners: 1 } });

  it("lists the findings of a run from its summary", () => {
    expect(runFlags(flagged)).toEqual([
      { key: "sensitive", label: "1 sensitive write" },
      { key: "secrets", label: "2 secrets" },
      { key: "ports", label: "1 open port" },
    ]);
    expect(runFlags(run({}))).toEqual([]);
    expect(runFlags(run({ state: "recording", summary: undefined }))).toEqual([]);
  });

  it("filters the run list by a finding", () => {
    const runs = [run({}), flagged];
    expect(filterRuns(runs, { flag: "secrets" }).map((r) => r.id)).toEqual(["f"]);
    expect(filterRuns(runs, { flag: "outside" })).toEqual([]);
    expect(filterRuns(runs, { flag: "any" }).map((r) => r.id)).toEqual(["f"]);
  });

  it("picks out the files written outside the repository and scratch areas", () => {
    const files = [
      { path: "/home/u/.bashrc", zone: "home", reads: 0, writes: 1, created: false, deleted: false },
      { path: "/home/u/notes", zone: "home", reads: 1, writes: 0, created: false, deleted: false },
      { path: "/etc/hosts", zone: "system", reads: 0, writes: 0, created: false, deleted: true },
      { path: "/repo/a", zone: "repo", reads: 0, writes: 1, created: false, deleted: false },
      { path: "/tmp/a", zone: "temp", reads: 0, writes: 1, created: false, deleted: false },
      { path: "/newroot/x", zone: "other", reads: 0, writes: 1, created: false, deleted: false, setup: true },
    ];
    expect(outsideWrites(files).map((f) => f.path)).toEqual(["/etc/hosts", "/home/u/.bashrc"]);
  });

  it("says in plain words why a sensitive write matters", () => {
    expect(sensitiveLabel("agent-instructions")).toMatch(/instructions/i);
    expect(sensitiveLabel("git-hook")).toMatch(/git/i);
    expect(sensitiveLabel("something-new")).toBe("something-new");
  });
});

describe("filtering inside a run", () => {
  const files = [
    { path: "/repo/a.py", zone: "repo", reads: 3, writes: 1, created: false, deleted: false },
    { path: "/repo/new.py", zone: "repo", reads: 0, writes: 2, created: true, deleted: false },
    { path: "/tmp/x", zone: "temp", reads: 0, writes: 1, created: false, maybeCreated: true, deleted: true },
    { path: "/home/u/.npmrc", zone: "home", reads: 1, writes: 0, created: false, deleted: false },
  ];
  const names = (list: Array<{ path: string }>) => list.map((f) => f.path);

  it("describes how a file was touched", () => {
    expect(files.map(fileMarks)).toEqual([[], ["created"], ["possibly created", "deleted"], []]);
  });

  it("filters files by how they were touched, where they are and their path", () => {
    expect(names(filterFiles(files, { mode: "written" }))).toEqual(["/repo/new.py", "/repo/a.py", "/tmp/x"]);
    expect(names(filterFiles(files, { mode: "read" }))).toEqual(["/home/u/.npmrc"]);
    expect(names(filterFiles(files, { mode: "created" }))).toEqual(["/repo/new.py"]);
    expect(names(filterFiles(files, { mode: "deleted" }))).toEqual(["/tmp/x"]);
    expect(names(filterFiles(files, { mode: "all", zone: "repo", q: ".py -new" }))).toEqual(["/repo/a.py"]);
  });

  it("sorts files by writes, reads or path", () => {
    expect(names(filterFiles(files, { mode: "all", sort: "reads" }))[0]).toBe("/repo/a.py");
    expect(names(filterFiles(files, { mode: "all", sort: "path" }))).toEqual(["/home/u/.npmrc", "/repo/a.py", "/repo/new.py", "/tmp/x"]);
  });

  it("filters commands by their command line", () => {
    const commands = [{ argv: ["git", "status"], path: "/usr/bin/git", count: 4 }, { argv: ["python3", "t.py"], path: "/usr/bin/python3", count: 9 }];
    expect(filterCommands(commands, "git").map((c) => c.count)).toEqual([4]);
    expect(filterCommands(commands, "").map((c) => c.count)).toEqual([9, 4]);
  });

  it("filters network endpoints by kind and address", () => {
    const net = [
      { family: "inet", address: "160.79.104.10", port: 443, count: 5, local: false },
      { family: "inet", address: "127.0.0.1", port: 8080, count: 9, local: true },
      { family: "unix", address: "/var/run/docker.sock", count: 1, local: true, daemon: "Docker" },
    ];
    expect(filterNetwork(net, { scope: "remote" }).map((n) => n.address)).toEqual(["160.79.104.10"]);
    expect(filterNetwork(net, { scope: "local" }).map((n) => n.address)).toEqual(["127.0.0.1"]);
    expect(filterNetwork(net, { scope: "daemon" }).map((n) => n.address)).toEqual(["/var/run/docker.sock"]);
    expect(filterNetwork(net, { q: "443" }).map((n) => n.address)).toEqual(["160.79.104.10"]);
    expect(filterNetwork(net, {}).map((n) => n.address)).toEqual(["160.79.104.10", "/var/run/docker.sock", "127.0.0.1"]);
  });
});

describe("events", () => {
  const exec = { ts: "2026-12-20T10:00:01.000Z", kind: "exec", pid: 1, path: "/usr/bin/git", argv: ["git", "push"] };
  const write = { ts: "2026-12-20T10:00:02.000Z", kind: "open", pid: 1, path: "/repo/a.py", read: false, write: true, create: false };
  const read = { ...write, ts: "2026-12-20T10:00:03.000Z", read: true, write: false };
  const connect = { ts: "2026-12-20T10:00:04.000Z", kind: "connect", pid: 2, family: "inet", address: "1.2.3.4", port: 443 };
  const rename = { ts: "2026-12-20T10:00:05.000Z", kind: "rename", pid: 2, from: "/repo/a.tmp", to: "/repo/a" };
  const exit = { ts: "2026-12-20T10:00:06.000Z", kind: "exit", pid: 2, program: "git", code: 1 };

  it("names and describes each kind of event", () => {
    const all = [exec, write, read, connect, rename, exit];
    expect(all.map(eventSeries)).toEqual(["commands", "writes", "reads", "network", "writes", "other"]);
    expect(all.map(eventLabel)).toEqual(["command", "write", "read", "connect", "rename", "exit"]);
    expect(all.map(eventDetail)).toEqual([
      "git push", "/repo/a.py", "/repo/a.py", "1.2.3.4:443", "/repo/a.tmp → /repo/a", "git exited with 1",
    ]);
  });

  it("matches events by kind, text and time window", () => {
    expect(matchesEvent(exec, { kinds: ["commands"] })).toBe(true);
    expect(matchesEvent(read, { kinds: ["commands", "writes"] })).toBe(false);
    expect(matchesEvent(connect, { q: "443" })).toBe(true);
    expect(matchesEvent(write, { q: "push" })).toBe(false);
    const from = Date.parse("2026-12-20T10:00:02.000Z"), to = Date.parse("2026-12-20T10:00:04.000Z");
    expect([exec, write, read, connect].map((e) => matchesEvent(e, { from, to }))).toEqual([false, true, true, false]);
  });
});

describe("the page", () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(PAGE)![1];

  it("carries the same filter functions the server uses", () => {
    for (const name of ["matches", "filterRuns", "filterFiles", "eventDetail"]) expect(script).toContain("function " + name + "(");
  });

  it("is a script the browser can parse", () => {
    expect(() => new Function(script)).not.toThrow();
  });

  it("explains how to record a first run", () => {
    expect(PAGE).toContain("trackhound run -- ");
  });
});

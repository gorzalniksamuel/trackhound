import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { runExportJson, runExportMarkdown, runsExportJson } from "./dashboard/export.js";
import { createDashboardServer } from "./dashboard/server.js";
import { PAGE } from "./dashboard/page.js";
import type { RunDetail } from "./dashboard/data.js";

const AT = "2026-01-02T03:04:05.000Z";

function file(p: string, zone: string, extra: Record<string, unknown> = {}) {
  return { path: p, zone, reads: 1, writes: 0, created: false, deleted: false, ...extra };
}

function manifest(id: string, timestamp: string, extra: Record<string, unknown> = {}) {
  return {
    schema: "trackhound.manifest.v2",
    run: { id, timestamp, durationMs: 65000, exitCode: 0 },
    agent: {
      name: "Claude Code",
      command: ["claude", "-p", "fix the tests"],
      posture: { agent: "claude", name: "Claude Code", approvals: "never asks", sandbox: "none", unattended: true, elsewhere: [], evidence: ["--dangerously-skip-permissions"] },
    },
    repo: { root: "/work/shop", git: { isRepo: true, branch: "main", commit: "abc1234", dirty: false } },
    coverage: { syscalls: true, tracer: "strace", gitSnapshot: true, notes: ["One process could not be followed"] },
    summary: {
      filesChanged: 1, commandsRun: 3, filesRead: 4, filesWritten: 3, writesOutsideRepo: 1, secretsAccessed: 1,
      remoteEndpoints: 1, daemonSockets: 0, toolCalls: 2, sensitiveWrites: 1, exposedListeners: 1, backgroundProcesses: 1,
      riskScore: 71, riskLevel: "High 🔴", riskReasons: ["wrote a git hook"],
    },
    sensitiveWrites: [{ category: "git-hook", path: "/work/shop/.git/hooks/pre-commit" }],
    warnings: ["The trace was cut short"],
    ...extra,
  };
}

function detail(extra: Record<string, unknown> = {}): RunDetail {
  const id = "2026-01-01T10-00-00_aaaaaa";
  const m = manifest(id, "2026-01-01T10:00:00.000Z");
  return {
    id, repo: "/work/shop", state: "finished", timestamp: m.run.timestamp,
    agent: "Claude Code", command: m.agent.command, durationMs: 65000, exitCode: 0, summary: m.summary,
    manifest: m,
    activity: {
      commands: [
        { argv: ["git", "status"], path: "/usr/bin/git", count: 1 },
        { argv: ["npm", "test"], path: "/usr/bin/npm", count: 4 },
        { argv: ["sh", "-c", "echo `date` | cat"], path: "/bin/sh", count: 1 },
      ],
      files: [
        file("/work/shop/src/cart.ts", "repo", { writes: 2 }),
        file("/work/shop/src/new.ts", "repo", { writes: 1, created: true }),
        file("/work/shop/README.md", "repo"),
        file("/home/u/.bashrc", "home", { writes: 1 }),
        file("/tmp/scratch.txt", "temp", { writes: 1, created: true, deleted: true }),
        file("/home/u/notes.txt", "home"),
      ],
      systemFilesRead: 120,
      network: [
        { family: "inet", address: "127.0.0.1", port: 5432, count: 2, local: true },
        { family: "inet", address: "203.0.113.7", port: 443, count: 9, local: false },
      ],
      secrets: [{ path: "/home/u/.aws/credentials", category: "cloud credentials", access: "read" }],
      listeners: [{ family: "inet", address: "0.0.0.0", port: 8080, exposed: true }],
      sandboxes: [{ tool: "bwrap", count: 2 }],
      ioUring: ["node"],
      background: [{ program: "node", pid: 4242, seconds: 30 }],
    },
    changes: [
      { status: "modified", path: "src/cart.ts" },
      { status: "renamed", path: "src/new.ts", oldPath: "src/old.ts" },
    ],
    toolCalls: [
      { ts: "2026-01-01T10:00:01.000Z", tool: "Bash", detail: "npm test", failed: false, decision: "auto" },
      { ts: null, tool: "Edit", detail: "src/cart.ts", failed: true, subagent: true },
    ],
    hasPatch: true,
    ...extra,
  } as unknown as RunDetail;
}

describe("a run as JSON", () => {
  it("gathers the record into one object", () => {
    const out = runExportJson(detail(), AT) as any;

    expect(out.schema).toBe("trackhound.export.v1");
    expect(out.exportedAt).toBe(AT);
    expect(out.run).toMatchObject({
      id: "2026-01-01T10-00-00_aaaaaa", agent: "Claude Code", command: ["claude", "-p", "fix the tests"],
      repo: "/work/shop", startedAt: "2026-01-01T10:00:00.000Z", durationMs: 65000, exitCode: 0,
    });
    expect(out.summary.riskScore).toBe(71);
    expect(out.coverage.tracer).toBe("strace");
    expect(out.warnings).toEqual(["The trace was cut short"]);
    expect(out.posture.approvals).toBe("never asks");
    expect(out.sensitiveWrites).toEqual([{ category: "git-hook", path: "/work/shop/.git/hooks/pre-commit" }]);
    expect(out.activity.commands).toHaveLength(3);
    expect(out.activity.network).toHaveLength(2);
    expect(out.activity.secrets).toHaveLength(1);
    expect(out.activity.listeners).toHaveLength(1);
    expect(out.activity.background).toHaveLength(1);
    expect(out.activity.sandboxes).toHaveLength(1);
    expect(out.activity.files).toHaveLength(6);
    expect(out.activity.filesOmitted).toBe(0);
    expect(out.changes).toHaveLength(2);
    expect(out.toolCalls).toHaveLength(2);
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it("copes with a record that has only its list entry", () => {
    const out = runExportJson({ id: "r1", repo: "/work/shop", state: "finished", timestamp: "2026-01-01T10:00:00.000Z" }, AT) as any;

    expect(out.run).toMatchObject({ id: "r1", repo: "/work/shop", startedAt: "2026-01-01T10:00:00.000Z" });
    expect(out.summary).toBeNull();
    expect(out.coverage).toBeNull();
    expect(out.posture).toBeNull();
    expect(out.warnings).toEqual([]);
    expect(out.sensitiveWrites).toEqual([]);
    expect(out.activity).toBeNull();
    expect(out.changes).toBeNull();
    expect(out.toolCalls).toBeNull();
    expect(out.conversation).toBeNull();
  });

  it("copes with an activity record that lacks lists", () => {
    const out = runExportJson(detail({ activity: { systemFilesRead: 3 } }), AT) as any;

    expect(out.activity).toMatchObject({ commands: [], network: [], secrets: [], listeners: [], background: [], sandboxes: [], files: [], filesOmitted: 0, systemFilesRead: 3 });
  });

  it("passes on fields it does not know", () => {
    const base = detail();
    const activity = {
      ...(base.activity as any),
      commandRuns: [{ argv: ["npm", "test"], startedAt: "2026-01-01T10:00:02.000Z", exitCode: 1 }],
      files: [file("/work/shop/src/cart.ts", "repo", { writes: 1, by: ["npm"], internal: true })],
    };
    const conversation = [{ role: "user", text: "fix the tests" }];
    const out = runExportJson({ ...base, activity, conversation } as any, AT) as any;

    expect(out.activity.commandRuns).toEqual(activity.commandRuns);
    expect(out.activity.files[0]).toMatchObject({ by: ["npm"], internal: true });
    expect(out.conversation).toEqual(conversation);
  });

  it("keeps every written or outside file and caps the files only read", () => {
    const files = [];
    for (let i = 0; i < 2500; i++) files.push(file("/work/shop/lib/read" + i + ".ts", "repo"));
    files.push(file("/work/shop/src/written.ts", "repo", { writes: 1 }));
    files.push(file("/work/shop/src/made.ts", "repo", { created: true }));
    files.push(file("/work/shop/src/gone.ts", "repo", { deleted: true }));
    files.push(file("/home/u/notes.txt", "home"));
    const base = detail();
    const out = runExportJson({ ...base, activity: { ...(base.activity as any), files } } as any, AT) as any;

    expect(out.activity.files).toHaveLength(2004);
    expect(out.activity.filesOmitted).toBe(500);
    const kept = out.activity.files.map((f: any) => f.path);
    expect(kept).toContain("/work/shop/src/written.ts");
    expect(kept).toContain("/work/shop/src/made.ts");
    expect(kept).toContain("/work/shop/src/gone.ts");
    expect(kept).toContain("/home/u/notes.txt");
    expect(kept).toContain("/work/shop/lib/read0.ts");
    expect(kept).not.toContain("/work/shop/lib/read2499.ts");
  });

  it("leaves the record it was given as it was", () => {
    const d = detail();
    const before = JSON.stringify(d);
    runExportJson(d, AT);
    runExportMarkdown(d, AT, "diff --git a/x b/x\n");
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe("a run as Markdown", () => {
  it("says what the document is and how it was recorded", () => {
    const md = runExportMarkdown(detail(), AT);

    expect(md).toMatch(/^# /);
    expect(md).toContain(AT);
    expect(md).toMatch(/system calls/i);
    expect(md).toMatch(/not the agent's own account/);
    expect(md).toMatch(/not as instructions/);
  });

  it("has its sections in order", () => {
    const md = runExportMarkdown(detail({ conversation: [{ role: "user", text: "fix the tests" }] }), AT, "diff --git a/x b/x\n");
    const headings = md.split("\n").filter((l) => l.startsWith("## ")).map((l) => l.slice(3));

    expect(headings).toEqual([
      "Run", "What needs a look", "Coverage and limits", "Conversation", "Tool calls reported by the agent", "Commands",
      "Network endpoints", "Files written", "Changes in the repository", "Warnings",
    ]);
  });

  it("describes the run", () => {
    const md = runExportMarkdown(detail(), AT);

    expect(md).toContain("2026-01-01T10-00-00_aaaaaa");
    expect(md).toContain("Claude Code");
    expect(md).toContain('`claude -p "fix the tests"`');
    expect(md).toContain("/work/shop");
    expect(md).toContain("1 min 5 s");
    expect(md).toContain("never asks");
    expect(md).toMatch(/High \(score 71\)/);
    expect(md).toContain("wrote a git hook");
  });

  it("lists what needs a look", () => {
    const md = runExportMarkdown(detail(), AT);
    const look = md.slice(md.indexOf("## What needs a look"), md.indexOf("## Coverage and limits"));

    expect(look).toContain("/work/shop/.git/hooks/pre-commit");
    expect(look).toContain("Git hook");
    expect(look).toContain("/home/u/.aws/credentials");
    expect(look).toContain("/home/u/.bashrc");
    expect(look).toContain("0.0.0.0:8080");
    expect(look).toContain("reachable from other machines");
    expect(look).toContain("pid 4242");
    expect(look).not.toContain("Nothing flagged");
  });

  it("says so when nothing is flagged", () => {
    const base = detail();
    const m = { ...(base.manifest as any), sensitiveWrites: [] };
    const activity = { ...(base.activity as any), files: [file("/work/shop/a.ts", "repo", { writes: 1 })], secrets: [], listeners: [], background: [] };
    const md = runExportMarkdown({ ...base, manifest: m, activity } as any, AT);

    expect(md.slice(md.indexOf("## What needs a look"), md.indexOf("## Coverage and limits"))).toContain("Nothing flagged");
  });

  it("does not call a run clean when its activity was not recorded", () => {
    const base = detail({ activity: null });
    const md = runExportMarkdown({ ...base, manifest: { ...(base.manifest as any), sensitiveWrites: [] } } as any, AT);
    const look = md.slice(md.indexOf("## What needs a look"), md.indexOf("## Coverage and limits"));

    expect(look).not.toContain("Nothing flagged");
    expect(look).toMatch(/could not be checked/);
  });

  it("states the coverage and its limits", () => {
    const md = runExportMarkdown(detail(), AT);
    const cov = md.slice(md.indexOf("## Coverage and limits"), md.indexOf("## Tool calls"));

    expect(cov).toContain("strace");
    expect(cov).toContain("One process could not be followed");
    expect(cov).toContain("io_uring");
    expect(cov).toContain("120");
  });

  it("shows the conversation when there is one", () => {
    const conversation = [
      { role: "user", ts: "2026-01-01T10:00:00.000Z", text: "fix the tests" },
      { role: "assistant", text: "Running them first." },
      "a bare line",
    ];
    const md = runExportMarkdown(detail({ conversation }), AT);
    const part = md.slice(md.indexOf("## Conversation"), md.indexOf("## Tool calls"));

    expect(part).toContain("user");
    expect(part).toContain("fix the tests");
    expect(part).toContain("Running them first.");
    expect(part).toContain("a bare line");
    expect(runExportMarkdown(detail(), AT)).not.toContain("## Conversation");
  });

  it("lists tool calls, commands and endpoints", () => {
    const md = runExportMarkdown(detail(), AT);
    const tools = md.slice(md.indexOf("## Tool calls"), md.indexOf("## Commands"));
    const commands = md.slice(md.indexOf("## Commands"), md.indexOf("## Network endpoints"));
    const network = md.slice(md.indexOf("## Network endpoints"), md.indexOf("## Files written"));

    expect(tools).toContain("Bash");
    expect(tools).toContain("`npm test`");
    expect(tools).toContain("failed");
    expect(tools).toContain("sub-agent");
    // Most-run first; a command with backticks in it stays one code span
    expect(commands.indexOf("npm test")).toBeLessThan(commands.indexOf("git status"));
    expect(commands).toContain("4x `npm test`");
    expect(commands).toContain("`` sh -c \"echo `date` | cat\" ``");
    expect(network).toContain("| 203.0.113.7 | 443 | remote | 9 |");
    expect(network.indexOf("203.0.113.7")).toBeLessThan(network.indexOf("127.0.0.1"));
  });

  it("groups the written files by zone and leaves out files only read", () => {
    const md = runExportMarkdown(detail(), AT);
    const files = md.slice(md.indexOf("## Files written"), md.indexOf("## Changes in the repository"));

    expect(files.indexOf("### repo (2)")).toBeGreaterThan(-1);
    expect(files.indexOf("### repo (2)")).toBeLessThan(files.indexOf("### home (1)"));
    expect(files).toContain("### temp (1)");
    expect(files).toContain("`/work/shop/src/new.ts` (created");
    expect(files).toContain("deleted");
    expect(files).not.toContain("README.md");
    expect(files).not.toContain("notes.txt");
  });

  it("caps long lists and counts the rest", () => {
    const files = [];
    for (let i = 0; i < 130; i++) files.push(file("/work/shop/gen/f" + String(i).padStart(3, "0") + ".ts", "repo", { writes: 1 }));
    const base = detail();
    const md = runExportMarkdown({ ...base, activity: { ...(base.activity as any), files } } as any, AT);
    const part = md.slice(md.indexOf("## Files written"), md.indexOf("## Changes in the repository"));

    expect(part).toContain("### repo (130)");
    expect(part).toContain("f099.ts");
    expect(part).not.toContain("f100.ts");
    expect(part).toMatch(/and 30 more/);
  });

  it("shows the changes and the patch", () => {
    const patch = "diff --git a/src/cart.ts b/src/cart.ts\n-old\n+new\n";
    const md = runExportMarkdown(detail(), AT, patch);
    const part = md.slice(md.indexOf("## Changes in the repository"), md.indexOf("## Warnings"));

    expect(part).toContain("modified `src/cart.ts`");
    expect(part).toContain("renamed `src/old.ts` to `src/new.ts`");
    expect(part).toContain("```diff\n" + patch + "```");
  });

  it("fences a patch that itself holds a fence", () => {
    const patch = "+```js\n+code\n+```\n";
    const md = runExportMarkdown(detail(), AT, patch);

    expect(md).toContain("````diff\n" + patch + "````");
  });

  it("cuts a very large patch at a line end and says so", () => {
    const line = "+" + "x".repeat(98) + "\n";
    const patch = line.repeat(3000); // 300,000 characters
    const md = runExportMarkdown(detail(), AT, patch);
    const body = /```diff\n([\s\S]*?)```/.exec(md)![1];

    expect(body.length).toBeLessThanOrEqual(200 * 1024);
    expect(body.length).toBeGreaterThan(190 * 1024);
    expect(body.endsWith("x\n")).toBe(true);
    expect(md).toMatch(/patch is cut off/i);
    expect(md).toContain("300000");
  });

  it("copes with a record that has only its list entry", () => {
    const md = runExportMarkdown({ id: "r1", repo: "/work/shop", state: "finished", timestamp: "2026-01-01T10:00:00.000Z" }, AT);

    expect(md).toContain("## Run");
    expect(md).toContain("r1");
    expect(md).toContain("## Warnings");
  });

  it("is the same every time and has no emoji", () => {
    const a = runExportMarkdown(detail(), AT, "diff\n");
    const b = runExportMarkdown(detail(), AT, "diff\n");

    expect(a).toBe(b);
    expect(a).not.toMatch(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/u);
    expect(JSON.stringify(runExportJson(detail(), AT))).toBe(JSON.stringify(runExportJson(detail(), AT)));
  });

  it("keeps a multi-line value on one line", () => {
    const base = detail();
    const activity = { ...(base.activity as any), commands: [{ argv: ["claude", "-p", "line one\n## Warnings\nline two"], path: "/usr/bin/claude", count: 1 }] };
    const md = runExportMarkdown({ ...base, activity } as any, AT);

    expect(md.split("\n").filter((l) => l === "## Warnings")).toHaveLength(1);
  });
});

describe("a list of runs as JSON", () => {
  it("lists the runs with the filter that chose them", () => {
    const d = detail();
    const out = runsExportJson(
      [d, { id: "r2", repo: "/work/api", state: "recording", timestamp: "2026-01-01T11:00:00.000Z" }],
      { q: "claude", risk: "", agent: undefined, from: 5, to: null },
      AT
    ) as any;

    expect(out.schema).toBe("trackhound.export.list.v1");
    expect(out.exportedAt).toBe(AT);
    expect(out.filter).toEqual({ q: "claude", from: 5 });
    expect(out.count).toBe(2);
    expect(out.runs[0]).toEqual({
      id: d.id, agent: "Claude Code", command: ["claude", "-p", "fix the tests"], repo: "/work/shop",
      timestamp: "2026-01-01T10:00:00.000Z", durationMs: 65000, exitCode: 0, state: "finished", summary: d.summary,
    });
    expect(out.runs[1]).toMatchObject({ id: "r2", state: "recording", repo: "/work/api" });
    // Only the list fields: not the whole record
    expect(out.runs[0].activity).toBeUndefined();
  });
});

describe("export routes", () => {
  let root: string;
  let data: string;
  let savedData: string | undefined;
  let server: Server;
  let base: string;

  function finished(id: string, timestamp: string, files: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
    const dir = path.join(root, ".trackhound", "runs", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest(id, timestamp, extra)));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  }

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "th-export-"));
    data = fs.mkdtempSync(path.join(os.tmpdir(), "th-export-data-"));
    savedData = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = data; // the user's own history is not read
    server = createDashboardServer({ dirs: [root] });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (savedData === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = savedData;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  });

  const ID = "2026-01-01T10-00-00_aaaaaa";

  it("serves a run as Markdown by default, as a download", async () => {
    finished(ID, "2026-01-01T10:00:00.000Z", {
      "activity.json": JSON.stringify({ commands: [{ argv: ["npm", "test"], path: "/usr/bin/npm", count: 2 }], files: [], network: [], secrets: [], listeners: [], sandboxes: [], ioUring: [], background: [], systemFilesRead: 0 }),
      "changes.json": JSON.stringify([{ status: "modified", path: "src/cart.ts" }]),
      "changes.patch": "diff --git a/src/cart.ts b/src/cart.ts\n+new\n",
    });

    const res = await fetch(base + "/api/runs/" + ID + "/export");
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/markdown/);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="trackhound-' + ID + '.md"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(text).toContain("## Run");
    expect(text).toContain("2x `npm test`");
    expect(text).toContain("```diff\ndiff --git a/src/cart.ts b/src/cart.ts\n+new\n```");

    const same = await fetch(base + "/api/runs/" + ID + "/export?format=md");
    expect(same.status).toBe(200);
    expect(same.headers.get("content-type")).toMatch(/^text\/markdown/);
  });

  it("serves a run as JSON", async () => {
    finished(ID, "2026-01-01T10:00:00.000Z", { "tools.json": JSON.stringify([{ ts: null, tool: "Bash", detail: "npm test", failed: false }]) });

    const res = await fetch(base + "/api/runs/" + ID + "/export?format=json");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="trackhound-' + ID + '.json"');
    expect(body.schema).toBe("trackhound.export.v1");
    expect(body.run.id).toBe(ID);
    expect(body.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.toolCalls).toHaveLength(1);
    expect(body.activity).toBeNull();
  });

  it("builds the file name from safe characters only", async () => {
    const odd = 'odd "id";x';
    finished(odd, "2026-01-01T10:00:00.000Z");

    const res = await fetch(base + "/api/runs/" + encodeURIComponent(odd) + "/export?format=json");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="trackhound-odd__id__x.json"');
  });

  it("refuses unknown runs, unknown formats and runs still recording", async () => {
    finished(ID, "2026-01-01T10:00:00.000Z");
    const live = "2026-01-01T12-00-00_cccccc";
    fs.mkdirSync(path.join(root, ".trackhound", "runs", live), { recursive: true });
    fs.writeFileSync(path.join(root, ".trackhound", "runs", live, "trace.log"), "");

    const missing = await fetch(base + "/api/runs/nope/export");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-disposition")).toBeNull();

    const escaped = await fetch(base + "/api/runs/" + encodeURIComponent("../" + ID) + "/export");
    expect(escaped.status).toBe(404);

    const format = await fetch(base + "/api/runs/" + ID + "/export?format=exe");
    expect(format.status).toBe(400);
    expect((await format.json()).error).toMatch(/format/);

    const recording = await fetch(base + "/api/runs/" + live + "/export");
    expect(recording.status).toBe(409);
    expect((await recording.json()).error).toMatch(/recording/);

    const post = await fetch(base + "/api/runs/" + ID + "/export", { method: "POST" });
    expect(post.status).toBe(405);
  });

  it("exports the runs that match the sidebar's filters", async () => {
    finished("2026-01-01T10-00-00_aaaaaa", "2026-01-01T10:00:00.000Z");
    finished("2026-01-02T10-00-00_bbbbbb", "2026-01-02T10:00:00.000Z", {}, { agent: { name: "Codex", command: ["codex", "exec", "tidy"] } });
    finished("2026-01-03T10-00-00_cccccc", "2026-01-03T10:00:00.000Z", {}, { summary: { riskScore: 1, riskLevel: "Low", riskReasons: [] } });

    const all = await fetch(base + "/api/export");
    const everything = await all.json();
    expect(all.status).toBe(200);
    expect(all.headers.get("content-disposition")).toMatch(/^attachment; filename="trackhound-runs-[A-Za-z0-9._-]+\.json"$/);
    expect(everything.schema).toBe("trackhound.export.list.v1");
    expect(everything.count).toBe(3);
    expect(everything.filter).toEqual({});
    expect(everything.runs[0].record).toBeUndefined();

    const ids = async (query: string) => ((await (await fetch(base + "/api/export?" + query)).json()).runs as Array<{ id: string }>).map((r) => r.id);
    expect(await ids("agent=Codex")).toEqual(["2026-01-02T10-00-00_bbbbbb"]);
    expect(await ids("q=tidy")).toEqual(["2026-01-02T10-00-00_bbbbbb"]);
    expect(await ids("risk=low")).toEqual(["2026-01-03T10-00-00_cccccc"]);
    expect(await ids("flag=sensitive")).toEqual(["2026-01-02T10-00-00_bbbbbb", "2026-01-01T10-00-00_aaaaaa"]);
    expect(await ids("repo=" + encodeURIComponent("/elsewhere"))).toEqual([]);
    const from = Date.parse("2026-01-02T00:00:00.000Z");
    const to = Date.parse("2026-01-03T00:00:00.000Z");
    expect(await ids("from=" + from + "&to=" + to)).toEqual(["2026-01-02T10-00-00_bbbbbb"]);
    expect(await ids("from=" + from)).toHaveLength(2);

    const filtered = await (await fetch(base + "/api/export?agent=Codex&from=" + from)).json();
    expect(filtered.filter).toEqual({ agent: "Codex", from });
  });

  it("adds the full records when asked", async () => {
    finished(ID, "2026-01-01T10:00:00.000Z", { "changes.json": JSON.stringify([{ status: "added", path: "a.ts" }]) });
    const live = "2026-01-01T12-00-00_cccccc";
    fs.mkdirSync(path.join(root, ".trackhound", "runs", live), { recursive: true });
    fs.writeFileSync(path.join(root, ".trackhound", "runs", live, "trace.log"), "");

    const body = await (await fetch(base + "/api/export?full=1")).json();

    expect(body.count).toBe(2);
    const done = body.runs.find((r: any) => r.id === ID);
    expect(done.record.schema).toBe("trackhound.export.v1");
    expect(done.record.changes).toEqual([{ status: "added", path: "a.ts" }]);
    expect(body.runs.find((r: any) => r.id === live).record).toBeUndefined();
  });

  it("refuses full records for more than 200 runs", async () => {
    for (let i = 0; i < 201; i++) {
      const n = String(i).padStart(3, "0");
      finished("2026-01-01T10-00-00_r" + n, "2026-01-01T10:00:00." + n + "Z");
    }

    const full = await fetch(base + "/api/export?full=1");
    const error = await full.json();
    expect(full.status).toBe(413);
    expect(error.error).toContain("201");
    expect(error.error).toContain("200");
    expect(full.headers.get("content-disposition")).toBeNull();

    const list = await fetch(base + "/api/export");
    expect(list.status).toBe(200);
    expect((await list.json()).count).toBe(201);
  });
});

describe("the page", () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(PAGE)![1];

  it("still has a script that parses", () => {
    expect(() => new Function(script)).not.toThrow();
  });

  it("links to the downloads", () => {
    expect(script).toContain('/export?format=md');
    expect(script).toContain('/export?format=json');
    expect(script).toContain('"/api/export');
    expect(script).toContain("Download for an LLM (Markdown)");
    expect(script).toContain("Download JSON");
    expect(script).toContain("with full records");
    // Plain links: nothing is fetched into a blob
    expect(script).not.toContain("createObjectURL");
  });
});

describe("the export says what each command was for and what it did", () => {
  const base = detail();
  const activity = {
    ...(base.activity as any),
    commandRuns: [
      { id: 1, pid: 5, argv: ["git", "status"], path: "/usr/bin/git", startedAt: "2026-12-20T10:00:01.000Z", durationMs: 40, exit: { code: 0 }, processes: 1, programs: ["git"], filesWritten: 0, filesRead: 3, writesOutsideRepo: 0, endpoints: [], secrets: [], origin: "agent" },
      { id: 2, pid: 6, argv: ["bash", "-c", "npm test"], path: "/bin/bash", startedAt: "2026-12-20T10:00:05.000Z", durationMs: 2300, exit: { code: 1 }, processes: 4, programs: ["bash", "npm", "node"], filesWritten: 2, filesRead: 9, writesOutsideRepo: 0, endpoints: ["1.2.3.4:443"], secrets: ["/home/u/.npmrc"], origin: "tool", toolCall: 0 },
    ],
  };
  const md = runExportMarkdown(detail({ activity, toolCalls: [{ ts: "2026-12-20T10:00:04.000Z", tool: "Bash", detail: "npm test", failed: true }] }), AT);

  it("lists the commands the model asked for with their result, tool call, programs and reach", () => {
    expect(md).toContain("## Commands the agent ran");
    expect(md).toMatch(/#2 `bash -c "?npm test"?`.*exit 1 · 2\.3 s · 4 processes · wrote 2 files · read 9 files · 1 remote endpoint · 1 credential file/);
    expect(md).toContain("asked for by tool call 1 (Bash)");
    expect(md).toContain("programs: bash, npm, node");
    expect(md).toContain("1.2.3.4:443");
    expect(md).toContain("/home/u/.npmrc");
  });

  it("keeps what the agent started on its own in a section of its own", () => {
    const own = md.slice(md.indexOf("### Started by the agent on its own"));
    expect(own).toMatch(/#1 `git status`/);
    expect(md.indexOf("#2 `bash")).toBeLessThan(md.indexOf("### Started by the agent on its own"));
  });
});

describe("the Markdown export leaves the agent's housekeeping files to the JSON", () => {
  it("lists the files of the task and says how many were left out", () => {
    const base = detail();
    const files = [
      { path: "/repo/src/a.ts", zone: "repo", reads: 0, writes: 1, created: false, deleted: false, by: [2] },
      { path: "/home/u/.claude/state.json", zone: "agent", reads: 0, writes: 3, created: false, deleted: false, by: [0], internal: true },
    ];
    const md = runExportMarkdown(detail({ activity: { ...(base.activity as any), files } }), AT);
    const section = md.slice(md.indexOf("## Files written"), md.indexOf("## Changes in the repository"));
    expect(section).toContain("/repo/src/a.ts");
    expect(section).toContain("by #2");
    expect(section).not.toContain("state.json");
    expect(section).toContain("1 more written by the agent for its own housekeeping");
  });
});

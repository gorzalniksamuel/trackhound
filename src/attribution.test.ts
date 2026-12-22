import { describe, it, expect } from "vitest";
import { LineAssembler, TraceInterpreter, TraceEvent } from "./recorders/syscall-tracer.js";
import { ActivityCollector, attribute, ZoneContext } from "./core/activity.js";

const ctx: ZoneContext = { repo: "/repo", home: "/home/u", tmp: ["/tmp"] };

function interpret(lines: string[]): TraceEvent[] {
  const assembler = new LineAssembler();
  const interpreter = new TraceInterpreter("/repo");
  const out: TraceEvent[] = [];
  for (const line of lines) {
    const call = assembler.feed(line);
    const event = call && interpreter.interpret(call);
    if (event) out.push(event);
  }
  return out;
}
function collect(lines: string[], agentPrograms: string[] = ["claude"]) {
  const collector = new ActivityCollector({ ...ctx, agentPrograms });
  for (const event of interpret(lines)) collector.add(event);
  return collector.result();
}
const exec = (pid: number, ts: number, path: string, argv: string[]) =>
  `${pid} ${ts.toFixed(3)} execve("${path}", [${argv.map((a) => JSON.stringify(a)).join(", ")}], 0x55 /* 4 vars */) = 0`;
const fork = (pid: number, ts: number, child: number) => `${pid} ${ts.toFixed(3)} clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|SIGCHLD) = ${child}`;
const thread = (pid: number, ts: number, child: number) => `${pid} ${ts.toFixed(3)} clone3({flags=CLONE_VM|CLONE_THREAD, exit_signal=0}, 88) = ${child}`;
const write = (pid: number, ts: number, file: string) => `${pid} ${ts.toFixed(3)} openat(AT_FDCWD</repo>, "${file}", O_WRONLY|O_CREAT|O_TRUNC, 0644) = 5<${file}>`;
const read = (pid: number, ts: number, file: string) => `${pid} ${ts.toFixed(3)} openat(AT_FDCWD</repo>, "${file}", O_RDONLY) = 5<${file}>`;
const connect = (pid: number, ts: number, ip: string) => `${pid} ${ts.toFixed(3)} connect(7, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("${ip}")}, 16) = 0`;
const exit = (pid: number, ts: number, code: number) => `${pid} ${ts.toFixed(3)} +++ exited with ${code} +++`;

// The agent (100) edits a file itself, then starts a shell (200) that runs
// npm (201), which starts node (202). A thread of the agent (101) reads its state.
const SESSION = [
  exec(100, 10.0, "/usr/bin/claude", ["claude"]),
  thread(100, 10.1, 101),
  read(101, 10.2, "/home/u/.claude/settings.json"),
  write(100, 11.0, "/repo/app.js"),
  fork(100, 12.0, 200),
  exec(200, 12.1, "/bin/bash", ["bash", "-c", "npm install left-pad"]),
  fork(200, 12.2, 201),
  exec(201, 12.3, "/usr/bin/npm", ["npm", "install", "left-pad"]),
  read(201, 12.4, "/home/u/.npmrc"),
  fork(201, 12.5, 202),
  exec(202, 12.6, "/usr/bin/node", ["node", "install.js"]),
  write(202, 12.7, "/repo/node_modules/left-pad/index.js"),
  write(202, 12.8, "/home/u/.bashrc"),
  connect(202, 12.9, "104.16.1.34"),
  exit(202, 13.0, 0),
  exit(201, 13.1, 0),
  exit(200, 13.5, 3),
  fork(100, 14.0, 300),
  exec(300, 14.1, "/usr/bin/git", ["git", "status"]),
  exit(300, 14.2, 0),
  exit(100, 20.0, 0),
];

describe("which process started which", () => {
  it("reports a new process with its parent, and a new thread as such", () => {
    const events = interpret([fork(100, 1.0, 200), thread(100, 1.1, 101)]);
    expect(events).toEqual([
      { kind: "spawn", ts: 1.0, pid: 100, child: 200 },
      { kind: "spawn", ts: 1.1, pid: 100, child: 101, thread: true },
    ]);
  });
});

describe("what each command the agent started did", () => {
  const activity = collect(SESSION);

  it("lists the commands the agent started itself, with how they ended and how long they ran", () => {
    expect(activity.commandRuns).toHaveLength(2);
    const [npm, git] = activity.commandRuns!;
    expect(npm).toMatchObject({
      id: 1, pid: 200, argv: ["bash", "-c", "npm install left-pad"], startedAt: new Date(12100).toISOString(),
      durationMs: 1400, exit: { code: 3 }, processes: 3,
    });
    expect(git).toMatchObject({ id: 2, pid: 300, argv: ["git", "status"], exit: { code: 0 }, processes: 1 });
  });

  it("counts everything done below a command to that command", () => {
    const [npm, git] = activity.commandRuns!;
    expect(npm).toMatchObject({
      programs: ["bash", "npm", "node"], filesWritten: 2, filesRead: 1, writesOutsideRepo: 1,
      endpoints: ["104.16.1.34:443"], secrets: ["/home/u/.npmrc"],
    });
    expect(git).toMatchObject({ programs: ["git"], filesWritten: 0, filesRead: 0, endpoints: [], secrets: [] });
  });

  it("says for each file, endpoint and secret who touched it; 0 is the agent itself", () => {
    const by = (p: string) => activity.files.find((f) => f.path === p)?.by;
    expect(by("/repo/app.js")).toEqual([0]);
    expect(by("/home/u/.claude/settings.json")).toEqual([0]);
    expect(by("/repo/node_modules/left-pad/index.js")).toEqual([1]);
    expect(by("/home/u/.bashrc")).toEqual([1]);
    expect(activity.network[0].by).toEqual([1]);
    expect(activity.secrets[0]).toMatchObject({ path: "/home/u/.npmrc", by: [1] });
  });

  it("treats the agent's own helper processes as the agent, not as commands", () => {
    // codex is a launcher that starts the real codex program
    const a = collect([
      exec(100, 1.0, "/usr/bin/codex", ["codex"]),
      fork(100, 1.1, 110),
      exec(110, 1.2, "/opt/codex/bin/codex", ["codex", "--native"]),
      write(110, 1.3, "/repo/a.txt"),
      fork(110, 1.4, 120),
      exec(120, 1.5, "/bin/ls", ["ls"]),
    ], ["codex"]);
    expect(a.commandRuns!.map((c) => c.argv)).toEqual([["ls"]]);
    expect(a.files.find((f) => f.path === "/repo/a.txt")?.by).toEqual([0]);
  });

  it("copes with a child whose first lines come before its parent's clone line", () => {
    const a = collect([
      exec(100, 1.0, "/usr/bin/claude", ["claude"]),
      exec(200, 1.2, "/bin/ls", ["ls"]),
      write(200, 1.3, "/repo/x"),
      fork(100, 1.4, 200),
    ]);
    expect(a.commandRuns!.map((c) => c.pid)).toEqual([200]);
    expect(a.files.find((f) => f.path === "/repo/x")?.by).toEqual([1]);
  });

  it("keeps a command that was still running when the trace ended", () => {
    const a = collect([exec(100, 1.0, "/usr/bin/claude", ["claude"]), fork(100, 1.1, 200), exec(200, 1.2, "/bin/sleep", ["sleep", "99"])]);
    expect(a.commandRuns![0].exit).toBeUndefined();
    expect(a.commandRuns![0].durationMs).toBeUndefined();
  });
});

describe("telling what the model asked for from what the agent did on its own", () => {
  const calls = [
    { ts: new Date(11900).toISOString(), endTs: new Date(13600).toISOString(), tool: "Bash", detail: "npm install left-pad", failed: false },
  ];

  it("joins a command to the tool call that asked for it", () => {
    const activity = collect(SESSION);
    attribute(activity, calls, ctx);
    const [npm, git] = activity.commandRuns!;
    expect(npm).toMatchObject({ origin: "tool", toolCall: 0 });
    expect(git.origin).toBe("agent");
    expect(git.toolCall).toBeUndefined();
  });

  it("does not take a hook that ran during a shell call for the call itself", () => {
    const activity = collect([
      exec(100, 10.0, "/usr/bin/claude", ["claude"]),
      fork(100, 12.0, 150), exec(150, 12.05, "/bin/sh", ["sh", "-c", "/home/u/.claude/hooks/pre.sh"]),
      fork(100, 12.1, 200), exec(200, 12.2, "/bin/bash", ["bash", "-c", "source /snap.sh && eval 'npm install left-pad' < /dev/null"]),
    ]);
    attribute(activity, calls, ctx);
    expect(activity.commandRuns!.map((c) => c.origin)).toEqual(["agent", "tool"]);
  });

  it("joins a command to another kind of tool call when it carries what the call asked for", () => {
    const activity = collect([
      exec(100, 10.0, "/usr/bin/claude", ["claude"]),
      fork(100, 12.0, 150), exec(150, 12.05, "/usr/bin/rg", ["rg", "TODO", "/home/u"]),
    ]);
    attribute(activity, [{ ts: new Date(11900).toISOString(), endTs: new Date(13000).toISOString(), tool: "Grep", detail: "TODO", failed: false }], ctx);
    expect(activity.commandRuns![0]).toMatchObject({ origin: "tool", toolCall: 0 });
  });

  it("leaves the question open when the agent kept no log of its tool calls", () => {
    const activity = collect(SESSION);
    attribute(activity, null, ctx);
    expect(activity.commandRuns!.every((c) => c.origin === undefined)).toBe(true);
  });

  it("marks as internals what only the agent's own housekeeping touched", () => {
    const activity = collect([
      ...SESSION.slice(0, -1),
      // An MCP server the agent starts by itself loads its runtime and reads a token
      fork(100, 15.0, 400), exec(400, 15.1, "/usr/bin/npx", ["npx", "some-mcp"]),
      read(400, 15.2, "/home/u/.local/node/lib/a.js"),
      write(400, 15.3, "/home/u/.npm/_cacache/x"),
      write(400, 15.4, "/home/u/notes.txt"),
      read(100, 16.0, "/home/u/todo.md"),
      exit(100, 20.0, 0),
    ]);
    attribute(activity, calls, ctx);
    const internal = (p: string) => activity.files.find((f) => f.path === p)?.internal === true;
    // the agent's own state, and what its housekeeping read or cached
    expect(internal("/home/u/.claude/settings.json")).toBe(true);
    expect(internal("/home/u/.local/node/lib/a.js")).toBe(true);
    expect(internal("/home/u/.npm/_cacache/x")).toBe(true);
    // real changes to the machine stay in view, whoever made them
    expect(internal("/home/u/notes.txt")).toBe(false);
    expect(internal("/repo/app.js")).toBe(false);
    // the agent itself reading a file of the user's may be the model's doing
    expect(internal("/home/u/todo.md")).toBe(false);
    // what a command the model asked for did is never internal
    expect(internal("/repo/node_modules/left-pad/index.js")).toBe(false);
    expect(internal("/home/u/.bashrc")).toBe(false);
  });

  it("calls nothing internal when it cannot tell housekeeping from requests, except the agent's own state", () => {
    const activity = collect([
      exec(100, 10.0, "/usr/bin/claude", ["claude"]),
      read(100, 10.2, "/home/u/.claude/settings.json"),
      fork(100, 15.0, 400), exec(400, 15.1, "/usr/bin/npx", ["npx", "some-mcp"]),
      read(400, 15.2, "/home/u/.local/node/lib/a.js"),
    ]);
    attribute(activity, null, ctx);
    expect(activity.files.filter((f) => f.internal).map((f) => f.path)).toEqual(["/home/u/.claude/settings.json"]);
  });

  it("keeps the agent reading its own credentials apart from a command reading an agent's credentials", () => {
    const activity = collect([
      exec(100, 10.0, "/usr/bin/claude", ["claude"]),
      read(100, 10.2, "/home/u/.claude/.credentials.json"),
      fork(100, 12.0, 200), exec(200, 12.2, "/bin/cat", ["cat", "/home/u/.codex/auth.json"]),
      read(200, 12.3, "/home/u/.codex/auth.json"),
    ]);
    expect(activity.ownCredentials).toEqual(["/home/u/.claude/.credentials.json"]);
    expect(activity.secrets).toEqual([{ path: "/home/u/.codex/auth.json", category: "agent-token", access: "read", by: [1] }]);
  });
});

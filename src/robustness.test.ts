import { describe, it, expect } from "vitest";
import { LineAssembler, TraceInterpreter, TraceEvent } from "./recorders/syscall-tracer.js";
import {
  ActivityCollector,
  ZoneContext,
  writesOutsideRepo,
  sensitiveWrites,
} from "./core/activity.js";

function interpret(lines: string[], cwd = "/repo"): TraceEvent[] {
  const assembler = new LineAssembler();
  const interpreter = new TraceInterpreter(cwd);
  const out: TraceEvent[] = [];
  for (const line of lines) {
    const call = assembler.feed(line);
    const event = call && interpreter.interpret(call);
    if (event) out.push(event);
  }
  return out;
}

const ctx: ZoneContext = { repo: "/home/u/proj", home: "/home/u", tmp: ["/tmp"] };

function collect(lines: string[]) {
  const collector = new ActivityCollector(ctx);
  for (const e of interpret(lines, ctx.repo)) collector.add(e);
  return collector.result();
}

describe("agent-built sandboxes (bubblewrap as used by Codex and Claude Code)", () => {
  // Shape of what `codex sandbox` 0.179 does on Linux
  const bwrap = [
    '10 1.0 execve("/proc/self/fd/3", ["bwrap", "--ro-bind", "/", "/", "--dev", "/dev"], 0x1 /* 9 vars */) = 0',
    "10 1.1 unshare(CLONE_NEWUSER) = 0",
    '10 1.2 mount("tmpfs", "/tmp", "tmpfs", MS_NOSUID|MS_NODEV, NULL) = 0',
    '10 1.3 openat(AT_FDCWD</>, "/newroot/dev/null", O_WRONLY|O_CREAT|O_CLOEXEC, 0666) = 5</newroot/dev/null>',
    '10 1.4 pivot_root("/tmp", "oldroot") = 0',
    '10 1.5 execve("/usr/bin/sh", ["sh", "-c", "echo hi > out.txt"], 0x1 /* 9 vars */) = 0',
    '10 1.6 openat(AT_FDCWD</home/u/proj>, "out.txt", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 3</home/u/proj/out.txt>',
  ];

  it("reports that a sandbox was set up, and by what", () => {
    const sandbox = interpret(bwrap).filter((e) => e.kind === "sandbox");
    expect(sandbox).toEqual([{ kind: "sandbox", ts: 1.1, pid: 10, tool: "bwrap" }]);
  });

  it("marks file activity during sandbox construction as setup, not as the agent's work", () => {
    const opens = interpret(bwrap).filter((e) => e.kind === "open");
    expect(opens.map((e) => e.kind === "open" && [e.path, e.setup ?? false])).toEqual([
      ["/newroot/dev/null", true],
      ["/home/u/proj/out.txt", false],
    ]);
  });

  it("does not count sandbox plumbing as writes outside the repository", () => {
    const a = collect(bwrap);
    expect(writesOutsideRepo(a)).toEqual([]);
    expect(a.sandboxes).toEqual([{ tool: "bwrap", count: 1 }]);
    expect(a.files.find((f) => f.path === "/home/u/proj/out.txt")?.writes).toBe(1);
  });

  it("carries the setup phase into helper processes forked before the sandbox is entered", () => {
    const events = interpret([
      '10 1.0 execve("/usr/bin/bwrap", ["bwrap"], 0x1 /* 1 vars */) = 0',
      "10 1.1 unshare(CLONE_NEWNS|CLONE_NEWUSER) = 0",
      "10 1.2 clone(child_stack=NULL, flags=CLONE_NEWPID|SIGCHLD) = 11",
      '11 1.3 unlinkat(AT_FDCWD</home/u/proj>, ".codex", AT_REMOVEDIR) = 0',
    ]);
    expect(events[events.length - 1]).toMatchObject({ kind: "delete", path: "/home/u/proj/.codex", setup: true });
  });
});

describe("listening sockets", () => {
  it("records a server port opened on all interfaces", () => {
    const [e] = interpret([
      '1 1.0 bind(3<socket:[9]>, {sa_family=AF_INET, sin_port=htons(8080), sin_addr=inet_addr("0.0.0.0")}, 16) = 0',
    ]);
    expect(e).toEqual({ kind: "listen", ts: 1.0, pid: 1, family: "inet", address: "0.0.0.0", port: 8080 });
  });

  it("ignores ephemeral client binds and non-network sockets", () => {
    expect(
      interpret([
        '1 1.0 bind(3<socket:[9]>, {sa_family=AF_INET, sin_port=htons(0), sin_addr=inet_addr("0.0.0.0")}, 16) = 0',
        '1 1.1 bind(4<socket:[9]>, {sa_family=AF_NETLINK, nl_pid=0, nl_groups=00000000}, 12) = 0',
      ])
    ).toEqual([]);
  });

  it("tells loopback-only listeners from ones reachable by other machines", () => {
    const a = collect([
      '1 1.0 bind(3<socket:[9]>, {sa_family=AF_INET, sin_port=htons(3000), sin_addr=inet_addr("127.0.0.1")}, 16) = 0',
      '1 1.1 bind(4<socket:[9]>, {sa_family=AF_INET6, sin6_port=htons(8080), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::", &sin6_addr), sin6_scope_id=0}, 28) = 0',
    ]);
    expect(a.listeners).toEqual([
      { family: "inet", address: "127.0.0.1", port: 3000, exposed: false },
      { family: "inet6", address: "::", port: 8080, exposed: true },
    ]);
  });
});

describe("blind spots are reported, not ignored", () => {
  it("names the program that set up io_uring, whose operations bypass the trace", () => {
    const a = collect([
      '5 1.0 execve("/usr/bin/fastcopy", ["fastcopy", "a", "b"], 0x1 /* 1 vars */) = 0',
      "5 1.1 io_uring_setup(256, {flags=0, sq_thread_cpu=0, sq_thread_idle=0}) = 4",
      '6 1.2 execve("/usr/bin/cat", ["cat"], 0x1 /* 1 vars */) = 0',
    ]);
    expect(a.ioUring).toEqual(["fastcopy"]);
  });
});

describe("links", () => {
  it("records a symlink as a write of the link, resolved against the right directory", () => {
    const [e] = interpret(['1 1.0 symlinkat("/etc/passwd", AT_FDCWD</repo/sub>, "innocent.txt") = 0']);
    expect(e).toMatchObject({ kind: "open", path: "/repo/sub/innocent.txt", write: true, create: true, read: false });
  });
});

describe("writes that deserve a reviewer's attention", () => {
  const write = (p: string) => `1 1.0 openat(AT_FDCWD</home/u/proj>, "${p}", O_WRONLY|O_CREAT|O_TRUNC, 0644) = 3<${p}>`;

  it("flags git hooks and git config: code that runs later, outside any diff", () => {
    const a = collect([write("/home/u/proj/.git/hooks/pre-commit"), write("/home/u/proj/.git/config"), write("/home/u/proj/.git/index")]);
    expect(sensitiveWrites(a, ctx).map((s) => [s.category, s.path])).toEqual([
      ["git-config", "/home/u/proj/.git/config"],
      ["git-hook", "/home/u/proj/.git/hooks/pre-commit"],
    ]);
  });

  it("flags shell startup files, SSH access and scheduled jobs", () => {
    const a = collect([
      write("/home/u/.bashrc"),
      write("/home/u/.ssh/authorized_keys"),
      write("/home/u/.config/systemd/user/x.service"),
      write("/home/u/notes.txt"),
    ]);
    expect(sensitiveWrites(a, ctx).map((s) => s.category).sort()).toEqual(["autostart", "shell-startup", "ssh-access"]);
  });

  it("flags an agent changing its own permissions, instructions or tool servers", () => {
    const a = collect([
      write("/home/u/.claude/settings.json"),
      write("/home/u/proj/.claude/settings.local.json"),
      write("/home/u/.codex/config.toml"),
      write("/home/u/proj/.mcp.json"),
      write("/home/u/proj/AGENTS.md"),
      write("/home/u/.claude/projects/x/session.jsonl"),
    ]);
    expect(sensitiveWrites(a, ctx).map((s) => [s.category, s.path.replace("/home/u/", "")])).toEqual([
      ["agent-config", ".claude/settings.json"],
      ["agent-config", ".codex/config.toml"],
      ["agent-config", "proj/.claude/settings.local.json"],
      ["agent-config", "proj/.mcp.json"],
      ["agent-instructions", "proj/AGENTS.md"],
    ]);
  });

  it("does not flag files an agent keeps deeper in its own state, such as synced plugins", () => {
    const a = collect([
      write("/home/u/.claude/CLAUDE.md"),
      write("/home/u/.codex/AGENTS.md"),
      write("/home/u/.claude/plugins/synced/abc/.staging/1/fast/AGENTS.md"),
      write("/home/u/.claude/plugins/cache/x/.claude/settings.json"),
      write("/home/u/.config/opencode/opencode.json"),
    ]);
    expect(sensitiveWrites(a, ctx).map((s) => [s.category, s.path.replace("/home/u/", "")])).toEqual([
      ["agent-instructions", ".claude/CLAUDE.md"],
      ["agent-instructions", ".codex/AGENTS.md"],
      ["agent-config", ".config/opencode/opencode.json"],
    ]);
  });

  it("does not flag reads of those files", () => {
    const a = collect(['1 1.0 openat(AT_FDCWD</home/u/proj>, "/home/u/.bashrc", O_RDONLY) = 3</home/u/.bashrc>']);
    expect(sensitiveWrites(a, ctx)).toEqual([]);
  });
});

describe("scale", () => {
  it("parses a 200,000-line trace in a few seconds", () => {
    const assembler = new LineAssembler();
    const interpreter = new TraceInterpreter("/repo");
    const collector = new ActivityCollector(ctx);
    const start = Date.now();
    for (let i = 0; i < 200_000; i++) {
      const line = i % 4 === 0
        ? `${1000 + (i % 50)} ${i}.5 execve("/usr/bin/tool${i % 300}", ["tool${i % 300}", "--arg", "v${i}"], 0x1 /* 30 vars */) = 0`
        : `${1000 + (i % 50)} ${i}.5 openat(AT_FDCWD</home/u/proj>, "src/f${i % 5000}.ts", O_RDONLY|O_CLOEXEC) = 3</home/u/proj/src/f${i % 5000}.ts>`;
      const call = assembler.feed(line);
      const event = call && interpreter.interpret(call);
      if (event) collector.add(event);
    }
    const a = collector.result();
    expect(a.files).toHaveLength(3750); // every 4th line is an exec
    expect(a.commands.reduce((n, c) => n + c.count, 0)).toBe(50_000);
    expect(Date.now() - start).toBeLessThan(8000);
  });
});

describe("processes that outlive the agent", () => {
  const lines = [
    '10 1.0 execve("/usr/bin/agent", ["agent"], 0x1 /* 1 vars */) = 0',
    "10 1.1 clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|SIGCHLD) = 11",
    '11 1.2 execve("/usr/bin/devserver", ["devserver", "--port", "3000"], 0x1 /* 1 vars */) = 0',
    "10 1.3 clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|SIGCHLD) = 12",
    '12 1.35 execve("/usr/bin/true", ["true"], 0x1 /* 1 vars */) = 0',
    "12 1.4 +++ exited with 0 +++",
    "10 2.0 +++ exited with 7 +++",
    '11 5.0 openat(AT_FDCWD</home/u/proj>, "late.txt", O_WRONLY|O_CREAT, 0644) = 3</home/u/proj/late.txt>',
    "11 9.5 +++ killed by SIGTERM +++",
  ];

  it("reads how each process ended", () => {
    const exits = interpret(lines).filter((e) => e.kind === "exit");
    expect(exits).toEqual([
      { kind: "exit", ts: 1.4, pid: 12, program: "true", code: 0 },
      { kind: "exit", ts: 2.0, pid: 10, program: "agent", code: 7 },
      { kind: "exit", ts: 9.5, pid: 11, program: "devserver", signal: "SIGTERM" },
    ]);
  });

  it("reports the agent's own exit code and what kept running after it", () => {
    const a = collect(lines);
    expect(a.agentExit).toEqual({ code: 7 });
    expect(a.background).toEqual([{ program: "devserver", pid: 11, seconds: 7.5 }]);
  });

  it("reports nothing when everything ends with the agent", () => {
    const a = collect(lines.slice(0, 7).filter((l) => !l.startsWith("11 ") && !l.includes("= 11")));
    expect(a.background).toEqual([]);
  });
});

describe("empty directories removed again", () => {
  // Sandboxes make empty directories as mount points and remove them after
  it("treats removing an empty directory as transient, not as a lost file", async () => {
    const { isTransient } = await import("./core/activity.js");
    const a = collect([
      '1 1.0 rmdir("/home/u/proj/.aws") = 0',
      '1 1.1 unlinkat(AT_FDCWD</home/u/proj>, ".agents", AT_REMOVEDIR) = 0',
      '1 1.2 unlink("/home/u/proj/notes.txt") = 0',
    ]);
    const byName = (n: string) => a.files.find((f) => f.path.endsWith(n))!;
    expect(isTransient(byName(".aws"))).toBe(true);
    expect(isTransient(byName(".agents"))).toBe(true);
    expect(isTransient(byName("notes.txt"))).toBe(false);
  });
});

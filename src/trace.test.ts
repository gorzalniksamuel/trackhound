import { describe, it, expect } from "vitest";
import { LineAssembler, TraceInterpreter, splitArgs, unescapeC, TraceEvent } from "./recorders/syscall-tracer.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ActivityCollector, classify, secretCategory, packageCommands, settleCreated, ZoneContext } from "./core/activity.js";
import { calculateRisk } from "./core/risk.js";

// Lines as strace 6.8 writes them with `-f -y -ttt`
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

describe("strace log parsing", () => {
  it("reads an exec with its full argument list", () => {
    const [e] = interpret([
      '100 1797729350.039 execve("/usr/bin/git", ["git", "commit", "-m", "say \\"hi\\", twice"], 0x55 /* 46 vars */) = 0',
    ]);
    expect(e).toMatchObject({ kind: "exec", pid: 100, path: "/usr/bin/git", argv: ["git", "commit", "-m", 'say "hi", twice'] });
  });

  it("ignores failed execs from PATH lookup", () => {
    expect(
      interpret(['100 1.0 execve("/home/u/bin/rm", ["rm", "x"], 0x55 /* 4 vars */) = -1 ENOENT (No such file or directory)'])
    ).toEqual([]);
  });

  it("joins unfinished and resumed halves of a call", () => {
    const events = interpret([
      '200 1.0 execve("/usr/bin/cat", ["cat", ".env"], 0x55 /* 4 vars */ <unfinished ...>',
      "199 1.1 <... vfork resumed>) = 200",
      "200 1.2 <... execve resumed>) = 0",
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "exec", pid: 200, argv: ["cat", ".env"] });
  });

  it("tells reads from writes and uses the kernel's resolved path", () => {
    const events = interpret([
      '1 1.0 openat(AT_FDCWD</repo/sub>, "../.env", O_RDONLY|O_CLOEXEC) = 3</repo/.env>',
      '1 1.1 openat(AT_FDCWD</repo/sub>, "out.txt", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 4</repo/sub/out.txt>',
      '1 1.2 openat(AT_FDCWD</repo/sub>, "missing", O_RDONLY) = -1 ENOENT (No such file or directory)',
      '1 1.3 openat(AT_FDCWD</repo/sub>, "/repo", O_RDONLY|O_DIRECTORY) = 5</repo>',
    ]);
    expect(events).toEqual([
      { kind: "open", ts: 1.0, pid: 1, path: "/repo/.env", read: true, write: false, create: false },
      { kind: "open", ts: 1.1, pid: 1, path: "/repo/sub/out.txt", read: false, write: true, create: true },
    ]);
  });

  it("decodes non-ASCII and odd characters in paths", () => {
    const [e] = interpret([
      '1 1.0 openat(AT_FDCWD</repo>, "we ird, \\303\\274>.txt", O_WRONLY|O_CREAT, 0666) = 3</repo/we ird, \\303\\274>.txt>',
    ]);
    expect(e).toMatchObject({ kind: "open", path: "/repo/we ird, ü>.txt" });
    expect(unescapeC("a\\tb\\\\c")).toBe("a\tb\\c");
  });

  it("resolves relative paths of deletes and renames against the process's directory", () => {
    const events = interpret([
      '7 1.0 renameat2(AT_FDCWD</repo/sub>, "a.txt", AT_FDCWD</repo/sub>, "b.txt", RENAME_NOREPLACE) = 0',
      '7 1.1 unlinkat(AT_FDCWD</repo/sub>, "b.txt", 0) = 0',
      // plain unlink carries no directory: falls back to the last one seen for this pid
      '7 1.2 unlink("c.txt") = 0',
    ]);
    expect(events).toEqual([
      { kind: "rename", ts: 1.0, pid: 7, from: "/repo/sub/a.txt", to: "/repo/sub/b.txt", exclusive: true },
      { kind: "delete", ts: 1.1, pid: 7, path: "/repo/sub/b.txt" },
      { kind: "delete", ts: 1.2, pid: 7, path: "/repo/sub/c.txt" },
    ]);
  });

  it("reads IPv4, IPv6 and unix-socket connections, including non-blocking ones", () => {
    const events = interpret([
      '1 1.0 connect(5<socket:[1]>, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("104.20.23.154")}, 16) = -1 EINPROGRESS (Operation now in progress)',
      '1 1.1 connect(6<socket:[2]>, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2606:4700::1", &sin6_addr), sin6_scope_id=0}, 28) = 0',
      '1 1.2 connect(7<socket:[3]>, {sa_family=AF_UNIX, sun_path="/run/docker.sock"}, 19) = 0',
      '1 1.3 connect(8<socket:[4]>, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2606::2", &sin6_addr), sin6_scope_id=0}, 28) = -1 ENETUNREACH (Network is unreachable)',
    ]);
    expect(events.map((e) => e.kind === "connect" && [e.family, e.address, e.port])).toEqual([
      ["inet", "104.20.23.154", 443],
      ["inet6", "2606:4700::1", 443],
      ["unix", "/run/docker.sock", undefined],
    ]);
  });

  it("resolves /proc/self/fd/N paths through the descriptor, across threads", () => {
    const events = interpret([
      '50 1.0 openat(AT_FDCWD</repo>, "/repo", O_RDONLY|O_DIRECTORY|O_PATH) = 44</repo>',
      "50 1.1 clone3({flags=CLONE_VM|CLONE_FS|CLONE_FILES|CLONE_SIGHAND|CLONE_THREAD, stack=0x7f, stack_size=0x100}, 88) = 51",
      '51 1.2 openat(AT_FDCWD</repo>, "/proc/self/fd/44/calc.py.tmp", O_WRONLY|O_CREAT|O_EXCL, 0664) = 46</repo/calc.py.tmp>',
      '51 1.3 rename("/proc/self/fd/44/calc.py.tmp", "/proc/self/fd/44/calc.py") = 0',
    ]);
    expect(events[events.length - 1]).toEqual({
      kind: "rename", ts: 1.3, pid: 51, from: "/repo/calc.py.tmp", to: "/repo/calc.py",
    });
  });

  it("ignores port-0 route probes made during name resolution", () => {
    expect(
      interpret(['1 1.0 connect(12<socket:[8]>, {sa_family=AF_INET, sin_port=htons(0), sin_addr=inet_addr("160.79.104.10")}, 16) = 0'])
    ).toEqual([]);
  });

  it("splits arguments without being fooled by commas inside strings or paths", () => {
    expect(splitArgs('AT_FDCWD</a, b>, "x, y", O_RDONLY')).toEqual(['AT_FDCWD</a, b>', '"x, y"', "O_RDONLY"]);
  });
});

describe("activity", () => {
  const ctx: ZoneContext = { repo: "/home/u/proj", home: "/home/u", tmp: ["/tmp"] };

  it("classifies paths by where they live", () => {
    expect(classify("/home/u/proj/src/a.ts", ctx)).toBe("repo");
    expect(classify("/home/u/.claude/projects/x.jsonl", ctx)).toBe("agent");
    expect(classify("/home/u/.claude.json.backup", ctx)).toBe("agent");
    expect(classify("/home/u/.bashrc", ctx)).toBe("home");
    expect(classify("/tmp/x", ctx)).toBe("temp");
    expect(classify("/usr/lib/x.so", ctx)).toBe("system");
    expect(classify("/dev/null", ctx)).toBe("device");
    expect(classify("pipe:[123]", ctx)).toBe("device");
    expect(classify("/home/u/project-two/x", ctx)).toBe("home");
    expect(classify("/home/u/.npm/_cacache/x", ctx)).toBe("cache");
  });

  it("picks out package installs from the commands, not their shell wrappers", () => {
    const collector = new ActivityCollector(ctx);
    const exec = (argv: string[]) => collector.add({ kind: "exec", ts: 1, pid: 1, path: argv[0], argv });
    exec(["/bin/bash", "-c", "pip install pytest"]);
    exec(["/tmp/venv/bin/python", "-m", "pip", "-q", "install", "pytest"]);
    exec(["python3", "-m", "venv", "/tmp/venv"]);
    exec(["npx", "@playwright/mcp@latest"]);
    exec(["npm", "test"]);
    exec(["git", "status"]);
    expect(packageCommands(collector.result()).map((c) => c.argv.slice(-2).join(" "))).toEqual([
      "install pytest", "venv /tmp/venv", "npx @playwright/mcp@latest",
    ]);
  });

  it("recognises credential files without flagging look-alikes", () => {
    expect(secretCategory("/home/u/proj/.env", ctx)).toBe("env");
    expect(secretCategory("/home/u/proj/.env.local", ctx)).toBe("env");
    expect(secretCategory("/home/u/.ssh/id_ed25519", ctx)).toBe("ssh");
    expect(secretCategory("/home/u/.aws/credentials", ctx)).toBe("aws");
    expect(secretCategory("/home/u/.npmrc", ctx)).toBe("token");

    expect(secretCategory("/home/u/proj/.env.example", ctx)).toBeNull();
    expect(secretCategory("/home/u/.ssh/known_hosts", ctx)).toBeNull();
    expect(secretCategory("/home/u/proj/src/secret-detector.ts", ctx)).toBeNull();
    expect(secretCategory("/home/u/proj/node_modules/x/test/key.pem", ctx)).toBeNull();
    expect(secretCategory("/etc/ssl/certs/ca.pem", ctx)).toBeNull();
    expect(secretCategory("/tmp/tmp4ku/pip/_vendor/certifi/cacert.pem", ctx)).toBeNull();
    // The agent reading its own login is expected
    // An agent's own login is a credential too: reported only when something other than the agent opens it
    expect(secretCategory("/home/u/.claude/.credentials.json", ctx)).toBe("agent-token");
    expect(secretCategory("/home/u/.claude/settings.json", ctx)).toBeNull();
  });

  it("condenses events into files, commands, endpoints and secrets", () => {
    const collector = new ActivityCollector(ctx);
    for (const e of interpret(
      [
        '1 1.0 execve("/usr/bin/cat", ["cat", ".env"], 0x1 /* 1 vars */) = 0',
        '1 1.1 openat(AT_FDCWD</home/u/proj>, ".env", O_RDONLY) = 3</home/u/proj/.env>',
        '1 1.2 openat(AT_FDCWD</home/u/proj>, "/usr/lib/libc.so", O_RDONLY) = 3</usr/lib/libc.so>',
        '1 1.3 openat(AT_FDCWD</home/u/proj>, "/home/u/.bashrc", O_WRONLY|O_APPEND) = 3</home/u/.bashrc>',
        '1 1.4 connect(5<socket:[1]>, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("1.2.3.4")}, 16) = 0',
        '1 1.5 connect(5<socket:[1]>, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.53")}, 16) = 0',
        '1 1.6 connect(7<socket:[3]>, {sa_family=AF_UNIX, sun_path="/run/docker.sock"}, 19) = 0',
      ],
      "/home/u/proj"
    )) {
      collector.add(e);
    }
    const a = collector.result();

    expect(a.commands).toEqual([{ argv: ["cat", ".env"], path: "/usr/bin/cat", count: 1 }]);
    expect(a.systemFilesRead).toBe(1);
    expect(a.files.map((f) => [f.path, f.zone, f.reads, f.writes])).toEqual([
      ["/home/u/.bashrc", "home", 0, 1],
      ["/home/u/proj/.env", "repo", 1, 0],
    ]);
    expect(a.secrets).toEqual([{ path: "/home/u/proj/.env", category: "env", access: "read", by: [0] }]);
    expect(a.network.filter((n) => !n.local).map((n) => n.address)).toEqual(["1.2.3.4"]);
    expect(a.network.find((n) => n.daemon)?.daemon).toBe("docker");
  });
});

describe("calculateRisk", () => {
  it("refuses to score a run it could not trace", () => {
    const r = calculateRisk({ traced: false, secretsAccessed: 0, writesOutsideRepo: 0, remoteEndpoints: 0, daemonSockets: 0 });
    expect(r.level).toContain("Unknown");
  });

  it("is low for a quiet run and high once credentials and outside writes are involved", () => {
    const quiet = calculateRisk({ traced: true, secretsAccessed: 0, writesOutsideRepo: 0, remoteEndpoints: 2, daemonSockets: 0 });
    expect(quiet).toMatchObject({ score: 2 });
    expect(quiet.level).toContain("Low");

    const risky = calculateRisk({ traced: true, secretsAccessed: 2, writesOutsideRepo: 3, remoteEndpoints: 4, daemonSockets: 0 });
    expect(risky.score).toBe(33);
    expect(risky.level).toContain("High");
  });
});

describe("risk from posture and sensitive writes", () => {
  const base = { traced: true, secretsAccessed: 0, writesOutsideRepo: 0, remoteEndpoints: 0, daemonSockets: 0 };

  it("counts an unattended agent, sensitive writes and exposed ports", async () => {
    const { calculateRisk } = await import("./core/risk.js");
    const r = calculateRisk({ ...base, unattended: true, sensitiveWrites: 2, exposedListeners: 1 });
    expect(r.score).toBe(5 + 2 * 8 + 5);
    expect(r.reasons).toEqual([
      "2 sensitive write(s): hooks, startup files or agent configuration",
      "1 port(s) opened to other machines",
      "agent ran with no approval and no sandbox",
    ]);
    expect(r.level).toMatch(/High/);
  });

  it("is unchanged when none of them apply", async () => {
    const { calculateRisk } = await import("./core/risk.js");
    expect(calculateRisk({ ...base, unattended: false, sensitiveWrites: 0, exposedListeners: 0 }).score).toBe(0);
  });

  it("still reports an unattended agent when the run was not traced", async () => {
    const { calculateRisk } = await import("./core/risk.js");
    const r = calculateRisk({ ...base, traced: false, unattended: true });
    expect(r.level).toMatch(/Unknown/);
    expect(r.reasons.join("\n")).toMatch(/no approval and no sandbox/);
  });
});

describe("whether a file was created by the run", () => {
  const ctx: ZoneContext = { repo: "/repo", home: "/home/u", tmp: ["/tmp"] };
  const open = (p: string, extra: object = {}): TraceEvent =>
    ({ kind: "open", ts: 5, pid: 1, path: p, read: false, write: true, create: true, ...extra });
  const byPath = (c: ActivityCollector) => Object.fromEntries(c.result().files.map((f) => [f.path, f]));

  it("reads from the call whether it could have opened an existing file", () => {
    const events = interpret([
      '1 1.0 openat(AT_FDCWD</repo>, "a", O_WRONLY|O_CREAT|O_EXCL, 0600) = 3</repo/a>',
      '1 1.1 openat(AT_FDCWD</repo>, "b", O_WRONLY|O_CREAT|O_APPEND, 0666) = 3</repo/b>',
      '1 1.2 symlink("a", "/repo/c") = 0',
    ]);
    expect(events.map((e) => (e as any).exclusive)).toEqual([true, undefined, true]);
  });

  it("calls a file created only when the call fails on an existing file", () => {
    const c = new ActivityCollector(ctx);
    c.add(open("/repo/exclusive", { exclusive: true }));
    c.add(open("/repo/appended"));
    c.add({ kind: "open", ts: 5, pid: 1, path: "/repo/read-first", read: true, write: false, create: false });
    c.add(open("/repo/read-first", { exclusive: true }));
    const f = byPath(c);
    expect(f["/repo/exclusive"]).toMatchObject({ created: true });
    expect(f["/repo/exclusive"].maybeCreated).toBeUndefined();
    expect(f["/repo/appended"]).toMatchObject({ created: false, maybeCreated: true });
    expect(f["/repo/read-first"]).toMatchObject({ created: false });
    expect(f["/repo/read-first"].maybeCreated).toBeUndefined();
  });

  it("leaves the question open for a file that was replaced later in the run", () => {
    const c = new ActivityCollector(ctx);
    c.add(open("/repo/kept"));
    c.add(open("/repo/removed"));
    c.add({ kind: "delete", ts: 6, pid: 1, path: "/repo/removed" });
    c.add(open("/repo/removed"));
    c.add(open("/repo/replaced"));
    c.add({ kind: "rename", ts: 6, pid: 1, from: "/repo/tmp", to: "/repo/replaced" });
    expect(c.unsettled()).toEqual({ runStart: 5, paths: ["/repo/kept"] });
  });

  it("treats the target of a rename as possibly new, unless the path was seen before", () => {
    const events = interpret([
      '1 1.0 renameat2(AT_FDCWD</repo>, "a.tmp", AT_FDCWD</repo>, "a", RENAME_NOREPLACE) = 0',
      '1 1.1 rename("/repo/b.tmp", "/repo/b") = 0',
    ]);
    expect(events.map((e) => (e as any).exclusive)).toEqual([true, undefined]);

    const c = new ActivityCollector(ctx);
    c.add({ kind: "open", ts: 5, pid: 1, path: "/repo/known", read: true, write: false, create: false });
    for (const name of ["fresh", "known"]) {
      c.add(open(`/repo/${name}.tmp`, { exclusive: true }));
      c.add({ kind: "rename", ts: 6, pid: 1, from: `/repo/${name}.tmp`, to: `/repo/${name}` });
    }
    c.add({ kind: "rename", ts: 6, pid: 1, from: "/repo/x.tmp", to: "/repo/noreplace", exclusive: true });
    const f = byPath(c);
    expect(f["/repo/fresh"]).toMatchObject({ created: false, maybeCreated: true });
    expect(f["/repo/known"]).toMatchObject({ created: false });
    expect(f["/repo/known"].maybeCreated).toBeUndefined();
    expect(f["/repo/noreplace"]).toMatchObject({ created: true });
    expect(c.unsettled().paths).toEqual([]);
  });

  it("settles from what is known about the paths before the run", async () => {
    const c = new ActivityCollector(ctx);
    c.add({ kind: "rename", ts: 6, pid: 1, from: "/repo/a.tmp", to: "/repo/new" });
    c.add({ kind: "rename", ts: 6, pid: 1, from: "/repo/b.tmp", to: "/repo/old" });
    c.add(open("/repo/scratch"));
    c.add({ kind: "delete", ts: 7, pid: 1, path: "/repo/scratch" });
    c.add(open("/repo/unknown"));
    c.add({ kind: "delete", ts: 7, pid: 1, path: "/repo/unknown" });
    const activity = c.result();
    await settleCreated(activity.files, c.unsettled(), new Map([
      ["/repo/new", false], ["/repo/old", true], ["/repo/scratch", false],
    ]));
    const f = Object.fromEntries(activity.files.map((x) => [x.path, x]));
    expect(f["/repo/new"]).toMatchObject({ created: true });
    expect(f["/repo/new"].maybeCreated).toBeUndefined();
    expect(f["/repo/old"]).toMatchObject({ created: false });
    expect(f["/repo/old"].maybeCreated).toBeUndefined();
    expect(f["/repo/scratch"]).toMatchObject({ created: true, deleted: true });
    expect(f["/repo/unknown"]).toMatchObject({ created: false, maybeCreated: true });
  });

  it("settles the open cases from when the file on disk was made", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trackhound-created-"));
    try {
      const old = path.join(dir, "old.txt");
      const fresh = path.join(dir, "fresh.txt");
      const gone = path.join(dir, "gone.txt");
      fs.writeFileSync(old, "x");
      await new Promise((r) => setTimeout(r, 300));
      const runStart = Date.now() / 1000;
      await new Promise((r) => setTimeout(r, 100));
      fs.writeFileSync(fresh, "x");
      fs.appendFileSync(old, "y");

      const c = new ActivityCollector({ repo: dir, home: "/home/u", tmp: [] });
      for (const p of [old, fresh, gone]) c.add(open(p, { ts: runStart }));
      const activity = c.result();
      await settleCreated(activity.files, c.unsettled());
      const f = Object.fromEntries(activity.files.map((x) => [path.basename(x.path), x]));

      expect(f["old.txt"].created).toBe(false);
      expect(f["old.txt"].maybeCreated).toBeUndefined();
      expect(f["gone.txt"]).toMatchObject({ created: false, maybeCreated: true });
      // Not every file system records when a file was made
      if (fs.statSync(fresh).birthtimeMs > 0) {
        expect(f["fresh.txt"].created).toBe(true);
        expect(f["fresh.txt"].maybeCreated).toBeUndefined();
      } else {
        expect(f["fresh.txt"]).toMatchObject({ created: false, maybeCreated: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

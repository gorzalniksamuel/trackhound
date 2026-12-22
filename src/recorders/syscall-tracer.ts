/**
 * Syscall tracer
 *
 * Records what the agent's whole process tree does by asking the kernel,
 * via strace: every program started, every file opened, deleted or renamed,
 * and every connection made. Nothing is inferred from the agent's output.
 */

import { spawnSync } from "child_process";
import { createReadStream } from "fs";
import * as path from "path";
import { createInterface } from "readline";

/** `?` makes strace skip names that do not exist on this architecture. */
export const TRACED_SYSCALLS = [
  "execve", "execveat",
  "open", "openat", "openat2", "creat", "truncate",
  "unlink", "unlinkat", "rmdir",
  "rename", "renameat", "renameat2",
  "connect", "bind",
  "symlink", "symlinkat", "link", "linkat",
  // Sandbox construction (namespaces, new root) and tracing blind spots
  "unshare", "mount", "pivot_root", "chroot", "io_uring_setup",
  // Process creation: needed to know which threads share file descriptors,
  // so `/proc/self/fd/N/...` paths can be resolved to real files.
  "clone", "clone3", "fork", "vfork",
];

export interface TracerInfo {
  bin: string;
  version: string;
  seccompBpf: boolean;
  /** strace can take its tracees down with it when it is killed */
  killOnExit: boolean;
}

/**
 * Find a strace that can actually trace here. ptrace may be forbidden
 * (containers, hardened kernels), so this runs a real probe.
 */
export function detectTracer(): TracerInfo | null {
  if (process.platform !== "linux") return null;

  const version = spawnSync("strace", ["-V"], { encoding: "utf-8" });
  if (version.status !== 0) return null;
  const versionText = version.stdout.split("\n")[0].replace(/^strace -- version /, "strace ");

  for (const seccompBpf of [true, false]) {
    const probe = spawnSync(
      "strace",
      ["-f", "-qq", ...(seccompBpf ? ["--seccomp-bpf"] : []), "-e", "trace=execve", "-o", "/dev/null", "true"],
      { stdio: "ignore" }
    );
    if (probe.status === 0) {
      const killOnExit = spawnSync(
        "strace", ["--kill-on-exit", "-qq", "-e", "trace=execve", "-o", "/dev/null", "true"],
        { stdio: "ignore", timeout: 5000 }
      ).status === 0;
      return { bin: "strace", version: versionText, seccompBpf, killOnExit };
    }
  }
  return null;
}

/** The command line that runs `argv` under the tracer, logging to `logPath`. */
export function tracedArgv(tracer: TracerInfo, logPath: string, argv: string[]): string[] {
  return [
    tracer.bin,
    "-f",            // follow every child process and thread
    "--quiet=attach,personality", // keep the "+++ exited" lines: they say when the agent itself ended
    "-y",            // print the path behind file descriptors
    "-ttt",          // absolute timestamps
    "-s", "4096",    // do not truncate arguments
    // Only stop the process on the syscalls we trace; everything else runs
    // at full speed.
    ...(tracer.seccompBpf ? ["--seccomp-bpf"] : []),
    ...(tracer.killOnExit ? ["--kill-on-exit"] : []),
    "-e", "signal=none",
    "-e", `trace=${TRACED_SYSCALLS.map((s) => `?${s}`).join(",")}`,
    "-o", logPath,
    "--",
    ...argv,
  ];
}

/**
 * The command line that attaches the tracer to processes that are already
 * running. The kernel-side filter (seccomp) can only be set up for a process
 * the tracer starts, so an attached process is stopped at every system call
 * and runs slower than one started through Trackhound. When the tracer ends
 * it lets go of the processes; it never stops them.
 */
export function attachArgv(tracer: TracerInfo, logPath: string, pids: number[]): string[] {
  return [
    tracer.bin,
    "-f",
    "--quiet=attach,personality",
    "-y",
    "-ttt",
    "-s", "4096",
    "-e", "signal=none",
    "-e", `trace=${TRACED_SYSCALLS.map((s) => `?${s}`).join(",")}`,
    "-o", logPath,
    ...pids.flatMap((pid) => ["-p", String(pid)]),
  ];
}

// ============================================================================
// Log parsing
// ============================================================================

export interface RawSyscall {
  pid: number;
  ts: number;
  name: string;
  args: string;
  ret: string;
}

/**
 * `setup: true` marks file activity of a process that is building a sandbox
 * (new namespaces / root) and has not yet started the sandboxed program.
 */
export type TraceEvent =
  | { kind: "exec"; ts: number; pid: number; path: string; argv: string[] }
  | {
      kind: "open"; ts: number; pid: number; path: string; read: boolean; write: boolean;
      /** The call makes the file if it is missing */
      create: boolean;
      /** The call fails on an existing file: it succeeded, so it made the file */
      exclusive?: true;
      setup?: true;
    }
  | { kind: "delete"; ts: number; pid: number; path: string; setup?: true; dir?: true }
  /** `exclusive`: the call fails when `to` exists, so it replaced nothing */
  | { kind: "rename"; ts: number; pid: number; from: string; to: string; exclusive?: true; setup?: true }
  /** A process started building a sandbox; `tool` is the program doing it */
  | { kind: "sandbox"; ts: number; pid: number; tool: string }
  /** A socket was bound to a port: something can connect to this machine */
  | { kind: "listen"; ts: number; pid: number; family: "inet" | "inet6"; address: string; port: number }
  /** io_uring was set up: this program's later I/O may bypass the trace */
  | { kind: "io_uring"; ts: number; pid: number; program: string }
  /** `pid` started the process or thread `child` */
  | { kind: "spawn"; ts: number; pid: number; child: number; thread?: true }
  /** A process (not a thread) ended */
  | { kind: "exit"; ts: number; pid: number; program: string; code?: number; signal?: string }
  | {
      kind: "connect";
      ts: number;
      pid: number;
      family: "inet" | "inet6" | "unix";
      address: string;
      port?: number;
    };

/**
 * Turns log lines into complete syscalls. With several processes running,
 * strace splits a call into `... <unfinished ...>` and `<... name resumed>`
 * lines; this joins them back together.
 */
export class LineAssembler {
  private pending = new Map<number, string>();

  feed(line: string): RawSyscall | null {
    const head = /^(\d+)\s+(\d+\.\d+)\s+(.*)$/.exec(line);
    if (!head) return null;

    const pid = Number(head[1]);
    const ts = Number(head[2]);
    let text = head[3];

    // How a process ended: "+++ exited with 7 +++" / "+++ killed by SIGTERM +++"
    const ended = /^\+\+\+ (?:exited with (\d+)|killed by (\w+)).*\+\+\+$/.exec(text);
    if (ended) {
      this.pending.delete(pid);
      return { pid, ts, name: "+++", args: ended[1] ?? ended[2], ret: ended[1] ? "exited" : "killed" };
    }
    if (text.startsWith("+++") || text.startsWith("---")) return null;

    const resumed = /^<\.\.\. \S+ resumed>(.*)$/.exec(text);
    if (resumed) {
      const start = this.pending.get(pid);
      if (start === undefined) return null;
      this.pending.delete(pid);
      text = start + resumed[1];
    } else if (text.endsWith("<unfinished ...>")) {
      this.pending.set(pid, text.slice(0, -"<unfinished ...>".length).trimEnd());
      return null;
    }

    const open = text.indexOf("(");
    const close = text.lastIndexOf(") = ");
    if (open < 0 || close < open) return null;

    return {
      pid,
      ts,
      name: text.slice(0, open),
      args: text.slice(open + 1, close),
      ret: text.slice(close + 4).trim(),
    };
  }
}

/** Decode strace's C-style escapes (`\n`, `\"`, octal bytes) to a string. */
export function unescapeC(src: string): string {
  if (!src.includes("\\")) return src;

  const bytes: number[] = [];
  const simple: Record<string, number> = {
    n: 10, t: 9, r: 13, v: 11, f: 12, a: 7, b: 8, e: 27, "\\": 92, '"': 34, "'": 39,
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch !== "\\") {
      for (const b of Buffer.from(ch, "utf-8")) bytes.push(b);
      continue;
    }
    const next = src[++i];
    if (next === undefined) break;
    if (next >= "0" && next <= "7") {
      let digits = next;
      while (digits.length < 3 && src[i + 1] >= "0" && src[i + 1] <= "7") digits += src[++i];
      bytes.push(parseInt(digits, 8) & 0xff);
    } else if (next === "x") {
      const hex = src.slice(i + 1, i + 3);
      bytes.push(parseInt(hex, 16) & 0xff);
      i += 2;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString("utf-8");
}

/**
 * Split a syscall's argument list on top-level commas, keeping quoted
 * strings, `[...]` / `{...}` groups and `<path>` decorations intact.
 */
export function splitArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;

  while (i < args.length) {
    const ch = args[i];
    if (ch === '"') {
      i++;
      while (i < args.length && args[i] !== '"') i += args[i] === "\\" ? 2 : 1;
    } else if (ch === "<" && i > 0 && /[A-Z0-9]/.test(args[i - 1])) {
      // `AT_FDCWD</some/dir>` or `3</some/file>`: skip to the closing `>`
      // that ends the argument.
      let j = i + 1;
      while (j < args.length && !(args[j] === ">" && (j + 1 === args.length || args[j + 1] === ","))) j++;
      i = j;
    } else if (ch === "[" || ch === "{" || ch === "(") {
      depth++;
    } else if (ch === "]" || ch === "}" || ch === ")") {
      depth--;
    } else if (ch === "," && depth === 0) {
      out.push(args.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  const last = args.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** `"text"` or `"text"...` -> text; null when the argument is not a string. */
function stringArg(arg: string | undefined): string | null {
  if (!arg || arg[0] !== '"') return null;
  const end = arg.lastIndexOf('"');
  if (end <= 0) return null;
  return unescapeC(arg.slice(1, end));
}

/** `AT_FDCWD</dir>` or `5</dir>` -> /dir */
function decoratedPath(arg: string | undefined): string | null {
  if (!arg) return null;
  const m = /^[^<]*<(.*)>$/.exec(arg);
  if (!m) return null;
  return unescapeC(m[1]).replace(/ \(deleted\)$/, "");
}

function stringArray(arg: string | undefined): string[] {
  if (!arg || arg[0] !== "[") return [];
  return splitArgs(arg.slice(1, arg.lastIndexOf("]")))
    .map((a) => stringArg(a))
    .filter((a): a is string => a !== null);
}

/** Gives raw syscalls their meaning and resolves relative paths. */
export class TraceInterpreter {
  private cwdByPid = new Map<number, string>();
  /** thread id -> process (thread group) id; threads share one fd table */
  private processOf = new Map<number, number>();
  /** process id -> open file descriptors -> path */
  private fdTables = new Map<number, Map<number, string>>();
  /** last path seen for each fd number anywhere: fallback when the owning
   *  process is not known yet */
  private lastPathForFd = new Map<number, string>();
  /** process id -> name of the program it is running */
  private programOf = new Map<number, string>();
  /** processes currently building a sandbox */
  private inSetup = new Set<number>();

  constructor(private rootCwd: string) {}

  /** Public entry point: interprets one call and tags sandbox-setup activity. */
  interpret(call: RawSyscall): TraceEvent | null {
    const event = this.interpretCall(call);
    if (
      event &&
      (event.kind === "open" || event.kind === "delete" || event.kind === "rename") &&
      this.inSetup.has(this.processOf.get(call.pid) ?? call.pid)
    ) {
      event.setup = true;
    }
    return event;
  }

  private interpretCall(call: RawSyscall): TraceEvent | null {
    const a = splitArgs(call.args);
    const { pid, ts } = call;
    const ok = call.ret === "0" || /^\d+/.test(call.ret);
    const proc = this.processOf.get(pid) ?? pid;

    // Remember what every returned file descriptor points at
    const opened = /^(\d+)<(.*)>$/.exec(call.ret);
    if (opened && call.name.startsWith("open")) {
      const fdPath = unescapeC(opened[2]);
      this.fdTable(pid).set(Number(opened[1]), fdPath);
      this.lastPathForFd.set(Number(opened[1]), fdPath);
    }

    if (call.name === "+++") {
      if (proc !== pid) return null; // a thread ending, not the process
      const program = this.programOf.get(pid) ?? "unknown";
      return call.ret === "exited"
        ? { kind: "exit", ts, pid, program, code: Number(call.args) }
        : { kind: "exit", ts, pid, program, signal: call.args };
    }

    switch (call.name) {
      case "clone":
      case "clone3":
      case "fork":
      case "vfork": {
        const child = /^\d+$/.test(call.ret) ? Number(call.ret) : 0;
        if (!child) return null;
        const parent = this.processOf.get(pid) ?? pid;
        const early = this.fdTables.get(child); // child ran before we saw this line

        if (call.args.includes("CLONE_THREAD")) {
          this.processOf.set(child, parent);
          if (early) {
            for (const [fd, p] of early) this.fdTable(parent).set(fd, p);
            this.fdTables.delete(child);
          }
          return { kind: "spawn", ts, pid: parent, child, thread: true };
        } else {
          // A new process starts with a copy of its parent's descriptors,
          // runs the same program, and continues any sandbox setup.
          this.fdTables.set(child, new Map([...this.fdTable(parent), ...(early ?? [])]));
          const program = this.programOf.get(parent);
          if (program && !this.programOf.has(child)) this.programOf.set(child, program);
          if (this.inSetup.has(parent)) this.inSetup.add(child);
        }
        return { kind: "spawn", ts, pid: parent, child };
      }

      case "unshare":
      case "mount":
      case "pivot_root":
      case "chroot": {
        if (!ok) return null;
        if (call.name === "unshare" && !/CLONE_NEW(NS|USER)/.test(call.args)) return null;
        if (this.inSetup.has(proc)) return null;
        this.inSetup.add(proc);
        return { kind: "sandbox", ts, pid, tool: this.programOf.get(proc) ?? "unknown" };
      }

      case "io_uring_setup":
        if (!ok) return null;
        return { kind: "io_uring", ts, pid, program: this.programOf.get(proc) ?? "unknown" };

      case "bind": {
        if (!ok) return null;
        const addr = a[1] ?? "";
        const v6 = addr.includes("AF_INET6");
        if (!v6 && !addr.includes("AF_INET")) return null;
        const ip = v6 ? /inet_pton\(AF_INET6, "([^"]+)"/.exec(addr) : /inet_addr\("([^"]+)"\)/.exec(addr);
        const port = /sin6?_port=htons\((\d+)\)/.exec(addr);
        if (!ip || !port || port[1] === "0") return null; // port 0: outgoing socket
        return { kind: "listen", ts, pid, family: v6 ? "inet6" : "inet", address: ip[1], port: Number(port[1]) };
      }

      case "symlink":
      case "symlinkat":
      case "link":
      case "linkat": {
        if (!ok) return null;
        // The new name is the last path argument; its directory precedes it
        const [nameIndex, dirIndex] =
          call.name === "symlink" || call.name === "link" ? [1, -1]
          : call.name === "symlinkat" ? [2, 1]
          : [3, 2];
        const name = stringArg(a[nameIndex]);
        if (name === null) return null;
        return {
          kind: "open", ts, pid,
          path: this.resolve(pid, name, dirIndex >= 0 ? a[dirIndex] : undefined),
          read: false, write: true, create: true, exclusive: true,
        };
      }

      case "execve":
      case "execveat": {
        if (!ok) return null; // failed PATH lookups
        const at = call.name === "execveat" ? 1 : 0;
        const file = stringArg(a[at]);
        if (file === null) return null;
        const argv = stringArray(a[at + 1]);
        // A new program: whatever sandbox was being built is now entered
        this.programOf.set(proc, path.basename(argv[0] || file));
        this.inSetup.delete(proc);
        return {
          kind: "exec", ts, pid,
          path: this.resolve(pid, file, at ? a[0] : undefined),
          argv,
        };
      }

      case "open":
      case "openat":
      case "openat2":
      case "creat":
      case "truncate": {
        if (!ok) return null;
        const at = call.name === "openat" || call.name === "openat2" ? 1 : 0;
        const file = stringArg(a[at]);
        if (file === null) return null;

        const flags = call.name === "creat" ? "O_WRONLY|O_CREAT|O_TRUNC"
          : call.name === "truncate" ? "O_WRONLY"
          : a[at + 1] ?? "";
        if (/O_DIRECTORY|O_PATH/.test(flags)) return null; // listing / handle only

        const write = /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC|O_APPEND/.test(flags);
        return {
          kind: "open", ts, pid,
          // The kernel's own answer for which file was opened, when present
          path: decoratedPath(call.ret) ?? this.resolve(pid, file, at ? a[0] : undefined),
          read: !/O_WRONLY/.test(flags),
          write,
          create: /O_CREAT/.test(flags),
          ...(/O_CREAT/.test(flags) && /O_EXCL/.test(flags) ? { exclusive: true as const } : {}),
        };
      }

      case "unlink":
      case "rmdir":
      case "unlinkat": {
        if (!ok) return null;
        const at = call.name === "unlinkat" ? 1 : 0;
        const file = stringArg(a[at]);
        if (file === null) return null;
        const dir = call.name === "rmdir" || (call.name === "unlinkat" && /AT_REMOVEDIR/.test(a[2] ?? ""));
        return {
          kind: "delete", ts, pid,
          path: this.resolve(pid, file, at ? a[0] : undefined),
          ...(dir ? { dir: true as const } : {}),
        };
      }

      case "rename":
      case "renameat":
      case "renameat2": {
        if (!ok) return null;
        const at = call.name !== "rename";
        const from = stringArg(a[at ? 1 : 0]);
        const to = stringArg(a[at ? 3 : 1]);
        if (from === null || to === null) return null;
        return {
          kind: "rename", ts, pid,
          from: this.resolve(pid, from, at ? a[0] : undefined),
          to: this.resolve(pid, to, at ? a[2] : undefined),
          ...(call.name === "renameat2" && /RENAME_NOREPLACE/.test(a[4] ?? "") ? { exclusive: true as const } : {}),
        };
      }

      case "connect": {
        // Non-blocking sockets report EINPROGRESS for a connection under way
        if (!ok && !call.ret.includes("EINPROGRESS")) return null;
        const addr = a[1] ?? "";
        // Port 0 is the resolver asking the kernel which route it would use
        // (address sorting); no packet is sent.
        if (/sin6?_port=htons\(0\)/.test(addr)) return null;

        if (addr.includes("AF_UNIX")) {
          const m = /sun_path=(@?)"((?:[^"\\]|\\.)*)"/.exec(addr);
          if (!m) return null;
          return { kind: "connect", ts, pid, family: "unix", address: (m[1] ? "@" : "") + unescapeC(m[2]) };
        }
        if (addr.includes("AF_INET6")) {
          const ip = /inet_pton\(AF_INET6, "([^"]+)"/.exec(addr);
          const port = /sin6_port=htons\((\d+)\)/.exec(addr);
          if (!ip || !port) return null;
          return { kind: "connect", ts, pid, family: "inet6", address: ip[1], port: Number(port[1]) };
        }
        if (addr.includes("AF_INET")) {
          const ip = /inet_addr\("([^"]+)"\)/.exec(addr);
          const port = /sin_port=htons\((\d+)\)/.exec(addr);
          if (!ip || !port) return null;
          return { kind: "connect", ts, pid, family: "inet", address: ip[1], port: Number(port[1]) };
        }
        return null;
      }
    }
    return null;
  }

  private fdTable(pid: number): Map<number, string> {
    const owner = this.processOf.get(pid) ?? pid;
    let table = this.fdTables.get(owner);
    if (!table) {
      table = new Map();
      this.fdTables.set(owner, table);
    }
    return table;
  }

  private resolve(pid: number, file: string, dirArg?: string): string {
    const dir = decoratedPath(dirArg);
    if (dir && dirArg!.startsWith("AT_FDCWD")) this.cwdByPid.set(pid, dir);

    const resolved = path.isAbsolute(file)
      ? path.normalize(file)
      : path.resolve(dir ?? this.cwdByPid.get(pid) ?? this.rootCwd, file);

    // `/proc/self/fd/44/calc.py` names a file inside whatever directory
    // descriptor 44 has open; agents use this for race-free writes.
    const viaFd = /^\/proc\/(?:self|thread-self|\d+)\/fd\/(\d+)(\/.*)?$/.exec(resolved);
    if (viaFd) {
      const fd = Number(viaFd[1]);
      const base = this.fdTable(pid).get(fd) ?? this.lastPathForFd.get(fd);
      if (base?.startsWith("/")) return path.normalize(base + (viaFd[2] ?? ""));
    }
    return resolved;
  }
}

/** Stream the events of a finished (or in-progress) trace log. */
export async function* readTrace(logPath: string, rootCwd: string): AsyncGenerator<TraceEvent> {
  const assembler = new LineAssembler();
  const interpreter = new TraceInterpreter(rootCwd);
  const lines = createInterface({ input: createReadStream(logPath, "utf-8"), crlfDelay: Infinity });

  for await (const line of lines) {
    const call = assembler.feed(line);
    if (!call) continue;
    const event = interpreter.interpret(call);
    if (event) yield event;
  }
}

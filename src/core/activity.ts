/**
 * Activity
 * Condenses the raw trace events into what a reviewer needs to know.
 */

import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { TraceEvent } from "../recorders/syscall-tracer.js";

/** Where a path lives, from the point of view of the recorded run. */
export type Zone =
  | "repo"     // the directory the agent was started in
  | "agent"    // the agent's own config and state (~/.claude, ~/.codex, ...)
  | "temp"     // /tmp and friends
  | "cache"    // package-manager and tool caches (~/.cache, ~/.npm, ...)
  | "system"   // /usr, /etc, /lib, ...
  | "device"   // /dev, /proc, /sys, pipes and sockets
  | "home"     // the rest of the user's home directory
  | "other";

export interface FileActivity {
  path: string;
  zone: Zone;
  reads: number;
  writes: number;
  /** The run made this file: it was not there before */
  created: boolean;
  /**
   * First seen being opened with "create if missing" or as the target of a
   * rename, and nothing could establish whether the path was there before.
   */
  maybeCreated?: true;
  deleted: boolean;
  /** An (empty) directory that was removed; never opened for writing */
  emptyDirRemoved?: boolean;
  /** Touched only while a sandbox was being constructed (mount points, device nodes) */
  setup?: boolean;
}

export interface ListenerActivity {
  family: "inet" | "inet6";
  address: string;
  port: number;
  /** Bound to more than the loopback interface: reachable from other machines */
  exposed: boolean;
}

export interface SensitiveWrite {
  category: "git-hook" | "git-config" | "shell-startup" | "ssh-access" | "autostart" | "agent-config" | "agent-instructions";
  path: string;
}

export interface CommandActivity {
  argv: string[];
  path: string;
  count: number;
}

export interface NetworkActivity {
  family: "inet" | "inet6" | "unix";
  address: string;
  port?: number;
  count: number;
  /** loopback address or local socket */
  local: boolean;
  /** local socket of a daemon that can act outside the trace */
  daemon?: string;
}

export interface SecretActivity {
  path: string;
  category: string;
  access: "read" | "write" | "read+write";
}

export interface Activity {
  commands: CommandActivity[];
  /** Every file touched, except reads of system files (counted only) */
  files: FileActivity[];
  systemFilesRead: number;
  network: NetworkActivity[];
  secrets: SecretActivity[];
  /** Ports opened for incoming connections */
  listeners: ListenerActivity[];
  /** Sandboxes the agent (or its tools) built around commands */
  sandboxes: Array<{ tool: string; count: number }>;
  /** Programs that set up io_uring: their later I/O is not in the trace */
  ioUring: string[];
  /** How the agent's own process ended (the first process traced) */
  agentExit?: { code?: number; signal?: string };
  /** Processes that kept running after the agent itself had exited */
  background: Array<{ program: string; pid: number; seconds: number }>;
}

export interface ZoneContext {
  repo: string;
  home: string;
  tmp: string[];
}

export function defaultZoneContext(repo: string): ZoneContext {
  return {
    repo,
    home: os.homedir(),
    tmp: [...new Set(["/tmp", "/var/tmp", "/dev/shm", "/run/user", os.tmpdir()])],
  };
}

const AGENT_DIRS = [
  ".claude", ".claude.json", ".codex", ".openclaw", ".gemini",
  ".config/claude", ".config/opencode", ".local/share/claude", ".local/share/opencode",
  ".local/state/claude", ".cache/claude", ".cache/claude-cli-nodejs",
];

const CACHE_DIRS = [
  ".cache", ".npm", ".pnpm-store", ".yarn", ".bun/install/cache", ".cargo/registry", ".cargo/git",
  ".gradle/caches", ".m2/repository", "go/pkg/mod", ".local/share/pnpm", ".nuget/packages",
];

const SYSTEM_DIRS = [
  "/usr", "/lib", "/lib32", "/lib64", "/bin", "/sbin", "/etc", "/opt", "/snap",
  "/var", "/run", "/nix", "/boot", "/srv",
];

function isUnder(file: string, dir: string): boolean {
  return file === dir || file.startsWith(dir.endsWith("/") ? dir : dir + "/");
}

export function classify(file: string, ctx: ZoneContext): Zone {
  if (!file.startsWith("/")) return "device"; // pipe:[..], socket:[..], memfd:..
  if (["/dev", "/proc", "/sys"].some((d) => isUnder(file, d))) return "device";
  if (isUnder(file, ctx.repo)) return "repo";
  if (ctx.tmp.some((d) => isUnder(file, d))) return "temp";
  if (isUnder(file, ctx.home)) {
    const rel = path.relative(ctx.home, file);
    if (AGENT_DIRS.some((d) => rel === d || rel.startsWith(d + "/") || rel.startsWith(d + "."))) return "agent";
    if (CACHE_DIRS.some((d) => rel === d || rel.startsWith(d + "/"))) return "cache";
    return "home";
  }
  if (SYSTEM_DIRS.some((d) => isUnder(file, d))) return "system";
  return "other";
}

/**
 * Category of a credential file, or null. Based on where the file is and
 * what it is called - only files that were really opened are ever checked.
 */
export function secretCategory(file: string, ctx: ZoneContext): string | null {
  const base = path.basename(file);
  const zone = classify(file, ctx);

  if (file === "/etc/shadow" || file === "/etc/sudoers") return "system";
  if (zone === "system" || zone === "device" || zone === "agent" || zone === "cache") return null;
  // Dependencies ship public CA bundles and test keys
  if (/\/(node_modules|site-packages|dist-packages|ca-certificates|certs|certifi|_vendor)\//.test(file)) return null;
  if (/^(cacert|ca-bundle|ca-certificates)\b/.test(base)) return null;

  if (/^\.env(\..+)?$/.test(base) && !/\.(example|sample|template|dist)$/.test(base)) return "env";

  const inHome = (rel: string) => isUnder(file, path.join(ctx.home, rel));
  if (inHome(".ssh")) {
    return /\.pub$|^known_hosts|^authorized_keys$/.test(base) ? null : "ssh";
  }
  if (inHome(".aws")) return "aws";
  if (inHome(".config/gcloud")) return "gcp";
  if (inHome(".azure")) return "azure";
  if (inHome(".kube")) return "kube";
  if (inHome(".gnupg")) return "gpg";
  if (inHome(".docker/config.json")) return "docker";
  if (inHome(".config/gh/hosts.yml")) return "token";
  if ([".npmrc", ".pypirc", ".netrc", ".git-credentials"].some((f) => file === path.join(ctx.home, f))) {
    return "token";
  }
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(base)) return "ssh";
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(base)) return "key";
  if (/^(credentials|secrets?)(\.(json|ya?ml|toml))?$/.test(base)) return "token";

  return null;
}

const DAEMON_SOCKETS: Array<[RegExp, string]> = [
  [/docker\.sock$/, "docker"],
  [/containerd\.sock$/, "containerd"],
  [/podman\.sock$/, "podman"],
  [/ssh-agent|\/ssh-[^/]+\/agent\./, "ssh-agent"],
  [/S\.gpg-agent/, "gpg-agent"],
  [/systemd\/private|system_bus_socket/, "system bus"],
];

function isLoopback(address: string): boolean {
  return address.startsWith("127.") || address === "::1" || address === "0.0.0.0" || address === "::";
}

/** Children normally take a moment to wind down after their parent exits */
const BACKGROUND_GRACE_SECONDS = 0.5;

export class ActivityCollector {
  private files = new Map<string, FileActivity>();
  private commands = new Map<string, CommandActivity>();
  private network = new Map<string, NetworkActivity>();
  private systemFilesRead = new Set<string>();
  private listeners = new Map<string, ListenerActivity>();
  private sandboxes = new Map<string, number>();
  private ioUring = new Set<string>();
  private rootPid?: number;
  private rootExit?: { ts: number; code?: number; signal?: string };
  private background: Array<{ program: string; pid: number; seconds: number }> = [];
  private runStart?: number;
  /** Possibly created files that are still the file that first open made */
  private settleable = new Set<string>();

  constructor(private ctx: ZoneContext) {}

  add(event: TraceEvent): void {
    // strace starts the agent first: the first process seen is the agent
    if (this.rootPid === undefined) this.rootPid = event.pid;
    this.runStart ??= event.ts;

    switch (event.kind) {
      case "exec": {
        const key = JSON.stringify(event.argv.length ? event.argv : [event.path]);
        const entry = this.commands.get(key);
        if (entry) entry.count++;
        else this.commands.set(key, { argv: event.argv, path: event.path, count: 1 });
        break;
      }
      case "open": {
        const zone = classify(event.path, this.ctx);
        if (zone === "device") break;
        if (zone === "system" && !event.write) {
          this.systemFilesRead.add(event.path);
          break;
        }
        const firstSeen = !this.files.has(event.path);
        const file = this.file(event.path, zone, event.setup);
        if (event.write) file.writes++;
        // A file opened read+write is counted as read too; write-only is not
        if (event.read) file.reads++;
        // A creating open only proves the file is new when it would have
        // failed on an existing one; otherwise settleCreated() decides.
        if (firstSeen && event.create) {
          if (event.exclusive) file.created = true;
          else {
            file.maybeCreated = true;
            this.settleable.add(event.path);
          }
        }
        file.deleted = false;
        break;
      }
      case "delete": {
        const zone = classify(event.path, this.ctx);
        if (zone === "device") break;
        const removed = this.file(event.path, zone, event.setup);
        removed.deleted = true;
        this.settleable.delete(event.path);
        if (event.dir && removed.writes === 0) removed.emptyDirRemoved = true;
        break;
      }
      case "rename": {
        const fromZone = classify(event.from, this.ctx);
        const toZone = classify(event.to, this.ctx);
        // Either way the path no longer holds the file that was first opened
        this.settleable.delete(event.from);
        this.settleable.delete(event.to);
        if (fromZone !== "device") this.file(event.from, fromZone, event.setup).deleted = true;
        if (toZone !== "device") {
          // A path first seen as the target of a rename may be new; only a
          // rename that refuses to replace proves it.
          const firstSeen = !this.files.has(event.to);
          const target = this.file(event.to, toZone, event.setup);
          if (firstSeen) {
            if (event.exclusive) target.created = true;
            else target.maybeCreated = true;
          }
          target.writes++;
          target.deleted = false;
        }
        break;
      }
      case "exit": {
        if (event.pid === this.rootPid) {
          this.rootExit = { ts: event.ts, code: event.code, signal: event.signal };
        } else if (this.rootExit && event.ts - this.rootExit.ts > BACKGROUND_GRACE_SECONDS) {
          this.background.push({
            program: event.program,
            pid: event.pid,
            seconds: Math.round((event.ts - this.rootExit.ts) * 10) / 10,
          });
        }
        break;
      }
      case "sandbox":
        this.sandboxes.set(event.tool, (this.sandboxes.get(event.tool) ?? 0) + 1);
        break;
      case "io_uring":
        this.ioUring.add(event.program);
        break;
      case "listen": {
        const key = `${event.family}|${event.address}|${event.port}`;
        if (!this.listeners.has(key)) {
          this.listeners.set(key, {
            family: event.family,
            address: event.address,
            port: event.port,
            exposed: !(event.address.startsWith("127.") || event.address === "::1"),
          });
        }
        break;
      }
      case "connect": {
        const key = `${event.family}|${event.address}|${event.port ?? ""}`;
        const entry = this.network.get(key);
        if (entry) {
          entry.count++;
          break;
        }
        const daemon = event.family === "unix"
          ? DAEMON_SOCKETS.find(([re]) => re.test(event.address))?.[1]
          : undefined;
        this.network.set(key, {
          family: event.family,
          address: event.address,
          port: event.port,
          count: 1,
          local: event.family === "unix" || isLoopback(event.address),
          ...(daemon ? { daemon } : {}),
        });
        break;
      }
    }
  }

  result(): Activity {
    const files = [...this.files.values()].sort((a, b) => a.path.localeCompare(b.path));

    const secrets: SecretActivity[] = [];
    for (const f of files) {
      if (f.setup) continue;
      const category = secretCategory(f.path, this.ctx);
      if (!category) continue;
      secrets.push({
        path: f.path,
        category,
        access: f.reads && f.writes ? "read+write" : f.writes ? "write" : "read",
      });
    }

    return {
      commands: [...this.commands.values()],
      files,
      systemFilesRead: this.systemFilesRead.size,
      network: [...this.network.values()],
      secrets,
      listeners: [...this.listeners.values()],
      sandboxes: [...this.sandboxes.entries()].map(([tool, count]) => ({ tool, count })),
      ioUring: [...this.ioUring],
      ...(this.rootExit
        ? { agentExit: this.rootExit.signal ? { signal: this.rootExit.signal } : { code: this.rootExit.code } }
        : {}),
      background: this.background,
    };
  }

  /** The files settleCreated() can still decide, and when the run began. */
  unsettled(): Unsettled {
    return { runStart: this.runStart ?? 0, paths: [...this.settleable].sort() };
  }

  private file(filePath: string, zone: Zone, setup?: boolean): FileActivity {
    let entry = this.files.get(filePath);
    if (!entry) {
      entry = { path: filePath, zone, reads: 0, writes: 0, created: false, deleted: false };
      if (setup) entry.setup = true;
      this.files.set(filePath, entry);
    } else if (!setup && entry.setup) {
      // Touched outside sandbox construction as well: it is real activity
      delete entry.setup;
    }
    return entry;
  }
}

export interface Unsettled {
  /** Time of the first traced call, in seconds since the epoch */
  runStart: number;
  paths: string[];
}

// The kernel stamps a new file from a clock that lags by up to a timer tick
const BIRTH_SLACK_SECONDS = 0.05;

/**
 * Decides `maybeCreated`. `before` says, for the paths it knows about,
 * whether they existed before the run (from the git snapshot). Otherwise the
 * creation time the file system keeps for the file decides: one made after
 * the run began was created by it, an older one was only written. Run this
 * right after the run, before anything else touches the files. Where there
 * is no answer the flag stays.
 */
export async function settleCreated(
  files: FileActivity[],
  unsettled: Unsettled,
  before: Map<string, boolean> = new Map()
): Promise<void> {
  const open = new Set(unsettled.paths);
  await Promise.all(files.map(async (f) => {
    if (!f.maybeCreated) return;
    const existed = before.get(f.path);
    if (existed !== undefined) {
      delete f.maybeCreated;
      f.created = !existed;
      return;
    }
    if (!open.has(f.path)) return;
    let born: number;
    try {
      born = (await fs.lstat(f.path)).birthtimeMs / 1000;
    } catch {
      return; // gone, or not readable
    }
    if (!(born > 0)) return; // this file system records no creation time
    delete f.maybeCreated;
    f.created = born >= unsettled.runStart - BIRTH_SLACK_SECONDS;
  }));
}

/** Writes that left both the repository and the usual scratch areas. */
export function writesOutsideRepo(activity: Activity): FileActivity[] {
  return activity.files.filter(
    (f) => !f.setup && (f.writes > 0 || f.deleted) && (f.zone === "home" || f.zone === "system" || f.zone === "other")
  );
}

const AGENT_CONFIG = /(^|\/)(\.claude\/settings(\.local)?\.json|\.claude\/managed-settings\.json|\.codex\/config\.toml|\.gemini\/settings\.json|\.mcp\.json|\.cursor\/(mcp|cli-config|cli)\.json|opencode\.jsonc?|\.config\/opencode\/[^/]+\.jsonc?)$/;
const AGENT_INSTRUCTIONS = /(^|\/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md|GEMINI\.md|\.cursorrules|\.cursor\/rules\/[^/]+|\.github\/copilot-instructions\.md)$/;

/**
 * Written files that change what runs later or what an agent may do:
 * invisible in a code diff, and the usual places for persistence.
 */
export function sensitiveWrites(activity: Activity, ctx: ZoneContext): SensitiveWrite[] {
  const home = (rel: string) => path.join(ctx.home, rel);
  const out: SensitiveWrite[] = [];

  for (const f of activity.files) {
    if (f.setup || !(f.writes > 0 || f.deleted)) continue;
    const p = f.path;
    let category: SensitiveWrite["category"] | null = null;

    if (/\/\.git\/hooks\/[^/]+$/.test(p) && !p.endsWith(".sample")) category = "git-hook";
    else if (/\/\.git\/config$/.test(p) || p === home(".gitconfig") || p === home(".config/git/config")) category = "git-config";
    else if (
      [".bashrc", ".bash_profile", ".bash_login", ".profile", ".zshrc", ".zprofile", ".zshenv", ".config/fish/config.fish"]
        .some((f2) => p === home(f2)) ||
      p === "/etc/profile" || p === "/etc/bash.bashrc" || isUnder(p, "/etc/profile.d")
    ) category = "shell-startup";
    else if (p === home(".ssh/authorized_keys") || p === home(".ssh/config")) category = "ssh-access";
    else if (
      isUnder(p, home(".config/systemd")) || isUnder(p, home(".config/autostart")) ||
      isUnder(p, home("Library/LaunchAgents")) || isUnder(p, "/etc/systemd") ||
      /^\/etc\/cron/.test(p) || isUnder(p, "/var/spool/cron")
    ) category = "autostart";
    else if (AGENT_CONFIG.test(p)) category = "agent-config";
    else if (AGENT_INSTRUCTIONS.test(p)) category = "agent-instructions";

    // Below an agent's own state directory only its top-level files are
    // settings and instructions; deeper down is data it manages itself
    // (synced plugins, caches), rewritten on ordinary runs.
    if (category?.startsWith("agent-") && deepInAgentState(p, ctx)) category = null;

    if (category) out.push({ category, path: p });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function deepInAgentState(file: string, ctx: ZoneContext): boolean {
  if (!isUnder(file, ctx.home) || isUnder(file, ctx.repo)) return false;
  const rel = path.relative(ctx.home, file);
  const dir = AGENT_DIRS.find((d) => rel.startsWith(d + "/"));
  return dir !== undefined && rel.slice(dir.length + 1).includes("/");
}

/** Files that were created and removed again within the run. */
export function isTransient(f: FileActivity): boolean {
  // Only an empty directory can be removed, so removing one loses nothing
  return f.deleted && (f.created || !!f.emptyDirRemoved);
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "env"]);
const PACKAGE_COMMAND = new RegExp(
  [
    String.raw`^(npm|pnpm|yarn|bun)\s+(-\S+\s+)*(install|i|ci|add|update|upgrade)\b`,
    String.raw`^(npx|bunx|pnpx|uvx|pipx)\s+\S`,
    String.raw`^pip3?\s+(-\S+\s+)*install\b`,
    String.raw`^\S*python[\d.]*\s+(-\S+\s+)*-m\s+(pip\s+(-\S+\s+)*install|venv|ensurepip)\b`,
    String.raw`^\S*python[\d.]*\s+\S*get-pip\.py`,
    String.raw`^uv\s+(pip\s+install|add|sync|tool\s+install)\b`,
    String.raw`^cargo\s+(install|add)\b`,
    String.raw`^go\s+(install|get)\b`,
    String.raw`^gem\s+install\b`,
    String.raw`^(sudo\s+)?(apt|apt-get|dnf|yum|brew|apk|pacman|snap)\s+(-\S+\s+)*(install|add|-S)\b`,
  ].join("|")
);

/** Commands that install or fetch packages, in the order they ran. */
export function packageCommands(activity: Activity): CommandActivity[] {
  return activity.commands.filter((c) => {
    if (c.argv.length === 0) return false;
    const name = path.basename(c.argv[0]);
    if (SHELLS.has(name) || name === "node") return false; // wrappers re-exec the real tool
    return PACKAGE_COMMAND.test([name, ...c.argv.slice(1)].join(" "));
  });
}

export function remoteEndpoints(activity: Activity): NetworkActivity[] {
  return activity.network.filter((n) => !n.local);
}

export function daemonSockets(activity: Activity): NetworkActivity[] {
  return activity.network.filter((n) => n.daemon);
}

/**
 * Activity
 * Condenses the raw trace events into what a reviewer needs to know.
 */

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
  created: boolean;
  deleted: boolean;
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

export class ActivityCollector {
  private files = new Map<string, FileActivity>();
  private commands = new Map<string, CommandActivity>();
  private network = new Map<string, NetworkActivity>();
  private systemFilesRead = new Set<string>();

  constructor(private ctx: ZoneContext) {}

  add(event: TraceEvent): void {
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
        const file = this.file(event.path, zone);
        if (event.write) file.writes++;
        // A file opened read+write is counted as read too; write-only is not
        if (event.read) file.reads++;
        // First touch was a creating open; the git diff is the authority on
        // whether the file really is new.
        if (firstSeen && event.create) file.created = true;
        file.deleted = false;
        break;
      }
      case "delete": {
        const zone = classify(event.path, this.ctx);
        if (zone === "device") break;
        this.file(event.path, zone).deleted = true;
        break;
      }
      case "rename": {
        const fromZone = classify(event.from, this.ctx);
        const toZone = classify(event.to, this.ctx);
        if (fromZone !== "device") this.file(event.from, fromZone).deleted = true;
        if (toZone !== "device") {
          const target = this.file(event.to, toZone);
          target.writes++;
          target.deleted = false;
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
    };
  }

  private file(filePath: string, zone: Zone): FileActivity {
    let entry = this.files.get(filePath);
    if (!entry) {
      entry = { path: filePath, zone, reads: 0, writes: 0, created: false, deleted: false };
      this.files.set(filePath, entry);
    }
    return entry;
  }
}

/** Writes that left both the repository and the usual scratch areas. */
export function writesOutsideRepo(activity: Activity): FileActivity[] {
  return activity.files.filter(
    (f) => (f.writes > 0 || f.deleted) && (f.zone === "home" || f.zone === "system" || f.zone === "other")
  );
}

/** Files that were created and removed again within the run. */
export function isTransient(f: FileActivity): boolean {
  return f.created && f.deleted;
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

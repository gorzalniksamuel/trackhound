/**
 * The agent processes running on this machine right now, and whether each
 * is being recorded. Read from /proc, so Linux only; elsewhere the list is
 * empty.
 */

import * as fs from "fs/promises";
import * as path from "path";
import { stateDir } from "./paths.js";
import { AGENT_PROFILES } from "../agents/profiles.js";

export interface Session {
  pid: number;
  agent: string;
  cwd: string | null;
  startedAt: string;
  /** Started through Trackhound */
  recorded: boolean;
  runId?: string;
}

/** When the process started, in clock ticks since boot: tells a process from a later one with the same id. */
export async function startTicks(pid: number): Promise<number | null> {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, "utf-8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
  } catch {
    return null;
  }
}

const attachedDir = () => path.join(stateDir(), "attached");

/** Note that a running process is being recorded by a tracer attached to it. */
export async function markAttached(pid: number, runId: string): Promise<void> {
  await fs.mkdir(attachedDir(), { recursive: true });
  await fs.writeFile(path.join(attachedDir(), String(pid)), JSON.stringify({ runId, startTicks: await startTicks(pid) }));
}

export async function unmarkAttached(pid: number): Promise<void> {
  await fs.rm(path.join(attachedDir(), String(pid)), { force: true });
}

async function attachedRun(pid: number, ticks: number): Promise<string | undefined> {
  try {
    const note = JSON.parse(await fs.readFile(path.join(attachedDir(), String(pid)), "utf-8"));
    return note.startTicks === ticks && typeof note.runId === "string" ? note.runId : undefined;
  } catch {
    return undefined;
  }
}

/** The processes a process has started and that are still running, at any depth. */
export async function descendants(pid: number): Promise<number[]> {
  const children = new Map<number, number[]>();
  for (const name of await fs.readdir("/proc").catch(() => [] as string[])) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = await fs.readFile(`/proc/${name}/stat`, "utf-8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      children.set(ppid, [...(children.get(ppid) ?? []), Number(name)]);
    } catch {
      // gone
    }
  }
  const out: number[] = [];
  const queue = [pid];
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

async function bootTimeMs(): Promise<number> {
  const stat = await fs.readFile("/proc/stat", "utf-8");
  const m = /^btime (\d+)$/m.exec(stat);
  return m ? Number(m[1]) * 1000 : Date.now();
}

/**
 * Processes whose program is one of `agents`. A process that only runs
 * inside another listed session (same recorded run, or a child of a listed
 * process) is not a session of its own.
 */
export async function listSessions(agents: string[]): Promise<Session[]> {
  if (process.platform !== "linux") return [];
  // A running session shows the agent is there, whether or not its program is on this PATH
  const names = new Set([...agents, ...AGENT_PROFILES.flatMap((p) => p.binaries)]);
  const boot = await bootTimeMs();
  const ticks = 100; // USER_HZ, fixed on Linux
  const found: Array<Session & { ppid: number }> = [];

  let pids: string[];
  try {
    pids = (await fs.readdir("/proc")).filter((n) => /^\d+$/.test(n));
  } catch {
    return [];
  }

  for (const pid of pids) {
    try {
      const argv = (await fs.readFile(`/proc/${pid}/cmdline`, "utf-8")).split("\0");
      // The program itself, or a script run by an interpreter (node codex.js, sh claude)
      const agent = argv.slice(0, 2).map((a) => path.basename(a)).find((a) => names.has(a));
      if (!agent) continue;

      const stat = await fs.readFile(`/proc/${pid}/stat`, "utf-8");
      // Fields after the "(comm)" part, which may itself contain spaces
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ppid = Number(fields[1]);
      const startTicks = Number(fields[19]);

      // Another user's processes cannot be read: they are simply not listed as recorded
      const environ = await fs.readFile(`/proc/${pid}/environ`, "utf-8").catch(() => "");
      const runId = /(?:^|\0)TRACKHOUND_RUN_ID=([^\0]+)/.exec(environ)?.[1] ?? (await attachedRun(Number(pid), startTicks));
      const cwd = await fs.readlink(`/proc/${pid}/cwd`).catch(() => null);

      found.push({
        pid: Number(pid),
        ppid,
        agent,
        cwd,
        startedAt: new Date(boot + (startTicks / ticks) * 1000).toISOString(),
        recorded: !!runId,
        ...(runId ? { runId } : {}),
      });
    } catch {
      // The process ended while we were looking
    }
  }

  const listed = new Set(found.map((s) => s.pid));
  return found
    .filter((s) => !listed.has(s.ppid))
    .map(({ ppid: _ppid, ...session }) => session)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

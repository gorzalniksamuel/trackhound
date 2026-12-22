/**
 * The agent processes running on this machine right now, and whether each
 * is being recorded. Read from /proc, so Linux only; elsewhere the list is
 * empty.
 */

import * as fs from "fs/promises";
import * as path from "path";

export interface Session {
  pid: number;
  agent: string;
  cwd: string | null;
  startedAt: string;
  /** Started through Trackhound */
  recorded: boolean;
  runId?: string;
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
  if (process.platform !== "linux" || agents.length === 0) return [];
  const names = new Set(agents);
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
      const runId = /(?:^|\0)TRACKHOUND_RUN_ID=([^\0]+)/.exec(environ)?.[1];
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

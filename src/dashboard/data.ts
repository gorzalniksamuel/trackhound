/**
 * What the dashboard shows: the run records on disk, read as they are.
 *
 * A run directory with a manifest is finished. One with a trace log and no
 * manifest belongs to an agent that is still running (or one that was cut off
 * before Trackhound could finish the record).
 */

import { createReadStream } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { createInterface } from "readline";
import { readTrace, TraceEvent } from "../recorders/syscall-tracer.js";
import type { Activity, FileChange, RunManifest, RunSummary, ToolCall } from "../types/index.js";

export interface RunListItem {
  id: string;
  /** Directory the agent was run in */
  repo: string;
  state: "finished" | "recording";
  timestamp: string;
  name?: string;
  agent?: string;
  command?: string[];
  durationMs?: number;
  exitCode?: number;
  summary?: RunSummary;
  /** Size of the trace so far; only while recording */
  traceBytes?: number;
}

export type SeriesName = "commands" | "reads" | "writes" | "network" | "other";

export interface Timeline {
  start: string | null;
  end: string | null;
  sliceMs: number;
  series: Record<SeriesName, number[]>;
  total: number;
}

export type LiveEvent = Omit<TraceEvent, "ts"> & { ts: string };

export interface LiveActivity {
  counts: Record<SeriesName, number>;
  recent: LiveEvent[];
}

export interface RunDetail extends RunListItem {
  manifest?: RunManifest;
  activity?: Activity | null;
  changes?: FileChange[] | null;
  toolCalls?: ToolCall[] | null;
  timeline?: Timeline;
  live?: LiveActivity;
  hasPatch?: boolean;
}

interface FoundRun extends RunListItem {
  dir: string;
}

const SERIES: SeriesName[] = ["commands", "reads", "writes", "network", "other"];

function seriesOf(event: { kind: string; write?: boolean }): SeriesName {
  switch (event.kind) {
    case "exec": return "commands";
    case "open": return event.write ? "writes" : "reads";
    case "delete":
    case "rename": return "writes";
    case "connect":
    case "listen": return "network";
    default: return "other";
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8")) as T;
  } catch {
    return null;
  }
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/** Run ids start with their start time: 2026-12-20T13-30-05_xxxxxx */
function timeFromId(id: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})_/.exec(id);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.000Z` : null;
}

async function runsOf(repo: string): Promise<FoundRun[]> {
  const runsDir = path.join(repo, ".trackhound", "runs");
  const found: FoundRun[] = [];

  for (const id of await subdirs(runsDir)) {
    const dir = path.join(runsDir, id);
    const manifest = await readJson<RunManifest>(path.join(dir, "manifest.json"));

    if (manifest?.run) {
      found.push({
        dir, id, repo,
        state: "finished",
        timestamp: manifest.run.timestamp,
        name: manifest.run.name,
        agent: manifest.agent?.name,
        command: manifest.agent?.command,
        durationMs: manifest.run.durationMs,
        exitCode: manifest.run.exitCode,
        summary: manifest.summary,
      });
      continue;
    }

    const trace = await fs.stat(path.join(dir, "trace.log")).catch(() => null);
    const hasManifest = await fs.stat(path.join(dir, "manifest.json")).then(() => true, () => false);
    const timestamp = timeFromId(id);
    if (trace && !hasManifest && timestamp) {
      found.push({ dir, id, repo, state: "recording", timestamp, traceBytes: trace.size });
    }
  }
  return found;
}

async function find(dirs: string[]): Promise<FoundRun[]> {
  const repos = new Set<string>();
  for (const dir of dirs) {
    const abs = path.resolve(dir);
    repos.add(abs);
    for (const child of await subdirs(abs)) {
      if (!child.startsWith(".")) repos.add(path.join(abs, child));
    }
  }

  const all: FoundRun[] = [];
  for (const repo of repos) all.push(...(await runsOf(repo)));
  return all.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/**
 * The runs recorded in the given directories and in the directories directly
 * inside them, newest first.
 */
export async function findRuns(dirs: string[]): Promise<RunListItem[]> {
  return (await find(dirs)).map(({ dir: _dir, ...item }) => item);
}

function emptySeries(slices: number): Record<SeriesName, number[]> {
  return Object.fromEntries(SERIES.map((s) => [s, new Array<number>(slices).fill(0)])) as Record<SeriesName, number[]>;
}

/** Count the events of an events.jsonl per time slice. */
export async function buildTimeline(eventsFile: string, slices = 60): Promise<Timeline> {
  const points: Array<{ at: number; series: SeriesName }> = [];

  try {
    const lines = createInterface({ input: createReadStream(eventsFile, "utf-8"), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        const at = Date.parse(event.ts);
        if (!Number.isNaN(at)) points.push({ at, series: seriesOf(event) });
      } catch {
        // not an event line
      }
    }
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw error;
  }

  const series = emptySeries(slices);
  if (points.length === 0) return { start: null, end: null, sliceMs: 0, series, total: 0 };

  let start = Infinity;
  let end = -Infinity;
  for (const p of points) {
    if (p.at < start) start = p.at;
    if (p.at > end) end = p.at;
  }
  const sliceMs = Math.max(1, Math.ceil((end - start) / slices));
  for (const p of points) {
    series[p.series][Math.min(slices - 1, Math.floor((p.at - start) / sliceMs))]++;
  }

  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    sliceMs,
    series,
    total: points.length,
  };
}

/** Read the trace of a run that is still going. */
export async function liveActivity(traceLog: string, repo: string, keep = 100): Promise<LiveActivity> {
  const counts = Object.fromEntries(SERIES.map((s) => [s, 0])) as Record<SeriesName, number>;
  const recent: LiveEvent[] = [];

  try {
    for await (const event of readTrace(traceLog, repo)) {
      counts[seriesOf(event)]++;
      const { ts, ...rest } = event;
      recent.push({ ...rest, ts: new Date(ts * 1000).toISOString() } as LiveEvent);
      if (recent.length > keep * 2) recent.splice(0, recent.length - keep);
    }
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw error;
  }

  return { counts, recent: recent.slice(-keep) };
}

async function locate(dirs: string[], id: string): Promise<FoundRun | null> {
  // Only ids the scan itself produced are served: the id never becomes a path
  if (!id) return null;
  return (await find(dirs)).find((run) => run.id === id) ?? null;
}

export async function loadRun(dirs: string[], id: string): Promise<RunDetail | null> {
  const found = await locate(dirs, id);
  if (!found) return null;
  const { dir, ...item } = found;

  if (item.state === "recording") {
    return { ...item, live: await liveActivity(path.join(dir, "trace.log"), item.repo) };
  }

  return {
    ...item,
    manifest: (await readJson<RunManifest>(path.join(dir, "manifest.json"))) ?? undefined,
    activity: await readJson<Activity>(path.join(dir, "activity.json")),
    changes: await readJson<FileChange[]>(path.join(dir, "changes.json")),
    toolCalls: await readJson<ToolCall[]>(path.join(dir, "tools.json")),
    timeline: await buildTimeline(path.join(dir, "events.jsonl")),
    hasPatch: await fs.stat(path.join(dir, "changes.patch")).then((s) => s.size > 0, () => false),
  };
}

const MAX_PATCH_BYTES = 2 * 1024 * 1024;

/** The run's diff as text, cut off when very large. */
export async function loadPatch(dirs: string[], id: string): Promise<string | null> {
  const found = await locate(dirs, id);
  if (!found) return null;
  try {
    const handle = await fs.open(path.join(found.dir, "changes.patch"), "r");
    try {
      const { size } = await handle.stat();
      const buffer = Buffer.alloc(Math.min(size, MAX_PATCH_BYTES));
      await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.toString("utf-8");
      return size > MAX_PATCH_BYTES ? text + `\n… cut off: the patch is ${size} bytes\n` : text;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

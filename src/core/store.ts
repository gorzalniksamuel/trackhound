/**
 * Where run records are kept, and for how long.
 *
 * "project": inside the directory the agent ran in (`.trackhound/runs`).
 * "central": in the user's own data directory, so nothing is added to the
 * projects; this is what automatically recorded agents use.
 */

import * as fs from "fs/promises";
import * as path from "path";
import { centralRunsDir } from "./paths.js";

export type Store = "project" | "central";

export function runDirFor(store: Store, cwd: string, runId: string): string {
  return store === "central" ? path.join(centralRunsDir(), runId) : path.join(cwd, ".trackhound", "runs", runId);
}

/** Run ids start with their start time: 2026-12-20T13-30-05_xxxxxx */
export function timeFromRunId(id: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})_/.exec(id);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.000Z` : null;
}

/**
 * Remove finished records older than `days`, from the central store and
 * from the given project directories. A run without a manifest is still
 * being recorded and is never touched. Returns how many were removed.
 */
export async function pruneRuns(days: number, repos: string[], now = Date.now()): Promise<number> {
  if (!(days > 0)) return 0;
  const limit = now - days * 24 * 60 * 60 * 1000;
  let removed = 0;

  for (const runs of [centralRunsDir(), ...repos.map((r) => path.join(r, ".trackhound", "runs"))]) {
    let ids: string[];
    try {
      ids = await fs.readdir(runs);
    } catch {
      continue;
    }
    for (const id of ids) {
      const started = timeFromRunId(id);
      if (!started || Date.parse(started) >= limit) continue;
      const dir = path.join(runs, id);
      const finished = await fs.stat(path.join(dir, "manifest.json")).then(() => true, () => false);
      if (!finished) continue;
      await fs.rm(dir, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

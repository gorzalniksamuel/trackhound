/**
 * The list of directories runs were recorded in.
 *
 * Records live inside each repository (`.trackhound/runs`). This list, kept
 * in the user's state directory, is what lets `trackhound dashboard` show
 * all of them without being told where to look. It holds paths only.
 */

import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

function registryFile(): string {
  const state = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(state, "trackhound", "repos.json");
}

async function read(): Promise<string[]> {
  try {
    const list = JSON.parse(await fs.readFile(registryFile(), "utf-8"));
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Note that runs are recorded in `dir`. Never fails the run it is called from. */
export async function rememberRepo(dir: string): Promise<void> {
  try {
    const repo = path.resolve(dir);
    const list = await read();
    if (list.includes(repo)) return;
    const file = registryFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Written beside the file and moved into place, so a reader never sees half of it
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify([...list, repo], null, 2) + "\n");
    await fs.rename(tmp, file);
  } catch {
    // The list is a convenience; the record itself does not depend on it
  }
}

/** The remembered directories that still hold records. */
export async function knownRepos(): Promise<string[]> {
  const kept: string[] = [];
  for (const repo of await read()) {
    const hasRuns = await fs.stat(path.join(repo, ".trackhound", "runs")).then((s) => s.isDirectory(), () => false);
    if (hasRuns) kept.push(repo);
  }
  return kept;
}

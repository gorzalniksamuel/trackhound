/**
 * Git tree snapshots
 *
 * Captures the exact content of the working tree - tracked, modified and
 * untracked files alike - as a git tree object, without touching the user's
 * index or creating commits. Two snapshots give an exact before/after diff.
 */

import { execFile } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

export interface FileChange {
  status: "added" | "modified" | "deleted" | "renamed" | "other";
  path: string;
  oldPath?: string;
}

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: MAX_BUFFER,
  });
  return stdout;
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
  } catch {
    return false;
  }
}

/**
 * Snapshot the working tree below `cwd`; returns a tree id, or null outside
 * a git repository. Ignored files (.gitignore) are not part of the snapshot.
 */
export async function snapshotTree(cwd: string): Promise<string | null> {
  if (!(await isGitRepo(cwd))) return null;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "trackhound-index-"));
  const tmpIndex = path.join(tmpDir, "index");
  try {
    // Start from the real index so unchanged files are not re-hashed
    try {
      const realIndex = (await git(cwd, ["rev-parse", "--git-path", "index"])).trim();
      await fs.copyFile(path.resolve(cwd, realIndex), tmpIndex);
    } catch {
      // No index yet (fresh repo): start empty
    }
    const env = { GIT_INDEX_FILE: tmpIndex };
    await git(cwd, ["add", "-A", "--", ".", ":(exclude).trackhound"], env);
    return (await git(cwd, ["write-tree"], env)).trim();
  } catch {
    return null;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export async function diffTrees(
  cwd: string,
  before: string,
  after: string
): Promise<{ changes: FileChange[]; patch: string }> {
  if (before === after) return { changes: [], patch: "" };

  const raw = await git(cwd, ["diff-tree", "-r", "-M", "--name-status", "-z", before, after]);
  const fields = raw.split("\0").filter((f) => f.length > 0);
  const changes: FileChange[] = [];

  for (let i = 0; i < fields.length; i++) {
    const code = fields[i][0];
    if (code === "R" || code === "C") {
      changes.push({ status: code === "R" ? "renamed" : "added", oldPath: fields[i + 1], path: fields[i + 2] });
      i += 2;
    } else {
      const status = code === "A" ? "added" : code === "M" ? "modified" : code === "D" ? "deleted" : "other";
      changes.push({ status, path: fields[i + 1] });
      i += 1;
    }
  }

  const patch = await git(cwd, ["diff-tree", "-r", "-M", "-p", before, after]);
  return { changes, patch };
}

export async function gitInfo(cwd: string): Promise<{
  isRepo: boolean;
  branch?: string;
  commit?: string;
  dirty?: boolean;
}> {
  if (!(await isGitRepo(cwd))) return { isRepo: false };
  const tryGit = async (args: string[]) => {
    try {
      return (await git(cwd, args)).trim();
    } catch {
      return undefined;
    }
  };
  const status = await tryGit(["status", "--porcelain"]);
  return {
    isRepo: true,
    branch: (await tryGit(["branch", "--show-current"])) || undefined,
    commit: (await tryGit(["rev-parse", "--short=8", "HEAD"])) || undefined,
    dirty: status === undefined ? undefined : status.length > 0,
  };
}

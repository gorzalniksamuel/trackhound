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
  const tmpExcludes = path.join(tmpDir, "excludes");
  try {
    // Start from the real index so unchanged files are not re-hashed
    try {
      const realIndex = (await git(cwd, ["rev-parse", "--git-path", "index"])).trim();
      const source = path.resolve(cwd, realIndex);
      await fs.copyFile(source, tmpIndex);
      // git re-checks the content of files changed in the same second the
      // index was written; a copy with a fresh timestamp would hide those
      const { atime, mtime } = await fs.stat(source);
      await fs.utimes(tmpIndex, atime, mtime);
    } catch {
      // No index yet (fresh repo): start empty
    }

    // Trackhound's own records stay out of the snapshot through an ignore
    // rule added to the user's global ones. (Naming the directory as an
    // excluded path makes `git add` fail once the repository ignores it.)
    await fs.writeFile(tmpExcludes, (await globalExcludes(cwd)) + "\n.trackhound/\n");

    const env = { GIT_INDEX_FILE: tmpIndex };
    await git(cwd, ["-c", `core.excludesFile=${tmpExcludes}`, "add", "-A", "--", "."], env);
    return (await git(cwd, ["write-tree"], env)).trim();
  } catch {
    return null;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/** The user's global ignore rules, as git itself would find them. */
async function globalExcludes(cwd: string): Promise<string> {
  let file: string;
  try {
    file = (await git(cwd, ["config", "--path", "--get", "core.excludesFile"])).trim();
  } catch {
    file = "";
  }
  if (!file) {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    file = path.join(configHome, "git", "ignore");
  }
  try {
    return await fs.readFile(file, "utf-8");
  } catch {
    return "";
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

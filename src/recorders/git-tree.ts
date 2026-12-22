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
 * Files git could not add are left out and named in `leftOut`.
 */
export async function snapshotTree(cwd: string, leftOut?: Set<string>): Promise<string | null> {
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
    // A file that cannot be added (unreadable, or gone again while an agent
    // is at work in the same tree) must not cost the whole snapshot: git
    // adds the rest, reports the failure, and the tree is written without it.
    await git(cwd, ["-c", `core.excludesFile=${tmpExcludes}`, "add", "-A", "--ignore-errors", "--", "."], env).catch((error: { stderr?: string }) => {
      // error: open("dir/file"): Permission denied
      for (const m of String(error?.stderr ?? "").matchAll(/^error: (?:open|unable to index file)[ (]['"](.+?)['"]/gm)) leftOut?.add(m[1]);
      if (leftOut && leftOut.size === 0) leftOut.add("(git did not name it)");
    });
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

/**
 * Whether each of `paths` (absolute) existed when the snapshot `tree` was
 * taken. Only paths the snapshot covers get an answer: files below `cwd`
 * that are not ignored, not git's own and not inside another repository.
 * With `ignoreRulesChanged`, a path missing from the snapshot may have been
 * an ignored file then, so only "it existed" is answered.
 */
export async function existedBefore(
  cwd: string,
  tree: string,
  paths: string[],
  opts: { ignoreRulesChanged?: boolean } = {}
): Promise<Map<string, boolean>> {
  const answers = new Map<string, boolean>();
  const asked = new Map<string, string>(); // relative -> absolute
  for (const p of paths) {
    const rel = path.relative(cwd, p);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const parts = rel.split(path.sep);
    if (parts.includes(".git") || parts[0] === ".trackhound") continue;
    asked.set(rel, p);
  }
  if (asked.size === 0) return answers;

  let listing: string;
  try {
    listing = await git(cwd, ["ls-tree", "-r", "-z", tree]);
  } catch {
    return answers;
  }
  const inTree = new Set<string>();
  const otherRepos: string[] = [];
  for (const entry of listing.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const name = entry.slice(tab + 1);
    if (entry.startsWith("160000 ")) otherRepos.push(name + "/");
    else inTree.add(name);
  }

  const missing: string[] = [];
  for (const [rel, abs] of asked) {
    if (inTree.has(rel)) answers.set(abs, true);
    else if (!otherRepos.some((r) => rel.startsWith(r))) missing.push(rel);
  }
  if (missing.length === 0 || opts.ignoreRulesChanged) return answers;

  const ignored = await ignoredPaths(cwd, missing);
  if (ignored) {
    for (const rel of missing) if (!ignored.has(rel)) answers.set(asked.get(rel)!, false);
  }
  return answers;
}

/** Which of `relPaths` git's ignore rules match; null when git cannot say. */
function ignoredPaths(cwd: string, relPaths: string[]): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    const child = execFile(
      "git", ["check-ignore", "-z", "--stdin"],
      { cwd, maxBuffer: MAX_BUFFER },
      (error, stdout) => {
        // Exit status 1 only means that none of the paths is ignored
        if (error && (error as { code?: unknown }).code !== 1) return resolve(null);
        resolve(new Set(stdout.split("\0").filter(Boolean)));
      }
    );
    child.stdin?.on("error", () => resolve(null));
    child.stdin?.end(relPaths.join("\0") + "\0");
  });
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

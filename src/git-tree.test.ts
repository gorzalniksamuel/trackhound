import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { snapshotTree, existedBefore } from "./recorders/git-tree.js";

function git(cwd: string, ...args: string[]) {
  const res = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf-8" });
  if (res.status !== 0) throw new Error(res.stderr);
}

describe("what a snapshot says about paths before the run", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "trackhound-tree-")));
    git(cwd, "init", "-q");
    fs.writeFileSync(path.join(cwd, ".gitignore"), "*.log\n");
    fs.writeFileSync(path.join(cwd, "tracked.txt"), "a\n");
    git(cwd, "add", "-A");
    git(cwd, "commit", "-qm", "init");
    fs.mkdirSync(path.join(cwd, "sub"));
    fs.writeFileSync(path.join(cwd, "sub/untracked file.txt"), "b\n");
    fs.writeFileSync(path.join(cwd, "old.log"), "c\n");
  });

  afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

  const ask = async (names: string[], opts?: { ignoreRulesChanged?: boolean }) => {
    const tree = (await snapshotTree(cwd))!;
    const answers = await existedBefore(cwd, tree, names.map((n) => path.join(cwd, n)), opts);
    return Object.fromEntries([...answers].map(([p, v]) => [path.relative(cwd, p), v]));
  };

  it("answers for tracked and untracked files, and for paths that were not there", async () => {
    expect(await ask(["tracked.txt", "sub/untracked file.txt", "new.txt", "sub/deep/new.txt"])).toEqual({
      "tracked.txt": true,
      "sub/untracked file.txt": true,
      "new.txt": false,
      "sub/deep/new.txt": false,
    });
  });

  it("gives no answer for ignored paths, git's own files, the records, or paths elsewhere", async () => {
    expect(await ask(["old.log", "other.log", ".git/config", ".trackhound/runs/x/trace.log", "../elsewhere.txt"])).toEqual({});
  });

  it("does not conclude a path was missing when the ignore rules changed during the run", async () => {
    expect(await ask(["tracked.txt", "new.txt"], { ignoreRulesChanged: true })).toEqual({ "tracked.txt": true });
  });
});

describe("a snapshot of a working tree that will not hold still", () => {
  let repo: string;
  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "th-snap-"));
    git(repo, "init", "-q");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  });
  afterEach(() => {
    fs.chmodSync(path.join(repo, "locked.txt"), 0o644);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it.skipIf(process.getuid?.() === 0)("still covers every file it can read when one cannot be added", async () => {
    fs.writeFileSync(path.join(repo, "locked.txt"), "x");
    fs.chmodSync(path.join(repo, "locked.txt"), 0o000);
    const before = await snapshotTree(repo);
    expect(before).toMatch(/^[0-9a-f]{40,}$/);

    fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
    const after = await snapshotTree(repo);
    expect(after).not.toBe(before);
    const names = spawnSync("git", ["ls-tree", "--name-only", after!], { cwd: repo, encoding: "utf-8" }).stdout;
    expect(names.split("\n").filter(Boolean)).toEqual(["a.txt"]);
  });
});

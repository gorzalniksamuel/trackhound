/**
 * Automatic recording: a small wrapper command per agent, placed first on
 * PATH, that starts the real agent through `trackhound run`.
 *
 * The wrapper never stands in the agent's way: inside a run that is already
 * recorded, with TRACKHOUND_OFF set, or when Trackhound itself is missing,
 * it simply runs the real agent.
 */

import * as fs from "fs/promises";
import * as path from "path";
import { homeDir, shimDir } from "./paths.js";
import { AGENT_PROFILES } from "../agents/profiles.js";

const BLOCK_START = "# >>> trackhound >>>";
const BLOCK_END = "# <<< trackhound <<<";

export interface AgentStatus {
  name: string;
  /** The real program, or null when it is not installed */
  path: string | null;
  recording: boolean;
}

function quote(text: string): string {
  return "'" + text.replace(/'/g, "'\\''") + "'";
}

/**
 * Where a user's own programs usually are. A service or a desktop launcher
 * has a shorter PATH than the user's shell, and agents install themselves
 * into exactly these places.
 */
function usualDirs(): string[] {
  const home = homeDir();
  return [
    path.join(home, ".local", "bin"),
    path.join(home, "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".cargo", "bin"),
    path.join(home, ".volta", "bin"),
    path.dirname(process.execPath),
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/home/linuxbrew/.linuxbrew/bin",
  ];
}

/** The first `name` on PATH, or in the usual places, that is not one of our wrappers. */
export async function findReal(name: string): Promise<string | null> {
  const shims = shimDir();
  for (const dir of [...(process.env.PATH ?? "").split(":"), ...usualDirs()]) {
    if (!dir || path.resolve(dir) === shims) continue;
    const candidate = path.join(dir, name);
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) continue;
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

function wrapperScript(name: string, node: string, cli: string): string {
  return `#!/bin/sh
# Trackhound wrapper: records every call of "${name}".
# Made by "trackhound agents enable ${name}"; remove with "trackhound agents disable ${name}".
# One call without recording: TRACKHOUND_OFF=1 ${name} ...
shim_dir=${quote(shimDir())}
real=
old_ifs=$IFS
IFS=:
for dir in $PATH; do
  [ "$dir" = "$shim_dir" ] && continue
  if [ -f "$dir"/${quote(name)} ] && [ -x "$dir"/${quote(name)} ]; then
    real="$dir"/${quote(name)}
    break
  fi
done
IFS=$old_ifs
if [ -z "$real" ]; then
  echo "trackhound: cannot find the real ${name} on PATH" >&2
  exit 127
fi
if [ -n "$TRACKHOUND_RUN_ID" ] || [ -n "$TRACKHOUND_OFF" ] || [ ! -x ${quote(node)} ] || [ ! -f ${quote(cli)} ]; then
  exec "$real" "$@"
fi
exec ${quote(node)} ${quote(cli)} run --auto -- "$real" "$@"
`;
}

/** Start recording every call of `name`. `cli` is the trackhound program to run. */
export async function enableAgent(name: string, cli: string): Promise<string> {
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) throw new Error(`Not a command name: ${name}`);
  const real = await findReal(name);
  if (!real) throw new Error(`${name} is not installed (not found on PATH)`);
  await fs.mkdir(shimDir(), { recursive: true });
  const file = path.join(shimDir(), name);
  await fs.writeFile(file, wrapperScript(name, process.execPath, cli), { mode: 0o755 });
  await fs.chmod(file, 0o755);
  return real;
}

export async function disableAgent(name: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return false;
  try {
    await fs.rm(path.join(shimDir(), name));
    return true;
  } catch {
    return false;
  }
}

export async function wrappedAgents(): Promise<string[]> {
  try {
    return (await fs.readdir(shimDir())).sort();
  } catch {
    return [];
  }
}

/** Known agents that are installed, plus everything that is being recorded. */
export async function agentStatus(): Promise<AgentStatus[]> {
  const wrapped = await wrappedAgents();
  const known = AGENT_PROFILES.flatMap((p) => p.binaries);
  const out: AgentStatus[] = [];
  for (const name of [...new Set([...known, ...wrapped])].sort()) {
    const real = await findReal(name);
    const recording = wrapped.includes(name);
    if (real || recording) out.push({ name, path: real, recording });
  }
  return out;
}

// --- PATH of new shells ----------------------------------------------------

function profileBlock(): string {
  const dir = shimDir();
  // Prepended again only when something else has moved in front of it
  return [
    BLOCK_START,
    "# Lets Trackhound record the agents enabled with \"trackhound agents enable\".",
    `case ":$PATH:" in ${quote(":" + dir + ":")}*) ;; *) PATH=${quote(dir)}":$PATH"; export PATH ;; esac`,
    BLOCK_END,
  ].join("\n") + "\n";
}

function withoutBlock(text: string): string {
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  if (start < 0 || end < start) return text;
  let before = text.slice(0, start);
  // The blank line we put in front of the block goes with it
  if (before.endsWith("\n\n")) before = before.slice(0, -1);
  return before + text.slice(end + BLOCK_END.length).replace(/^\n/, "");
}

/** Shell startup files that decide the PATH of new interactive and login shells. */
async function profileFiles(): Promise<string[]> {
  const home = homeDir();
  const files = [path.join(home, ".bashrc"), path.join(home, ".profile")];
  for (const optional of [".zshrc", ".bash_profile"]) {
    const file = path.join(home, optional);
    if (await fs.stat(file).then(() => true, () => false)) files.push(file);
  }
  return files;
}

/** Put the wrapper directory first on the PATH of new shells. Returns the files changed. */
export async function addToProfile(): Promise<string[]> {
  const changed: string[] = [];
  for (const file of await profileFiles()) {
    const text = await fs.readFile(file, "utf-8").catch(() => "");
    if (text.includes(BLOCK_START)) continue;
    const separator = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    await fs.writeFile(file, text + separator + profileBlock());
    changed.push(file);
  }
  return changed;
}

export async function removeFromProfile(): Promise<string[]> {
  const changed: string[] = [];
  for (const file of await profileFiles()) {
    const text = await fs.readFile(file, "utf-8").catch(() => "");
    if (!text.includes(BLOCK_START)) continue;
    const rest = withoutBlock(text);
    if (rest === "") await fs.rm(file);
    else await fs.writeFile(file, rest);
    changed.push(file);
  }
  return changed;
}

export async function profileReady(): Promise<boolean> {
  for (const file of await profileFiles()) {
    if ((await fs.readFile(file, "utf-8").catch(() => "")).includes(BLOCK_START)) return true;
  }
  return false;
}

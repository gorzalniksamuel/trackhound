/**
 * Where Trackhound keeps its own things for a user, following the XDG base
 * directories: settings, the central run store, wrappers and the list of
 * known repositories.
 */

import * as os from "os";
import * as path from "path";

/** The home directory as this process is told it is, as a shell would see it. */
export function homeDir(): string {
  return process.env.HOME || os.homedir();
}

function base(variable: string, fallback: string[]): string {
  return path.join(process.env[variable] || path.join(homeDir(), ...fallback), "trackhound");
}

/** Records of runs that are not kept inside a project, and the wrappers */
export const dataDir = () => base("XDG_DATA_HOME", [".local", "share"]);
export const stateDir = () => base("XDG_STATE_HOME", [".local", "state"]);
export const configFile = () => path.join(base("XDG_CONFIG_HOME", [".config"]), "config.json");

export const centralRunsDir = () => path.join(dataDir(), "runs");
export const shimDir = () => path.join(dataDir(), "bin");

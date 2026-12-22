/**
 * The user's settings. A missing or broken file means the defaults.
 */

import * as fs from "fs/promises";
import * as path from "path";
import { configFile } from "./paths.js";

export interface Config {
  /** Finished records older than this many days are removed; 0 keeps everything */
  retentionDays: number;
}

export const DEFAULT_CONFIG: Config = { retentionDays: 0 };

/** Only known settings with sensible values survive. */
export function cleanConfig(raw: unknown): Config {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const days = Number(input.retentionDays);
  return {
    retentionDays: Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), 36500) : 0,
  };
}

export async function loadConfig(): Promise<Config> {
  try {
    return cleanConfig(JSON.parse(await fs.readFile(configFile(), "utf-8")));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config: unknown): Promise<Config> {
  const clean = cleanConfig(config);
  const file = configFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(clean, null, 2) + "\n");
  await fs.rename(tmp, file);
  return clean;
}

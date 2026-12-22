/**
 * The dashboard as a systemd user service, so it is there after a reboot
 * without anybody starting it. Linux with systemd only.
 */

import { spawnSync } from "child_process";
import * as fs from "fs/promises";
import { homeDir } from "./paths.js";
import * as path from "path";

export interface ServiceOptions {
  node: string;
  cli: string;
  port: number;
  host: string;
  manage: boolean;
}

export const SERVICE_NAME = "trackhound-dashboard.service";

export function serviceFile(): string {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homeDir(), ".config"), "systemd", "user", SERVICE_NAME);
}

export function serviceUnit(o: ServiceOptions): string {
  return `[Unit]
Description=Trackhound dashboard (what the AI agents on this machine did)

[Service]
ExecStart=${o.node} ${o.cli} dashboard --port ${o.port} --host ${o.host}${o.manage ? " --manage" : ""}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
}

/** Write the unit and start it. Throws with a readable reason when systemd is not usable. */
export async function installService(o: ServiceOptions): Promise<string> {
  if (spawnSync("systemctl", ["--user", "show-environment"], { stdio: "ignore" }).status !== 0) {
    throw new Error("systemd user services are not available here; start it yourself with: trackhound dashboard");
  }
  const file = serviceFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, serviceUnit(o));
  spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
  const started = spawnSync("systemctl", ["--user", "enable", "--now", SERVICE_NAME], { encoding: "utf-8" });
  if (started.status !== 0) throw new Error(`could not start ${SERVICE_NAME}: ${started.stderr.trim()}`);
  spawnSync("systemctl", ["--user", "restart", SERVICE_NAME], { stdio: "ignore" });
  return file;
}

export async function removeService(): Promise<boolean> {
  const file = serviceFile();
  if (!(await fs.stat(file).then(() => true, () => false))) return false;
  spawnSync("systemctl", ["--user", "disable", "--now", SERVICE_NAME], { stdio: "ignore" });
  await fs.rm(file);
  spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
  return true;
}

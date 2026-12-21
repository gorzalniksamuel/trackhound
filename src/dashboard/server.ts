/**
 * A read-only web view of the recorded runs.
 *
 * It serves what is on disk and changes nothing. Records can hold command
 * lines and file paths, so bind it to localhost or a private network address.
 */

import { createServer, Server, ServerResponse } from "http";
import { findRuns, loadPatch, loadRun } from "./data.js";
import { PAGE } from "./page.js";

export interface DashboardOptions {
  /** Directories to look for runs in, each with the directories directly inside it */
  dirs: string[];
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    "Content-Type": `${type}; charset=utf-8`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:",
  });
  res.end(body);
}

function json(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, "application/json", JSON.stringify(value));
}

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

export function createDashboardServer(options: DashboardOptions): Server {
  const { dirs } = options;

  return createServer(async (req, res) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        return json(res, 405, { error: "read-only" });
      }

      const pathname = (req.url ?? "/").split("?")[0];
      if (pathname === "/" || pathname === "/index.html") return send(res, 200, "text/html", PAGE);
      if (pathname === "/api/runs") return json(res, 200, { dirs, runs: await findRuns(dirs) });

      const one = /^\/api\/runs\/([^/]+)(\/patch)?$/.exec(pathname);
      const id = one && decode(one[1]);
      if (one && id) {
        if (one[2]) {
          const patch = await loadPatch(dirs, id);
          return patch === null ? json(res, 404, { error: "not found" }) : send(res, 200, "text/plain", patch);
        }
        const run = await loadRun(dirs, id);
        return run ? json(res, 200, run) : json(res, 404, { error: "not found" });
      }

      json(res, 404, { error: "not found" });
    } catch {
      json(res, 500, { error: "could not read the run records" });
    }
  });
}

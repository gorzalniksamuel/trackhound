/**
 * A web view of the recorded runs.
 *
 * It serves what is on disk and changes nothing, unless it was started to
 * manage: then its page can switch the recording of agents on and off and
 * change the settings. Nothing else, and never the records. Records can hold command
 * lines and file paths, so bind it to localhost or a private network address.
 */

import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { centralRunsDir, shimDir } from "../core/paths.js";
import { loadConfig, saveConfig } from "../core/config.js";
import { listSessions } from "../core/sessions.js";
import { addToProfile, agentStatus, disableAgent, enableAgent, profileReady } from "../core/shims.js";
import { findRuns, loadEvents, loadPatch, loadRun, EventQuery } from "./data.js";
import { PAGE } from "./page.js";

export interface DashboardOptions {
  /** Directories to look for runs in, each with the directories directly inside it */
  dirs: string[];
  /** Let the page switch recording of agents on and off and change settings */
  manage?: boolean;
  /** The trackhound program the wrappers made here run */
  cli?: string;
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

function eventQuery(search: URLSearchParams): EventQuery {
  const number = (name: string) => {
    const raw = search.get(name);
    const n = raw === null || raw === "" ? NaN : Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const time = (name: string) => {
    const raw = search.get(name);
    const at = raw ? Date.parse(raw) : NaN;
    return Number.isNaN(at) ? undefined : at;
  };
  return {
    kinds: (search.get("kinds") ?? "").split(",").filter(Boolean),
    q: search.get("q") ?? undefined,
    from: time("from"),
    to: time("to"),
    offset: number("offset"),
    limit: number("limit"),
  };
}

const MAX_BODY_BYTES = 16 * 1024;

class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * A change is taken only from the dashboard's own page: a JSON body (which a
 * foreign page cannot send without the browser asking first) and, when the
 * browser names where the request comes from, this server itself.
 */
async function readChange(req: IncomingMessage): Promise<Record<string, unknown>> {
  const origin = req.headers.origin;
  if (origin) {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      // not an origin
    }
    if (!host || host !== req.headers.host) throw new Refused(403, "changes are only taken from the dashboard itself");
  }
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new Refused(415, "send JSON");

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Refused(413, "too large");
    chunks.push(chunk as Buffer);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    // falls through
  }
  throw new Refused(400, "not a JSON object");
}

async function systemStatus(manage: boolean) {
  const agents = await agentStatus();
  return {
    manage,
    platform: process.platform,
    agents,
    pathReady: await profileReady(),
    wrappers: shimDir(),
    sessions: await listSessions(agents.map((a) => a.name)),
    settings: await loadConfig(),
    store: centralRunsDir(),
  };
}

export function createDashboardServer(options: DashboardOptions): Server {
  const { dirs } = options;
  const manage = !!options.manage;

  return createServer(async (req, res) => {
    try {
      const [pathname, search = ""] = (req.url ?? "/").split("?");

      if (req.method === "POST") {
        const agent = /^\/api\/agents\/([^/]+)$/.exec(pathname);
        if (!agent && pathname !== "/api/settings") {
          res.setHeader("Allow", "GET, HEAD");
          return json(res, 405, { error: "read-only" });
        }
        if (!manage) return json(res, 403, { error: "This dashboard is read-only. Start it with --manage to change settings here." });
        const body = await readChange(req);

        if (agent) {
          const name = decode(agent[1]) ?? "";
          try {
            if (body.recording === true) {
              await enableAgent(name, options.cli ?? "");
              await addToProfile();
            } else {
              if (!/^[A-Za-z0-9._+-]+$/.test(name)) throw new Error(`Not a command name: ${name}`);
              await disableAgent(name);
            }
          } catch (error: any) {
            return json(res, 400, { error: error.message });
          }
        } else {
          await saveConfig({ ...(await loadConfig()), ...body });
        }
        return json(res, 200, await systemStatus(manage));
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", manage ? "GET, HEAD, POST" : "GET, HEAD");
        return json(res, 405, { error: "read-only" });
      }

      if (pathname === "/" || pathname === "/index.html") return send(res, 200, "text/html", PAGE);
      if (pathname === "/api/runs") return json(res, 200, { dirs, store: centralRunsDir(), runs: await findRuns(dirs) });
      if (pathname === "/api/system") return json(res, 200, await systemStatus(manage));

      const one = /^\/api\/runs\/([^/]+)(\/patch|\/events)?$/.exec(pathname);
      const id = one && decode(one[1]);
      if (one && id) {
        if (one[2] === "/events") {
          const log = await loadEvents(dirs, id, eventQuery(new URLSearchParams(search)));
          return log ? json(res, 200, log) : json(res, 404, { error: "not found" });
        }
        if (one[2]) {
          const patch = await loadPatch(dirs, id);
          return patch === null ? json(res, 404, { error: "not found" }) : send(res, 200, "text/plain", patch);
        }
        const run = await loadRun(dirs, id);
        return run ? json(res, 200, run) : json(res, 404, { error: "not found" });
      }

      json(res, 404, { error: "not found" });
    } catch (error) {
      if (error instanceof Refused) return json(res, error.status, { error: error.message });
      json(res, 500, { error: "could not read the run records" });
    }
  });
}

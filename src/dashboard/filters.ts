/**
 * Searching and filtering the records.
 *
 * These functions run in two places: the server uses them for the event log,
 * and the page carries their source text and runs them in the browser. Each
 * must therefore stand on its own: plain code that uses nothing from outside
 * this file except the other functions listed in PAGE_FUNCTIONS.
 */

export interface RunLike {
  id: string;
  repo: string;
  state: string;
  timestamp?: string;
  name?: string;
  agent?: string;
  command?: string[];
  summary?: {
    riskLevel?: string;
    secretsAccessed?: number;
    sensitiveWrites?: number;
    writesOutsideRepo?: number;
    exposedListeners?: number;
    daemonSockets?: number;
    backgroundProcesses?: number;
  };
}

export interface FileLike {
  path: string;
  zone: string;
  reads: number;
  writes: number;
  created: boolean;
  maybeCreated?: boolean;
  deleted?: boolean;
  setup?: boolean;
  internal?: boolean;
}

export interface CommandLike {
  argv: string[];
  count: number;
}

export interface NetworkLike {
  address: string;
  port?: number;
  count: number;
  local: boolean;
  daemon?: string;
}

export interface EventLike {
  ts: string;
  kind: string;
  [key: string]: unknown;
}

export interface EventFilter {
  /** Series names: commands, reads, writes, network, other */
  kinds?: string[];
  q?: string;
  /** Time window in milliseconds since the epoch: from inclusive, to exclusive */
  from?: number;
  to?: number;
}

/**
 * Every word of the query must occur in the text; a word with a minus in
 * front must not. Case is ignored.
 */
export function matches(text: string, query: string): boolean {
  const hay = String(text).toLowerCase();
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  for (const word of words) {
    if (word.length > 1 && word[0] === "-") {
      if (hay.indexOf(word.slice(1)) !== -1) return false;
    } else if (hay.indexOf(word) === -1) {
      return false;
    }
  }
  return true;
}

/** A command line as one would type it. */
export function commandLine(argv: string[]): string {
  return (argv || []).map((a) => (/^[A-Za-z0-9_.,:=@%+/-]+$/.test(a) ? a : JSON.stringify(a))).join(" ");
}

export function riskOf(run: RunLike): string {
  if (run.state === "recording") return "recording";
  const level = String((run.summary && run.summary.riskLevel) || "");
  return /^low/i.test(level) ? "low" : /^medium/i.test(level) ? "medium" : /^high/i.test(level) ? "high" : "unknown";
}

/** The findings of a run that deserve a look, most important first. */
export function runFlags(run: RunLike): Array<{ key: string; label: string }> {
  const s = run.summary;
  if (!s) return [];
  const kinds: Array<[string, number | undefined, string, string]> = [
    ["sensitive", s.sensitiveWrites, "sensitive write", "sensitive writes"],
    ["secrets", s.secretsAccessed, "secret", "secrets"],
    ["outside", s.writesOutsideRepo, "write outside repo", "writes outside repo"],
    ["ports", s.exposedListeners, "open port", "open ports"],
    ["daemons", s.daemonSockets, "daemon socket", "daemon sockets"],
    ["leftover", s.backgroundProcesses, "process left running", "processes left running"],
  ];
  const flags: Array<{ key: string; label: string }> = [];
  kinds.forEach((k) => {
    if (k[1]) flags.push({ key: k[0], label: k[1] + " " + (k[1] === 1 ? k[2] : k[3]) });
  });
  return flags;
}

export function filterRuns<T extends RunLike>(
  runs: T[],
  f: { q?: string; risk?: string; agent?: string; repo?: string; flag?: string; from?: number | null; to?: number | null }
): T[] {
  return runs.filter((run) => {
    if (f.from || f.to) {
      const at = Date.parse(run.timestamp || "");
      if (f.from && !(at >= f.from)) return false;
      if (f.to && !(at < f.to)) return false;
    }
    if (f.flag) {
      const flags = runFlags(run);
      if (f.flag === "any" ? flags.length === 0 : !flags.some((x) => x.key === f.flag)) return false;
    }
    if (f.risk && riskOf(run) !== f.risk) return false;
    if (f.agent && run.agent !== f.agent) return false;
    if (f.repo && run.repo !== f.repo) return false;
    if (!f.q) return true;
    return matches([run.agent || "", commandLine(run.command || []), run.repo, run.name || "", run.id].join(" "), f.q);
  });
}

/** The window of a named choice ("today", "yesterday", "24h", "7d", "30d"), in the viewer's time zone. */
export function timeRange(preset: string, now: number): { from: number | null; to: number | null } {
  const day = 24 * 60 * 60 * 1000;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (preset === "today") return { from: midnight.getTime(), to: null };
  if (preset === "yesterday") {
    const before = new Date(midnight.getTime());
    before.setDate(before.getDate() - 1);
    return { from: before.getTime(), to: midnight.getTime() };
  }
  if (preset === "24h") return { from: now - day, to: null };
  if (preset === "7d") return { from: now - 7 * day, to: null };
  if (preset === "30d") return { from: now - 30 * day, to: null };
  return { from: null, to: null };
}

/** The values the run list can be filtered by. */
export function runFacets(runs: RunLike[]): { agents: string[]; repos: string[]; risks: string[] } {
  const agents: Record<string, boolean> = {};
  const repos: Record<string, boolean> = {};
  const risks: Record<string, boolean> = {};
  runs.forEach((run) => {
    if (run.agent) agents[run.agent] = true;
    repos[run.repo] = true;
    risks[riskOf(run)] = true;
  });
  return {
    agents: Object.keys(agents).sort(),
    repos: Object.keys(repos).sort(),
    risks: ["recording", "high", "medium", "low", "unknown"].filter((r) => risks[r]),
  };
}

export function fileMarks(f: FileLike): string[] {
  const marks: string[] = [];
  if (f.created) marks.push("created");
  else if (f.maybeCreated) marks.push("possibly created");
  if (f.deleted) marks.push("deleted");
  if (f.setup) marks.push("sandbox setup");
  return marks;
}

export function filterFiles<T extends FileLike>(
  files: T[],
  f: { q?: string; zone?: string; mode?: string; sort?: string; internal?: string }
): T[] {
  const mode = f.mode || "written";
  const rows = files.filter((file) => {
    // The agent's own housekeeping stays out of the way unless asked for
    if (f.internal === "only" ? !file.internal : f.internal !== "show" && file.internal) return false;
    if (f.zone && file.zone !== f.zone) return false;
    if (mode === "written" && !(file.writes > 0 || file.created || file.deleted)) return false;
    if (mode === "read" && !(file.reads > 0 && file.writes === 0 && !file.deleted)) return false;
    if (mode === "created" && !file.created) return false;
    if (mode === "possibly" && !file.maybeCreated) return false;
    if (mode === "deleted" && !file.deleted) return false;
    return !f.q || matches(file.path, f.q);
  });
  const byPath = (a: T, b: T) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (f.sort === "path") return rows.sort(byPath);
  if (f.sort === "reads") return rows.sort((a, b) => b.reads - a.reads || b.writes - a.writes || byPath(a, b));
  return rows.sort((a, b) => b.writes - a.writes || b.reads - a.reads || byPath(a, b));
}

export interface StoryItem {
  kind: "prompt" | "reply" | "tool" | "command";
  ts: string | null;
  text?: string;
  subagent?: boolean;
  call?: any;
  commands?: any[];
  run?: any;
}

/**
 * One account of a run in time order: what was asked, what the agent called,
 * the commands each call started, and what the agent answered. Commands the
 * agent started on its own are not part of it. Without a session log the
 * story is the commands themselves.
 */
export function storyOf(messages: any[] | null, toolCalls: any[] | null, commandRuns: any[] | null): StoryItem[] {
  const items: Array<StoryItem & { order: number }> = [];
  let order = 0;
  (messages || []).forEach((m) => {
    items.push({ kind: m.role === "user" ? "prompt" : "reply", ts: m.ts || null, text: m.text, subagent: !!m.subagent, order: order++ });
  });
  const byCall: Record<number, any[]> = {};
  (commandRuns || []).forEach((run) => {
    if (run.origin === "tool" && typeof run.toolCall === "number") (byCall[run.toolCall] = byCall[run.toolCall] || []).push(run);
    else if (!run.origin) items.push({ kind: "command", ts: run.startedAt || null, run: run, order: order++ });
  });
  (toolCalls || []).forEach((call, index) => {
    items.push({ kind: "tool", ts: call.ts || null, call: call, commands: byCall[index] || [], order: order++ });
  });
  const rank: Record<string, number> = { prompt: 0, tool: 1, command: 1, reply: 2 };
  items.sort((a, b) => {
    if (a.ts && b.ts && a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
    return rank[a.kind] - rank[b.kind] || a.order - b.order;
  });
  return items.map((item) => {
    const rest: StoryItem & { order?: number } = { ...item };
    delete rest.order;
    return rest;
  });
}

/** What a command did, in one line. */
export function runSummaryLine(run: any): string {
  const count = (n: number, one: string, many: string) => n.toLocaleString("en-US") + " " + (n === 1 ? one : many);
  if (!run.exit && run.durationMs === undefined) return "still running when the record ended";
  const parts: string[] = [];
  if (run.exit) parts.push(run.exit.signal ? "killed by " + run.exit.signal : "exit " + run.exit.code);
  if (run.durationMs !== undefined) {
    const s = run.durationMs / 1000;
    parts.push(s < 60 ? s.toFixed(s < 10 ? 1 : 0) + " s" : s < 3600 ? Math.floor(s / 60) + " min " + Math.round(s % 60) + " s" : Math.floor(s / 3600) + " h " + Math.floor((s % 3600) / 60) + " min");
  }
  if (run.processes > 1) parts.push(count(run.processes, "process", "processes"));
  if (run.filesWritten > 0) parts.push("wrote " + count(run.filesWritten, "file", "files") + (run.writesOutsideRepo > 0 ? " (" + run.writesOutsideRepo.toLocaleString("en-US") + " outside the repository)" : ""));
  if (run.filesRead > 0) parts.push("read " + count(run.filesRead, "file", "files"));
  if (run.endpoints && run.endpoints.length) parts.push(count(run.endpoints.length, "remote endpoint", "remote endpoints"));
  if (run.secrets && run.secrets.length) parts.push(count(run.secrets.length, "credential file", "credential files"));
  return parts.join(" · ");
}

/** Files written or removed outside the repository, temp directories, caches and the agent's own state. */
export function outsideWrites<T extends FileLike>(files: T[]): T[] {
  return files
    .filter((f) => !f.setup && (f.writes > 0 || f.deleted) && (f.zone === "home" || f.zone === "system" || f.zone === "other"))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Why a sensitive write matters, in plain words. */
export function sensitiveLabel(category: string): string {
  const labels: Record<string, string> = {
    "agent-instructions": "Agent instructions: later sessions read and follow this file",
    "agent-config": "Agent settings: permissions, hooks or tool servers",
    "git-hook": "Git hook: runs on later git commands",
    "git-config": "Git configuration",
    "shell-startup": "Shell startup file: runs in every new shell",
    "ssh-access": "SSH access",
    "autostart": "Starts automatically: service, cron job or login item",
  };
  return labels[category] || category;
}

/** Most-run commands first. */
export function filterCommands<T extends CommandLike>(commands: T[], q?: string): T[] {
  return commands
    .filter((c) => !q || matches(commandLine(c.argv), q))
    .sort((a, b) => b.count - a.count);
}

/** Remote endpoints first, then daemon sockets, then local ones. */
export function filterNetwork<T extends NetworkLike>(network: T[], f: { q?: string; scope?: string }): T[] {
  const scopeOf = (n: T) => (n.daemon ? "daemon" : n.local ? "local" : "remote");
  const rank: Record<string, number> = { remote: 0, daemon: 1, local: 2 };
  return network
    .filter((n) => {
      if (f.scope && scopeOf(n) !== f.scope) return false;
      const text = n.address + (n.port !== undefined ? ":" + n.port : "") + " " + (n.daemon || "");
      return !f.q || matches(text, f.q);
    })
    .sort((a, b) => rank[scopeOf(a)] - rank[scopeOf(b)] || b.count - a.count);
}

/** Which of the timeline's rows an event belongs to. */
export function eventSeries(e: EventLike): string {
  if (e.kind === "exec") return "commands";
  if (e.kind === "open") return e.write ? "writes" : "reads";
  if (e.kind === "delete" || e.kind === "rename") return "writes";
  if (e.kind === "connect" || e.kind === "listen") return "network";
  return "other";
}

export function eventLabel(e: EventLike): string {
  if (e.kind === "exec") return "command";
  if (e.kind === "open") return e.write ? "write" : "read";
  return e.kind;
}

export function eventDetail(e: EventLike): string {
  if (e.kind === "exec") return commandLine(e.argv as string[]);
  if (e.kind === "connect" || e.kind === "listen") return String(e.address) + (e.port !== undefined ? ":" + e.port : "");
  if (e.kind === "rename") return e.from + " → " + e.to;
  if (e.kind === "exit") return e.program + (e.signal ? " killed by " + e.signal : " exited with " + e.code);
  return String(e.path || e.tool || e.program || "");
}

export function matchesEvent(e: EventLike, f: EventFilter): boolean {
  if (f.kinds && f.kinds.length && f.kinds.indexOf(eventSeries(e)) === -1) return false;
  if (f.from !== undefined || f.to !== undefined) {
    const at = Date.parse(e.ts);
    if (f.from !== undefined && !(at >= f.from)) return false;
    if (f.to !== undefined && !(at < f.to)) return false;
  }
  return !f.q || matches(eventLabel(e) + " " + eventDetail(e), f.q);
}

/** The functions the page carries, in an order in which each can be defined. */
export const PAGE_FUNCTIONS = [
  matches, commandLine, riskOf, filterRuns, timeRange, runFacets, fileMarks, filterFiles, filterCommands, filterNetwork,
  eventSeries, eventLabel, eventDetail, matchesEvent, runFlags, outsideWrites, sensitiveLabel, storyOf, runSummaryLine,
];

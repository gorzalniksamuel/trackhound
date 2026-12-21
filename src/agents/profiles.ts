/**
 * Agent profiles
 * What Trackhound knows about each coding agent's command line: how
 * approvals and sandboxing are switched, and when the work leaves the
 * process tree that is being traced. One table, one algorithm.
 *
 * Sources: `--help` of Claude Code 2.1.353 and Codex CLI 0.179.0 (checked
 * locally) and the vendors' documentation as of 2026-12 for the others.
 * The command line is only the starting point: the session log and the
 * trace, where available, say what actually happened.
 */

import * as path from "path";

/** A command-line flag (optionally with a value) or an environment variable. */
export interface Match {
  flag?: string;
  env?: string;
  value?: RegExp;
}

export interface AgentProfile {
  id: string;
  name: string;
  binaries: string[];
  /** npm package names, for `npx <package>` */
  packages?: string[];
  defaults: { approvals: "ask" | "none"; sandbox: "on" | "off" };
  /** Nobody is asked and nothing decides in their place */
  bypass?: Match[];
  /** A classifier or reviewer model decides instead of a person */
  auto?: Match[];
  /** A person is asked (for agents that do not ask by default) */
  ask?: Match[];
  sandboxOn?: Match[];
  sandboxOff?: Match[];
  /** Work is executed somewhere the trace cannot see */
  elsewhere?: Array<Match & { why: string }>;
  /** Work is executed elsewhere unless one of these flags is given */
  elsewhereUnless?: { flags: string[]; why: string };
  /** Its sandbox is a container: sandboxed work leaves the process tree */
  containerSandbox?: boolean;
}

export interface Posture {
  agent: string;
  name: string;
  /** ask: a person approves; auto: a model approves; none: nothing is asked by default; bypassed: switched off */
  approvals: "ask" | "auto" | "none" | "bypassed";
  sandbox: "on" | "off";
  /** No person approves actions and no sandbox contains them */
  unattended: boolean;
  /** Reasons the traced process tree does not contain all of the work */
  elsewhere: string[];
  /** The flags and variables the above was read from */
  evidence: string[];
}

const YOLO: Match[] = [{ flag: "--yolo" }, { flag: "-y" }];
const NOT_FALSE = /^(?!false$|0$|off$|$).+/;

export const AGENT_PROFILES: AgentProfile[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    binaries: ["claude"],
    packages: ["@anthropic-ai/claude-code"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [
      { flag: "--dangerously-skip-permissions" },
      { flag: "--permission-mode", value: /^bypassPermissions$/ },
    ],
    auto: [{ flag: "--permission-mode", value: /^(auto|dontAsk)$/ }],
    elsewhere: [
      { flag: "--bg", why: "background sessions are run by a separate supervisor process" },
      { flag: "--cloud", why: "the session runs in a cloud environment, not on this machine" },
    ],
  },
  {
    id: "codex",
    name: "Codex CLI",
    binaries: ["codex"],
    packages: ["@openai/codex"],
    defaults: { approvals: "ask", sandbox: "on" },
    bypass: [
      { flag: "--dangerously-bypass-approvals-and-sandbox" },
      { flag: "--yolo" },
      { flag: "-a", value: /^never$/ },
      { flag: "--ask-for-approval", value: /^never$/ },
    ],
    auto: [{ flag: "--approve-for-me" }],
    sandboxOff: [
      { flag: "--dangerously-bypass-approvals-and-sandbox" },
      { flag: "--yolo" },
      { flag: "-s", value: /^danger-full-access$/ },
      { flag: "--sandbox", value: /^danger-full-access$/ },
    ],
    elsewhere: [
      { flag: "--cloud", why: "the task runs on Codex Cloud, not on this machine" },
      { flag: "--remote", why: "the session is attached to another app server, which does the work" },
    ],
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    binaries: ["gemini"],
    packages: ["@google/gemini-cli"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [...YOLO, { flag: "--approval-mode", value: /^yolo$/ }],
    auto: [{ flag: "--approval-mode", value: /^auto_edit$/ }],
    sandboxOn: [{ flag: "--sandbox" }, { flag: "-s" }, { env: "GEMINI_SANDBOX", value: NOT_FALSE }],
    containerSandbox: true,
  },
  {
    id: "opencode",
    name: "OpenCode",
    binaries: ["opencode"],
    packages: ["@opencode/cli", "opencode-ai"],
    defaults: { approvals: "none", sandbox: "off" },
    elsewhere: [{ flag: "--server", why: "tools run in the server the client connects to" }],
    elsewhereUnless: {
      flags: ["--standalone", "--server"],
      why: "tools run in OpenCode's shared background service, not in this process (use --standalone to keep them here)",
    },
  },
  {
    id: "copilot-cli",
    name: "GitHub Copilot CLI",
    binaries: ["copilot"],
    packages: ["@github/copilot"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [
      { flag: "--allow-all" },
      { flag: "--yolo" },
      { flag: "--allow-all-tools" },
      { env: "COPILOT_ALLOW_ALL", value: NOT_FALSE },
    ],
    sandboxOn: [{ flag: "--sandbox" }],
    sandboxOff: [{ flag: "--no-sandbox" }],
    elsewhere: [{ flag: "--connect", why: "the session runs in a cloud sandbox on GitHub" }],
  },
  {
    id: "aider",
    name: "Aider",
    binaries: ["aider"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [{ flag: "--yes-always" }, { flag: "--yes" }, { env: "AIDER_YES_ALWAYS", value: NOT_FALSE }],
  },
  {
    id: "amp",
    name: "Amp",
    binaries: ["amp"],
    packages: ["@sourcegraph/amp"],
    defaults: { approvals: "none", sandbox: "off" },
    elsewhere: [
      { flag: "--executor", value: /^(orb|runner:.*)$/, why: "the thread is executed by a cloud or remote runner" },
      { flag: "-ox", why: "the thread is executed in a cloud sandbox" },
    ],
  },
  {
    id: "goose",
    name: "Goose",
    binaries: ["goose"],
    defaults: { approvals: "none", sandbox: "off" },
    ask: [{ env: "GOOSE_MODE", value: /^(approve|smart_approve)$/ }],
  },
  {
    id: "grok-build",
    name: "Grok Build / Cursor CLI",
    binaries: ["grok", "cursor-agent"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [
      { flag: "--always-approve" },
      { flag: "--yolo" },
      { flag: "--dangerously-skip-permissions" },
      { flag: "--force" },
    ],
    sandboxOn: [{ flag: "--sandbox", value: /^(?!off$).+/ }, { env: "GROK_SANDBOX", value: /^(?!off$).+/ }],
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    binaries: ["qwen"],
    packages: ["@qwen-code/qwen-code"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [...YOLO, { flag: "--approval-mode", value: /^yolo$/ }],
    sandboxOn: [{ flag: "--sandbox" }, { flag: "-s" }, { env: "QWEN_SANDBOX", value: NOT_FALSE }],
    containerSandbox: true,
  },
  {
    id: "droid",
    name: "Factory Droid",
    binaries: ["droid"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: [{ flag: "--skip-permissions-unsafe" }],
    auto: [{ flag: "--auto" }],
  },
  {
    id: "crush",
    name: "Crush",
    binaries: ["crush"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: YOLO,
  },
  {
    id: "cline",
    name: "Cline CLI",
    binaries: ["cline"],
    defaults: { approvals: "ask", sandbox: "off" },
    bypass: YOLO,
  },
];

const PACKAGE_RUNNERS = new Set(["npx", "bunx", "pnpx"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/**
 * The agent a command starts, looking through `npx`, `env` and `sh -c`.
 * Only the program position counts: an agent's name in an argument is not it.
 */
export function detectAgent(argv: string[]): AgentProfile | null {
  if (argv.length === 0) return null;
  const program = path.basename(argv[0]);

  const direct = AGENT_PROFILES.find((p) => p.binaries.includes(program));
  if (direct) return direct;

  if (PACKAGE_RUNNERS.has(program)) {
    const pkg = argv.slice(1).find((a) => !a.startsWith("-"));
    if (!pkg) return null;
    const name = pkg.replace(/(?!^)@[^/]*$/, ""); // drop a trailing @version
    return AGENT_PROFILES.find((p) => p.packages?.includes(name) || p.binaries.includes(name)) ?? null;
  }
  if (program === "env") {
    const rest = argv.slice(1).filter((a) => !a.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(a));
    return detectAgent(rest);
  }
  if (SHELLS.has(program) && argv[1] === "-c" && argv[2]) {
    return detectAgent(argv[2].trim().split(/\s+/));
  }
  if (argv.length === 1 && /\s/.test(argv[0])) {
    return detectAgent(argv[0].trim().split(/\s+/));
  }
  return null;
}

/** The value given to each flag: `--flag value`, `--flag=value`, or "" when bare. */
function flagValues(argv: string[]): Map<string, string[]> {
  const flags = new Map<string, string[]>();
  const add = (flag: string, value: string) => flags.set(flag, [...(flags.get(flag) ?? []), value]);

  argv.forEach((arg, i) => {
    if (!arg.startsWith("-")) return;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      add(arg.slice(0, eq), arg.slice(eq + 1));
      return;
    }
    const next = argv[i + 1];
    add(arg, next !== undefined && !next.startsWith("-") ? next : "");
  });
  return flags;
}

export function assessPosture(
  profile: AgentProfile,
  argv: string[],
  env: Record<string, string | undefined> = {}
): Posture {
  // A shell command line given as one string is split so its flags are seen
  const words = argv.flatMap((a) => (/\s/.test(a) ? a.trim().split(/\s+/) : [a]));
  const flags = flagValues(words);
  const evidence: string[] = [];

  const hit = (m: Match): string | null => {
    if (m.flag) {
      const values = flags.get(m.flag);
      if (!values) return null;
      if (!m.value) return m.flag;
      const value = values.find((v) => m.value!.test(v));
      return value === undefined ? null : `${m.flag} ${value}`;
    }
    if (m.env) {
      const value = env[m.env];
      if (value === undefined) return null;
      return !m.value || m.value.test(value) ? `${m.env}=${value}` : null;
    }
    return null;
  };
  const any = (matches: Match[] | undefined): boolean => {
    const found = (matches ?? []).map(hit).filter((h): h is string => h !== null);
    for (const f of found) if (!evidence.includes(f)) evidence.push(f);
    return found.length > 0;
  };

  let approvals: Posture["approvals"] = profile.defaults.approvals;
  if (any(profile.ask)) approvals = "ask";
  if (any(profile.auto)) approvals = "auto";
  if (any(profile.bypass)) approvals = "bypassed";

  let sandbox: Posture["sandbox"] = profile.defaults.sandbox;
  if (any(profile.sandboxOn)) sandbox = "on";
  if (any(profile.sandboxOff)) sandbox = "off";

  const elsewhere: string[] = [];
  for (const e of profile.elsewhere ?? []) {
    if (any([e])) elsewhere.push(e.why);
  }
  if (profile.elsewhereUnless && !profile.elsewhereUnless.flags.some((f) => flags.has(f))) {
    elsewhere.push(profile.elsewhereUnless.why);
  }
  if (profile.containerSandbox && sandbox === "on") {
    elsewhere.push("its sandbox is a container: sandboxed work runs under the container runtime, outside the traced process tree");
  }

  return {
    agent: profile.id,
    name: profile.name,
    approvals,
    sandbox,
    unattended: (approvals === "bypassed" || approvals === "none") && sandbox === "off",
    elsewhere,
    evidence,
  };
}

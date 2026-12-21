/**
 * Session logs
 * Coding agents keep their own record of each session: the tools the model
 * called and the permission settings in force. Trackhound finds that file
 * through the trace (the agent wrote it during the run) and reads it, so
 * the report can show what the agent says it did next to what the kernel
 * saw it do.
 *
 * Formats verified against real files: Claude Code 2.1.353, Codex CLI 0.179.0.
 */

export type SessionLogFormat = "claude-code" | "codex";

export interface ToolCall {
  /** ISO timestamp, when the log has one */
  ts: string | null;
  tool: string;
  /** What it acted on: the command, the file, or the arguments */
  detail: string;
  failed: boolean;
  /** How it was approved, as the agent recorded it */
  decision?: string;
  sandboxed?: boolean;
  /** Called by a sub-agent rather than the main conversation */
  subagent?: boolean;
}

export interface SessionSettings {
  approvals?: string;
  sandbox?: string;
  network?: string;
  model?: string;
}

export interface SessionLog {
  format: SessionLogFormat;
  toolCalls: ToolCall[];
  /** The settings the session actually ran with, per the agent */
  settings: SessionSettings;
}

const DETAIL_LIMIT = 200;

const FORMATS: Array<{ format: SessionLogFormat; pattern: RegExp }> = [
  { format: "claude-code", pattern: /\/projects\/[^/]+\/[0-9a-f-]{8,}(\/subagents\/[^/]+)?\.jsonl$/ },
  { format: "codex", pattern: /\/sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[^/]+\.jsonl$/ },
];

/** Which agent's session log a written file is, judged by its path alone. */
export function sessionLogFormat(filePath: string): SessionLogFormat | null {
  return FORMATS.find((f) => f.pattern.test(filePath))?.format ?? null;
}

export function parseSessionLog(format: SessionLogFormat, text: string): SessionLog {
  const lines: any[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value)) lines.push(value);
    } catch {
      // a line still being written, or not JSON: skip it
    }
  }
  return format === "claude-code" ? parseClaude(lines) : parseCodex(lines);
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > DETAIL_LIMIT ? flat.slice(0, DETAIL_LIMIT) + "…" : flat;
}

/** The most telling argument of a tool call, or all of them. */
function describeInput(input: any): string {
  if (typeof input === "string") return clip(input);
  if (!input || typeof input !== "object") return "";
  for (const key of ["command", "cmd", "file_path", "path", "url", "pattern", "query"]) {
    const value = input[key];
    if (typeof value === "string") return clip(value);
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) return clip(value.join(" "));
  }
  return clip(JSON.stringify(input));
}

function parseClaude(lines: any[]): SessionLog {
  const toolCalls: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();
  const settings: SessionSettings = {};

  for (const line of lines) {
    if (typeof line.permissionMode === "string") settings.approvals = line.permissionMode;
    const content = line.message?.content;
    if (!Array.isArray(content)) continue;

    if (line.type === "assistant") {
      for (const block of content) {
        if (block?.type !== "tool_use" || byId.has(block.id)) continue;
        const call: ToolCall = {
          ts: line.timestamp ?? null,
          tool: String(block.name),
          detail: describeInput(block.input),
          failed: false,
        };
        if (line.isSidechain) call.subagent = true;
        byId.set(block.id, call);
        toolCalls.push(call);
      }
    } else if (line.type === "user") {
      for (const block of content) {
        const call = block?.type === "tool_result" ? byId.get(block.tool_use_id) : undefined;
        if (!call) continue;
        if (block.is_error) call.failed = true;
        const d = line.permissionDecision;
        if (d?.decision) call.decision = `${d.decision} (${d.reasonType ?? d.source ?? "unknown"})`;
        if (typeof line.sandboxed === "boolean") call.sandboxed = line.sandboxed;
      }
    }
  }
  return { format: "claude-code", toolCalls, settings };
}

/** A JavaScript string literal at the start of `src`, decoded; null if none. */
function leadingString(src: string): string | null {
  const m = /^\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/s.exec(src);
  if (!m) return null;
  const body = m[1].slice(1, -1);
  return body.replace(/\\(n|t|r|.)/gs, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c));
}

/** Codex's script tool calls nested tools as `tools.<name>(...)`. */
function unpackCodexScript(script: string): Array<{ tool: string; detail: string }> {
  const calls: Array<{ tool: string; detail: string }> = [];
  const pattern = /tools\.([A-Za-z_][\w]*)\(/g;
  let m: RegExpExecArray | null;

  while ((m = pattern.exec(script))) {
    const rest = script.slice(m.index + m[0].length);
    const tool = m[1];
    let detail: string | null = null;

    if (tool === "apply_patch") {
      const patch = leadingString(rest) ?? rest;
      const files = [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((f) => f[1].trim());
      if (files.length > 0) detail = files.join(", ");
    } else {
      const arg = /^\s*\{\s*(?:cmd|command)\s*:\s*/.exec(rest);
      if (arg) detail = leadingString(rest.slice(arg[0].length));
    }
    calls.push({ tool, detail: clip(detail ?? leadingString(rest) ?? rest.slice(0, DETAIL_LIMIT)) });
  }
  return calls;
}

function parseCodex(lines: any[]): SessionLog {
  const toolCalls: ToolCall[] = [];
  const byCallId = new Map<string, ToolCall[]>();
  const settings: SessionSettings = {};

  for (const line of lines) {
    const p = line.payload;
    if (!p || typeof p !== "object") continue;

    if (line.type === "turn_context") {
      if (p.approval_policy) settings.approvals = typeof p.approval_policy === "string" ? p.approval_policy : "granular";
      const sandbox = p.permission_profile?.file_system?.type ?? p.sandbox_policy?.type;
      if (sandbox) settings.sandbox = String(sandbox);
      if (p.permission_profile?.network) settings.network = String(p.permission_profile.network);
      if (p.model) settings.model = String(p.model);
      continue;
    }
    if (line.type !== "response_item") continue;

    const ts = line.timestamp ?? null;
    let calls: Array<{ tool: string; detail: string }> | null = null;

    if (p.type === "custom_tool_call") {
      const nested = typeof p.input === "string" ? unpackCodexScript(p.input) : [];
      calls = nested.length > 0 ? nested : [{ tool: String(p.name), detail: describeInput(p.input) }];
    } else if (p.type === "function_call") {
      let args: any = p.arguments;
      try {
        args = JSON.parse(p.arguments);
      } catch {
        // keep the raw string
      }
      calls = [{ tool: String(p.name), detail: describeInput(args) }];
    } else if (p.type === "local_shell_call") {
      calls = [{ tool: "local_shell", detail: describeInput(p.action) }];
    } else if (typeof p.type === "string" && p.type.endsWith("_output") && p.call_id) {
      const text = Array.isArray(p.output)
        ? p.output.map((o: any) => o?.text ?? "").join("")
        : typeof p.output === "string" ? p.output : "";
      if (/^Script failed/.test(text)) for (const c of byCallId.get(p.call_id) ?? []) c.failed = true;
      continue;
    }

    if (calls) {
      const made = calls.map((c) => ({ ts, tool: c.tool, detail: c.detail, failed: false }));
      toolCalls.push(...made);
      if (p.call_id) byCallId.set(p.call_id, made);
    }
  }
  return { format: "codex", toolCalls, settings };
}

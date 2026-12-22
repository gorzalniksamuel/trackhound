/**
 * Session logs
 * Coding agents keep their own record of each session: what the person
 * asked, what the model answered, the tools it called, the tokens it used
 * and the permission settings in force. Trackhound finds that file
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
  /** ISO timestamp of the line that logged the tool's result */
  endTs?: string;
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

export interface Message {
  ts: string | null;
  role: "user" | "assistant";
  /** Plain text, whitespace kept, cut to MESSAGE_LIMIT characters with "…" */
  text: string;
  subagent?: boolean;
}

/**
 * Tokens billed over the session. `input` is fresh input only: tokens read
 * from or written to the prompt cache are counted in their own fields.
 */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface SessionLog {
  format: SessionLogFormat;
  toolCalls: ToolCall[];
  /** What the person typed and what the agent replied, in log order */
  messages: Message[];
  /** Summed over the session; absent when the log has no token numbers */
  usage?: TokenUsage;
  /** The settings the session actually ran with, per the agent */
  settings: SessionSettings;
}

const DETAIL_LIMIT = 200;
export const MESSAGE_LIMIT = 4000;

const FORMATS: Array<{ format: SessionLogFormat; pattern: RegExp }> = [
  { format: "claude-code", pattern: /\/projects\/[^/]+\/[0-9a-f-]{8,}(\/subagents\/[^/]+)?\.jsonl$/ },
  { format: "codex", pattern: /\/sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[^/]+\.jsonl$/ },
];

/** Which agent's session log a written file is, judged by its path alone. */
export function sessionLogFormat(filePath: string): SessionLogFormat | null {
  return FORMATS.find((f) => f.pattern.test(filePath))?.format ?? null;
}

/**
 * `since` is epoch milliseconds. A resumed session's log starts with the
 * earlier conversation; with `since`, tool calls, messages and token counts
 * logged before it are left out, so a record shows only its own run.
 * Entries without a timestamp are kept.
 */
export function parseSessionLog(format: SessionLogFormat, text: string, since?: number): SessionLog {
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
  const before = (ts: unknown): boolean => {
    if (since === undefined || typeof ts !== "string") return false;
    const at = Date.parse(ts);
    return !Number.isNaN(at) && at < since;
  };
  return format === "claude-code" ? parseClaude(lines, before) : parseCodex(lines, before);
}

/** True when a line's timestamp is earlier than the start of the recorded run. */
type Before = (ts: unknown) => boolean;

function message(ts: unknown, role: Message["role"], raw: string): Message | null {
  const text = raw.trim();
  if (!text) return null;
  return {
    ts: typeof ts === "string" ? ts : null,
    role,
    text: text.length > MESSAGE_LIMIT ? text.slice(0, MESSAGE_LIMIT) + "…" : text,
  };
}

/** The text of a content array's text blocks; other blocks (tools, images) are dropped. */
function blockText(content: any[]): string {
  return content
    .filter((b) => typeof b?.text === "string" && /^(text|input_text|output_text)$/i.test(String(b.type)))
    .map((b) => b.text)
    .join("\n");
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Output the client writes into the conversation as a user turn without
 * marking it meta: shell and local-command output, task notifications.
 */
const CLAUDE_WRAPPER = /^<(local-command-[a-z]+|bash-[a-z]+|task-notification|system-reminder)>/;

/**
 * The prompt a Claude Code user line carries, or "" when the line was put
 * there by the client rather than typed.
 */
function claudePrompt(line: any): string {
  if (line.isMeta || line.isCompactSummary || line.isVisibleInTranscriptOnly) return "";
  if (line.promptSource === "system") return "";
  if (line.origin?.kind && line.origin.kind !== "human") return "";
  const content = line.message?.content;
  const text = (typeof content === "string" ? content : Array.isArray(content) ? blockText(content) : "").trim();
  if (CLAUDE_WRAPPER.test(text)) return "";
  // A slash command is logged wrapped in tags; show it the way it was typed
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
    return `${command[1].trim()} ${args ? args[1].trim() : ""}`;
  }
  return text;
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

function parseClaude(lines: any[], before: Before): SessionLog {
  const toolCalls: ToolCall[] = [];
  const messages: Message[] = [];
  const byId = new Map<string, ToolCall>();
  const settings: SessionSettings = {};
  const usage: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  // One API response is logged as several lines (one per content block),
  // each repeating the response's id and its full usage
  const counted = new Set<string>();
  let hasUsage = false;

  const say = (line: any, role: Message["role"], text: string) => {
    const m = before(line.timestamp) ? null : message(line.timestamp, role, text);
    if (!m) return;
    if (line.isSidechain) m.subagent = true;
    messages.push(m);
  };

  for (const line of lines) {
    if (typeof line.permissionMode === "string") settings.approvals = line.permissionMode;
    const content = line.message?.content;

    if (line.type === "user" && !(Array.isArray(content) && content.some((b) => b?.type === "tool_result"))) {
      say(line, "user", claudePrompt(line));
      continue;
    }
    if (!Array.isArray(content)) continue;

    if (line.type === "assistant") {
      // "<synthetic>" lines are written by the client itself, for instance
      // when an API call fails: no model ran and nothing was billed
      const real = line.message.model !== "<synthetic>" && !line.isApiErrorMessage;
      if (real && typeof line.message.model === "string") settings.model = line.message.model;
      const u = line.message.usage;
      const id = line.message.id;
      if (real && u && typeof u === "object" && !(typeof id === "string" && counted.has(id))) {
        if (typeof id === "string") counted.add(id);
        if (!before(line.timestamp)) {
          usage.input += count(u.input_tokens);
          usage.output += count(u.output_tokens);
          usage.cacheRead += count(u.cache_read_input_tokens);
          usage.cacheWrite += count(u.cache_creation_input_tokens);
          hasUsage = true;
        }
      }
      if (real) say(line, "assistant", blockText(content));

      for (const block of content) {
        if (block?.type !== "tool_use" || byId.has(block.id) || before(line.timestamp)) continue;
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
        if (typeof line.timestamp === "string") call.endTs = line.timestamp;
        if (block.is_error) call.failed = true;
        const d = line.permissionDecision;
        if (d?.decision) call.decision = `${d.decision} (${d.reasonType ?? d.source ?? "unknown"})`;
        if (typeof line.sandboxed === "boolean") call.sandboxed = line.sandboxed;
      }
    }
  }
  return { format: "claude-code", toolCalls, messages, settings, ...(hasUsage ? { usage } : {}) };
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

function parseCodex(lines: any[], before: Before): SessionLog {
  const toolCalls: ToolCall[] = [];
  const byCallId = new Map<string, ToolCall[]>();
  const settings: SessionSettings = {};
  // Codex logs each message twice: as a raw model item, where the context it
  // injects also has the user role, and as a completed-item event that only
  // covers what the person typed and the agent said. The events are the
  // cleaner source; the raw items are used when a log has no such events.
  const fromEvents: Message[] = [];
  const fromItems: Message[] = [];
  const usage: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let hasUsage = false;
  let lastTotal = "";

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
    if (line.type === "event_msg") {
      if (p.type === "item_completed" && Array.isArray(p.item?.content)) {
        const role = p.item.type === "UserMessage" ? "user" : p.item.type === "AgentMessage" ? "assistant" : null;
        const m = role && !before(line.timestamp) ? message(line.timestamp, role, blockText(p.item.content)) : null;
        if (m) fromEvents.push(m);
      } else if (p.type === "token_count" && p.info?.last_token_usage) {
        // Each event carries the latest call's tokens and a running total.
        // The per-call numbers are summed rather than taking the last total:
        // a forked session's total starts with its parent's tokens, and the
        // total has been seen to restart mid-session. An event repeating the
        // previous total is the same call logged again.
        const total = JSON.stringify(p.info.total_token_usage ?? null);
        const repeat = total === lastTotal && total !== "null";
        lastTotal = total;
        if (repeat || before(line.timestamp)) continue;
        const u = p.info.last_token_usage;
        // Codex counts cached tokens inside input_tokens; keep them apart
        usage.input += Math.max(0, count(u.input_tokens) - count(u.cached_input_tokens));
        usage.output += count(u.output_tokens);
        usage.cacheRead += count(u.cached_input_tokens);
        usage.cacheWrite += count(u.cache_write_input_tokens);
        hasUsage = true;
      }
      continue;
    }
    if (line.type !== "response_item") continue;

    const ts = line.timestamp ?? null;
    if (p.type === "message" && Array.isArray(p.content) && (p.role === "user" || p.role === "assistant")) {
      const text = blockText(p.content);
      // Injected context such as <environment_context> has the user role too
      const injected = p.role === "user" && /^\s*<[a-z_]+[ >]/.test(text);
      const m = injected || before(ts) ? null : message(ts, p.role, text);
      if (m) fromItems.push(m);
      continue;
    }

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
      for (const c of byCallId.get(p.call_id) ?? []) {
        if (typeof ts === "string") c.endTs = ts;
        if (/^Script failed/.test(text)) c.failed = true;
      }
      continue;
    }

    if (calls && !before(ts)) {
      const made = calls.map((c) => ({ ts, tool: c.tool, detail: c.detail, failed: false }));
      toolCalls.push(...made);
      if (p.call_id) byCallId.set(p.call_id, made);
    }
  }
  const messages = fromEvents.length > 0 ? fromEvents : fromItems;
  return { format: "codex", toolCalls, messages, settings, ...(hasUsage ? { usage } : {}) };
}

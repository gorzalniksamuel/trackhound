import { describe, it, expect } from "vitest";
import { detectAgent, assessPosture, AGENT_PROFILES } from "./agents/profiles.js";
import { parseSessionLog, sessionLogFormat } from "./agents/transcripts.js";

const posture = (argv: string[], env: Record<string, string> = {}) => {
  const profile = detectAgent(argv);
  if (!profile) throw new Error("not detected: " + argv.join(" "));
  return assessPosture(profile, argv, env);
};

describe("recognising the agent from the command", () => {
  it.each([
    [["claude", "-p", "hi"], "claude-code"],
    [["/home/u/.local/bin/codex", "exec", "x"], "codex"],
    [["gemini"], "gemini-cli"],
    [["npx", "-y", "@google/gemini-cli@latest", "-p", "x"], "gemini-cli"],
    [["npx", "@github/copilot"], "copilot-cli"],
    [["opencode", "run", "x"], "opencode"],
    [["aider", "--yes-always"], "aider"],
    [["amp", "-x", "x"], "amp"],
    [["goose", "run", "-t", "x"], "goose"],
    [["cursor-agent", "-p", "x"], "grok-build"],
    [["/bin/sh", "-c", "claude -p 'fix it'"], "claude-code"],
    [["env", "FOO=1", "codex", "exec", "x"], "codex"],
  ])("%j is %s", (argv, id) => {
    expect(detectAgent(argv as string[])?.id).toBe(id);
  });

  it("does not guess for unknown commands", () => {
    expect(detectAgent(["npm", "test"])).toBeNull();
    expect(detectAgent(["sh", "-c", "echo claude"])).toBeNull();
  });

  it("gives every profile a distinct id and at least one binary", () => {
    const ids = AGENT_PROFILES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of AGENT_PROFILES) expect(p.binaries.length).toBeGreaterThan(0);
  });
});

describe("permission and sandbox posture from the command line", () => {
  it("Claude Code asks by default and has no sandbox by default", () => {
    expect(posture(["claude", "-p", "x"])).toMatchObject({ approvals: "ask", sandbox: "off", unattended: false });
  });

  it("flags Claude Code with permissions bypassed, in both spellings", () => {
    for (const argv of [
      ["claude", "--dangerously-skip-permissions", "-p", "x"],
      ["claude", "--permission-mode", "bypassPermissions"],
      ["claude", "--permission-mode=bypassPermissions"],
    ]) {
      expect(posture(argv)).toMatchObject({ approvals: "bypassed", sandbox: "off", unattended: true });
    }
  });

  it("treats a classifier deciding instead of a person as its own state", () => {
    expect(posture(["claude", "--permission-mode", "auto"]).approvals).toBe("auto");
    expect(posture(["codex", "--approve-for-me"]).approvals).toBe("auto");
  });

  it("Codex is sandboxed by default; the bypass flag removes approvals and sandbox together", () => {
    expect(posture(["codex", "exec", "x"])).toMatchObject({ sandbox: "on", unattended: false });
    expect(posture(["codex", "exec", "--dangerously-bypass-approvals-and-sandbox", "x"])).toMatchObject({
      approvals: "bypassed", sandbox: "off", unattended: true,
    });
    expect(posture(["codex", "-s", "danger-full-access", "-a", "never"])).toMatchObject({
      approvals: "bypassed", sandbox: "off", unattended: true,
    });
    expect(posture(["codex", "-a", "never"])).toMatchObject({ approvals: "bypassed", sandbox: "on", unattended: false });
  });

  it("reads Gemini's yolo mode and sandbox from flags and environment", () => {
    expect(posture(["gemini", "--yolo"])).toMatchObject({ approvals: "bypassed", sandbox: "off", unattended: true });
    expect(posture(["gemini", "--approval-mode", "yolo"]).unattended).toBe(true);
    expect(posture(["gemini", "--yolo", "--sandbox"])).toMatchObject({ sandbox: "on", unattended: false });
    expect(posture(["gemini", "--yolo"], { GEMINI_SANDBOX: "docker" }).sandbox).toBe("on");
    expect(posture(["gemini", "--yolo"], { GEMINI_SANDBOX: "false" }).sandbox).toBe("off");
  });

  it("knows which agents run without approval or sandbox out of the box", () => {
    for (const argv of [["amp", "-x", "x"], ["goose", "run"], ["opencode", "--standalone"]]) {
      expect(posture(argv)).toMatchObject({ approvals: "none", sandbox: "off", unattended: true });
    }
    expect(posture(["goose", "run"], { GOOSE_MODE: "approve" })).toMatchObject({ approvals: "ask", unattended: false });
  });

  it("reads bypass switches set through the environment", () => {
    expect(posture(["copilot"], { COPILOT_ALLOW_ALL: "true" }).approvals).toBe("bypassed");
    expect(posture(["aider"], { AIDER_YES_ALWAYS: "1" }).approvals).toBe("bypassed");
  });

  it("says what its conclusion is based on", () => {
    expect(posture(["claude", "--dangerously-skip-permissions"]).evidence).toContain("--dangerously-skip-permissions");
    expect(posture(["copilot"], { COPILOT_ALLOW_ALL: "true" }).evidence).toContain("COPILOT_ALLOW_ALL=true");
  });
});

describe("work that happens outside the traced process", () => {
  it("warns when the work is sent to a cloud or remote executor", () => {
    expect(posture(["codex", "exec", "--cloud", "x"]).elsewhere).toHaveLength(1);
    expect(posture(["amp", "--executor", "orb"]).elsewhere).toHaveLength(1);
    expect(posture(["amp", "--executor", "local"]).elsewhere).toEqual([]);
    expect(posture(["claude", "--bg", "x"]).elsewhere).toHaveLength(1);
  });

  it("warns that OpenCode runs tools in a shared background service unless told otherwise", () => {
    expect(posture(["opencode", "run", "x"]).elsewhere[0]).toMatch(/background service/);
    expect(posture(["opencode", "--standalone", "run", "x"]).elsewhere).toEqual([]);
  });

  it("warns that a container sandbox moves the work out of the trace", () => {
    expect(posture(["gemini"], { GEMINI_SANDBOX: "docker" }).elsewhere[0]).toMatch(/container/);
    expect(posture(["gemini"]).elsewhere).toEqual([]);
  });
});

// Line shapes below are taken from real session files (Claude Code 2.1.353,
// Codex CLI 0.179.0) with the content replaced.
const CLAUDE = [
  { type: "session-owner", sessionId: "s" },
  { type: "user", timestamp: "2026-12-20T01:25:58.000Z", permissionMode: "default", message: { role: "user", content: "fix it" } },
  { type: "assistant", timestamp: "2026-12-20T01:26:05.280Z", isSidechain: false, message: { role: "assistant", content: [
    { type: "text", text: "Looking." },
    { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/calc.py" } },
  ] } },
  { type: "user", timestamp: "2026-12-20T01:26:05.326Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "..." }] },
    permissionDecision: { decision: "accept", source: "config", reasonType: "rule" } },
  { type: "assistant", timestamp: "2026-12-20T01:26:09.663Z", isSidechain: false, message: { content: [
    { type: "tool_use", id: "t2", name: "Bash", input: { command: "python3 -c 'print(1)'", description: "Run check" } },
  ] } },
  { type: "user", timestamp: "2026-12-20T01:26:09.900Z", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "boom", is_error: true }] },
    permissionDecision: { decision: "accept", source: "config", reasonType: "classifier" }, sandboxed: false },
  // The same call repeated in a request log line must not be counted twice
  { type: "api-request-blob", message: { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "x" } }] } },
  { type: "assistant", timestamp: "2026-12-20T01:26:11.000Z", isSidechain: true, message: { content: [
    { type: "tool_use", id: "t3", name: "mcp__github__create_issue", input: { title: "a".repeat(400) } },
  ] } },
].map((l) => JSON.stringify(l)).join("\n") + "\n{ truncated last line";

const CODEX = [
  { timestamp: "2026-12-20T01:41:37.624Z", type: "session_meta", payload: { id: "x", cwd: "/repo", cli_version: "0.179.0", originator: "codex_exec" } },
  { timestamp: "2026-12-20T01:41:39.161Z", type: "turn_context", payload: { approval_policy: "on-request", approvals_reviewer: "user",
    permission_profile: { type: "managed", file_system: { type: "restricted", entries: [] }, network: "restricted" }, model: "gpt-x" } },
  { timestamp: "2026-12-20T01:41:40.599Z", type: "response_item", payload: { type: "custom_tool_call", status: "completed", call_id: "c1", name: "exec",
    input: 'text(await tools.exec_command({cmd:"cat calc.py"}))\n' } },
  { timestamp: "2026-12-20T01:41:41.123Z", type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c1",
    output: [{ type: "input_text", text: "Script completed\nWall time 0.3 seconds\nOutput:\n" }] } },
  { timestamp: "2026-12-20T01:41:43.351Z", type: "response_item", payload: { type: "custom_tool_call", status: "completed", call_id: "c2", name: "exec",
    input: 'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: calc.py\\n@@\\n-a\\n+b\\n*** End Patch")); text(await tools.exec_command({cmd:"python3 -c \'print(1)\'"}))\n' } },
  { timestamp: "2026-12-20T01:41:43.667Z", type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c2",
    output: [{ type: "input_text", text: "Script failed\n" }] } },
  { timestamp: "2026-12-20T01:41:44.000Z", type: "response_item", payload: { type: "function_call", call_id: "c3", name: "shell", arguments: '{"command":["ls","-la"]}' } },
  { timestamp: "2026-12-20T01:41:44.100Z", type: "response_item", payload: { type: "message", role: "assistant", content: [] } },
].map((l) => JSON.stringify(l)).join("\n");

describe("reading the agent's own session log", () => {
  it("recognises a session log by where the agent wrote it", () => {
    expect(sessionLogFormat("/home/u/.claude/projects/-home-u-proj/56eb61e0-fbca-4305-9306-c480cd5d0a5a.jsonl")).toBe("claude-code");
    expect(sessionLogFormat("/home/u/.claude/projects/-p/56eb61e0/subagents/agent-a1.jsonl")).toBe("claude-code");
    expect(sessionLogFormat("/home/u/.codex/sessions/2026/12/20/rollout-2026-12-20T01-41-36-01a2.jsonl")).toBe("codex");
    expect(sessionLogFormat("/alt/codex-home/sessions/2026/12/20/rollout-2026-12-20T01-41-36-01a2.jsonl")).toBe("codex");
    expect(sessionLogFormat("/home/u/.claude/history.jsonl")).toBeNull();
    expect(sessionLogFormat("/home/u/proj/data.jsonl")).toBeNull();
  });

  it("lists Claude Code's tool calls once each, in order, with what they acted on", () => {
    const log = parseSessionLog("claude-code", CLAUDE);
    expect(log.toolCalls.map((c) => [c.tool, c.detail.slice(0, 30)])).toEqual([
      ["Read", "/repo/calc.py"],
      ["Bash", "python3 -c 'print(1)'"],
      ["mcp__github__create_issue", '{"title":"aaaaaaaaaaaaaaaaaaaa'],
    ]);
    expect(log.toolCalls[2].detail.length).toBeLessThanOrEqual(201);
  });

  it("attaches Claude Code's permission decision, sandbox state and failure to each call", () => {
    const [read, bash, mcp] = parseSessionLog("claude-code", CLAUDE).toolCalls;
    expect(read).toMatchObject({ decision: "accept (rule)", failed: false });
    expect(bash).toMatchObject({ decision: "accept (classifier)", sandboxed: false, failed: true, ts: "2026-12-20T01:26:09.663Z" });
    expect(mcp.subagent).toBe(true);
  });

  it("reports the permission mode the Claude Code session actually ran in", () => {
    expect(parseSessionLog("claude-code", CLAUDE).settings).toEqual({ approvals: "default" });
  });

  it("unpacks the tools Codex calls from inside its script tool", () => {
    const log = parseSessionLog("codex", CODEX);
    expect(log.toolCalls.map((c) => [c.tool, c.detail, c.failed])).toEqual([
      ["exec_command", "cat calc.py", false],
      ["apply_patch", "calc.py", true],
      ["exec_command", "python3 -c 'print(1)'", true],
      ["shell", "ls -la", false],
    ]);
  });

  it("reports the approval policy and sandbox Codex actually applied", () => {
    expect(parseSessionLog("codex", CODEX).settings).toEqual({
      approvals: "on-request", sandbox: "restricted", network: "restricted", model: "gpt-x",
    });
  });

  it("survives empty and malformed logs", () => {
    expect(parseSessionLog("codex", "").toolCalls).toEqual([]);
    expect(parseSessionLog("claude-code", "not json\n{}\n[1,2]\nnull").toolCalls).toEqual([]);
  });

  it("survives empty and malformed logs for messages and usage too", () => {
    const log = parseSessionLog("claude-code", "not json\n{}\n[1,2]\nnull");
    expect(log.messages).toEqual([]);
    expect(log.usage).toBeUndefined();
  });
});

// Shapes verified against real files (Claude Code 2.1.353+, Codex CLI 0.179.0+), content synthetic.
const jsonl = (lines: object[]) => lines.map((l) => JSON.stringify(l)).join("\n");
const usage = (i: number, o: number, r: number, w: number) =>
  ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: r, cache_creation_input_tokens: w, service_tier: "standard" });

const CLAUDE_STORY = jsonl([
  { type: "user", timestamp: "2026-12-20T09:00:00.000Z", isSidechain: false, promptSource: "typed", origin: { kind: "human" },
    message: { role: "user", content: "old question" } },
  { type: "assistant", timestamp: "2026-12-20T09:00:05.000Z", isSidechain: false,
    message: { id: "msg_old", role: "assistant", model: "claude-old-1", usage: usage(1000, 1000, 1000, 1000),
      content: [{ type: "text", text: "old answer" }] } },
  { type: "user", timestamp: "2026-12-20T09:00:06.000Z", isCompactSummary: true, isVisibleInTranscriptOnly: true,
    message: { role: "user", content: "summary of the earlier conversation" } },
  { type: "user", timestamp: "2026-12-20T10:00:00.000Z", isSidechain: false, promptSource: "typed", origin: { kind: "human" },
    message: { role: "user", content: "  add a test\n\nfor  parse()  " } },
  { type: "user", timestamp: "2026-12-20T10:00:00.100Z", isMeta: true, message: { role: "user", content: "<system-reminder>be careful</system-reminder>" } },
  { type: "user", timestamp: "2026-12-20T10:00:00.200Z", isMeta: true, message: { role: "user", content: [{ type: "text", text: "skill instructions" }] } },
  // One API response split over three lines: same message id, same usage on each
  { type: "assistant", timestamp: "2026-12-20T10:00:03.000Z", isSidechain: false,
    message: { id: "msg_1", role: "assistant", model: "claude-test-1", usage: usage(2, 100, 5000, 300), content: [{ type: "thinking", thinking: "hm" }] } },
  { type: "assistant", timestamp: "2026-12-20T10:00:04.000Z", isSidechain: false,
    message: { id: "msg_1", role: "assistant", model: "claude-test-1", usage: usage(2, 100, 5000, 300), content: [{ type: "text", text: "On it." }] } },
  { type: "assistant", timestamp: "2026-12-20T10:00:05.000Z", isSidechain: false,
    message: { id: "msg_1", role: "assistant", model: "claude-test-1", usage: usage(2, 100, 5000, 300),
      content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } },
  { type: "user", timestamp: "2026-12-20T10:00:09.500Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
  { type: "user", timestamp: "2026-12-20T10:00:10.000Z", promptSource: "system", origin: { kind: "task-notification" },
    message: { role: "user", content: "<task-notification>done</task-notification>" } },
  { type: "user", timestamp: "2026-12-20T10:00:11.000Z", message: { role: "user", content: "<local-command-stdout>Set model</local-command-stdout>" } },
  { type: "user", timestamp: "2026-12-20T10:00:12.000Z", origin: { kind: "human" },
    message: { role: "user", content: "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the diff</command-args>" } },
  { type: "assistant", timestamp: "2026-12-20T10:00:13.000Z", isSidechain: true,
    message: { id: "msg_2", role: "assistant", model: "claude-test-2", usage: usage(4, 50, 6000, 10), content: [{ type: "text", text: "Sub-agent reply" }] } },
  // What the client writes when the API call fails: not a reply, no real model, zero usage
  { type: "assistant", timestamp: "2026-12-20T10:00:14.000Z", isSidechain: false, isApiErrorMessage: true,
    message: { id: "err", role: "assistant", model: "<synthetic>", usage: usage(0, 0, 0, 0), content: [{ type: "text", text: "API Error" }] } },
  { type: "user", timestamp: "2026-12-20T10:00:15.000Z", origin: { kind: "human" },
    message: { role: "user", content: [{ type: "text", text: "look at this" }, { type: "image", source: {} }] } },
]);

const CODEX_STORY = jsonl([
  { timestamp: "2026-12-20T09:00:00.000Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", id: "u0", content: [{ type: "text", text: "old question", text_elements: [] }] } } },
  { timestamp: "2026-12-20T09:00:02.000Z", type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: 9000, cached_input_tokens: 8000, cache_write_input_tokens: 0, output_tokens: 90, total_tokens: 9090 },
    last_token_usage: { input_tokens: 9000, cached_input_tokens: 8000, cache_write_input_tokens: 0, output_tokens: 90, total_tokens: 9090 } } } },
  { timestamp: "2026-12-20T10:00:00.000Z", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "<permissions instructions>..." }] } },
  { timestamp: "2026-12-20T10:00:00.100Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>cwd</environment_context>" }] } },
  { timestamp: "2026-12-20T10:00:00.200Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "fix the bug" }] } },
  { timestamp: "2026-12-20T10:00:00.300Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", id: "u1", content: [{ type: "text", text: "fix the bug", text_elements: [] }] } } },
  { timestamp: "2026-12-20T10:00:01.000Z", type: "response_item", payload: { type: "function_call", call_id: "c1", name: "shell", arguments: '{"command":["ls"]}' } },
  { timestamp: "2026-12-20T10:00:02.500Z", type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "ok" } },
  { timestamp: "2026-12-20T10:00:03.000Z", type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: 10000, cached_input_tokens: 8600, cache_write_input_tokens: 0, output_tokens: 110, total_tokens: 10110 },
    last_token_usage: { input_tokens: 1000, cached_input_tokens: 600, cache_write_input_tokens: 0, output_tokens: 20, total_tokens: 1020 } } } },
  // The same count is sometimes logged again; it must not be added twice
  { timestamp: "2026-12-20T10:00:03.100Z", type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: 10000, cached_input_tokens: 8600, cache_write_input_tokens: 0, output_tokens: 110, total_tokens: 10110 },
    last_token_usage: { input_tokens: 1000, cached_input_tokens: 600, cache_write_input_tokens: 0, output_tokens: 20, total_tokens: 1020 } } } },
  { timestamp: "2026-12-20T10:00:03.200Z", type: "event_msg", payload: { type: "token_count", info: null } },
  { timestamp: "2026-12-20T10:00:04.000Z", type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Fixed." }] } },
  { timestamp: "2026-12-20T10:00:04.100Z", type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: "a1", phase: "final_answer", content: [{ type: "Text", text: "Fixed." }] } } },
  { timestamp: "2026-12-20T10:00:05.000Z", type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: 12000, cached_input_tokens: 10000, cache_write_input_tokens: 5, output_tokens: 140, total_tokens: 12140 },
    last_token_usage: { input_tokens: 2000, cached_input_tokens: 1400, cache_write_input_tokens: 5, output_tokens: 30, total_tokens: 2030 } } } },
]);

describe("the story of a session: what was asked, answered and spent", () => {
  it("lists what the person typed and what Claude Code replied, in order, leaving out injected and tool lines", () => {
    const log = parseSessionLog("claude-code", CLAUDE_STORY);
    expect(log.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "old question"],
      ["assistant", "old answer"],
      ["user", "add a test\n\nfor  parse()"],
      ["assistant", "On it."],
      ["user", "/review the diff"],
      ["assistant", "Sub-agent reply"],
      ["user", "look at this"],
    ]);
    expect(log.messages[3]).toEqual({ ts: "2026-12-20T10:00:04.000Z", role: "assistant", text: "On it." });
    expect(log.messages[5].subagent).toBe(true);
  });

  it("still reads the plain prompt and reply of the older fixture", () => {
    expect(parseSessionLog("claude-code", CLAUDE).messages).toEqual([
      { ts: "2026-12-20T01:25:58.000Z", role: "user", text: "fix it" },
      { ts: "2026-12-20T01:26:05.280Z", role: "assistant", text: "Looking." },
    ]);
  });

  it("cuts very long messages", () => {
    const long = jsonl([{ type: "user", timestamp: "2026-12-20T10:00:00.000Z", message: { role: "user", content: "x".repeat(5000) } }]);
    const [m] = parseSessionLog("claude-code", long).messages;
    expect(m.text).toBe("x".repeat(4000) + "…");
  });

  it("records when each tool's result came back", () => {
    expect(parseSessionLog("claude-code", CLAUDE).toolCalls.map((c) => c.endTs)).toEqual([
      "2026-12-20T01:26:05.326Z", "2026-12-20T01:26:09.900Z", undefined,
    ]);
    expect(parseSessionLog("codex", CODEX).toolCalls.map((c) => c.endTs)).toEqual([
      "2026-12-20T01:41:41.123Z", "2026-12-20T01:41:43.667Z", "2026-12-20T01:41:43.667Z", undefined,
    ]);
  });

  it("reports Claude Code's model, the last real one seen", () => {
    expect(parseSessionLog("claude-code", CLAUDE_STORY).settings.model).toBe("claude-test-2");
  });

  it("adds up Claude Code's tokens, counting a response split over several lines once", () => {
    expect(parseSessionLog("claude-code", CLAUDE_STORY).usage).toEqual({ input: 1006, output: 1150, cacheRead: 12000, cacheWrite: 1310 });
    expect(parseSessionLog("claude-code", CLAUDE).usage).toBeUndefined();
  });

  it("lists what the person typed and what Codex replied, without the injected context", () => {
    const log = parseSessionLog("codex", CODEX_STORY);
    expect(log.messages).toEqual([
      { ts: "2026-12-20T09:00:00.000Z", role: "user", text: "old question" },
      { ts: "2026-12-20T10:00:00.300Z", role: "user", text: "fix the bug" },
      { ts: "2026-12-20T10:00:04.100Z", role: "assistant", text: "Fixed." },
    ]);
  });

  it("falls back to Codex's raw message items when the log has no completed-item events", () => {
    const raw = jsonl([
      { timestamp: "2026-12-20T10:00:00.000Z", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "rules" }] } },
      { timestamp: "2026-12-20T10:00:00.100Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>cwd</environment_context>" }] } },
      { timestamp: "2026-12-20T10:00:00.200Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "fix the bug" }] } },
      { timestamp: "2026-12-20T10:00:04.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed." }] } },
    ]);
    expect(parseSessionLog("codex", raw).messages.map((m) => [m.role, m.text])).toEqual([["user", "fix the bug"], ["assistant", "Fixed."]]);
    expect(parseSessionLog("codex", CODEX).messages).toEqual([]);
  });

  it("adds up Codex's per-call token counts, with cached input kept apart from fresh input", () => {
    expect(parseSessionLog("codex", CODEX_STORY).usage).toEqual({ input: 2000, output: 140, cacheRead: 10000, cacheWrite: 5 });
    expect(parseSessionLog("codex", CODEX).usage).toBeUndefined();
  });

  it("shows only what happened since the recording started when a start time is given", () => {
    const since = Date.parse("2026-12-20T10:00:00.000Z");
    const claude = parseSessionLog("claude-code", CLAUDE_STORY, since);
    expect(claude.messages[0].text).toBe("add a test\n\nfor  parse()");
    expect(claude.messages.some((m) => m.text.startsWith("old"))).toBe(false);
    expect(claude.usage).toEqual({ input: 6, output: 150, cacheRead: 11000, cacheWrite: 310 });
    expect(claude.toolCalls).toHaveLength(1);
    expect(parseSessionLog("claude-code", CLAUDE_STORY, Date.parse("2026-12-20T10:00:06.000Z")).toolCalls).toEqual([]);

    const codex = parseSessionLog("codex", CODEX_STORY, since);
    expect(codex.messages.map((m) => m.text)).toEqual(["fix the bug", "Fixed."]);
    expect(codex.usage).toEqual({ input: 1000, output: 50, cacheRead: 2000, cacheWrite: 5 });
    expect(parseSessionLog("codex", CODEX_STORY, Date.parse("2026-12-20T10:00:02.000Z")).toolCalls).toEqual([]);
  });

  it("keeps entries that carry no timestamp when a start time is given", () => {
    const bare = jsonl([
      { type: "user", message: { role: "user", content: "hello" } },
      { type: "assistant", message: { id: "m", model: "claude-test-1", usage: usage(1, 2, 3, 4), content: [
        { type: "text", text: "hi" }, { type: "tool_use", id: "t", name: "Read", input: { file_path: "/a" } }] } },
    ]);
    const log = parseSessionLog("claude-code", bare, Date.now());
    expect(log.messages.map((m) => m.text)).toEqual(["hello", "hi"]);
    expect(log.toolCalls).toHaveLength(1);
    expect(log.usage).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
  });
});

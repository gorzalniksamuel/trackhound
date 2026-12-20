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
});

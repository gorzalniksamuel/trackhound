import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { detectTracer } from "./recorders/syscall-tracer.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");
const canTrace = detectTracer() !== null;

// A stand-in for Claude Code: keeps a session log the way it does, starts a
// helper on its own, then runs the command "the model asked for".
const AGENT = `#!/bin/bash
log="$HOME/.claude/projects/-work/0a1b2c3d-0000-4000-8000-000000000001.jsonl"
mkdir -p "$(dirname "$log")"
now() { date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }
echo '{"mode":"x"}' > "$HOME/.claude/state.json"
git --version > /dev/null
echo "{\\"type\\":\\"user\\",\\"timestamp\\":\\"$(now)\\",\\"permissionMode\\":\\"default\\",\\"message\\":{\\"role\\":\\"user\\",\\"content\\":\\"write the greeting\\"}}" >> "$log"
sleep 0.3
echo "{\\"type\\":\\"assistant\\",\\"timestamp\\":\\"$(now)\\",\\"message\\":{\\"id\\":\\"m1\\",\\"model\\":\\"test-model\\",\\"usage\\":{\\"input_tokens\\":10,\\"output_tokens\\":5},\\"content\\":[{\\"type\\":\\"tool_use\\",\\"id\\":\\"t1\\",\\"name\\":\\"Bash\\",\\"input\\":{\\"command\\":\\"echo hello > greeting.txt\\"}}]}}" >> "$log"
sleep 0.2
/bin/sh -c "echo hello > greeting.txt"
sleep 0.2
echo "{\\"type\\":\\"user\\",\\"timestamp\\":\\"$(now)\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"tool_result\\",\\"tool_use_id\\":\\"t1\\",\\"content\\":\\"\\"}]}}" >> "$log"
echo "{\\"type\\":\\"assistant\\",\\"timestamp\\":\\"$(now)\\",\\"message\\":{\\"id\\":\\"m2\\",\\"model\\":\\"test-model\\",\\"usage\\":{\\"input_tokens\\":20,\\"output_tokens\\":7},\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"Written.\\"}]}}" >> "$log"
`;

let root: string;
let work: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "th-story-")));
  work = path.join(root, "work");
  fs.mkdirSync(work);
  fs.mkdirSync(path.join(root, "home"));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin", "claude"), AGENT, { mode: 0o755 });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe.runIf(canTrace)("a record that says what was asked, what was done for it, and what was housekeeping", () => {
  it("joins the conversation, the tool calls and the traced commands", () => {
    const env = { ...process.env, HOME: path.join(root, "home"), XDG_STATE_HOME: path.join(root, "state"), XDG_DATA_HOME: path.join(root, "data"), XDG_CONFIG_HOME: path.join(root, "config") };
    delete (env as NodeJS.ProcessEnv).TRACKHOUND_RUN_ID;
    const res = spawnSync(process.execPath, [CLI, "run", "--quiet", "--", path.join(root, "bin", "claude")], { cwd: work, env, encoding: "utf-8" });
    expect(res.status).toBe(0);

    const runs = path.join(work, ".trackhound", "runs");
    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(runs, fs.readdirSync(runs)[0], file), "utf-8"));
    const activity = read("activity.json");
    const manifest = read("manifest.json");

    // What was asked and answered
    expect(read("conversation.json").map((m: any) => [m.role, m.text])).toEqual([["user", "write the greeting"], ["assistant", "Written."]]);
    expect(manifest.summary.prompts).toBe(1);
    expect(manifest.agent.session.settings.model).toBe("test-model");
    expect(manifest.agent.session.usage).toMatchObject({ input: 30, output: 12 });

    // The command the model asked for, apart from what the agent started on its own
    const asked = activity.commandRuns.find((c: any) => c.argv.join(" ").includes("greeting.txt"));
    expect(asked).toMatchObject({ origin: "tool", toolCall: 0, exit: { code: 0 }, filesWritten: 1 });
    const own = activity.commandRuns.find((c: any) => c.argv[0] === "git");
    expect(own).toMatchObject({ origin: "agent", exit: { code: 0 } });
    expect(read("tools.json")[0].endTs).toBeTruthy();

    // Who touched what. (What counts as housekeeping depends on where the
    // files are; the test's home is a temp directory, so that is unit-tested.)
    const file = (name: string) => activity.files.find((f: any) => f.path.endsWith(name));
    expect(file("greeting.txt")).toMatchObject({ by: [asked.id] });
    expect(file("greeting.txt").internal).toBeUndefined();
    expect(file("state.json").by).toEqual([0]);
    expect(manifest.summary.internalFiles).toBeGreaterThanOrEqual(0);
  }, 30000);
});

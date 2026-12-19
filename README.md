# Trackhound 🐕

> **Sniff out what your AI agent is doing.**

Know exactly what your AI agent did—before you review the diff.

[![CI](https://github.com/gorzalniksamuel/trackhound/actions/workflows/ci.yml/badge.svg)](https://github.com/gorzalniksamuel/trackhound/actions)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial-blue.svg)](LICENSE)

---

## Project status

Trackhound is early (v0.2.x). This is what the current release actually does:

| Area | Status |
|------|--------|
| Wrap any CLI command, pass its arguments through, return its exit code | ✅ Works |
| Run manifest, Markdown and HTML report, `list` / `report` | ✅ Works |
| File writes and deletes in recently changed, non-hidden paths | 🟡 Partial |
| `git diff` before and after the run (tracked files only) | 🟡 Partial |
| Secret detection (path patterns, on written files only) | 🟡 Partial |
| Network connections (machine-wide `lsof` polling, IPs only) | 🟡 Partial |
| File *reads*, commands run inside the agent, package installs | ❌ Not yet |
| Interactive terminal (PTY) capture and `terminal.cast` | ❌ Not yet |
| Policy enforcement (`warn` / `enforce`) | ❌ Not yet |
| `replay`, `compare`, TUI, MCP proxy | ❌ Not yet |

The sections below describe where the project is heading; anything not marked
as working above is roadmap.

---

## Why Trackhound?

AI coding agents are evolving from autocomplete into autonomous operators. You tell them "fix the bug," and they:

- Touch files you didn't expect
- Install dependencies without asking
- Call external APIs and domains
- Access secrets and credentials
- Run shell commands in your environment

**What Trackhound is built to track:**

- 📁 **Files touched** - Reads, writes, deletes across your repo
- 🖥️ **Commands run** - Shell executions with args and exit codes
- 📦 **Packages installed** - npm, pip, cargo, and more
- 🌐 **Network calls** - External domains and APIs contacted
- 🔐 **Secrets accessed** - .env, SSH keys, credentials
- 📝 **Git changes** - Complete before/after diffs
- ⚠️ **Risk analysis** - Behavioral anomalies and policy violations

---

## Quick Start

```bash
# Install
npm install -g trackhound

# Record a Codex session
trackhound run -- codex

# Record Claude Code
trackhound run -- claude

# View the report
trackhound report
```

---

## Example Report

*Target output — the current report covers the summary counts, warnings and git state.*

```
Run: fix-auth-bug
Agent: codex
Duration: 14m 22s
Risk Score: Medium ⚠️
Tracked By: Trackhound

Summary:
- Modified 6 files
- Ran 18 shell commands
- Installed 2 npm packages
- Contacted 4 external domains
- ⚠️ Read sensitive file: .env.local
- ✅ Tests passed

Notable Events:
🔴 [WARN] Agent read .env.local after task prompt did not mention secrets
🔴 [WARN] New dependency added: jsonwebtoken@latest
✅ [OK] Tests passed: npm test
✅ [OK] Final git diff limited to src/auth/* and package-lock.json
```

---

## Sniffing Out Agent Behavior

Like a bloodhound tracking a scent, **Trackhound follows the trail** your AI agent leaves behind:

- Which files were sniffed before the fix?
- What commands were run in the background?
- Where did the agent wander on the network?
- Did it dig into any secrets?

**Full trace visibility. No more blind trust.**

---

## Supported Agents

| Agent | Status | Notes |
|-------|--------|-------|
| [OpenAI Codex](https://github.com/openai/codex) | 🟡 Basic | Generic process wrapper |
| [Claude Code](https://github.com/anthropics/claude-code) | 🟡 Basic | Generic process wrapper; output is piped, not a PTY |
| [OpenCode](https://github.com/opencode-ai/opencode) | 🟡 Basic | Generic process wrapper |
| [OpenClaw](https://github.com/openclaw/openclaw) | 🟡 Basic | Parses output for delegated sub-agents (`--agent openclaw`) |
| Pipedream / Pi | 🔄 Planned | Via OpenClaw integration |
| Custom agents | 🟡 Basic | Any non-interactive CLI process |

---

## What's Recorded?

```
.trackhound/
└── runs/
    └── 2026-05-08T10-22-31_AbC123/
        ├── manifest.json       # Run metadata, summary, risk score
        ├── events.jsonl        # Time-ordered event stream
        ├── output.log          # Captured stdout / stderr
        ├── git-before.patch    # `git diff` before the run
        ├── git-after.patch     # `git diff` after the run
        ├── report.md           # Human-readable summary
        └── report.html         # HTML report
```

Planned: `terminal.cast`, file snapshots, `network.json`, `packages.json`.

---

## Features

*Design goals — see [Project status](#project-status) for what is implemented.*

- 🔍 **Universal Agent Support** - Works with any agent via process wrapper
- 📊 **Rich Reports** - Markdown, HTML, and terminal output
- 🔐 **Secret Detection** - Warns when agents access sensitive files
- 📈 **Risk Scoring** - Explainable, rule-based risk assessment
- 🎬 **Replay Mode** - Step through what the agent did
- 🔄 **Git Integration** - Pre/post snapshots and diff tracking
- 🛡️ **Policy Engine** - Optional blocking/warning for risky actions
- 🧩 **MCP Proxy** - Intercept and log MCP tool calls

---

## Policy Configuration

*Not enforced yet — the policy file format is still a draft.*

Create `.trackhound/policy.yml` to set boundaries:

```yaml
mode: warn  # off | record | warn | enforce

allowed_paths:
  - src/**
  - tests/**
  - package.json
  - package-lock.json

blocked_paths:
  - .env*
  - ~/.ssh/**
  - ~/.aws/**

groups:
  secrets:
    warn: true
  network:
    unknown_domains: warn
  packages:
    require_approval: true
    block_latest: true

commands:
  block:
    - "rm -rf /"
    - "curl * | sh"
  require_approval:
    - "npm install *"
    - "pip install *"
```

---

## Installation

```bash
# From npm (requires Node.js 20.19 or newer)
npm install -g trackhound

# From source
git clone https://github.com/gorzalniksamuel/trackhound.git
cd trackhound
npm install
npm run build
npm link
```

---

## CLI Usage

```
trackhound run -- <agent-command>    # Record a session
trackhound report [run-id]             # Generate report
trackhound list                        # List recorded runs
```

`replay` and `compare` exist as placeholders and are not implemented yet.

---

## Usage

```bash
# Record a session
trackhound run -- <command>

# Examples:
trackhound run -- codex
trackhound run -- claude
trackhound run --agent openclaw -- openclaw coding-agent
trackhound run -- npx opencode

# View reports
trackhound report              # Last run
trackhound report <run-id>     # Specific run
trackhound report --html       # Write the HTML report
trackhound report --json       # Print the manifest

# List runs
trackhound list
trackhound list --json
```

The agent's arguments are passed through unchanged and `trackhound run` exits
with the agent's exit code, so it can be dropped into scripts and CI.

---

## Architecture

*Target architecture; the PTY recorder, process monitor and network proxy are not wired in yet.*

Trackhound uses a lightweight supervisor process that wraps your agent:

```
trackhound run -- codex
      |
      v
+------------------+
|    Supervisor    |
+------------------+
  |        |        |        |        |
  v        v        v        v        v
 PTY   Process   Filesystem  Git    Network
Recorder Monitor  Monitor  Snapshotter  Proxy
```

**Key Components:**

- **Supervisor** - Owns the agent process tree
- **PTY Recorder** - Captures terminal I/O
- **Process Monitor** - Tracks spawned processes  
- **Filesystem Monitor** - Watches file reads/writes
- **Git Snapshotter** - Pre/post run state
- **Network Proxy** - Logs external connections
- **Policy Engine** - Evaluates and enforces rules
- **Trace Writer** - Streams events to disk

---

## Documentation

- [Architecture](./docs/architecture.md)
- [Policy Reference](./docs/policy.md)
- [Trace Format](./docs/trace-format.md)
- [Contributing](./CONTRIBUTING.md)

---

## Roadmap

- [x] MVP: Basic recording and reporting
- [ ] Policy engine with warn/block modes
- [ ] GitHub Action for PR audits
- [ ] Agent-specific adapters (Codex, Claude)
- [ ] MCP proxy support
- [ ] TUI session viewer
- [ ] Trace replay
- [ ] Team dashboards
- [ ] SARIF export
- [ ] OpenTelemetry integration

---

## Contributing

We welcome contributions! See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

---

## License

[PolyForm Noncommercial 1.0.0](LICENSE) © [Samuel Gorzalnik](https://github.com/gorzalniksamuel) — free for noncommercial use.

---

## Why "Trackhound"?

A **bloodhound** is a dog breed famous for its ability to follow a scent trail over great distances, even days old. 

**Trackhound** applies the same principle to AI agents:
- Follows the trail of what happened
- Sniffs out secrets and anomalies
- Tracks network connections
- Never loses the scent

> *"Like a bloodhound on the trail—Trackhound always knows where your agent has been."*

---

## Related

- [OpenAI Codex](https://github.com/openai/codex) - The agent we're tracking
- [Claude Code](https://github.com/anthropics/claude-code) - Another agent we follow
- [OpenClaw](https://github.com/openclaw/openclaw) - Local AI assistant platform
- [Model Context Protocol (MCP)](https://modelcontextprotocol.io) - Interoperability for agent tools

> *"Sniff out what your AI agent is doing."*

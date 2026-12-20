# Trackhound 🐕

> **Sniff out what your AI agent is doing.**

Know exactly what your AI agent did—before you review the diff.

[![CI](https://github.com/gorzalniksamuel/trackhound/actions/workflows/ci.yml/badge.svg)](https://github.com/gorzalniksamuel/trackhound/actions)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial-blue.svg)](LICENSE)

---

## Project status

Trackhound is early (v0.3). What it does today:

| Area | Status |
|------|--------|
| Syscall trace of the whole process tree: commands, file reads/writes/deletes, connections | ✅ Linux (needs `strace`) |
| Exact before/after git snapshot, including untracked files | ✅ Linux, macOS |
| Credential-file detection from real file opens | ✅ Linux |
| Interactive agents (the agent keeps the real terminal) | ✅ |
| Markdown / HTML report, `list`, `report` | ✅ |
| Hostnames for remote endpoints (only IP addresses today) | ❌ Not yet |
| Sandbox that makes the trace impossible to step outside of | ❌ Not yet |
| Policy enforcement (block instead of report) | ❌ Not yet |
| Syscall tracing on macOS / Windows | ❌ Run the agent in a Linux container |

On a platform without tracing, Trackhound still runs the agent and records the
git diff, and the report says in plain words that the run was **not traced**.

---

## Why Trackhound?

AI coding agents are evolving from autocomplete into autonomous operators. You tell them "fix the bug," and they:

- Touch files you didn't expect
- Install dependencies without asking
- Call external APIs and domains
- Access secrets and credentials
- Run shell commands in your environment

**Trackhound records, by asking the kernel rather than the agent:**

- 🖥️ **Every command** the agent and its subprocesses started, with arguments
- 📁 **Every file opened** — read or written, inside the repository or anywhere else
- 🔐 **Credential files touched** — `.env`, SSH keys, cloud and registry tokens — as real opens, not guesses
- 🌐 **Every connection** — remote addresses and local daemon sockets
- 📦 **Package installs and downloads** the agent triggered
- 📝 **The exact git diff** of the run, including new files

---

## Quick Start

```bash
# Requirements: Node.js 20+, Linux with strace (apt install strace)
npm install -g trackhound

# Record a Claude Code session
trackhound run -- claude

# Record any other agent or command
trackhound run -- codex
trackhound run -- npm test

# View the report of the last run
trackhound report
```

The agent's arguments are passed through unchanged, it keeps your terminal,
and `trackhound run` exits with the agent's exit code.

---

## Example report

From a real Claude Code session asked to fix a failing test:

```
## Risk Score: Medium 🟡
**13 points** - 1 credential file(s) opened, 3 remote endpoint(s) contacted

## Coverage
- Process tree traced at the syscall level (strace 6.8)
- Exact before/after snapshot of the working tree

## Files changed in the repository (1)
- modified: calc.py

## Credential files opened (1)
- env (read): ~/project/.env

## Written outside the repository (0)

## Written in the repository but not in the git diff (1)
- __pycache__/calc.cpython-312.pyc
- plus 2 temporary file(s) created and removed again

## Package installs and downloads (1)
- npx @playwright/mcp@latest

## Remote endpoints (3)
- 160.79.104.10 port 443 (26x)
...

## Commands run (31 runs, 28 distinct)
...
```

---

## What "everything" means

Trackhound's guarantee is: **every program the agent's process tree ran, every
file it opened, deleted or renamed, and every connection it made, on this
machine.** That comes from the kernel, so it does not depend on the agent
reporting honestly or on its output format.

What no wrapper on your machine can see, and the report says so:

- **Remote actions** — after `ssh` or a cloud API call, you see the connection, not what happened on the other side.
- **Encrypted content** — you see where traffic went, not what was sent.
- **Daemons** — work handed to an already-running service (for example Docker through its socket) happens outside the traced tree. Trackhound flags the socket.
- **Provider-side tools** — a web search the model runs on the vendor's servers never touches your machine.
- **io_uring** — file and network operations submitted through io_uring are not syscalls and are not traced.

Other limits of tracing with `strace`: setuid programs such as `sudo` lose their
privileges while traced, and a traced program cannot itself be debugged.

---

## What's recorded

```
.trackhound/
└── runs/
    └── 2026-12-20T01-25-55_bTpMEr/
        ├── manifest.json     # Run metadata, coverage, summary, risk, warnings
        ├── activity.json     # Condensed: commands, files, network, credentials
        ├── events.jsonl      # Time-ordered events (system-file reads omitted)
        ├── trace.log.gz      # The complete, unfiltered syscall trace
        ├── changes.json      # Files changed in the repository (git)
        ├── changes.patch     # The exact diff of the run
        ├── report.md
        └── report.html
```

Captured command lines are stored as typed. If you pass secrets as command-line
arguments they will be in the trace; `.trackhound/` should stay out of version
control.

---

## Overhead

Only the traced syscalls stop the process (strace's seccomp filter), so the cost
depends on how file-heavy the work is. Measured on one machine, wall-clock,
including Trackhound's own start-up and report generation:

| Workload | Plain | Traced |
|----------|-------|--------|
| `npm ci` (230 packages, 4,500 files written) | 3.0 s | 4.3 s |
| `tsc` build | 2.9 s | 3.6 s |
| `vitest` single file | 1.6 s | 2.1 s |

An agent session spends most of its time waiting for the model, so the
difference is hard to notice there.

---

## CLI

```
trackhound run [options] -- <command>   Record a session
    -n, --name <name>      Name the run
    -a, --agent <agent>    Agent name for the report (default: the command name)
    --no-trace             Do not trace syscalls; record the git diff only
trackhound report [run-id]              Show a report (default: latest run)
    --html                 Write the HTML report and print its path
    --json                 Print the manifest
trackhound list [--json]                List recorded runs
```

---

## How it works

```
trackhound run -- claude
      |
      |-- git tree snapshot (before)
      |
      |-- strace -f --seccomp-bpf ... -- claude      <- agent keeps the terminal
      |        records execve / open / unlink / rename / connect
      |        for the agent and every process it starts
      |
      |-- git tree snapshot (after)  ->  changes.patch
      |
      '-- trace.log -> events.jsonl + activity.json -> report
```

See [Architecture](./docs/architecture.md) and [Trace Format](./docs/trace-format.md).

---

## Installation from source

```bash
git clone https://github.com/gorzalniksamuel/trackhound.git
cd trackhound
npm install
npm run build
npm link
```

---

## Roadmap

- [x] Kernel-level recording of commands, files and connections
- [x] Exact git diff of the run
- [ ] Hostnames for remote endpoints (logging proxy)
- [ ] Sandbox mode: the agent can only reach the network through the proxy
- [ ] Policy: scope limits and blocking, enforced by the sandbox
- [ ] Dependency diff (manifests and lockfiles before / after)
- [ ] GitHub Action / PR receipt
- [ ] Agent hooks for the "why" (which prompt led to which command)
- [ ] Replay and run comparison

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

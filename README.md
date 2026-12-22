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

## What a record tells you

Beyond the raw trace, every record is joined to the agent's own session log (Claude Code and Codex):

- **What happened**: the prompts, the agent's tool calls, the commands each call started (exit code, duration, files, endpoints) and the replies, in time order.
- **Who did it**: every file, endpoint and credential file names what touched it: the agent's own process, or a numbered command.
- **Task or housekeeping**: commands are split into those the model asked for and those the agent started on its own (hooks, MCP servers, its own git and search calls). Files that are only the agent's housekeeping are hidden by default; one select shows them.
- **Model and tokens** used during the run.

### Export for analysis

Each run has **Download for an LLM (Markdown)** and **Download JSON** in the dashboard, and the run list has **Export these N runs** for the current filter. The same over HTTP:

```
GET /api/runs/<id>/export?format=md|json
GET /api/export?q=&risk=&agent=&repo=&flag=&from=&to=[&full=1]
```

The Markdown is one self-contained document that explains how it was recorded; the JSON carries everything.

## Monitor every agent session

To record every session of the agents on a machine, without changing how
anybody starts them:

```bash
npm install -g trackhound
trackhound setup                        # records claude, codex, … whichever are installed
trackhound dashboard --manage --open    # look at it, and switch agents on and off
```

`trackhound setup` finds the agents installed for your user and puts a small
wrapper in front of each (in `~/.local/share/trackhound/bin`, first on the
`PATH` of new shells). From then on `claude`, `codex` and the others start
exactly as before and every session is recorded: nothing is printed, the
exit status is the agent's, and the prompt returns as soon as the agent
exits. No root, no daemon. Add `--dashboard` to also keep the dashboard
running as a systemd user service.

- **Sessions already running** are recorded from their next start. To record
  them from now on without restarting them, run `sudo trackhound attach --all`
  once (most systems let only root attach to a running process; with `sudo`
  the records still go to the history of the session's owner). An attached
  session is recorded from that moment until it ends, and runs somewhat
  slower until then, because the fast kernel-side filter can only be set up
  for a process Trackhound starts. The dashboard lists running sessions and
  marks which are recorded.
- **History** is kept in `~/.local/share/trackhound/runs`, outside your
  projects, forever by default. `trackhound settings --keep-days 30` (or the
  dashboard) removes finished records older than that after each run.
- **One call without recording:** `TRACKHOUND_OFF=1 claude …`.
- **Programs that do not use your shell's `PATH`** (a systemd service, a cron
  job with its own `PATH`) are not recorded; start those through
  `trackhound run --auto -- <command>`.
- **Undo:** `trackhound agents disable --all`.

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
- **Daemons** — work handed to an already-running service (for example Docker through its socket, or an agent's own background service) happens outside the traced tree. Trackhound flags the socket, and warns for agents known to work this way.
- **Provider-side tools** — a web search the model runs on the vendor's servers never touches your machine.
- **io_uring** — file and network operations submitted through io_uring are not syscalls and are not traced. Trackhound names the programs that set it up.

Beyond the plain record, the report calls out what a reviewer would want to
see first: writes to git hooks, shell startup files, SSH access, scheduled
jobs and the agent's own permission or instruction files; ports opened to
other machines; and processes still running after the agent exited (they stay
traced until they end, or until you press Ctrl-C, which stops them).

Other limits of tracing with `strace`: setuid programs such as `sudo` lose their
privileges while traced, and a traced program cannot itself be debugged.

---

## Agents

Tracing works on any command. For the agents below Trackhound also reads the
command line and environment for the approval and sandbox settings, and warns
when an agent runs with **no approval step and no sandbox**, or does its work
somewhere the trace cannot reach.

| Agent | Out of the box | Trackhound warns when | Work that leaves the trace |
| --- | --- | --- | --- |
| Claude Code (`claude`) | asks, no sandbox | `--dangerously-skip-permissions`, `--permission-mode bypassPermissions` | `--bg` (separate supervisor), `--cloud` |
| Codex CLI (`codex`) | asks, sandboxed (bubblewrap) | `--dangerously-bypass-approvals-and-sandbox`, `-s danger-full-access` with `-a never` | `--cloud`, `--remote` |
| Gemini CLI (`gemini`) | asks, no sandbox | `--yolo`, `--approval-mode yolo` without a sandbox | container sandbox (`--sandbox`, `GEMINI_SANDBOX`) |
| OpenCode (`opencode`) | no approval, no sandbox | always | shared background service unless `--standalone`; `--server` |
| GitHub Copilot CLI (`copilot`) | asks, no sandbox | `--allow-all`, `--yolo`, `COPILOT_ALLOW_ALL` | `--connect` (cloud sessions) |
| Aider (`aider`) | asks, no sandbox | `--yes-always`, `AIDER_YES_ALWAYS` | none |
| Amp (`amp`) | no approval, no sandbox | always | `--executor orb` / `runner:…`, `-ox` |
| Goose (`goose`) | no approval, no sandbox | unless `GOOSE_MODE=approve` | servers started beforehand |
| Grok Build / Cursor CLI (`grok`, `cursor-agent`) | asks, no sandbox | `--always-approve`, `--yolo`, `--force` | cloud agents |
| Qwen Code, Factory Droid, Crush, Cline CLI | asks, no sandbox | their `--yolo` / skip-permissions flags | Qwen's container sandbox |

Claude Code and Codex are tested against the real programs (Claude Code 2.1,
Codex CLI 0.179). The other rows come from the vendors' documentation as of
December 2026 and are exercised only with stand-in scripts; treat them as a
starting point and please report differences.

**Session logs.** Claude Code and Codex keep their own log of each session.
Trackhound finds it through the trace (the file the agent wrote during the
run), lists the tool calls the agent reports, with Claude Code's permission
decision for each, and takes the permission mode and sandbox that were really
in force from it instead of from the command line. A sandbox the agent builds
(bubblewrap, user namespaces) is recognised in the trace, and tracing
continues inside it.

---

## What's recorded

```
.trackhound/
└── runs/
    └── 2026-12-20T01-25-55_bTpMEr/
        ├── manifest.json     # Run metadata, coverage, summary, risk, warnings
        ├── activity.json     # Condensed: commands, files, network, credentials, listening ports, sandboxes
        ├── tools.json        # Tool calls from the agent's own session log (Claude Code, Codex)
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
    --store <where>        "project" (default: .trackhound/ in the project) or
                           "central" (~/.local/share/trackhound/runs)
    -q, --quiet            Print nothing: the terminal belongs to the agent
    --auto                 As the wrappers run it: quiet, central store, and
                           return as soon as the agent exits
trackhound setup [--dashboard]          Record every installed agent, in one step
trackhound agents                       Agents installed, recorded and running now
trackhound agents enable <name...>      Record every session of these commands
trackhound agents disable <name...|--all>
trackhound attach <pid...|--all>        Record sessions that are already running
trackhound settings [--keep-days <n>]   How long records are kept (0 = forever)
trackhound report [run-id]              Show a report (default: latest run)
    --html                 Write the HTML report and print its path
    --json                 Print the manifest
trackhound list [--json]                List recorded runs
trackhound dashboard [options]          Serve a web view of the recorded runs
    --manage               Let the page switch agents on and off and change settings
    -p, --port <port>      Port to listen on (default: 8796)
    --host <address>       Address to bind to (default: 127.0.0.1)
    -d, --dir <path...>    Directories to look for runs in, with the
                           directories directly inside them (default: here)
```

### Dashboard

The dashboard is part of the package: there is nothing extra to install or
configure.

```
npm install -g trackhound
cd my-project
trackhound run -- claude        # record a run (any agent command works)
trackhound dashboard --open     # look at it in the browser
```

`trackhound dashboard` serves a page on `http://127.0.0.1:8796` showing every
run recorded on this machine: the automatic recordings in
`~/.local/share/trackhound/runs` and the runs recorded by hand in projects
(Trackhound keeps a list of those directories in
`~/.local/state/trackhound/repos.json`, paths only), so the command works
from anywhere. A run that is still going is listed as
"Recording" with a live feed of its latest events.

What you can do there:

- **Find a run:** search the list by agent, command or repository, and filter
  it by risk, agent, finding, repository and time (today, the last 7 days,
  or between any two times). Runs are grouped by day.
- **Agents and settings:** which agents are installed and recorded, which
  sessions are running right now and whether each is recorded, and how long
  history is kept. With `--manage` these are switches; without it the page
  shows the command for each change.
- **Filter inside a run:** one search box narrows every table at once (tool
  calls, changes, commands, network, files, events). Several words must all
  match; `-word` leaves matches out, as in `.json -.claude`.
- **Read the event log:** every traced command, file read, file write and
  connection in time order, filtered by kind. Click or drag across the
  timeline to see only the events of that time.
- **Narrow the files:** only read, written, created, possibly created or
  deleted; by location; sorted by writes, reads or path.

| Option | |
|---|---|
| `--open` | Open the page in the browser (`$BROWSER`, else the system default) |
| `-p, --port <port>` | Port to listen on (default 8796) |
| `--host <address>` | Address to bind to (default 127.0.0.1) |
| `-d, --dir <path...>` | For runs recorded by hand, only look in these directories and the directories directly inside them |
| `--manage` | Let the page switch the recording of agents on and off and change how long history is kept |

Without `--manage` the dashboard only reads the records and changes nothing.
With it, anyone who can open the page can change those two things (never
the records themselves), so use it only where you trust everyone who can
reach the page. Records contain
command lines and file paths, so it binds to localhost by default; to open
it from other devices, put it behind something private (a VPN or an
authenticated reverse proxy) rather than binding it to a public address.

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

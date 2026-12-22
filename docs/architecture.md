# Trackhound Architecture

Trackhound answers one question: *what did this agent run do on my machine?*
It does so from two sources that do not depend on the agent's cooperation.

## 1. Kernel trace (`src/recorders/syscall-tracer.ts`)

The agent is started under `strace -f`, which follows every child process and
thread. A seccomp filter limits the stops to the syscalls that matter:

| Syscalls | Meaning |
|----------|---------|
| `execve`, `execveat` | a program was started |
| `open`, `openat`, `openat2`, `creat`, `truncate` | a file was read or written |
| `unlink`, `unlinkat`, `rmdir`, `rename*` | a file was removed or moved |
| `connect` | a network or local-socket connection |
| `clone`, `clone3`, `fork`, `vfork` | bookkeeping: which threads share file descriptors |

The agent inherits the terminal directly, so interactive agents behave as
usual. The log is parsed after the run: split calls are re-joined, relative
paths are resolved using the directory the kernel reports, and
`/proc/self/fd/N/...` paths are resolved through a per-process descriptor table.

## 2. Git tree snapshot (`src/recorders/git-tree.ts`)

Before and after the run, the whole working tree (tracked, modified and
untracked files; ignored files excluded) is written as a git tree object
through a temporary index. The user's own index and history are not touched.
The diff of the two trees is the exact content change of the run.

## From events to a report

- `src/core/activity.ts` condenses events into commands, files, endpoints and
  credential files, and classifies every path into a zone (repository, agent
  state, temp, cache, system, home, other).
- `src/core/risk.ts` computes one explainable score from that.
- `src/reports/report-generator.ts` renders the terminal summary, Markdown and
  HTML from the same model.
- `src/core/trackhound.ts` orchestrates a run and handles signals so that an
  interrupted run is still finalized.

## Coverage and its limits

The trace covers the agent's process tree on this machine. Outside of it:
remote hosts, the content of encrypted traffic, daemons the agent talks to
(flagged when detected), provider-side tools, and io_uring operations. Each
report lists this under "Coverage".

Tracing needs Linux and `strace`. Elsewhere the run is recorded with the git
snapshot only and marked as not traced.

## Agents (`src/agents/`)

`profiles.ts` is one table of what each agent's command line means for
approvals, sandboxing and where the work runs, read by one function
(`assessPosture`). `transcripts.ts` recognises an agent's session log among
the files written during the run and parses its tool calls and settings.
Evidence is ranked: the trace (a sandbox was built) and the session log (the
permission mode in force) override what the command line asked for.

When the agent exits but processes it started are still running, the tracer
keeps following them. The run ends when they do; an interrupt at that point
stops the tracer, which takes those processes with it (`--kill-on-exit`), and
the agent's own exit code is taken from the trace.

## Planned

- A logging proxy for hostnames.
- A sandbox (container or namespaces) in which the proxy is the only way out
  and io_uring is disabled, turning "observed" into "could not have done
  anything else", and making policy enforcement possible.

## Dashboard (`src/dashboard/`)

`trackhound dashboard` is a small HTTP server over the run records, with no
state of its own.

- `data.ts` finds run directories below the given directories (and the
  directories directly inside them) and reads them. A directory with a
  manifest is a finished run; one with a trace log and no manifest is a run
  still being recorded, and its trace is parsed on request for the live view.
- `server.ts` serves the page and a read-only JSON API (`/api/runs`,
  `/api/runs/<id>`, `/api/runs/<id>/patch`, `/api/runs/<id>/events` with
  `kinds`, `q`, `from`, `to`, `offset` and `limit`). A run id is only ever matched
  against the ids the scan found; it is never used to build a path.
- `page.ts` is the page: one self-contained document without external
  requests. Everything from the records is written as text, never as markup.
- `filters.ts` holds the search and filter functions. The server uses them
  for the event log, and the page carries their source text (`toString()`),
  so both sides filter the same way and the logic is unit-tested once.
- `core/registry.ts` keeps the list of directories runs were recorded in
  (`$XDG_STATE_HOME/trackhound/repos.json`), which is where the dashboard
  looks when no `--dir` is given.
- With `--manage` the server also accepts `POST /api/agents/<name>`
  (`{"recording": true|false}`) and `POST /api/settings`. A change must be a
  JSON request from the page's own origin; nothing else is writable, and
  without `--manage` every `POST` is refused. `GET /api/system` reports the
  agents, the running sessions and the settings either way.

## Automatic recording (`src/core/`)

- `shims.ts` writes one POSIX shell wrapper per agent into
  `$XDG_DATA_HOME/trackhound/bin` and a marked block into the shell startup
  files that puts that directory first on `PATH`. The wrapper finds the real
  program on `PATH` at run time (skipping its own directory) and runs it
  through `trackhound run --auto`. It runs the real program directly when
  `TRACKHOUND_RUN_ID` is set (already inside a recorded run), when
  `TRACKHOUND_OFF` is set, or when Trackhound is missing.
- `run --auto` is two processes. The foreground one starts the recorder and
  exits with the agent's status the moment the recorder reports it over a
  pipe. The recorder traces without `--kill-on-exit`: processes the agent
  left running are neither stopped nor waited for in the foreground. It
  writes a first record when the agent exits and the complete one when the
  last traced process has ended. A pipe on the agent's standard streams is
  not handed to the tracer but reopened by the agent itself, so a script
  that captures the agent's output does not wait for leftovers either.
- `store.ts`: `--store central` keeps records in
  `$XDG_DATA_HOME/trackhound/runs/<id>`; `start.json` in each run directory
  says what is running and where, before the manifest exists. `pruneRuns`
  removes finished records older than `retentionDays` (`config.ts`,
  `$XDG_CONFIG_HOME/trackhound/config.json`) after each run.
- `sessions.ts` lists running agent processes from `/proc` and tells the
  recorded ones by `TRACKHOUND_RUN_ID` in their environment.
- `service.ts` writes the systemd user unit for `setup --dashboard`.

# Trace Format

Every run is stored in `.trackhound/runs/<run-id>/`.

| File | Content |
|------|---------|
| `manifest.json` | Run metadata, coverage, summary counts, risk score, warnings |
| `activity.json` | Condensed activity: commands, files, network, credential files |
| `events.jsonl` | Time-ordered events, one JSON object per line |
| `trace.log.gz` | The complete, unfiltered `strace` log - the source of everything above |
| `changes.json` | Files changed in the repository, from the git snapshots |
| `changes.patch` | The exact diff between the before and after snapshot |
| `report.md`, `report.html` | Rendered reports |

`activity.json`, `events.jsonl` and `trace.log.gz` exist only for traced runs;
`changes.*` only inside a git repository.

## manifest.json

```json
{
  "schema": "trackhound.manifest.v2",
  "run": { "id": "...", "name": null, "timestamp": "ISO-8601", "durationMs": 15000, "exitCode": 0 },
  "agent": { "name": "claude", "command": ["claude", "-p", "..."] },
  "repo": { "root": "/path", "git": { "isRepo": true, "branch": "main", "commit": "abc12345", "dirty": true } },
  "coverage": {
    "syscalls": true,
    "tracer": "strace 6.8",
    "gitSnapshot": true,
    "notes": []
  },
  "summary": {
    "filesChanged": 1, "commandsRun": 31, "filesRead": 1184, "filesWritten": 92,
    "writesOutsideRepo": 0, "secretsAccessed": 1, "remoteEndpoints": 3, "daemonSockets": 0,
    "riskScore": 13, "riskLevel": "Medium 🟡", "riskReasons": ["..."]
  },
  "warnings": ["Credential file opened (read): /path/.env"]
}
```

`coverage.syscalls: false` means the run was not traced: only the git diff is
known and the risk level is `Unknown`.

## events.jsonl

Each line has `ts` (ISO-8601), `runId`, `pid` and a `kind`:

| kind | Fields |
|------|--------|
| `exec` | `path`, `argv` |
| `open` | `path`, `read`, `write`, `create` |
| `delete` | `path` |
| `rename` | `from`, `to` |
| `connect` | `family` (`inet`, `inet6`, `unix`), `address`, `port` |

Paths are absolute. Opens of device files (`/dev`, `/proc`, `/sys`) and
read-only opens of system files (`/usr`, `/etc`, ...) are left out of
`events.jsonl`; they remain in `trace.log.gz`.

## activity.json

```json
{
  "commands": [{ "argv": ["cat", ".env"], "path": "/usr/bin/cat", "count": 1 }],
  "files": [{ "path": "/path/.env", "zone": "repo", "reads": 1, "writes": 0, "created": false, "deleted": false }],
  "systemFilesRead": 173,
  "network": [{ "family": "inet", "address": "160.79.104.10", "port": 443, "count": 26, "local": false }],
  "secrets": [{ "path": "/path/.env", "category": "env", "access": "read" }],
  "listeners": [{ "family": "inet", "address": "0.0.0.0", "port": 8080, "exposed": true }],
  "sandboxes": [{ "tool": "bwrap", "count": 8 }],
  "ioUring": [],
  "agentExit": { "code": 0 },
  "background": [{ "program": "node", "pid": 4242, "seconds": 12.5 }]
}
```

`created` is true only when the run made the file. The proof is one of:

- the call fails on an existing file (`O_EXCL`, `symlink`, `link`, a rename
  with `RENAME_NOREPLACE`);
- the path is covered by the git snapshot taken before the run (below the
  working directory, not ignored) and is not in it;
- the file system's creation time for the file lies within the run.

A path first seen being opened with "create if missing", or as the target of a
rename, that cannot be settled this way carries `"maybeCreated": true` instead:
for example an ignored file that is gone again, or a file outside the
repository that was moved into place. Records written before 0.3.2 set
`created` for every creating open, whether or not the file already existed.

`zone` says where a file lives: `repo`, `agent` (the agent's own state, such as
`~/.claude`), `temp`, `cache` (package-manager caches), `system`, `home` or
`other`. A network entry with a `daemon` field is a local socket of a service
that can act outside the trace (Docker, ssh-agent, ...). A file with
`"setup": true` was touched only while a sandbox was being built (mount points,
device nodes) and is not counted as the agent's work. `background` lists
processes that were still running after the agent's own process had exited.

## tools.json

Written when the agent's own session log was found (Claude Code, Codex): the
tool calls the agent reports, in time order.

```json
[{ "ts": "2026-12-20T05:58:01.000Z", "tool": "Bash", "detail": "python3 -m pytest -q",
   "failed": false, "decision": "accept (rule)", "sandboxed": false }]
```

`manifest.json` carries the matching `agent.posture` (approvals, sandbox,
`unattended`, `elsewhere`, and the `evidence` it rests on), `agent.session`
(log path and the settings recorded in it) and `sensitiveWrites`.

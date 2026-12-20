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
  "secrets": [{ "path": "/path/.env", "category": "env", "access": "read" }]
}
```

`zone` says where a file lives: `repo`, `agent` (the agent's own state, such as
`~/.claude`), `temp`, `cache` (package-manager caches), `system`, `home` or
`other`. A network entry with a `daemon` field is a local socket of a service
that can act outside the trace (Docker, ssh-agent, ...).

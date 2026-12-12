# SV-4 — session vault for AI coding agents

AI coding agents quietly accumulate gigabytes of session transcripts, history
and workspace state. SV-4 inventories those folders, backs them up with
cryptographic verification, and prunes the old ones **without ever deleting**:
pruned files move to a quarantine folder you can restore from at any time.

Zero dependencies. Node ≥ 18. Works offline. Your session contents are never
read for display or sent anywhere — SV-4 only stats files and hashes them for
backup verification.

## Quick start

```bash
git clone https://github.com/tunnabri-ops/SV-4.git
cd SV-4

node src/cli.js agents     # which agent session folders exist on this machine?
node src/cli.js scan       # inventory them: counts, sizes, stale files, largest
node src/cli.js serve      # local web studio at http://127.0.0.1:4174
```

Or install the `sv4` command from the folder: `npm link`, then `sv4 scan`.

## Commands

| Command | What it does |
|---|---|
| `sv4 agents` | Lists candidate session folders for Claude Code, Codex, Cursor, Gemini CLI, Continue, opencode and Aider, marking which exist. |
| `sv4 scan [paths...] [--stale 30] [--json\|--md]` | Inventory: files, bytes, stale files, per-extension totals, largest files, oldest/newest. Defaults to the known agent folders found on this machine. |
| `sv4 backup <dest> [paths...] [--force]` | Copies the folders into `dest`, writes `sv4-manifest.json` with a SHA-256 per file, then verifies every copied file against the manifest. |
| `sv4 verify <dest>` | Re-checks a backup any time later: reports missing, size-changed, hash-changed and extra files. Exit code 1 on any problem. |
| `sv4 prune [paths...] [--days 90] [--keep 20]` | **Dry-run** prune plan: files at least `--days` old, always keeping the newest `--keep` files per folder. Moves nothing. |
| `sv4 prune ... --apply --quarantine <dir>` | Moves the planned files into the quarantine folder (never deletes) and writes `sv4-restore.json`. Files that changed since the plan are skipped. |
| `sv4 restore <quarantine-dir>` | Moves quarantined files back. Refuses to overwrite anything that reappeared in the meantime. |
| `sv4 serve [--port 4174]` | Local web studio: scan + prune planning in the browser. Read-only by design. |

## Safety rules, built in

- **Nothing is ever deleted.** Pruning is a move to quarantine plus a restore manifest.
- **Backups are verified, not assumed.** Every backup is re-hashed after copying; `sv4 verify` repeats the check whenever you like.
- **Overlap is refused.** A backup or quarantine folder inside a source folder (or vice versa) is rejected before anything is copied.
- **Symlinks are skipped**, never followed, so a stray link can't pull unrelated folders into a backup or prune.
- **Changed files are skipped** during prune-apply if their size changed since the plan was made.
- **The web studio and MCP server cannot move files.** They only scan, verify and plan; backup and prune-apply are explicit CLI steps.

## MCP server (for coding agents)

```bash
node src/mcp.js   # stdio JSON-RPC
```

Tools: `sv4_agents`, `sv4_scan`, `sv4_verify`, `sv4_prune_plan` — all
read/planning only, so an agent can audit and propose but never move your
sessions on its own. See [SKILL.md](SKILL.md) for agent usage notes.

## Library use

```js
const sv4 = require('./src/sv4');
const scan = sv4.scanRoots(sv4.defaultRoots(), { staleDays: 30 });
const plan = sv4.prunePlan(scan, { olderThanDays: 90, keepNewest: 20 });
console.log(plan.totals); // { files, bytes } that a prune would quarantine
```

## Honest limits

- The known-folder list is a set of candidate paths per agent; if your agent
  stores sessions somewhere else (or a vendor changes its layout), pass the
  path explicitly — every command accepts paths.
- Backups are plain copies, not compressed or encrypted. Session files can
  contain prompts and code, so store backups somewhere you'd store the
  originals.
- Ages come from file modification times. An agent that touches old files on
  startup will make them look young.
- Hashing is whole-file SHA-256 in memory; extremely large single files
  (multi-GB) will use that much RAM during backup/verify.

## Tests

```bash
npm test   # 23 tests: scan, backup/verify tamper detection, prune/restore, CLI, MCP
```

## License

MIT. Inspired by [0xSero/claude-exit](https://github.com/0xSero/claude-exit)
(salvage and clean up agent sessions); SV-4 is an original, agent-agnostic
implementation built around verified backups and reversible pruning.

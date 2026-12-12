# SV-4 — agent skill

Use SV-4 when a user asks how much disk their AI coding-agent sessions use,
wants those sessions backed up before switching machines/tools, or wants old
sessions cleaned up safely.

## Safe workflow

1. `node src/cli.js agents` — see which agent session folders exist.
2. `node src/cli.js scan --md` — inventory with stale totals. Report real
   numbers; do not estimate.
3. Before any cleanup, offer a verified backup:
   `node src/cli.js backup ~/sv4-backup` and confirm the `✓ verified` line.
4. `node src/cli.js prune --days 90 --keep 20` is a dry-run plan. Show the
   plan and get the user's explicit go-ahead before adding
   `--apply --quarantine <dir>`. Pruning moves files to quarantine; it never
   deletes, and `node src/cli.js restore <dir>` undoes it.

## MCP

`node src/mcp.js` exposes `sv4_agents`, `sv4_scan`, `sv4_verify` and
`sv4_prune_plan`. All four are read/planning only by design — there is no MCP
tool that moves files, so never claim an MCP call cleaned anything up.

## Limits to state honestly

- Known-folder paths are candidates; pass explicit paths if an agent stores
  sessions elsewhere.
- Backups are uncompressed, unencrypted copies; session files may contain
  prompts and code.
- File age is modification time, which some agents refresh on startup.

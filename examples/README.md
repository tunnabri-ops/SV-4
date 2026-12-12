# Examples

```bash
# What agent session folders exist here, and how big are they?
node src/cli.js agents
node src/cli.js scan

# Scan one specific folder, Markdown report
node src/cli.js scan ~/.claude/projects --stale 14 --md

# Verified backup before switching machines
node src/cli.js backup ~/sv4-backup-2026-12-12
node src/cli.js verify ~/sv4-backup-2026-12-12   # re-check any time later

# See what a prune would quarantine (moves nothing)
node src/cli.js prune --days 90 --keep 20

# Apply it: files MOVE to quarantine, never deleted
node src/cli.js prune --days 90 --keep 20 --apply --quarantine ~/sv4-quarantine

# Undo
node src/cli.js restore ~/sv4-quarantine
```

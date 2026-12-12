#!/usr/bin/env node
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const sv4 = require('./sv4');

const HELP = `SV-4 — session vault for AI coding agents

Usage:
  sv4 agents                          known agent session folders on this machine
  sv4 scan [paths...] [--stale 30] [--json|--md]
                                      inventory (default: known agent folders)
  sv4 backup <dest> [paths...] [--force]
                                      copy + SHA-256 manifest + verify
  sv4 verify <dest>                   re-check a backup against its manifest
  sv4 prune [paths...] [--days 90] [--keep 20]
            [--apply --quarantine <dir>]
                                      plan a prune (dry-run unless --apply;
                                      apply MOVES to quarantine, never deletes)
  sv4 restore <quarantine-dir>        move quarantined files back
  sv4 serve [--port 4174]             local web studio (read-only planning)
`;

function parseArgs(argv) {
  const opts = {}; const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['json', 'md', 'force', 'apply'].includes(key)) opts[key] = true;
      else opts[key] = argv[++i];
    } else positional.push(a);
  }
  return { opts, positional };
}

function rootsOrDefault(positional) {
  if (positional.length) return positional;
  const roots = sv4.defaultRoots();
  if (!roots.length) {
    throw new Error('no known agent session folders found on this machine — pass paths explicitly, e.g. `sv4 scan ~/.claude/projects`');
  }
  return roots;
}

function printScan(scan) {
  console.log(`SV-4 inventory · ${scan.totals.files} files · ${sv4.formatBytes(scan.totals.bytes)} ` +
    `(${scan.totals.staleFiles} stale ≥${scan.staleDays}d, ${sv4.formatBytes(scan.totals.staleBytes)})`);
  for (const r of scan.roots) {
    if (!r.exists) { console.log(`  ✗ ${r.root} (not found)`); continue; }
    console.log(`  ${r.root}\n    ${r.files} files · ${sv4.formatBytes(r.bytes)} · stale ${r.staleFiles} (${sv4.formatBytes(r.staleBytes)})` +
      (r.symlinksSkipped ? ` · ${r.symlinksSkipped} symlinks skipped` : ''));
  }
  if (scan.largest.length) {
    console.log('  largest:');
    for (const f of scan.largest.slice(0, 5)) console.log(`    ${sv4.formatBytes(f.size).padStart(9)}  ${String(f.ageDays).padStart(6)}d  ${path.join(f.root, f.rel)}`);
  }
}

function serve(port) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = (obj, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    try {
      if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); }
      else if (url.pathname === '/api/agents') json(sv4.knownAgentPaths());
      else if (url.pathname === '/api/scan') {
        const paths = url.searchParams.getAll('path');
        const scan = sv4.scanRoots(paths.length ? paths : rootsOrDefault([]),
          { staleDays: Number(url.searchParams.get('stale') || 30) });
        scan.roots.forEach((r) => delete r.fileList);
        json(scan);
      } else if (url.pathname === '/api/prune-plan') {
        const paths = url.searchParams.getAll('path');
        const scan = sv4.scanRoots(paths.length ? paths : rootsOrDefault([]));
        json(sv4.prunePlan(scan, {
          olderThanDays: Number(url.searchParams.get('days') || 90),
          keepNewest: Number(url.searchParams.get('keep') || 20),
        }));
      } else json({ error: 'not found' }, 404);
    } catch (e) { json({ error: String(e.message || e) }, 400); }
  });
  server.listen(port, '127.0.0.1', () => console.log(`SV-4 studio at http://127.0.0.1:${port} (read-only planning; backup/prune run from the CLI)`));
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const { opts, positional } = parseArgs(rest);
  switch (cmd) {
    case 'agents': {
      for (const a of sv4.knownAgentPaths()) {
        console.log(`${a.label} (${a.id})`);
        for (const c of a.candidates) console.log(`  ${a.existing.includes(c) ? '✓' : '·'} ${c}`);
      }
      break;
    }
    case 'scan': {
      const scan = sv4.scanRoots(rootsOrDefault(positional), { staleDays: Number(opts.stale || 30) });
      if (opts.json) { scan.roots.forEach((r) => delete r.fileList); console.log(JSON.stringify(scan, null, 2)); }
      else if (opts.md) process.stdout.write(sv4.renderMarkdown(scan));
      else printScan(scan);
      break;
    }
    case 'backup': {
      const [dest, ...paths] = positional;
      if (!dest) throw new Error('usage: sv4 backup <dest> [paths...]');
      const result = sv4.backup(rootsOrDefault(paths), dest, { force: !!opts.force });
      console.log(`backed up ${result.manifest.totals.files} files (${sv4.formatBytes(result.manifest.totals.bytes)}) → ${result.dest}`);
      console.log(result.verified ? '✓ verified: every file matches its SHA-256 in sv4-manifest.json'
        : `✗ verification problems: ${JSON.stringify(result.problems)}`);
      if (!result.verified) process.exitCode = 1;
      break;
    }
    case 'verify': {
      if (!positional[0]) throw new Error('usage: sv4 verify <dest>');
      const check = sv4.verifyBackup(positional[0]);
      console.log(check.ok
        ? `✓ ${check.checked} files verified in ${check.dest}`
        : `✗ ${check.problems.length} problem(s) in ${check.dest}:`);
      for (const p of check.problems) console.log(`  ${p.type}: ${p.rel}`);
      if (!check.ok) process.exitCode = 1;
      break;
    }
    case 'prune': {
      const scan = sv4.scanRoots(rootsOrDefault(positional));
      const plan = sv4.prunePlan(scan, { olderThanDays: Number(opts.days || 90), keepNewest: Number(opts.keep || 20) });
      console.log(`prune plan: ${plan.totals.files} files, ${sv4.formatBytes(plan.totals.bytes)} ` +
        `(≥${plan.olderThanDays}d old, keeping newest ${plan.keepNewest} per root)`);
      for (const c of plan.candidates.slice(0, 20)) console.log(`  ${sv4.formatBytes(c.size).padStart(9)}  ${String(c.ageDays).padStart(6)}d  ${c.path}`);
      if (plan.candidates.length > 20) console.log(`  … and ${plan.candidates.length - 20} more`);
      if (!opts.apply) { console.log('dry-run only — nothing moved. Add --apply --quarantine <dir> to move these to quarantine (never deleted).'); break; }
      if (!opts.quarantine) throw new Error('--apply needs --quarantine <dir>');
      const result = sv4.applyPrune(plan, opts.quarantine);
      console.log(`moved ${result.moved.length} files (${sv4.formatBytes(result.bytes)}) → ${result.quarantine}`);
      for (const s of result.skipped) console.log(`  skipped ${s.path} (${s.reason})`);
      console.log(`undo any time: sv4 restore ${result.quarantine}`);
      break;
    }
    case 'restore': {
      if (!positional[0]) throw new Error('usage: sv4 restore <quarantine-dir>');
      const result = sv4.restore(positional[0]);
      console.log(`restored ${result.restored.length} files`);
      for (const s of result.skipped) console.log(`  skipped ${s.path} (${s.reason})`);
      break;
    }
    case 'serve': serve(Number(opts.port || 4174)); break;
    case undefined: case 'help': case '--help': case '-h': console.log(HELP); break;
    default: console.error(`unknown command: ${cmd}\n\n${HELP}`); process.exitCode = 2;
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`sv4: ${e.message || e}`); process.exitCode = 1; }
}
module.exports = { main };

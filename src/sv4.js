'use strict';
/**
 * SV-4 — session vault for AI coding agents.
 * Inventory, back up (with hash verification), and safely prune the
 * session/history folders that coding agents leave behind.
 * Zero dependencies. Never deletes: pruning moves files to a quarantine
 * folder with a restore manifest.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

/** Candidate session locations per agent. Only existing paths are scanned. */
const KNOWN_AGENTS = [
  { id: 'claude-code', label: 'Claude Code', paths: ['~/.claude/projects', '~/.config/claude/projects'] },
  { id: 'codex', label: 'Codex', paths: ['~/.codex/sessions'] },
  { id: 'cursor', label: 'Cursor', paths: ['~/.config/Cursor/User/workspaceStorage', '~/Library/Application Support/Cursor/User/workspaceStorage', '~/.cursor'] },
  { id: 'gemini-cli', label: 'Gemini CLI', paths: ['~/.gemini/tmp', '~/.gemini'] },
  { id: 'continue', label: 'Continue', paths: ['~/.continue/sessions'] },
  { id: 'opencode', label: 'opencode', paths: ['~/.local/share/opencode', '~/.config/opencode'] },
  { id: 'aider', label: 'Aider', paths: ['~/.aider'] },
];

function expandHome(p, home = os.homedir()) {
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(home, p.slice(2));
  return p;
}

function knownAgentPaths(home = os.homedir()) {
  return KNOWN_AGENTS.map((a) => ({
    id: a.id,
    label: a.label,
    candidates: a.paths.map((p) => expandHome(p, home)),
    existing: a.paths.map((p) => expandHome(p, home)).filter((p) => fs.existsSync(p)),
  }));
}

/** Existing known-agent session folders, de-duplicated (nested ones dropped). */
function defaultRoots(home = os.homedir()) {
  const all = knownAgentPaths(home).flatMap((a) => a.existing.map((p) => path.resolve(p)));
  const uniq = [...new Set(all)].sort((a, b) => a.length - b.length);
  return uniq.filter((p, i) => !uniq.slice(0, i).some((parent) => isInside(p, parent)));
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function overlaps(a, b) {
  const ra = path.resolve(a); const rb = path.resolve(b);
  return ra === rb || isInside(ra, rb) || isInside(rb, ra);
}

function walk(root, out, stats, maxFiles) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch { stats.unreadable++; return; }
  for (const e of entries) {
    if (out.length >= maxFiles) { stats.truncated = true; return; }
    const full = path.join(root, e.name);
    if (e.isSymbolicLink()) { stats.symlinksSkipped++; continue; }
    if (e.isDirectory()) walk(full, out, stats, maxFiles);
    else if (e.isFile()) {
      try {
        const st = fs.statSync(full);
        out.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch { stats.unreadable++; }
    }
  }
}

/**
 * Scan session roots.
 * opts: { now (ms), staleDays (default 30), maxFiles (default 200000) }
 */
function scanRoots(roots, opts = {}) {
  const now = opts.now ?? Date.now();
  const staleDays = opts.staleDays ?? 30;
  const maxFiles = opts.maxFiles ?? 200000;
  const day = 86400000;
  const rootReports = [];
  const byExt = {};
  let totalFiles = 0; let totalBytes = 0; let staleFiles = 0; let staleBytes = 0;
  const allFiles = [];

  for (const rootInput of roots) {
    const root = path.resolve(expandHome(String(rootInput)));
    const stats = { symlinksSkipped: 0, unreadable: 0, truncated: false };
    const exists = fs.existsSync(root);
    const raw = [];
    if (exists) {
      const st = fs.statSync(root);
      if (st.isFile()) raw.push({ path: root, size: st.size, mtimeMs: st.mtimeMs });
      else walk(root, raw, stats, maxFiles);
    }
    const files = raw.map((f) => {
      const ageDays = Math.max(0, (now - f.mtimeMs) / day);
      const ext = (path.extname(f.path).toLowerCase() || '(none)');
      return {
        path: f.path,
        rel: path.relative(root, f.path) || path.basename(f.path),
        size: f.size,
        mtime: new Date(f.mtimeMs).toISOString(),
        ageDays: Math.round(ageDays * 10) / 10,
        ext,
        stale: ageDays >= staleDays,
      };
    }).sort((a, b) => b.size - a.size);

    let bytes = 0; let sFiles = 0; let sBytes = 0;
    for (const f of files) {
      bytes += f.size;
      byExt[f.ext] = byExt[f.ext] || { files: 0, bytes: 0 };
      byExt[f.ext].files++; byExt[f.ext].bytes += f.size;
      if (f.stale) { sFiles++; sBytes += f.size; }
      allFiles.push({ root, ...f });
    }
    totalFiles += files.length; totalBytes += bytes;
    staleFiles += sFiles; staleBytes += sBytes;
    rootReports.push({
      root, exists, files: files.length, bytes,
      staleFiles: sFiles, staleBytes: sBytes,
      oldest: files.length ? files.reduce((a, f) => (f.mtime < a ? f.mtime : a), files[0].mtime) : null,
      newest: files.length ? files.reduce((a, f) => (f.mtime > a ? f.mtime : a), files[0].mtime) : null,
      ...stats, fileList: files,
    });
  }

  return {
    generatedAt: new Date(now).toISOString(),
    staleDays,
    roots: rootReports,
    totals: { files: totalFiles, bytes: totalBytes, staleFiles, staleBytes },
    byExt: Object.entries(byExt)
      .map(([ext, v]) => ({ ext, ...v }))
      .sort((a, b) => b.bytes - a.bytes),
    largest: [...allFiles].sort((a, b) => b.size - a.size).slice(0, 10)
      .map(({ root, rel, size, ageDays }) => ({ root, rel, size, ageDays })),
  };
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

/**
 * Copy roots into dest/<index>-<basename>/…, write sv4-manifest.json with a
 * SHA-256 per file, then verify every copied file against the manifest.
 * Refuses any overlap between dest and a source root.
 */
function backup(roots, dest, opts = {}) {
  const destAbs = path.resolve(expandHome(String(dest)));
  const rootAbs = roots.map((r) => path.resolve(expandHome(String(r))));
  for (const r of rootAbs) {
    if (!fs.existsSync(r)) throw new Error(`source does not exist: ${r}`);
    if (overlaps(destAbs, r)) throw new Error(`backup destination overlaps source: ${destAbs} vs ${r}`);
  }
  if (fs.existsSync(path.join(destAbs, 'sv4-manifest.json')) && !opts.force) {
    throw new Error(`destination already holds an SV-4 backup (use --force to overwrite): ${destAbs}`);
  }
  fs.mkdirSync(destAbs, { recursive: true });
  const entries = [];
  rootAbs.forEach((root, i) => {
    const label = `${i}-${path.basename(root) || 'root'}`;
    const scan = scanRoots([root], opts);
    for (const f of scan.roots[0].fileList) {
      const relInBackup = path.join(label, f.rel);
      const target = path.join(destAbs, relInBackup);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(f.path, target);
      const st = fs.statSync(f.path);
      fs.utimesSync(target, st.atime, st.mtime);
      entries.push({
        source: f.path, root, rel: relInBackup.split(path.sep).join('/'),
        size: f.size, sha256: sha256File(f.path),
      });
    }
  });
  const manifest = {
    tool: 'SV-4', version: 1, createdAt: new Date(opts.now ?? Date.now()).toISOString(),
    roots: rootAbs, files: entries,
    totals: { files: entries.length, bytes: entries.reduce((a, e) => a + e.size, 0) },
  };
  fs.writeFileSync(path.join(destAbs, 'sv4-manifest.json'), JSON.stringify(manifest, null, 2));
  const check = verifyBackup(destAbs);
  return { dest: destAbs, manifest, verified: check.ok, problems: check.problems };
}

/** Re-hash a backup folder against its manifest. Reports missing/changed/extra. */
function verifyBackup(dest) {
  const destAbs = path.resolve(expandHome(String(dest)));
  const manifestPath = path.join(destAbs, 'sv4-manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`no sv4-manifest.json in ${destAbs}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const problems = [];
  const expected = new Set();
  for (const e of manifest.files) {
    expected.add(e.rel);
    const full = path.join(destAbs, e.rel);
    if (!fs.existsSync(full)) { problems.push({ type: 'missing', rel: e.rel }); continue; }
    const st = fs.statSync(full);
    if (st.size !== e.size) { problems.push({ type: 'size-changed', rel: e.rel, expected: e.size, actual: st.size }); continue; }
    if (sha256File(full) !== e.sha256) problems.push({ type: 'hash-changed', rel: e.rel });
  }
  const stats = { symlinksSkipped: 0, unreadable: 0, truncated: false };
  const raw = [];
  walk(destAbs, raw, stats, 500000);
  for (const f of raw) {
    const rel = path.relative(destAbs, f.path).split(path.sep).join('/');
    if (rel !== 'sv4-manifest.json' && !expected.has(rel)) problems.push({ type: 'extra', rel });
  }
  return { ok: problems.length === 0, dest: destAbs, checked: manifest.files.length, problems, manifest };
}

/**
 * Plan a prune: files at least olderThanDays old, always keeping the
 * keepNewest most recent files in each root. Pure planning — moves nothing.
 */
function prunePlan(scan, opts = {}) {
  const olderThanDays = opts.olderThanDays ?? 90;
  const keepNewest = opts.keepNewest ?? 20;
  const candidates = [];
  for (const rootReport of scan.roots) {
    const byNewest = [...rootReport.fileList].sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
    const keep = new Set(byNewest.slice(0, keepNewest).map((f) => f.path));
    for (const f of rootReport.fileList) {
      if (f.ageDays >= olderThanDays && !keep.has(f.path)) {
        candidates.push({ root: rootReport.root, path: f.path, rel: f.rel, size: f.size, ageDays: f.ageDays, mtime: f.mtime });
      }
    }
  }
  candidates.sort((a, b) => b.size - a.size);
  return {
    olderThanDays, keepNewest, candidates,
    totals: { files: candidates.length, bytes: candidates.reduce((a, c) => a + c.size, 0) },
  };
}

/**
 * Apply a prune plan by MOVING files into quarantineDir (never deleting),
 * writing sv4-restore.json so restore() can put everything back.
 * Files whose size changed since the plan are skipped, not moved.
 */
function applyPrune(plan, quarantineDir, opts = {}) {
  const qAbs = path.resolve(expandHome(String(quarantineDir)));
  for (const c of plan.candidates) {
    if (overlaps(qAbs, c.root)) throw new Error(`quarantine folder overlaps a source root: ${qAbs} vs ${c.root}`);
  }
  fs.mkdirSync(qAbs, { recursive: true });
  const moved = []; const skipped = [];
  plan.candidates.forEach((c, i) => {
    if (!fs.existsSync(c.path)) { skipped.push({ path: c.path, reason: 'already gone' }); return; }
    if (fs.statSync(c.path).size !== c.size) { skipped.push({ path: c.path, reason: 'size changed since plan' }); return; }
    const rel = path.join(String(i), c.rel);
    const target = path.join(qAbs, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { fs.renameSync(c.path, target); }
    catch { fs.copyFileSync(c.path, target); fs.unlinkSync(c.path); }
    moved.push({ from: c.path, rel: rel.split(path.sep).join('/'), size: c.size });
  });
  const record = { tool: 'SV-4', version: 1, quarantinedAt: new Date(opts.now ?? Date.now()).toISOString(), files: moved };
  fs.writeFileSync(path.join(qAbs, 'sv4-restore.json'), JSON.stringify(record, null, 2));
  return { quarantine: qAbs, moved, skipped, bytes: moved.reduce((a, m) => a + m.size, 0) };
}

/** Move quarantined files back. Refuses to overwrite anything that reappeared. */
function restore(quarantineDir) {
  const qAbs = path.resolve(expandHome(String(quarantineDir)));
  const recordPath = path.join(qAbs, 'sv4-restore.json');
  if (!fs.existsSync(recordPath)) throw new Error(`no sv4-restore.json in ${qAbs}`);
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  const restored = []; const skipped = [];
  for (const m of record.files) {
    const from = path.join(qAbs, m.rel);
    if (!fs.existsSync(from)) { skipped.push({ path: m.from, reason: 'missing in quarantine' }); continue; }
    if (fs.existsSync(m.from)) { skipped.push({ path: m.from, reason: 'destination already exists' }); continue; }
    fs.mkdirSync(path.dirname(m.from), { recursive: true });
    try { fs.renameSync(from, m.from); }
    catch { fs.copyFileSync(from, m.from); fs.unlinkSync(from); }
    restored.push(m.from);
  }
  return { quarantine: qAbs, restored, skipped };
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  for (const u of units) { v /= 1024; if (v < 1024 || u === 'TB') return `${v.toFixed(v >= 100 ? 0 : 1)} ${u}`; }
  return `${n} B`;
}

function renderMarkdown(scan) {
  const lines = [
    '# SV-4 session inventory', '',
    `Generated ${scan.generatedAt} · stale = ${scan.staleDays}+ days`, '',
    `**${scan.totals.files} files · ${formatBytes(scan.totals.bytes)}** ` +
    `(${scan.totals.staleFiles} stale, ${formatBytes(scan.totals.staleBytes)})`, '',
    '| Root | Files | Size | Stale | Oldest | Newest |',
    '|---|---:|---:|---:|---|---|',
  ];
  for (const r of scan.roots) {
    lines.push(r.exists
      ? `| ${r.root} | ${r.files} | ${formatBytes(r.bytes)} | ${r.staleFiles} (${formatBytes(r.staleBytes)}) | ${(r.oldest || '').slice(0, 10)} | ${(r.newest || '').slice(0, 10)} |`
      : `| ${r.root} | — not found — | | | | |`);
  }
  if (scan.byExt.length) {
    lines.push('', '## By extension', '', '| Ext | Files | Size |', '|---|---:|---:|');
    for (const e of scan.byExt.slice(0, 15)) lines.push(`| ${e.ext} | ${e.files} | ${formatBytes(e.bytes)} |`);
  }
  if (scan.largest.length) {
    lines.push('', '## Largest files', '');
    for (const f of scan.largest) lines.push(`- ${formatBytes(f.size)} · ${f.ageDays}d old · ${path.join(f.root, f.rel)}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = {
  KNOWN_AGENTS, expandHome, knownAgentPaths, defaultRoots, isInside, overlaps,
  scanRoots, sha256File, backup, verifyBackup, prunePlan, applyPrune, restore,
  formatBytes, renderMarkdown,
};

'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const sv4 = require('../src/sv4');

let passed = 0; let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sv4-test-'));
const sessions = path.join(tmp, 'sessions');
fs.mkdirSync(path.join(sessions, 'proj-a'), { recursive: true });
const now = Date.now();
function makeFile(rel, content, ageDays) {
  const full = path.join(sessions, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  const t = new Date(now - ageDays * 86400000);
  fs.utimesSync(full, t, t);
  return full;
}
makeFile('proj-a/recent.jsonl', 'x'.repeat(100), 1);
makeFile('proj-a/old.jsonl', 'y'.repeat(500), 120);
makeFile('proj-a/older.md', 'z'.repeat(50), 200);
makeFile('mid.jsonl', 'm'.repeat(200), 45);

test('scan counts files and bytes', () => {
  const scan = sv4.scanRoots([sessions], { now });
  assert.strictEqual(scan.totals.files, 4);
  assert.strictEqual(scan.totals.bytes, 850);
});

test('scan marks stale files by age', () => {
  const scan = sv4.scanRoots([sessions], { now, staleDays: 30 });
  assert.strictEqual(scan.totals.staleFiles, 3);
  assert.strictEqual(scan.totals.staleBytes, 750);
});

test('scan groups by extension', () => {
  const scan = sv4.scanRoots([sessions], { now });
  const jsonl = scan.byExt.find((e) => e.ext === '.jsonl');
  assert.strictEqual(jsonl.files, 3);
  assert.strictEqual(jsonl.bytes, 800);
});

test('scan lists largest first', () => {
  const scan = sv4.scanRoots([sessions], { now });
  assert.strictEqual(scan.largest[0].rel, path.join('proj-a', 'old.jsonl'));
  assert.strictEqual(scan.largest[0].size, 500);
});

test('missing root is reported, not thrown', () => {
  const scan = sv4.scanRoots([path.join(tmp, 'nope')], { now });
  assert.strictEqual(scan.roots[0].exists, false);
  assert.strictEqual(scan.totals.files, 0);
});

test('symlinks are skipped, never followed', () => {
  const link = path.join(sessions, 'link.jsonl');
  try { fs.symlinkSync(path.join(sessions, 'mid.jsonl'), link); } catch { return; }
  const scan = sv4.scanRoots([sessions], { now });
  assert.strictEqual(scan.roots[0].symlinksSkipped, 1);
  assert.strictEqual(scan.totals.files, 4);
  fs.unlinkSync(link);
});

test('expandHome expands ~ only at the start', () => {
  assert.strictEqual(sv4.expandHome('~/.claude', '/home/x'), path.join('/home/x', '.claude'));
  assert.strictEqual(sv4.expandHome('/a/~/b', '/home/x'), '/a/~/b');
});

test('known agents expose candidates and existing flags', () => {
  const agents = sv4.knownAgentPaths(tmp);
  assert.ok(agents.length >= 6);
  assert.ok(agents.every((a) => Array.isArray(a.candidates) && Array.isArray(a.existing)));
});

test('defaultRoots drops folders nested inside another root', () => {
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'tmp'), { recursive: true });
  const roots = sv4.defaultRoots(home);
  assert.ok(roots.includes(path.join(home, '.claude', 'projects')));
  assert.ok(roots.includes(path.join(home, '.gemini'))); // tmp is nested in .gemini, dropped
  assert.ok(!roots.includes(path.join(home, '.gemini', 'tmp')));
});

test('backup copies, manifests and verifies', () => {
  const dest = path.join(tmp, 'backup1');
  const result = sv4.backup([sessions], dest, { now });
  assert.strictEqual(result.verified, true);
  assert.strictEqual(result.manifest.totals.files, 4);
  assert.ok(fs.existsSync(path.join(dest, 'sv4-manifest.json')));
  assert.ok(fs.existsSync(path.join(dest, '0-sessions', 'proj-a', 'old.jsonl')));
});

test('verify detects a tampered file', () => {
  const dest = path.join(tmp, 'backup1');
  const target = path.join(dest, '0-sessions', 'mid.jsonl');
  fs.writeFileSync(target, 'M'.repeat(200)); // same size, different bytes
  const check = sv4.verifyBackup(dest);
  assert.strictEqual(check.ok, false);
  assert.ok(check.problems.some((p) => p.type === 'hash-changed'));
  fs.writeFileSync(target, 'm'.repeat(200));
  assert.strictEqual(sv4.verifyBackup(dest).ok, true);
});

test('verify detects missing and extra files', () => {
  const dest = path.join(tmp, 'backup1');
  fs.unlinkSync(path.join(dest, '0-sessions', 'proj-a', 'older.md'));
  fs.writeFileSync(path.join(dest, 'stray.txt'), 'hi');
  const check = sv4.verifyBackup(dest);
  assert.ok(check.problems.some((p) => p.type === 'missing'));
  assert.ok(check.problems.some((p) => p.type === 'extra'));
});

test('backup refuses a destination inside the source', () => {
  assert.throws(() => sv4.backup([sessions], path.join(sessions, 'inside')), /overlaps/);
});

test('backup refuses to overwrite an existing backup without force', () => {
  assert.throws(() => sv4.backup([sessions], path.join(tmp, 'backup1')), /already holds/);
});

test('prune plan selects old files and keeps newest per root', () => {
  const scan = sv4.scanRoots([sessions], { now });
  const plan = sv4.prunePlan(scan, { olderThanDays: 90, keepNewest: 1 });
  assert.strictEqual(plan.totals.files, 2); // 120d + 200d; 45d too young, 1d kept
  assert.strictEqual(plan.totals.bytes, 550);
});

test('prune plan with generous keep selects nothing', () => {
  const scan = sv4.scanRoots([sessions], { now });
  const plan = sv4.prunePlan(scan, { olderThanDays: 90, keepNewest: 10 });
  assert.strictEqual(plan.totals.files, 0);
});

test('applyPrune moves to quarantine and restore puts files back', () => {
  const scan = sv4.scanRoots([sessions], { now });
  const plan = sv4.prunePlan(scan, { olderThanDays: 90, keepNewest: 1 });
  const q = path.join(tmp, 'quarantine');
  const result = sv4.applyPrune(plan, q, { now });
  assert.strictEqual(result.moved.length, 2);
  assert.ok(!fs.existsSync(path.join(sessions, 'proj-a', 'old.jsonl')));
  const back = sv4.restore(q);
  assert.strictEqual(back.restored.length, 2);
  assert.strictEqual(fs.readFileSync(path.join(sessions, 'proj-a', 'old.jsonl'), 'utf8'), 'y'.repeat(500));
});

test('restore refuses to overwrite a reappeared file', () => {
  const scan = sv4.scanRoots([sessions], { now });
  const plan = sv4.prunePlan(scan, { olderThanDays: 90, keepNewest: 1 });
  const q = path.join(tmp, 'quarantine2');
  sv4.applyPrune(plan, q, { now });
  fs.writeFileSync(path.join(sessions, 'proj-a', 'old.jsonl'), 'new session');
  const back = sv4.restore(q);
  assert.strictEqual(back.skipped.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(sessions, 'proj-a', 'old.jsonl'), 'utf8'), 'new session');
});

test('applyPrune skips files changed since the plan', () => {
  const scan = sv4.scanRoots([sessions], { now });
  const plan = sv4.prunePlan(scan, { olderThanDays: 30, keepNewest: 0 });
  fs.appendFileSync(path.join(sessions, 'mid.jsonl'), 'more');
  const result = sv4.applyPrune(plan, path.join(tmp, 'quarantine3'), { now });
  assert.ok(result.skipped.some((s) => s.reason === 'size changed since plan'));
  assert.ok(fs.existsSync(path.join(sessions, 'mid.jsonl')));
});

test('formatBytes is human readable', () => {
  assert.strictEqual(sv4.formatBytes(512), '512 B');
  assert.strictEqual(sv4.formatBytes(2048), '2.0 KB');
  assert.strictEqual(sv4.formatBytes(5 * 1024 * 1024), '5.0 MB');
});

test('markdown report contains totals and roots', () => {
  const md = sv4.renderMarkdown(sv4.scanRoots([sessions], { now }));
  assert.ok(md.includes('# SV-4 session inventory'));
  assert.ok(md.includes(sessions));
});

test('CLI scan --json works end to end', () => {
  const out = execFileSync('node', [path.join(__dirname, '..', 'src', 'cli.js'), 'scan', sessions, '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.ok(parsed.totals.files >= 2);
});

test('MCP server lists 4 tools and answers a scan call', () => {
  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sv4_scan', arguments: { paths: [sessions] } } }),
  ].join('\n') + '\n';
  const run = spawnSync('node', [path.join(__dirname, '..', 'src', 'mcp.js')], { input, encoding: 'utf8' });
  const lines = run.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines[1].result.tools.length, 4);
  assert.ok(lines[2].result.content[0].text.includes('"totals"'));
});

console.log(`\n${passed} passed, ${failed} failed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

#!/usr/bin/env node
'use strict';
/** SV-4 MCP stdio server (JSON-RPC 2.0, newline-delimited). Read/planning only:
 *  no tool here moves or deletes files — backup/prune-apply stay in the CLI. */
const readline = require('readline');
const sv4 = require('./sv4');

const TOOLS = [
  {
    name: 'sv4_agents',
    description: 'List known AI coding-agent session folders and which exist on this machine.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'sv4_scan',
    description: 'Inventory session folders: file counts, sizes, stale files, largest files. Defaults to known agent folders.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        staleDays: { type: 'number' },
      },
    },
  },
  {
    name: 'sv4_verify',
    description: 'Verify an SV-4 backup folder against its SHA-256 manifest (missing/changed/extra files).',
    inputSchema: { type: 'object', properties: { dest: { type: 'string' } }, required: ['dest'] },
  },
  {
    name: 'sv4_prune_plan',
    description: 'Plan (never apply) a prune of old session files, keeping the newest N per root.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        olderThanDays: { type: 'number' },
        keepNewest: { type: 'number' },
      },
    },
  },
];

function roots(paths) {
  if (paths && paths.length) return paths;
  const found = sv4.defaultRoots();
  if (!found.length) throw new Error('no known agent session folders found; pass paths explicitly');
  return found;
}

function callTool(name, args = {}) {
  switch (name) {
    case 'sv4_agents': return sv4.knownAgentPaths();
    case 'sv4_scan': {
      const scan = sv4.scanRoots(roots(args.paths), { staleDays: args.staleDays ?? 30 });
      scan.roots.forEach((r) => delete r.fileList);
      return scan;
    }
    case 'sv4_verify': {
      const check = sv4.verifyBackup(args.dest);
      return { ok: check.ok, dest: check.dest, checked: check.checked, problems: check.problems };
    }
    case 'sv4_prune_plan': {
      const scan = sv4.scanRoots(roots(args.paths));
      return sv4.prunePlan(scan, { olderThanDays: args.olderThanDays ?? 90, keepNewest: args.keepNewest ?? 20 });
    }
    default: throw new Error(`unknown tool: ${name}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  const fail = (code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code, message } }) + '\n');
  if (msg.method === 'initialize') {
    reply({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'sv4', version: '1.0.0' },
    });
  } else if (msg.method === 'tools/list') {
    reply({ tools: TOOLS });
  } else if (msg.method === 'tools/call') {
    try {
      const result = callTool(msg.params.name, msg.params.arguments);
      reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
    } catch (e) {
      reply({ content: [{ type: 'text', text: `error: ${e.message || e}` }], isError: true });
    }
  } else if (msg.id !== undefined) {
    fail(-32601, `method not found: ${msg.method}`);
  }
});

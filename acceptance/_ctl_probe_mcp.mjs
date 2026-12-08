#!/usr/bin/env node
// Tiny stdio MCP server used by live-criteria.mjs. Exposes one tool, ab_probe_ping. Calling it appends a line to
// $PROBE_MARKER, which is hard evidence (independent of what the model says) that the delegate really reached the tool.
import { appendFileSync } from 'node:fs';
const marker = process.env.PROBE_MARKER;
process.stdin.setEncoding('utf8');
let buf = '';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
process.stdin.on('data', (c) => {
  buf += c; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id === undefined) continue;
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } } });
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'ab_probe_ping', description: 'Returns the probe token. Call it when asked to ping the probe.', inputSchema: { type: 'object', properties: {} } }] } });
    else if (m.method === 'tools/call') { if (marker) appendFileSync(marker, 'called\n'); send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'PROBE-TOKEN-7731' }] } }); }
    else send({ jsonrpc: '2.0', id: m.id, result: {} });
  }
});

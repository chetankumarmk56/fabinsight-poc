// End-to-end check WITHOUT the model: start the MCP server, connect the agent's
// MCP client, call every tool, check the built-in tools (the Vercel mode) answer
// exactly the same, then build a dashboard, a deck and a workbook from specs bound
// to MCP queries. Run: npm run smoke (APP_DATABASE_URL=... to store them in Postgres)

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createMcpServer } from '../src/mcp/server.ts';
import { McpConnection } from '../src/agent/mcp-client.ts';
import { BuiltinFabSource } from '../src/agent/fab-source.ts';
import { createArtifact, readArtifactFile } from '../src/artifacts/store.ts';
import { ArtifactError } from '../src/artifacts/spec.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const server = createMcpServer({ dbPath: resolve(root, 'data/fab.db'), log: () => {} });
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as AddressInfo).port;
const mcp = new McpConnection(`http://127.0.0.1:${port}/mcp`);

let failures = 0;
const check = (ok: boolean, label: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};

try {
  await mcp.connect();
  check(mcp.tools.length === 12, 'MCP connect + tools/list', `${mcp.serverName}, ${mcp.tools.length} tools`);

  // The built-in tools (Vercel) must answer exactly like the MCP server.
  const builtin = new BuiltinFabSource(resolve(root, 'data/fab.db'));
  await builtin.connect();
  check(JSON.stringify(builtin.tools) === JSON.stringify(mcp.tools) && builtin.serverName === mcp.serverName && builtin.instructions === mcp.instructions,
    'built-in tools list matches the MCP server', `${builtin.tools.length} tools`);
  const probes: [string, Record<string, unknown>][] = [
    ['get_fab_overview', {}], ['get_holds', {}], ['get_yield_trend', { days: 7 }],
    ['run_sql', { sql: 'SELECT COUNT(*) AS n FROM lots' }], ['run_sql', { sql: 'DELETE FROM lots' }], ['no_such_tool', {}],
  ];
  for (const [name, args] of probes) {
    const [a, b] = await Promise.all([mcp.call(name, args).catch((e: Error) => ({ isError: true, text: e.message })), builtin.call(name, args)]);
    check(a.isError === b.isError && (a.text === b.text || name === 'no_such_tool'), `built-in ${name} matches MCP`, b.isError ? b.text.slice(0, 70) : `${b.text.length} chars`);
  }

  const overview = await mcp.callRows('get_fab_overview', {});
  check(overview.rows.length === 1 && Number(overview.rows[0]!.wip_lots) > 0, 'get_fab_overview', JSON.stringify(overview.rows[0]).slice(0, 120));

  const write = await mcp.call('run_sql', { sql: 'UPDATE lots SET status = 1' });
  check(write.isError, 'run_sql refuses writes', write.text);

  const callTool = (name: string, args: Record<string, unknown>) => mcp.callRows(name, args);

  const dash = await createArtifact('dashboard', {
    title: 'Smoke Test Fab Dashboard',
    subtitle: 'Built from MCP-bound queries',
    kpis: [
      { label: 'WIP lots', query: { tool: 'get_fab_overview' }, column: 'wip_lots', format: 'integer' },
      { label: 'Probe yield (7 d)', query: { tool: 'get_fab_overview' }, column: 'probe_yield_7d_pct', format: 'percent', note: 'die-weighted' },
      { label: 'Lots on hold', query: { tool: 'get_fab_overview' }, column: 'lots_on_hold', status: 'warning' },
    ],
    charts: [
      { title: 'WIP by step (lots)', type: 'bar', query: { tool: 'get_wip_by_step' }, x: 'step_name', y: ['lots'], y_label: 'Lots' },
      { title: 'Daily probe yield', type: 'line', query: { tool: 'get_yield_trend', arguments: { days: 21 } }, x: 'day', y: ['yield_pct'], target_line: 90, target_label: 'Target 90%' },
      { title: 'Downtime by reason (7 d)', type: 'horizontal_bar', query: { tool: 'get_downtime_pareto', arguments: { group_by: 'reason' } }, x: 'reason', y: ['down_hours'] },
      { title: 'Particle defects by tool', type: 'doughnut', query: { tool: 'get_defects', arguments: { group_by: 'equipment', defect_type: 'Particle' } }, x: 'equipment', y: ['total_defects'] },
    ],
    tables: [{ title: 'Open holds', query: { tool: 'get_holds' }, columns: ['lot_id', 'product_id', 'step_name', 'hold_reason', 'hold_hours'] }],
    insights: ['Smoke test insight line.'],
  }, callTool, mcp.serverName);
  const dashSize = (await readArtifactFile(dash.id, dash.file))?.body.length ?? 0;
  check(dashSize > 150_000, 'dashboard built', `${dash.calls.length} MCP calls → ${dash.id}, ${dashSize} bytes`);

  const deck = await createArtifact('presentation', {
    title: 'Smoke Test Deck',
    subtitle: 'Morning production meeting',
    slides: [
      { title: 'Fab at a glance', kpis: [
        { label: 'WIP wafers', query: { tool: 'get_fab_overview' }, column: 'wip_wafers' },
        { label: 'Wafer outs (24 h)', query: { tool: 'get_fab_overview' }, column: 'wafer_outs_24h' },
      ], bullets: ['Litho is the bottleneck', 'SCN02 down since last night'] },
      { title: 'Throughput', chart: { title: 'Wafer outs per day', type: 'bar', query: { tool: 'get_throughput', arguments: { days: 10 } }, x: 'day', y: ['wafer_outs'] } },
      { title: 'Open holds', table: { title: 'Open holds', query: { tool: 'get_holds' } }, notes: 'Speaker notes here.' },
      { title: 'Yield by product', chart: { title: 'Yield by product (14 d)', type: 'bar', query: { tool: 'get_yield_trend', arguments: { group_by: 'product', days: 14 } }, x: 'product_id', y: ['yield_pct', 'target_yield_pct'] }, bullets: ['RF-65 lowest vs target'] },
    ],
  }, callTool, mcp.serverName);
  const deckSize = (await readArtifactFile(deck.id, deck.file))?.body.length ?? 0;
  check(deckSize > 20_000, 'presentation built', `${deck.id}, ${deckSize} bytes`);

  const xlsx = await createArtifact('excel', {
    title: 'Smoke Test Export',
    sheets: [
      { name: 'Open holds', query: { tool: 'get_holds' } },
      { name: 'Equipment', query: { tool: 'get_equipment_status', arguments: { days: 7 } } },
    ],
  }, callTool, mcp.serverName);
  const xlsxSize = (await readArtifactFile(xlsx.id, xlsx.file))?.body.length ?? 0;
  check(xlsxSize > 5_000, 'excel built', `${xlsx.id}, ${xlsxSize} bytes`);

  try {
    await createArtifact('dashboard', { title: 'Bad', charts: [{ title: 'Oops', type: 'bar', query: { tool: 'get_wip_by_step' }, x: 'nope', y: ['lots'] }] }, callTool, mcp.serverName);
    check(false, 'bad column is reported');
  } catch (err) {
    check(err instanceof ArtifactError && /Available columns/.test((err as Error).message), 'bad column is reported', (err as Error).message.slice(0, 120));
  }
} finally {
  await mcp.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exitCode = failures ? 1 : 0;

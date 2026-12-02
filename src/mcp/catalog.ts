// What the fab tools are and how a call runs, shared by the two ways the agent
// reaches them: the MCP server (local development, src/mcp/server.ts) and the
// built-in mode (Vercel, src/agent/fab-source.ts). Both use this module, so a
// tool answers with exactly the same text either way.

import type { DatabaseSync } from 'node:sqlite';
import { TOOLS, validateArgs } from './tools.ts';
import { ToolError } from './guard.ts';

export const SERVER_INFO = { name: 'fab-mes-mcp', title: 'Fab MES (read-only)', version: '0.1.0' };

export const INSTRUCTIONS =
  'Read-only access to a wafer fab MES database (lots, route steps, tools, holds, tool states, probe yield, defects). ' +
  'Prefer the curated get_* tools; use describe_schema then run_sql for anything else. "Now" is fab_meta.as_of (UTC).';

/** The tools as MCP's tools/list describes them. */
export function listTools() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }));
}

export class UnknownToolError extends Error {}

/**
 * Runs one tool against the read-only database and returns MCP's tools/call result.
 * A tool failure is a result the agent can read and fix (isError), not an exception;
 * only an unknown tool name throws.
 */
export function callTool(db: DatabaseSync, name: string, rawArgs: unknown, log: (line: string) => void = () => {}) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new UnknownToolError(`Unknown tool: ${name}`);
  const started = Date.now();
  try {
    const args = validateArgs(tool, rawArgs);
    const out = tool.run(db, args);
    log(`tools/call ${name} ok ${out.rowCount} rows${out.capped ? ' (capped)' : ''} ${Date.now() - started}ms`);
    return { content: [{ type: 'text' as const, text: JSON.stringify({ tool: name, ...out }) }], isError: false };
  } catch (err) {
    const message = err instanceof ToolError ? err.message : `Query failed: ${(err as Error).message}`;
    log(`tools/call ${name} error ${Date.now() - started}ms: ${message}`);
    return { content: [{ type: 'text' as const, text: message }], isError: true };
  }
}

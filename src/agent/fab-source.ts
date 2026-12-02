// Where the agent's fab tools come from. Two sources answer the same way:
//
// - "mcp": the MCP server at MCP_URL (local development; `npm run dev` starts it).
// - "builtin": the same tools run in this process against the read-only
//   database file. Used on Vercel, which can't run a second server; the tools,
//   their SQL and their results are exactly the MCP server's (src/mcp/catalog.ts).
//
// FAB_SOURCE picks one; without it, Vercel uses "builtin" and everywhere else "mcp".

import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ToolRows } from '../artifacts/spec.ts';
import { McpConnection, rowsFromResult, type McpCallResult } from './mcp-client.ts';
import { INSTRUCTIONS, SERVER_INFO, UnknownToolError, callTool, listTools } from '../mcp/catalog.ts';
import { paths } from '../paths.ts';

export interface FabSource {
  readonly url: string;
  readonly kind: 'mcp' | 'builtin';
  tools: Tool[];
  serverName: string;
  instructions: string;
  status: 'idle' | 'connecting' | 'connected' | 'error';
  error: string | null;
  connect(): Promise<void>;
  call(name: string, args: Record<string, unknown>): Promise<McpCallResult>;
  callRows(name: string, args: Record<string, unknown>): Promise<ToolRows>;
}

/** The fab tools run in this process, on the database opened read-only. */
export class BuiltinFabSource implements FabSource {
  readonly kind = 'builtin' as const;
  readonly url: string;
  private db: DatabaseSync | null = null;
  tools: Tool[] = [];
  serverName = SERVER_INFO.name;
  instructions = INSTRUCTIONS;
  status: FabSource['status'] = 'idle';
  error: string | null = null;

  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.url = 'built in (read-only fab.db)';
  }

  connect(): Promise<void> {
    if (this.status === 'connected') return Promise.resolve();
    try {
      if (!existsSync(this.dbPath)) throw new Error(`database not found at ${this.dbPath} (run "npm run seed")`);
      this.db = new DatabaseSync(this.dbPath, { readOnly: true });
      this.tools = listTools() as Tool[];
      this.status = 'connected';
      this.error = null;
      return Promise.resolve();
    } catch (err) {
      this.status = 'error';
      this.error = `Could not open the fab database: ${(err as Error).message}`;
      return Promise.reject(new Error(this.error));
    }
  }

  async call(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    await this.connect();
    const started = Date.now();
    try {
      const r = callTool(this.db!, name, args);
      return { isError: r.isError, text: r.content.map((c) => c.text).join('\n'), ms: Date.now() - started };
    } catch (err) {
      // Same as the MCP client: an unknown tool reaches the agent as an error it can read.
      if (err instanceof UnknownToolError) return { isError: true, text: err.message, ms: Date.now() - started };
      throw err;
    }
  }

  async callRows(name: string, args: Record<string, unknown>): Promise<ToolRows> {
    return rowsFromResult(name, await this.call(name, args));
  }
}

export function createFabSource(): FabSource {
  const choice = (process.env.FAB_SOURCE ?? (process.env.VERCEL ? 'builtin' : 'mcp')).trim().toLowerCase();
  if (choice === 'builtin') return new BuiltinFabSource(paths.fabDb);
  return new McpConnection(process.env.MCP_URL ?? 'http://127.0.0.1:3333/mcp', process.env.MCP_BEARER_TOKEN || undefined);
}

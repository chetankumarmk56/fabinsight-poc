// The agent's only way to the fab data: an MCP client (the official MCP SDK)
// connected to the fab MES MCP server over Streamable HTTP.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ToolRows } from '../artifacts/spec.ts';

export interface McpCallResult { isError: boolean; text: string; ms: number }

/** Reads a tool's { columns, rows } JSON; throws with the tool's own message on error. */
export function rowsFromResult(name: string, r: McpCallResult): ToolRows {
  if (r.isError) throw new Error(`${name} failed: ${r.text}`);
  let parsed: { columns?: string[]; rows?: Record<string, unknown>[] };
  try {
    parsed = JSON.parse(r.text);
  } catch {
    throw new Error(`${name} did not return JSON rows`);
  }
  if (!Array.isArray(parsed.rows)) throw new Error(`${name} returned no "rows" array`);
  return { columns: parsed.columns ?? Object.keys(parsed.rows[0] ?? {}), rows: parsed.rows };
}

export class McpConnection {
  readonly kind = 'mcp' as const;
  readonly url: string;
  private readonly bearer?: string;
  private client: Client | null = null;
  private connecting: Promise<void> | null = null;
  tools: Tool[] = [];
  serverName = 'MCP server';
  instructions = '';
  status: 'idle' | 'connecting' | 'connected' | 'error' = 'idle';
  error: string | null = null;

  constructor(url: string, bearer?: string) {
    this.url = url;
    this.bearer = bearer;
  }

  /** Connects (once; concurrent callers share the attempt) and lists the server's tools. */
  connect(): Promise<void> {
    if (this.status === 'connected') return Promise.resolve();
    this.connecting ??= (async () => {
      this.status = 'connecting';
      try {
        const client = new Client({ name: 'fabinsight-poc-agent', version: '0.1.0' });
        const transport = new StreamableHTTPClientTransport(new URL(this.url), {
          requestInit: this.bearer ? { headers: { Authorization: `Bearer ${this.bearer}` } } : undefined,
        });
        await client.connect(transport);
        const info = client.getServerVersion();
        this.serverName = info?.name ?? 'MCP server';
        this.instructions = client.getInstructions() ?? '';
        this.tools = (await client.listTools()).tools;
        this.client = client;
        this.status = 'connected';
        this.error = null;
      } catch (err) {
        this.status = 'error';
        this.error = `Could not connect to the MCP server at ${this.url}: ${(err as Error).message}`;
        throw new Error(this.error);
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  async call(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    await this.connect();
    const started = Date.now();
    let result;
    try {
      result = await this.client!.callTool({ name, arguments: args });
    } catch (err) {
      // A dropped connection gets one reconnect; a protocol error (unknown tool) is reported as is.
      this.status = 'error';
      this.error = (err as Error).message;
      await this.connect();
      result = await this.client!.callTool({ name, arguments: args });
    }
    const content = (result.content ?? []) as { type: string; text?: string }[];
    const text = content.map((c) => (c.type === 'text' ? c.text ?? '' : `[${c.type} content]`)).join('\n');
    return { isError: Boolean(result.isError), text, ms: Date.now() - started };
  }

  /** Calls a tool that returns { columns, rows } JSON; throws with the server's message on error. */
  async callRows(name: string, args: Record<string, unknown>): Promise<ToolRows> {
    return rowsFromResult(name, await this.call(name, args));
  }

  async close() {
    await this.client?.close();
    this.client = null;
    this.status = 'idle';
  }
}

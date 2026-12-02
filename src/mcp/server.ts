// Fab MES MCP server: speaks MCP (JSON-RPC 2.0) over Streamable HTTP at POST /mcp,
// answering with plain JSON. Same protocol shape as FabOrchestrator's on-the-fly
// MCP runtimes (initialize / tools/list / tools/call, Mcp-Session-Id, optional
// Bearer), so the same URL can be registered in FabOrchestrator's Admin -> MCP.
//
// The database is opened READ-ONLY; nothing the agent sends can change it.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, validateArgs } from './tools.ts';
import { ToolError } from './guard.ts';

const SERVER_INFO = { name: 'fab-mes-mcp', title: 'Fab MES (read-only)', version: '0.1.0' };
const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const RPC = { PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 };
const MAX_BODY_BYTES = 1_000_000;

interface RpcRequest { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export interface McpServerOptions { dbPath: string; bearerToken?: string; log?: (line: string) => void }

export function createMcpServer({ dbPath, bearerToken, log = console.log }: McpServerOptions): Server {
  if (!existsSync(dbPath)) throw new Error(`Database not found at ${dbPath}. Run "npm run seed" first.`);
  const db = new DatabaseSync(dbPath, { readOnly: true });

  function handle(req: RpcRequest): unknown {
    const { method, params } = req;
    switch (method) {
      case 'initialize': {
        const asked = String(params?.protocolVersion ?? '');
        return {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            'Read-only access to a wafer fab MES database (lots, route steps, tools, holds, tool states, probe yield, defects). ' +
            'Prefer the curated get_* tools; use describe_schema then run_sql for anything else. "Now" is fab_meta.as_of (UTC).',
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) };
      case 'tools/call': {
        const name = String(params?.name ?? '');
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) throw new RpcError(RPC.INVALID_PARAMS, `Unknown tool: ${name}`);
        const started = Date.now();
        try {
          const args = validateArgs(tool, params?.arguments);
          const out = tool.run(db, args);
          log(`tools/call ${name} ok ${out.rowCount} rows${out.capped ? ' (capped)' : ''} ${Date.now() - started}ms`);
          return { content: [{ type: 'text', text: JSON.stringify({ tool: name, ...out }) }], isError: false };
        } catch (err) {
          // Tool failures are results the agent can read and fix, not protocol errors.
          const message = err instanceof ToolError ? err.message : `Query failed: ${(err as Error).message}`;
          log(`tools/call ${name} error ${Date.now() - started}ms: ${message}`);
          return { content: [{ type: 'text', text: message }], isError: true };
        }
      }
      default:
        if (method?.startsWith('notifications/')) return undefined;
        throw new RpcError(RPC.METHOD_NOT_FOUND, `Unknown method: ${method}`);
    }
  }

  function respond(req: RpcRequest): object | null {
    const isNotification = req.id === undefined;
    try {
      if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') throw new RpcError(RPC.INVALID_REQUEST, 'Invalid JSON-RPC request');
      const result = handle(req);
      return isNotification ? null : { jsonrpc: '2.0', id: req.id, result };
    } catch (err) {
      if (isNotification) return null;
      const code = err instanceof RpcError ? err.code : RPC.INTERNAL;
      return { jsonrpc: '2.0', id: req.id ?? null, error: { code, message: (err as Error).message } };
    }
  }

  async function readBody(req: IncomingMessage): Promise<string> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) throw new RpcError(RPC.INVALID_REQUEST, 'Request body too large');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  const send = (res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return send(res, 200, { status: 'ok', server: SERVER_INFO.name, tools: TOOLS.length, mcp: '/mcp' });
    }
    if (url.pathname !== '/mcp') return send(res, 404, { error: 'not found' });
    if (req.method === 'GET') return send(res, 405, { error: 'This server does not open an SSE stream; POST JSON-RPC to /mcp.' }, { allow: 'POST, DELETE' });
    if (req.method === 'DELETE') return send(res, 200, {});
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST, DELETE' });

    if (bearerToken && req.headers.authorization !== `Bearer ${bearerToken}`) {
      return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: RPC.INVALID_REQUEST, message: 'unauthorized' } });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(await readBody(req));
    } catch (err) {
      const message = err instanceof RpcError ? err.message : 'Parse error: body is not valid JSON';
      return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: RPC.PARSE, message } });
    }

    const sessionId = (req.headers['mcp-session-id'] as string | undefined) ?? randomUUID();
    const headers = { 'mcp-session-id': sessionId };
    if (Array.isArray(payload)) {
      const replies = payload.map((p) => respond(p as RpcRequest)).filter((r) => r !== null);
      return replies.length ? send(res, 200, replies, headers) : send(res, 202, undefined, headers);
    }
    const reply = respond(payload as RpcRequest);
    return reply ? send(res, 200, reply, headers) : send(res, 202, undefined, headers);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile(resolve(fileURLToPath(import.meta.url), '../../../.env')); } catch { /* no .env: defaults */ }
  const port = Number(process.env.MCP_PORT ?? 3333);
  const dbPath = resolve(fileURLToPath(import.meta.url), '../../../data/fab.db');
  const server = createMcpServer({ dbPath, bearerToken: process.env.MCP_BEARER_TOKEN || undefined });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Fab MES MCP server on http://127.0.0.1:${port}/mcp (read-only: ${dbPath})${process.env.MCP_BEARER_TOKEN ? ' — Bearer auth on' : ''}`);
  });
}

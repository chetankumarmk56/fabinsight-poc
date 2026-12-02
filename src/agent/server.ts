// Web app for the POC: serves the chat page, streams agent turns over SSE,
// serves and refreshes artifacts. Connects to the fab MCP server at MCP_URL.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpConnection } from './mcp-client.ts';
import { createLlm } from './llm.ts';
import { runTurn, type AgentEvent, type ModelMode, type TurnRecord } from './agent.ts';
import { modelName } from './llm.ts';
import { CONVERSATION_ID, getConversation, getOrCreateConversation, listConversations, recordEvent, saveConversation } from './conversations.ts';
import { artifactDir, listArtifacts, readMeta, refreshArtifact } from '../artifacts/store.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// Settings come from .env here, then from another env file named by POC_ENV_FILE
// (set in the shell or in .env; e.g. the FabOrchestrator demo's .env, for its
// LiteLLM gateway URL and key), so keys never need to be copied. A value already
// set (shell first, then .env) is never overridden by a later file.
for (const file of [resolve(ROOT, '.env'), 'POC_ENV_FILE']) {
  const path = file === 'POC_ENV_FILE' ? (process.env.POC_ENV_FILE ? resolve(ROOT, process.env.POC_ENV_FILE) : null) : file;
  if (!path) continue;
  try {
    process.loadEnvFile(path);
  } catch {
    /* file missing: use what is set so far */
  }
}

const PORT = Number(process.env.PORT ?? 3100);
const MCP_URL = process.env.MCP_URL ?? 'http://127.0.0.1:3333/mcp';
const llm = createLlm();
const mcp = new McpConnection(MCP_URL, process.env.MCP_BEARER_TOKEN || undefined);

const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'public/app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'public/styles.css', type: 'text/css; charset=utf-8' },
  '/vendor/marked.js': { file: 'node_modules/marked/lib/marked.esm.js', type: 'text/javascript; charset=utf-8' },
  '/vendor/purify.js': { file: 'node_modules/dompurify/dist/purify.es.mjs', type: 'text/javascript; charset=utf-8' },
  // Fonts served locally (no CDN): Archivo with its weight + width axes, Martian Mono for code.
  '/fonts/archivo.woff2': { file: 'node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', type: 'font/woff2' },
  '/fonts/martian-mono.woff2': { file: 'node_modules/@fontsource-variable/martian-mono/files/martian-mono-latin-wght-normal.woff2', type: 'font/woff2' },
};

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 200_000) throw new Error('Request too large');
    chunks.push(c as Buffer);
  }
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
}

const callRows = (name: string, args: Record<string, unknown>) => mcp.callRows(name, args);

async function handleChat(req: IncomingMessage, res: ServerResponse) {
  const body = await readJson(req);
  const conversationId = String(body.conversationId ?? '');
  const message = String(body.message ?? '').trim();
  const mode = (['auto', 'lookup', 'standard', 'deep'].includes(String(body.mode)) ? String(body.mode) : 'auto') as ModelMode;
  // A budget set by "Retry with $X" (USD); otherwise the answer's budget is planned from the question.
  const budgetIn = Number(body.budget);
  const budgetOverride = Number.isFinite(budgetIn) && budgetIn > 0 ? Math.min(budgetIn, 25) : undefined;
  if (!CONVERSATION_ID.test(conversationId)) return json(res, 400, { error: 'conversationId is required' });
  if (!message) return json(res, 400, { error: 'message is required' });
  const conv = getOrCreateConversation(conversationId);
  if (conv.busy) return json(res, 409, { error: 'This conversation is already answering. Wait or press Stop.' });

  conv.busy = true;
  conv.abort = new AbortController();
  if (!conv.title) conv.title = message.length > 80 ? `${message.slice(0, 77)}…` : message;
  const turn: TurnRecord = { user: message, at: new Date().toISOString(), events: [] };
  conv.turns.push(turn);
  conv.updatedAt = turn.at;
  saveConversation(conv);

  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
  // The turn runs to the end even if the page goes away; the page can pick it up again from /api/conversations/:id.
  const send = (ev: AgentEvent) => {
    recordEvent(turn, ev);
    if (!res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  };
  const started = Date.now();
  try {
    let chosen = '';
    for await (const ev of runTurn({ llm, mcp }, conv, message, conv.abort.signal, mode, budgetOverride)) {
      send(ev);
      if (ev.type === 'model') {
        chosen = `${ev.model} ${ev.effort}, score ${ev.score}, budget $${ev.budget.toFixed(2)}${ev.auto ? ` (auto: ${ev.reason}, ${ev.ms} ms)` : ` (${ev.reason})`}`;
      }
      if (ev.type === 'model_over_budget') {
        console.log(`turn ${conversationId.slice(0, 8)}: blocked, ${ev.model} would cost ~$${ev.expected.toFixed(4)} but the prompt's budget is $${ev.budget.toFixed(2)} (${ev.scenarioLabel}); suggested ${ev.suggest.model}`);
      }
      if (ev.type === 'budget_exceeded') console.log(`turn ${conversationId.slice(0, 8)}: over budget after ${ev.steps} steps, spent $${ev.spent.toFixed(4)} of $${ev.budget.toFixed(2)}, next ~$${ev.next.toFixed(4)}`);
      if (ev.type === 'done') {
        console.log(`turn ${conversationId.slice(0, 8)}: ${chosen}; ${ev.steps} steps, ${((Date.now() - started) / 1000).toFixed(1)} s, spent $${(ev.spent ?? 0).toFixed(4)}, in ${ev.usage.input} (+${ev.usage.cacheRead} cached), out ${ev.usage.output}`);
      }
    }
  } catch (err) {
    console.error(err);
    send({ type: 'error', message: `Agent error: ${(err as Error).message}` });
  } finally {
    if (!turn.events.some((e) => e.type === 'done')) recordEvent(turn, { type: 'done', steps: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
    conv.busy = false;
    conv.abort = null;
    conv.updatedAt = new Date().toISOString();
    saveConversation(conv);
    res.end();
  }
}

function serveFile(res: ServerResponse, path: string, type: string, extraHeaders: Record<string, string> = {}) {
  res.writeHead(200, { 'content-type': type, 'content-length': String(statSync(path).size), 'cache-control': 'no-store', ...extraHeaders });
  res.end(readFileSync(path));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'GET' && STATIC[path]) {
      const s = STATIC[path];
      return serveFile(res, resolve(ROOT, s.file), s.type);
    }

    if (req.method === 'GET' && path === '/api/status') {
      if (mcp.status !== 'connected') await mcp.connect().catch(() => undefined);
      return json(res, 200, {
        model: llm.model, effort: llm.effort, via: llm.via,
        autoSelect: llm.autoSelect,
        tiers: Object.values(llm.tiers).map((t) => ({ tier: t.tier, label: t.label, model: t.model, name: modelName(t.model), effort: t.effort })),
        mcp: {
          url: mcp.url, status: mcp.status, error: mcp.error, serverName: mcp.serverName,
          tools: mcp.tools.map((t) => ({ name: t.name, title: t.title ?? t.name, description: t.description ?? '' })),
        },
      });
    }

    if (req.method === 'POST' && path === '/api/chat') return await handleChat(req, res);

    const stop = /^\/api\/chat\/([A-Za-z0-9-]{8,64})\/stop$/.exec(path);
    if (req.method === 'POST' && stop) {
      getConversation(stop[1]!)?.abort?.abort();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && path === '/api/conversations') return json(res, 200, listConversations());

    const convMatch = /^\/api\/conversations\/([A-Za-z0-9-]{8,64})$/.exec(path);
    if (req.method === 'GET' && convMatch) {
      const conv = getConversation(convMatch[1]!);
      if (!conv) return json(res, 404, { error: 'No such conversation' });
      // Only what the page draws; the model-side messages stay on the server.
      return json(res, 200, { id: conv.id, title: conv.title, busy: conv.busy, turns: conv.turns });
    }

    if (req.method === 'GET' && path === '/api/artifacts') {
      return json(res, 200, listArtifacts().map((m) => ({ ...m, url: `/artifacts/${m.id}/${m.file}` })));
    }

    const refresh = /^\/api\/artifacts\/([a-z0-9-]{1,64})\/refresh$/.exec(path);
    if (req.method === 'POST' && refresh) {
      const meta = await refreshArtifact(refresh[1]!, callRows, mcp.serverName);
      return json(res, 200, { ...meta, url: `/artifacts/${meta.id}/${meta.file}` });
    }

    const art = /^\/artifacts\/([a-z0-9-]{1,64})\/([a-z]+\.(?:html|pptx|xlsx))$/.exec(path);
    if (req.method === 'GET' && art) {
      const dir = artifactDir(art[1]!);
      const meta = readMeta(art[1]!);
      if (!dir || !meta || meta.file !== art[2]) return json(res, 404, { error: 'not found' });
      const file = resolve(dir, meta.file);
      if (!file.startsWith(dir + sep) || !existsSync(file)) return json(res, 404, { error: 'not found' });
      const download = extname(file) !== '.html' || url.searchParams.has('download');
      const name = `${meta.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || meta.id}${extname(file)}`;
      return serveFile(res, file, meta.contentType, download ? { 'content-disposition': `attachment; filename="${name}"` } : {});
    }

    json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: (err as Error).message });
    else res.end();
  }
});

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`FabInsight POC on http://127.0.0.1:${PORT}  (model ${llm.model}, effort ${llm.effort}, via ${llm.via})`);
  try {
    await mcp.connect();
    console.log(`MCP: connected to ${mcp.serverName} at ${MCP_URL} — ${mcp.tools.length} tools`);
  } catch (err) {
    console.warn(`MCP: ${(err as Error).message}\n     Start it with "npm run mcp"; the app retries on the next request.`);
  }
});

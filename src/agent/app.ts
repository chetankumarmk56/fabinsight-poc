// The web app's request handler: serves the chat page, streams agent turns over
// SSE, and serves and refreshes artifacts. The same handler runs behind the local
// server (server.ts) and as the Vercel function (src/vercel/entry.ts).

import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { adminAccess, adminLogin, adminLogout, authEnabled, gate, isAdmin, login, logout, safeNext, signedIn } from './auth.ts';
import { getSettings, selectorFor, setJudge, settingsStorage } from './settings.ts';
import { tunedModelStatus } from './model-select-tuned.ts';
import { createLlm, modelName, type LlmConfig } from './llm.ts';
import { awaitingPick, canSendOn, runTurn, type AgentEvent, type ModelMode, type TurnRecord } from './agent.ts';
import { createFabSource, type FabSource } from './fab-source.ts';
import {
  CONVERSATION_ID, beginTurn, getConversation, getOrCreateConversation, listConversations, recordEvent, saveConversation, stopTurn, storageKind,
} from './conversations.ts';
import { listArtifacts, readArtifactFile, refreshArtifact } from '../artifacts/store.ts';
import { paths } from '../paths.ts';

// Made on the first request, after the caller has loaded its settings (.env locally).
let ctx: { llm: LlmConfig; fab: FabSource } | null = null;
export function appContext() {
  ctx ??= { llm: createLlm(), fab: createFabSource() };
  return ctx;
}

// Locally the server sends these itself; on Vercel the CDN sends all but "/"
// (the sign-in page, /login, is always sent by the function: see handleRequest).
const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/admin': { file: 'public/admin.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'public/app.js', type: 'text/javascript; charset=utf-8' },
  '/admin.js': { file: 'public/admin.js', type: 'text/javascript; charset=utf-8' },
  '/wafer.js': { file: 'public/wafer.js', type: 'text/javascript; charset=utf-8' },
  '/login.js': { file: 'public/login.js', type: 'text/javascript; charset=utf-8' },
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

function sendBody(res: ServerResponse, body: Buffer, type: string, extraHeaders: Record<string, string> = {}) {
  res.writeHead(200, { 'content-type': type, 'content-length': String(body.length), 'cache-control': 'no-store', ...extraHeaders });
  res.end(body);
}


async function handleChat(req: IncomingMessage, res: ServerResponse) {
  const { llm, fab } = appContext();
  const body = await readJson(req);
  const conversationId = String(body.conversationId ?? '');
  const message = String(body.message ?? '').trim();
  const mode = (['auto', 'lookup', 'standard', 'deep', 'fable'].includes(String(body.mode)) ? String(body.mode) : 'auto') as ModelMode;
  // A budget set by "Retry with $X" (USD); otherwise the answer's budget is planned from the question.
  const budgetIn = Number(body.budget);
  const budgetOverride = Number.isFinite(budgetIn) && budgetIn > 0 ? Math.min(budgetIn, 25) : undefined;
  if (!CONVERSATION_ID.test(conversationId)) return json(res, 400, { error: 'conversationId is required' });
  if (!message) return json(res, 400, { error: 'message is required' });
  const conv = await getOrCreateConversation(conversationId);
  if (conv.busy) return json(res, 409, { error: 'This conversation is already answering. Wait or press Stop.' });

  conv.busy = true;
  conv.abort = new AbortController();
  if (!conv.title) conv.title = message.length > 80 ? `${message.slice(0, 77)}…` : message;
  // The answer to "Which model should answer this?", and "This is work-related" under an off-topic reply, carry on the
  // turn they belong to, so the question isn't there twice.
  const picked = body.picked === true && mode !== 'auto';
  const workRelated = body.workRelated === true;
  const asked = conv.turns.at(-1);
  const resumes = asked !== undefined && asked.user === message && ((picked && awaitingPick(asked)) || (workRelated && canSendOn(asked)));
  const turn: TurnRecord = resumes ? asked : { user: message, at: new Date().toISOString(), events: [] };
  if (resumes) turn.events = turn.events.filter((e) => e.type !== 'done' && e.type !== 'error');
  else conv.turns.push(turn);
  conv.updatedAt = new Date().toISOString();
  const running = await beginTurn(conv);

  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
  // The turn runs to the end even if the page goes away; the page can pick it up again from /api/conversations/:id.
  const send = (ev: AgentEvent) => {
    recordEvent(turn, ev);
    running.progress();
    if (!res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  };
  const started = Date.now();
  if (workRelated) console.log(`turn ${conversationId.slice(0, 8)}: off-topic question sent on, the person says it is work-related`);
  try {
    let chosen = '';
    for await (const ev of runTurn({ llm, mcp: fab }, conv, message, conv.abort.signal, mode, budgetOverride, picked, workRelated)) {
      send(ev);
      if (ev.type === 'model') {
        const who = ev.method === 'model' ? 'fine-tuned model' : 'judge';
        const by = ev.fellBack ? `${who}, because ${ev.fellBack}` : who;
        const p = ev.modelPick;
        const model = p ? `; model ${p.agree ? 'agrees' : `would pick ${p.label} (${p.score})`}` : '';
        chosen = `${ev.model} ${ev.effort}, score ${ev.score}, budget $${ev.budget.toFixed(2)}${ev.auto ? ` (auto by ${by}: ${ev.reason}, ${ev.ms} ms${model})` : ` (${ev.reason})`}`;
      }
      if (ev.type === 'off_topic') console.log(`turn ${conversationId.slice(0, 8)}: off topic (${ev.by === 'llm' ? 'judge' : 'fine-tuned model'}), ${ev.final ? 'nothing sent' : 'asked if it is work'}`);
      if (ev.type === 'model_choice') {
        console.log(`turn ${conversationId.slice(0, 8)}: asked which model, ${ev.options.map((o) => `${o.label}${o.suggested ? ' (suggested)' : ''}`).join(' or ')}, score ${ev.score}`);
      }
      if (ev.type === 'model_over_budget') {
        console.log(`turn ${conversationId.slice(0, 8)}: blocked, ${ev.model} would cost ~$${ev.expected.toFixed(4)} but the prompt's budget is $${ev.budget.toFixed(2)} (${ev.scenarioLabel}); suggested ${ev.suggest.model}`);
      }
      if (ev.type === 'budget_exceeded') console.log(`turn ${conversationId.slice(0, 8)}: over budget after ${ev.steps} steps, spent $${ev.spent.toFixed(4)} of $${ev.budget.toFixed(2)}, next ~$${ev.next.toFixed(4)}`);
      if (ev.type === 'done' && chosen) {
        console.log(`turn ${conversationId.slice(0, 8)}: ${chosen}; ${ev.steps} steps, ${((Date.now() - started) / 1000).toFixed(1)} s, spent $${(ev.spent ?? 0).toFixed(4)}, in ${ev.usage.input} (+${ev.usage.cacheRead} cached), out ${ev.usage.output}`);
      }
    }
  } catch (err) {
    console.error(err);
    send({ type: 'error', message: `Agent error: ${(err as Error).message}` });
  } finally {
    if (!turn.events.some((e) => e.type === 'done')) recordEvent(turn, { type: 'done', steps: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
    await running.end(); // stops progress saves first, so the last save below is the one that stays
    conv.busy = false;
    conv.abort = null;
    conv.updatedAt = new Date().toISOString();
    try {
      await saveConversation(conv);
    } catch (err) {
      console.error(`saving ${conversationId.slice(0, 8)} failed: ${(err as Error).message}`);
    }
    res.end();
  }
}

/** The AI judge switch, as the admin page and the sidebar show it. */
async function judgeState(llm: LlmConfig) {
  const s = await getSettings();
  const selector = selectorFor(s, llm.selector);
  return {
    on: selector !== 'model',
    selector,
    /** "admin": set on the admin page; "server": never set there, so POC_SELECTOR decides. */
    setBy: s.judge ? 'admin' : 'server',
    changedAt: s.judgeChangedAt ?? null,
    serverDefault: llm.selector,
    model: modelName(llm.selectorModel),
    storage: settingsStorage(),
  };
}

/** GET and POST /api/admin/settings: what the admin page reads and changes. */
async function handleAdminSettings(req: IncomingMessage, res: ServerResponse) {
  const access = adminAccess(req);
  if (!isAdmin(req)) {
    if (req.method === 'GET') return json(res, 200, { access });
    return json(res, 403, { error: access === 'locked' ? 'The admin page is locked: ADMIN_PASSWORD is not set on this deployment.' : 'Sign in to the admin page first.' });
  }
  const { llm } = appContext();
  if (req.method === 'POST') {
    // A JSON body only: a form on another website can't send one, so it can't flip the switch through a visitor's browser.
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'Send JSON.' });
    const body = await readJson(req);
    if (body.judge !== 'on' && body.judge !== 'off') return json(res, 400, { error: 'judge must be "on" or "off".' });
    await setJudge(body.judge === 'on');
    console.log(`admin: AI judge turned ${body.judge}`);
  }
  // Whether the fine-tuned model loads on this server (it loads now if it hasn't yet: about half a second).
  return json(res, 200, { access, judge: await judgeState(llm), tunedModel: await tunedModelStatus() });
}

/** The request's path: the original one, also when a Vercel route hands it over as ?__path=. */
function requestUrl(req: IncomingMessage): URL {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const handed = url.searchParams.get('__path');
  if (handed !== null) {
    url.searchParams.delete('__path');
    url.pathname = `/${handed.replace(/^\/+/, '')}`;
  }
  return url;
}

export async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = requestUrl(req);
    const path = url.pathname;
    if (!gate(req, res, url)) return;

    // The sign-in page: straight on to where the link pointed when there is
    // nothing to sign in to, or the visitor already is.
    if (req.method === 'GET' && path === '/login') {
      if (!authEnabled() || signedIn(req)) {
        res.writeHead(302, { location: safeNext(url.searchParams.get('next')), 'cache-control': 'no-store' });
        res.end();
        return;
      }
      return sendBody(res, readFileSync(resolve(paths.root, 'public/login.html')), 'text/html; charset=utf-8');
    }
    if (req.method === 'POST' && path === '/api/login') return await login(req, res, await readJson(req));
    if (req.method === 'POST' && path === '/api/logout') return logout(req, res);
    if (req.method === 'POST' && path === '/api/admin/login') return await adminLogin(req, res, await readJson(req));
    if (req.method === 'POST' && path === '/api/admin/logout') return adminLogout(req, res);
    if ((req.method === 'GET' || req.method === 'POST') && path === '/api/admin/settings') return await handleAdminSettings(req, res);

    if (req.method === 'GET' && STATIC[path]) {
      const s = STATIC[path];
      const file = resolve(paths.root, s.file);
      if (!existsSync(file)) return json(res, 404, { error: 'not found' });
      return sendBody(res, readFileSync(file), s.type);
    }

    if (req.method === 'GET' && path === '/api/status') {
      const { llm, fab } = appContext();
      if (fab.status !== 'connected') await fab.connect().catch(() => undefined);
      return json(res, 200, {
        model: llm.model, effort: llm.effort, via: llm.via,
        autoSelect: llm.autoSelect,
        judge: await judgeState(llm),
        tiers: Object.values(llm.tiers).map((t) => ({ tier: t.tier, label: t.label, model: t.model, name: modelName(t.model), effort: t.effort })),
        storage: storageKind(),
        auth: authEnabled(),
        mcp: {
          url: fab.url, kind: fab.kind, status: fab.status, error: fab.error, serverName: fab.serverName,
          tools: fab.tools.map((t) => ({ name: t.name, title: t.title ?? t.name, description: t.description ?? '' })),
        },
      });
    }

    if (req.method === 'POST' && path === '/api/chat') return await handleChat(req, res);

    const stop = /^\/api\/chat\/([A-Za-z0-9-]{8,64})\/stop$/.exec(path);
    if (req.method === 'POST' && stop) {
      await stopTurn(stop[1]!);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && path === '/api/conversations') return json(res, 200, await listConversations());

    const convMatch = /^\/api\/conversations\/([A-Za-z0-9-]{8,64})$/.exec(path);
    if (req.method === 'GET' && convMatch) {
      const conv = await getConversation(convMatch[1]!);
      if (!conv) return json(res, 404, { error: 'No such conversation' });
      // Only what the page draws; the model-side messages stay on the server.
      return json(res, 200, { id: conv.id, title: conv.title, busy: conv.busy, turns: conv.turns });
    }

    if (req.method === 'GET' && path === '/api/artifacts') {
      return json(res, 200, (await listArtifacts()).map((m) => ({ ...m, url: `/artifacts/${m.id}/${m.file}` })));
    }

    const refresh = /^\/api\/artifacts\/([a-z0-9-]{1,64})\/refresh$/.exec(path);
    if (req.method === 'POST' && refresh) {
      const { fab } = appContext();
      const meta = await refreshArtifact(refresh[1]!, (name, args) => fab.callRows(name, args), fab.serverName);
      return json(res, 200, { ...meta, url: `/artifacts/${meta.id}/${meta.file}` });
    }

    const art = /^\/artifacts\/([a-z0-9-]{1,64})\/([a-z]+\.(?:html|pptx|xlsx))$/.exec(path);
    if (req.method === 'GET' && art) {
      const found = await readArtifactFile(art[1]!, art[2]!);
      if (!found) return json(res, 404, { error: 'not found' });
      const { meta, body } = found;
      const download = extname(meta.file) !== '.html' || url.searchParams.has('download');
      const name = `${meta.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || meta.id}${extname(meta.file)}`;
      return sendBody(res, body, meta.contentType, download ? { 'content-disposition': `attachment; filename="${name}"` } : {});
    }

    json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: (err as Error).message });
    else res.end();
  }
}

// Conversations are saved after every turn, so a page reload, a click away to a
// dashboard, or a server restart never loses a chat. Each record holds what the
// model sees (messages) and what the page drew (turns).
//
// Two places to keep them:
// - files: data/conversations/<id>.json (local development; one process).
// - Postgres (db/pg.ts): when the app runs on several machines, as on Vercel.
//   A request may land on a different machine from the one running the answer,
//   so a running answer saves its progress every couple of seconds with a
//   heartbeat, and Stop is a flag in the database that the running answer checks.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Conversation, type AgentEvent, type TurnRecord } from './agent.ts';
import { databaseUrl, query } from '../db/pg.ts';
import { paths } from '../paths.ts';

export const CONVERSATION_ID = /^[A-Za-z0-9-]{8,64}$/;

/** A running answer whose heartbeat is older than this was cut off (the machine stopped or hit its time limit). */
const STALE_MS = 60_000;

interface Stored {
  id: string; title: string; createdAt: string; updatedAt: string; messages: Conversation['messages']; turns: TurnRecord[];
  contextTokens?: number; lastModel?: string; lastCallAt?: number;
}
interface Loaded { stored: Stored; runningElsewhere: boolean }

interface Backend {
  /** Whether a conversation read once can be kept in memory (true only when this process is the only writer). */
  readonly cacheable: boolean;
  load(id: string): Promise<Loaded | null>;
  save(s: Stored, busy: boolean): Promise<void>;
  list(limit: number): Promise<{ id: string; title: string; updatedAt: string; turns: number }[]>;
  requestStop(id: string): Promise<void>;
  clearStop(id: string): Promise<void>;
  stopRequested(id: string): Promise<boolean>;
}

const fileBackend: Backend = {
  cacheable: true,
  async load(id) {
    const file = resolve(paths.conversationsDir, `${id}.json`);
    if (!existsSync(file)) return null;
    return { stored: JSON.parse(readFileSync(file, 'utf8')) as Stored, runningElsewhere: false };
  },
  async save(s) {
    const dir = paths.conversationsDir;
    mkdirSync(dir, { recursive: true });
    const file = resolve(dir, `${s.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(s));
    renameSync(`${file}.tmp`, file); // atomic replace: a crash never leaves half a file
  },
  async list() {
    const dir = paths.conversationsDir;
    if (!existsSync(dir)) return [];
    const ids = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    const out = [];
    for (const id of ids) {
      const c = await getConversation(id);
      if (c && c.turns.length > 0) out.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, turns: c.turns.length });
    }
    return out;
  },
  // One process: Stop reaches the running answer through memory (see stopTurn).
  async requestStop() {},
  async clearStop() {},
  async stopRequested() {
    return false;
  },
};

const pgBackend: Backend = {
  cacheable: false,
  async load(id) {
    const r = await query<{ data: string; busy: boolean; heartbeat_at: Date | null }>(
      'SELECT data, busy, heartbeat_at FROM fabinsight_conversations WHERE id = $1',
      [id],
    );
    const row = r.rows[0];
    if (!row) return null;
    const fresh = row.heartbeat_at !== null && Date.now() - row.heartbeat_at.getTime() < STALE_MS;
    return { stored: JSON.parse(row.data) as Stored, runningElsewhere: row.busy && fresh };
  },
  async save(s, busy) {
    await query(
      `INSERT INTO fabinsight_conversations (id, title, updated_at, turns, data, busy, heartbeat_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, updated_at = EXCLUDED.updated_at, turns = EXCLUDED.turns,
         data = EXCLUDED.data, busy = EXCLUDED.busy, heartbeat_at = EXCLUDED.heartbeat_at`,
      [s.id, s.title, s.updatedAt, s.turns.length, JSON.stringify(s), busy],
    );
  },
  async list(limit) {
    const r = await query<{ id: string; title: string; updated_at: string; turns: number }>(
      'SELECT id, title, updated_at, turns FROM fabinsight_conversations WHERE turns > 0 ORDER BY updated_at DESC LIMIT $1',
      [limit],
    );
    return r.rows.map((x) => ({ id: x.id, title: x.title, updatedAt: x.updated_at, turns: x.turns }));
  },
  async requestStop(id) {
    await query('UPDATE fabinsight_conversations SET stop_requested = true WHERE id = $1', [id]);
  },
  async clearStop(id) {
    await query('UPDATE fabinsight_conversations SET stop_requested = false WHERE id = $1', [id]);
  },
  async stopRequested(id) {
    const r = await query<{ stop_requested: boolean }>('SELECT stop_requested FROM fabinsight_conversations WHERE id = $1', [id]);
    return Boolean(r.rows[0]?.stop_requested);
  },
};

const backend = (): Backend => (databaseUrl() ? pgBackend : fileBackend);

/** Where chats and files are kept: shown in /api/status. "temporary" = Vercel without Postgres (lost when the machine stops). */
export function storageKind(): 'postgres' | 'files' | 'temporary' {
  return databaseUrl() ? 'postgres' : process.env.VERCEL ? 'temporary' : 'files';
}

/** Conversations in memory: every one read (files) or only those answering in this process (Postgres). */
const live = new Map<string, Conversation>();

function toStored(conv: Conversation): Stored {
  return {
    id: conv.id, title: conv.title, createdAt: conv.createdAt, updatedAt: conv.updatedAt, messages: conv.messages, turns: conv.turns,
    contextTokens: conv.contextTokens, lastModel: conv.lastModel, lastCallAt: conv.lastCallAt,
  };
}

function fromStored({ stored: s, runningElsewhere }: Loaded): Conversation {
  const conv = new Conversation(s.id);
  conv.title = s.title;
  conv.createdAt = s.createdAt;
  conv.updatedAt = s.updatedAt;
  conv.messages = s.messages;
  conv.contextTokens = s.contextTokens;
  conv.lastModel = s.lastModel;
  conv.lastCallAt = s.lastCallAt;
  conv.busy = runningElsewhere;
  // A turn that was still running when its machine stopped has no "done": close it.
  conv.turns = runningElsewhere
    ? s.turns
    : s.turns.map((t) =>
        t.events.some((e) => e.type === 'done') ? t : { ...t, events: [...t.events, { type: 'error', message: 'This answer was interrupted (the app restarted).' }] },
      );
  return conv;
}

/** The conversation from memory, else from storage, else null. */
export async function getConversation(id: string): Promise<Conversation | null> {
  if (!CONVERSATION_ID.test(id)) return null;
  const inMemory = live.get(id);
  if (inMemory) return inMemory;
  const b = backend();
  const loaded = await b.load(id);
  if (!loaded) return null;
  const conv = fromStored(loaded);
  if (b.cacheable) live.set(id, conv);
  return conv;
}

export async function getOrCreateConversation(id: string): Promise<Conversation> {
  const existing = await getConversation(id);
  if (existing) return existing;
  const conv = new Conversation(id);
  if (backend().cacheable) live.set(id, conv);
  return conv;
}

export async function saveConversation(conv: Conversation): Promise<void> {
  await backend().save(toStored(conv), conv.busy);
}

export async function listConversations(limit = 50): Promise<{ id: string; title: string; updatedAt: string; turns: number }[]> {
  const items = await backend().list(limit);
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

/**
 * Marks a conversation as answering in this process until the returned function is
 * called. While it runs: progress is saved every couple of seconds (so another
 * machine can show it), and a Stop pressed on another machine aborts it.
 */
export async function beginTurn(conv: Conversation): Promise<{ progress: () => void; end: () => Promise<void> }> {
  const b = backend();
  live.set(conv.id, conv);
  await saveConversation(conv);
  await b.clearStop(conv.id);
  if (b.cacheable) return { progress: () => {}, end: async () => {} };

  let lastSave = Date.now();
  let saving: Promise<void> | null = null;
  const save = () => {
    if (saving) return;
    lastSave = Date.now();
    saving = saveConversation(conv)
      .catch((err) => console.error(`saving progress of ${conv.id.slice(0, 8)} failed: ${(err as Error).message}`))
      .finally(() => (saving = null));
  };
  const timer = setInterval(async () => {
    if (Date.now() - lastSave > 5_000) save(); // heartbeat even while the model thinks
    try {
      if (await b.stopRequested(conv.id)) conv.abort?.abort();
    } catch {
      /* the next tick tries again */
    }
  }, 1_500);
  return {
    progress: () => {
      if (Date.now() - lastSave > 2_000) save();
    },
    end: async () => {
      clearInterval(timer);
      await saving;
      live.delete(conv.id);
    },
  };
}

/** Stops an answer: at once if it runs here, through the database if it runs elsewhere. */
export async function stopTurn(id: string): Promise<void> {
  live.get(id)?.abort?.abort();
  if (CONVERSATION_ID.test(id)) await backend().requestStop(id);
}

/** Adds an event to the turn's record: status lines are transient, text deltas are merged. */
export function recordEvent(turn: TurnRecord, ev: AgentEvent): void {
  if (ev.type === 'status') return;
  const last = turn.events[turn.events.length - 1];
  if (ev.type === 'text' && last?.type === 'text') {
    last.delta += ev.delta;
    return;
  }
  turn.events.push(ev.type === 'text' ? { ...ev } : ev);
}

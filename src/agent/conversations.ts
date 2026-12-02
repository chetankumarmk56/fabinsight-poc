// Conversations are saved to data/conversations/<id>.json after every turn, so a
// page reload, a click away to a dashboard, or a server restart never loses a
// chat. Each file holds what the model sees (messages) and what the page drew
// (turns).

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Conversation, type AgentEvent, type TurnRecord } from './agent.ts';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../data/conversations');
export const CONVERSATION_ID = /^[A-Za-z0-9-]{8,64}$/;

const live = new Map<string, Conversation>();

interface Stored {
  id: string; title: string; createdAt: string; updatedAt: string; messages: Conversation['messages']; turns: TurnRecord[];
  contextTokens?: number; lastModel?: string; lastCallAt?: number;
}

const fileOf = (id: string) => resolve(DIR, `${id}.json`);

/** The conversation from memory, else from disk, else null. */
export function getConversation(id: string): Conversation | null {
  if (!CONVERSATION_ID.test(id)) return null;
  const inMemory = live.get(id);
  if (inMemory) return inMemory;
  if (!existsSync(fileOf(id))) return null;
  const s = JSON.parse(readFileSync(fileOf(id), 'utf8')) as Stored;
  const conv = new Conversation(s.id);
  conv.title = s.title;
  conv.createdAt = s.createdAt;
  conv.updatedAt = s.updatedAt;
  conv.messages = s.messages;
  conv.contextTokens = s.contextTokens;
  conv.lastModel = s.lastModel;
  conv.lastCallAt = s.lastCallAt;
  // A turn that was still running when the server stopped has no "done": close it.
  conv.turns = s.turns.map((t) =>
    t.events.some((e) => e.type === 'done') ? t : { ...t, events: [...t.events, { type: 'error', message: 'This answer was interrupted (the app restarted).' }] },
  );
  live.set(id, conv);
  return conv;
}

export function getOrCreateConversation(id: string): Conversation {
  const existing = getConversation(id);
  if (existing) return existing;
  const conv = new Conversation(id);
  live.set(id, conv);
  return conv;
}

export function saveConversation(conv: Conversation): void {
  mkdirSync(DIR, { recursive: true });
  const stored: Stored = {
    id: conv.id, title: conv.title, createdAt: conv.createdAt, updatedAt: conv.updatedAt, messages: conv.messages, turns: conv.turns,
    contextTokens: conv.contextTokens, lastModel: conv.lastModel, lastCallAt: conv.lastCallAt,
  };
  const tmp = `${fileOf(conv.id)}.tmp`;
  writeFileSync(tmp, JSON.stringify(stored));
  renameSync(tmp, fileOf(conv.id)); // atomic replace: a crash never leaves half a file
}

export function listConversations(limit = 50): { id: string; title: string; updatedAt: string; turns: number }[] {
  if (!existsSync(DIR)) return [];
  const ids = new Set([...readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)), ...live.keys()]);
  return [...ids]
    .map((id) => getConversation(id))
    .filter((c): c is Conversation => c !== null && c.turns.length > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit)
    .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, turns: c.turns.length }));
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

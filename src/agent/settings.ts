// Settings an admin changes while the app runs (the admin page, /admin). Kept
// where chats are kept: data/settings.json locally, a Postgres table when
// deployed, so every server machine sees the same value. Read before every
// answer, from a copy that is at most a few seconds old.
//
// Today there is one setting: whether the AI judge (a Haiku call) sizes up each
// question. On, the judge decides and the fine-tuned model (model-select-tuned.ts)
// takes over only while it is down or exhausted. Off, the fine-tuned model decides
// alone, with no model call. Never set, POC_SELECTOR decides (default: judge on).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { databaseUrl, query } from '../db/pg.ts';
import { paths } from '../paths.ts';
import type { Selector } from './model-select.ts';

export interface Settings {
  /** The AI judge switch; absent until an admin first sets it. */
  judge?: 'on' | 'off';
  /** When the switch was last changed (ISO time). */
  judgeChangedAt?: string;
}

/** Where settings live: Postgres, files, or "temporary" (Vercel without Postgres: this machine only, lost when it stops). */
export function settingsStorage(): 'postgres' | 'files' | 'temporary' {
  return databaseUrl() ? 'postgres' : process.env.VERCEL ? 'temporary' : 'files';
}

const settingsFile = () => resolve(paths.dataDir, 'settings.json');

async function load(): Promise<Settings> {
  if (databaseUrl()) {
    const r = await query<{ value: string }>("SELECT value FROM fabinsight_settings WHERE key = 'app'");
    return r.rows[0] ? (JSON.parse(r.rows[0].value) as Settings) : {};
  }
  const file = settingsFile();
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Settings) : {};
}

async function store(s: Settings): Promise<void> {
  if (databaseUrl()) {
    await query(
      `INSERT INTO fabinsight_settings (key, value, updated_at) VALUES ('app', $1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(s), new Date().toISOString()],
    );
    return;
  }
  const file = settingsFile();
  mkdirSync(paths.dataDir, { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${file}.tmp`, file); // atomic replace
}

/** Other machines pick up a change within this long; this one at once. */
const CACHE_MS = 5_000;
let cache: { at: number; value: Settings } | null = null;

export async function getSettings(): Promise<Settings> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    const value = await load();
    cache = { at: Date.now(), value };
    return value;
  } catch (err) {
    // Unreadable settings must never stop an answer: use the last copy, or the server's defaults.
    console.warn(`reading settings failed, using ${cache ? 'the last copy' : 'the defaults'}: ${(err as Error).message}`);
    return cache?.value ?? {};
  }
}

export async function setJudge(on: boolean): Promise<Settings> {
  const next: Settings = { ...(await load()), judge: on ? 'on' : 'off', judgeChangedAt: new Date().toISOString() };
  await store(next);
  cache = { at: Date.now(), value: next };
  return next;
}

/** Forgets the cached copy (tests, or after a change made elsewhere). */
export function forgetCachedSettings(): void {
  cache = null;
}

/**
 * Who sizes up questions now: the admin switch when it is set (on: the judge with
 * the fine-tuned model as backup; off: the model alone), otherwise POC_SELECTOR.
 */
export function selectorFor(settings: Settings, fallback: Selector): Selector {
  if (settings.judge === 'on') return 'llm-then-model';
  if (settings.judge === 'off') return 'model';
  return fallback;
}

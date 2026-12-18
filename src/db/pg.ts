// Postgres for the app's own state (saved chats, generated files, Stop requests)
// when the app runs on more than one machine, as on Vercel. The fab data itself
// stays in the read-only SQLite file; this database never holds it.
//
// APP_DATABASE_URL picks the database anywhere. On Vercel, the DATABASE_URL or
// POSTGRES_URL that a connected Postgres (e.g. Neon) adds is used too. Without
// any, the app keeps its state in files (see conversations.ts and store.ts).

import pg from 'pg';

export function databaseUrl(): string | undefined {
  const own = process.env.APP_DATABASE_URL?.trim();
  if (own) return own;
  if (process.env.VERCEL) return process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || undefined;
  return undefined;
}

let pool: pg.Pool | null = null;
let schema: Promise<void> | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fabinsight_conversations (
  id             text PRIMARY KEY,
  title          text NOT NULL DEFAULT '',
  updated_at     text NOT NULL,
  turns          integer NOT NULL DEFAULT 0,
  data           text NOT NULL,
  busy           boolean NOT NULL DEFAULT false,
  heartbeat_at   timestamptz,
  stop_requested boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS fabinsight_conversations_updated ON fabinsight_conversations (updated_at DESC);
CREATE TABLE IF NOT EXISTS fabinsight_artifacts (
  id           text PRIMARY KEY,
  meta         text NOT NULL,
  spec         text NOT NULL,
  body         bytea NOT NULL,
  refreshed_at text NOT NULL
);
CREATE INDEX IF NOT EXISTS fabinsight_artifacts_refreshed ON fabinsight_artifacts (refreshed_at DESC);
CREATE TABLE IF NOT EXISTS fabinsight_settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at text NOT NULL
);
`;

function getPool(): pg.Pool {
  const url = databaseUrl();
  if (!url) throw new Error('No Postgres configured (APP_DATABASE_URL, or DATABASE_URL on Vercel).');
  // Few connections: each function instance serves one or a few requests at a time.
  pool ??= new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  return pool;
}

/** Runs a query, creating the app's tables first if this database doesn't have them yet. */
export async function query<R extends pg.QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<pg.QueryResult<R>> {
  const p = getPool();
  schema ??= p.query(SCHEMA).then(
    () => undefined,
    (err: Error) => {
      schema = null; // retry on the next query
      throw new Error(`Could not prepare the app's tables in Postgres: ${err.message}`);
    },
  );
  await schema;
  return p.query<R>(text, params);
}

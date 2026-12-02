// Read-only SQL guard for the run_sql tool. The database is also opened
// read-only, so this is a second line of defence that gives the agent a clear
// reason instead of a driver error.

export class ToolError extends Error {}

/** Blanks out string literals, quoted identifiers and comments so keywords inside them don't count. */
function stripLiteralsAndComments(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/`[^`]*`/g, '``')
    .replace(/\[[^\]]*\]/g, '[]')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

const FORBIDDEN = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|TRUNCATE|REPLACE\s+INTO|LOAD_EXTENSION)\b/i;

export function assertReadOnlySql(sql: string): string {
  const text = sql.trim().replace(/;\s*$/, '');
  if (!text) throw new ToolError('The sql argument is empty.');
  const bare = stripLiteralsAndComments(text);
  if (bare.includes(';')) throw new ToolError('Only one statement is allowed per call.');
  if (!/^\s*(SELECT|WITH)\b/i.test(bare)) throw new ToolError('Only read-only SELECT queries (optionally starting with WITH) are allowed.');
  const bad = FORBIDDEN.exec(bare);
  if (bad) throw new ToolError(`"${bad[1]!.toUpperCase()}" is not allowed: this connection is read-only.`);
  return text;
}

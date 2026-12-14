// Checks one batch's scores: valid JSON, every id once, the right fields and values.
// Usage: node check-scores.mjs <batch number>
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const b = String(process.argv[2] ?? '').padStart(2, '0');
const want = readFileSync(join(here, 'batches', `batch-${b}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l).id);
const SCEN = new Set(['greeting', 'lookup', 'analysis', 'root_cause', 'export', 'dashboard', 'deck']);
const files = readdirSync(join(here, 'scores')).filter((f) => f === `scores-${b}.json` || (f.startsWith(`scores-${b}-part`) && f.endsWith('.json')));
const problems = [];
const got = new Map();
for (const f of files) {
  let data;
  try { data = JSON.parse(readFileSync(join(here, 'scores', f), 'utf8')); } catch (e) { problems.push(`${f}: not valid JSON (${e.message})`); continue; }
  for (const s of data.scores ?? []) {
    if (got.has(s.id)) problems.push(`${s.id}: scored twice`);
    got.set(s.id, s);
    if (!SCEN.has(s.scenario)) problems.push(`${s.id}: bad scenario ${s.scenario}`);
    for (const k of ['reasoning', 'subtasks', 'output', 'context']) if (!Number.isInteger(s[k]) || s[k] < 1 || s[k] > 5) problems.push(`${s.id}: bad ${k} ${s[k]}`);
  }
}
const missing = want.filter((id) => !got.has(id));
const extra = [...got.keys()].filter((id) => !want.includes(id));
if (missing.length) problems.push(`${missing.length} ids not scored, e.g. ${missing.slice(0, 5).join(', ')}`);
if (extra.length) problems.push(`${extra.length} ids not in the batch, e.g. ${extra.slice(0, 5).join(', ')}`);
console.log(`batch ${b}: ${files.length} files, ${got.size} of ${want.length} scored`);
console.log(problems.length ? `${problems.length} problems:\n${problems.slice(0, 30).join('\n')}` : 'no problems');

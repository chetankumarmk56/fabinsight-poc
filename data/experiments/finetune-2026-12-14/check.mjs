// Checks one writer's files: valid JSON, the right shape, counts by kind, repeats across the writer's
// files and exact copies of old questions (case, spacing and end marks ignored).
// Usage (from the project folder): node data/experiments/finetune-2026-12-14/check.mjs <letter>
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const letter = (process.argv[2] ?? '').toUpperCase();
const KINDS = new Set(['greeting', 'lookup', 'analysis', 'root_cause', 'export', 'dashboard', 'deck', 'followup']);
const norm = (q) => q.toLowerCase().replace(/[?.!,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
const old = new Set(JSON.parse(readFileSync(join(here, '../finetune-2026-12-09/items-all.json'), 'utf8')).map((r) => norm(r.question)));
const dir = join(here, 'writers');
const files = readdirSync(dir).filter((f) => f.startsWith(`writer-${letter}-part`) && f.endsWith('.json')).sort();
const problems = [];
const kinds = {};
const ids = new Set();
const mine = new Map();
let questions = 0;
for (const f of files) {
  let data;
  try { data = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { problems.push(`${f}: not valid JSON (${e.message})`); continue; }
  if (!Array.isArray(data.threads)) { problems.push(`${f}: no "threads" list`); continue; }
  if (data.threads.length > 200) problems.push(`${f}: ${data.threads.length} threads, at most 200 per file`);
  for (const t of data.threads) {
    if (!/^n[A-Z]\d{4}$/.test(t.id ?? '')) problems.push(`${f}: bad id ${t.id}`);
    if (ids.has(t.id)) problems.push(`${f}: id ${t.id} used twice`);
    ids.add(t.id);
    if (!KINDS.has(t.kind)) problems.push(`${f} ${t.id}: unknown kind ${t.kind}`);
    const qs = Array.isArray(t.questions) ? t.questions : [];
    if (t.kind === 'followup' ? qs.length < 2 || qs.length > 5 : qs.length !== 1) problems.push(`${f} ${t.id}: ${qs.length} questions for kind ${t.kind}`);
    kinds[t.kind] = (kinds[t.kind] ?? 0) + qs.length;
    for (const q of qs) {
      questions++;
      if (typeof q !== 'string' || !q.trim()) { problems.push(`${f} ${t.id}: empty question`); continue; }
      const k = norm(q);
      // Short replies like "why?" or "thanks" may repeat inside chats; only longer ones must be new.
      if (k.split(' ').length >= 4) {
        if (old.has(k)) problems.push(`${f} ${t.id}: copies an old question: "${q}"`);
        if (mine.has(k)) problems.push(`${f} ${t.id}: same as ${mine.get(k)}: "${q}"`);
        mine.set(k, t.id);
      }
    }
  }
}
console.log(`writer ${letter}: ${files.length} files, ${ids.size} threads, ${questions} questions`);
console.log('questions by kind:', JSON.stringify(kinds));
console.log(problems.length ? `${problems.length} problems:\n${problems.slice(0, 40).join('\n')}` : 'no problems');

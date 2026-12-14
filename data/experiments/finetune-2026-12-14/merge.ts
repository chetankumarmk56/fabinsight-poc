// Round 2: merges the writers' files, removes repeats and near-copies, and splits the new chats into
// training, validation and a fresh test set.
//  - Exact repeats (case, spacing and end marks ignored) of any old question, or of a new one already kept: dropped.
//  - Near-copies by meaning (bge-small, similarity >= 0.92, as in round 1): a new chat is dropped if any of its
//    questions is that close to an old TEST question (so the tests stay unseen); a one-question chat is also
//    dropped if it is that close to any old question or to a new one already kept.
//  - The split is by chat, per writer, the same way every time: 10% test, 10% validation, 80% training.
// Usage (from the project folder): node data/experiments/finetune-2026-12-14/merge.ts
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const PROJECT = 'C:/Users/Chetan/Desktop/fabinsight-poc';
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(PROJECT, 'package.json'));
const { pipeline, env } = await import(pathToFileURL(require.resolve('@huggingface/transformers')).href);

const KINDS = new Set(['greeting', 'lookup', 'analysis', 'root_cause', 'export', 'dashboard', 'deck', 'followup']);
const norm = (q: string) => q.toLowerCase().replace(/[?.!,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
const words = (q: string) => norm(q).split(' ').length;

// Old questions: every set, and the tests on their own.
const old = JSON.parse(readFileSync(join(here, '../finetune-2026-12-09/items-all.json'), 'utf8')).filter((r: any) => !r.typos);
const oldAll = [...new Set(old.map((r: any) => r.question as string))];
const oldTests = [...new Set(old.filter((r: any) => r.split !== 'practice').map((r: any) => r.question as string))];
const oldNorm = new Set(oldAll.map(norm));

// New chats.
interface Thread { id: string; kind: string; writer: string; questions: string[]; set?: string }
const threads: Thread[] = [];
let bad = 0;
const dir = join(here, 'writers');
for (const f of readdirSync(dir).filter((f) => /^writer-[A-Z]-part\d+\.json$/.test(f)).sort()) {
  const writer = f.split('-')[1]!;
  for (const t of JSON.parse(readFileSync(join(dir, f), 'utf8')).threads) {
    const questions = (t.questions ?? []).map((q: unknown) => String(q).trim()).filter(Boolean);
    const ok = KINDS.has(t.kind) && (t.kind === 'followup' ? questions.length >= 2 && questions.length <= 5 : questions.length === 1);
    if (!ok) { bad++; continue; }
    threads.push({ id: t.id, kind: t.kind, writer, questions });
  }
}
const written = threads.reduce((s, t) => s + t.questions.length, 0);
console.log(`written: ${threads.length} chats, ${written} questions (${bad} malformed chats skipped)`);

// Exact repeats.
const seen = new Set<string>();
let exact = 0;
const unique = threads.filter((t) => {
  const long = t.questions.map(norm).filter((q) => q.split(' ').length >= 4);
  const key = t.questions.map(norm).join(' || ');
  if (seen.has(key) || (t.kind !== 'followup' && long.some((q) => oldNorm.has(q)))) { exact++; return false; }
  seen.add(key);
  return true;
});
console.log(`exact repeats dropped: ${exact}`);

// Near-copies, by meaning.
env.allowRemoteModels = false;
env.localModelPath = resolve(PROJECT, 'data/models') + '/';
const embed = await pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', { dtype: 'q8' });
const vecs = async (texts: string[]) => {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 64) {
    const t = await embed(texts.slice(i, i + 64), { pooling: 'mean', normalize: true });
    const d = t.data as Float32Array; const n = t.dims[1];
    for (let j = 0; j < t.dims[0]; j++) out.push(d.slice(j * n, (j + 1) * n));
  }
  return out;
};
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };
const best = (v: Float32Array, pool: Float32Array[]) => { let m = -1, at = -1; pool.forEach((w, i) => { const s = dot(v, w); if (s > m) { m = s; at = i; } }); return { s: m, at }; };
const LIMIT = 0.92;
const allV = await vecs(oldAll);
const testV = await vecs(oldTests);
const kept: Thread[] = [];
const keptV: Float32Array[] = [];
const keptText: string[] = [];
const dropped: string[] = [];
for (const t of unique) {
  const qs = t.questions.filter((q) => words(q) >= 4);
  const v = qs.length ? await vecs(qs) : [];
  const nearTest = v.map((x) => best(x, testV)).find((b) => b.s >= LIMIT);
  if (nearTest) { dropped.push(`test  ${nearTest.s.toFixed(3)}  ${t.questions.join(' | ')}  ~  ${oldTests[nearTest.at]}`); continue; }
  if (t.kind !== 'followup' && v.length) {
    const o = best(v[0]!, allV);
    if (o.s >= LIMIT) { dropped.push(`old   ${o.s.toFixed(3)}  ${t.questions[0]}  ~  ${oldAll[o.at]}`); continue; }
    const n = best(v[0]!, keptV);
    if (n.s >= LIMIT) { dropped.push(`new   ${n.s.toFixed(3)}  ${t.questions[0]}  ~  ${keptText[n.at]}`); continue; }
    keptV.push(v[0]!); keptText.push(t.questions[0]!);
  }
  kept.push(t);
}
console.log(`near-copies dropped: ${dropped.length} (of an old test question ${dropped.filter((d) => d.startsWith('test')).length}, of another old question ${dropped.filter((d) => d.startsWith('old')).length}, of a new one ${dropped.filter((d) => d.startsWith('new')).length})`);
for (const d of dropped.slice(0, 12)) console.log('  ', d);

// Split by chat, per writer, the same way every time.
const hash = (s: string) => { let h = 0x811c9dc5; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0; return h; };
for (const w of [...new Set(kept.map((t) => t.writer))]) {
  const mine = kept.filter((t) => t.writer === w).sort((a, b) => hash(a.id) - hash(b.id));
  const total = mine.reduce((s, t) => s + t.questions.length, 0);
  let n = 0;
  for (const t of mine) {
    t.set = n < total * 0.1 ? 'test' : n < total * 0.2 ? 'val' : 'train';
    n += t.questions.length;
  }
}
const count: Record<string, number> = {};
for (const t of kept) for (const k of [t.set!, `writer ${t.writer}`]) count[k] = (count[k] ?? 0) + t.questions.length;
writeFileSync(join(here, 'questions.json'), JSON.stringify({
  about: 'Round 2 questions (14 Dec 2026) for Auto: MES questions from FAB-7 and other sites (writers H-N) and general ones (writer O). set "train" and "val" for training; "test" only to report results. Repeats and near-copies of older questions were removed.',
  threads: kept,
}, null, 1));
console.log(`kept: ${kept.length} chats, ${kept.reduce((s, t) => s + t.questions.length, 0)} questions`, JSON.stringify(count));

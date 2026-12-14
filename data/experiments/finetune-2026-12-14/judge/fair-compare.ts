// The fair test: the current and the new model (the app's own code, 8-bit) against the majority of three opinions,
// on all questions and on the settled ones (all three opinions the same). Also how often a model's tier is one that
// at least one opinion gave ("defensible"), i.e. it picked a side of a close call rather than being plainly wrong.
// Usage (from the project folder): node data/experiments/finetune-2026-12-14/judge/fair-compare.ts <new model dir>
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT = 'C:/Users/Chetan/Desktop/fabinsight-poc';
const here = dirname(fileURLToPath(import.meta.url));
const { assessByModel } = await import(pathToFileURL(resolve(PROJECT, 'src/agent/model-select-tuned.ts')).href);
const { tierFor, weightedScore } = await import(pathToFileURL(resolve(PROJECT, 'src/agent/budget.ts')).href);
const gold = JSON.parse(readFileSync(join(here, 'fair-gold.json'), 'utf8')) as Record<string, { gold: number; settled: boolean; tiers: number[]; split: string }>;
const rows = (JSON.parse(readFileSync(join(here, '../items-v2.json'), 'utf8')) as any[]).filter((r) => gold[r.key]);
const ORDER: Record<string, number> = { lookup: 0, standard: 1, deep: 2 };
const dirs = { current: resolve(PROJECT, 'models/fine-tuned-bge-small'), new: resolve(process.argv[2]!) };
const got: Record<string, number[]> = { current: [], new: [] };
for (const [name, dir] of Object.entries(dirs)) {
  for (const r of rows) got[name]!.push(ORDER[tierFor(weightedScore((await assessByModel(r.question, r.earlier, dir)).dims))]!);
}
const writer = (r: any) => r.writer ?? '';
const GROUPS: [string, (r: any) => boolean][] = [
  ['Round 1: everyday', (r) => ['fresh', 'holdout', 'newtest'].includes(r.split)],
  ['Round 1: tricky', (r) => ['meaning', 'newtricky'].includes(r.split)],
  ['Round 1: all', (r) => ['fresh', 'holdout', 'newtest', 'meaning', 'newtricky'].includes(r.split)],
  ['Round 1: typos', (r) => r.split === 'typos'],
  ['Round 2: FAB-7', (r) => r.split === 'test2' && 'HIJ'.includes(writer(r))],
  ['Round 2: other sites', (r) => r.split === 'test2' && 'KLM'.includes(writer(r))],
  ['Round 2: messy, tricky', (r) => r.split === 'test2' && writer(r) === 'N'],
  ['Round 2: general', (r) => r.split === 'test2' && writer(r) === 'O'],
  ['Round 2: all', (r) => r.split === 'test2'],
  ['Everything (no typos)', (r) => r.split !== 'typos'],
];
function chance(a: number, b: number): number {
  const n = a + b; let p = 0;
  for (let i = 0; i <= Math.min(a, b); i++) { let c = 1; for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1); p += c / 2 ** n; }
  return Math.min(1, 2 * p);
}
const pct = (a: number, n: number) => (n ? `${((100 * a) / n).toFixed(1)}%` : '-');
console.log(`${'Questions'.padEnd(30)} ${'all: current'.padStart(13)} ${'new'.padStart(7)}  ${'settled: current'.padStart(17)} ${'new'.padStart(7)}  ${'defensible: cur'.padStart(16)} ${'new'.padStart(7)}  only new / only current right (chance)`);
for (const [name, pick] of GROUPS) {
  const idx = rows.map((r, i) => (pick(r) ? i : -1)).filter((i) => i >= 0);
  const g = (i: number) => gold[rows[i].key]!;
  const ok = (m: string, i: number) => got[m]![i] === g(i).gold;
  const settled = idx.filter((i) => g(i).settled);
  const fair = (m: string, i: number) => g(i).tiers.includes(got[m]![i]!);
  const onlyNew = idx.filter((i) => ok('new', i) && !ok('current', i)).length;
  const onlyCur = idx.filter((i) => ok('current', i) && !ok('new', i)).length;
  console.log(`${`${name} (${idx.length})`.padEnd(30)} ${pct(idx.filter((i) => ok('current', i)).length, idx.length).padStart(13)} ${pct(idx.filter((i) => ok('new', i)).length, idx.length).padStart(7)}  `
    + `${pct(settled.filter((i) => ok('current', i)).length, settled.length).padStart(17)} ${pct(settled.filter((i) => ok('new', i)).length, settled.length).padStart(7)}  `
    + `${pct(idx.filter((i) => fair('current', i)).length, idx.length).padStart(16)} ${pct(idx.filter((i) => fair('new', i)).length, idx.length).padStart(7)}  ${onlyNew} / ${onlyCur} (${chance(onlyNew, onlyCur).toFixed(3)})`);
}

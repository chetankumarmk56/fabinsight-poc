// Round 2: the app's own code (model-select-tuned.ts, 8-bit model) with the current model and a new one, on every
// test question, against the Haiku judge's tier. Nothing here was trained on or used to choose anything.
// Usage (from the project folder): node data/experiments/finetune-2026-12-14/compare.ts <new model dir>
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT = 'C:/Users/Chetan/Desktop/fabinsight-poc';
const here = dirname(fileURLToPath(import.meta.url));
const { assessByModel } = await import(pathToFileURL(resolve(PROJECT, 'src/agent/model-select-tuned.ts')).href);
const { tierFor, weightedScore } = await import(pathToFileURL(resolve(PROJECT, 'src/agent/budget.ts')).href);

const dirs = { current: resolve(PROJECT, 'models/fine-tuned-bge-small'), new: resolve(process.argv[2]!) };
const rows = JSON.parse(readFileSync(join(here, 'items-v2.json'), 'utf8')).filter((r: any) => !['train', 'train2', 'val', 'val2'].includes(r.split));
const ORDER = { lookup: 0, standard: 1, deep: 2 } as Record<string, number>;
const got: Record<string, number[]> = { current: [], new: [] };
const ref = rows.map((r: any) => ORDER[tierFor(weightedScore(r.judge.dims))]!);
for (const [name, dir] of Object.entries(dirs)) {
  for (const r of rows) {
    const a = await assessByModel(r.question, r.earlier, dir);
    got[name]!.push(ORDER[tierFor(weightedScore(a.dims))]!);
  }
}

const GROUPS: [string, (r: any) => boolean][] = [
  ['Round 1 tests: everyday', (r) => ['fresh', 'holdout', 'newtest'].includes(r.split)],
  ['Round 1 tests: tricky', (r) => ['meaning', 'newtricky'].includes(r.split)],
  ['Round 1 tests: all', (r) => ['fresh', 'holdout', 'newtest', 'meaning', 'newtricky'].includes(r.split)],
  ['Round 1 tests: typos', (r) => r.split === 'typos'],
  ['New test: FAB-7 (H, I, J)', (r) => r.split === 'test2' && 'HIJ'.includes(r.writer)],
  ['New test: other sites (K, L, M)', (r) => r.split === 'test2' && 'KLM'.includes(r.writer)],
  ['New test: messy, tricky (N)', (r) => r.split === 'test2' && r.writer === 'N'],
  ['New test: general (O)', (r) => r.split === 'test2' && r.writer === 'O'],
  ['New test: all', (r) => r.split === 'test2'],
];
/** McNemar's exact test: how likely a split this uneven is if the two were equally good. */
function chance(a: number, b: number): number {
  const n = a + b; let p = 0;
  for (let i = 0; i <= Math.min(a, b); i++) { let c = 1; for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1); p += c / 2 ** n; }
  return Math.min(1, 2 * p);
}
const pct = (a: number, n: number) => `${((100 * a) / n).toFixed(1)}%`;
console.log(`${'Questions'.padEnd(34)} ${'current'.padStart(8)} ${'new'.padStart(8)}   only new right / only current right (chance)   new's misses: too small / too big`);
for (const [name, pick] of GROUPS) {
  const idx = rows.map((r: any, i: number) => (pick(r) ? i : -1)).filter((i: number) => i >= 0);
  if (!idx.length) continue;
  const ok = (k: string) => idx.map((i: number) => got[k]![i] === ref[i]);
  const c = ok('current'); const n = ok('new');
  const onlyNew = n.filter((x: boolean, j: number) => x && !c[j]).length;
  const onlyCur = c.filter((x: boolean, j: number) => x && !n[j]).length;
  const small = idx.filter((i: number) => got.new![i]! < ref[i]).length;
  const big = idx.filter((i: number) => got.new![i]! > ref[i]).length;
  console.log(`${`${name} (${idx.length})`.padEnd(34)} ${pct(c.filter(Boolean).length, idx.length).padStart(8)} ${pct(n.filter(Boolean).length, idx.length).padStart(8)}   ${`${onlyNew} / ${onlyCur} (${chance(onlyNew, onlyCur).toFixed(3)})`.padEnd(44)} ${small} / ${big}`);
}

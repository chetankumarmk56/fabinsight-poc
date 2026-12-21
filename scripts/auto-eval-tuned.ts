// Re-checks the fine-tuned model (src/agent/model-select-tuned.ts), run exactly as the
// app runs it, against the AI judge's saved scores. The word rules (retired from the
// app on 10 December 2026) are shown beside it as a yardstick. Only test questions the
// model never trained on. No model calls: the judge's scores are saved.
// It compares the tiers the SCORES add up to. Since 21 December 2026 the app picks the tier
// from the level instead, and uses the scores for the budget.
//
//   npm run auto-eval:tuned
//
// The test questions: the held-out, "fresh" and "meaning" questions in test/auto-eval/,
// the held-out ones again with spelling mistakes, and the 140 written on 9 December 2026
// by a separate writer (test/auto-eval/generated/, sets "newtest" and "newtricky").
// docs/fine-tuning-experiment.md explains them and has the results.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, loadItems, misspell, readJudge, type Judged, type Pair } from './auto-eval.ts';
import { assessByRules } from '../src/agent/model-select-rules.ts';
import { assessByModel } from '../src/agent/model-select-tuned.ts';

const GENERATED = resolve(dirname(fileURLToPath(import.meta.url)), '../test/auto-eval/generated');

interface Row { id: string; set: string; question: string; earlier: string[]; judge: Judged }
const rows: Row[] = [];
const judged = readJudge().passes[0] ?? {};
for (const it of loadItems()) {
  const j = judged[it.id];
  if (!j || j.failed || it.split === 'train') continue; // practice questions: the model trained on them
  rows.push({ id: it.id, set: it.split, question: it.question, earlier: it.earlier, judge: j });
  if (it.split === 'holdout') {
    rows.push({ id: `${it.id} typos`, set: 'typos', question: misspell(it.question, it.id), earlier: it.earlier.map((e, k) => misspell(e, `${it.id}.${k}`)), judge: j });
  }
}
const generated = JSON.parse(readFileSync(resolve(GENERATED, 'questions.json'), 'utf8')) as { threads: { id: string; set: string; questions: string[] }[] };
const generatedJudge = (JSON.parse(readFileSync(resolve(GENERATED, 'judge-scores.json'), 'utf8')) as { scores: Record<string, Judged> }).scores;
for (const t of generated.threads) {
  if (t.set === 'gen') continue; // practice
  t.questions.forEach((question, i) => {
    const j = generatedJudge[`${t.id}.${i + 1}`];
    if (j && !j.failed) rows.push({ id: `${t.id}.${i + 1}`, set: t.set, question, earlier: t.questions.slice(Math.max(0, i - 3), i), judge: j });
  });
}

// Both methods on every question; the model's time per question too.
const pairs = { rules: [] as Pair[], model: [] as Pair[] };
const times: number[] = [];
await assessByModel('hello', []); // load it first, so the times are per question
for (const r of rows) {
  const base = { id: r.id, question: r.question, earlier: r.earlier, ref: r.judge };
  pairs.rules.push({ ...base, got: assessByRules(r.question, r.earlier) });
  const started = performance.now();
  pairs.model.push({ ...base, got: await assessByModel(r.question, r.earlier) });
  times.push(performance.now() - started);
}

/** McNemar's exact test: how likely a split this uneven (or more) is if the two were equally good. */
function chance(a: number, b: number): number {
  const n = a + b;
  let p = 0;
  for (let i = 0; i <= Math.min(a, b); i++) {
    let c = 1;
    for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1);
    p += c / 2 ** n;
  }
  return Math.min(1, 2 * p);
}

const GROUPS: [string, string[]][] = [
  ['Everyday', ['fresh', 'holdout', 'newtest']],
  ['Tricky wording', ['meaning', 'newtricky']],
  ['All', ['fresh', 'holdout', 'newtest', 'meaning', 'newtricky']],
  ['With typos', ['typos']],
];
const pct = (a: number, n: number) => `${((100 * a) / n).toFixed(1)}%`;
console.log(`Same tier as the AI judge, on ${rows.length} test questions the model never trained on:\n`);
console.log(`${'questions'.padEnd(22)} ${'rules'.padStart(7)} ${'model'.padStart(7)}   model better / rules better (chance)   model's misses: smaller / bigger`);
for (const [name, sets] of GROUPS) {
  const pick = (list: Pair[]) => compare(list.filter((_, i) => sets.includes(rows[i]!.set)));
  const r = pick(pairs.rules);
  const m = pick(pairs.model);
  const okR = r.rows.map((x) => x.refTier === x.gotTier);
  const okM = m.rows.map((x) => x.refTier === x.gotTier);
  const onlyM = okM.filter((ok, i) => ok && !okR[i]).length;
  const onlyR = okR.filter((ok, i) => ok && !okM[i]).length;
  console.log(`${`${name} (${r.n})`.padEnd(22)} ${pct(r.sameTier, r.n).padStart(7)} ${pct(m.sameTier, m.n).padStart(7)}   ${`${onlyM} / ${onlyR} (${chance(onlyM, onlyR).toFixed(4)})`.padEnd(37)}  ${m.smaller} / ${m.bigger}`);
}
times.sort((a, b) => a - b);
console.log(`\nThe model took ${times[times.length >> 1]!.toFixed(1)} ms a question (median), ${times.at(-1)!.toFixed(1)} ms at most.`);
console.log('"chance": how likely a split this uneven is if the two were equally good; under 0.05 is a real difference.');

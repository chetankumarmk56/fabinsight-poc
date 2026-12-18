// The embeddings experiment: does a nearest-examples scorer (src/agent/model-select-embed.ts),
// alone or combined with the word rules, match the AI judge better than the word rules alone?
//
//   npm run auto-eval:embed                 run the experiment (the models must be in data/models)
//   npm run auto-eval:embed -- --download   fetch the two models into data/models first (about 56 MB)
//
// Method:
//  - Examples: the 84 training questions and the 320 extra training questions, with the judge's scores.
//  - Tuning: every setting (model, text, k, how votes are combined with the rules) is chosen by
//    leave-one-out on the 320 extra training questions (each scored from all the OTHER examples).
//    Those questions were never used to tune the word rules, so the comparison with them is fair.
//  - Reporting, once, with the chosen settings: the 53 held-out questions, the same with typos, and
//    the 40 "meaning" questions written separately to hide their category from their words.

import { resolve } from 'node:path';
import { loadItems, readJudge, misspell, compare, summary, details, type Item, type Judged, type Pair, type Agreement } from './auto-eval.ts';
import { loadEmbedder, nearest, predict, trainClassifiers, vote, type Classifiers, type Example, type Embed, type Vote } from '../src/agent/model-select-embed.ts';
import { assessByRules } from '../src/agent/model-select-rules.ts';
import { paths } from '../src/paths.ts';
import type { Assessment } from '../src/agent/model-select-rules.ts';
import type { Scenario } from '../src/agent/budget.ts';

const MODELS = ['Xenova/all-MiniLM-L6-v2', 'Xenova/bge-small-en-v1.5'];
const CACHE = resolve(paths.root, 'data/models');
const download = process.argv.includes('--download');

const judge = readJudge().passes[0] ?? {};
const all = loadItems().filter((it) => judge[it.id] && !judge[it.id]!.failed);
const pool = all.filter((it) => it.split === 'train'); // base training + extra training
const tuneOn = pool.filter((it) => it.source === 'extra');
const sets: [string, Item[], boolean][] = [
  ['held-out (53)', all.filter((it) => it.split === 'holdout'), false],
  ['held-out with typos', all.filter((it) => it.split === 'holdout'), true],
  ['meaning set (40)', all.filter((it) => it.split === 'meaning'), false],
  ['fresh test set (100)', all.filter((it) => it.split === 'fresh'), false],
];

type TextMode = 'question' | 'with-previous';
const textOf = (q: string, earlier: string[], mode: TextMode) => (mode === 'with-previous' && earlier.length ? `${earlier.at(-1)} | ${q}` : q);
const asked = (it: Item, typos: boolean) => ({
  question: typos ? misspell(it.question, it.id) : it.question,
  earlier: typos ? it.earlier.map((e, k) => misspell(e, `${it.id}.${k}`)) : it.earlier,
});

/** How the neighbours' vote and the rules are put together. */
type Strategy =
  | { kind: 'rules' }
  | { kind: 'knn' }
  | { kind: 'gate'; min: number } // the vote when the closest example is at least this alike, else the rules
  | { kind: 'blend'; alpha: number; share: number } // scores: alpha of the vote + the rest from the rules; scenario: the vote's if it won this share
  | { kind: 'max'; share: number }; // each score: the larger of the vote's and the rules'; scenario as blend
interface Setting { model: string; text: TextMode; k: number; sharp: number; strategy: Strategy; followUps: 'vote' | 'rules' }

const name = (s: Setting) => {
  const st = s.strategy;
  const how = st.kind === 'gate' ? `gate ${st.min}` : st.kind === 'blend' ? `blend ${st.alpha}/${st.share}` : st.kind === 'max' ? `max /${st.share}` : st.kind;
  return `${s.model.split('/')[1]} · ${s.text} · k${s.k} · sharp ${s.sharp} · ${how} · follow-ups by ${s.followUps}`;
};

function combine(rules: Assessment, v: Vote, s: Setting): Pick<Assessment, 'dims' | 'scenario' | 'reason'> {
  const r = rules.dims;
  const round = (n: number) => Math.min(5, Math.max(1, Math.round(n)));
  const fromVote = { dims: { ...r, reasoning: round(v.reasoning), subtasks: round(v.subtasks), output: round(v.output) }, scenario: v.scenario, reason: 'nearest examples' };
  // Follow-ups: the rules build on the previous question; the vote may or may not do better.
  if (s.followUps === 'rules' && r.context === 5) return rules;
  const st = s.strategy;
  if (st.kind === 'rules') return rules;
  if (st.kind === 'knn') return fromVote;
  if (st.kind === 'gate') return v.top >= st.min ? fromVote : rules;
  const scenario: Scenario = v.share >= st.share ? v.scenario : rules.scenario;
  if (st.kind === 'blend') {
    const mix = (a: number, b: number) => round(st.alpha * a + (1 - st.alpha) * b);
    return { dims: { ...r, reasoning: mix(v.reasoning, r.reasoning), subtasks: mix(v.subtasks, r.subtasks), output: mix(v.output, r.output) }, scenario, reason: 'blend' };
  }
  return { dims: { ...r, reasoning: Math.max(round(v.reasoning), r.reasoning), subtasks: Math.max(round(v.subtasks), r.subtasks), output: Math.max(round(v.output), r.output) }, scenario, reason: 'max' };
}

// ── embed everything once per model and text mode ───────────────────────────
const embedders = new Map<string, Embed>();
for (const m of MODELS) {
  const t0 = Date.now();
  embedders.set(m, await loadEmbedder(m, CACHE, download));
  console.log(`${m}: loaded in ${Date.now() - t0} ms`);
}
const examples = new Map<string, Example[]>(); // per model + text mode
const vectors = new Map<string, number[]>(); // per model + text mode + set + item
for (const m of MODELS) {
  const embed = embedders.get(m)!;
  for (const mode of ['question', 'with-previous'] as TextMode[]) {
    const vs = await embed(pool.map((it) => textOf(it.question, it.earlier, mode)));
    examples.set(`${m}|${mode}`, pool.map((it, i) => ({
      id: it.id, text: it.question, vector: vs[i]!, scenario: judge[it.id]!.scenario,
      dims: { reasoning: judge[it.id]!.dims.reasoning, subtasks: judge[it.id]!.dims.subtasks, output: judge[it.id]!.dims.output, context: judge[it.id]!.dims.context },
    })));
    for (const [label, items, typos] of sets) {
      const out = await embed(items.map((it) => { const a = asked(it, typos); return textOf(a.question, a.earlier, mode); }));
      items.forEach((it, i) => vectors.set(`${m}|${mode}|${label}|${it.id}`, out[i]!));
    }
  }
}
// Speed: one question at a time, as the app would.
{
  const embed = embedders.get(MODELS[0]!)!;
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) await embed([`How many lots are on hold at step ${i}?`]);
  console.log(`one question: ${((performance.now() - t0) / 20).toFixed(1)} ms to embed (${MODELS[0]})`);
}

// ── tune by leave-one-out on the extra training questions ───────────────────
const rulesOf = new Map<string, Assessment>();
const rulesFor = (it: Item, label: string, typos: boolean) => {
  const key = `${label}|${it.id}`;
  if (!rulesOf.has(key)) { const a = asked(it, typos); rulesOf.set(key, assessByRules(a.question, a.earlier)); }
  return rulesOf.get(key)!;
};
// The 10 nearest examples of each question, worked out once per model and text mode (k is at most 10).
const neighbourCache = new Map<string, ReturnType<typeof nearest>>();
const pairs = (items: Item[], label: string, typos: boolean, s: Setting, vectorOf: (it: Item) => number[], loo: boolean): Pair[] =>
  items.map((it) => {
    const key = `${s.model}|${s.text}|${label}|${it.id}|${loo}`;
    if (!neighbourCache.has(key)) neighbourCache.set(key, nearest(examples.get(`${s.model}|${s.text}`)!, vectorOf(it), 10, loo ? it.id : undefined));
    const nb = neighbourCache.get(key)!.slice(0, s.k);
    const a = asked(it, typos);
    return { id: it.id, question: a.question, earlier: a.earlier, ref: judge[it.id] as Judged, got: combine(rulesFor(it, label, typos), vote(nb, s.sharp), s) };
  });

const strategies: Strategy[] = [
  { kind: 'rules' }, { kind: 'knn' },
  ...[0.5, 0.6, 0.7, 0.8].map((min) => ({ kind: 'gate', min }) as Strategy),
  ...[0.3, 0.5, 0.7].flatMap((alpha) => [0.5, 0.6, 0.7].map((share) => ({ kind: 'blend', alpha, share }) as Strategy)),
  ...[0.5, 0.6, 0.7].map((share) => ({ kind: 'max', share }) as Strategy),
];
const settings: Setting[] = MODELS.flatMap((model) => (['question', 'with-previous'] as TextMode[]).flatMap((text) =>
  [3, 5, 7, 10].flatMap((k) => [1, 4, 8].flatMap((sharp) => strategies.flatMap((strategy) =>
    (['vote', 'rules'] as const).map((followUps) => ({ model, text, k, sharp, strategy, followUps })))))));

// Training vectors for leave-one-out come from the examples themselves.
const trainVector = (s: Setting) => { const ex = new Map(examples.get(`${s.model}|${s.text}`)!.map((e) => [e.id, e.vector])); return (it: Item) => ex.get(it.id)!; };
const better = (a: Agreement, b: Agreement) =>
  a.sameTier - b.sameTier || a.withinOne - b.withinOne || b.smaller - a.smaller || a.sameScenario - b.sameScenario;
const scored = settings.map((s) => ({ s, ag: compare(pairs(tuneOn, 'tune', false, s, trainVector(s), true)) }));
const best = (filter: (s: Setting) => boolean) => scored.filter((x) => filter(x.s)).sort((a, b) => better(b.ag, a.ag))[0]!;
const bestOverall = best(() => true);
const bestKnn = best((s) => s.strategy.kind === 'knn' && s.followUps === 'vote');
const rulesOnly = best((s) => s.strategy.kind === 'rules');
console.log(`\nTuning: leave-one-out on the ${tuneOn.length} extra training questions (${settings.length} settings tried)`);
console.log(summary('rules alone', rulesOnly.ag));
console.log(summary('nearest examples alone', bestKnn.ag));
console.log(`   best pure: ${name(bestKnn.s)}`);
console.log(summary('best combination', bestOverall.ag));
console.log(`   best combination: ${name(bestOverall.s)}`);
for (const kind of ['gate', 'blend', 'max'] as const) {
  const b = best((s) => s.strategy.kind === kind);
  console.log(`   best ${kind}: ${Math.round((b.ag.sameTier / b.ag.n) * 100)}% same tier, ${b.ag.smaller} smaller  (${name(b.s)})`);
}

// ── report once on the test sets ────────────────────────────────────────────
const report: Record<string, Agreement> = {};
for (const [label, items, typos] of sets) {
  console.log(`\n== ${label}`);
  for (const [who, s] of [['rules alone', rulesOnly.s], ['nearest examples alone', bestKnn.s], ['combination', bestOverall.s]] as const) {
    const ag = compare(pairs(items, label, typos, s, (it) => vectors.get(`${s.model}|${s.text}|${label}|${it.id}`)!, false));
    report[`${label}|${who}`] = ag;
    console.log(summary(who, ag));
  }
}
if (process.argv.includes('--details')) {
  for (const [label, items, typos] of sets) {
    console.log(`\n== ${label}: combination, every question`);
    const s = bestOverall.s;
    details(compare(pairs(items, label, typos, s, (it) => vectors.get(`${s.model}|${s.text}|${label}|${it.id}`)!, false)), false);
  }
}

// ── a trained classifier on the vectors, instead of nearest examples ────────
// Tuned by 5-fold cross-validation on the extra training questions (each fold predicted by
// classifiers trained on all the other examples), then reported once on the test sets.
const clfModel = MODELS[0]!;
const clfConfigs = (['question', 'with-previous'] as TextMode[]).flatMap((text) => [1e-3, 1e-2].map((l2) => ({ text, l2 })));
const folds = 5;
const oof = new Map<string, Map<string, Vote>>(); // config -> item id -> out-of-fold vote
for (const cfg of clfConfigs) {
  const ex = examples.get(`${clfModel}|${cfg.text}`)!;
  const byId = new Map(ex.map((e) => [e.id, e]));
  const votes = new Map<string, Vote>();
  for (let f = 0; f < folds; f++) {
    const held = new Set(tuneOn.filter((_, i) => i % folds === f).map((it) => it.id));
    const c = trainClassifiers(ex.filter((e) => !held.has(e.id)), cfg.l2);
    for (const id of held) votes.set(id, predict(c, byId.get(id)!.vector));
  }
  oof.set(`${cfg.text}|${cfg.l2}`, votes);
}
const clfPairs = (items: Item[], label: string, typos: boolean, s: Setting, voteOf: (it: Item) => Vote): Pair[] =>
  items.map((it) => { const a = asked(it, typos); return { id: it.id, question: a.question, earlier: a.earlier, ref: judge[it.id] as Judged, got: combine(rulesFor(it, label, typos), voteOf(it), s) }; });
const clfScored = clfConfigs.flatMap((cfg) => strategies.flatMap((strategy) => (['vote', 'rules'] as const).map((followUps) => {
  const s: Setting = { model: clfModel, text: cfg.text, k: 0, sharp: 0, strategy, followUps };
  const votes = oof.get(`${cfg.text}|${cfg.l2}`)!;
  return { cfg, s, ag: compare(clfPairs(tuneOn, 'tune', false, s, (it) => votes.get(it.id)!)) };
})));
const clfBest = (filter: (x: (typeof clfScored)[number]) => boolean) => clfScored.filter(filter).sort((a, b) => better(b.ag, a.ag))[0]!;
const clfAlone = clfBest((x) => x.s.strategy.kind === 'knn' && x.s.followUps === 'vote');
const clfCombo = clfBest(() => true);
const clfName = (x: (typeof clfScored)[number]) => `${x.cfg.text} · l2 ${x.cfg.l2} · ${name(x.s).split(' · ').slice(4).join(' · ')}`;
console.log(`\nClassifier on ${clfModel}: tuning by ${folds}-fold cross-validation on the ${tuneOn.length} extra training questions`);
console.log(summary('classifier alone', clfAlone.ag));
console.log(`   ${clfName(clfAlone)}`);
console.log(summary('classifier + rules', clfCombo.ag));
console.log(`   ${clfName(clfCombo)}`);

const finalClf = new Map<string, Classifiers>();
for (const x of [clfAlone, clfCombo]) {
  const key = `${x.cfg.text}|${x.cfg.l2}`;
  if (!finalClf.has(key)) finalClf.set(key, trainClassifiers(examples.get(`${clfModel}|${x.cfg.text}`)!, x.cfg.l2));
}
for (const [label, items, typos] of sets) {
  console.log(`\n== ${label} (classifier)`);
  for (const [who, x] of [['classifier alone', clfAlone], ['classifier + rules', clfCombo]] as const) {
    const c = finalClf.get(`${x.cfg.text}|${x.cfg.l2}`)!;
    const ag = compare(clfPairs(items, label, typos, x.s, (it) => predict(c, vectors.get(`${clfModel}|${x.cfg.text}|${label}|${it.id}`)!)));
    console.log(summary(who, ag));
    if (process.argv.includes('--details') && who === 'classifier + rules') details(ag, false);
  }
}

// Compares the Haiku judge (one model call, src/agent/model-select.ts) with the word
// rules (no call, model-select-rules.ts). The rules were retired from the app on
// 10 December 2026; npm run auto-eval:tuned checks the fine-tuned model that
// replaced them. The judge's saved scores here are also its test answers.
//
//   npm run auto-eval                 compare the rules with the judge's saved scores
//   npm run auto-eval -- judge        ask the judge for any question it hasn't scored yet
//                                     (one Haiku call each, about $0.0001; --pass 2 for a second pass)
//   npm run auto-eval -- --holdout    also list every held-out question (only for the final report)
//
// The questions are in test/auto-eval/questions.json, the judge's answers in
// judge-scores.json next to it. The set is split by chat thread, the same way every
// time: about 60% to tune the rules on, 40% held out to report on.

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
for (const file of [resolve(ROOT, '.env'), 'POC_ENV_FILE']) {
  const path = file === 'POC_ENV_FILE' ? (process.env.POC_ENV_FILE ? resolve(ROOT, process.env.POC_ENV_FILE) : null) : file;
  if (!path) continue;
  try {
    process.loadEnvFile(path);
  } catch {
    /* file missing */
  }
}

const { createLlm } = await import('../src/agent/llm.ts');
const { judgeQuestion } = await import('../src/agent/model-select.ts');
// Loaded only to compare, so the judge can run before the rules exist.
let assessByRules: typeof import('../src/agent/model-select-rules.ts').assessByRules;
const { budgetFromCost, costOn, estimateTokens, tierFor, weightedScore, workloadFor, SCENARIOS } = await import('../src/agent/budget.ts');
type Assessment = import('../src/agent/model-select.ts').Assessment;
type Scenario = import('../src/agent/budget.ts').Scenario;

const DIR = resolve(ROOT, 'test/auto-eval');
const QUESTIONS = resolve(DIR, 'questions.json');
const JUDGE = resolve(DIR, 'judge-scores.json');

const EXTRA = resolve(DIR, 'questions-extra.json');

interface Thread { id: string; kind: string; questions: string[]; set?: 'train' | 'meaning' | 'fresh' }
/**
 * One question. source "base": the original 137, split into training and held-out parts.
 * source "extra": the embeddings experiment's questions, "train" (examples only) or "meaning"
 * (a separately written test of questions whose words don't give away what they need).
 */
export interface Item { id: string; thread: string; kind: string; question: string; earlier: string[]; split: 'train' | 'holdout' | 'meaning' | 'fresh'; source: 'base' | 'extra' }
export interface Judged { dims: Assessment['dims']; scenario: Scenario; reason: string; failed?: string }
interface JudgeFile { model: string; passes: Record<string, Judged>[]; cost: number[] }

/** FNV-1a: a fixed, well-spread number for each thread id. */
export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

/** Every question with the up-to-3 questions before it, and its part of the split. */
export function loadItems(): Item[] {
  const { threads } = JSON.parse(readFileSync(QUESTIONS, 'utf8')) as { threads: Thread[] };
  // Within each kind of thread, order by hash and hold out the first 40%.
  const held = new Set<string>();
  for (const kind of new Set(threads.map((t) => t.kind))) {
    const of = threads.filter((t) => t.kind === kind).sort((a, b) => hash(a.id) - hash(b.id));
    for (const t of of.slice(0, Math.round(of.length * 0.4))) held.add(t.id);
  }
  const extra = existsSync(EXTRA) ? (JSON.parse(readFileSync(EXTRA, 'utf8')) as { threads: Thread[] }).threads : [];
  const items = (list: Thread[], source: Item['source']) => list.flatMap((t) => t.questions.map((question, i) => ({
    id: `${t.id}.${i + 1}`, thread: t.id, kind: t.kind, question, earlier: t.questions.slice(Math.max(0, i - 3), i), source,
    split: source === 'extra' ? (t.set ?? 'train') : held.has(t.id) ? 'holdout' as const : 'train' as const,
  })));
  return [...items(threads, 'base'), ...items(extra, 'extra')];
}

// ── spelling mistakes, made the same way every run ──────────────────────────
const NEAR_KEYS: Record<string, string> = {
  q: 'wa', w: 'qes', e: 'wrd', r: 'etf', t: 'ryg', y: 'tuh', u: 'yij', i: 'uok', o: 'ipl', p: 'ol', a: 'qsz', s: 'adw', d: 'sfe', f: 'dgr',
  g: 'fht', h: 'gjy', j: 'hku', k: 'jli', l: 'ko', z: 'xa', x: 'zcs', c: 'xvd', v: 'cbf', b: 'vng', n: 'bmh', m: 'nj',
};
/**
 * The question with 1-2 typical slips in its longer words: two letters swapped, one dropped,
 * one doubled, or a neighbouring key hit. The first letter is kept, as in most real typos.
 */
export function misspell(text: string, seed: string): string {
  let state = hash(seed) || 1;
  const rand = () => ((state = Math.imul(state ^ (state >>> 15), 2246822507) ^ (state + 0x6d2b79f5)) >>> 0) / 2 ** 32;
  const words = [...text.matchAll(/[A-Za-z]{4,}/g)];
  if (!words.length) return text;
  const picked = new Set<number>();
  const howMany = 1 + Math.floor(rand() * 2);
  while (picked.size < Math.min(howMany, words.length)) picked.add(Math.floor(rand() * words.length));
  let out = text;
  for (const k of [...picked].sort((a, b) => b - a)) {
    const m = words[k]!;
    const w = m[0];
    const i = 1 + Math.floor(rand() * (w.length - 1)); // never the first letter
    const kind = Math.floor(rand() * 4);
    const near = NEAR_KEYS[w[i]!.toLowerCase()] ?? 'e';
    const typo = kind === 0 && i < w.length - 1 ? w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2)
      : kind === 1 ? w.slice(0, i) + w.slice(i + 1)
        : kind === 2 ? w.slice(0, i) + w[i] + w.slice(i)
          : w.slice(0, i) + near[Math.floor(rand() * near.length)] + w.slice(i + 1);
    out = out.slice(0, m.index) + typo + out.slice(m.index! + w.length);
  }
  return out;
}

export const readJudge = (): JudgeFile => (existsSync(JUDGE) ? JSON.parse(readFileSync(JUDGE, 'utf8')) as JudgeFile : { model: '', passes: [], cost: [] });

// ── judge: ask Haiku, exactly as the app does ───────────────────────────────
async function runJudge(pass: number) {
  const llm = createLlm();
  // The second pass (the judge against itself) covers only the original questions.
  const items = loadItems().filter((it) => pass === 1 || it.source === 'base');
  const file = readJudge();
  file.model = llm.selectorModel;
  const scores = (file.passes[pass - 1] ??= {});
  const todo = items.filter((it) => !scores[it.id] || scores[it.id]!.failed);
  // Count what the calls really cost, from the token counts the API returns.
  let cost = 0;
  const parse = llm.client.messages.parse.bind(llm.client.messages);
  llm.client.messages.parse = (async (...args: Parameters<typeof parse>) => {
    const res = await parse(...args);
    const u = res.usage;
    cost += ((u.input_tokens ?? 0) * 0.1 + (u.cache_read_input_tokens ?? 0) * 0.01 + (u.cache_creation_input_tokens ?? 0) * 0.125 + (u.output_tokens ?? 0) * 0.5) / 1e6;
    return res;
  }) as unknown as typeof llm.client.messages.parse;
  console.log(`Pass ${pass}: ${todo.length} of ${items.length} questions to score with ${llm.selectorModel} via ${llm.via}`);
  let n = 0;
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map(async (it) => {
      const a = await judgeQuestion(llm, it.question, it.earlier, `auto-eval-${it.thread}`);
      scores[it.id] = { dims: a.dims, scenario: a.scenario, reason: a.reason, ...(a.failed ? { failed: a.failed } : {}) };
      n++;
    }));
    process.stdout.write(`\r  ${n}/${todo.length}  $${cost.toFixed(4)}`);
  }
  file.cost[pass - 1] = (file.cost[pass - 1] ?? 0) + cost;
  writeFileSync(JUDGE, `${JSON.stringify(file, null, 1)}\n`);
  const failed = Object.values(scores).filter((s) => s.failed).length;
  console.log(`\nSaved ${JUDGE}. This run cost $${cost.toFixed(4)}${failed ? `; ${failed} call(s) failed, run again to retry them` : ''}.`);
}

// ── compare ─────────────────────────────────────────────────────────────────
const TIER_LEVEL = { lookup: 1, standard: 2, deep: 3 } as const;
const llmForPrices = () => createLlm();

export interface Pair { id: string; question: string; earlier: string[]; ref: Judged; got: Pick<Assessment, 'dims' | 'scenario' | 'reason'> }
export interface Agreement {
  n: number; sameTier: number; withinOne: number; sameScenario: number;
  /** Budgets and scenarios are compared only where the judge named a scenario (older saved chats have none). */
  nBudget: number; budgetAbs: number; budgetSigned: number; budgetRef: number;
  /** Tier misses where the rules picked a bigger or a smaller model than the judge. */
  bigger: number; smaller: number;
  /** Budget difference over the questions where both picked the same tier. */
  nSameTierBudget: number; budgetAbsSameTier: number;
  dimExact: Record<'reasoning' | 'subtasks' | 'output' | 'context', number>;
  rows: { id: string; question: string; earlier: string[]; ref: string; got: string; refTier: string; gotTier: string; refBudget: number; gotBudget: number; ok: boolean; reason: string }[];
}

export function compare(pairs: Pair[]): Agreement {
  const llm = llmForPrices();
  const budgetOf = (a: { dims: Assessment['dims']; scenario: Scenario }, p: Pair) => {
    if (!SCENARIOS[a.scenario]) return NaN;
    const tier = tierFor(weightedScore(a.dims), a.scenario);
    const t = llm.tiers[tier];
    // The same chat size for both: the app's instructions and tools, about 4K tokens per earlier answer, the question.
    const ctx = 9_100 + p.earlier.length * 4_000 + estimateTokens(p.question);
    return budgetFromCost(costOn(t.model, t.effort, workloadFor(a.dims, a.scenario, ctx), false));
  };
  const dimKeys = ['reasoning', 'subtasks', 'output', 'context'] as const;
  const ag: Agreement = { n: 0, sameTier: 0, withinOne: 0, sameScenario: 0, nBudget: 0, budgetAbs: 0, budgetSigned: 0, budgetRef: 0, bigger: 0, smaller: 0, nSameTierBudget: 0, budgetAbsSameTier: 0, dimExact: { reasoning: 0, subtasks: 0, output: 0, context: 0 }, rows: [] };
  for (const p of pairs) {
    const rt = tierFor(weightedScore(p.ref.dims), p.ref.scenario);
    const gt = tierFor(weightedScore(p.got.dims), p.got.scenario);
    const step = TIER_LEVEL[gt as 'lookup'] - TIER_LEVEL[rt as 'lookup'];
    const diff = Math.abs(step);
    const rb = budgetOf(p.ref, p);
    const gb = budgetOf(p.got, p);
    const known = !Number.isNaN(rb);
    ag.n++;
    if (diff === 0) ag.sameTier++;
    if (diff <= 1) ag.withinOne++;
    if (step > 0) ag.bigger++;
    if (step < 0) ag.smaller++;
    if (p.ref.scenario === p.got.scenario) ag.sameScenario++;
    if (known) {
      ag.nBudget++;
      ag.budgetAbs += Math.abs(gb - rb);
      ag.budgetSigned += gb - rb;
      ag.budgetRef += rb;
      if (diff === 0) {
        ag.nSameTierBudget++;
        ag.budgetAbsSameTier += Math.abs(gb - rb);
      }
    }
    for (const k of dimKeys) if (p.ref.dims[k] === p.got.dims[k]) ag.dimExact[k]++;
    const fmt = (a: { dims: Assessment['dims']; scenario: Scenario }) =>
      `${a.dims.reasoning}${a.dims.subtasks}${a.dims.output}${a.dims.context}${a.dims.input} ${a.scenario} ${weightedScore(a.dims).toFixed(2)}`;
    ag.rows.push({
      id: p.id, question: p.question, earlier: p.earlier, ref: fmt(p.ref), got: fmt(p.got), refTier: rt, gotTier: gt,
      refBudget: rb, gotBudget: gb, ok: diff === 0 && (!known || p.ref.scenario === p.got.scenario), reason: p.got.reason,
    });
  }
  return ag;
}

const pct = (a: number, n: number) => (n ? `${Math.round((a / n) * 100)}%` : '–');
export function summary(label: string, ag: Agreement): string {
  const d = ag.dimExact;
  const avg = (sum: number, n: number) => `$${(sum / Math.max(1, n)).toFixed(3)}`;
  return `${label.padEnd(26)} n=${String(ag.n).padStart(3)}  same tier ${pct(ag.sameTier, ag.n).padStart(4)} (${ag.sameTier})  within one ${pct(ag.withinOne, ag.n).padStart(4)}  `
    + `misses ${ag.bigger} bigger / ${ag.smaller} smaller  same scenario ${pct(ag.sameScenario, ag.nBudget).padStart(4)}\n${' '.repeat(33)}`
    + `budget diff avg ${avg(ag.budgetAbs, ag.nBudget)} (signed ${ag.budgetSigned < 0 ? '-' : '+'}${avg(Math.abs(ag.budgetSigned), ag.nBudget)}; `
    + `same tier only ${avg(ag.budgetAbsSameTier, ag.nSameTierBudget)}; judge's avg ${avg(ag.budgetRef, ag.nBudget)})  `
    + `exact R ${pct(d.reasoning, ag.n)} S ${pct(d.subtasks, ag.n)} O ${pct(d.output, ag.n)} C ${pct(d.context, ag.n)}`;
}

export function details(ag: Agreement, onlyMisses: boolean) {
  for (const r of ag.rows) {
    if (onlyMisses && r.ok) continue;
    const mark = r.refTier === r.gotTier ? (r.ok ? '  ' : 's ') : 'T ';
    const ctx = r.earlier.length ? `  [after: ${r.earlier.map((e) => e.slice(0, 30)).join(' | ')}]` : '';
    console.log(`${mark}${r.id.padEnd(7)} judge ${r.ref.padEnd(22)} rules ${r.got.padEnd(22)} $${r.refBudget.toFixed(2)}/$${r.gotBudget.toFixed(2)}  ${r.question.slice(0, 70)}${ctx}`);
    console.log(`${' '.repeat(9)}rules said: ${r.reason}`);
  }
}

/** The judge's scores saved with past chats (each model event carries them). */
function savedPicks(): { auto: Pair[]; all: Pair[] } {
  const dir = resolve(ROOT, 'data/conversations');
  const auto: Pair[] = [];
  const all: Pair[] = [];
  if (!existsSync(dir)) return { auto, all };
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    type ModelEvent = { type: string; tier?: string; auto?: boolean; dims?: Assessment['dims']; scenario?: Scenario; reason?: string; method?: string };
    const conv = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as { turns?: { user: string; events: ModelEvent[] }[] };
    (conv.turns ?? []).forEach((t, i) => {
      const m = t.events.find((e) => e.type === 'model');
      // Only the judge's own scores: not the rules' (method 'rules'), not the middling stand-ins after a failed call.
      if (!m?.dims || m.method === 'rules' || m.tier === 'default') return;
      const earlier = conv.turns!.slice(0, i).slice(-3).map((x) => x.user);
      // Older chats saved no scenario: score the tier only (an unknown scenario never matches).
      const ref: Judged = { dims: m.dims, scenario: m.scenario ?? ('unknown' as Scenario), reason: m.reason ?? '' };
      const got = assessByRules(t.user, earlier);
      const pair = { id: `${f.slice(0, 8)}.${i + 1}`, question: t.user, earlier, ref, got };
      all.push(pair);
      if (m.auto) auto.push(pair);
    });
  }
  return { auto, all };
}

function runCompare(showHoldout: boolean) {
  // The original 137 questions; the embeddings experiment's are measured by auto-eval-embed.ts.
  const items = loadItems().filter((it) => it.source === 'base');
  const judge = readJudge();
  const ref = judge.passes[0] ?? {};
  const pairsFor = (split: Item['split']) => items.filter((it) => it.split === split && ref[it.id] && !ref[it.id]!.failed).map((it) => ({
    id: it.id, question: it.question, earlier: it.earlier, ref: ref[it.id]!, got: assessByRules(it.question, it.earlier),
  }));
  const train = compare(pairsFor('train'));
  const holdout = compare(pairsFor('holdout'));
  const saved = savedPicks();

  console.log(`Training part, questions the rules get wrong (T = tier differs, s = scenario only). Scores: reasoning subtasks output context input.`);
  details(train, true);
  if (process.argv.includes('--dims')) {
    console.log(`\nTraining part, same tier and scenario but different scores:`);
    details({ ...train, rows: train.rows.filter((r) => r.ok && r.ref !== r.got) }, false);
  }
  if (showHoldout) {
    console.log(`\nHeld-out part, every question:`);
    details(holdout, false);
  }
  const savedAuto = compare(saved.auto);
  console.log(`\nSaved Auto picks (data/conversations):`);
  details(savedAuto, false);
  if (process.argv.includes('--saved')) {
    console.log(`\nAll saved judge scores (Auto or a picked model), where the rules differ:`);
    details(compare(saved.all), true);
  }
  console.log('');
  console.log(summary('training part', train));
  console.log(summary('held-out part', holdout));
  console.log(summary('saved Auto picks', savedAuto));
  console.log(summary('all saved judge scores', compare(saved.all)));
  // The embeddings experiment's questions: the 320 extra training questions (used to tune the
  // rules from 4 December), the separately written tricky-meaning set, and the fresh test set.
  const extra = (split: Item['split']) => compare(loadItems()
    .filter((it) => it.source === 'extra' && it.split === split && ref[it.id] && !ref[it.id]!.failed)
    .map((it) => ({ id: it.id, question: it.question, earlier: it.earlier, ref: ref[it.id]!, got: assessByRules(it.question, it.earlier) })));
  const tuning = extra('train');
  for (const [label, ag] of [['320 tuning questions', tuning], ['tricky-meaning set', extra('meaning')], ['fresh test set', extra('fresh')]] as const) {
    if (ag.n) console.log(summary(label, ag));
  }
  if (process.argv.includes('--tuning')) {
    console.log(`\nThe 320 tuning questions the rules get wrong:`);
    details(tuning, true);
  }
  // The judge against itself: the same questions scored a second time.
  const second = judge.passes[1];
  if (second) {
    const again = items.filter((it) => ref[it.id] && second[it.id] && !ref[it.id]!.failed && !second[it.id]!.failed).map((it) => ({
      id: it.id, question: it.question, earlier: it.earlier, ref: ref[it.id]!, got: second[it.id]!,
    }));
    console.log(summary('judge vs itself, all', compare(again)));
    console.log(summary('judge vs itself, held-out', compare(again.filter((p) => items.find((it) => it.id === p.id)!.split === 'holdout'))));
  }
  // The same questions with spelling mistakes, scored against the judge's answers for the correct spellings.
  const misspelt = (split: Item['split'] | 'all', spelling: boolean) => compare(items
    .filter((it) => (split === 'all' || it.split === split) && ref[it.id] && !ref[it.id]!.failed)
    .map((it) => {
      const question = misspell(it.question, it.id);
      const earlier = it.earlier.map((e, k) => misspell(e, `${it.id}.${k}`));
      return { id: it.id, question, earlier, ref: ref[it.id]!, got: assessByRules(question, earlier, { spelling }) };
    }));
  console.log(`\nWith spelling mistakes (1-2 per question, the same every run):`);
  console.log(summary('held-out, no typo fix', misspelt('holdout', false)));
  console.log(summary('held-out, with typo fix', misspelt('holdout', true)));
  console.log(summary('all, no typo fix', misspelt('all', false)));
  console.log(summary('all, with typo fix', misspelt('all', true)));
  if (process.argv.includes('--typos')) {
    console.log(`\nMisspelt questions the rules still get wrong (with the typo fix):`);
    details(misspelt('all', true), true);
  }
  const counts = (split: Item['split']) => items.filter((it) => it.split === split).length;
  console.log(`\n${items.length} questions: ${counts('train')} training, ${counts('holdout')} held out. Scenarios the judge gave: ${
    Object.keys(SCENARIOS).map((s) => `${s} ${items.filter((it) => ref[it.id]?.scenario === s).length}`).join(', ')}.`);
}

// Run only when started directly: auto-eval-embed.ts imports the helpers above.
const args = process.argv.slice(2);
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (args[0] === 'judge') {
    const i = args.indexOf('--pass');
    await runJudge(i >= 0 ? Number(args[i + 1]) : 1);
  } else {
    ({ assessByRules } = await import('../src/agent/model-select-rules.ts'));
    runCompare(args.includes('--holdout'));
  }
}

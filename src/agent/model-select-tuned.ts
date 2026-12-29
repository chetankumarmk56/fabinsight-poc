// Sizes up a question with the FINE-TUNED MODEL: an embedding model (BAAI's
// bge-base-en-v1.5) trained on about 22,200 questions with the AI judge's own scores
// (round 9, 15 December 2026), so it gives the judge's scenario and its reasoning,
// subtasks, output and context scores without a model call. Input size is measured,
// as with the judge. It runs inside this process on the CPU: about a second to load,
// then about 80 ms a question. Its files are in models/fine-tuned-bge-base;
// docs/fine-tuning-experiment.md has how it was trained and how often it agrees with
// the judge.
//
// How it reads a question: the question (after up to three earlier ones) becomes
// word pieces, the model turns them into 768 numbers (a vector) that capture what
// the question means, and five small tables of weights ("heads", heads.json) turn
// the vector into chances: one for each scenario, and one for each score from 1 to
// 5 for reasoning, subtasks, output and context. It takes the likeliest scenario;
// for reasoning, subtasks and output, the average weighted by those chances,
// rounded; for context, the likeliest score, because the judge nearly always gives
// 1 (stands alone) or 5 (a follow-up), and an average would land in between.
// One more head (topic.json) says whether the question is off topic; see TopicHead.

import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { InferenceSession, Tensor } from 'onnxruntime-node';
import type { Tokenizer } from '@huggingface/tokenizers';
import { clampScore, estimateTokens, inputSizeScore, tierFor, weightedScore, type AutoTier, type Scenario } from './budget.ts';
import type { Assessment } from './model-select.ts';
import { partsOf, topicCheckOn, WORK_BELOW } from './topic.ts';
import { paths } from '../paths.ts';

/** The model reads at most this many word pieces, as in training; longer questions lose their end. */
const MAX_TOKENS = 256;

interface Heads {
  scenarios: Scenario[];
  heads: Record<'scenario' | 'reasoning' | 'subtasks' | 'output' | 'context', { weight: number[][]; bias: number[] }>;
}

/**
 * The topic head: is the question off topic for this app (topic.ts)? Trained on its own (23 December 2026), so the five
 * heads above and the model they pick are untouched. The final vector is no use to it: training bent that towards how
 * hard a question is, and what it is about got lost. So it reads the middle of the same model (after layer 6 of 12),
 * averaged over the word pieces. Two layers: `hidden` rows of 768 weights (32-bit numbers as base64), then one row.
 * `from`: the chance from which a question is turned away.
 */
interface TopicHead { from: number; hidden: number; weight1: string; bias1: number[]; weight2: number[]; bias2: number }
type LoadedTopicHead = Omit<TopicHead, 'weight1'> & { weight1: Float32Array };

interface TunedModel {
  tokenizer: Tokenizer;
  session: InferenceSession;
  makeTensor: (data: BigInt64Array, dims: number[]) => Tensor;
  heads: Heads;
  /** None when the model's folder has no topic.json: then every question goes through. */
  topic: LoadedTopicHead | null;
}

/** The model's file. GitHub takes files up to 100 MB, so a bigger model is kept in parts, joined here. */
async function modelFile(dir: string): Promise<Uint8Array> {
  const parts = (await readdir(dir)).filter((f) => /^model\.onnx(\.part-\d+)?$/.test(f)).sort();
  if (!parts.length) throw new Error(`no model.onnx in ${dir}`);
  return Buffer.concat(await Promise.all(parts.map((f) => readFile(resolve(dir, f)))));
}

/** What the model says about one question. */
export interface TunedPrediction {
  scenario: Scenario;
  /** The chance it gives that scenario (0-1). */
  sure: number;
  /** The expected scores, not rounded. */
  reasoning: number; subtasks: number; output: number;
  /** The likeliest context score (1-5). */
  context: number;
  /** The chances behind them: of a root-cause question, and of each score from 1 to 5. */
  chances: { rootCause: number; reasoning: number[]; subtasks: number[]; output: number[]; context: number[] };
  /** The chance that the question has nothing to do with the fab or with work, and whether that is enough to turn it away. */
  offTopic?: { chance: number; blocks: boolean };
}

/** After a failed load, the next question tries again once this long has passed (a file may have been blocked briefly). */
const RETRY_LOAD_MS = 60_000;
let loading: { dir: string; model: Promise<TunedModel>; failedAt?: number } | null = null;

/**
 * Loads the model once per process (about half a second). If it can't load (files
 * missing, runtime not installed), calls fail at once with the same error for the next
 * minute, then it tries again; meanwhile Auto falls back to the default model.
 */
export function loadTunedModel(dir = paths.tunedModelDir): Promise<TunedModel> {
  if (loading?.dir === dir && !(loading.failedAt && Date.now() - loading.failedAt > RETRY_LOAD_MS)) return loading.model;
  const entry: NonNullable<typeof loading> = {
    dir,
    model: (async () => {
      const [{ Tokenizer }, ort, tokenizerJson, tokenizerConfig, heads, topic] = await Promise.all([
        import('@huggingface/tokenizers'),
        import('onnxruntime-node'),
        readFile(resolve(dir, 'tokenizer.json'), 'utf8').then(JSON.parse),
        readFile(resolve(dir, 'tokenizer_config.json'), 'utf8').then(JSON.parse),
        readFile(resolve(dir, 'heads.json'), 'utf8').then((s) => JSON.parse(s) as Heads),
        readFile(resolve(dir, 'topic.json'), 'utf8').then((s) => loadTopicHead(JSON.parse(s) as TopicHead)).catch(() => null),
      ]);
      // One thread: a question is small, and the server answers other people at the same time.
      const session = await ort.InferenceSession.create(await modelFile(dir), { intraOpNumThreads: 1, interOpNumThreads: 1 });
      return { tokenizer: new Tokenizer(tokenizerJson, tokenizerConfig), session, makeTensor: (data, dims) => new ort.Tensor('int64', data, dims), heads, topic };
    })(),
  };
  entry.model.catch(() => { entry.failedAt = Date.now(); });
  loading = entry;
  return entry.model;
}

/** What the model reads: the question, after up to three earlier ones, which is what the judge reads (as in training). */
export const tunedText = (question: string, earlier: string[]) => [...earlier.slice(-3), question].join(' | ');

/** The chances from one head: its weights times the vector, plus its bias, made to add up to 1. */
function chances(head: Heads['heads'][keyof Heads['heads']], v: Float32Array): number[] {
  const z = head.weight.map((row, i) => row.reduce((s, w, j) => s + w * v[j]!, head.bias[i]!));
  const top = Math.max(...z);
  const e = z.map((x) => Math.exp(x - top));
  const sum = e.reduce((s, x) => s + x, 0);
  return e.map((x) => x / sum);
}

const loadTopicHead = (h: TopicHead): LoadedTopicHead => ({ ...h, weight1: new Float32Array(new Uint8Array(Buffer.from(h.weight1, 'base64')).buffer) });

/** The chance that a text is off topic, from the middle of the model: one row of numbers for each of its word pieces. */
function offTopicChance(h: LoadedTopicHead, middle: Float32Array, rows: number): number {
  const width = middle.length / rows;
  const x = new Float64Array(width);
  middle.forEach((v, i) => { x[i % width]! += v / rows; });
  let z = h.bias2;
  for (let i = 0; i < h.hidden; i++) {
    let s = h.bias1[i]!;
    for (let j = 0; j < x.length; j++) s += h.weight1[i * x.length + j]! * x[j]!;
    if (s > 0) z += s * h.weight2[i]!;
  }
  return 1 / (1 + Math.exp(-z));
}

/** The model's answer for one text. Throws if the model can't load or run. */
export async function predictTuned(text: string, dir?: string): Promise<TunedPrediction> {
  const m = await loadTunedModel(dir);
  let ids = m.tokenizer.encode(text).ids; // with the start and end markers the model expects
  if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids.at(-1)!];
  const n = ids.length;
  const out = await m.session.run({
    input_ids: m.makeTensor(BigInt64Array.from(ids, BigInt), [1, n]),
    attention_mask: m.makeTensor(new BigInt64Array(n).fill(1n), [1, n]),
  });
  const v = out.embedding!.data as Float32Array;
  const h = m.heads.heads;
  const sc = chances(h.scenario, v);
  const best = sc.indexOf(Math.max(...sc));
  const [reasoning, subtasks, output, context] = (['reasoning', 'subtasks', 'output', 'context'] as const).map((k) => chances(h[k], v)) as [number[], number[], number[], number[]];
  const middle = m.topic && (out.middle?.data as Float32Array | undefined);
  const off = middle ? offTopicChance(m.topic!, middle, n) : 0;
  const expected = (c: number[]) => c.reduce((s, p, i) => s + p * (i + 1), 0);
  return {
    scenario: m.heads.scenarios[best]!, sure: sc[best]!,
    reasoning: expected(reasoning), subtasks: expected(subtasks), output: expected(output), context: context.indexOf(Math.max(...context)) + 1,
    chances: { rootCause: sc[m.heads.scenarios.indexOf('root_cause')] ?? 0, reasoning, subtasks, output, context },
    ...(middle ? { offTopic: { chance: off, blocks: off >= m.topic!.from } } : {}),
  };
}

/**
 * How likely each tier is: every mix of scores the model thinks possible goes through the same score and lines as the
 * pick itself, and its chance is added to the tier it lands in. A score right by a line gives two tiers a real chance.
 */
export function tierChances(c: TunedPrediction['chances'], input: number): Record<AutoTier, number> {
  const sum: Record<AutoTier, number> = { lookup: 0, standard: 0, deep: 0 };
  c.reasoning.forEach((pr, r) => c.subtasks.forEach((ps, s) => c.output.forEach((po, o) => c.context.forEach((pc, x) => {
    const p = pr * ps * po * pc;
    if (p < 1e-6) return;
    const score = weightedScore({ reasoning: r + 1, subtasks: s + 1, output: o + 1, context: x + 1, input });
    sum[tierFor(score, 'root_cause') as AutoTier] += p * c.rootCause;
    sum[tierFor(score, 'analysis') as AutoTier] += p * (1 - c.rootCause);
  }))));
  return sum;
}

/**
 * Whether one part of a message reads like work and another doesn't. The score of the whole message hides that: "what's the
 * WIP status and give me a movie suggestion" gets 6.7 out of 10, its two halves 0.2 and 9.7.
 */
async function partsDisagree(question: string, dir?: string): Promise<boolean> {
  const parts = partsOf(question);
  if (parts.length < 2) return false;
  const topics = await Promise.all(parts.map(async (p) => (await predictTuned(p, dir)).offTopic));
  return topics.some((t) => t?.blocks) && topics.some((t) => t && t.chance < WORK_BELOW);
}

/** Sizes up a question with the fine-tuned model. Throws if the model can't load or run. */
export async function assessByModel(question: string, earlier: string[], dir?: string): Promise<Assessment> {
  const started = Date.now();
  const p = await predictTuned(tunedText(question, earlier), dir);
  // The topic is read from the question by itself: after work questions, a change of subject reads like more work. A bare
  // follow-up ("why?", "make it shorter") says nothing about its subject, so it goes through.
  const topic = earlier.length && p.offTopic && topicCheckOn() ? (await predictTuned(question, dir)).offTopic : p.offTopic;
  const offTopic = topic && { ...topic, mixed: topicCheckOn() && await partsDisagree(question, dir) };
  const input = inputSizeScore(estimateTokens(question)); // measured, as with the judge
  return {
    dims: { reasoning: clampScore(p.reasoning), subtasks: clampScore(p.subtasks), output: clampScore(p.output), context: p.context, input },
    scenario: p.scenario,
    tierChances: tierChances(p.chances, input),
    ...(offTopic ? { offTopic } : {}),
    reason: `reads like ${scenarioWords[p.scenario]} (${Math.round(100 * p.sure)}% sure)`,
    ms: Date.now() - started,
    method: 'model',
  };
}

const scenarioWords: Record<Scenario, string> = {
  greeting: 'a greeting', lookup: 'a lookup', analysis: 'a comparison or explanation', root_cause: 'a root-cause question',
  export: 'an Excel export', dashboard: 'a dashboard', deck: 'a slide deck', document: 'work on a long document', config: 'a configuration job', rollout: 'a build-and-load job',
};

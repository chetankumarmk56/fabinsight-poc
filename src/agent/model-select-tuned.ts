// Sizes up a question with the FINE-TUNED MODEL: an embedding model (BAAI's
// bge-base-en-v1.5) trained on about 22,200 questions with the AI judge's own scores
// (round 9, 15 December 2026), so it gives the judge's scenario and its reasoning,
// subtasks, output and context scores without a model call. A sixth table, for the level
// of model a question needs (which picks the tier), was added on 21 December 2026, fitted
// on 3,000 of those questions with the judge's level. Input size is measured,
// as with the judge. It runs inside this process on the CPU: about a second to load,
// then about 80 ms a question. Its files are in models/fine-tuned-bge-base;
// docs/fine-tuning-experiment.md has how it was trained and how often it agrees with
// the judge.
//
// How it reads a question: the question (after up to three earlier ones) becomes
// word pieces, the model turns them into 768 numbers (a vector) that capture what
// the question means, and six small tables of weights ("heads", heads.json) turn
// the vector into chances: one for each scenario, one for each level, and one for each
// score from 1 to 5 for reasoning, subtasks, output and context. It takes the likeliest
// scenario and level;
// for reasoning, subtasks and output, the average weighted by those chances,
// rounded; for context, the likeliest score, because the judge nearly always gives
// 1 (stands alone) or 5 (a follow-up), and an average would land in between.

import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { InferenceSession, Tensor } from 'onnxruntime-node';
import type { Tokenizer } from '@huggingface/tokenizers';
import { clampScore, estimateTokens, inputSizeScore, LEVELS, type Level, type Scenario } from './budget.ts';
import type { Assessment } from './model-select.ts';
import { paths } from '../paths.ts';

/** The model reads at most this many word pieces, as in training; longer questions lose their end. */
const MAX_TOKENS = 256;

interface Head { weight: number[][]; bias: number[] }
interface Heads {
  scenarios: Scenario[];
  /** `level` is missing from model files made before 21 December 2026; the weighted score then picks the tier. */
  heads: Record<'scenario' | 'reasoning' | 'subtasks' | 'output' | 'context', Head> & { level?: Head };
}

interface TunedModel {
  tokenizer: Tokenizer;
  session: InferenceSession;
  makeTensor: (data: BigInt64Array, dims: number[]) => Tensor;
  heads: Heads;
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
  /** The likeliest level of model it needs. */
  level?: Level;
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
      const [{ Tokenizer }, ort, tokenizerJson, tokenizerConfig, heads] = await Promise.all([
        import('@huggingface/tokenizers'),
        import('onnxruntime-node'),
        readFile(resolve(dir, 'tokenizer.json'), 'utf8').then(JSON.parse),
        readFile(resolve(dir, 'tokenizer_config.json'), 'utf8').then(JSON.parse),
        readFile(resolve(dir, 'heads.json'), 'utf8').then((s) => JSON.parse(s) as Heads),
      ]);
      // One thread: a question is small, and the server answers other people at the same time.
      const session = await ort.InferenceSession.create(await modelFile(dir), { intraOpNumThreads: 1, interOpNumThreads: 1 });
      return { tokenizer: new Tokenizer(tokenizerJson, tokenizerConfig), session, makeTensor: (data, dims) => new ort.Tensor('int64', data, dims), heads };
    })(),
  };
  entry.model.catch(() => { entry.failedAt = Date.now(); });
  loading = entry;
  return entry.model;
}

/** Whether the model works on this server, for the admin page: it sizes up "hello" (and loads first if it hasn't yet). */
export async function tunedModelStatus(): Promise<{ ready: boolean; error?: string }> {
  try {
    await predictTuned('hello');
    return { ready: true };
  } catch (err) {
    return { ready: false, error: (err as Error).message };
  }
}

/** What the model reads: the question, after up to three earlier ones, which is what the judge reads (as in training). */
export const tunedText = (question: string, earlier: string[]) => [...earlier.slice(-3), question].join(' | ');

/** The chances from one head: its weights times the vector, plus its bias, made to add up to 1. */
function chances(head: Head, v: Float32Array): number[] {
  const z = head.weight.map((row, i) => row.reduce((s, w, j) => s + w * v[j]!, head.bias[i]!));
  const top = Math.max(...z);
  const e = z.map((x) => Math.exp(x - top));
  const sum = e.reduce((s, x) => s + x, 0);
  return e.map((x) => x / sum);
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
  const expected = (k: 'reasoning' | 'subtasks' | 'output') => chances(h[k], v).reduce((s, p, i) => s + p * (i + 1), 0);
  const ctx = chances(h.context, v);
  const lv = h.level ? chances(h.level, v) : null;
  return {
    scenario: m.heads.scenarios[best]!, sure: sc[best]!,
    reasoning: expected('reasoning'), subtasks: expected('subtasks'), output: expected('output'), context: ctx.indexOf(Math.max(...ctx)) + 1,
    ...(lv ? { level: LEVELS[lv.indexOf(Math.max(...lv))]! } : {}),
  };
}

/** Sizes up a question with the fine-tuned model. Throws if the model can't load or run. */
export async function assessByModel(question: string, earlier: string[], dir?: string): Promise<Assessment> {
  const started = Date.now();
  const p = await predictTuned(tunedText(question, earlier), dir);
  return {
    dims: {
      reasoning: clampScore(p.reasoning), subtasks: clampScore(p.subtasks), output: clampScore(p.output), context: p.context,
      input: inputSizeScore(estimateTokens(question)), // measured, as with the judge
    },
    scenario: p.scenario,
    ...(p.level ? { level: p.level } : {}),
    reason: `reads like ${scenarioWords[p.scenario]} (${Math.round(100 * p.sure)}% sure)`,
    ms: Date.now() - started,
    method: 'model',
  };
}

const scenarioWords: Record<Scenario, string> = {
  greeting: 'a greeting', lookup: 'a lookup', analysis: 'a comparison or explanation', root_cause: 'a root-cause question',
  export: 'an Excel export', dashboard: 'a dashboard', deck: 'a slide deck',
};

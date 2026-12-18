// EXPERIMENT (December 2026), not used by the app yet: sizes up a question by its
// MEANING rather than its words. A small embedding model, run inside this process
// with no network and no API key, turns each question into a list of numbers (a
// vector) that captures what it means. Questions the AI judge has already scored
// are kept with their vectors; a new question takes its scores from the most
// similar of them ("nearest examples"). See docs/embeddings-experiment.md.
//
// Like the word rules (model-select-rules.ts), it gives the judge's scores and
// scenario, so the tier and the budget would work unchanged.

import type { Scenario } from './budget.ts';

/** Turns texts into vectors, one per text, each of length 1 (so a dot product is the cosine similarity). */
export type Embed = (texts: string[]) => Promise<number[][]>;

/** A question the judge scored, with its vector. */
export interface Example {
  id: string;
  text: string;
  vector: number[];
  scenario: Scenario;
  dims: { reasoning: number; subtasks: number; output: number; context: number };
}

/**
 * Loads a small embedding model from disk (downloading it once if allowed) and returns
 * a function that embeds texts. Runs on the CPU: about 10-30 ms per question.
 */
export async function loadEmbedder(model: string, cacheDir: string, allowDownload = false): Promise<Embed> {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = cacheDir;
  env.allowRemoteModels = allowDownload;
  const extract = await pipeline('feature-extraction', model, { dtype: 'q8' });
  return async (texts) => (await extract(texts, { pooling: 'mean', normalize: true })).tolist() as number[][];
}

/** How alike two vectors are: 1 the same meaning, 0 unrelated. */
export const similarity = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

export interface Neighbour { example: Example; similarity: number }

/** The k examples most similar to a vector, most similar first. */
export function nearest(examples: Example[], vector: number[], k: number, skipId?: string): Neighbour[] {
  return examples
    .filter((e) => e.id !== skipId)
    .map((example) => ({ example, similarity: similarity(example.vector, vector) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, k);
}

export interface Vote {
  scenario: Scenario;
  /** The neighbours' scores, averaged with more weight on the closer ones (not rounded). */
  reasoning: number; subtasks: number; output: number;
  /** How alike the closest example is (0-1), and what share of the vote the winning scenario got. */
  top: number; share: number;
}

// ── a small trained classifier on the vectors ───────────────────────────────
// Logistic regression: for each answer (a scenario, or a score from 1 to 5) it learns a
// direction in the vector space, and turns how far a question points that way into a
// probability. One classifier for the scenario and one each for reasoning, subtasks and
// output. Trained once on the judged examples; predicting is a few hundred multiplications.

export interface Classifier { classes: (string | number)[]; weights: Float64Array[] }

/** Trains one classifier (full-batch gradient descent, with L2 regularisation `l2`). */
export function trainClassifier(xs: number[][], ys: (string | number)[], l2 = 1e-3, epochs = 300, rate = 2): Classifier {
  const classes = [...new Set(ys)].sort();
  const d = xs[0]!.length + 1; // + a bias term
  const weights = classes.map(() => new Float64Array(d));
  const target = ys.map((y) => classes.indexOf(y));
  for (let e = 0; e < epochs; e++) {
    const grads = classes.map(() => new Float64Array(d));
    xs.forEach((x, i) => {
      const p = probabilities(weights, x);
      p.forEach((pc, c) => {
        const g = pc - (target[i] === c ? 1 : 0);
        const gc = grads[c]!;
        for (let j = 0; j < x.length; j++) gc[j]! += g * x[j]!;
        gc[d - 1]! += g;
      });
    });
    weights.forEach((w, c) => {
      for (let j = 0; j < d; j++) w[j]! -= rate * (grads[c]![j]! / xs.length + (j < d - 1 ? l2 * w[j]! : 0));
    });
  }
  return { classes, weights };
}

function probabilities(weights: Float64Array[], x: number[]): number[] {
  const z = weights.map((w) => x.reduce((s, xi, j) => s + w[j]! * xi, w[x.length]!));
  const m = Math.max(...z);
  const e = z.map((v) => Math.exp(v - m));
  const sum = e.reduce((s, v) => s + v, 0);
  return e.map((v) => v / sum);
}

/** Each class with its probability for one vector. */
export const classify = (c: Classifier, x: number[]) => probabilities(c.weights, x).map((p, i) => ({ value: c.classes[i]!, p }));

export interface Classifiers { scenario: Classifier; reasoning: Classifier; subtasks: Classifier; output: Classifier }

export function trainClassifiers(examples: Example[], l2 = 1e-3): Classifiers {
  const xs = examples.map((e) => e.vector);
  return {
    scenario: trainClassifier(xs, examples.map((e) => e.scenario), l2),
    reasoning: trainClassifier(xs, examples.map((e) => e.dims.reasoning), l2),
    subtasks: trainClassifier(xs, examples.map((e) => e.dims.subtasks), l2),
    output: trainClassifier(xs, examples.map((e) => e.dims.output), l2),
  };
}

/** The classifiers' answer, in the same shape as a neighbours' vote: the likeliest scenario, expected scores. */
export function predict(c: Classifiers, x: number[]): Vote {
  const sc = classify(c.scenario, x).sort((a, b) => b.p - a.p)[0]!;
  const expected = (k: Classifier) => classify(k, x).reduce((s, { value, p }) => s + Number(value) * p, 0);
  return { scenario: sc.value as Scenario, reasoning: expected(c.reasoning), subtasks: expected(c.subtasks), output: expected(c.output), top: sc.p, share: sc.p };
}

/**
 * What the neighbours say: the scenario with the most (similarity-weighted) votes, and
 * the weighted average of their scores. `sharpness` above 1 gives the closest ones more say.
 */
export function vote(neighbours: Neighbour[], sharpness = 4): Vote {
  const weight = (n: Neighbour) => Math.max(n.similarity, 0) ** sharpness || 1e-9;
  const total = neighbours.reduce((s, n) => s + weight(n), 0);
  const byScenario = new Map<Scenario, number>();
  for (const n of neighbours) byScenario.set(n.example.scenario, (byScenario.get(n.example.scenario) ?? 0) + weight(n));
  const [scenario, best] = [...byScenario.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const avg = (k: 'reasoning' | 'subtasks' | 'output') => neighbours.reduce((s, n) => s + weight(n) * n.example.dims[k], 0) / total;
  return { scenario, reasoning: avg('reasoning'), subtasks: avg('subtasks'), output: avg('output'), top: neighbours[0]?.similarity ?? 0, share: best / total };
}

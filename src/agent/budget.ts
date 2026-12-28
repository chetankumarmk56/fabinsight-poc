// Per-question budgets. The classifier scores five dimensions (two of them are
// measured, not judged); a weighted score picks the tier, and a small cost model
// turns the scores + the chat's real size into a dollar budget for the answer.
// The agent loop then checks, before every model call, that the call fits.

import type { Effort, Tier } from './llm.ts';

// ── prices (USD per million tokens; Anthropic list prices) ───────────────────
interface Price { input: number; output: number; cacheRead: number }
const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
};
const CACHE_WRITE = 1.25; // a 5-minute cache write costs 1.25x the input price
const M = 1_000_000;

/** Unknown models are priced as Opus 5.5, so a budget is never too small by accident. */
function price(model: string, promptTokens = 0): Price {
  const p = PRICES[model] ?? PRICES['claude-opus-5-5']!;
  // Haiku 5.5 is dearer for prompts over 100K tokens.
  if (model === 'claude-haiku-5-5' && promptTokens > 100_000) return { input: 0.5, output: 2.5, cacheRead: 0.05 };
  return p;
}

export interface CallUsage { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }

/** What one finished call cost, from the token counts the API returned. */
export function callCost(model: string, u: CallUsage): number {
  const inp = u.input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const p = price(model, inp + read + write);
  return (inp * p.input + write * p.input * CACHE_WRITE + read * p.cacheRead + (u.output_tokens ?? 0) * p.output) / M;
}

// ── the five dimensions ─────────────────────────────────────────────────────
export interface Dimensions {
  reasoning: number; // judged 1-5: steps of reasoning
  subtasks: number; // judged 1-5: subtasks / tool rounds
  output: number; // judged 1-5: 1 fact .. 4 dashboard/Excel .. 5 deck
  context: number; // judged 1-5: how much it relies on earlier answers
  input: number; // measured 1-5: size of the question
}
export const WEIGHTS: Dimensions = { reasoning: 0.3, subtasks: 0.25, output: 0.2, context: 0.15, input: 0.1 };
/**
 * Weighted score below 1.8 -> Fast, 3.0 or more -> Deep, else Balanced. Work on a long document, and building something
 * and putting it live, are Deep from 2.2: they need the strongest model but score low, as they read little fab data. Deep was
 * from 3.4 between 15 and 23 December 2026 and from 3.1 until 28 December, which both sent too much planning and review
 * work to Balanced. A root-cause question was Deep from 2.6 until 28 December, which sent simple "which step is slowest?"
 * questions to Deep.
 */
export const TIER_CUTS = { standard: 1.8, deep: 3, rootCauseDeep: 3, bigJobDeep: 2.2 };
/** Kinds of work that are Deep from `bigJobDeep`. Only the AI judge names them: the fine-tuned model never learned them. */
const BIG_JOBS: ReadonlySet<Scenario> = new Set<Scenario>(['document', 'rollout']);

export const clampScore = (n: unknown) => Math.min(5, Math.max(1, Math.round(Number(n) || 3)));
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.6);

export function inputSizeScore(tokens: number): number {
  return tokens <= 40 ? 1 : tokens <= 200 ? 2 : tokens <= 800 ? 3 : tokens <= 3000 ? 4 : 5;
}

/**
 * A context score counts only from here: a real follow-up. After unrelated questions in the same chat the judge says
 * 1, 2 or 3 more or less at random, which used to push some questions a tier up for nothing. They now count as 1 (stands
 * alone), so a question gets about the same tier in a long chat as in a new one.
 */
export const FOLLOW_UP_CONTEXT = 4;

export function weightedScore(d: Dimensions): number {
  const counted = { ...d, context: d.context >= FOLLOW_UP_CONTEXT ? d.context : 1 };
  return Math.round((Object.keys(WEIGHTS) as (keyof Dimensions)[]).reduce((s, k) => s + WEIGHTS[k] * counted[k], 0) * 100) / 100;
}

export function tierFor(score: number, scenario: Scenario): Tier {
  const deep = BIG_JOBS.has(scenario) ? TIER_CUTS.bigJobDeep : scenario === 'root_cause' ? TIER_CUTS.rootCauseDeep : TIER_CUTS.deep;
  return score >= deep ? 'deep' : score >= TIER_CUTS.standard ? 'standard' : 'lookup';
}

/** The tiers Auto picks from, cheapest first. */
export const AUTO_TIERS = ['lookup', 'standard', 'deep'] as const;
export type AutoTier = (typeof AUTO_TIERS)[number];

/**
 * When the fine-tuned model picks and gives another tier at least this chance, it is too close to call: the app asks
 * the person which model to use. At 0.1 it asks about 1 MES question in 6 (17%) and 1 general one in 4 (23%). Of the
 * MES ones it asks about, 29% would have got the wrong tier, against 7% of the rest (docs/fine-tuned-model-explained.md).
 * Above 1, it never asks.
 */
export const ASK_FROM = Number(process.env.POC_ASK_FROM ?? 0.1);

/**
 * The same, when the judge and the fine-tuned model pick the same tier: the app still asks when the model gives another
 * tier at least this chance. Higher than ASK_FROM, because two methods agreeing is a better sign than one alone. At 0.3
 * the card shows on 28% of the 300 fresh test prompts (data/experiments/test200-2026-12-28).
 */
export const ASK_WHEN_AGREED_FROM = Number(process.env.POC_ASK_WHEN_AGREED_FROM ?? 0.3);

/** Two tiers it is too close to call between (cheapest first), or null when the pick is clear enough. */
export function closeCall(picked: AutoTier, chances: Record<AutoTier, number>, askFrom = ASK_FROM): [AutoTier, AutoTier] | null {
  const [other] = AUTO_TIERS.filter((t) => t !== picked).sort((a, b) => chances[b] - chances[a]);
  if (1 - chances[picked] < askFrom) return null;
  return AUTO_TIERS.indexOf(picked) < AUTO_TIERS.indexOf(other!) ? [picked, other!] : [other!, picked];
}

// ── the work a prompt needs (no model involved) ─────────────────────────────
/** What kind of request it is. Sets the usual number of data rounds and the answer's size. */
export type Scenario = 'greeting' | 'lookup' | 'analysis' | 'root_cause' | 'export' | 'dashboard' | 'deck' | 'document' | 'config' | 'rollout';
export const SCENARIOS: Record<Scenario, { label: string; rounds: number; answer: number }> = {
  greeting: { label: 'a greeting or small talk', rounds: 0, answer: 250 },
  lookup: { label: 'a data lookup', rounds: 1, answer: 400 },
  analysis: { label: 'a comparison or explanation', rounds: 2, answer: 1200 },
  root_cause: { label: 'a root-cause investigation', rounds: 4, answer: 1800 },
  export: { label: 'an Excel export', rounds: 2, answer: 1400 },
  dashboard: { label: 'a dashboard', rounds: 3, answer: 3600 },
  deck: { label: 'a slide deck', rounds: 4, answer: 6000 },
  document: { label: 'work on a long document', rounds: 1, answer: 6000 },
  config: { label: 'setting up or checking a configuration', rounds: 2, answer: 1500 },
  rollout: { label: 'a build-and-load job in several stages', rounds: 4, answer: 2500 },
};
const TOOL_ROUNDS = [0, 1, 2, 3, 5, 7]; // by subtask score: data rounds before the answer
const ANSWER_TOKENS = [0, 300, 700, 1500, 4000, 7000]; // by output score
const TOOL_CALL_TOKENS = 250; // text of the tool calls in a step
const THINKING_PER_REASONING = 150; // thinking tokens per step, per point of reasoning
const GROWTH_PER_STEP = 2500; // tool results + the step's own output added to the chat
const EFFORT_FACTOR: Record<Effort, number> = { low: 0.7, medium: 1, high: 1.5, xhigh: 2, max: 3 };
export const SAFETY = Number(process.env.POC_BUDGET_SAFETY ?? 1.5);
export const MIN_BUDGET = Number(process.env.POC_BUDGET_MIN ?? 0.01);

/** The work an answer needs: model calls, tokens read and written. Comes from the prompt only. */
export interface Workload { scenario: Scenario; steps: number; answerTokens: number; perStepTokens: number; contextTokens: number }

export function workloadFor(d: Dimensions, scenario: Scenario, contextTokens: number): Workload {
  const s = SCENARIOS[scenario];
  const rounds = scenario === 'greeting' ? 0 : Math.max(s.rounds, TOOL_ROUNDS[d.subtasks]!);
  const answerTokens = scenario === 'greeting' ? s.answer : Math.max(s.answer, ANSWER_TOKENS[d.output]!);
  const perStepTokens = (rounds ? TOOL_CALL_TOKENS : 0) + THINKING_PER_REASONING * d.reasoning;
  return { scenario, steps: rounds + 1, answerTokens, perStepTokens, contextTokens };
}

/**
 * What that work costs on one model: every step re-sends the whole chat (from
 * cache after the first step; the first step too when the cache is warm), plus
 * the answer, the tool calls and the thinking (scaled by effort).
 */
export function costOn(model: string, effort: Effort, w: Workload, cacheWarm: boolean): number {
  const p = price(model, w.contextTokens);
  let input = 0;
  let ctx = w.contextTokens;
  for (let s = 0; s < w.steps; s++) {
    if (s === 0) input += cacheWarm ? ctx * p.cacheRead : ctx * p.input * CACHE_WRITE;
    else input += (ctx - GROWTH_PER_STEP) * p.cacheRead + GROWTH_PER_STEP * p.input * CACHE_WRITE;
    ctx += GROWTH_PER_STEP;
  }
  const outTokens = (w.answerTokens + w.steps * w.perStepTokens) * EFFORT_FACTOR[effort];
  return (input + outTokens * p.output) / M;
}

/** The prompt's budget: what its work costs on the model the prompt calls for, times the margin, in whole cents. */
export function budgetFromCost(referenceCost: number): number {
  return Math.max(MIN_BUDGET, Math.ceil(referenceCost * SAFETY * 100) / 100);
}

/**
 * What the NEXT call should cost: re-reading the chat so far (from cache when
 * warm), writing the tokens added since, and a typical step's reply.
 */
export function nextCallEstimate(model: string, effort: Effort, cachedTokens: number, newTokens: number): number {
  const p = price(model, cachedTokens + newTokens);
  const reply = 1000 * EFFORT_FACTOR[effort];
  return (cachedTokens * p.cacheRead + newTokens * p.input * CACHE_WRITE + reply * p.output) / M;
}

/** A retry budget that would have covered this run comfortably, as a round figure. */
export function retryBudget(budget: number, spent: number, next: number): number {
  const want = Math.max(budget * 2, (spent + next) * 2);
  const steps = [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10];
  return steps.find((s) => s >= want) ?? Math.ceil(want);
}

export const usd = (n: number) => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

// Adds each example's workload and budget, worked out with the app's own code (src/agent/budget.ts), to the
// explainer's data.json. A new chat: the prompt and tools (about 9,100 tokens) plus the question; cold cache.
// Usage (from the project folder): node docs/explainers/build/budgets.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { budgetFromCost, costOn, estimateTokens, workloadFor, SAFETY } from '../../../src/agent/budget.ts';

const file = 'docs/explainers/auto-model-selection/data.json';
const data = JSON.parse(readFileSync(file, 'utf8'));
const tiers: Record<string, { model: string; effort: 'medium' | 'high' }> = {
  Fast: { model: 'claude-haiku-5-5', effort: 'medium' }, Balanced: { model: 'claude-sonnet-5-5', effort: 'medium' }, Deep: { model: 'claude-opus-5-5', effort: 'high' },
};
for (const ex of data.examples) {
  const ctx = 9100 + estimateTokens(ex.question);
  const w = workloadFor(ex.dims, ex.scenario, ctx);
  const t = tiers[ex.tier]!;
  const cost = costOn(t.model, t.effort, w, false);
  const all = Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, Math.round(costOn(v.model, v.effort, w, false) * 1e5) / 1e5]));
  ex.budget = { contextTokens: ctx, steps: w.steps, answerTokens: w.answerTokens, perStepTokens: w.perStepTokens, model: t.model, effort: t.effort,
    cost: Math.round(cost * 1e5) / 1e5, safety: SAFETY, budget: budgetFromCost(cost), costOnEachTier: all };
  console.log(ex.tier.padEnd(8), JSON.stringify(ex.budget));
}
writeFileSync(file, JSON.stringify(data));

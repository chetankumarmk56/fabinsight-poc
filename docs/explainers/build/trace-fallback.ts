// The real numbers behind docs/explainers/fallback-architecture: runs the app's own fallback code on a few questions and
// writes what it gives at each step. Usage (project folder): node docs/explainers/build/trace-fallback.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { assessByModel, loadTunedModel, predictTuned, tunedText } from '../../../src/agent/model-select-tuned.ts';
import { budgetFromCost, costOn, estimateTokens, tierFor, weightedScore, workloadFor } from '../../../src/agent/budget.ts';

const ASK: [string, string[]][] = [
  ['Why did probe yield dip last week?', []],
  ['and for ETCH?', ['How many lots are on hold right now?']],
  ['Compare cycle time by area for the last 4 weeks and explain which one is getting worse', []],
  ['Build a dashboard with WIP, holds and tool downtime by area', []],
  ['Why is lot L2301 on hold?', []],
  ['thanks, that helps', ['How many lots are on hold right now?']],
];
const TIER = { lookup: 'Fast', standard: 'Balanced', deep: 'Deep', fable: 'Fable' } as const;
const ON = { lookup: ['claude-haiku-5-5', 'medium'], standard: ['claude-sonnet-5-5', 'medium'], deep: ['claude-opus-5-5', 'high'] } as const;
const m = await loadTunedModel();
const words = Object.entries(JSON.parse(readFileSync('models/fine-tuned-bge-base/tokenizer.json', 'utf8')).model.vocab as Record<string, number>);
const word = new Map(words.map(([w, i]) => [i, w]));
const soft = (z: number[]) => { const t = Math.max(...z), e = z.map((x) => Math.exp(x - t)), s = e.reduce((a, b) => a + b, 0); return e.map((x) => +(x / s).toFixed(4)); };
const out = [];
await predictTuned('warm up');
for (const [q, earlier] of ASK) {
  const text = tunedText(q, earlier);
  const ids = m.tokenizer.encode(text).ids;
  const r = await m.session.run({ input_ids: m.makeTensor(BigInt64Array.from(ids, BigInt), [1, ids.length]), attention_mask: m.makeTensor(new BigInt64Array(ids.length).fill(1n), [1, ids.length]) });
  const v = r.embedding!.data as Float32Array;
  const p = Object.fromEntries(Object.entries(m.heads.heads).filter(([k]) => k !== 'tier').map(([k, h]) => [k, soft(h.weight.map((row, i) => row.reduce((s, w, j) => s + w * v[j]!, h.bias[i]!)))]));
  const raw = await predictTuned(text);
  const a = await assessByModel(q, earlier);
  const score = weightedScore(a.dims), tier = tierFor(score, a.scenario) as 'lookup' | 'standard' | 'deep';
  const work = workloadFor(a.dims, a.scenario, 9100 + estimateTokens(q));
  const cost = costOn(ON[tier][0], ON[tier][1], work, false);
  out.push({ q, earlier, text, ids, pieces: ids.map((i) => word.get(i)), v: [...v].map((x) => +x.toFixed(4)), p, raw, dims: a.dims, scenario: a.scenario, reason: a.reason, score, tier: TIER[tier], ms: a.ms, steps: work.steps, cost: +cost.toFixed(4), budget: budgetFromCost(cost) });
}
writeFileSync(process.argv[2] ?? 'docs/explainers/build/fallback-trace.json', JSON.stringify(out));
for (const o of out) console.log(JSON.stringify({ ...o, v: o.v.slice(0, 6), ids: o.ids.length }));

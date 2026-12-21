// The fine-tuned model (src/agent/model-select-tuned.ts), the real one from
// models/fine-tuned-bge-base. How Auto falls back around it is in
// model-select.test.ts. Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessByModel, predictTuned, tunedText } from '../src/agent/model-select-tuned.ts';
import { estimateTokens, inputSizeScore } from '../src/agent/budget.ts';

test('model: clear questions get the scenario they ask for', async () => {
  const cases: [string, string][] = [
    ['hello', 'greeting'],
    ['How many lots are on hold right now?', 'lookup'],
    ['Export all open holds to Excel', 'export'],
    ["Build me a slide deck on last week's yield", 'deck'],
    ['Why did probe yield dip last week?', 'root_cause'],
    ['Make a dashboard of WIP by step', 'dashboard'],
    ['Compare scanner uptime across the two etch bays', 'analysis'],
  ];
  for (const [q, scenario] of cases) assert.equal((await predictTuned(q)).scenario, scenario, q);
});

test('model: names the level of model a question needs', async () => {
  const cases: [string, string][] = [
    ['hello', 'simple'],
    ['How many lots are on hold right now?', 'simple'],
    ['Compare scanner uptime across the two etch bays', 'moderate'],
    ['Find the root cause of the yield drop: check defects, the tools the low-yield lots ran on, and any holds', 'complex'],
  ];
  for (const [q, level] of cases) assert.equal((await assessByModel(q, [])).level, level, q);
});

test('model: gives what the trained model gave in Python, to 4 decimal places', async () => {
  // Two test questions, and the 8-bit model's answers when it was checked in Python (the round 9 model of
  // 15 December 2026, base-v9s1, docs/fine-tuning-experiment.md).
  const cases = [
    { text: 'List all hot lots with their current step, please.', scenario: 'lookup', context: 1, sure: 0.99985, reasoning: 1.04918, subtasks: 1.60456, output: 2.00012 },
    { text: tunedText('how long has it bee downn?', ['Whicg tools are down right now?', 'why is SCN02 dwon?']), scenario: 'lookup', context: 5, sure: 0.99374, reasoning: 2.00201, subtasks: 1.99684, output: 1.02364 },
  ];
  for (const c of cases) {
    const p = await predictTuned(c.text);
    assert.deepEqual([p.scenario, p.context], [c.scenario, c.context]);
    for (const k of ['sure', 'reasoning', 'subtasks', 'output'] as const) assert.ok(Math.abs(p[k] - c[k]) < 1e-4, `${k}: ${p[k]} vs ${c[k]}`);
  }
});

test('model: reads up to three earlier questions with this one, as the judge does and as in training', () => {
  assert.equal(tunedText('and for ETCH?', ['How many lots are on hold?']), 'How many lots are on hold? | and for ETCH?');
  assert.equal(tunedText('why?', ['a', 'b', 'c', 'd']), 'b | c | d | why?');
  assert.equal(tunedText('hi', []), 'hi');
});

test('model: a follow-up leans on what came before (context 5), a question that stands alone does not (1)', async () => {
  assert.equal((await assessByModel('and for ETCH?', ['How many lots are on hold right now?'])).dims.context, 5);
  assert.equal((await assessByModel('export that to Excel', ['Show me the open holds by reason'])).dims.context, 5);
  assert.equal((await assessByModel('How many lots are on hold right now?', [])).dims.context, 1);
  // After an unrelated question the judge says 1 or 2, so either will do.
  assert.ok((await assessByModel('What is the yield on PMIC-180 this week?', ['hello'])).dims.context <= 2);
});

test('model: input size is measured; every score within 1-5; the same answer every time', async () => {
  const earlier = ['How many lots are on hold right now?'];
  const a = await assessByModel('and for ETCH?', earlier);
  assert.equal(a.method, 'model');
  assert.equal(a.dims.input, inputSizeScore(estimateTokens('and for ETCH?')));
  for (const v of Object.values(a.dims)) assert.ok(Number.isInteger(v) && v >= 1 && v <= 5);
  assert.match(a.reason, /^reads like an? [a-z -]+ \(\d+% sure\)$/);
  const again = await assessByModel('and for ETCH?', earlier);
  assert.deepEqual([again.dims, again.scenario], [a.dims, a.scenario]);
});

test('model: a very long question is cut to what the model reads, not refused', async () => {
  const p = await predictTuned(`Show me ${'the open holds on every etch tool and '.repeat(60)}why`);
  assert.ok(p.sure > 0 && p.sure <= 1);
});

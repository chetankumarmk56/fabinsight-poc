// The word rules (retired from the app on 10 December 2026, kept as the evaluation
// scripts' yardstick) on fixed examples, and their agreement with the judge's saved
// scores. The switch between the judge and the fine-tuned model is tested in
// model-select.test.ts. Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assessByRules, fixSpelling, type Assessment } from '../src/agent/model-select-rules.ts';
import { tierFor, weightedScore, type Scenario } from '../src/agent/budget.ts';

const tierOf = (a: Pick<Assessment, 'dims' | 'scenario'>) => tierFor(weightedScore(a.dims), a.scenario);
const scores = (a: Assessment) => [a.dims.reasoning, a.dims.subtasks, a.dims.output, a.dims.context];

interface Case { q: string; earlier?: string[]; scenario: Scenario; tier: 'lookup' | 'standard' | 'deep'; scores?: number[] }
const CASES: Case[] = [
  // Greetings and small talk: no data, 1 everywhere, even mid-chat.
  { q: 'hi', scenario: 'greeting', tier: 'lookup', scores: [1, 1, 1, 1] },
  { q: 'What can you help me with?', scenario: 'greeting', tier: 'lookup' },
  { q: "Hello! I'm new on the yield team.", scenario: 'greeting', tier: 'lookup' },
  { q: 'thanks!', earlier: ['how many lots are on hold'], scenario: 'greeting', tier: 'lookup', scores: [1, 1, 1, 1] },
  // A greeting with a question in it is the question.
  { q: 'hi, how many lots are on hold?', scenario: 'lookup', tier: 'lookup' },
  // Lookups: one value, a list, a grouped table, figures from several areas.
  { q: 'How many lots are on hold right now?', scenario: 'lookup', tier: 'lookup', scores: [1, 1, 1, 1] },
  { q: 'Which lots are past their due date?', scenario: 'lookup', tier: 'lookup', scores: [1, 1, 2, 1] },
  { q: 'Give me the downtime pareto by reason for the last 7 days', scenario: 'lookup', tier: 'lookup', scores: [2, 2, 2, 1] },
  { q: 'For each product, show yield, number of holds, and defects per wafer for the last 30 days', scenario: 'lookup', tier: 'standard', scores: [3, 3, 2, 1] },
  // "break down" is not a tool that is down.
  { q: 'Break down defects by step and defect type for SENSOR-90', scenario: 'lookup', tier: 'lookup', scores: [2, 2, 2, 1] },
  // Analysis, root cause, and the three kinds of file.
  { q: 'Where is the bottleneck in the line right now?', scenario: 'analysis', tier: 'standard' },
  { q: 'Which lots are at risk of missing their due date, and which should we expedite?', scenario: 'analysis', tier: 'standard' },
  { q: 'Why did probe yield dip last week?', scenario: 'root_cause', tier: 'deep' },
  { q: 'PMIC-180 yield has been below target for two weeks. Find the root cause: check defects, the tools the low-yield lots ran on, and any holds.', scenario: 'root_cause', tier: 'deep', scores: [5, 4, 3, 1] },
  { q: 'Export all open holds to Excel', scenario: 'export', tier: 'standard', scores: [2, 2, 4, 1] },
  { q: 'Build a dashboard of fab KPIs: WIP, holds, yield and throughput', scenario: 'dashboard', tier: 'standard', scores: [3, 3, 4, 1] },
  { q: 'Make a slide deck for the weekly ops review: throughput, yield, top downtime and holds', scenario: 'deck', tier: 'standard', scores: [3, 4, 5, 1] },
  // Follow-ups: context 5; a bare lookup takes the shape of the question it follows.
  { q: 'and RF-65?', earlier: ["What's the yield for SENSOR-90 this week?"], scenario: 'lookup', tier: 'lookup', scores: [1, 1, 1, 5] },
  { q: 'same for last month', earlier: ['Give me the downtime pareto by reason for this week'], scenario: 'lookup', tier: 'standard', scores: [2, 2, 2, 5] },
  { q: 'which of those are hot lots', earlier: ['how many lots are on hold'], scenario: 'lookup', tier: 'standard', scores: [2, 2, 2, 5] },
  { q: 'why is it lower?', earlier: ["What's the yield for SENSOR-90 this week?", 'and RF-65?'], scenario: 'root_cause', tier: 'deep', scores: [4, 3, 3, 5] },
  { q: 'what about by product?', earlier: ['Compare throughput this week vs last week'], scenario: 'analysis', tier: 'standard', scores: [3, 3, 3, 5] },
  { q: 'put it on a dashboard', earlier: ['Compare throughput this week vs last week', 'what about by product?'], scenario: 'dashboard', tier: 'standard' },
  { q: 'can you show that as a chart?', earlier: ['Throughput for the last 10 days'], scenario: 'dashboard', tier: 'standard', scores: [2, 2, 4, 5] },
  { q: 'ok, export its downtime events to excel', earlier: ['Which tools are down right now?', 'why is SCN02 down?'], scenario: 'export', tier: 'standard' },
  // "yes, go ahead" agrees to the previous question's work.
  { q: 'yes, go ahead', earlier: ['Particle defects by tool for the last 7 days', 'is ETC03 the outlier?'], scenario: 'analysis', tier: 'standard' },
  // …but a "yes" or "please" that asks for something new is that request.
  { q: 'please export that to excel', earlier: ['Which lots are past due?'], scenario: 'export', tier: 'standard' },
  { q: 'yes, make it a deck', earlier: ['Compare throughput this week vs last week'], scenario: 'deck', tier: 'deep' },
  // A new question in the same chat stands alone.
  { q: 'Where is the bottleneck right now?', earlier: ['hello'], scenario: 'analysis', tier: 'standard', scores: [3, 3, 3, 1] },
  // Added 4 December, from the 320 tuning questions: everyday phrasings the first word lists missed.
  { q: 'Are you a bot?', scenario: 'greeting', tier: 'lookup' },
  { q: 'appreciate it', scenario: 'greeting', tier: 'lookup' },
  { q: 'What went wrong at Gate Etch yesterday?', scenario: 'root_cause', tier: 'deep' },
  { q: "What's killing yield on RF-65?", scenario: 'root_cause', tier: 'deep' },
  { q: 'Track down the source of the residue defects at Contact Etch', scenario: 'root_cause', tier: 'deep', scores: [5, 4, 3, 1] },
  { q: 'What happened to lot L26061 yesterday?', scenario: 'lookup', tier: 'lookup' }, // a lot's history, not a root cause
  { q: 'Is litho or etch the bigger constraint right now?', scenario: 'analysis', tier: 'standard' },
  { q: 'Do night shift lots have lower yield than day shift ones?', scenario: 'analysis', tier: 'standard' },
  { q: 'how many lots are past due by more than 2 days', scenario: 'lookup', tier: 'lookup', scores: [1, 1, 1, 1] }, // a threshold, not a comparison
  { q: 'Is cycle time trending up?', scenario: 'analysis', tier: 'standard' },
  { q: 'Are we going to hit our wafer out target this week?', scenario: 'analysis', tier: 'standard', scores: [3, 3, 2, 1] },
  { q: 'Where should maintenance focus next week?', scenario: 'analysis', tier: 'standard', scores: [4, 4, 3, 1] },
  { q: 'Should we stop running RF-65 on ETC03 for now?', scenario: 'analysis', tier: 'standard', scores: [4, 3, 3, 1] },
  { q: 'Give me a page I can refresh to see equipment health', scenario: 'dashboard', tier: 'standard' },
  { q: 'Can you make me a file with the scanner downtime events?', scenario: 'export', tier: 'standard' },
  { q: 'A few slides on hold trends for the quality team', scenario: 'deck', tier: 'standard', scores: [3, 3, 5, 1] },
  { q: 'Make a slide deck for the weekly ops review: throughput, yield, top downtime and holds', scenario: 'deck', tier: 'standard', scores: [3, 4, 5, 1] },
  { q: 'Write SQL to count lots per status', scenario: 'lookup', tier: 'lookup', scores: [2, 2, 2, 1] },
  { q: 'Run a query that joins holds with lots and shows product and hold reason for open holds', scenario: 'lookup', tier: 'standard', scores: [3, 4, 2, 1] },
  { q: 'Give me the fab KPIs for today', scenario: 'lookup', tier: 'standard', scores: [2, 3, 2, 1] },
  { q: 'any of them on hold?', earlier: ['How many lots does Voltera Power have in the fab?'], scenario: 'lookup', tier: 'lookup', scores: [1, 1, 1, 5] },
  { q: 'any below target?', earlier: ['Which lots finished today?', 'what was their yield?'], scenario: 'lookup', tier: 'standard', scores: [2, 2, 2, 5] },
  { q: 'yes, dig in', earlier: ['Show residue defects this month', 'is Metal CMP the main source?'], scenario: 'root_cause', tier: 'deep' },
];

for (const c of CASES) {
  test(`rules: "${c.q}"${c.earlier ? ` after "${c.earlier.at(-1)}"` : ''}`, () => {
    const a = assessByRules(c.q, c.earlier);
    assert.equal(a.scenario, c.scenario);
    assert.equal(tierOf(a), c.tier, `scores ${scores(a).join(',')} → ${weightedScore(a.dims)}`);
    if (c.scores) assert.deepEqual(scores(a), c.scores);
    assert.equal(a.method, 'rules');
  });
}

test('rules: every reason is a short plain phrase that reads after "Auto picked Fast (rules): "', () => {
  for (const c of CASES) {
    const { reason } = assessByRules(c.q, c.earlier);
    assert.match(reason, /^[a-z]/, reason);
    assert.ok(!reason.endsWith('.'), reason);
    assert.ok(reason.split(' ').length <= 12, `${reason} (${reason.split(' ').length} words)`);
  }
});

test('rules: the same question always gets the same answer, every score within 1-5', () => {
  for (const c of CASES) {
    const a = assessByRules(c.q, c.earlier);
    const b = assessByRules(c.q, c.earlier);
    assert.deepEqual({ ...a, ms: 0 }, { ...b, ms: 0 });
    for (const v of Object.values(a.dims)) assert.ok(v >= 1 && v <= 5 && Number.isInteger(v));
  }
  // Odd input never throws.
  assert.equal(assessByRules('').method, 'rules');
  assert.equal(assessByRules('x'.repeat(20_000)).dims.input, 5);
  assert.equal(assessByRules('🙂', ['', '?']).method, 'rules');
});

// ── spelling mistakes ───────────────────────────────────────────────────────
const MISSPELT: [string, string][] = [
  ['Wy did probe yeild dip last week?', 'Why did probe yield dip last week?'],
  ['Exprot all open holds to excle', 'Export all open holds to Excel'],
  ['Build a dashbord of fab KPIs: WIP, holds, yeild and thruput', 'Build a dashboard of fab KPIs: WIP, holds, yield and throughput'],
  ['compair yeild accross the five products aginst there targets', 'Compare yield across the five products against their targets'],
  ['Find the root couse of the scaner downtime', 'Find the root cause of the scanner downtime'],
  ['Make a slid dek for the weekly ops reveiw', 'Make a slide deck for the weekly ops review'],
  ['how mnay lots are on hlod rite now', 'How many lots are on hold right now?'],
  ['investgate y ETC03 keps going down', 'Investigate why ETC03 keeps going down'],
  ['Shwo the downtime paerto by reason', 'Show the downtime pareto by reason'],
  ['Prepare a presentaion on yeild for the customer', 'Prepare a presentation on yield for the customer'],
];
for (const [typo, right] of MISSPELT) {
  test(`spelling: "${typo}" is read like "${right}"`, () => {
    const a = assessByRules(typo);
    const b = assessByRules(right);
    assert.equal(a.scenario, b.scenario);
    assert.equal(tierOf(a), tierOf(b));
  });
}

test('spelling: real words a letter away from a keyword are left alone', () => {
  for (const s of [
    'field oxidation queue', '130nm display driver yield', 'a different tool', 'ask an expert', 'where is the bottleneck',
    'put yield on the y axis', 'contact holes etched', 'lower yield this week', 'can you prove it', 'the factory is slow',
    'compare their targets', 'scanner states', 'which steps', 'etc03 and l26118 and scn02',
  ]) assert.equal(fixSpelling(s), s, s);
  assert.equal(fixSpelling('exprot to excle'), 'export to excel');
  assert.equal(fixSpelling('hlod lsit shwo'), 'hold list show'); // short words: two letters swapped
});

test('spelling: every correctly spelt test question is scored exactly as without the fix', () => {
  const { threads } = JSON.parse(readFileSync(new URL('./auto-eval/questions.json', import.meta.url), 'utf8')) as { threads: { questions: string[] }[] };
  for (const t of threads) {
    t.questions.forEach((q, i) => {
      const earlier = t.questions.slice(Math.max(0, i - 3), i);
      const on = assessByRules(q, earlier);
      const off = assessByRules(q, earlier, { spelling: false });
      assert.deepEqual({ ...on, ms: 0 }, { ...off, ms: 0 }, q);
    });
  }
});

// ── agreement with the judge's saved answers (test/auto-eval) ───────────────
test('rules agree with the saved judge scores: same tier on at least 90%, never more than one tier off', () => {
  const { threads } = JSON.parse(readFileSync(new URL('./auto-eval/questions.json', import.meta.url), 'utf8')) as { threads: { id: string; questions: string[] }[] };
  const judge = JSON.parse(readFileSync(new URL('./auto-eval/judge-scores.json', import.meta.url), 'utf8')) as { passes: Record<string, Pick<Assessment, 'dims' | 'scenario'>>[] };
  const level = { lookup: 1, standard: 2, deep: 3, fable: 3 };
  let n = 0;
  let same = 0;
  for (const t of threads) {
    t.questions.forEach((q, i) => {
      const ref = judge.passes[0]![`${t.id}.${i + 1}`];
      if (!ref) return;
      const got = assessByRules(q, t.questions.slice(Math.max(0, i - 3), i));
      const off = Math.abs(level[tierOf(got)] - level[tierOf(ref)]);
      assert.ok(off <= 1, `"${q}": judge ${tierOf(ref)}, rules ${tierOf(got)}`);
      n++;
      if (off === 0) same++;
    });
  }
  assert.ok(n >= 130, `${n} judged questions`);
  assert.ok(same / n >= 0.9, `same tier on ${same} of ${n}`);
});

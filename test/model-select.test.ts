// Who scores a question, POC_SELECTOR (model-select.ts): the AI judge and the fine-tuned
// model, both or one of them. A fake judge (no network) and the real fine-tuned model from
// models/fine-tuned-bge-base. Run: npm test

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { assessQuestion, JUDGE_REST_MS, type Assessment, type Selector } from '../src/agent/model-select.ts';
import { createLlm, type LlmConfig } from '../src/agent/llm.ts';
import { tierFor, weightedScore } from '../src/agent/budget.ts';

after(() => { delete process.env.TUNED_MODEL_DIR; });

const scores = (a: Assessment) => [a.dims.reasoning, a.dims.subtasks, a.dims.output, a.dims.context];

function fakeLlm(selector: Selector, judge: () => unknown): LlmConfig & { calls: number } {
  const llm = {
    calls: 0, selector, selectorModel: 'fake-judge', viaGateway: false,
    client: { messages: { parse: async () => { llm.calls++; return judge(); } } },
  };
  return llm as unknown as LlmConfig & { calls: number };
}
const JUDGE_SAYS = {
  stop_reason: 'end_turn',
  parsed_output: { scenario: 'deck', reasoning: 4, subtasks: 4, output: 5, context: 1, reason: 'Deck about yield' },
};
const fails = () => { throw new Error('connection refused'); };
// What the judge's errors look like (the SDK's own error classes).
const rateLimited = () => { throw new Anthropic.RateLimitError(429, undefined, 'rate limit exceeded', new Headers()); };
const overloaded = () => { throw new Anthropic.InternalServerError(529, undefined, 'Overloaded', new Headers()); };
const timedOut = () => { throw new Anthropic.APIConnectionTimeoutError(); };
const budgetSpent = () => { throw new Anthropic.BadRequestError(400, undefined, 'Budget has been exceeded! Current cost: 20.01', new Headers()); };
const keyRefused = () => { throw new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', new Headers()); };
const MISSING = 'models/no-such-model'; // a folder that isn't there: the fine-tuned model can't load

/** Runs `fn` with the fine-tuned model unable to load. */
async function withoutModel<T>(fn: () => Promise<T>): Promise<T> {
  process.env.TUNED_MODEL_DIR = MISSING;
  try {
    return await fn();
  } finally {
    delete process.env.TUNED_MODEL_DIR;
  }
}

test('POC_SELECTOR=llm uses the judge alone; when it fails, middling scores (the default model answers)', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const ok = await assessQuestion(fakeLlm('llm', () => JUDGE_SAYS), 'hi', [], 'test');
  assert.deepEqual([ok.method, ok.scenario, ok.reason, ok.failed, ok.model], ['llm', 'deck', 'deck about yield', undefined, undefined]);
  const llm = fakeLlm('llm', rateLimited);
  const bad = await assessQuestion(llm, 'Export all open holds to Excel', [], 'test');
  assert.deepEqual([bad.method, bad.failed], ['llm', 'the AI judge is rate-limited']);
  assert.deepEqual(scores(bad), [3, 3, 3, 1]);
  // No rest period with llm alone: the next question asks the judge again.
  await assessQuestion(llm, 'hi', [], 'test');
  assert.equal(llm.calls, 2);
});

test('POC_SELECTOR=model: the fine-tuned model decides, with no judge call; middling scores if it can\'t load', async (t) => {
  const llm = fakeLlm('model', () => JUDGE_SAYS);
  const a = await assessQuestion(llm, 'Export all open holds to Excel', [], 'test');
  assert.deepEqual([llm.calls, a.method, a.scenario, a.failed], [0, 'model', 'export', undefined]);

  t.mock.method(console, 'warn', () => {});
  const b = await withoutModel(() => assessQuestion(llm, 'Export all open holds to Excel', [], 'test'));
  assert.deepEqual([llm.calls, b.method, b.failed], [0, 'model', 'the fine-tuned model could not run']);
  assert.deepEqual(scores(b), [3, 3, 3, 1]);
});

test('both is the default, and the names it had before still mean it', (t) => {
  const warned = t.mock.method(console, 'warn', () => {});
  const selector = (value?: string) => {
    if (value === undefined) delete process.env.POC_SELECTOR; else process.env.POC_SELECTOR = value;
    return createLlm().selector;
  };
  try {
    assert.deepEqual([selector(), selector('both'), selector('llm-then-model')], ['both', 'both', 'both']);
    assert.equal(warned.mock.calls.filter((c) => /POC_SELECTOR/.test(String(c.arguments[0]))).length, 0);
    assert.deepEqual([selector('llm-then-rules'), selector('rules'), selector('no-such')], ['both', 'model', 'both']);
    assert.deepEqual([selector('llm'), selector('model')], ['llm', 'model']);
  } finally {
    delete process.env.POC_SELECTOR;
  }
});

test('both: the judge and the model each score every question, and the two answers come back together', async () => {
  const llm = fakeLlm('both', () => JUDGE_SAYS);
  const a = await assessQuestion(llm, 'Export all open holds to Excel', [], 'test');
  assert.deepEqual([a.method, a.scenario, a.fellBack, llm.calls], ['llm', 'deck', undefined, 1]);
  // The model's own answer is there to compare with (agent.ts).
  assert.equal(a.model?.scenario, 'export');
});

test('both: when the judge is down or exhausted, the model decides, with the reason', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const cases: [() => never, string][] = [
    [rateLimited, 'the AI judge is rate-limited'],
    [timedOut, 'the AI judge did not answer in time'],
    [budgetSpent, "the AI judge's budget or credit is used up"],
    [keyRefused, "the AI judge's key was refused"],
    [overloaded, 'the AI judge is unavailable'],
    [fails, "the AI judge's call failed"],
  ];
  for (const [judge, reason] of cases) {
    const a = await assessQuestion(fakeLlm('both', judge), 'Export all open holds to Excel', [], 'test');
    assert.deepEqual([a.method, a.scenario, a.failed, a.fellBack], ['model', 'export', undefined, reason]);
  }
  // A refusal or an empty answer counts as a failure too.
  const empty = await assessQuestion(fakeLlm('both', () => ({ stop_reason: 'refusal', parsed_output: null })), 'hi', [], 'test');
  assert.deepEqual([empty.method, empty.scenario, empty.fellBack], ['model', 'greeting', 'the AI judge gave no answer']);
});

test('both: if the model can\'t run either, middling scores (the default model answers), with both reasons', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const a = await withoutModel(() => assessQuestion(fakeLlm('both', rateLimited), 'Export all open holds to Excel', [], 'test'));
  assert.deepEqual([a.method, a.failed, a.fellBack, a.judgeDown], ['model', 'the AI judge is rate-limited, and the fine-tuned model could not run', undefined, true]);
  // The judge answering is enough: with no model to compare with, it decides alone.
  const b = await withoutModel(() => assessQuestion(fakeLlm('both', () => JUDGE_SAYS), 'hi', [], 'test'));
  assert.deepEqual([b.method, b.scenario, b.failed, b.model], ['llm', 'deck', undefined, undefined]);
});

test('both: a brief outage gets one retry; a rate limit or a spent budget does not', async (t) => {
  t.mock.method(console, 'warn', () => {});
  // Overloaded, then fine: the judge's answer is used.
  let n = 0;
  const flaky = fakeLlm('both', () => (n++ === 0 ? overloaded() : JUDGE_SAYS));
  const a = await assessQuestion(flaky, 'hi', [], 'test');
  assert.deepEqual([a.method, a.scenario, flaky.calls], ['llm', 'deck', 2]);
  // Overloaded twice: two calls, then the model.
  const down = fakeLlm('both', overloaded);
  assert.equal((await assessQuestion(down, 'hi', [], 'test')).method, 'model');
  assert.equal(down.calls, 2);
  // Rate-limited, or out of budget: one call only, straight to the model.
  for (const judge of [rateLimited, budgetSpent, timedOut]) {
    const llm = fakeLlm('both', judge);
    await assessQuestion(llm, 'hi', [], 'test');
    assert.equal(llm.calls, 1);
  }
});

test('both: once the judge is down, the model decides alone for a minute, then the judge is asked again', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let limited = true;
  const llm = fakeLlm('both', () => (limited ? rateLimited() : JUDGE_SAYS));
  await assessQuestion(llm, 'hi', [], 'test');
  assert.equal(llm.calls, 1);
  // Within the minute: no call, the model decides and says why.
  t.mock.timers.tick(JUDGE_REST_MS - 1000);
  const resting = await assessQuestion(llm, 'Export all open holds to Excel', [], 'test');
  assert.deepEqual([resting.method, resting.scenario, resting.fellBack, llm.calls], ['model', 'export', 'the AI judge is rate-limited', 1]);
  // After it: the judge is asked again, and its answer wins once more.
  limited = false;
  t.mock.timers.tick(2000);
  const back = await assessQuestion(llm, 'Export all open holds to Excel', [], 'test');
  assert.deepEqual([back.method, back.scenario, llm.calls], ['llm', 'deck', 2]);
  // A failure about one question (not the judge being down) starts no rest period.
  const odd = fakeLlm('both', fails);
  await assessQuestion(odd, 'hi', [], 'test');
  await assessQuestion(odd, 'hi', [], 'test');
  assert.equal(odd.calls, 2);
});

test('the context score counts only for a real follow-up (4 or 5)', () => {
  const score = (context: number) => weightedScore({ reasoning: 2, subtasks: 2, output: 2, context, input: 1 });
  assert.deepEqual([1, 2, 3, 4, 5].map(score), [1.75, 1.75, 1.75, 2.2, 2.35]);
});

test('the tier rule: Fast below 1.8, Deep from 3.0, and work on a document or a rollout Deep from 2.2', () => {
  assert.deepEqual([tierFor(1.75, 'lookup'), tierFor(1.8, 'lookup')], ['lookup', 'standard']);
  assert.deepEqual([tierFor(2.95, 'analysis'), tierFor(3, 'analysis'), tierFor(2.95, 'deck')], ['standard', 'deep', 'standard']);
  assert.deepEqual([tierFor(1.7, 'root_cause'), tierFor(2.95, 'root_cause'), tierFor(3, 'root_cause')], ['lookup', 'standard', 'deep']);
  for (const big of ['document', 'rollout'] as const) assert.deepEqual([tierFor(1.7, big), tierFor(2.15, big), tierFor(2.2, big)], ['lookup', 'standard', 'deep'], big);
  assert.deepEqual([tierFor(2.95, 'config'), tierFor(3, 'config')], ['standard', 'deep']); // setting something up without putting it live
});

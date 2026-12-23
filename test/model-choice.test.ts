// "Which model should answer this?": when the fine-tuned model can't tell two tiers apart, the app asks instead of
// guessing. Drives the real agent loop and the real request handler with the real fine-tuned model; no model that
// answers is ever called. Run: npm test

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { awaitingPick, Conversation, runTurn, type AgentEvent, type ModelMode, type TurnRecord } from '../src/agent/agent.ts';
import { handleRequest } from '../src/agent/app.ts';
import { closeCall } from '../src/agent/budget.ts';
import { assessByModel } from '../src/agent/model-select-tuned.ts';
import type { Selector } from '../src/agent/model-select.ts';
import type { LlmConfig } from '../src/agent/llm.ts';
import type { FabSource } from '../src/agent/fab-source.ts';

let server: Server;
let base = '';
let dataDir = '';
before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'fabinsight-choice-test-'));
  for (const name of ['APP_PASSWORD', 'VERCEL', 'APP_DATABASE_URL', 'ANTHROPIC_BASE_URL', 'LLM_GATEWAY_URL']) delete process.env[name];
  Object.assign(process.env, { DATA_DIR: dataDir, POC_SELECTOR: 'model', FAB_SOURCE: 'builtin', ANTHROPIC_API_KEY: 'not-a-key' });
  server = createServer((req, res) => void handleRequest(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const tiers = {
  lookup: { tier: 'lookup', model: 'claude-haiku-5-5', effort: 'medium', label: 'Fast' },
  standard: { tier: 'standard', model: 'claude-sonnet-5-5', effort: 'medium', label: 'Balanced' },
  deep: { tier: 'deep', model: 'claude-opus-5-5', effort: 'high', label: 'Deep' },
  fable: { tier: 'fable', model: 'claude-fable-5-2', effort: 'high', label: 'Fable' },
} as const;
const fakeLlm = (selector: Selector, judge: () => unknown = () => { throw new Error('the judge must not be called'); }) => ({
  client: { messages: { parse: async () => judge() } },
  via: 'test', viaGateway: false, model: 'claude-opus-5-5', effort: 'medium', autoSelect: true, selectorModel: 'claude-haiku-5-5', selector, tiers,
}) as unknown as LlmConfig;
const fab = { url: 'test', kind: 'builtin', tools: [], serverName: 'test', instructions: '', status: 'connected', error: null, connect: async () => {} } as unknown as FabSource;

/** The events of a turn, up to and including the model event (before any answer call) or the end. */
async function events(llm: LlmConfig, question: string, mode: ModelMode = 'auto', budget?: number, picked = false): Promise<AgentEvent[]> {
  const conv = new Conversation(`choice-${Math.random().toString(36).slice(2, 10)}`);
  conv.turns.push({ user: question, at: new Date().toISOString(), events: [] });
  const out: AgentEvent[] = [];
  for await (const ev of runTurn({ llm, mcp: fab }, conv, question, undefined, mode, budget, picked)) {
    if (ev.type !== 'status') out.push(ev);
    if (ev.type === 'model') break;
  }
  return out;
}
const choice = (evs: AgentEvent[]) => evs.find((e) => e.type === 'model_choice');
const model = (evs: AgentEvent[]) => evs.find((e) => e.type === 'model');

/** Too close to call between Fast and Balanced, and between Balanced and Deep. */
const FAST_OR_BALANCED = 'what is a campaign run and when is it better than mixing recipes';
const BALANCED_OR_DEEP = 'Why would an operator be unable to e-sign a batch step even with the right role?';
const rateLimited = () => { throw new Anthropic.RateLimitError(429, undefined, 'rate limit exceeded', new Headers()); };

test('closeCall: only when another tier has a real chance; the two come back cheapest first', () => {
  assert.equal(closeCall('lookup', { lookup: 0.95, standard: 0.05, deep: 0 }, 0.1), null);
  assert.deepEqual(closeCall('lookup', { lookup: 0.7, standard: 0.3, deep: 0 }, 0.1), ['lookup', 'standard']);
  assert.deepEqual(closeCall('deep', { lookup: 0.05, standard: 0.35, deep: 0.6 }, 0.1), ['standard', 'deep']);
  assert.equal(closeCall('lookup', { lookup: 0.5, standard: 0.5, deep: 0 }, 1.1), null); // above 1: never
});

test('the chances of the three tiers add up to 1', async () => {
  for (const q of ['hello', FAST_OR_BALANCED, BALANCED_OR_DEEP]) {
    const c = (await assessByModel(q, [])).tierChances!;
    assert.ok(Math.abs(c.lookup + c.standard + c.deep - 1) < 0.01, `${q}: ${JSON.stringify(c)}`);
  }
});

test('a clear question is answered without asking', async () => {
  const evs = await events(fakeLlm('model'), 'How many lots are on hold right now?');
  assert.equal(choice(evs), undefined);
  assert.equal(model(evs)?.tier, 'lookup');
});

test('a close call asks, and sends nothing', async () => {
  for (const [q, want] of [[FAST_OR_BALANCED, ['lookup', 'standard']], [BALANCED_OR_DEEP, ['standard', 'deep']]] as const) {
    const evs = await events(fakeLlm('model'), q);
    assert.deepEqual(evs.map((e) => e.type), ['model_choice', 'done'], q);
    const options = choice(evs)!.options;
    assert.deepEqual(options.map((o) => o.tier), want);
    assert.equal(options.filter((o) => o.suggested).length, 1);
    assert.ok(options[0]!.expected < options[1]!.expected, 'the smaller model costs less');
  }
});

test('the pick is used, and its budget is priced on the pick, so it is never blocked', async () => {
  for (const [q, tier] of [[FAST_OR_BALANCED, 'lookup'], [FAST_OR_BALANCED, 'standard'], [BALANCED_OR_DEEP, 'standard'], [BALANCED_OR_DEEP, 'deep']] as const) {
    const ev = model(await events(fakeLlm('model'), q, tier, undefined, true))!;
    assert.deepEqual([ev.tier, ev.auto, ev.sizedFor.tier], [tier, false, tier]);
    assert.ok(ev.expected <= ev.budget, `${tier}: ${ev.expected} > ${ev.budget}`);
    assert.match(ev.reason, /your pick/);
  }
});

test('never asks: a model picked in the menu, a budget already set, the judge deciding', async () => {
  assert.equal(choice(await events(fakeLlm('model'), FAST_OR_BALANCED, 'standard')), undefined);
  assert.equal(choice(await events(fakeLlm('model'), FAST_OR_BALANCED, 'auto', 0.5)), undefined);
  const judge = () => ({ stop_reason: 'end_turn', parsed_output: { scenario: 'analysis', reasoning: 2, subtasks: 1, output: 3, context: 1, reason: 'Explains a term' } });
  const evs = await events(fakeLlm('llm-then-model', judge), FAST_OR_BALANCED);
  assert.deepEqual([choice(evs), model(evs)?.method], [undefined, 'llm']);
});

test('judge down: asks between Balanced and Deep, but never offers Haiku, which is down too', async (t) => {
  t.mock.method(console, 'warn', () => {});
  assert.deepEqual(choice(await events(fakeLlm('llm-then-model', rateLimited), BALANCED_OR_DEEP))?.options.map((o) => o.tier), ['standard', 'deep']);
  const evs = await events(fakeLlm('llm-then-model', rateLimited), FAST_OR_BALANCED);
  assert.deepEqual([choice(evs), model(evs)?.tier], [undefined, 'standard']);
});

test('in the app: the pick carries on the turn that asked, so the question is saved once', async (t) => {
  t.mock.method(console, 'log', () => {});
  const id = 'choice-test-0001';
  const chat = async (body: object) => {
    const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: id, message: FAST_OR_BALANCED, ...body }) });
    assert.equal(res.status, 200);
    await res.text();
    return ((await (await fetch(`${base}/api/conversations/${id}`)).json()) as { turns: TurnRecord[] }).turns;
  };
  const types = (turn: TurnRecord) => turn.events.map((e) => e.type);
  let turns = await chat({ mode: 'auto' });
  assert.deepEqual(turns.map(types), [['model_choice', 'done']]);
  assert.equal(awaitingPick(turns[0]!), true);
  // A budget far too small stops it after the model line, before any model call.
  turns = await chat({ mode: 'standard', picked: true, budget: 0.000001 });
  assert.deepEqual(turns.map(types), [['model_choice', 'model', 'model_over_budget', 'done']]);
  assert.equal(awaitingPick(turns[0]!), false);
  // Answered already: the same request again is a new turn.
  turns = await chat({ mode: 'standard', picked: true, budget: 0.000001 });
  assert.equal(turns.length, 2);
});

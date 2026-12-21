// When the AI judge is down, the fine-tuned model picks the model, and the answer is kept off
// the judge's own model (Haiku 5.5, which is also Fast's), since that is probably
// down too. Drives the real agent loop with a fake judge and fake fab tools, and
// stops as soon as the model is chosen, so no model is ever called. Run: npm test

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { Conversation, runTurn, type AgentEvent } from '../src/agent/agent.ts';
import type { LlmConfig } from '../src/agent/llm.ts';
import type { FabSource } from '../src/agent/fab-source.ts';

let dataDir = '';
before(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'fabinsight-fallback-test-'));
  process.env.DATA_DIR = dataDir; // no admin switch saved: POC_SELECTOR's default decides
});
after(() => rmSync(dataDir, { recursive: true, force: true }));

const tiers = {
  lookup: { tier: 'lookup', model: 'claude-haiku-5-5', effort: 'medium', label: 'Fast' },
  standard: { tier: 'standard', model: 'claude-sonnet-5-5', effort: 'medium', label: 'Balanced' },
  deep: { tier: 'deep', model: 'claude-opus-5-5', effort: 'high', label: 'Deep' },
  fable: { tier: 'fable', model: 'claude-fable-5-2', effort: 'high', label: 'Fable' },
} as const;

function fakeLlm(judge: () => unknown): LlmConfig {
  return {
    client: { messages: { parse: async () => judge() } },
    via: 'test', viaGateway: false, model: 'claude-opus-5-5', effort: 'medium', autoSelect: true,
    selectorModel: 'claude-haiku-5-5', selector: 'llm-then-model', tiers,
  } as unknown as LlmConfig;
}
const fab = { url: 'test', kind: 'builtin', tools: [], serverName: 'test', instructions: '', status: 'connected', error: null, connect: async () => {} } as unknown as FabSource;

/** The model event for a question: the loop is stopped right after it, before any answer call. */
async function modelEvent(llm: LlmConfig, question: string): Promise<Extract<AgentEvent, { type: 'model' }>> {
  const conv = new Conversation(`fallback-${Math.random().toString(36).slice(2, 10)}`);
  conv.turns.push({ user: question, at: new Date().toISOString(), events: [] });
  for await (const ev of runTurn({ llm, mcp: fab }, conv, question)) {
    if (ev.type === 'model') return ev;
  }
  throw new Error('no model event');
}

const rateLimited = () => { throw new Anthropic.RateLimitError(429, undefined, 'rate limit exceeded', new Headers()); };
/** A question the fine-tuned model sizes as Deep (Opus). */
const DEEP_QUESTION = 'PMIC-180 yield has been below target for two weeks. Find the root cause: check defects, the tools the low-yield lots ran on, and any holds.';

test('judge rate-limited: a Fast question is answered on Balanced, not on the judge\'s own model', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const ev = await modelEvent(fakeLlm(rateLimited), 'How many lots are on hold right now?');
  assert.deepEqual([ev.method, ev.tier, ev.model], ['model', 'standard', 'claude-sonnet-5-5']);
  assert.match(ev.reason, /Haiku 5\.5 is unavailable, so one tier up/);
  assert.equal(ev.fellBack, 'the AI judge is rate-limited');
  // The budget is sized for the tier that answers, so it is not blocked.
  assert.equal(ev.sizedFor.tier, 'standard');
  assert.ok(ev.expected <= ev.budget);
});

test('judge rate-limited: a Deep question stays Deep (Opus is not the judge\'s model)', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const ev = await modelEvent(fakeLlm(rateLimited), DEEP_QUESTION);
  assert.deepEqual([ev.method, ev.tier], ['model', 'deep']);
  assert.doesNotMatch(ev.reason, /one tier up/);
});

test('a one-off judge error (not an outage) keeps Fast on Haiku', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const ev = await modelEvent(fakeLlm(() => { throw new Error('unexpected'); }), 'How many lots are on hold right now?');
  assert.deepEqual([ev.method, ev.tier], ['model', 'lookup']);
});

test('judge working: its pick stands, and the fine-tuned model rides along', async () => {
  const judge = () => ({ stop_reason: 'end_turn', parsed_output: { scenario: 'lookup', reasoning: 1, subtasks: 1, output: 1, context: 1, reason: 'One count', level: 'simple' } });
  const ev = await modelEvent(fakeLlm(judge), 'How many lots are on hold right now?');
  assert.deepEqual([ev.method, ev.tier, ev.level, ev.modelPick?.agree], ['llm', 'lookup', 'simple', true]);
});

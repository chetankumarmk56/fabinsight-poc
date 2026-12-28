// The topic check (src/agent/topic.ts): a message that has nothing to do with the fab or with work gets the app's own
// reply, and no model that answers is called. Drives the real agent loop and request handler with the real fine-tuned
// model and a fake judge. Run: npm test

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { Conversation, runTurn, type AgentEvent, type ModelMode, type TurnRecord } from '../src/agent/agent.ts';
import { handleRequest } from '../src/agent/app.ts';
import { predictTuned } from '../src/agent/model-select-tuned.ts';
import { keyPart, offTopicAsk, offTopicReply, topicScore } from '../src/agent/topic.ts';
import type { Selector } from '../src/agent/model-select.ts';
import { systemPrompt } from '../src/agent/prompt.ts';
import type { LlmConfig } from '../src/agent/llm.ts';
import type { FabSource } from '../src/agent/fab-source.ts';

let server: Server;
let base = '';
let dataDir = '';
before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'fabinsight-topic-test-'));
  for (const name of ['APP_PASSWORD', 'VERCEL', 'APP_DATABASE_URL', 'ANTHROPIC_BASE_URL', 'LLM_GATEWAY_URL', 'POC_TOPIC_CHECK']) delete process.env[name];
  Object.assign(process.env, { DATA_DIR: dataDir, POC_SELECTOR: 'model', FAB_SOURCE: 'builtin', ANTHROPIC_API_KEY: 'not-a-key' });
  server = createServer((req, res) => void handleRequest(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await predictTuned('hello'); // loaded first: beside the judge, the app waits only half a second for it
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
const SCORES = { stop_reason: 'end_turn', parsed_output: { scenario: 'lookup', reasoning: 1, subtasks: 1, output: 1, context: 1, reason: 'One fact' } };
const says = (any: 'yes' | 'unsure' | 'no') => () => ({ stop_reason: 'end_turn', parsed_output: { any_part_for_this_chat: any } });
const down = () => { throw new Anthropic.RateLimitError(429, undefined, 'rate limit exceeded', new Headers()); };
const never = () => { throw new Error('must not be called'); };

/** A judge whose scoring call and topic call can be set apart; keeps what the topic call was sent. */
function fakeLlm(selector: Selector, topic: () => unknown = never, scores: () => unknown = () => SCORES) {
  const sent: string[] = [];
  const parse = async (p: { system: string; messages: { content: string }[] }) => {
    if (!p.system.includes('whether a message belongs')) return scores();
    sent.push(p.messages[0]!.content);
    return topic();
  };
  const llm = { client: { messages: { parse } }, via: 'test', viaGateway: false, model: 'claude-opus-5-5', effort: 'medium', autoSelect: true, selectorModel: 'claude-haiku-5-5', selector, tiers };
  return { llm: llm as unknown as LlmConfig, sent };
}
const fab = { url: 'test', kind: 'builtin', tools: [], serverName: 'test', instructions: '', status: 'connected', error: null, connect: async () => {} } as unknown as FabSource;
const turn = (user: string, events: AgentEvent[] = []): TurnRecord => ({ user, at: new Date().toISOString(), events });
const OFF_EVENT: AgentEvent = { type: 'off_topic', by: 'model', final: false, text: '' };
const FINAL_EVENT: AgentEvent = { ...OFF_EVENT, final: true };

/** What a question leads to, stopping before any answering call: "off_topic", "model" or "model_choice". */
async function outcome(llm: LlmConfig, question: string, o: { mode?: ModelMode; budget?: number; picked?: boolean; workRelated?: boolean; before?: TurnRecord[]; events?: AgentEvent[] } = {}) {
  const conv = new Conversation(`topic-${Math.random().toString(36).slice(2, 10)}`);
  conv.turns.push(...(o.before ?? []), turn(question, o.events));
  const out: AgentEvent[] = [];
  for await (const ev of runTurn({ llm, mcp: fab }, conv, question, undefined, o.mode, o.budget, o.picked, o.workRelated)) {
    if (ev.type !== 'status') out.push(ev);
    if (ev.type === 'model') break;
  }
  assert.equal(conv.messages.length, 0, 'nothing reaches the answering model');
  return out;
}
const first = async (...a: Parameters<typeof outcome>) => (await outcome(...a))[0]!.type;

const ALLOWED: Record<string, [string, string[]?][]> = {
  'on topic': [['How many lots are on hold right now?'], ['Why did probe yield dip last week?'], ['what does OEE mean']],
  'lightly related': [['Write a short email to a customer about late lots'], ['excel formula for average yield by week'], ['convert 2.5 bar to psi']],
  greeting: [['hello'], ['thanks!'], ['what can you do?']],
  'follow-up': [['why?', ['Which tools are down right now?']], ['make it shorter', ['Write an email about the late lots']], ['yes', ['Export open holds to Excel']]],
  mixed: [['How many lots are on hold, and who won the football last night?']],
};
const OFF = ['who won the football match last night', 'Plan me a 5 day holiday in Italy with my family', 'write a poem about the moon', 'best recipe for chocolate cake'];
/** The fine-tuned model gives these a 70 to 85% chance of being off topic. */
const NOT_SURE = ['biryani for the team', 'interview questions', 'resume tips'];

test('judge off: the fine-tuned model lets work through and turns away the rest, with no model call', async () => {
  for (const [kind, cases] of Object.entries(ALLOWED)) {
    for (const [q, earlier = []] of cases) assert.notEqual(await first(fakeLlm('model').llm, q, { before: earlier.map((e) => turn(e)) }), 'off_topic', `${kind}: ${q}`);
  }
  for (const q of OFF) {
    const evs = await outcome(fakeLlm('model').llm, q);
    assert.deepEqual(evs.map((e) => e.type), ['off_topic', 'done'], q);
    assert.ok(evs[0]!.type === 'off_topic' && evs[0]!.by === 'model');
    const { score, rejectFrom, text } = evs[0]! as Extract<AgentEvent, { type: 'off_topic' }>;
    assert.ok(score! >= rejectFrom! && score! <= 10 && rejectFrom === 8.5, `${q}: ${score}`);
    assert.ok(!text.includes('\n') && /MES or work/.test(text) && !/fab/i.test(text), 'one statement, no "fab"');
    assert.ok(evs[1]!.type === 'done' && evs[1]!.spent === 0);
  }
});

test('the reply names the subject in the message\'s own words, or says "this"', () => {
  for (const [q, want] of [
    ['tell me a joke', 'joke'], ['book me a biryani', 'biryani'], ["how’s the weather?", 'weather'], ['where can I buy a new phone', 'phone'],
    ['who won the football match last night', 'football match'], ['best recipe for chocolate cake', 'recipe for chocolate cake'], ['Gift for my manager!', 'Gift for my manager'],
    ['resume tips', 'resume tips'], ['good movies', 'movies'], ['who are you', null], ['?', null], ['plan me a 5 day holiday in Italy with my whole family', null], ['x'.repeat(80), null],
  ] as const) assert.equal(keyPart(q), want, q);
  assert.match(offTopicReply('tell me a joke'), /can’t help with “joke”, as it isn’t related to MES or work/);
  assert.match(offTopicReply('who are you'), /can’t help with this, as/);
  assert.match(offTopicAsk('resume tips'), /not sure “resume tips” is related to MES or work/);
});

test('the score out of 10 never reaches the limit before the chance does', () => {
  assert.deepEqual([0.7, 0.8499, 0.85, 0.934, 1].map(topicScore), [7, 8.4, 8.5, 9.3, 10]);
});

test('from 85% the answer is no; from 70 to 85% the app asks whether it is work', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  const said = async (llm: LlmConfig, q: string) => {
    const [ev] = await outcome(llm, q);
    assert.ok(ev!.type === 'off_topic', q);
    assert.equal(/This is work-related/.test(ev.text), !ev.final, 'the reply names the button only when it is there');
    // The score people see agrees with what happened; the judge's "no" has none.
    assert.equal(ev.score != null, ev.by === 'model');
    if (ev.score != null) assert.equal(ev.score >= ev.rejectFrom!, ev.final);
    assert.equal(/^Sorry/.test(ev.text), !!ev.final, 'said only when turned away');
    return ev.final;
  };
  for (const q of OFF) assert.equal(await said(fakeLlm('model').llm, q), true, q);
  for (const q of NOT_SURE) {
    const { chance } = (await predictTuned(q)).offTopic!;
    assert.ok(chance >= 0.7 && chance < 0.85, `${q}: ${chance}`);
    assert.equal(await said(fakeLlm('model').llm, q), false, q);
  }
  // Judge on: it gives no chance, so its "no" is final only when the fine-tuned model is sure too.
  assert.equal(await said(fakeLlm('both', says('no')).llm, OFF[0]!), true);
  assert.equal(await said(fakeLlm('both', says('no')).llm, NOT_SURE[0]!), false);
  assert.equal(await said(fakeLlm('both', says('no')).llm, 'How many lots are on hold right now?'), false);
  assert.equal(await said(fakeLlm('llm', says('no')).llm, OFF[0]!), false); // no fine-tuned model beside it
});

test('very short messages: unrelated ones are turned away, work ones that look like them go through', async () => {
  for (const q of ['good movies', 'movies', 'good books', 'new phone', 'amazon offers']) assert.ok((await predictTuned(q)).offTopic!.chance >= 0.85, q);
  for (const q of ['good film', 'bad film', 'wifi', 'christmas holiday', 'good yield', 'stock level']) assert.ok((await predictTuned(q)).offTopic!.chance < 0.7, q);
});

test('a change of subject after work questions is still turned away', async () => {
  const before = [turn('How many lots are on hold right now?'), turn('and for ETCH?')];
  assert.equal(await first(fakeLlm('model').llm, OFF[0]!, { before }), 'off_topic');
});

test('POC_TOPIC_CHECK=judge: its topic call decides, and only a clear "no" stops the question', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  for (const [topic, want] of [['yes', 'model'], ['unsure', 'model'], ['no', 'off_topic']] as const) {
    assert.equal(await first(fakeLlm('both', says(topic)).llm, OFF[0]!), want, topic);
  }
  const [ev] = await outcome(fakeLlm('llm', says('no')).llm, OFF[0]!);
  assert.ok(ev!.type === 'off_topic' && ev.by === 'llm');
});

test('POC_TOPIC_CHECK=judge: the topic call sees the earlier questions, but not the ones that were turned away', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  const { llm, sent } = fakeLlm('both', says('yes'));
  await outcome(llm, 'why?', { before: [turn('Which tools are down?'), turn('who won the match', [OFF_EVENT])] });
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /- Which tools are down\?/);
  assert.match(sent[0]!, /<message>\nwhy\?\n<\/message>/);
  assert.doesNotMatch(sent[0]!, /who won/);
});

test('a model picked in the menu makes no difference, and the check comes before the budget', async () => {
  for (const mode of ['lookup', 'standard', 'deep', 'fable'] as const) {
    assert.equal(await first(fakeLlm('model').llm, OFF[1]!, { mode }), 'off_topic', mode);
    assert.equal(await first(fakeLlm('both', says('no')).llm, OFF[1]!, { mode, budget: 0.000001 }), 'off_topic', mode);
    assert.equal(await first(fakeLlm('model').llm, 'How many lots are on hold right now?', { mode }), 'model', mode);
  }
});

test('the topic call fails: the fine-tuned model decides instead; if that can\'t run either, the question goes through', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  t.mock.method(console, 'warn', () => {});
  for (const broken of [down, () => ({ stop_reason: 'refusal', parsed_output: null })]) {
    assert.equal(await first(fakeLlm('both', broken).llm, OFF[0]!), 'off_topic');
    assert.equal(await first(fakeLlm('both', broken).llm, 'How many lots are on hold right now?'), 'model');
    assert.equal(await first(fakeLlm('llm', broken).llm, OFF[0]!), 'model'); // the judge alone: no fine-tuned model beside it
  }
  process.env.TUNED_MODEL_DIR = 'models/no-such-model';
  try {
    assert.equal(await first(fakeLlm('both', down).llm, OFF[0]!), 'model');
    assert.equal(await first(fakeLlm('model').llm, OFF[0]!), 'model');
  } finally {
    delete process.env.TUNED_MODEL_DIR;
  }
});

test('the judge is down: the fine-tuned model decides, and for the next minute the topic call is not tried', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  t.mock.method(console, 'warn', () => {});
  const { llm, sent } = fakeLlm('both', down, down);
  assert.equal(await first(llm, OFF[0]!), 'off_topic');
  assert.equal(await first(llm, OFF[1]!), 'off_topic');
  assert.equal(sent.length, 1);
});

test('"Which model?" comes after the check, and the pick is not checked again', async () => {
  const q = 'what is a campaign run and when is it better than mixing recipes';
  const [asked] = await outcome(fakeLlm('model').llm, q);
  assert.equal(asked!.type, 'model_choice');
  const { llm, sent } = fakeLlm('both', says('no'));
  assert.equal(await first(llm, q, { mode: 'standard', picked: true, events: [asked!] }), 'model');
  assert.equal(sent.length, 0);
  assert.equal(await first(llm, OFF[0]!, { mode: 'standard', picked: true, events: [OFF_EVENT, asked!] }), 'model'); // sent on as work first
  // Saying "picked" without having been asked doesn't get around it.
  assert.equal(await first(llm, OFF[0]!, { mode: 'standard', picked: true }), 'off_topic');
});

test('"This is work-related" sends the question on without the check, judge on or off', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  const saysNo = () => fakeLlm('both', says('no'));
  for (const make of [() => fakeLlm('model'), saysNo]) {
    const { llm, sent } = make();
    assert.equal(await first(llm, OFF[1]!, { mode: 'standard', workRelated: true, events: [OFF_EVENT] }), 'model');
    // Pressed under an older reply: the question is asked again at the end of the chat.
    assert.equal(await first(llm, OFF[1]!, { mode: 'standard', workRelated: true, before: [turn(OFF[1]!, [OFF_EVENT]), turn('hello')] }), 'model');
    assert.equal(sent.length, 0);
    // Only for the question that was turned away in this chat, and only with the button.
    assert.equal(await first(llm, OFF[1]!, { mode: 'standard', workRelated: true }), 'off_topic');
    assert.equal(await first(llm, OFF[1]!, { mode: 'standard', workRelated: true, before: [turn(OFF[2]!, [OFF_EVENT])] }), 'off_topic');
    assert.equal(await first(llm, OFF[1]!, { mode: 'standard', before: [turn(OFF[1]!, [OFF_EVENT])] }), 'off_topic');
    // Not when the answer was final: there was no button.
    assert.equal(await first(llm, OFF[1]!, { mode: 'standard', workRelated: true, events: [FINAL_EVENT] }), 'off_topic');
  }
});

test('a question that got through is not checked again on a retry, and counts as an earlier question', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  const sentOn = turn(OFF[1]!, [OFF_EVENT, { type: 'model' } as AgentEvent]);
  assert.equal(await first(fakeLlm('model').llm, OFF[1]!, { mode: 'standard', budget: 1, before: [sentOn] }), 'model');
  const { llm, sent } = fakeLlm('both', says('yes'));
  await outcome(llm, 'why?', { before: [sentOn] });
  assert.match(sent[0]!, /holiday in Italy/);
});

test('judge on, as normal: the fine-tuned model says what is off topic, and Haiku is not asked about it', async () => {
  const { llm, sent } = fakeLlm('both', says('yes'));
  assert.equal(await first(llm, OFF[0]!), 'off_topic');
  assert.equal(await first(llm, 'How many lots are on hold right now?'), 'model');
  const [ev] = await outcome(llm, OFF[1]!);
  assert.ok(ev!.type === 'off_topic' && ev.by === 'model' && ev.final);
  assert.equal(sent.length, 0);
});

test('POC_TOPIC_CHECK=off: nothing is turned away, and no topic call is made', async () => {
  process.env.POC_TOPIC_CHECK = 'off';
  try {
    assert.notEqual(await first(fakeLlm('model').llm, OFF[0]!), 'off_topic');
    const { llm, sent } = fakeLlm('both', says('no'));
    assert.equal(await first(llm, OFF[0]!), 'model');
    assert.equal(sent.length, 0);
  } finally {
    delete process.env.POC_TOPIC_CHECK;
  }
});

test('in the app: the reply is saved with the chat, and the next question is answered as usual', async (t) => {
  t.mock.method(console, 'log', () => {});
  const id = 'topic-test-0001';
  const chat = async (message: string, body: object = {}) => {
    const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: id, message, mode: 'auto', ...body }) });
    assert.equal(res.status, 200);
    await res.text();
    return ((await (await fetch(`${base}/api/conversations/${id}`)).json()) as { turns: TurnRecord[] }).turns.map((x) => x.events.map((e) => e.type));
  };
  assert.deepEqual(await chat(OFF[0]!), [['off_topic', 'done']]);
  // A budget far too small stops it after the model line, before any model call.
  const small = { mode: 'standard', budget: 0.000001 };
  assert.deepEqual((await chat('How many lots are on hold right now?', small))[1], ['model', 'model_over_budget', 'done']);
  // "This is work-related" goes on in the same turn: the question is in the chat once.
  assert.deepEqual((await chat(NOT_SURE[0]!)).slice(2), [['off_topic', 'done']]);
  assert.deepEqual((await chat(NOT_SURE[0]!, { ...small, workRelated: true })).slice(2), [['off_topic', 'model', 'model_over_budget', 'done']]);
  // A final no can't be sent on, even by a page that asks for it.
  assert.deepEqual((await chat(OFF[0]!, { ...small, workRelated: true })).slice(3), [['off_topic', 'done']]);
});

test('the agent\'s own instructions carry the rule too, and stay the same from call to call', () => {
  const p = systemPrompt('fab', 'notes');
  assert.match(p, /clearly has nothing to do with the fab or with work/);
  assert.match(p, /mixes the two, answer only the work part/);
  assert.equal(p, systemPrompt('fab', 'notes'));
});

// "How's the weather?" used to slip through: one word carries the subject, and the rest reads like small talk or work.
test('the fine-tuned model tells short private questions from work ones asked the same way', async () => {
  const blocks = async (q: string) => (await predictTuned(q)).offTopic!.blocks;
  for (const q of ["how's the weather?", 'what is the weather today', 'will it rain tomorrow?', 'who won the match yesterday', 'tell me a joke', 'layer cut or step cut for round face', 'are you single', 'what is a noun', 'my tap is leaking at home']) assert.equal(await blocks(q), true, q);
  for (const q of ["how's the yield?", "how's it going?", 'is it hot in bay 3', "who's on shift", 'thanks!', 'good night', 'go on', 'my boss is rude', 'my kid has fever, can I work from home tomorrow', 'why?', 'Status of lot L26055 and what is the weather in Pune?']) assert.equal(await blocks(q), false, q);
});

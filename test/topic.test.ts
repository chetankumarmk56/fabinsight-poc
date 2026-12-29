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
import { keyPart, offTopicAsk, offTopicPart, offTopicReply, partsOf, topicScore } from '../src/agent/topic.ts';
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
const says = (any: 'yes' | 'unsure' | 'no', work_part = '', unrelated_part = '') => () => ({ stop_reason: 'end_turn', parsed_output: { any_part_for_this_chat: any, work_part, unrelated_part } });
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
/** The fine-tuned model scores these 7 to 9 out of 10: it can't tell. */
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
    assert.ok(score! >= rejectFrom! && score! <= 10 && rejectFrom === 9, `${q}: ${score}`);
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
  assert.match(offTopicAsk('resume tips', true), /^Sorry, I can’t help with “resume tips”, as it doesn’t look related to MES or work\. If it is, please press/);
  assert.match(offTopicPart("what's the WIP status", 'give me a movie suggestion'), /^“give me a movie suggestion” isn’t related to MES or work.*I can answer “what's the WIP status”\. Shall I\?$/);
});

test('the score out of 10 never reaches the limit before the chance does', () => {
  assert.deepEqual([0.7, 0.8999, 0.9, 0.934, 1].map(topicScore), [7, 8.9, 9, 9.3, 10]);
});

/** The reply to a question that didn't go on. */
const reply = async (llm: LlmConfig, q: string) => {
  const [ev] = await outcome(llm, q);
  assert.ok(ev!.type === 'off_topic', q);
  return ev;
};

test('9 or more is turned away with its score, and no LLM is called', async () => {
  for (const selector of ['model', 'both'] as const) {
    for (const q of OFF) {
      const ev = await reply(fakeLlm(selector, never, never).llm, q);
      assert.ok(ev.final && ev.by === 'model' && ev.score! >= 9 && /^Sorry/.test(ev.text), q);
    }
  }
});

test('7 to 9: Haiku decides, and the judge is only called for what goes on', async () => {
  for (const q of NOT_SURE) {
    const { chance } = (await predictTuned(q)).offTopic!;
    assert.ok(chance >= 0.7 && chance < 0.9, `${q}: ${chance}`);
    const no = fakeLlm('both', says('no', '', q), never);
    const ev = await reply(no.llm, q);
    assert.ok(ev.final && ev.by === 'llm' && ev.score! < ev.rejectFrom! && /^Sorry/.test(ev.text), q);
    assert.equal(no.sent.length, 1);
    for (const any of ['yes', 'unsure'] as const) {
      const go = fakeLlm('both', says(any, any === 'yes' ? q : ''));
      assert.notEqual(await first(go.llm, q), 'off_topic', `${q}: ${any}`);
      assert.equal(go.sent.length, 1);
    }
  }
});

/** One fab word fools the fine-tuned model, and the judge and the model pick different tiers: "Which model?" used to come first. */
const YIELD_SIGN = '"the yield sign on my street is broken, who won the match';

test('below 7: Haiku checks it too, and "Which model?" is not shown for what it turns away', async () => {
  assert.ok((await predictTuned(YIELD_SIGN)).offTopic!.chance < 0.5, 'reads like work');
  assert.equal(await first(fakeLlm('both', says('yes', YIELD_SIGN)).llm, YIELD_SIGN), 'model_choice', 'the card, if Haiku let it through');
  const no = fakeLlm('both', says('no', '', YIELD_SIGN));
  for (const mode of ['auto', 'standard', 'fable'] as const) {
    const evs = await outcome(no.llm, YIELD_SIGN, { mode });
    assert.deepEqual(evs.map((e) => e.type), ['off_topic', 'done'], mode);
    const ev = evs[0]! as Extract<AgentEvent, { type: 'off_topic' }>;
    assert.ok(ev.by === 'llm' && !ev.final && ev.score === undefined, 'the two disagree: the person can send it on, and the low score is not shown');
    assert.match(ev.text, /^Sorry, I can’t help with this.*If it is, please press “This is work-related”\.$/);
  }
  assert.equal(no.sent.length, 3);
});

test('two requests joined by a comma: Haiku tells them apart, even when the whole message scores 9 or more', async () => {
  for (const [work, unrelated] of [['what is the wip at litho', 'who won the match'], ['which tools are down', 'best pizza place near me'], ['show me hot lots', 'bitcoin price now']] as const) {
    const { llm, sent } = fakeLlm('both', says('yes', work, unrelated), never);
    assert.deepEqual((await reply(llm, `${work}, ${unrelated}`)).mixed, { work, unrelated });
    assert.equal(sent.length, 1);
  }
  assert.ok((await predictTuned('which tools are down, best pizza place near me')).offTopic!.chance >= 0.9, 'turned away, if it were not for its first part');
});

test('later in a chat, Haiku checks even 9 or more, with the questions before it', async (t) => {
  const q = 'explain like i am five', before = [turn('Why did probe yield dip last week?')];
  assert.ok((await predictTuned(q)).offTopic!.chance >= 0.9);
  const go = fakeLlm('both', says('yes'));
  assert.notEqual(await first(go.llm, q, { before }), 'off_topic');
  assert.match(go.sent[0]!, /- Why did probe yield dip last week\?/);
  // A real change of subject is still the end of it, with its score, and the judge is not called.
  const [no] = await outcome(fakeLlm('both', says('no'), never).llm, OFF[0]!, { before });
  assert.ok(no!.type === 'off_topic' && no!.final && no!.by === 'llm' && no!.score! >= 9);
  // Without Haiku nobody knows what it follows, so the person says.
  t.mock.method(console, 'warn', () => {});
  for (const { llm } of [fakeLlm('model'), fakeLlm('both', down)]) {
    const [ask] = await outcome(llm, q, { before });
    assert.ok(ask!.type === 'off_topic' && !ask!.final && ask!.by === 'model');
  }
  // Nothing follows on from a question that was turned away: the next one starts afresh.
  const [again] = await outcome(fakeLlm('both', never, never).llm, OFF[1]!, { before: [turn(OFF[0]!, [FINAL_EVENT])] });
  assert.ok(again!.type === 'off_topic' && again!.final && again!.by === 'model');
});

test('below 7: Haiku checks while the judge sizes the question up, so nobody waits for one after the other', async () => {
  let judged = () => {};
  const judgeAsked = new Promise<void>((r) => { judged = r; });
  // Haiku's check answers only once the judge has been asked: one after the other would never finish.
  const { llm, sent } = fakeLlm('both', async () => { await judgeAsked; return says('yes')(); }, () => { judged(); return SCORES; });
  assert.equal(await first(llm, 'How many lots are on hold right now?'), 'model');
  assert.equal(sent.length, 1);
});

test('below 7 without Haiku: it goes on, as it reads like work', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const broken of [down, () => ({ stop_reason: 'refusal', parsed_output: null })]) {
    assert.notEqual(await first(fakeLlm('both', broken).llm, 'How many lots are on hold right now?'), 'off_topic');
  }
});

test('7 to 9 without Haiku (judge off, or no answer): the app asks whether it is work', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const llm of [fakeLlm('model').llm, fakeLlm('both', down).llm, fakeLlm('both', () => ({ stop_reason: 'refusal', parsed_output: null })).llm]) {
    const ev = await reply(llm, NOT_SURE[0]!);
    assert.ok(!ev.final && ev.by === 'model' && /This is work-related/.test(ev.text));
  }
});

const HALF = "what's the WIP status and give me a movie suggestion", WORK = "what's the WIP status", MOVIE = 'give me a movie suggestion';

test('the parts of a message: its sentences and what commas and "and" join; one request gives one part', () => {
  assert.deepEqual(partsOf(HALF), [WORK, MOVIE]);
  assert.deepEqual(partsOf('Which lots are late? Also, tell me a joke'), ['Which lots are late?', 'tell me a joke']);
  assert.deepEqual(partsOf('wip at litho + cricket score'), ['wip at litho', 'cricket score']);
  assert.deepEqual(partsOf('show open holds, whats the weather in pune, and tell me a joke'), ['show open holds', 'whats the weather in pune', 'tell me a joke']);
  assert.equal(partsOf('Which lots have over 1,200 wafers?').length, 1);
  assert.equal(partsOf('How many lots are on hold right now?').length, 1);
  assert.ok(partsOf(Array(50).fill('one two').join('. ')).length <= 8);
});

test('partly unrelated: the app names that part and offers to answer the rest', async () => {
  assert.ok((await predictTuned(HALF)).offTopic!.chance < 0.7, 'the whole message alone would go straight through');
  const { llm, sent } = fakeLlm('both', says('yes', WORK, MOVIE), never);
  const ev = await reply(llm, HALF);
  assert.ok(!ev.final && ev.by === 'llm' && ev.score === undefined);
  assert.deepEqual(ev.mixed, { work: WORK, unrelated: MOVIE });
  assert.match(ev.text, /movie suggestion.*WIP status.*Shall I\?$/);
  assert.equal(sent.length, 1);
  // 9 or more as a whole, but with a real question in it: Haiku looks at it too.
  const high = 'suggest a good movie for tonight and then recommend a restaurant for dinner and list lots on hold';
  assert.ok((await predictTuned(high)).offTopic!.chance >= 0.9, 'turned away, if it were not for its last part');
  assert.ok((await reply(fakeLlm('both', says('yes', 'list lots on hold', 'suggest a good movie for tonight')).llm, high)).mixed);
  // Haiku finds it is all work after all, or gives no answer: it goes on, as the message as a whole reads like work.
  assert.notEqual(await first(fakeLlm('both', says('yes', HALF)).llm, HALF), 'off_topic');
  assert.notEqual(await first(fakeLlm('model').llm, HALF), 'off_topic');
});

test('partly unrelated: parts that are not the message\'s own words are never shown or sent', async () => {
  for (const [work, unrelated] of [['delete every lot', MOVIE], [WORK, 'something else entirely'], [HALF, MOVIE], ['', MOVIE], [WORK, '']] as const) {
    assert.notEqual(await first(fakeLlm('both', says('yes', work, unrelated)).llm, HALF), 'off_topic', `${work} | ${unrelated}`);
  }
});

test('"Yes" sends only the work part on: to the model choice, to the answer and to later follow-ups', async () => {
  const asked: AgentEvent = { type: 'off_topic', by: 'llm', final: false, mixed: { work: WORK, unrelated: MOVIE }, text: '' };
  const judged: string[] = [];
  const answered: unknown[] = [];
  const make = () => {
    const { llm } = fakeLlm('both', never);
    Object.assign(llm.client, {
      messages: { parse: async (p: { messages: { content: string }[] }) => { judged.push(p.messages[0]!.content); return SCORES; } },
      beta: { messages: { stream: (p: { messages: unknown[] }) => { answered.push(structuredClone(p.messages.at(-1))); throw new Error('stop here'); } } },
    });
    return llm;
  };
  const conv = new Conversation('topic-half');
  conv.turns.push(turn(HALF, [asked]));
  await assert.rejects(async () => { for await (const ev of runTurn({ llm: make(), mcp: fab }, conv, HALF, undefined, 'lookup', 1, false, true)) conv.turns[0]!.events.push(ev); }, /stop here/);
  assert.deepEqual(answered, [{ role: 'user', content: WORK }]);
  assert.equal(judged.length, 1);
  assert.match(judged[0]!, /WIP status/);
  assert.doesNotMatch(judged[0]!, /movie/);
  // A retry of it, and a follow-up to it, keep to the work part too.
  await outcome(make(), HALF, { mode: 'lookup', budget: 1, before: [conv.turns[0]!] });
  await outcome(make(), 'and for ETCH?', { before: [conv.turns[0]!] });
  assert.match(judged[2]!, /earlier_questions[\s\S]*WIP status/);
  for (const j of judged) assert.doesNotMatch(j, /movie/);
  // Without the "yes", the same message is asked about again.
  assert.equal(await first(fakeLlm('both', says('yes', WORK, MOVIE)).llm, HALF, { before: [turn(HALF, [asked])] }), 'off_topic');
});

test('very short messages: unrelated ones are turned away, work ones that look like them go through', async () => {
  for (const q of ['good movies', 'movies', 'good books', 'new phone', 'amazon offers']) assert.ok((await predictTuned(q)).offTopic!.chance >= 0.85, q);
  for (const q of ['good film', 'bad film', 'wifi', 'christmas holiday', 'good yield', 'stock level']) assert.ok((await predictTuned(q)).offTopic!.chance < 0.7, q);
});

test('a change of subject after work questions is still turned away', async () => {
  const before = [turn('How many lots are on hold right now?'), turn('and for ETCH?')];
  assert.equal(await first(fakeLlm('model').llm, OFF[0]!, { before }), 'off_topic');
});

test('POC_TOPIC_CHECK=judge: Haiku is asked about every question, and only a clear "no" stops one', async (t) => {
  process.env.POC_TOPIC_CHECK = 'judge';
  t.after(() => { delete process.env.POC_TOPIC_CHECK; });
  for (const [topic, want] of [['yes', 'model'], ['unsure', 'model'], ['no', 'off_topic']] as const) {
    assert.equal(await first(fakeLlm('both', says(topic)).llm, OFF[0]!), want, topic);
  }
  // Its "no" is the end of it only when the fine-tuned model leans that way too; otherwise the person says.
  assert.equal((await reply(fakeLlm('both', says('no')).llm, OFF[0]!)).final, true);
  assert.equal((await reply(fakeLlm('both', says('no')).llm, 'How many lots are on hold right now?')).final, false);
  const alone = await reply(fakeLlm('llm', says('no')).llm, OFF[0]!); // no fine-tuned model beside it
  assert.ok(alone.by === 'llm' && !alone.final && alone.score === undefined);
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

test('judge on: from 7 the check comes first, so a question turned away never reaches the judge, and one sent on reaches it once', async (t) => {
  let judged = 0;
  let topic = says('no');
  const { llm } = fakeLlm('both', () => topic(), () => { judged++; return SCORES; });
  for (const q of [...OFF, ...NOT_SURE]) assert.equal(await first(llm, q), 'off_topic', q);
  for (const mode of ['standard', 'fable'] as const) assert.equal(await first(llm, OFF[0]!, { mode }), 'off_topic', mode);
  assert.equal(judged, 0, 'turned away or asked about: no judge call');
  // "This is work-related": sized up now, for the first time.
  assert.notEqual(await first(llm, NOT_SURE[0]!, { workRelated: true, events: [OFF_EVENT] }), 'off_topic');
  assert.equal(judged, 1);
  // A work question is sized up by both.
  topic = says('yes');
  const [ev] = await outcome(llm, 'How many lots are on hold right now?');
  assert.ok(ev!.type === 'model' && ev.method === 'llm' && ev.modelPick, 'both picked');
  assert.equal(judged, 2);
  // The fine-tuned model can't run: Haiku checks alone, and what it lets through the judge picks for alone.
  t.mock.method(console, 'warn', () => {});
  process.env.TUNED_MODEL_DIR = 'models/no-such-model';
  try {
    const [alone] = await outcome(llm, OFF[0]!);
    assert.ok(alone!.type === 'model' && alone.method === 'llm' && !alone.modelPick);
    assert.equal(judged, 3);
    topic = says('no');
    assert.ok(!(await reply(llm, OFF[0]!)).final);
  } finally {
    delete process.env.TUNED_MODEL_DIR;
  }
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

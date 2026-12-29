// The agent loop (Messages API, streamed). Each turn: send the conversation with
// the MCP server's tools + three artifact tools; run whatever tools Claude asks
// for (in parallel), feed the results back, and repeat until Claude answers.

import Anthropic from '@anthropic-ai/sdk';
import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type { FabSource } from './fab-source.ts';
import { modelName, supportsServerFallback, type Effort, type LlmConfig, type ModelChoice, type Tier } from './llm.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { assessQuestion, byModel, judgeIsResting, MODEL_WAIT_MS, restIfOut, type Assessment } from './model-select.ts';
import { askTopic, FINAL_FROM, offTopicAsk, offTopicPart, offTopicReply, topicByJudge, topicCheckOn, topicScore } from './topic.ts';
import {
  ASK_WHEN_AGREED_FROM, AUTO_TIERS, budgetFromCost, callCost, closeCall, costOn, estimateTokens, nextCallEstimate, retryBudget, SCENARIOS, tierFor, usd, weightedScore, workloadFor,
  type AutoTier, type Dimensions, type Scenario, type Workload,
} from './budget.ts';
import { systemPrompt } from './prompt.ts';
import { DashboardSpec, ExcelSpec, PresentationSpec, toolInputSchema } from '../artifacts/spec.ts';
import { createArtifact, parseSpec, type ArtifactKind, type ArtifactMeta } from '../artifacts/store.ts';

type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolParam = Anthropic.Beta.BetaTool;
type ToolUseBlock = Anthropic.Beta.BetaToolUseBlock;
type ToolResultParam = Anthropic.Beta.BetaToolResultBlockParam;

/** How the user asked for the model to be chosen: automatically, or a fixed tier. */
export type ModelMode = 'auto' | Tier;

/** What the fine-tuned model, running alongside the judge, would have picked, and whether that is the judge's tier. */
export interface BackupPick { tier: Tier; label: string; score: number; scenario: Scenario; agree: boolean }

export type AgentEvent =
  | {
      type: 'model'; tier: Tier | 'default'; label: string; model: string; effort: Effort; reason: string; auto: boolean; ms: number;
      dims: Dimensions; score: number; scenario: Scenario; scenarioLabel: string; budget: number; budgetSet: boolean; contextTokens: number;
      /** What the answer should cost on the chosen model; the tier the prompt itself calls for. */
      expected: number; sizedFor: { tier: Tier; label: string; model: string };
      /** Whose scores the budget comes from: the judge model's or the fine-tuned model's. Older saved chats may say
       *  "rules" (the word rules, retired on 10 December 2026) or nothing. */
      method?: 'llm' | 'model';
      /** The judge failed, so the fine-tuned model scored it: why the judge failed. */
      fellBack?: string;
      /** When the judge and the fine-tuned model both answered: what the model picked. They agree, or the person was asked
       *  (in chats from before 24 December 2026, the judge's pick stood either way). */
      modelPick?: BackupPick;
      /** The AI judge is switched off (POC_SELECTOR=model), so the fine-tuned model decided by design. */
      judgeOff?: boolean;
    }
  | {
      /** The chosen model would cost more than the prompt's budget: nothing was sent. */
      type: 'model_over_budget'; budget: number; expected: number; tier: Tier | 'default'; label: string; model: string;
      scenarioLabel: string; score: number; suggest: { tier: Tier; label: string; model: string; expected: number };
    }
  | {
      /**
       * The judge and the fine-tuned model picked different tiers, or the fine-tuned model can't tell two apart (alone, or
       * when both picked the same one): nothing was sent, and the person picks one in the chat. `by`: whose pick an option
       * is, when the two differ.
       */
      type: 'model_choice'; score: number; scenarioLabel: string;
      options: { tier: AutoTier; label: string; model: string; expected: number; suggested: boolean; by?: 'llm' | 'model' }[];
    }
  | {
      /**
       * Not about the fab or work, or not all of it: nothing was sent, and this is the app's own reply. `by`: who said so,
       * the fine-tuned model by itself or Haiku. `final`: that is the end of it, so "This is work-related" isn't offered
       * (chats saved before this have no `final`). `score`: how off topic the fine-tuned model finds it, out of 10; from
       * `rejectFrom` it is turned away at once. No score when only Haiku finds it off topic. `mixed`: only some of it is
       * unrelated. The person is asked whether to answer the rest, and `work` is then the question.
       */
      type: 'off_topic'; by: 'llm' | 'model'; final?: boolean; score?: number; rejectFrom?: number; text: string;
      mixed?: { work: string; unrelated: string };
    }
  | { type: 'text'; delta: string }
  | { type: 'status'; text: string }
  | { type: 'tool_start'; id: string; name: string; input: unknown; kind: 'mcp' | 'artifact' }
  | { type: 'tool_end'; id: string; name: string; ok: boolean; summary: string; ms: number }
  | { type: 'artifact'; artifact: ArtifactMeta & { url: string } }
  | { type: 'error'; message: string }
  | {
      /** The answer needed more than its budget: no further call was made and no partial answer is given. */
      type: 'budget_exceeded'; budget: number; spent: number; next: number; steps: number;
      tier: Tier | 'default'; label: string; model: string; retryBudget: number; suggestDeep: boolean;
    }
  | { type: 'done'; steps: number; usage: Usage; spent?: number; budget?: number };

export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }

/** What the page showed for one question: the question and every event of its answer. */
export interface TurnRecord { user: string; at: string; events: AgentEvent[] }

/** Whether a turn stopped to ask which model to use, and no answer has started since. */
export const awaitingPick = (turn: TurnRecord) =>
  turn.events.some((e) => e.type === 'model_choice') && !turn.events.some((e) => e.type === 'model');

/** Whether a turn got past the topic check: a model was named, or the app asked which one to use. */
const letThrough = (turn: TurnRecord) => turn.events.some((e) => e.type === 'model' || e.type === 'model_choice');

/** Whether a turn was turned away as off topic, and not sent on since with "This is work-related". */
export const turnedAway = (turn: TurnRecord) => turn.events.some((e) => e.type === 'off_topic') && !letThrough(turn);

/** Whether a turn that was turned away can still be sent on: with "This is work-related", or "Yes" to answering its work part. */
export const canSendOn = (turn: TurnRecord) => turnedAway(turn) && !turn.events.some((e) => e.type === 'off_topic' && e.final);

/** What is sent on for a question that was only partly about work, once the person said yes: the work part. Otherwise null. */
function workPart(turns: TurnRecord[], question: string, saidYes: boolean): string | null {
  for (const t of turns) {
    if (t.user !== question) continue;
    const mixed = t.events.findLast((e) => e.type === 'off_topic')?.mixed;
    if (mixed && (saidYes || letThrough(t))) return mixed.work;
  }
  return null;
}

/** The last questions before this one, which help with follow-ups. Not the ones turned away: nothing follows on from them. */
const earlierQuestions = (conv: Conversation) =>
  conv.turns.slice(0, -1).filter((t) => !turnedAway(t)).slice(-3).map((t) => workPart(conv.turns, t.user, false) ?? t.user);

export class Conversation {
  readonly id: string;
  title = '';
  createdAt: string;
  updatedAt: string;
  /** What the model sees (thinking blocks included, kept unchanged). */
  messages: MessageParam[] = [];
  /** What the page shows, so a reload can redraw the chat exactly. */
  turns: TurnRecord[] = [];
  /** Size of the chat as the model last saw it (tokens), and which model / when, for cache-aware budgets. */
  contextTokens?: number;
  lastModel?: string;
  lastCallAt?: number;
  busy = false;
  abort: AbortController | null = null;

  constructor(id: string) {
    this.id = id;
    this.createdAt = this.updatedAt = new Date().toISOString();
  }
}

export interface AgentDeps { llm: LlmConfig; mcp: FabSource }

const MAX_STEPS = 24;
const MAX_RESULT_CHARS = 12_000;

const ARTIFACT_TOOLS: Record<string, { kind: ArtifactKind; description: string; schema: Parameters<typeof toolInputSchema>[0]; status: string }> = {
  create_dashboard: {
    kind: 'dashboard',
    status: 'Building the dashboard…',
    schema: DashboardSpec,
    description:
      'Build an interactive HTML dashboard (KPI cards, charts, tables, insights). Bind each element to an MCP tool call so the server reads the numbers ' +
      'from the database itself; the dashboard can be refreshed later. Returns the artifact id and link.',
  },
  create_presentation: {
    kind: 'presentation',
    status: 'Building the presentation…',
    schema: PresentationSpec,
    description:
      'Build a PowerPoint deck (.pptx) with native, editable charts and tables. Each slide can have a title, bullets, up to 4 KPIs, one chart and/or one table, ' +
      'and speaker notes. Bind data to MCP tool calls. A title slide and a sources slide are added automatically.',
  },
  export_excel: {
    kind: 'excel',
    status: 'Writing the Excel workbook…',
    schema: ExcelSpec,
    description: 'Export one or more MCP query results to an Excel workbook (.xlsx), one sheet per query, with all rows (not capped like chat results).',
  },
};

function buildTools(mcpTools: McpTool[]): ToolParam[] {
  const fromMcp: ToolParam[] = mcpTools.map((t) => ({
    name: t.name,
    description: t.description ?? t.title ?? t.name,
    input_schema: t.inputSchema as ToolParam['input_schema'],
    eager_input_streaming: true,
  }));
  const local: ToolParam[] = Object.entries(ARTIFACT_TOOLS).map(([name, t]) => ({
    name,
    description: t.description,
    input_schema: toolInputSchema(t.schema) as ToolParam['input_schema'],
    eager_input_streaming: true,
  }));
  return [...fromMcp, ...local];
}

/** Keeps a big MCP result from flooding the context: trims rows, says so. */
function compactForModel(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  try {
    const j = JSON.parse(text) as { rows?: unknown[]; rowCount?: number };
    if (Array.isArray(j.rows)) {
      let n = j.rows.length;
      let out = text;
      while (n > 5 && out.length > MAX_RESULT_CHARS) {
        n = Math.floor(n * 0.7);
        out = JSON.stringify({ ...j, rows: j.rows.slice(0, n), rows_shown: n, note: `Showing ${n} of ${j.rowCount ?? j.rows.length} rows to save space. Filter the query, or bind it in an artifact to use every row.` });
      }
      if (out.length <= MAX_RESULT_CHARS * 1.5) return out;
    }
  } catch {
    /* not JSON */
  }
  return `${text.slice(0, MAX_RESULT_CHARS)}\n…[truncated]`;
}

function summarize(text: string): string {
  try {
    const j = JSON.parse(text) as { rowCount?: number; capped?: boolean };
    if (typeof j.rowCount === 'number') return `${j.rowCount} row${j.rowCount === 1 ? '' : 's'}${j.capped ? ' (capped)' : ''}`;
  } catch {
    /* not JSON */
  }
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

/** The agent's fixed prompt (instructions + tool definitions), in tokens; learned from real calls. */
let basePromptTokens = 9_100;
const CACHE_TTL_MS = 4.5 * 60_000; // Anthropic's default cache lasts 5 minutes; a little margin

interface AnswerPlan {
  /** Who scored the question; none when the judge failed and middling scores stood in. */
  choice: ModelChoice; reason: string; auto: boolean; ms: number; method?: 'llm' | 'model'; fellBack?: string;
  modelPick?: BackupPick;
  judgeOff: boolean;
  dims: Dimensions; score: number; scenario: Scenario; work: Workload;
  budget: number; budgetSet: boolean; warm: boolean;
  /** The tier the prompt calls for, what the work costs there, and what it would cost on the chosen model. */
  sized: ModelChoice & { tier: Tier }; sizedCost: number; expected: number; fits: boolean;
  /** The model the budget was priced on: the prompt's tier, or the person's pick (Fable, or the answer to "which model?"). */
  budgetOn: ModelChoice & { tier: Tier };
  /** Two tiers to choose between (the judge and the model differ, or it is too close to call): what to offer the person, cheapest first. */
  offer?: Extract<AgentEvent, { type: 'model_choice' }>['options'];
}

/**
 * Is the question for this app at all (topic.ts)? The reply to give instead of an answer, or null when it goes on. The
 * fine-tuned model comes first and turns away what is clearly unrelated; Haiku checks everything else. `planAhead` is
 * called when the question reads like work: sizing it up can start then, beside Haiku's check.
 */
async function turnAway(
  llm: LlmConfig, conv: Conversation, question: string, earlier: string[], byItself: Promise<Assessment> | undefined, planAhead: () => void,
): Promise<Extract<AgentEvent, { type: 'off_topic' }> | null> {
  const tuned = (await Promise.race([byItself, sleep(MODEL_WAIT_MS, undefined, { ref: false })]))?.offTopic;
  const always = llm.selector === 'llm' || (llm.selector === 'both' && topicByJudge());
  const score = tuned && { score: topicScore(tuned.chance), rejectFrom: topicScore(FINAL_FROM) };
  // Not for a follow-up: the fine-tuned model scores it by itself, and "explain like I am five" alone reads unrelated.
  const sure = !!tuned && tuned.chance >= FINAL_FROM && !tuned.mixed && !earlier.length;
  if (!always && sure) {
    return { type: 'off_topic', by: 'model', final: true, ...score, text: offTopicReply(question) };
  }
  if (!tuned?.blocks && !tuned?.mixed) planAhead();
  const topic = llm.selector === 'model' || judgeIsResting(llm) ? null : await askTopic(llm, question, earlier, conv.id, (err) => restIfOut(llm, err));
  if (topic?.is === 'mixed') {
    const { work, unrelated } = topic;
    return { type: 'off_topic', by: 'llm', final: false, mixed: { work, unrelated }, text: offTopicPart(work, unrelated) };
  }
  if (topic ? topic.is !== 'unrelated' : !tuned?.blocks) return null;
  // Haiku's "no" is the end of it when the fine-tuned model leans that way too. Otherwise, or without Haiku, the person
  // says. A score that reads like work is not shown: it says the opposite of the reply.
  const final = topic ? !!tuned?.blocks : sure;
  return {
    type: 'off_topic', by: topic ? 'llm' : 'model', final, ...(tuned?.blocks ? score : {}),
    text: final ? offTopicReply(question) : offTopicAsk(question, !!topic),
  };
}

/**
 * Sizes up the question and sets its budget from the PROMPT ONLY:
 * the five scores and the scenario give the work (model calls, tokens), the chat's
 * real size adds context, and the budget is what that work costs on the tier the
 * prompt calls for, times the safety margin. The model picked in the menu never
 * changes the budget; it is then checked against it (`fits`). The one exception
 * is Fable: it costs about twice Opus, so against a budget sized for the prompt's
 * tier it would nearly always be blocked. Picking it is choosing to pay for it,
 * so its budget is priced on Fable itself. The same goes for a model picked because
 * the app asked (`picked`).
 */
async function planAnswer(
  llm: LlmConfig, conv: Conversation, userText: string, earlier: string[], mode: ModelMode, budgetOverride?: number, picked = false, byItself?: Promise<Assessment>,
): Promise<AnswerPlan> {
  const a = await assessQuestion(llm, userText, earlier, conv.id, llm.selector, byItself);
  const score = weightedScore(a.dims);
  // The judge is down and the fine-tuned model decided. The judge's model (Haiku 5.5) is also Fast's, so it is
  // probably down too: answer on the next tier up whose model is a different one.
  const avoid = a.fellBack && a.judgeDown ? llm.selectorModel : null;
  const scoredTier = tierFor(score, a.scenario);
  const sizedTier = avoid && llm.tiers[scoredTier].model === avoid
    ? (['lookup', 'standard', 'deep'] as const).slice(['lookup', 'standard', 'deep'].indexOf(scoredTier)).find((t) => llm.tiers[t].model !== avoid) ?? scoredTier
    : scoredTier;
  const steppedUp = sizedTier !== scoredTier;
  const sized = llm.tiers[sizedTier] as ModelChoice & { tier: Tier };
  const contextTokens = (conv.contextTokens ?? basePromptTokens) + estimateTokens(userText);
  const work = workloadFor(a.dims, a.scenario, contextTokens);
  const isWarm = (model: string) => conv.lastModel === model && Date.now() - (conv.lastCallAt ?? 0) < CACHE_TTL_MS;

  const fallbackChoice: ModelChoice = { tier: 'default', model: llm.model, effort: llm.effort, label: 'Default' };
  let choice: ModelChoice;
  let reason: string;
  let auto = false;
  if (mode !== 'auto') { choice = llm.tiers[mode]; reason = picked ? 'your pick, as Auto was not sure' : 'as you chose'; }
  else if (!llm.autoSelect) { choice = fallbackChoice; reason = 'automatic selection is off'; }
  else if (a.failed) { choice = fallbackChoice; reason = a.failed; auto = true; }
  else { choice = sized; reason = steppedUp ? `${a.reason}; ${modelName(avoid!)} is unavailable, so one tier up` : a.reason; auto = true; }

  const sizedCost = costOn(sized.model, sized.effort, work, isWarm(sized.model));
  const expected = costOn(choice.model, choice.effort, work, isWarm(choice.model));
  const budgetSet = budgetOverride !== undefined;
  const ownPick = mode === 'fable' || (picked && mode !== 'auto');
  // If scoring failed, size the budget for the chosen model: our own failure must never block a question.
  const budget = budgetSet ? budgetOverride : a.failed || ownPick ? budgetFromCost(expected) : budgetFromCost(sizedCost);
  // The judge and the fine-tuned model both answered: what the model picked, to compare with the judge's tier.
  const modelScore = a.model ? weightedScore(a.model.dims) : 0;
  const modelTier = a.model ? tierFor(modelScore, a.model.scenario) : 'lookup';
  const modelPick = a.model
    ? { tier: modelTier, label: llm.tiers[modelTier].label, score: modelScore, scenario: a.model.scenario, agree: modelTier === sizedTier }
    : undefined;
  // The two picked different tiers: ask which one to use. They picked the same one, but the fine-tuned model gives another
  // a fair chance: ask too. The fine-tuned model deciding alone asks when it is too close to call, but not when one of the
  // two is the model that is down. Never on a retry with a budget the person already set.
  const clash = modelPick && !modelPick.agree;
  const between = mode !== 'auto' || !auto || a.failed || budgetSet ? null
    : clash ? AUTO_TIERS.filter((t) => t === scoredTier || t === modelTier)
      : a.model?.tierChances ? closeCall(scoredTier as AutoTier, a.model.tierChances, ASK_WHEN_AGREED_FROM)
        : a.tierChances ? closeCall(scoredTier as AutoTier, a.tierChances) : null;
  const offer = between && between.every((t) => llm.tiers[t].model !== avoid)
    ? between.map((t) => {
        const o = llm.tiers[t];
        return { tier: t, label: o.label, model: o.model, expected: costOn(o.model, o.effort, work, isWarm(o.model)), suggested: t === scoredTier, ...(clash ? { by: t === scoredTier ? 'llm' as const : 'model' as const } : {}) };
      })
    : undefined;
  return {
    offer, modelPick, judgeOff: llm.selector === 'model',
    choice, reason, auto, ms: a.ms, method: a.failed ? undefined : a.method, fellBack: a.fellBack, dims: a.dims, score, scenario: a.scenario, work, budget, budgetSet,
    warm: isWarm(choice.model), sized, sizedCost, expected, fits: expected <= budget,
    budgetOn: ownPick ? (choice as ModelChoice & { tier: Tier }) : sized,
  };
}

export async function* runTurn(
  deps: AgentDeps, conv: Conversation, userText: string, signal?: AbortSignal, mode: ModelMode = 'auto', budgetOverride?: number, picked = false,
  workRelated = false,
): AsyncGenerator<AgentEvent> {
  const { llm, mcp } = deps;
  try {
    await mcp.connect();
  } catch (err) {
    yield { type: 'error', message: (err as Error).message };
    return;
  }
  const tools = buildTools(mcp.tools);
  const system = systemPrompt(mcp.serverName, mcp.instructions);
  const callRows = (name: string, args: Record<string, unknown>) => mcp.callRows(name, args);
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  // One model for the whole answer: switching mid-answer would drop its earlier
  // reasoning (thinking blocks belong to the model that wrote them) and restart the cache.
  yield { type: 'status', text: 'Sizing up the question…' };
  const asked = userText;
  userText = workPart(conv.turns, asked, workRelated) ?? asked; // partly unrelated, and the person wants the rest answered
  const earlier = earlierQuestions(conv);
  // The fine-tuned model scores the topic and picks a tier in one go, so it is asked once, before anything else.
  const byItself = llm.selector === 'llm' ? undefined : byModel(userText, earlier);
  // Is it for this app at all? Whatever the model picked in the menu. Not again for the same question once it got through
  // in this chat (a model picked, a retry with more budget), or when the app asked and the person sent it on.
  const checkTopic = topicCheckOn() && !conv.turns.some((t) => t.user === asked && (letThrough(t) || (workRelated && canSendOn(t))));
  let planning: Promise<AnswerPlan> | undefined;
  const planned = () => (planning ??= planAnswer(llm, conv, userText, earlier, mode, budgetOverride, picked, byItself));
  // Whatever the plan says, nothing of it is shown ("which model?" included) until the check has let the question through.
  const away = checkTopic ? await turnAway(llm, conv, userText, earlier, byItself, () => void planned().catch(() => {})) : null;
  if (away) {
    yield away;
    yield { type: 'done', steps: 0, usage, spent: 0 };
    return;
  }
  const plan = await planned();
  const { choice, budget } = plan;
  const scenarioLabel = SCENARIOS[plan.scenario].label;
  // The two differ, or it is too close to call: send nothing and ask which model to use. The pick comes back as the same turn (app.ts).
  if (plan.offer) {
    yield { type: 'model_choice', score: plan.score, scenarioLabel, options: plan.offer };
    yield { type: 'done', steps: 0, usage, spent: 0 };
    return;
  }
  yield {
    type: 'model', tier: choice.tier, label: choice.label, model: choice.model, effort: choice.effort, reason: plan.reason, auto: plan.auto, ms: plan.ms,
    dims: plan.dims, score: plan.score, scenario: plan.scenario, scenarioLabel, budget, budgetSet: plan.budgetSet,
    contextTokens: plan.work.contextTokens, expected: plan.expected,
    sizedFor: { tier: plan.budgetOn.tier, label: plan.budgetOn.label, model: plan.budgetOn.model },
    ...(plan.method ? { method: plan.method } : {}), ...(plan.fellBack ? { fellBack: plan.fellBack } : {}),
    ...(plan.modelPick ? { modelPick: plan.modelPick } : {}),
    ...(plan.judgeOff ? { judgeOff: true } : {}),
  };

  // The chosen model would cost more than this prompt is worth: send nothing, say why, offer what fits.
  if (!plan.fits) {
    yield {
      type: 'model_over_budget', budget, expected: plan.expected, tier: choice.tier, label: choice.label, model: choice.model,
      scenarioLabel, score: plan.score,
      suggest: { tier: plan.sized.tier, label: plan.sized.label, model: plan.sized.model, expected: plan.sizedCost },
    };
    yield { type: 'done', steps: 0, usage, spent: 0, budget };
    return;
  }
  const fallback = supportsServerFallback(choice.model);
  const questionId = `${conv.id.slice(0, 8)}-${conv.turns.length}`;
  const tags = ['agent:fabinsight-poc', `conversation:${conv.id}`, `tier:${choice.tier}`, `question:${questionId}`, `budget:${budget.toFixed(2)}`].join(',');
  const firstOfChat = conv.contextTokens === undefined;

  conv.messages.push({ role: 'user', content: userText });

  // Budget bookkeeping: what is spent so far, and what the next call will send
  // (tokens it can read from cache vs. tokens it must write).
  let spent = 0;
  let cachedTokens = plan.warm ? (conv.contextTokens ?? 0) : 0;
  let freshTokens = plan.warm ? estimateTokens(userText) : plan.work.contextTokens;

  let step = 0;
  let parseRetries = 0;
  let ended = false;
  while (step < MAX_STEPS) {
    // Before EVERY call: if it would not fit in what is left, stop with an error.
    // The answer is never shortened to fit (no lower output limit, no "finish quickly").
    const next = nextCallEstimate(choice.model, choice.effort, cachedTokens, freshTokens);
    if (spent + next > budget) {
      yield {
        type: 'budget_exceeded', budget, spent, next, steps: step, tier: choice.tier, label: choice.label, model: choice.model,
        retryBudget: retryBudget(budget, spent, next), suggestDeep: choice.tier !== 'deep' && choice.tier !== 'fable',
      };
      ended = true;
      break;
    }
    step++;
    const stream = llm.client.beta.messages.stream(
      {
        model: choice.model,
        max_tokens: 32_000,
        system: [{ type: 'text', text: system }],
        tools,
        messages: conv.messages,
        output_config: { effort: choice.effort },
        cache_control: { type: 'ephemeral' },
        // Server-side fallback: if a safety classifier declines, the API retries on a fallback
        // model. Haiku has none, so it is only requested where the model supports it.
        ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      },
      // Through LiteLLM, tags let its Logs show one chat's calls (conversation:<id>) and each tier's cost.
      // (LiteLLM 1.106's Anthropic pass-through ignores x-litellm-session-id; tags it keeps.)
      { signal, headers: llm.viaGateway ? { 'x-litellm-tags': tags } : undefined },
    );

    let message: Anthropic.Beta.BetaMessage;
    try {
      for await (const ev of stream) {
        if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use') {
          const a = ARTIFACT_TOOLS[ev.content_block.name];
          yield { type: 'status', text: a ? a.status : `Querying ${ev.content_block.name}…` };
        } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
          yield { type: 'text', delta: ev.delta.text };
        }
      }
      message = await stream.finalMessage();
      parseRetries = 0;
    } catch (err) {
      if (signal?.aborted) {
        yield { type: 'error', message: 'Stopped.' };
        ended = true;
        break;
      }
      if (err instanceof Anthropic.AuthenticationError) {
        const reason = (err.error as { error?: { message?: string } } | undefined)?.error?.message ?? err.message;
        yield {
          type: 'error',
          message: llm.viaLlmgate
            ? `The model call was not authorised (${llm.via}: "${reason}"). Check that ANTHROPIC_API_KEY holds your llmgate key, in .env ` +
              '(or the file POC_ENV_FILE points at; on Vercel, the project’s Environment Variables), then restart.'
            : `The model call was not authorised (${llm.via}: "${reason}"). Check LLM_GATEWAY_KEY, or ANTHROPIC_API_KEY, in .env (or the file POC_ENV_FILE points at), then restart. ` +
              'Through the gateway, "invalid x-api-key" means the Anthropic key configured in LiteLLM was rejected.',
        };
        ended = true;
        break;
      }
      // A rate limit set in the Anthropic Console for the workspace the key belongs to.
      // At 0 the model can't be used at all, which no wait fixes: say where to change it.
      const ws = err instanceof Anthropic.APIError && err.status === 429
        ? /rate limit you configured in workspace (.+?) of ([\d,]+) (input|output) tokens per minute/i.exec(err.message)
        : null;
      if (ws) {
        const name = modelName(choice.model);
        yield {
          type: 'error',
          message: ws[2] === '0'
            ? `Anthropic turned this away: the API key's workspace ("${ws[1]}") allows ${name} 0 ${ws[3]} tokens per minute, so ${name} can't be used yet. ` +
              'Someone with admin access can raise that limit in the Anthropic Console (Settings, then Limits). Until then, pick another model.'
            : `Anthropic turned this away: it would go over the ${ws[2]} ${ws[3]} tokens per minute that the key's workspace ("${ws[1]}") allows ${name}. ` +
              'Wait a minute and try again, or pick another model.',
        };
        ended = true;
        break;
      }
      if (err instanceof Anthropic.APIError && llm.viaGateway && /budget/i.test(err.message)) {
        // LiteLLM's own hard stop: the key's spending limit (llmgate's is set by whoever runs it;
        // the local gateway's by npm run gateway).
        yield {
          type: 'error',
          message: llm.viaLlmgate
            ? 'llmgate refused this call because your key’s spending limit is used up, so no answer was produced. ' +
              'Ask whoever runs llmgate to raise the limit, or wait for it to reset.'
            : 'LiteLLM refused this call because the POC’s daily spending limit is used up, so no answer was produced. ' +
              'The limit resets a day after it started counting. To raise it, set POC_DAILY_BUDGET in .env and run npm run gateway.',
        };
        ended = true;
        break;
      }
      if (err instanceof Anthropic.APIError) {
        yield { type: 'error', message: `Model call failed (${err.status ?? 'network'}): ${err.message}` };
        ended = true;
        break;
      }
      // A tool input that could not be parsed, or a dropped stream: re-issue the step (twice at most).
      if (parseRetries++ < 2) {
        yield { type: 'status', text: 'Retrying the last step…' };
        step--;
        continue;
      }
      yield { type: 'error', message: `The model's reply could not be read: ${(err as Error).message}` };
      ended = true;
      break;
    }

    usage.input += message.usage.input_tokens ?? 0;
    usage.output += message.usage.output_tokens ?? 0;
    usage.cacheRead += message.usage.cache_read_input_tokens ?? 0;
    usage.cacheWrite += message.usage.cache_creation_input_tokens ?? 0;

    // What this call really cost, and what the next one will send: everything so far
    // is read from cache; this reply plus the tool results (added below) are new.
    spent += callCost(choice.model, message.usage);
    const sent = (message.usage.input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
    if (step === 1 && firstOfChat) basePromptTokens = Math.max(1000, sent - estimateTokens(userText));
    cachedTokens = sent;
    freshTokens = message.usage.output_tokens ?? 0;
    conv.contextTokens = sent + freshTokens;
    conv.lastModel = choice.model;
    conv.lastCallAt = Date.now();

    // The full content (thinking blocks included) goes back unchanged.
    conv.messages.push({ role: 'assistant', content: message.content });

    if (message.stop_reason === 'refusal') {
      yield { type: 'error', message: 'The model declined to answer this request.' };
      ended = true;
      break;
    }
    if (message.stop_reason === 'pause_turn') continue;

    const toolUses = message.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');
    if (toolUses.length === 0) {
      if (message.stop_reason === 'max_tokens') yield { type: 'error', message: 'The reply hit the output limit and was cut off.' };
      ended = true;
      break;
    }

    const truncated = message.stop_reason === 'max_tokens';
    for (const tu of toolUses) yield { type: 'tool_start', id: tu.id, name: tu.name, input: tu.input, kind: ARTIFACT_TOOLS[tu.name] ? 'artifact' : 'mcp' };

    // Run every tool call of this step in parallel; all results go back in ONE user message.
    const runs = toolUses.map(async (tu): Promise<{ result: ToolResultParam; end: AgentEvent; artifact?: AgentEvent }> => {
      const started = Date.now();
      const fail = (msg: string) => ({
        result: { type: 'tool_result' as const, tool_use_id: tu.id, is_error: true, content: msg },
        end: { type: 'tool_end' as const, id: tu.id, name: tu.name, ok: false, summary: msg.split('\n')[0]!.slice(0, 140), ms: Date.now() - started },
      });
      if (truncated) return fail('Your tool input was cut off by the output limit. Send a smaller input (fewer elements) and try again.');
      if (typeof tu.input !== 'object' || tu.input === null || Array.isArray(tu.input)) return fail('Tool input must be a JSON object.');
      const art = ARTIFACT_TOOLS[tu.name];
      try {
        if (art) {
          const spec = parseSpec(art.kind, tu.input);
          const meta = await createArtifact(art.kind, spec, callRows, mcp.serverName);
          const url = `/artifacts/${meta.id}/${meta.file}`;
          return {
            result: {
              type: 'tool_result', tool_use_id: tu.id,
              content: JSON.stringify({ ok: true, id: meta.id, kind: meta.kind, title: meta.title, data_as_of: meta.asOf, mcp_calls: meta.calls.length, shown_to_user: true }),
            },
            end: { type: 'tool_end', id: tu.id, name: tu.name, ok: true, summary: `${meta.kind} built from ${meta.calls.length} MCP calls`, ms: Date.now() - started },
            artifact: { type: 'artifact', artifact: { ...meta, url } },
          };
        }
        const r = await mcp.call(tu.name, tu.input as Record<string, unknown>);
        return {
          result: { type: 'tool_result', tool_use_id: tu.id, is_error: r.isError, content: compactForModel(r.text) },
          end: { type: 'tool_end', id: tu.id, name: tu.name, ok: !r.isError, summary: summarize(r.text), ms: r.ms },
        };
      } catch (err) {
        return fail((err as Error).message);
      }
    });

    const results: ToolResultParam[] = [];
    for (const run of runs) {
      const r = await run;
      results.push(r.result);
      yield r.end;
      if (r.artifact) yield r.artifact;
    }
    conv.messages.push({ role: 'user', content: results });
    const resultTokens = results.reduce((s, r) => s + estimateTokens(typeof r.content === 'string' ? r.content : JSON.stringify(r.content ?? '')), 0);
    freshTokens += resultTokens;
    conv.contextTokens = (conv.contextTokens ?? 0) + resultTokens;
    if (signal?.aborted) {
      yield { type: 'error', message: 'Stopped.' };
      ended = true;
      break;
    }
  }
  if (!ended) yield { type: 'error', message: `Stopped after ${MAX_STEPS} steps without a final answer.` };
  if (spent > budget) console.log(`question ${questionId}: spent ${usd(spent)} of ${usd(budget)} (the last call ran over)`);
  yield { type: 'done', steps: step, usage, spent, budget };
}

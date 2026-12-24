// Anthropic client: the one place every Claude call in the POC is made from (the
// app, the Auto judge and the experiment scripts all call createLlm). Three routes,
// first match wins:
//   1. ANTHROPIC_BASE_URL set: the team's LiteLLM gateway, llmgate
//      (https://<llmgate address>), with its key in ANTHROPIC_API_KEY. Same as
//      Anthropic(base_url=..., api_key=...); the SDK adds /v1/messages.
//   2. LLM_GATEWAY_URL set: the POC's own local LiteLLM (npm run gateway), through its
//      Anthropic pass-through (<gateway>/anthropic) with a LiteLLM virtual key.
//   3. Neither: straight to the Anthropic API with ANTHROPIC_API_KEY.
//
// Models are chosen per question (src/agent/model-select.ts): three tiers, each
// a model + effort. A fourth, Fable, is never picked automatically: it is there for
// whoever chooses it in the menu. Every tier can be overridden with an env var.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { paths } from '../paths.ts';
import type { Selector } from './model-select.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Tier = 'lookup' | 'standard' | 'deep' | 'fable';

export interface ModelChoice { tier: Tier | 'default'; model: string; effort: Effort; label: string }

export interface LlmConfig {
  client: Anthropic;
  via: string;
  /** Through a LiteLLM gateway (llmgate or the local one): calls carry x-litellm-tags. */
  viaGateway: boolean;
  /** Through llmgate, the team's gateway (ANTHROPIC_BASE_URL); its key and limits are managed there. */
  viaLlmgate?: boolean;
  /** Used when automatic selection is off or its call fails. */
  model: string;
  effort: Effort;
  /** Per-question selection: on unless POC_AUTO_MODEL=off. */
  autoSelect: boolean;
  selectorModel: string;
  /** Who sizes up each question (POC_SELECTOR): the judge and the fine-tuned model, both (default), see model-select.ts. */
  selector: Selector;
  tiers: Record<Tier, ModelChoice>;
}

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;

export function createLlm(): LlmConfig {
  const model = env('POC_MODEL', 'claude-opus-5-5');
  const effort = env('POC_EFFORT', 'medium') as Effort;
  const tiers: Record<Tier, ModelChoice> = {
    lookup: { tier: 'lookup', model: env('POC_MODEL_LOOKUP', 'claude-haiku-5-5'), effort: env('POC_EFFORT_LOOKUP', 'medium') as Effort, label: 'Fast' },
    standard: { tier: 'standard', model: env('POC_MODEL_STANDARD', 'claude-sonnet-5-5'), effort: env('POC_EFFORT_STANDARD', 'medium') as Effort, label: 'Balanced' },
    deep: { tier: 'deep', model: env('POC_MODEL_DEEP', 'claude-opus-5-5'), effort: env('POC_EFFORT_DEEP', 'high') as Effort, label: 'Deep' },
    // Anthropic's most capable widely released model, at about twice Opus 5.5's price.
    // Thinking is always on; high effort is the recommended starting point.
    fable: { tier: 'fable', model: env('POC_MODEL_FABLE', 'claude-fable-5-2'), effort: env('POC_EFFORT_FABLE', 'high') as Effort, label: 'Fable' },
  };
  const common = {
    model, effort, tiers,
    autoSelect: env('POC_AUTO_MODEL', 'on') !== 'off',
    selectorModel: env('POC_SELECTOR_MODEL', 'claude-haiku-5-5'),
    selector: selectorFrom(env('POC_SELECTOR', 'both')),
  };
  const llmgate = llmgateUrl();
  const gateway = cleanUrl(process.env.LLM_GATEWAY_URL);
  if (llmgate) {
    const key = process.env.ANTHROPIC_API_KEY?.trim();
    // A warning, not an error: pages that make no model call (sign-in, files) keep working,
    // and the first model call says the key was refused.
    if (!key) console.warn(`ANTHROPIC_BASE_URL is ${llmgate} but ANTHROPIC_API_KEY is empty: put your llmgate key there.`);
    if (gateway) console.warn(`ANTHROPIC_BASE_URL is set, so LLM_GATEWAY_URL (${gateway}) is ignored: calls go to ${llmgate}.`);
    let host = llmgate;
    try { host = new URL(llmgate).host; } catch { /* not a full URL: shown as written */ }
    return {
      ...common,
      client: new Anthropic({
        // Without a key, a placeholder that llmgate refuses, so the SDK never falls back to other
        // Anthropic credentials on this machine and sends them to the gateway.
        apiKey: key || 'missing-llmgate-key',
        authToken: null,
        baseURL: llmgate,
        // LiteLLM keeps these tags with each call's spend, so the POC's calls can be told apart.
        defaultHeaders: { 'x-litellm-tags': 'agent:fabinsight-poc' },
      }),
      via: `llmgate (${host})`,
      viaGateway: true,
      viaLlmgate: true,
    };
  }
  if (gateway) {
    if (!process.env.LLM_GATEWAY_KEY) throw new Error('LLM_GATEWAY_URL is set but LLM_GATEWAY_KEY is empty.');
    return {
      ...common,
      client: new Anthropic({
        apiKey: process.env.LLM_GATEWAY_KEY,
        baseURL: `${gateway}/anthropic`,
        // Tags this POC's calls in the gateway's logs and spend.
        defaultHeaders: { 'x-litellm-tags': 'agent:fabinsight-poc' },
      }),
      via: `LiteLLM gateway (${gateway})`,
      viaGateway: true,
    };
  }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.warn('No ANTHROPIC_API_KEY or LLM_GATEWAY_URL set; the SDK will try other configured credentials (e.g. `ant auth login`).');
  }
  return { ...common, client: new Anthropic(), via: 'Anthropic API', viaGateway: false };
}

const cleanUrl = (v: string | undefined) => (v ?? '').trim().replace(/\/+$/, '');
/** Anthropic's own API address: the SDK's default, so it means "no gateway". */
const isAnthropicItself = (url: string) => {
  try { return new URL(url).hostname === 'api.anthropic.com'; } catch { return false; }
};

/**
 * The llmgate address from ANTHROPIC_BASE_URL, or '' for none. Shells started by Claude Code
 * already hold ANTHROPIC_BASE_URL=https://api.anthropic.com, and an env file never overrides a
 * value that is already set, so a script run from such a shell would never see .env's llmgate
 * address. Anthropic's own address is only the SDK's default, so the project's .env wins over it.
 */
function llmgateUrl(): string {
  const set = cleanUrl(process.env.ANTHROPIC_BASE_URL);
  if (set && !isAnthropicItself(set)) return set;
  if (!set) return '';
  let fromFile = '';
  try {
    fromFile = cleanUrl(parseEnv(readFileSync(resolve(paths.root, '.env'), 'utf8')).ANTHROPIC_BASE_URL);
  } catch {
    /* no .env (e.g. on Vercel): Anthropic's own address it is */
  }
  return fromFile && !isAnthropicItself(fromFile) ? fromFile : '';
}

const SELECTORS: Selector[] = ['both', 'llm', 'model'];
/** The word rules were retired on 10 December 2026: their settings now mean the fine-tuned model. */
const RETIRED: Record<string, Selector> = { 'llm-then-rules': 'both', rules: 'model' };
function selectorFrom(value: string): Selector {
  if (value === 'llm-then-model') return 'both'; // its name until 24 December 2026, when the judge's answer always won
  if ((SELECTORS as string[]).includes(value)) return value as Selector;
  if (RETIRED[value]) {
    console.warn(`POC_SELECTOR=${value}: the word rules are no longer used; using ${RETIRED[value]}, the fine-tuned model instead.`);
    return RETIRED[value];
  }
  console.warn(`POC_SELECTOR=${value} is not one of ${SELECTORS.join(', ')}; using both.`);
  return 'both';
}

/** Server-side refusal fallback exists for Opus, Sonnet, Fable and Mythos; Haiku has none (sending it would be refused). */
export const supportsServerFallback = (model: string) => /^claude-(opus|sonnet|fable|mythos)-/.test(model);

/** "claude-sonnet-5-5" -> "Sonnet 5.5" */
export function modelName(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  if (!m) return model;
  return `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

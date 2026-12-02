// Anthropic client. Same switch as FabOrchestrator's shared/lib/llm-gateway.ts:
// with LLM_GATEWAY_URL set, calls go through LiteLLM's Anthropic pass-through
// (<gateway>/anthropic) with a LiteLLM virtual key; otherwise straight to the
// Anthropic API with ANTHROPIC_API_KEY.
//
// Models are chosen per question (src/agent/model-select.ts): three tiers, each
// a model + effort. A fourth, Fable, is never picked automatically: it is there for
// whoever chooses it in the menu. Every tier can be overridden with an env var.

import Anthropic from '@anthropic-ai/sdk';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Tier = 'lookup' | 'standard' | 'deep' | 'fable';

export interface ModelChoice { tier: Tier | 'default'; model: string; effort: Effort; label: string }

export interface LlmConfig {
  client: Anthropic;
  via: string;
  viaGateway: boolean;
  /** Used when automatic selection is off or its call fails. */
  model: string;
  effort: Effort;
  /** Per-question selection: on unless POC_AUTO_MODEL=off. */
  autoSelect: boolean;
  selectorModel: string;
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
  };
  const gateway = (process.env.LLM_GATEWAY_URL ?? '').trim().replace(/\/+$/, '');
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

/** Server-side refusal fallback exists for Opus, Sonnet, Fable and Mythos; Haiku has none (sending it would be refused). */
export const supportsServerFallback = (model: string) => /^claude-(opus|sonnet|fable|mythos)-/.test(model);

/** "claude-sonnet-5-5" -> "Sonnet 5.5" */
export function modelName(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  if (!m) return model;
  return `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

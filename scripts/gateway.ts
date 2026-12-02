// Runs the POC's own LiteLLM gateway (litellm/docker-compose.yml) and connects
// the POC to it.
//
//   npm run gateway          start it; on first run also create its secrets and the
//                            POC's virtual key, and point the POC's .env at it
//   npm run gateway:status   containers + health
//   npm run gateway:down     stop it (its database volume, i.e. the logs, is kept)
//
// Secrets are generated or read here and written straight to files; this
// script never prints one.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP_ENV = resolve(ROOT, '.env');
const SECRETS = resolve(ROOT, 'litellm/.env.litellm');
const GATEWAY = 'http://127.0.0.1:4100';
const KEY_ALIAS = 'fabinsight-poc-app';

function readEnv(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

// Lines this script (or an earlier setup) owns in .env; they are replaced, never duplicated.
const OLD_SETUP_LINES = [
  '# Route Claude calls through the local LiteLLM gateway, so they show in its Logs',
  '# (http://127.0.0.1:4000/ui, tag agent:fabinsight-poc). The gateway URL and key',
  "# are read from the FabOrchestrator demo's env file at startup, not copied here.",
  '# Remove this line to call Anthropic directly with ANTHROPIC_API_KEY above.',
  "# Claude calls go through this POC's own LiteLLM gateway (litellm/, http://127.0.0.1:4100/ui).",
  '# Written by `npm run gateway`. Delete both lines to call Anthropic directly.',
];

/** Points the POC's .env at the gateway: drops POC_ENV_FILE and old gateway lines, appends the new ones. */
function writeGatewayToAppEnv(key: string) {
  const lines = readFileSync(APP_ENV, 'utf8').split(/\r?\n/);
  const kept = lines.filter((l) => !/^\s*(POC_ENV_FILE|LLM_GATEWAY_URL|LLM_GATEWAY_KEY)\s*=/.test(l) && !OLD_SETUP_LINES.includes(l.trim()));
  while (kept.length && kept[kept.length - 1]!.trim() === '') kept.pop();
  kept.push('', OLD_SETUP_LINES[4]!, OLD_SETUP_LINES[5]!, `LLM_GATEWAY_URL=${GATEWAY}`, `LLM_GATEWAY_KEY=${key}`, '');
  writeFileSync(APP_ENV, kept.join('\n'));
}

function compose(args: string[], quiet = false): number {
  const r = spawnSync('docker', ['compose', '-f', 'litellm/docker-compose.yml', '--env-file', '.env', '--env-file', 'litellm/.env.litellm', ...args], {
    cwd: ROOT,
    stdio: quiet ? 'pipe' : 'inherit',
  });
  return r.status ?? 1;
}

async function healthy(timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${GATEWAY}/health/liveliness`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function keyWorks(key: string): Promise<boolean> {
  try {
    const r = await fetch(`${GATEWAY}/v1/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Creates the POC's virtual key (retries while LiteLLM finishes its database setup). */
async function createKey(master: string): Promise<string> {
  let lastError = '';
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const r = await fetch(`${GATEWAY}/key/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${master}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          key_alias: attempt === 0 ? KEY_ALIAS : `${KEY_ALIAS}-${Date.now()}`,
          metadata: { purpose: 'FabInsight POC agent (scripts/gateway.ts)' },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await r.json().catch(() => ({}))) as { key?: string; error?: { message?: string }; detail?: unknown };
      if (r.ok && body.key) return body.key;
      lastError = `HTTP ${r.status}: ${JSON.stringify(body.error ?? body.detail ?? body).slice(0, 200)}`;
    } catch (err) {
      lastError = (err as Error).message;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Could not create the POC's key: ${lastError}`);
}

/** LiteLLM's hard stop for the POC: a daily spending limit on its key (POC_DAILY_BUDGET, default $20). */
async function setDailyLimit(master: string, key: string): Promise<number> {
  const limit = Number(readEnv(APP_ENV).POC_DAILY_BUDGET ?? 20);
  const r = await fetch(`${GATEWAY}/key/update`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${master}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key, max_budget: limit, budget_duration: '1d' }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Could not set the daily limit on the POC's key: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return limit;
}

async function up() {
  if (!readEnv(APP_ENV).ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY in fabinsight-poc/.env first (the gateway forwards calls with it).');
  if (!existsSync(SECRETS)) {
    writeFileSync(
      SECRETS,
      [
        '# Secrets of the POC\'s own LiteLLM (created by npm run gateway). Git-ignored.',
        '# Admin UI http://127.0.0.1:4100/ui: user "admin", password = LITELLM_MASTER_KEY.',
        `LITELLM_MASTER_KEY=sk-${randomBytes(24).toString('hex')}`,
        `LITELLM_DB_PASSWORD=${randomBytes(16).toString('hex')}`,
        '',
      ].join('\n'),
    );
    console.log('Created litellm/.env.litellm (master key + database password).');
  }
  if (compose(['up', '-d']) !== 0) throw new Error('docker compose up failed (is Docker Desktop running?).');
  process.stdout.write('Waiting for LiteLLM');
  if (!(await healthy(180_000))) throw new Error(`LiteLLM did not become healthy at ${GATEWAY}. Check: docker logs fabinsight-litellm-litellm-1`);
  console.log(' — up.');

  const app = readEnv(APP_ENV);
  const master = readEnv(SECRETS).LITELLM_MASTER_KEY!;
  let key = app.LLM_GATEWAY_KEY;
  if (app.LLM_GATEWAY_URL === GATEWAY && key && (await keyWorks(key))) {
    console.log(`The POC is already connected (its key works on ${GATEWAY}).`);
  } else {
    key = await createKey(master);
    writeGatewayToAppEnv(key);
    console.log(`Created virtual key "${KEY_ALIAS}" and wrote LLM_GATEWAY_URL + LLM_GATEWAY_KEY to .env (POC_ENV_FILE removed).`);
  }
  const limit = await setDailyLimit(master, key);
  console.log(`Daily spending limit on the POC's key: $${limit} (LiteLLM refuses calls past it; resets every day).`);
  console.log(`\nGateway:  ${GATEWAY}/anthropic   (Admin UI ${GATEWAY}/ui, user "admin", password = LITELLM_MASTER_KEY in litellm/.env.litellm)`);
  console.log('Restart the POC (npm run dev) so it picks up the settings.');
}

async function status() {
  compose(['ps']);
  console.log(`\n${GATEWAY}/health/liveliness: ${(await healthy(3000)) ? 'OK' : 'not answering'}`);
  const app = readEnv(APP_ENV);
  console.log(`POC .env points at: ${app.LLM_GATEWAY_URL ?? '(no gateway: direct to Anthropic)'}`);
}

const cmd = process.argv[2] ?? 'up';
try {
  if (cmd === 'up') await up();
  else if (cmd === 'down') process.exitCode = compose(['down']);
  else if (cmd === 'status') await status();
  else throw new Error(`Unknown command "${cmd}". Use up, down or status.`);
} catch (err) {
  console.error(`\n${(err as Error).message}`);
  process.exitCode = 1;
}

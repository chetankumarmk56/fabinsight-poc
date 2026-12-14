// Asks the real Haiku judge, exactly as the app does (createLlm + judgeQuestion), to score round 2 questions, through
// whatever createLlm points at (llmgate from 14 Dec 2026). Keeps every run per question, saves after every batch so it
// can be stopped and run again, and keeps a spend ledger from the API's own token counts. It refuses to start, and
// stops between batches, once the ledger reaches the cap ($2 by default; the user's limit is $5 in all).
// Plans: pilot = 20 test questions, 1 run each
//        fair  = every fair-test question to 3 real-judge runs (round 1 tests already have 1, from items-v2.json)
//        train = round 2 training and validation questions, 1 run each
// Usage (from the project folder): node data/experiments/finetune-2026-12-14/judge/real-judge.ts <plan> [parallel=6] [cap=2]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PROJECT = 'C:/Users/Chetan/Desktop/fabinsight-poc';
const HERE = resolve(PROJECT, 'data/experiments/finetune-2026-12-14');
try { process.loadEnvFile(resolve(PROJECT, '.env')); } catch { /* no .env */ }
const imp = (p: string) => import(pathToFileURL(resolve(PROJECT, p)).href);
const { createLlm } = await imp('src/agent/llm.ts');
const { judgeQuestion } = await imp('src/agent/model-select.ts');

const [plan = '', par = '6', capArg = '2'] = process.argv.slice(2);
const CAP = Number(capArg);
// Claude Haiku 5.5, dollars per million tokens: input, cache read, cache write, output.
const PRICE = { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 };
const scoresFile = resolve(HERE, 'judge/real-scores.json');
const ledgerFile = resolve(HERE, 'judge/real-spend.json');
const scores: { model: string; runs: Record<string, any[]> } = existsSync(scoresFile) ? JSON.parse(readFileSync(scoresFile, 'utf8')) : { model: '', runs: {} };
const ledger = existsSync(ledgerFile) ? JSON.parse(readFileSync(ledgerFile, 'utf8'))
  : { cap_note: 'user limit $5 in all', total: 0, calls: 0, failed: 0, input_tokens: 0, output_tokens: 0, history: [] as any[] };

type Row = { key: string; id: string; split: string; typos: boolean; question: string; earlier: string[]; judge: any };
const rows: Row[] = JSON.parse(readFileSync(resolve(HERE, 'items-v2.json'), 'utf8'));
const ROUND1_TESTS = ['fresh', 'newtest', 'holdout', 'meaning', 'newtricky'];
const pick = (splits: string[]) => rows.filter((r) => splits.includes(r.split) && !r.typos);
// Runs a question already has: the saved real-judge ones, plus round 1's single real-judge score.
const have = (r: Row) => (scores.runs[r.id]?.length ?? 0) + (ROUND1_TESTS.includes(r.split) ? 1 : 0);
let want: { r: Row; runs: number }[];
if (plan === 'pilot') want = pick(['test2']).filter((_, i) => i % 26 === 0).slice(0, 20).map((r) => ({ r, runs: 1 }));
else if (plan === 'fair') want = pick(['test2', ...ROUND1_TESTS]).map((r) => ({ r, runs: 3 }));
else if (plan === 'train') want = pick(['train2', 'val2']).map((r) => ({ r, runs: 1 }));
else { console.log('plan must be pilot, fair or train'); process.exit(1); }
// Pilot questions count towards the fair test, so a pilot never wastes a call.
const todo = want.flatMap(({ r, runs }) => Array.from({ length: Math.max(0, runs - have(r)) }, () => r));

const llm = createLlm();
scores.model = llm.selectorModel;
let cost = 0, calls = 0, failed = 0, inTok = 0, outTok = 0;
const parse = llm.client.messages.parse.bind(llm.client.messages);
llm.client.messages.parse = (async (...args: any[]) => {
  const res = await (parse as any)(...args);
  const u = res.usage ?? {};
  inTok += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  outTok += u.output_tokens ?? 0;
  cost += ((u.input_tokens ?? 0) * PRICE.input + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead
    + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite + (u.output_tokens ?? 0) * PRICE.output) / 1e6;
  return res;
}) as any;

// llmgate's own spend count for this key, where it reports one (the key itself is never printed).
async function gatewaySpend(): Promise<number | null> {
  if (!llm.via.startsWith('llmgate')) return null;
  try {
    const base = String(llm.client.baseURL).replace(/\/+$/, '');
    const res = await fetch(`${base}/key/info`, { headers: { Authorization: `Bearer ${llm.client.apiKey}` }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const j: any = await res.json();
    const s = j?.info?.spend ?? j?.spend;
    return typeof s === 'number' ? s : null;
  } catch { return null; }
}

const save = () => {
  writeFileSync(scoresFile, JSON.stringify(scores, null, 1));
  writeFileSync(ledgerFile, JSON.stringify({ ...ledger, total: ledger.total + cost, calls: ledger.calls + calls, failed: ledger.failed + failed,
    input_tokens: ledger.input_tokens + inTok, output_tokens: ledger.output_tokens + outTok }, null, 1));
};

const spentBefore = ledger.total as number;
const gwBefore = await gatewaySpend();
console.log(`${plan}: ${todo.length} calls to ${llm.selectorModel} via ${llm.via}; spent so far $${spentBefore.toFixed(4)}, cap $${CAP}`
  + (gwBefore === null ? '' : `; llmgate says this key has spent $${gwBefore.toFixed(4)}`));
if (spentBefore >= CAP) { console.log('cap reached: nothing run'); process.exit(0); }
const n = Number(par);
let inARow = 0;
for (let i = 0; i < todo.length; i += n) {
  if (spentBefore + cost >= CAP) { console.log(`stopped: spend reached the $${CAP} cap`); break; }
  await Promise.all(todo.slice(i, i + n).map(async (r) => {
    const a = await judgeQuestion(llm, r.question, r.earlier, `real-judge-${r.id}`, { timeout: 30000, maxRetries: 2 });
    calls++;
    if (a.failed) { failed++; inARow++; return; }
    inARow = 0;
    (scores.runs[r.id] ??= []).push({ dims: a.dims, scenario: a.scenario, reason: a.reason });
  }));
  save();
  if (inARow >= 20) { console.log('stopped: 20 failures in a row'); break; }
  if (i % (n * 25) === 0) console.log(`${Math.min(i + n, todo.length)}/${todo.length}  $${cost.toFixed(4)}  (${failed} failed)`);
}
ledger.history.push({ at: new Date().toISOString(), plan, calls, failed, cost: Number(cost.toFixed(6)), input_tokens: inTok, output_tokens: outTok });
save();
const gwAfter = await gatewaySpend();
console.log(`done: ${calls} calls (${failed} failed), ${inTok} tokens in and ${outTok} out, about ${calls ? Math.round(inTok / calls) : 0} in and `
  + `${calls ? Math.round(outTok / calls) : 0} out per call; this run $${cost.toFixed(4)}, total $${(spentBefore + cost).toFixed(4)}`
  + (gwBefore !== null && gwAfter !== null ? `; llmgate counted $${(gwAfter - gwBefore).toFixed(4)} for this run` : ''));

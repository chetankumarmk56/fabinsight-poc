# FabInsight POC: an MCP-connected insights agent

A small, runnable version of the FabOrchestrator **Insights Agent** (FabInsight). It does
three things:

1. **Reaches the fab database only through MCP.** An MCP server exposes a read-only fab MES
   database. The agent holds no SQL connection of its own.
2. **Answers questions** about WIP, holds, tools, yield, defects and throughput, using those
   MCP tools.
3. **Builds artifacts from live data:** an HTML **dashboard**, a **PowerPoint** deck and an
   **Excel** export. Each KPI, chart and table is *bound to an MCP tool call*, so the server
   reads the numbers itself (the model never copies them) and any artifact can be
   **refreshed** later. This is a miniature of FabInsight's compile → replay idea.

```
 Browser (chat page)
     │  SSE
     ▼
 Agent web app  ── src/agent/server.ts, agent.ts ───────► Claude (Messages API, streamed;
     │  MCP client (official SDK)                          direct or via the LiteLLM gateway)
     ▼
 Fab MES MCP server ── src/mcp/server.ts (JSON-RPC over HTTP, read-only)
     │
     ▼
 data/fab.db  (SQLite, synthetic 30-day wafer-fab data shaped like Opcenter MES data)
```

## Run it

Needs Node 24+.

```powershell
npm install
copy .env.example .env      # then fill ANTHROPIC_API_KEY
npm run gateway             # optional: the POC's own LiteLLM, to see every Claude call in its Logs
npm run dev                 # seeds data/fab.db if missing, starts MCP (:3333) + app (:3100)
```

Open http://127.0.0.1:3100.

To reuse an existing env file instead of copying keys, point `POC_ENV_FILE` at it. You can do
this in `.env` or in the shell. Values already set are never overridden.

### The POC's own LiteLLM gateway (current setup)

The POC has its own LiteLLM in `litellm/`, separate from the FabOrchestrator one in
`Desktop\litellm-local` (port 4000):

```powershell
npm run gateway          # start it; first run: secrets, the POC's key, and .env wiring
npm run gateway:status   # containers + health
npm run gateway:down     # stop it (the logs database volume is kept)
```

- Two Docker containers, project `fabinsight-litellm`: `litellm`, which is LiteLLM 1.106.2 pinned by digest on
  `127.0.0.1:4100`, and `litellm-db` (Postgres 18) for its logs. Their settings are in `litellm/docker-compose.yml` and
  `litellm/config.yaml`.
- Secrets: LiteLLM forwards calls with the POC's own `ANTHROPIC_API_KEY` from `.env`. The script generates the master key
  and database password into `litellm/.env.litellm`. It also creates the POC's virtual key (alias `fabinsight-poc-app`) and
  writes `LLM_GATEWAY_URL` and `LLM_GATEWAY_KEY` into `.env`. None of these is printed, and all are git-ignored.
- Every Claude call goes to `http://127.0.0.1:4100/anthropic/v1/messages`, LiteLLM's Anthropic pass-through. LiteLLM
  forwards it unchanged and logs it with two tags: `agent:fabinsight-poc` and `conversation:<chat id>`. The chat id is the
  `?c=` in the page URL.
- **Logs:** open http://127.0.0.1:4100/ui and sign in as `admin`, with `LITELLM_MASTER_KEY` from `litellm/.env.litellm`
  as the password. Go to Logs. Filter by `conversation:<id>` to see one chat's calls.
- After changing `ANTHROPIC_API_KEY`, run `npm run gateway` again (it recreates the container), then restart the POC.
- To call Anthropic directly, delete the `LLM_GATEWAY_URL` and `LLM_GATEWAY_KEY` lines from `.env` and restart the POC.

Other scripts:

| Command | What it does |
|---|---|
| `npm run seed` | Rebuild `data/fab.db`, re-anchored to the current hour |
| `npm run mcp` / `npm run agent` | Start one process on its own |
| `npm run smoke` | End-to-end check **without** the model: MCP tools, the built-in tools giving identical answers, read-only guard, and a dashboard, deck and workbook built from MCP-bound specs. With `APP_DATABASE_URL` set, the files are stored in that Postgres |
| `npm run typecheck` | TypeScript check (the code runs directly on Node's type stripping; locally there is no build step) |
| `npm run build` | The Vercel build (see below). Writes only `.vercel/output` |

## Deploy on Vercel

Vercel runs the app as one function rather than two servers, so the deployment differs from
`npm run dev` in three ways, and the app works the same:

| Locally | On Vercel |
|---|---|
| Fab tools through the MCP server (:3333) | The same tools, SQL and results, run inside the function on the same read-only SQLite database (`FAB_SOURCE=builtin`). The database is seeded at each build, so "now" is the deploy time |
| Chats in `data/conversations/`, files in `output/` | In Postgres when one is connected (`DATABASE_URL`); otherwise in the function's temporary disk, lost when it stops |
| Stop and "still answering" live in memory | In Postgres too, because Stop may reach a different machine from the one answering |

Steps:

1. In Vercel: **Add New → Project → Import** the GitHub repo `fabinsight-poc` (let Vercel's GitHub app see it, since it is private). Framework preset **Other**; leave the build command and output directory at their defaults. `npm run build` writes Vercel's final output itself.
2. **Settings → Environment Variables:**
   - `ANTHROPIC_API_KEY`: required. The LiteLLM gateway doesn't run on Vercel, so calls go straight to Anthropic. To keep using a gateway hosted elsewhere, set `LLM_GATEWAY_URL` and `LLM_GATEWAY_KEY` instead.
   - `APP_PASSWORD`: required. The team password: people enter it on the sign-in page (`/login`) and stay signed in on that browser for 7 days (an HttpOnly cookie; Sign out is at the foot of the sidebar). Changing it signs everyone out. Until it is set, the deployment answers only "locked", so a fresh deployment is never open to anyone with the link (`APP_PUBLIC=1` opens it without a password). Scripts sign in the same way: `POST /api/login` with `{"password": …}`, then send the cookie it sets.
   - Optional: the `POC_*` model and budget settings from `.env.example`. Set `FUNCTION_MAX_DURATION=800` on a Pro plan to let one answer run up to 800 s (Hobby allows 300).
3. **Storage → Create → Neon (Postgres) → connect it to the project.** This adds `DATABASE_URL`. The app creates its two tables (`fabinsight_conversations`, `fabinsight_artifacts`) on first use.
4. **Deploy** (or redeploy after steps 2–3), then open the URL. `/api/status` shows `"storage": "postgres"` and the 12 tools.

To check a build locally: `npm run build`, then look in `.vercel/output` (the function in
`functions/api.func/`, the static files in `static/`, the routes in `config.json`). To run the app
locally the way Vercel does, with Postgres:
`$env:FAB_SOURCE="builtin"; $env:APP_DATABASE_URL="postgres://…"; npm run agent`.

## Things to ask

- "Give me a quick health check of the fab right now"
- "Where is the bottleneck? Show WIP by step"
- "Probe yield dipped last week. What caused it?"
- "Build a dashboard of equipment downtime for the last 7 days"
- "Create a deck for this morning's production meeting"
- "Export open holds and all WIP lots to Excel"

The synthetic data has stories built in for the agent to find. **ETC03** caused a particle
excursion about 6 to 9 days ago, which shows as high defects, holds and a yield dip, and it
ended with a chamber-leak repair. **SCN02** has been down for 14 hours, so lots are queuing at
litho. One furnace is in preventive maintenance and a CMP tool is on an engineering
qualification.

## Which model answers (per question)

Before each answer, one small Haiku 5.5 call reads the question, plus the last 3 questions so it understands follow-ups, and picks a tier. That whole answer then runs on the tier's model. The model never changes partway through an answer, which would drop its earlier reasoning and restart the prompt cache.

| Tier | Model and effort | Typical questions |
|---|---|---|
| Fast (`lookup`) | Haiku 5.5, medium | One fact or a short list: "how many lots are on hold", "which tools are down" |
| Balanced (`standard`) | Sonnet 5.5, medium | Comparisons, a few tools combined, the bottleneck, an Excel export |
| Deep (`deep`) | Opus 5.5, high | Why / root cause, custom SQL, dashboards, decks, anything unclear |
| Fable (`fable`) | Fable 5.2, high | Only when you pick it: Auto never does. Anthropic's most capable model, at about twice Opus 5.5's price |

- The picker next to Send says **Auto**, or fixes a tier for the next questions. Each answer starts with a line naming its model, its effort and why it was chosen. A fixed tier that would cost more than the question's budget is blocked before anything is sent (see the next section). Fable is the exception: picking it sets the budget from what the question costs on Fable, because against a budget sized for Fast, Balanced or Deep it would nearly always be blocked.
- If the choosing call fails or takes longer than 8 seconds, the default model answers (`POC_MODEL` / `POC_EFFORT`).
- In LiteLLM's Logs, every answer call carries the tag `tier:lookup|standard|deep|fable`, and the choosing call carries `purpose:model-select`. Spend per tier is visible there.
- Settings: `POC_AUTO_MODEL=off` disables automatic choice. `POC_MODEL_LOOKUP|STANDARD|DEEP|FABLE` and `POC_EFFORT_LOOKUP|STANDARD|DEEP|FABLE` change a tier. `POC_SELECTOR_MODEL` changes the model that chooses.

## Budget per question

Every question gets a dollar budget before the first model call ([src/agent/budget.ts](src/agent/budget.ts)). The budget comes from the **prompt only**: its complexity, the chat's size and the kind of request. The model in the picker never changes it.

**Five dimensions.** The same Haiku call that picks the model scores four of them from 1 to 5. The app measures the fifth.

| Dimension | How | Weight |
|---|---|---|
| Reasoning complexity | judged | 0.30 |
| Task complexity (subtasks / data lookups) | judged | 0.25 |
| Output complexity (fact, table, dashboard / Excel, deck) | judged | 0.20 |
| Context dependency (relies on earlier answers) | judged | 0.15 |
| Input size | measured (question tokens) | 0.10 |

The weighted score names the tier the question **needs**: below 1.8 is Fast, below 3.0 is Balanced, otherwise Deep. On Auto, that tier also answers.

**Scenario.** The Haiku call also names the kind of request. It sets the least work the answer can take; higher subtask or output scores raise it.

| Scenario | Data rounds | Answer tokens |
|---|---|---|
| greeting (hello, thanks, small talk) | 0 | 250 |
| lookup | 1 | 400 |
| analysis (compare or explain) | 2 | 1,200 |
| export (Excel) | 2 | 1,400 |
| dashboard | 3 | 3,600 |
| root_cause | 4 | 1,800 |
| deck | 4 | 6,000 |

**From the prompt to a budget.**
1. The workload: model calls (data rounds + 1), thinking per call (from reasoning), the answer's length, and the chat's real size in tokens, growing with each round.
2. That workload is priced on the tier the question needs, with prompt-cache prices when that model's cache is warm.
3. The budget is that cost times 1.5 (`POC_BUDGET_SAFETY`), rounded up to whole cents, with a minimum of $0.01 (`POC_BUDGET_MIN`).

**Before sending: a model that costs more than the question needs is blocked.**
- The same workload is priced on the model you picked. If that is over the budget, nothing is sent and the chat shows an amber card, for example: "Deep (Opus 5.5) costs more than this question needs. This question was sized as a greeting or small talk, so its budget is $0.01. On Deep (Opus 5.5) it would cost about $0.06 … Fast (Haiku 5.5) answers it for about $0.0013."
- The card has two buttons: **Ask with <the tier that fits>** (just this question; the picker stays as it was) and **Switch to Auto**.
- A smaller model than the one the question needs always fits, so it is never blocked here.
- If the scoring call fails, the budget is priced on the chosen model and nothing is blocked.

Measured on this POC (a fresh chat, about 9K tokens of instructions and tools):

| Question | Sized as | Budget | Fast | Balanced | Deep |
|---|---|---|---|---|---|
| "hi" | greeting, Fast | $0.01 | runs, $0.0013 | blocked, ~$0.03 | blocked, ~$0.06 |
| "Where is the bottleneck? Show WIP by step" | lookup, Balanced | $0.13 | allowed | runs, $0.04 | blocked, ~$0.20 |
| "Why is Gate Litho the bottleneck? Find the root cause …" | root cause, Deep | $0.57 | allowed | allowed | runs, $0.29 |

The question is scored again each time it is sent, so "Ask with …" can show a slightly different budget from the card (the bottleneck question was $0.13 on the card and $0.10 when re-asked).

**During the answer: an error, never a shortened answer.**
- Before every model call, the app estimates that call: the chat read from cache, the new tokens written, and a typical reply.
- If spent plus that estimate would exceed the budget, the app makes no call and shows an amber card, "This question needs more than its budget", with what was spent, plus **Retry with $X** and, below Deep, **Retry on Deep**.
- The app never lowers a call's output limit and never asks Claude to hurry.
- A call that has already started always finishes. If that final call completes the answer but ends a little over, the answer is shown and the cost line says by how much.

**LiteLLM.**
- Every call carries the tags `question:<id>` and `budget:<usd>` (plus `tier:`), so Logs show budget against spend per question.
- `npm run gateway` sets a **daily limit on the POC's key**: `POC_DAILY_BUDGET`, default $20, reset every day. Past it, LiteLLM refuses the call and the app says so plainly.
- LiteLLM doesn't enforce each question's budget itself, because the app would need LiteLLM's master key to do that.

## The MCP server's tools

`describe_schema`, `get_fab_overview`, `get_wip_by_step`, `get_wip_lots`, `get_lot_details`,
`get_equipment_status`, `get_downtime_pareto`, `get_yield_trend`, `get_throughput`, `get_holds`,
`get_defects`, plus `run_sql`. `run_sql` accepts one read-only SELECT. The database is opened
read-only, and a guard rejects writes, multiple statements, PRAGMA and ATTACH.

The protocol matches FabOrchestrator's on-the-fly MCP runtimes: `initialize`, `tools/list` and
`tools/call` over HTTP POST, with an `Mcp-Session-Id` header and an optional Bearer token
(`MCP_BEARER_TOKEN`). So `http://127.0.0.1:3333/mcp` *should* register in FabOrchestrator →
Admin → MCP as is; that hasn't been tried yet. To point it at a real Opcenter database, swap
`node:sqlite` in `src/mcp/` for `mssql`, as `copy1/lambda/mcp-onthefly/runtime-mssql` does, and
rewrite the curated SQL for the Opcenter schema.

## Layout

| Path | What lives there |
|---|---|
| `src/db/` | Schema with column descriptions, and the deterministic synthetic-data seed |
| `src/mcp/` | MCP server, the tool catalogue both modes share (`catalog.ts`), curated tools and the read-only SQL guard |
| `src/agent/` | Request handler (`app.ts`), local server, agent loop, fab tool sources (MCP client or built-in, `fab-source.ts`), LLM client (same gateway switch as FO's `llm-gateway.ts`), system prompt, conversation store |
| `src/db/pg.ts` | Postgres for chats, files and Stop when deployed; creates its tables on first use |
| `src/vercel/entry.ts`, `scripts/build-vercel.ts` | The Vercel function and the build that bundles it with the database and static files |
| `data/conversations/` | One JSON file per chat: what the model sees (`messages`, thinking blocks kept) and what the page drew (`turns`). A reload, a click away to a dashboard, or a server restart brings the chat back; the chat id is in the URL (`?c=…`) |
| `src/artifacts/` | Spec schemas and data resolver; renderers for the dashboard (Chart.js, inlined), PPTX (pptxgenjs, native charts) and XLSX (exceljs); artifact store (files or Postgres) and refresh |
| `public/` | Chat page |
| `output/<id>/` | Each artifact: the file, `spec.json` (to rebuild it) and `meta.json` (the MCP calls it used) |

## Not in this POC (yet)

No login or roles (every chat is visible to anyone who can reach the app; on Vercel,
the sign-in page with the team password `APP_PASSWORD` keeps out people without it; there are no per-person accounts), one MCP server, no
scheduled refresh, alerts or approval flow, and no KPI verification step like FabInsight's
compiler. Bound queries make most of that unnecessary for numbers, but insights text is still
written by the model.

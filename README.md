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
 Agent web app  ── src/agent/server.ts, agent.ts ───────► Claude (Messages API, streamed,
     │  MCP client (official SDK)                          through llmgate, the team's LiteLLM)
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
copy .env.example .env      # then put your llmgate key in ANTHROPIC_API_KEY
npm run dev                 # seeds data/fab.db if missing, starts MCP (:3333) + app (:3100)
```

Open http://127.0.0.1:3100.

To reuse an existing env file instead of copying keys, point `POC_ENV_FILE` at it. You can do
this in `.env` or in the shell. Values already set are never overridden.

### Where Claude calls go: llmgate (current setup)

Every Claude call in the POC is made by one function, `createLlm()` in `src/agent/llm.ts`. That covers the answers,
the Auto judge and the experiment scripts. They all go to **llmgate**, the team's LiteLLM gateway, set by two lines in `.env`:

```
ANTHROPIC_BASE_URL=https://<llmgate address>
ANTHROPIC_API_KEY=<your llmgate key>
```

This is the same as `Anthropic(base_url="https://<llmgate address>", api_key="<your key>")`; the SDK adds
`/v1/messages`. Each call carries the LiteLLM tags `agent:fabinsight-poc` and `conversation:<chat id>` (answers also
`tier:…`, the judge `purpose:model-select`), so llmgate's spend logs can tell the POC's calls apart. The key's spending
limit is set in llmgate, not in this app.

To check the key works (PowerShell, with the two values set in the shell):

```powershell
$body = '{"model":"claude-haiku-5-5","max_tokens":50,"messages":[{"role":"user","content":"Say hello"}]}'
Invoke-RestMethod "$env:ANTHROPIC_BASE_URL/v1/messages" -Method Post -Headers @{ "x-api-key" = $env:ANTHROPIC_API_KEY; "anthropic-version" = "2023-06-01" } -ContentType "application/json" -Body $body
```

While `ANTHROPIC_BASE_URL` is set, `LLM_GATEWAY_URL` below is ignored. With `ANTHROPIC_BASE_URL` empty, calls go to the
local gateway if `LLM_GATEWAY_URL` is set, otherwise straight to Anthropic with an Anthropic key in `ANTHROPIC_API_KEY`.

### The POC's own local LiteLLM gateway (earlier setup)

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
- It needs an Anthropic key (not the llmgate key) in `ANTHROPIC_API_KEY`, and `ANTHROPIC_BASE_URL` left empty.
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

1. In Vercel: **Add New → Project → Import** the GitHub repo `fabinsight-poc` (let Vercel's GitHub app see it). Framework preset **Other**; leave the build command and output directory at their defaults. `npm run build` writes Vercel's final output itself.
2. **Settings → Environment Variables:**
   - `ANTHROPIC_BASE_URL` = `https://<llmgate address>` and `ANTHROPIC_API_KEY` = your llmgate key: required, so the deployment's calls go through llmgate too. Set both together: llmgate refuses an Anthropic key, and Anthropic refuses an llmgate key.
   - `APP_PASSWORD`: required. The team password: people enter it on the sign-in page (`/login`) and stay signed in on that browser for 7 days (an HttpOnly cookie; Sign out is at the foot of the sidebar). Changing it signs everyone out. Until it is set, the deployment answers only "locked", so a fresh deployment is never open to anyone with the link (`APP_PUBLIC=1` opens it without a password). Scripts sign in the same way: `POST /api/login` with `{"password": …}`, then send the cookie it sets.
   - Optional: the `POC_*` model and budget settings from `.env.example`. Set `FUNCTION_MAX_DURATION=800` on a Pro plan to let one answer run up to 800 s (Hobby allows 300).
3. **Storage → Create → Neon (Postgres) → connect it to the project.** This adds `DATABASE_URL`. The app creates its tables (`fabinsight_conversations`, `fabinsight_artifacts`) on first use.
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

## What it answers

The app answers questions about the fab, MES and manufacturing, everyday work help that is only lightly related (an email about late lots, an Excel formula, a unit conversion), and greetings. A message that clearly has nothing to do with the fab or with work gets a short reply from the app, which repeats the key part of the message ("joke" for "tell me a joke") and shows its off-topic score out of 10, and **no answering model is called**. In doubt, the question goes through.

The check comes first, before a model is picked (as below since 29 December 2026). The fine-tuned model scores how off topic the message is, out of 10, inside the app and with no LLM. A message with several requests also has each part scored by itself: its sentences, and what commas, "and", "also" and the like join.

| Off-topic score | What happens |
|---|---|
| **Below 7** | A small Haiku call checks it (about $0.00013, usually under a second and a half), while the AI judge sizes the question up. If Haiku lets it through, it goes on to picking a model, then the answer. |
| **7 to 9**, or the parts disagree (one is work, another isn't) | Haiku checks it first. The AI judge is only called if it goes on. |
| **9 or more**, with no part that reads like work | At the start of a chat: turned away with the score, and no LLM is called. Later in a chat: Haiku checks it first, with the questions before it. |

- **Why Haiku checks the low scores too:** one fab word can fool the fine-tuned model. "The yield sign on my street is broken, who won the match" gets 1.7, so it used to get the "Which model?" card, and only the answering model turned it down. Now nothing about models is shown until Haiku has let the message through.
- **Why Haiku checks everything later in a chat:** the fine-tuned model scores a message by itself, and a short follow-up says nothing about its subject. "Use blue and gold", after a slide deck, gets 9 or more. Only Haiku sees the questions before it.
- **What Haiku can say:**
  - **It is work, or can't tell:** the question goes on.
  - **It has nothing to do with work:** turned away, with the score and a note that Haiku checked it too. The score is left out when it is below 7, as it says the opposite. That is the end of it: until 29 December 2026 some of these replies had a button, **This is work-related**, that sent the message on.
  - **Half and half:** "what's the WIP status and give me a movie suggestion" gets a reply that names the part it can't help with and offers to answer the rest, with **Yes** and **No** (typing them works too). After Yes, only the work part goes on: to the model choice, to the answer and to later follow-ups. The parts must be the message's own words, or the question goes on whole.
- **Why the parts are scored too:** the whole message hides them. That example gets 6.7, but its halves get 0.2 and 9.7. Of 150 half-and-half test messages, 58 score 7 or more as a whole, and 32 of those score 9 or more, so the work in them would be lost. With the parts, 137 go to Haiku first, 9 count as work and 4 are turned away. Of 1,139 real MES questions, 1,124 count as work, 13 go to Haiku first and 2 are turned away.
- **When Haiku gives no answer** (or the AI judge is off, `POC_SELECTOR=model`), only a first message at 9 or more is turned away. Everything else goes on, and the answering model's own instructions turn away what isn't about work.
- **The AI judge** is called once, and not at all for a message from 7 that is turned away. Below 7 it runs beside Haiku's check to save time, so when Haiku turns such a message away, that one call (about $0.00015) is wasted. Picking a model in the menu makes no difference to the check. A question that got through is not checked again when it is retried in the same chat.
- **`POC_TOPIC_CHECK=judge`** asks Haiku about a first message at 9 or more too. `POC_SELECTOR=llm` always does, as the fine-tuned model doesn't run there.
- **How often Haiku is right** (29 December 2026, 445 labelled messages at 7 to 9 or with parts that disagree): it asked Yes / No on 169 of 172 half-and-half ones, stopped 149 of 150 unrelated ones, and let 113 of 123 work ones go on. Of the other 10 work ones, 6 were turned away and 4 were wrongly split in two, mostly by taking background for a second request ("cricket final is on sunday and 11 of my 14 operators want that shift off. fair way to decide?"). A quarter of the messages had been used to train the fine-tuned model, not Haiku. The fine-tuned model alone, on 450 other messages, turned away or asked about 187 of 200 unrelated ones and 7 of 250 work ones.
- **And below 7** (the same day, 422 more messages, nearly all the real ones being there): all 190 real MES questions went on, as did 101 of 105 other work messages. Of the other 4, 2 were turned away ("is a rocket faster than a hot lot") and 2 were wrongly split in two. It stopped 103 of 107 unrelated messages that the fine-tuned model had taken for work, and asked Yes / No on all 20 half-and-half ones. It usually takes 1.1 seconds, and took 2.5 at the slowest.
- **And at 9 or more** (31 messages picked because they used to be turned away at once): 15 of 17 playful follow-ups went on ("whats the moral of the story" was turned away and one was split in two), all 5 changes of subject were turned away, and all 9 half-and-half messages joined by a comma got Yes / No.
- **A fab word used about something else** ("why is the lots in the garage dry") scores close to 0, as the fine-tuned model goes by the words, so it is Haiku that has to tell. Since 29 December 2026 its instructions say that such a word proves nothing by itself. With them, on 326 messages, it stopped all 60 everyday ones with a fab word, 30 of them again after MES questions, and let all 100 real MES questions, all 36 follow-ups and 77 of 80 other work ones go on. Of the other 3, 2 were turned away ("our plant packs rice, how do i calculate yield") and 1 was wrongly split in two. All 20 half-and-half ones got Yes / No. The three tests above are from before that.
- **Jokes and small personal chat** ("tell me a joke", "are you single") and insults count as unrelated. Greetings and thanks don't.
- **What gets past it:** the answering model has the same rule in its instructions. It answers the work part of a message that mixes the two.
- **If the check can't run,** the question goes through. `POC_TOPIC_CHECK=off` switches the check off; the rule in the instructions stays.

The code is in [src/agent/topic.ts](src/agent/topic.ts); [docs/fine-tuned-model-explained.md](docs/fine-tuned-model-explained.md#is-it-about-work-at-all) explains the fine-tuned model's part.

## Which model answers (per question)

Before each answer, two methods read the question, plus the last 3 questions so they understand follow-ups, and each picks a tier: one small Haiku 5.5 call (the "AI judge") and a fine-tuned model inside the app. **If they pick the same tier, its model answers. If they differ, or the fine-tuned model isn't sure, the app asks you which of two to use.** The whole answer then runs on that model. The model never changes partway through an answer, which would drop its earlier reasoning and restart the prompt cache.

| Tier | Model and effort | Typical questions |
|---|---|---|
| Fast (`lookup`) | Haiku 5.5, medium | One fact or a short list: "how many lots are on hold", "which tools are down" |
| Balanced (`standard`) | Sonnet 5.5, medium | Comparisons, a few tools combined, the bottleneck, an Excel export, most dashboards and decks |
| Deep (`deep`) | Opus 5.5, high | Most why / root-cause questions, work on long documents, building something and putting it live, and the biggest jobs (long decks, many-part investigations) |
| Fable (`fable`) | Fable 5.2, high | Only when you pick it: Auto never does. Anthropic's most capable model, at about twice Opus 5.5's price |

- The picker next to Send says **Auto**, or fixes a tier for the next questions. Each answer starts with a line naming its model, its effort and why it was chosen. A fixed tier that would cost more than the question's budget is blocked before anything is sent (see the next section). Fable is the exception: picking it sets the budget from what the question costs on Fable, because against a budget sized for Fast, Balanced or Deep it would nearly always be blocked.
- **Two methods, every question (the default, `POC_SELECTOR=both`, since 24 December 2026):**
  - **The AI judge** is the Haiku call, about $0.00015 a question. **The fine-tuned model** is small next to an LLM (bge-base, 111 MB), trained on about 22,200 questions with the judge's own scores: FAB-7, other sites' MES, MES developers' questions, and general ones only lightly related to MES. It runs inside the app with no model call, in about 80–100 ms. It goes first, as it also says whether the question is about work ([above](#what-it-answers)); the judge is called only if the question gets through.
  - **They agree:** that model answers. The model line says "(AI judge and fine-tuned model agree)", and the budget comes from the judge's scores.
  - **They agree, but the fine-tuned model isn't sure** (since 28 December 2026): when it gives another tier at least a 30% chance (`POC_ASK_WHEN_AGREED_FROM`), the card asks here too. Two methods can agree on the same wrong model, and this catches some of those.
  - **They differ:** nothing is sent. A card in the chat asks which of the two to use and says whose pick each one is; the judge's is highlighted, as it is right more often. The answer runs on your pick, with its budget priced on it. You can also type the name ("Balanced", "Sonnet"). Counting both kinds of card, the app asked on 28% of 300 new MES prompts.
  - **It never asks** when you picked a model yourself, or on a retry with a budget you set (then the judge's pick stands).
  - **How often it is right:** 89.7% on 300 new MES prompts, if people pick the right one on the card (83.3% with the rules before 28 December 2026). On a separate file of 1,700 prompts, labelled by someone else, it is 98.5% (91.4% before), but the rules were tuned on part of that file, so expect the lower figure. Most of what is wrong goes to a bigger model than needed. AI labellers decided the right answers for the 300, and nobody has checked them yet.
  - **Only one answers:** it decides alone. The judge is out when it timed out (8 seconds), is unavailable or rate-limited, its budget or credit is used up, or its key was refused; the fine-tuned model then decides for the next minute, before the judge is asked again. The model is out when it can't load or run, or takes over 8 seconds (a fresh server needs a few seconds to load it). If neither can answer, the default model does (`POC_MODEL` / `POC_EFFORT`).
  - **The fine-tuned model alone also asks when it isn't sure:** when it gives another tier at least a 10% chance (`POC_ASK_FROM`), on about 1 MES question in 6. Its Fast picks become Balanced while the judge is down, because the judge and Fast both run on Haiku 5.5, so Haiku is probably down too.
  - **One retry.** A brief outage (server error, overloaded) gets one retry; a rate limit or a spent budget doesn't.
  - **Other settings:** `POC_SELECTOR=llm` is the judge alone (on failure, the default model answers). `POC_SELECTOR=model` is the fine-tuned model alone.
  - **Retired:** until 24 December 2026 the judge's pick always won, and an admin page (`/admin`) could switch the judge off; both are gone, and `ADMIN_PASSWORD` is no longer used. `POC_SELECTOR=llm-then-model`, the old name, now means `both`. The word rules, the backup until 10 December 2026, are gone too: `llm-then-rules` and `rules` mean `both` and `model`, with a warning in the log.
- **How well the model matches the judge:** on questions it had never trained on, it picked the same tier as the judge's majority answer (three runs) on 88% of 808 MES questions, 81% of 317 general ones, and 89% of 856 questions from earlier rounds. The judge agrees with itself 96–98% of the time, so that is the ceiling. [docs/fine-tuned-model-explained.md](docs/fine-tuned-model-explained.md) explains how the model works and was trained; [docs/fine-tuning-experiment.md](docs/fine-tuning-experiment.md) has the experiment and its numbers; `npm run auto-eval:tuned` checks it again.
- **Background:** the retired rules are explained in [docs/word-rules-explained.md](docs/word-rules-explained.md) and tested in [docs/auto-without-judge.md](docs/auto-without-judge.md). An embeddings experiment that didn't beat them is in [docs/embeddings-experiment.md](docs/embeddings-experiment.md). Other ways to choose the model are compared in [docs/auto-methods-compared.md](docs/auto-methods-compared.md), and LiteLLM's own Auto Router is compared with the AI judge in [docs/litellm-smart-router.md](docs/litellm-smart-router.md).
- In LiteLLM's Logs, every answer call carries the tag `tier:lookup|standard|deep|fable`, the choosing call carries `purpose:model-select`, and the topic check `purpose:topic-check`. Spend per tier is visible there.
- Settings: `POC_AUTO_MODEL=off` disables automatic choice. `POC_MODEL_LOOKUP|STANDARD|DEEP|FABLE` and `POC_EFFORT_LOOKUP|STANDARD|DEEP|FABLE` change a tier. `POC_SELECTOR_MODEL` changes the model that chooses.

## Budget per question

Every question gets a dollar budget before the first model call ([src/agent/budget.ts](src/agent/budget.ts)). The budget comes from the **prompt only**: its complexity, the chat's size and the kind of request. The model in the picker never changes it.

**Five dimensions.** The same Haiku call that picks the model (or the fine-tuned model, when it decides alone) scores four of them from 1 to 5. The app measures the fifth.

| Dimension | How | Weight |
|---|---|---|
| Reasoning complexity | judged | 0.30 |
| Task complexity (subtasks / data lookups) | judged | 0.25 |
| Output complexity (fact, table, dashboard / Excel, deck) | judged | 0.20 |
| Context dependency (relies on earlier answers) | judged; counts only for a real follow-up (4 or 5), otherwise as 1 | 0.15 |
| Input size | measured (question tokens) | 0.10 |

The weighted score names the tier the question **needs**: below 1.8 is Fast, 3.0 or more is Deep, and anything between is Balanced. Two kinds of work are Deep from 2.2: work on a long document, and building something and putting it live. They need the strongest model but score low, because they read little fab data. On Auto, that tier also answers. (Deep started at 3.4 from 15 December 2026 and at 3.1 from 23 to 28 December. Both sent too much planning and review work to Balanced. Until 28 December a root-cause question was Deep from 2.6, which sent simple "which step is slowest?" questions to Deep.)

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
| document (read, compare or write a long document) | 1 | 6,000 |
| config (set up or check one configuration, without putting it live) | 2 | 1,500 |
| rollout (build or change something and also put it live) | 4 | 2,500 |

Only the AI judge names the last three. The fine-tuned model was trained before they existed, so it uses the other seven.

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
- Through llmgate, the key's spending limit is whatever llmgate's admin set on it. Past it, llmgate refuses the call and the app says so plainly.
- With the local gateway instead, `npm run gateway` sets a **daily limit on the POC's key**: `POC_DAILY_BUDGET`, default $20, reset every day.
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
| `src/agent/` | Request handler (`app.ts`), local server, agent loop, fab tool sources (MCP client or built-in, `fab-source.ts`), LLM client (`llm.ts`: llmgate, the local gateway or Anthropic directly), system prompt, conversation store |
| `src/db/pg.ts` | Postgres for chats, files and Stop when deployed; creates its tables on first use |
| `src/vercel/entry.ts`, `scripts/build-vercel.ts` | The Vercel function and the build that bundles it with the database and static files |
| `data/conversations/` | One JSON file per chat: what the model sees (`messages`, thinking blocks kept) and what the page drew (`turns`). A reload, a click away to a dashboard, or a server restart brings the chat back; the chat id is in the URL (`?c=…`) |
| `src/artifacts/` | Spec schemas and data resolver; renderers for the dashboard (Chart.js, inlined), PPTX (pptxgenjs, native charts) and XLSX (exceljs); artifact store (files or Postgres) and refresh |
| `public/` | Chat page |
| `test/`, `scripts/auto-eval*.ts` | `npm test`: the fine-tuned model, the "which model?" question, the `POC_SELECTOR` setting and the retired word rules. `npm run auto-eval:tuned`: the fine-tuned model on 386 test questions, beside the retired rules. `npm run auto-eval`: the rules compared with the Haiku call's saved scores on 597 fab questions (`test/auto-eval/`). `npm run auto-eval:embed`: the embeddings experiment |
| `models/fine-tuned-bge-base/` | The fine-tuned model Auto uses beside the AI judge (111 MB, in two parts because GitHub takes files up to 100 MB), run by `src/agent/model-select-tuned.ts` |
| `output/<id>/` | Each artifact: the file, `spec.json` (to rebuild it) and `meta.json` (the MCP calls it used) |

## Not in this POC (yet)

No login or roles (every chat is visible to anyone who can reach the app; on Vercel,
the sign-in page with the team password `APP_PASSWORD` keeps out people without it; there are no per-person accounts), one MCP server, no
scheduled refresh, alerts or approval flow, and no KPI verification step like FabInsight's
compiler. Bound queries make most of that unnecessary for numbers, but insights text is still
written by the model.

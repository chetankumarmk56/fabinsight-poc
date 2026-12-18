# LiteLLM's Auto Router, compared with our AI judge

*8 December 2026, updated 9 December. LiteLLM 1.106.2.*

LiteLLM, the gateway FabInsight already runs, can choose a model by itself. The feature is called an **Auto Router**. We created one, named `smart_router`, and compared its choices with those of FabInsight's **AI judge** (the Haiku 5.5 call that sizes up each question).

> **Decision, 9 December:** we won't use `smart_router` to choose models, and it has been removed from LiteLLM, along with the two file changes it needed. FabInsight keeps its own Auto. This document is the record of what was tried, so "now" in it means before the removal.

This document covers what we set up, how `smart_router` decides, and how its choices compare.

> **Tuned on 9 December, before it was removed:** `smart_router` was given fab words and new points. It matched the judge on **82%** of everyday questions that weren't used for tuning, up from 47%. See [The tuned version](#the-tuned-version-9-december). Everything else here describes LiteLLM's default words, unless it says otherwise.

## In short

With LiteLLM's default words:

- **They agree on 256 of 597 saved questions (43%).** On 340, `smart_router` chose a smaller model than the judge. On 1, it chose a bigger one.
- **It behaves almost like "always use Haiku".** It sent 591 of the 597 questions to Haiku.
- **It never chose Opus**, which the judge wanted for 115 questions. All 115 went to Haiku.

| Model | AI judge | smart_router |
|---|---|---|
| Haiku 5.5 | 252 | **591** |
| Sonnet 5.5 | 230 | **6** |
| Opus 5.5 | 115 | **0** |

**Recommendation:** keep FabInsight's own Auto. With the default words, `smart_router` looks for programming words, and fab questions rarely contain any. The tuned version is much better, but still behind FabInsight's own word rules (82% against 90% on the same 153 questions).

## What was set up

`smart_router` is a made-up model name. An app calls it like any model, and LiteLLM decides which real model answers. FabInsight does **not** use it: the app still chooses with its own Auto.

| Setting | Value |
|---|---|
| Classifier (what does the sorting) | **Heuristics**, Rule-based |
| How often to classify | Every request |
| Default model | Sonnet 5.5 |

| LiteLLM's level | Name we gave it | Model |
|---|---|---|
| SIMPLE | Fast | Haiku 5.5 |
| MEDIUM | Balanced | Sonnet 5.5 |
| COMPLEX | Deep | Opus 5.5 |
| REASONING | Deep reasoning | Opus 5.5, high effort |

Two files were changed to make this possible. Both changes were undone on 9 December, and a router would need them again:
- [litellm/config.yaml](../litellm/config.yaml) listed Haiku, Sonnet and Opus in a `model_list`, because a router can only choose from models LiteLLM knows.
- [litellm/docker-compose.yml](../litellm/docker-compose.yml) had `STORE_MODEL_IN_DB: "True"`, so that LiteLLM could save a router made on its screens. Without it, saving fails with "Set STORE_MODEL_IN_DB='True' in your env".

**To see it or change it:**
1. Open http://127.0.0.1:4100/ui and sign in as `admin`, with `LITELLM_MASTER_KEY` from `litellm/.env.litellm`.
2. Go to **Models + Endpoints**, then the **Auto-Routers** tab.

**To try a question for free:** the form for adding a router has a **Test Routing** button. With Heuristics it shows the model it would choose, and why, without sending the question to any model.

## How smart_router decides

```
 a request for "smart_router"
        │
        ▼
 1. take the newest question only
        ▼
 2. add up points for certain words and for length
        ▼
 3. the total picks the level: Fast · Balanced · Deep · Deep reasoning
        ▼
 4. swap in that level's model, send the question, log the reason
```

No AI is involved in steps 1 to 3, and they take less than a millisecond.

### Step 1: the newest question only

With Heuristics, only the newest question is scored. Earlier questions and the app's instructions don't count. So "why is it lower?" is judged on its own, without knowing what "it" is.

### Step 2: the points

| What it looks for | Points |
|---|---|
| A short question (under 60 characters) | −0.10 |
| A very long question (over about 1,600 characters) | +0.10 |
| Code words | 1 word +0.15; 2 or more +0.30 |
| Thinking phrases | 1 phrase +0.175; 2 or more +0.25 |
| Technical words | 1 word 0; 2 or 3 words +0.125; 4 or more +0.25 |
| Simple words | any −0.05 |
| Steps: "first … then", "step 1", "1. ", "a) " | +0.015 |
| More than 3 question marks | +0.01 |

**The full word lists**, as installed:

| List | Words |
|---|---|
| **Code** (45) | function, class, def, const, let, var, import, export, return, async, await, try, catch, exception, error, debug, api, endpoint, request, response, database, sql, query, schema, algorithm, implement, refactor, optimize, python, javascript, typescript, java, rust, golang, react, vue, angular, node, docker, kubernetes, git, commit, merge, branch, pull request |
| **Thinking** (19) | step by step, think through, let's think, reason through, analyze this, break down, explain your reasoning, show your work, chain of thought, think carefully, consider all, evaluate, pros and cons, compare and contrast, weigh the options, logical, deduce, infer, conclude |
| **Technical** (28) | architecture, distributed, scalable, microservice, machine learning, neural network, deep learning, encryption, authentication, authorization, performance, latency, throughput, benchmark, concurrency, parallel, threading, memory, cpu, gpu, optimization, protocol, tcp, http, grpc, websocket, container, orchestration |
| **Simple** (26) | what is, what's, define, definition of, who is, who was, when did, when was, where is, where was, how many, how much, yes or no, true or false, simple, brief, short, quick, hello, hi, hey, thanks, thank you, goodbye, bye, okay |

"Why", "root cause", "compare", "yield", "dashboard", "slides" and "forecast" are on none of them.

### Step 3: from points to a model

| Total points | Level | Model |
|---|---|---|
| below 0.15 | Fast | Haiku 5.5 |
| 0.15 up to 0.35 | Balanced | Sonnet 5.5 |
| 0.35 up to 0.60 | Deep | Opus 5.5 |
| 0.60 or more | Deep reasoning | Opus 5.5, high effort |

**Two exceptions:**
- Two or more thinking phrases go straight to Deep reasoning, if the total is at least 0.15.
- Typing `LITELLM ESCALATE` in a question moves it up one level.

### Worked examples

| Question | How the points add up | Result |
|---|---|---|
| Why did probe yield dip last week? | short −0.10 | −0.10 → **Fast** |
| How many lots are on hold right now? | short −0.10, "how many" −0.05 | −0.15 → **Fast** |
| Export all open holds to Excel | short −0.10, "export" +0.15 | 0.05 → **Fast** |
| Write a SQL query to count lots per status | short −0.10, "sql" and "query" +0.30 | 0.20 → **Balanced** |
| Think step by step and evaluate the pros and cons of moving the PM on SCN01, given throughput and latency | 3 thinking phrases +0.25, 2 technical words +0.125 | 0.375 → **Deep reasoning** (2 or more thinking phrases) |

## The comparison with the AI judge

### How it was measured

- **The questions:** the 597 fab questions the AI judge had already scored, in [test/auto-eval/](../test/auto-eval/). 99 of them are follow-ups.
- **The judge's choices:** its saved scores, turned into a model the same way the app does it.
- **smart_router's choices:** LiteLLM's own routing code from the installed version, run with the saved `smart_router` settings. The network was blocked, so no model could be called.
- **Matching the levels:** Fast is Haiku, Balanced is Sonnet, and Deep and Deep reasoning are both Opus.

Every question, with both choices and both reasons, is in [smart-router-results.xlsx](smart-router-results.xlsx).

### By question set

| Set | Questions | Judge: Haiku / Sonnet / Opus | smart_router: Haiku / Sonnet / Opus | Same model |
|---|---|---|---|---|
| Fresh everyday | 100 | 51 / 34 / 15 | 98 / 2 / 0 | **51%** |
| Held-out | 53 | 20 / 23 / 10 | 52 / 1 / 0 | **40%** |
| Tricky meaning | 40 | 13 / 12 / 15 | 40 / 0 / 0 | **33%** |
| Tuning | 320 | 134 / 126 / 60 | 317 / 3 / 0 | **43%** |
| Training | 84 | 34 / 35 / 15 | 84 / 0 / 0 | **40%** |
| **All** | **597** | **252 / 230 / 115** | **591 / 6 / 0** | **43%** |

The set names come from earlier work on FabInsight's own word rules. `smart_router` wasn't tuned on any of them, so every row is a fair test of it.

For scale, when the judge scored 137 of these questions a second time, it agreed with itself 97% of the time.

### By kind of question

| Kind | Questions | Judge: Haiku / Sonnet / Opus | smart_router: Haiku / Sonnet / Opus | Same model |
|---|---|---|---|---|
| Greeting | 40 | 40 / 0 / 0 | 40 / 0 / 0 | **100%** |
| Lookup | 253 | 208 / 45 / 0 | 250 / 3 / 0 | **83%** |
| Excel export | 45 | 4 / 40 / 1 | 43 / 2 / 0 | 13% |
| Analysis | 92 | 0 / 81 / 11 | 91 / 1 / 0 | 1% |
| Dashboard | 41 | 0 / 36 / 5 | 41 / 0 / 0 | 0% |
| Root cause | 95 | 0 / 23 / 72 | 95 / 0 / 0 | 0% |
| Slide deck | 31 | 0 / 5 / 26 | 31 / 0 / 0 | 0% |

Greetings and lookups match because Haiku is the right choice for most of them, and `smart_router` chooses Haiku for nearly everything.

### Side by side

| Question | AI judge, and its reason | smart_router, and its reason |
|---|---|---|
| how many lots on hold right now? | Haiku: a single count | Haiku (−0.15): short, "how many" |
| export the current hold list to excel | Sonnet: pull the list and write an Excel file | Haiku (0.05): short, "export" |
| compare probe yield MCU-40LP vs RF-65 over the last 4 weeks | Sonnet: two products over four weeks, with explanation and tables | Haiku (−0.10): short |
| make me a dashboard for WIP and holds | Sonnet: build a dashboard from MES data | Haiku (−0.10): short |
| why did yield drop on PMIC-180 last week? | Opus: look across yield, defects, equipment and lots | Haiku (−0.10): short |
| make a ppt summarizing this week's fab performance for the Monday ops review | Opus: a deck from WIP, yield, downtime and throughput data | Haiku (0.00): noticed nothing |
| forecast wafer outs for next week based on current WIP | Opus: needs throughput history and cycle times | Haiku (−0.10): short |
| export operator activity for this week to excel so I can do the shift report | Sonnet: an Excel export for the shift report | Sonnet (0.15): "export" |
| Can you pull up all the holds with reason engineering request that have been open for more than 3 days?… | Haiku: filter and list the holds | Sonnet (0.15): "request", a code word |

The two exports show how thin the line is. Both contain "export" (+0.15). The first is under 60 characters, so it loses 0.10 and stays on Haiku. The second is longer, keeps its 0.15 and goes to Sonnet. The length decided, not the work involved.

### Why they differ

- **The words don't fit.** 570 of the 597 questions contained nothing that adds points.
- **Fab questions are short.** 480 of the 597 are under 60 characters, so they start at −0.10. Short doesn't mean easy: "Why did probe yield dip last week?" is 34 characters.
- **Follow-ups lose their meaning.** On the 99 follow-ups, the two agree on 12.

| | AI judge | smart_router (Heuristics) |
|---|---|---|
| How it decides | Reads what the question means and how much work it needs | Counts certain words, and the length |
| Knows the fab | Yes: its instructions describe the fab assistant and its data | No: its words are about programming |
| Follow-up questions | Reads up to 3 earlier questions | Sees the newest one only |
| What it returns | Four scores, the kind of question and a reason; these set the model **and** the question's budget | A level and a model; nothing to size a budget from |
| Time per question | 1–2 seconds | Under 1 ms |
| Cost per 1,000 questions | About $0.15 | Free |
| If Haiku is down | Can't answer | Still decides |

## The tuned version (9 December)

LiteLLM lets you add your own word groups, each with its own points. We added 13 groups of fab words and saved them to `smart_router`. It still makes no model call to decide.

### How well it matches the judge

The words and points came only from the 404 practice questions (tuning and training). The other 193 were kept for the test.

| Set | Questions | Default words | Tuned |
|---|---|---|---|
| Fresh everyday | 100 | 51% | **85%** |
| Held-out | 53 | 40% | **75%** |
| *Both everyday sets* | *153* | *47%* | ***82%*** |
| Tricky meaning | 40 | 33% | **48%** |
| **All test questions** | **193** | **44%** | **75%** |
| Practice questions (not a fair test) | 404 | 42% | 89% |

- **When it differs on the 193:** it chose a smaller model 28 times and a bigger one 21 times.
- **Follow-ups are still the weak spot:** it matched 14 of the 24 in the test, up from 2, because it still sees only the newest question.
- **Across all 597** it now chooses Haiku 267 times, Sonnet 226 and Opus 104. The judge chose 252, 230 and 115.

### The word groups

| Group | Points | Words |
|---|---|---|
| cause | 1.000 | root cause, cause(d/s), causing, driving, behind, investigate, diagnose, dig in, dig into, drill into, drill down, went wrong, wrong with, killing, hurting, responsible for, source of, main source, culprit, "what happened?", what happened around/on/at/then, came from, coming from, in common, common thread, led to, triggered, what changed, changed on, slowing it, the problem, "'s off with", look into, get to the bottom, track down, figure out, work out, find out, making the, did they go |
| slides | 0.783 | slide(s), deck, presentation, presenting, powerpoint, ppt, pptx |
| decide | 0.732 | should we, should maintenance, what should, where should, expedite, prioritise, focus, recommend, big picture |
| why | 0.585 | why, how come, what made, what explains, the reason, to blame, going on with, end up with, come from, tied to |
| dashboard | 0.446 | dashboard(s), live view, wallboard, KPI board, big screen, a screen, page I can, tracker |
| followStart | 0.384 | a question that starts with: and, now, same, only, just, sort, add, which of, by, how about, what about, yes, go ahead, break it, explain the, is it, any below, which is, which one, which reason, compare with, compare the two, list them |
| compare | 0.350 | compare(d), comparing, comparison, vs, versus, against, better, worse, faster, slower, weakest, strongest, worst, bigger, than the, stack up, keeping up, balanced, stable, difference, relationship, line up with, constraint, bottleneck |
| excel | 0.346 | Excel, xlsx, spreadsheet(s), CSV, export, sheet(s), workbook, a file, raw data |
| chart | 0.345 | chart(s), graph(s), plot, visualise |
| explain | 0.340 | summarise, summary, explain, describe, bullets, tell me what, stands out, KPIs, overall, state of the, state of every, join(s) |
| trend | 0.309 | trend(s), trending, getting, improved, improving, week over week, growing, forecast, outlook, will we, going to hit, at the current rate, impact, what would happen, what if, how did this, how are we doing, at risk, stays down, holding up |
| pointsBack | 0.174 | them, those, they, its, it, their, that, there, the two, for both |
| areas | 0.001 | data areas: WIP, holds, tools, yield, defects, throughput. The tuning found these tell it almost nothing, so they barely count |

A group's points count once, however many of its words appear.

**Also changed:**
- A short question now loses 0.146 (was 0.10), and a very long one gains 0.146.
- LiteLLM's "simple" words no longer count. Its code, thinking and technical words still do, with the same points as before.

| Total points | Level | Model |
|---|---|---|
| below 0.064 | Fast | Haiku 5.5 |
| 0.064 up to 0.624 | Balanced | Sonnet 5.5 |
| 0.624 up to 2.624 | Deep | Opus 5.5 |
| 2.624 or more, or two thinking phrases with at least 0.064 | Deep reasoning | Opus 5.5, high effort |

| Question | How the points add up | Result | Judge |
|---|---|---|---|
| List the open holds | short −0.146 | −0.145 → **Fast** | Haiku |
| Compare throughput this week vs last week | short −0.146, compare +0.350 | 0.204 → **Balanced** | Sonnet |
| dashboard for the etch area pls | short −0.146, dashboard +0.446 | 0.300 → **Balanced** | Sonnet |
| Investigate why ETC03 keeps going down | short −0.146, cause +1.000, why +0.585 | 1.439 → **Deep** | Opus |
| why is the line so slow today | short −0.146, why +0.585 | 0.439 → **Balanced** | Opus (a miss) |

### Good to know

- **It now chooses Opus**, so those calls fail for as long as Opus is blocked (see the next section).
- **It is tuned for fab questions.** For another kind of app, the words would need changing.
- **LiteLLM's free version allows one router with custom scoring.** This is that one.
- **The settings lived in LiteLLM's database** and went with the router. A copy is in [smart-router-tuned.json](smart-router-tuned.json). To put it back, redo the two file changes under [What was set up](#what-was-set-up), then add a model named `smart_router` of type `auto_router/complexity_router`, with that file as its `complexity_router_config` and `claude-sonnet-5-5` as its default model.
- [smart-router-results.xlsx](smart-router-results.xlsx) still shows the default words.

## Other things we found

- **Four live test calls** went through `smart_router` before the saved-question comparison. Each went to the model its points predicted: two to Haiku, one to Sonnet, one to Opus. Opus then refused its call (next point).
- **Opus 5.5 was blocked on 8 December.** The Anthropic workspace "Default" had a limit of 0 input tokens per minute for Opus. This affects FabInsight's own Deep answers too, because they use the same key. It is fixed in the Anthropic Console, by raising that workspace's rate limit, not in this project.
- **The router replaces the answer-length limit.** By default it swaps the app's `max_tokens` for the model's maximum (128,000 here). Answers could run longer and cost more. The setting is `max_tokens_from_tier_model`.
- **FabInsight couldn't use it as it stands.** The app calls LiteLLM's `/anthropic` pass-through, which forwards requests unchanged. Using a router would mean changing how the app calls Claude.

## Limits of this comparison

- **The judge is the reference, not the truth.** The numbers show how often the two agree, not which one gives better answers.
- **The questions were written for testing**, by Claude, not collected from real users.
- **Only the Heuristics classifier was compared in full.** Its other version, "Heuristic v2", was also run on the 597 questions. It did no better: 51% on the fresh set and 38% on the held-out set.

## What could be tried next

1. **The LLM classifier.** A model reads the question, as our judge does, so it should match far better. Testing it means sending prompts to a model.
   - LiteLLM can use the tuned words as its backup if that model is down (the "hybrid" classifier). With the network blocked, the words took over on all 53 held-out questions.
2. **FabInsight's word rules as a LiteLLM plug-in.** They match the judge on 90% of the everyday questions and read follow-ups better. It would have to be built.

Neither would give the scores that set each question's budget, so FabInsight's own Auto remains the better fit.

## Sources

- LiteLLM: [auto routing](https://docs.litellm.ai/docs/proxy/auto_routing), [Auto Router setup](https://docs.litellm.ai/docs/auto_router/setup)
- The points, word lists and levels were read from the installed code (`litellm/router_strategy/complexity_router`), because the documentation doesn't spell them all out.
- Related: [auto-methods-compared.md](auto-methods-compared.md) (all the ways to choose a model)

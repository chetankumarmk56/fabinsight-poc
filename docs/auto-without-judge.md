# Auto without the judge: word rules instead of a Haiku call

> **Retired on 10 December 2026.** The app no longer uses the word rules. A fine-tuned model replaced them as the AI judge's backup: see [fine-tuning-experiment.md](fine-tuning-experiment.md). This page is kept as a record.

*3 December 2026, updated 4 December.* Before each answer, **Auto** sizes up the question. Today one Haiku 5.5 call, "the judge", gives four scores from 1 to 5 (reasoning, subtasks, output, context) and names the scenario (greeting, lookup, analysis, root cause, export, dashboard, deck). Those scores pick the model (the tier) *and* set the question's dollar budget.

This change adds a second way to get the same scores: **word rules**, with no model call ([src/agent/model-select-rules.ts](../src/agent/model-select-rules.ts)). They return exactly what the judge returns, so the tier, the budget, the amber cards and the model line all work unchanged.

## In short

Compared with the judge, on questions the rules were never tuned on (numbers as of 4 December):

| | Fresh everyday questions (100) | Held-out questions (53) | Target |
|---|---|---|---|
| Same tier (Fast / Balanced / Deep) | **90%** (90 of 100) | **89%** (47 of 53) | at least 80% |
| Within one tier | **100%** | **100%** | 100% |
| Same scenario | **96%** | **96%** | |
| Misses: rules bigger / smaller | 5 / 5 | 4 / 2 | |
| Budget difference, on average | **$0.031** (the judge's budgets average $0.144) | **$0.043** (judge's average $0.182) | |
| Budget difference where the tier agrees | **$0.006** | **$0.011** | |

| | Rules | The judge |
|---|---|---|
| Time to score a question | **about 5 ms** | 1–2 s |
| Cost to score a question | **$0** | about $0.00015 |

On the 9 Auto picks saved in `data/conversations`, the rules chose the same tier every time. For comparison, the judge scored the same 137 questions twice and agreed with itself on the tier 97% of the time (98% on the held-out part). So about 97% is the best any method could expect to match it.

When the rules disagree, they pick the bigger model about as often as the smaller one (5 and 5 on the fresh set). A bigger model costs more but rarely hurts an answer. A smaller one may give a thinner answer, or stop at its budget.

## 4 December: the word lists extended

The first version of the rules (3 December) was tuned on 84 questions. That was too few to cover the ways people phrase things. On 4 December, the rules were extended using **320 more questions**, written in many styles and scored by the judge. Then they were measured on **100 fresh everyday questions**, written separately by another Claude agent that never saw the rules. The fresh questions were only scored, never studied, so they still give a fair result.

**What was added** (full lists in [word-rules-explained.md](word-rules-explained.md)):

| Kind | Examples now understood |
|---|---|
| Root causes without "why" | "what went wrong", "what's killing yield", "track down the source", "what's to blame", "is it a tool issue", "dig in" |
| Comparisons without "compare" | "lower yield than", "trending up", "the bigger constraint", "worst performer", "is it just one etcher?", "how did this week go" |
| What-if and outlook | "what would happen if…", "are we on track to hit the plan", "at the current rate", "big picture" |
| Recommendations | "what should we do", "where should we focus". Only expedite / prioritise / where-to-focus decisions get Deep; a yes/no "should we…?" stays Balanced. |
| Dashboards, exports, small talk | "a wallboard", "a status board", "a page I can refresh"; "as a sheet", "make me a file"; "are you a bot?", "appreciate it" |
| Lookup shapes | a round-up ("today's KPIs", "a snapshot", "every tool"): Balanced; "which tool had the most…": one value; a query over one table: Fast, across tables: Balanced; "a few slides": a smaller deck |
| Follow-ups | "their" points back; "any of them on hold?" is one value; "any below target?" filters the list |

**Before and after, against the judge:**

| Question set | 3 December rules | 4 December rules |
|---|---|---|
| **Fresh everyday questions (100)**: the fair test | 85% | **90%** (scenario 93% → 96%) |
| Original held-out (53) | 89% | 89% (2 misses fixed, 2 new) |
| Held-out with typos | 87% | 91% |
| Tricky-meaning questions (40) | 35% | 40% |
| *Tuning questions (320): tuned on, not a fair test* | *72%* | *93%* (too-small picks 71 → 5) |
| *Original training (84)* | *98%* | *98%* |

The fresh set's 10 remaining misses:
- 2 "why" questions on the Deep line: the rules give 3.05, the judge 2.80 and 2.95 (see below);
- 2 short decks ("a few slides", "a short powerpoint") the judge called Deep, which the new small-deck rule made Balanced;
- a forecast the judge called Deep and the rules Balanced;
- a one-table CSV export the judge called Fast and the rules Balanced;
- 2 follow-ups that land exactly on the 1.8 line (Balanced), where the judge says Fast;
- "whats going on **w/** it", where the shorthand isn't understood (Fast; the judge says a root cause);
- "what happened to lot L26163? its been sitting at Metal Deposition for 2 days", read as a lot's history (Fast), where the judge saw a root cause.

**The embeddings experiment, re-run with these rules** ([embeddings-experiment.md](embeddings-experiment.md)): adding an embeddings classifier no longer helps on any set. The best combination it finds is the rules alone (90% on the fresh set; the classifier alone gets 72%).

## The switch: `POC_SELECTOR`, or the admin page

> **Changed since.** The word rules were retired on 10 December 2026, and the admin page on 24 December. `POC_SELECTOR` is now `both`, `llm` or `model`: see the [README](../README.md#which-model-answers-per-question).

Set it in `.env` and restart the app. Or, while the app runs, use the **AI judge** switch on the admin page (`/admin`):
- **On** means `llm-then-rules`, and **Off** means `rules`.
- It applies from the next question.
- Once set there, it overrides `POC_SELECTOR`.

| Value | What happens | If the judge fails |
|---|---|---|
| `llm-then-rules` (**the default**, since 3 December) | The Haiku judge and the word rules both score every question. **The judge's answer is used.** | The rules decide. See the list below. |
| `llm` (the behaviour before the rules) | The Haiku judge alone. | The default model (`POC_MODEL`) answers, with a budget from middling scores (3, 3, 3). |
| `rules` | The word rules alone. No model call. | They can't fail. |

With `llm-then-rules`, the rules decide only when the judge is **down or exhausted**. Each case has its own reason, shown on the model line:

| What happened to the judge | Retried? | Reason shown |
|---|---|---|
| No answer within 8 seconds | no | the AI judge did not answer in time |
| A server error or "overloaded" (500–599), or a dropped connection | once | the AI judge is unavailable |
| Rate limit (429) | no: waiting won't clear it | the AI judge is rate-limited |
| LiteLLM's daily budget or Anthropic credit used up | no | the AI judge's budget or credit is used up |
| Key refused (401, 403) | no | the AI judge's key was refused |
| A refusal or an unreadable answer | no | the AI judge gave no answer |

After any of the first five, the judge is treated as down. **For the next minute the rules decide without asking it**, so nobody waits 8 seconds per question, and then the judge is asked again. A failure about one question (the last row, or an unexpected error) doesn't start that minute. The judge gets the same 8 seconds it always had.

**While the judge is down, the answer stays off the judge's own model.** The judge runs on Haiku 5.5, and Fast answers run on Haiku 5.5 too. If Haiku is rate-limited or overloaded, a Fast pick would send the answer to the same failing model. So a Fast pick moves one tier up, to Balanced (Sonnet), with its budget sized for Balanced. The model line says so: "…; Haiku 5.5 is unavailable, so one tier up". Balanced and Deep picks are unaffected.

**What the rules can't fix:** if every model is unavailable, the rules still choose a model instantly, but no model can write the answer, and the chat shows "Model call failed". That happens when the LiteLLM gateway is down (for example, Docker Desktop isn't running) or Anthropic has an outage.

The model line under each answer says which method decided:

- *Auto picked Fast **(AI judge)**: single count of currently held lots.*
- *Auto picked Fast **(rules)**: one value from holds data.*

Hovering over the line says more:
- "Scored by the AI judge in 1.8 s. The word rules agree." or "… The word rules would have picked Balanced (complexity 2.5)."
- "Scored by word rules, with no model call, because the AI judge is rate-limited."

The server log has the same on every turn ("auto by judge: …; rules agree"), so you can see how often the two differ in real use. Chats saved before this change show the line as they always did.

**Which to use?** `llm-then-rules`, now the default, is the safe upgrade: the judge decides as before, and a failed or slow judge no longer sends every question to the default model (Opus 5.5) with a made-up budget. `rules` is worth it when speed matters most: it saves 1–2 seconds before every answer, and the same question always gets the same pick. The judge's cost (about $0.15 per 1,000 questions) is not a reason on its own.

## How the rules work

The rules read the question in four steps, after fixing spelling mistakes (see below). Each step sets scores on the judge's own scale; the judge's instructions are in [model-select.ts](../src/agent/model-select.ts). The full guide, with every word list, the code and traced examples, is [word-rules-explained.md](word-rules-explained.md).

1. **"Yes, go ahead"** agrees to the previous question's work, so it gets that question's scores with context 5.
2. **The scenario** comes from the first kind of word found, in this order:
   - greeting: hello, thanks, "what can you do", "are you a bot", with no request in it;
   - deck: slides, PowerPoint;
   - dashboard: dashboard, wallboard, "a page I can refresh", chart;
   - export: Excel, CSV, export, "as a sheet";
   - root cause: why, what caused, investigate, "what went wrong", "what's to blame";
   - analysis: compare, trend, "lower than", bottleneck, forecast, "should we", "what if";
   - lookup: anything else.
3. **Reasoning, subtasks and output** start from the scenario and move with the details:

   | Scenario | Reasoning, subtasks, output | Moves when |
   |---|---|---|
   | greeting | 1, 1, 1 | never |
   | lookup: one value ("how many", "is SCN03 running") | 1, 1, 1 | |
   | lookup: a list ("which lots are past due") | 1, 1, 2 | |
   | lookup: grouped or ranked ("by step", "top 5", "pareto", "per day") | 2, 2, 2 | |
   | lookup: a round-up ("today's KPIs", "a snapshot", "every tool") | 2, 3, 2 | |
   | lookup: three or more data areas | 3, 3, 2 | |
   | lookup: custom SQL | 2, 2, 2 | 3, 4, 2 when it combines tables |
   | analysis | 3, 2, 3 | subtasks 3 for two or more data areas; a forecast 3, 3, 2; a recommendation 4, 3, 3, or 4, 4, 3 to expedite, prioritise or choose where to focus |
   | root cause | 4, 4, 3 | reasoning 5 for "find the root cause", "investigate", "track down", "keeps going down" |
   | export | 2, 2, 4 | subtasks 3 for three or more data areas |
   | dashboard | 3, 3, 4 (a single chart: 2, 2, 4) | |
   | deck | 3, 4, 5 | subtasks 3 for a short deck ("a few slides") |

   The "data areas" are the fab's main kinds of data: WIP, holds, equipment, yield, defects, throughput, lot history, products, operators and the database. The rules spot each one from words like "queue", "SCN02", "particle" or "wafer outs".
4. **Context** is 5 for a follow-up and 1 otherwise. A follow-up is a question that:
   - starts like one: "and…", "what about…", "same for…", "only…";
   - points back at an earlier answer: "it", "those", "that";
   - or is short and names no data of its own.

   A follow-up that is only a lookup ("same for last month", "only the etchers") takes the scenario and scores of the question it follows, unless it asks for one value ("how many of those?", "any of them on hold?"). A follow-up "why" gets subtasks 3, because the data is already fetched. A follow-up comparison keeps at least the earlier question's subtasks, because it covers the same data.

The fifth score, input size, is measured from the question's length, exactly as before. The `reason` on the model line is built from the same pieces, for example "a grouped or ranked table of equipment data" or "finding why, across yield data and more".

### Spelling mistakes

The rules look for exact words, so a misspelt keyword used to be missed. "Exprot all open holds to excle" was read as a plain lookup (Fast) instead of an export (Balanced). Now, before the four steps, each word the rules don't know is compared with the keywords they look for. It is read as a keyword when it is within a slip or two of one ([model-select-rules.ts](../src/agent/model-select-rules.ts), section "spelling mistakes"). A slip is a letter changed, added or dropped, or two neighbouring letters swapped.

**How far it goes:**
- **5–7 letters:** one slip. "exprot" → export, "yeild" → yield, "couse" → cause.
- **8 letters or more:** up to two slips. "investgate" → investigate, "dashbord" → dashboard.
- **3–4 letters:** only two neighbouring letters swapped, such as "hlod" → hold and "lsit" → list. A short word one letter away from a keyword is often another real word.
- **Listed outright:** a few shorthands and common misspellings, such as "wy" → why, "dek" → deck, "thruput" → throughput and "compair" → compare.

**What it never changes:**
- words the rules already know, and their plurals;
- the fab's own names (Field Oxidation, Contact Litho…);
- real words a slip away from a keyword that mean something else: "field" isn't "yield", "driver" isn't "drives", "different" isn't "difference";
- a word with a different first letter from the keyword (most typos keep the first letter);
- a word equally close to two different keywords.

**Measured:**

| | Without the fix | With the fix |
|---|---|---|
| **Correctly spelt questions, 137** | – | scored exactly the same as before (the only word changed is "pls" → "please") |
| **Misspelt questions, 53 held out** | 79% the same tier as the judge, 96% within one | **91%, 100% within one**; scenario 96% (87% with the 3 December word lists) |
| **Misspelt questions, all 137** | 80% (19 picked a smaller model) | **92% (6 smaller)**; scenario 97% (91% with the 3 December word lists) |

The misspelt questions are made by the comparison script: one or two slips in each question, the same every run. They are scored against the judge's answers for the correctly spelt questions.

**Limits:**
- A mistake in a short word that isn't a swap ("manh" for "many") is left alone.
- So is a mistake in the first letter.
- Typos are measured on generated slips, not on real users' mistakes.

## How it was measured

- **Question set:** 137 questions in 100 chat threads, in [test/auto-eval/questions.json](../test/auto-eval/questions.json). They were written before any rule, using the fab's real step, tool and product names:

  | Kind | Questions |
  |---|---|
  | Greetings and small talk | 9 |
  | Lookups | 25 |
  | Comparisons and analysis | 20 (including custom SQL, a forecast and recommendations) |
  | Root-cause questions | 11 |
  | Excel exports | 8 |
  | Dashboards | 6 |
  | Decks | 5 |
  | Follow-up threads | 16 threads, 53 questions ("and for ETCH?", "why is it lower?", "export that", "yes, go ahead") |

  Each question is scored with the up to 3 questions before it, as the app does.
- **The judge's answers:** the app's own `judgeQuestion()` scored every question, with the same prompt, model and settings. It ran twice: 274 Haiku calls costing **$0.041** in all. The answers are in [test/auto-eval/judge-scores.json](../test/auto-eval/judge-scores.json). The second pass only measures how consistent the judge is.
- **The split:** whole threads were split, never single questions, so a follow-up never sits apart from its thread. The split was balanced by kind and fixed by a hash of each thread's name, so it is the same every run:
  - **84 questions for tuning;**
  - **53 held out.**
- **Tuning:** the rules were tuned while looking only at the training part. The held-out numbers above come from the rules as they were frozen, and the held-out questions were listed only afterwards, for this report.
- **More questions (4 December)**, in [test/auto-eval/questions-extra.json](../test/auto-eval/questions-extra.json):
  - **320 tuning questions** in 268 threads, written in many styles (short, chatty, typed fast, managers' and engineers' wording). The word lists were extended while looking at these only.
  - **40 tricky-meaning questions**, written separately to hide their kind from their words ("Don't export anything, just tell me…").
  - **100 fresh questions** in 94 threads, written by another Claude agent as ordinary everyday questions, after the rules were frozen. Only their scores were looked at.

  The judge scored all of them once. With the second pass over the 137, that is 734 Haiku calls costing **$0.109** in all.
- **Budgets:** each question's budget is worked out twice with the app's own cost model, once from the judge's scores and once from the rules'. The chat size is the same both times: the app's 9,100-token prompt plus about 4,000 tokens per earlier question.

### All the numbers

| Part | Questions | Same tier | Within one | Misses (bigger / smaller) | Same scenario | Budget difference (avg) | Where the tier agrees |
|---|---|---|---|---|---|---|---|
| **Fresh everyday questions** | 100 | **90%** | **100%** | 5 / 5 | **96%** | $0.031 | $0.006 |
| Held out | 53 | **89%** | **100%** | 4 / 2 | **96%** | $0.043 | $0.011 |
| Tricky-meaning questions | 40 | 40% | 85% | 7 / 17 | 48% | $0.206 | $0.018 |
| *Tuning questions (tuned on)* | *320* | *93%* | *100%* | *19 / 5* | *96%* | *$0.027* | *$0.006* |
| *Training (tuned on)* | *84* | *98%* | *100%* | *1 / 1* | *100%* | *$0.008* | *$0.003* |
| Saved Auto picks (`data/conversations`) | 9 | 100% | 100% | 0 / 0 | 100%¹ | $0.000¹ | $0.000¹ |
| All saved judge scores (Auto and picked models) | 28 | 93% | 100% | 2 / 0 | 90%¹ | $0.003¹ | $0.003¹ |
| The judge against itself, all | 137 | 97% | 100% | – | 99% | $0.008 | $0.001 |
| The judge against itself, held out | 53 | 98% | 100% | – | 100% | $0.003 | $0.000 |

¹ Chats saved before about 13:10 on 1 December didn't record the scenario, so the scenario and budget columns count only the newer chats.

The exact scores match less often on unseen questions: reasoning 57% and subtasks 68% on the held-out part (73% and 72% on the fresh set), against 92% and 92% on training. That is why the budgets differ more there. The tier and scenario hold up much better, because a one-point difference in reasoning rarely moves the weighted score across a tier line.

The tricky-meaning questions are the rules' weak spot by design: their words point one way and their meaning another. See [word-rules-explained.md, section 8](word-rules-explained.md#8-limits).

### The 6 held-out misses

The 4 December word lists fixed 2 of the 3 December misses ("Should we move the PM on SCN01…", now a Balanced yes/no recommendation, and "ppt … one slide per product", now a small deck) and added 2 new ones.

| Question | Judge | Rules | Budgets (judge / rules) | Why they differ |
|---|---|---|---|---|
| "Why did probe yield dip last week?" | Balanced (2.80) | Deep (3.05) | $0.18 / $0.50 | Right on the line. In a saved chat the judge itself scored this question Deep (3.35). |
| "We had three Metrology OOS holds at Gate CD Measure since Monday. Are they related, and what's the common factor?" | Balanced (2.80) | Deep (3.35) | $0.18 / $0.54 | Two questions in one and "common factor" make the rules score reasoning 5. |
| "how long has it been down?", after "why is SCN02 down?" | Balanced (1.90) | Deep (3.65) | $0.10 / $0.57 | **A gap in the rules.** "How long" isn't read as a one-value question, so the follow-up carries over the root-cause work before it. |
| "summarise it in 3 bullets", after a root-cause question and a follow-up | Balanced (2.10) | Deep (3.15) | $0.14 / $0.50 | **New on 4 December.** A follow-up analysis now keeps at least the earlier question's subtasks (right for "how does that compare with yesterday?"), but a summary of an answer already given needs no new data. |
| "Which product is furthest below target?", after "Show me yield by product…" | Balanced (2.50) | **Fast** (1.20) | $0.13 / $0.01 | **A smaller pick.** The rules saw a short list. The judge saw a comparison against targets that leans on the previous answer. With a $0.01 budget, this answer might stop with "This question needs more than its budget". |
| "Write me a query for the average queue time at each step" | Balanced (2.00) | **Fast** (1.75) | $0.12 / $0.01 | **New on 4 December, a smaller pick.** One-table queries now score 2, 2, 2, because the judge called all 3 one-table queries in the tuning set Fast; it gave this one subtasks 3. |

The one pattern that repeats is "why" questions. The judge puts most of them just above the Deep line (3.05) and some just below it (2.80). It isn't consistent itself: the same question scored 2.80 alone and 3.35 in a chat. The rules always put them at 3.05 or more, so they lean Deep. The 2 misses among the 28 saved judge scores are this pattern too: "Which tools caused the most unscheduled downtime this week, and why?" scored 2.75 and 2.95 by the judge, and 3.05 by the rules. So are 2 of the fresh set's misses.

## Limits

- **Written questions, not real users' questions.** The fresh set was written by a separate writer, and the held-out part was kept apart, but all of them are written by Claude agents. Real users will phrase things in ways these sets don't cover, so expect a few points less in use. The saved chats (9 of 9 the same) are the only real ones so far.
- **English only, and this fab's words.** A question in another language, or using vocabulary the lists don't have, falls back to a lookup with low scores, so it gets Fast.
- **The judge is the reference, not the truth.** Agreeing with it says the rules pick what Haiku would pick, not that the pick gives the best answer.
- **The sets are small.** One fresh question is 1 percentage point, and one held-out question about 2.

## Run it again

```powershell
npm run auto-eval
```

This compares the rules with the saved judge scores on every set and prints the training part's misses. Add:
- `-- --tuning` to list the 320 tuning questions the rules get wrong: the place to look for new phrases;
- `-- --holdout` to list every held-out question;
- `-- --typos` to list misspelt questions the rules still get wrong;
- `-- --saved` to list saved chats where they differ.

```powershell
npm run auto-eval -- judge
```

This asks the judge to score any question in `questions.json` or `questions-extra.json` it hasn't scored yet: about $0.00015 per question.

```powershell
npm test
```

This runs the fixed examples, the switch with a fake judge, and a check that the rules still choose the same tier as the saved judge scores on at least 90% of the set.

## What could come next

- **Collect real questions.** The server log records the judge's pick and the rules' pick for every question. A week of real use would show how often they differ, on real wording, at no cost.
- **Fix the known gaps, then measure on a new fresh set:**
  - read "how long" as a one-value question;
  - treat "furthest below / above target" as a comparison;
  - a follow-up "summarise it" shouldn't keep the earlier subtasks;
  - read "w/" as "with".

  The current fresh, held-out and tricky-meaning sets are no longer unseen once their misses have been studied, so a new set of about 100 questions is needed (about $0.015 to score).
- **Reconsider the small-deck rule.** The tuning set suggested Balanced for "a few slides"; both such decks in the fresh set were judged Deep.
- Decide whether "why" questions should sit just under the Deep line. That is a choice about cost, not accuracy: the judge itself is split on them.

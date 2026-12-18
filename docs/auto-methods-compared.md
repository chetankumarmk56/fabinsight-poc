# Choosing the model without the AI judge: every option, compared

*3 December 2026.* This page lists every way we found to do what Auto's "AI judge" does today, so you can choose one. It covers Claude's own features, ready-made routers and methods you train yourself. For each it gives what it costs, how fast it is, how well it would match the judge, and how much work it would take here.

## What the method has to do

Before each answer, Auto needs two things from the question:

1. **Which model answers:** Fast (Haiku 5.5), Balanced (Sonnet 5.5) or Deep (Opus 5.5).
2. **Four scores from 1 to 5 and a scenario** (lookup, analysis, root cause, export, dashboard, deck). The dollar budget is built from these ([budget.ts](../src/agent/budget.ts)), and the amber "costs more than this question needs" card depends on it.

Today one Haiku call, the **AI judge**, gives both. It costs about $0.00015 and takes 1–2 seconds per question: about **$0.15 per 1,000 questions**. So the judge is cheap. The reasons to replace it are speed, the same answer every time, and not depending on a model call that can fail.

**Point 2 rules out a lot.** Almost every ready-made router only names a model. It gives no scores, so it can't size our budget. With one of those we would still need the scores from somewhere, or we would have to change how budgets work.

## Are the "rules" just rules?

Yes. The rules in [model-select-rules.ts](../src/agent/model-select-rules.ts) are hand-written: lists of words ("why", "compare", "Excel", "SCN02"…) and a table of scores for each kind of question. There is no AI in them and they don't learn. That is why they are instant, free and always give the same answer. It is also why they only know the words someone wrote down.

## The options at a glance

"Matches the judge" is the share of questions where the method chose the same tier as the judge, on our 53 held-out questions. "Gives our scores" means the budget keeps working as it does now.

| | Option | What decides | Time per question | Cost per question | Gives our scores? | Matches the judge | Work to adopt |
|---|---|---|---|---|---|---|---|
| A1 | AI judge (today) | a Haiku call | 1–2 s | ~$0.00015 | yes | 98% (with itself) | none |
| A2 | Word rules | keyword rules | ~5 ms | $0 | yes | **87–89%** | **built** |
| A3 | Judge, rules as backup (**the default**) | judge; rules only while it is down | 1–2 s | ~$0.00015 | yes | as the judge | **built** |
| A4 | **Rules first, judge only when unsure** | rules; judge for 1 question in 4 | ~5 ms (¾), 1–2 s (¼) | ~$0.00004 | yes | **92%** | small |
| B1 | One model, effort set per question | Claude, on one model | no wait | none extra; small questions cost more | no tiers | not measured | medium |
| B2 | Claude advisor tool (beta) | the cheap model asks Opus mid-answer | no wait | Opus advice, when asked | no | not measured | medium |
| B3 | Our own "hand over" tool | Haiku decides to pass it on | no wait | hard questions paid twice | no | not measured | medium |
| B4 | Task budgets (beta) | Claude paces to a budget | – | – | budget only | – | small, add-on |
| C1 | Nearest examples (embeddings) | similar labelled questions | 0.1–0.3 s | ~$0.000001 | yes | not measured (FabOrchestrator: 65–78%) | medium, +300–500 labels |
| C2 | Small trained classifier | learned word weights | <1 ms | $0 | yes | 60% with 84 labels | medium, needs hundreds of labels |
| C3 | RouteLLM | trained router | – | – | no, two models only | – | not suitable |
| C4 | Cascade (answer, check, escalate) | a checker after the answer | hard ones twice | hard ones twice | no | – | poor fit |
| D1 | LiteLLM auto router | keyword score | <1 ms | $0 | no, tier only | **58%** (measured) | medium |
| D2 | Decision model (Cloudflare Clef) | small hosted model answers our 5 questions | 0.04–0.2 s | ~$0.0001 | yes | not measured | medium, new vendor |
| D3 | OpenRouter / Requesty / Not Diamond | hosted router | 0.1–0.65 s | fees | no | – | poor fit |
| D4 | Azure / Bedrock / Vertex routers | cloud router | – | – | no | – | not suitable |

## A. What we have now, and one easy step up

### A1. The AI judge (today's default, `POC_SELECTOR=llm`)
- **How it decides:** Haiku 5.5 reads the question and its last 3 questions, and gives the four scores and the scenario.
- **Numbers:**
  - 1–2 s and about $0.00015 per question.
  - It agrees with its own earlier answer on the tier 97–98% of the time: it isn't perfectly consistent, even with itself.
- **Weak spot:** if the call fails, the question goes to Opus with made-up middling scores.

### A2. Word rules (built, `POC_SELECTOR=rules`)
- **How it decides:** keyword lists and score tables, with no model.
- **Numbers:**
  - About 5 ms and $0 per question.
  - Same tier as the judge on 89% of 53 unseen questions, never more than one tier off ([report](auto-without-judge.md)).
- **Weak spot:**
  - It only knows the words someone wrote down: a new way of asking falls back to a low score.
  - English only.

### A3. Judge with the rules as backup (built, **the default** since 3 December, `POC_SELECTOR=llm-then-rules`)
- **Both every time:** the judge and the rules both score every question, and the judge decides.
- **When the rules take over:** only while the judge is down or exhausted (timed out, unavailable, rate-limited, budget or credit used up, key refused). They then decide alone for the next minute before the judge is asked again.
- **Result:** the same quality as A1. A judge failure no longer sends the question to Opus with made-up scores.
- Details in [auto-without-judge.md](auto-without-judge.md).

### A4. Rules first, judge only when the rules are unsure (measured, not built)
- **How it decides:** the rules score the question. Only when that score lands near a tier boundary (within 0.15 of 1.8 or 3.0) is the judge asked.
- **Measured on our 137 questions**, against the judge's second, independent pass:

  | | Same tier, 53 held out | Same tier, all 137 | Questions that call the judge |
  |---|---|---|---|
  | Judge only | 98% | 97% | 100% |
  | Rules only | 87% | 93% | 0% |
  | **Rules, judge when near a boundary** | **92%** | **96%** | **23–26%** |

- **What that buys:**
  - Three questions in four get their pick in about 5 ms, with no call.
  - Most of the rules' misses are recovered, because they sit near a boundary: the "why" questions scored 3.05 against a cut at 3.0.
- **Build effort:** small. About 20 lines on top of what exists, plus a setting such as `POC_SELECTOR=rules-then-llm`.

## B. What Claude itself offers

**Short answer: no Anthropic product picks a model per question by how hard it is.** We checked the Claude API, Claude Code, the Claude Agent SDK and the Console:

- **Claude Code:**
  - Its model names (`opus`, `sonnet`, `haiku`, `best`) each mean one fixed model.
  - `opusplan` switches between Opus and Sonnet by mode (planning or doing the work), not by difficulty.
  - Background jobs always use the Haiku setting.
  - Subagents use whatever model their settings name.
  - Fallback models switch only when a model is overloaded or fails.
  - "Auto mode" in Claude Code decides which *actions* need your approval. It doesn't choose the model.
- **Claude Agent SDK:** a model per agent or subagent, set by your code, and `setModel()` to change it. Choosing *which* model by difficulty is still your code's job.

([model config](https://code.claude.com/docs/en/model-config.md), [subagents](https://code.claude.com/docs/en/sub-agents.md), [permission modes](https://code.claude.com/docs/en/permission-modes.md), [Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript.md))

What Claude *does* offer are features that let Claude decide **how much effort** a question gets, or **when to ask a bigger model for help**. These are probably what your boss meant:

### B1. One model, with effort and adaptive thinking
- **How it works:**
  - Every question goes to one model, for example Sonnet 5.5.
  - With *adaptive thinking*, the model itself decides how long to think on each step.
  - The *effort* setting (`low` to `max`) sets how hard it tries overall.
  - A beta feature, *per-message effort*, changes effort for one question without losing the prompt cache.
  - So "Claude decides how much capability a question gets", but always on the same model.
- **Anthropic's own advice:** before building a set-up that switches between models, measure the simpler option first: the most capable model at a lower effort. Two reasons:
  - Lower effort on a newer model often matches a higher setting on an older one.
  - The prompt cache belongs to one model, so switching models throws it away. Today Auto starts every switch with a cold cache.

  ([effort](https://platform.claude.com/docs/en/build-with-claude/effort), [adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking))
- **What it would mean here:**
  - Auto no longer chooses a model. It could still choose an effort level per question, and that choice could come from the rules: low for a lookup, high for a root cause.
  - The budget logic would need its tiers redefined as effort levels on one model.
- **Cost:** a lookup on Sonnet 5.5 at low effort costs more than on Haiku 5.5, because Haiku's prices are a twentieth of Sonnet's. The questions the judge sends to Fast (54 of our 137) would cost more. The ones it sends to Deep would cost less than on Opus.
- **Build effort:** medium. Changes to [llm.ts](../src/agent/llm.ts) and [budget.ts](../src/agent/budget.ts), and the tier menu means something different.
- **Worth it when:** you care more about one simple set-up and a warm cache than about the cheapest price for small questions. It needs a quality check on real questions before switching.

### B2. The advisor tool (beta)
- **How it works:**
  - A cheaper model (the *executor*, Haiku 5.5 or Sonnet 5.5) answers every question.
  - It can call a stronger *advisor* (Opus 5.5) mid-answer, like any other tool, when it judges the question needs it.
  - The advisor reads the whole chat and sends back guidance; the executor carries on.
  - The advisor is billed at its own rates, typically 400–700 tokens of advice per consultation.
  - ([advisor tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/advisor-tool))
- **What Anthropic says about it:**
  - Sonnet 5.5 with an Opus 5.5 advisor keeps cost about the same or lower than Sonnet alone.
  - Haiku 5.5 with an Opus 5.5 advisor is a step up from Haiku alone, at a cost below a bigger model.
  - It is a weak fit for single-turn questions and answers.
  - How often the executor asks for advice is fragile: lower effort can make it almost never ask, and then it scores below the executor alone.
  - On Anthropic's coding benchmark, the advisor bought roughly what more effort did.
- **What it would mean here:**
  - The pick would no longer happen before the answer. Claude escalates during the answer, when it gets stuck.
  - There is no tier and no scores up front, so the per-question budget would have to be set another way, for example from the rules.
  - Opus 5.5's advice comes back encrypted, so the page couldn't show it.
- **Platforms:** Claude API (beta). We would need to check that it works through our LiteLLM pass-through. It doesn't work on Bedrock or Vertex.
- **Build effort:** medium. Add the tool and the beta header, handle the new result blocks, and rethink the model line and budgets.
- **Worth it when:** most questions are routine and a few are hard, and you're happy for Claude, not Auto, to decide when to escalate.

### B3. Let the cheap model hand over (our own escalation tool)
- **How it works:** the same idea as B2, built with an ordinary tool. Haiku answers first and gets a tool such as `hand_over_to_deeper_model`. If it calls the tool, the app restarts the question on Opus.
- **Trade-off:** no beta needed, and the page can show why. But:
  - A hard question pays for Haiku's start and then Opus from scratch.
  - Haiku has to spot that it is out of its depth, and Anthropic warns that this "demands the very judgment it's missing".
- **Build effort:** medium.

### B4. Task budgets (beta): Claude paces itself to a budget
- **How it works:** you tell Claude how many tokens it has for an answer, and it paces itself to finish within them. It is advisory, not a hard stop. The minimum is 20,000 tokens. ([task budgets](https://platform.claude.com/docs/en/build-with-claude/task-budgets))
- **Fit:** this helps the *budget* half, not the model choice. Today our budget stops an answer that would overspend; a task budget would make Claude aim to finish within it. It could sit alongside any option here.

### B5. Token counting (free)
`messages.countTokens` gives the exact size of a question before it is sent. It is free, with only a per-minute limit ([token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting)). It could replace our length estimate for the fifth score (input size), but it doesn't help with the other four.

### Claude features that look related but don't choose a model
- **Server-side fallbacks** re-run a question on another model only when a safety check refuses it. We already use them.
- **Prompt caching** might be possible on the judge's fixed instructions: Haiku 5.5 caches prompts from 512 tokens. That would only trim a cost that is already tiny; the judge would still be a model call.
- **Batches** run requests later at half price, which doesn't suit a chat.
- **Embeddings:** Anthropic has no embedding model of its own. It points to Voyage AI ([embeddings](https://platform.claude.com/docs/en/build-with-claude/embeddings)), which matters for C2 below.

## C. Methods that learn from the judge's answers

Here the judge's answers become *training examples*, and a small method learns to copy them. The question set we already have (137 questions, $0.04 to label) is a start. Labelling more costs about $0.00015 per question: 500 more is about $0.08. At run time there is no LLM call.

One caution applies to every number in this section. Published router studies measure whether a router picks a model that *answers correctly*. None measures how well a method copies an LLM judge. Only a test on our own questions can tell.

### C1. Nearest examples, by meaning (embeddings)

> **Tried on 4 December:**
> - **The method:** a local embedding model with 404 judged examples, as nearest examples and as a small classifier, alone and combined with the rules.
> - **Alone:** no better than the rules.
> - **"Classifier + rules":** 77% against the rules' 72% on 320 new questions; 48% against 35% on tricky-meaning questions; but 83% against 89% on the original held-out set.
> - **Full results:** [embeddings-experiment.md](embeddings-experiment.md).
- **How it works:**
  - An *embedding* is a list of numbers that captures what a sentence means. Questions that mean similar things get similar lists.
  - Each labelled question gets its embedding once.
  - For a new question, the app finds the 5–10 most similar labelled ones, averages their four scores and takes the most common scenario.
  - How close the nearest examples are says how sure it is.
  - This is what LiteLLM's "auto router" and the Python `semantic-router` library do.
- **Evidence:**
  - Studies in 2025 and 2026 found this simple method as good as, or better than, much more complex trained routers.
  - Which embedding model you use barely mattered: a small one did as well as a large one (arXiv 2505.12601, 2606.07587, LLMRouterBench 2601.07206).
  - In your earlier FabOrchestrator test, "examples" matched the judge's level 65% of the time (95% within one), and 78% (100%) once the judge's own past messages were added as examples. That is below what hand-tuned rules reached there (81%).
- **Embedding model:**
  - Anthropic doesn't make one. It recommends Voyage AI: `voyage-4-lite` costs about $0.02 per million tokens, or about $0.000001 per question. It is one extra web call of roughly 0.1–0.3 s (not measured).
  - A small model can also run inside the app (transformers.js with MiniLM, or Voyage's open `voyage-4-nano`). That costs no money per question, but it adds a large download to the app, and Vercel limits how big a function can be.
- **Fit:**
  - It gives our four scores and scenario directly.
  - It learns new ways of asking from examples, not from words someone wrote down.
  - It is weak where it has few similar examples, so it would need a few hundred more labelled questions, especially follow-ups.
  - Using Voyage means a new account and key, and sends each question to Voyage.
- **Build effort:** medium. Label 300–500 more questions, write a short script to embed them, then measure against the judge as we did for the rules.

### C2. A small trained classifier
- **How it works:** one small statistical model per score plus one for the scenario, trained once on the judge's answers. The trained weights ship as a JSON file, and running it takes under 1 ms in plain TypeScript with no network. The simplest kind counts which words go with which answer (*naive Bayes* or *logistic regression*). Bigger kinds (DistilBERT, ModernBERT) need thousands of labels and Python to train.
- **Measured here:** naive Bayes trained on our 84 training questions matched the judge's tier on only **60%** of the 53 held-out ones, and the scenario on 60%. The rules got 87% and 96% on the same check. 84 examples is far too few; studies suggest hundreds to thousands.
- **Example that exists:** NVIDIA's open "prompt task and complexity classifier" gives several complexity scores and a task type from one model. It was trained on about 4,000 labelled prompts. Its scores aren't ours, and it is documented for Python on NVIDIA hardware.
- **Fit:** good once there are several hundred labels; until then it is worse than the rules. A good choice as a second opinion next to the rules.

### C3. RouteLLM and similar research routers
- **What they are:** RouteLLM (LMSYS, 2024) learns from thousands of human and GPT-4 comparisons whether the strong or the weak model should answer. It reported saving 2–3.7 times the cost on chat-style benchmarks, but only 1.1–1.5 times on harder ones.
- **Fit:** poor.
  - It chooses between **two** models, not three.
  - It gives one probability, not our scores.
  - It is Python and needs OpenAI embeddings.
  - It hasn't been updated since August 2024.

### C4. Cascades: answer cheaply, check, escalate
- **How it works:** Haiku answers. A checker scores the answer, and if it looks weak the question is asked again on a bigger model (*FrugalGPT*, 2023).
- **Results and risks:**
  - It saved a lot on short-answer tests.
  - A hard question is paid for twice and waits twice.
  - Benchmarks found cascades stop working when the checker is wrong more than 10–20% of the time.
  - A long analysis or a deck is hard to check.
  - It gives no scores before the answer, so no budget.
- **Fit:** poor for a fab chat where a wrong number is costly. B2 and B3 are the Claude versions of this idea.

### What the research says overall
- **Savings:** across router benchmarks (RouterBench 2024, LLMRouterBench 2026, a 2026 survey), good routing saves roughly 30–60% of cost for 1–4% less quality.
- **Which router barely matters:** the best ones end up within a fraction of a point of each other.
- **The costly mistake:** sending a hard question to a small model costs *quality*, while the opposite only costs *money*. Our rules already lean towards the bigger model when unsure.

## D. Ready-made routers and services

These are products that choose a model for you. **Almost all of them return only a model name**, not our scores, so they can't size our budget without extra work. Items marked † come from the research agents' reading of the vendor pages and weren't checked a second time.

### D1. LiteLLM's own router (already installed)
- **How it decides:** LiteLLM, the gateway we already run, has an *auto router*. By default a keyword scorer sorts each request into simple, medium, complex or reasoning, and each level is mapped to a model. It can also use keyword rules you write, an LLM classifier, or your own plugin.
- **Evidence:**
  - **LiteLLM's own benchmark** found the default keyword score close to random: an AUC of 0.524, where 0.5 is a coin toss. That test used a ladder of Google Gemini models.
  - **Measured here:** the port of the same scorer in your FabOrchestrator folder, already tuned with fab words, matched our judge's tier on only **58%** of the 53 held-out questions (87% within one tier). Our own rules got 89% (100% within one).
  - **Measured again on 8 December, with the installed router's default words:** it chose the judge's model on 43% of 597 questions, and sent 591 of them to Haiku. Tuned with fab words on 9 December, it reached 82% on 153 everyday questions not used for tuning. See [litellm-smart-router.md](litellm-smart-router.md).
- **Fit:** poor.
  - It gives a tier, not our scores.
  - Its routing works on LiteLLM's unified `/v1/messages` endpoint. Their pages don't cover the `/anthropic` pass-through the app uses today, so we would have to change how the app calls Claude.
  - ([auto routing](https://docs.litellm.ai/docs/proxy/auto_routing), [benchmark](https://docs.litellm.ai/docs/proxy/auto_routing_benchmark))

### D2. "Decision models": Cloudflare Clef and TypeSafe Jev (new in October 2026)
- **How they work:**
  - These are small hosted models built to *answer typed questions* rather than write text.
  - You send the question plus up to 64 questions of your own: a choice, a score or yes/no. You get back a probability for every option, in one quick pass.
  - We could ask our four 1–5 scores and the scenario in one call. The probabilities also say how sure it is.
- **Clef (checked):**
  - $0.24 per million input tokens; output is free.
  - Clef-flash takes about 39 ms on average (122 ms at p95). The full Clef takes about 209 ms.
  - Cloudflare keeps no data from requests.
  - The weights are open (Apache 2.0).
  - ([blog](https://blog.cloudflare.com/clef-decision-models/), [docs](https://developers.cloudflare.com/workers-ai/models/clef))
- **Jev:** reached through OpenRouter, about $0.042 per million input tokens and about 0.5 s†.
- **Points to weigh:**
  - It is still a call to an outside AI service, just a faster one. Per question it costs about what the Haiku judge does: Clef's input price is above Haiku's, but there is no output to pay for.
  - It means a new vendor and key, and each question goes to Cloudflare.
  - Scores come back as decimals, so we would round them.
  - It is two months old, and training it on your own examples is only offered to design partners so far.
  - How well it matches our judge is unknown until we test it.
- **Fit:** the only hosted option that can give our scores directly. Interesting if speed matters but you want a model, not word lists, to read the question.

### D3. Hosted routers: OpenRouter Auto, Requesty, Not Diamond†
- **OpenRouter Auto Router:**
  - It rates each request on several aspects and weighs live prices.
  - It can be limited to the three Claude 5.5 models.
  - There is no routing fee, and routing adds about 0.65 s.
  - Your prompts go to OpenRouter, and it returns a model, not scores.
- **Requesty:** you write a multiple-choice question and its decision model answers it, so our scenarios would fit. It adds a 5% fee on all traffic and fixes the pick for a whole chat for 60 minutes.
- **Not Diamond:** you can train a custom router, but it needs each model's graded answers to the same prompts. It costs $0.05 per million tokens routed, adds 0.1–0.15 s, and returns only a model.
- **Fit:** poor. Each adds a third party between us and Claude, and a fee. None gives our scores.

### D4. Cloud platforms†
- **Azure AI Foundry model router:**
  - A trained ranking model picks among models you deploy in Azure.
  - Reportedly it now includes Claude Haiku, Sonnet and Opus 5.5.
  - It returns a model, not scores, and Claude's billing would move to Azure.
- **AWS Bedrock Intelligent Prompt Routing:** chooses between two models of one family. It doesn't support any Claude 5.x model.
- **Google Vertex AI:** its model optimiser routes only between Gemini models.
- **Martian and Unify:** no longer appear to offer routing.
- **Fit:** none suits an app that calls Claude directly.

## Which to choose

It depends on what you want most:

| If what matters most is… | Choose | Why |
|---|---|---|
| No model call at all | **A2, the word rules** (built) | Instant, free, the same every time; 89% the same tier, never more than one off. |
| The judge's quality, with less waiting | **A4, rules first and the judge only when unsure** | 92% on unseen questions while calling the judge for only 1 question in 4. Small to build on what exists. |
| Using Claude's own features | **B1** first, then **B2** if needed | No Claude feature chooses the model, but these let Claude decide how hard to work. Both change the design (no tier before the answer), so measure them on real questions first. |
| A method that learns, not word lists | **C1, nearest examples** | Best published evidence among methods you train yourself, and it gives our scores. Label 300–500 more questions first and measure against the rules. |
| A model reading the question, but in a fraction of a second | **D2, a decision model** | The only service that can return our scores. New, and a new vendor. |

**Not worth pursuing here:** RouteLLM, cascades, the hosted routers (D3), the cloud routers (D4) and LiteLLM's built-in scorer (D1). None of them gives the scores our budgets need, and D1 matched the judge on only 58% of our questions.

**My recommendation:**
1. **Build A4 now.** It is small, measured, and keeps everything working (the budget, the model line, the cards).
2. **If your boss wants a Claude-native approach, test B1 as a separate experiment.** Run about 30 real questions on Sonnet 5.5 with effort chosen per question, side by side with today's set-up, and compare the answers and the cost. Each real answer costs cents, so that test is roughly $5–10.
3. **Revisit C1 or D2 later** if the rules' misses start to matter.

## Sources
- **Anthropic:**
  - [effort](https://platform.claude.com/docs/en/build-with-claude/effort)
  - [adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking)
  - [advisor tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/advisor-tool)
  - [task budgets](https://platform.claude.com/docs/en/build-with-claude/task-budgets)
  - [token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting)
  - [embeddings](https://platform.claude.com/docs/en/build-with-claude/embeddings)
  - Claude Code [model configuration](https://code.claude.com/docs/en/model-config.md) and [subagents](https://code.claude.com/docs/en/sub-agents.md)
  - [Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript.md)
- **Routers:**
  - LiteLLM [auto routing](https://docs.litellm.ai/docs/proxy/auto_routing) and [benchmark](https://docs.litellm.ai/docs/proxy/auto_routing_benchmark)
  - Cloudflare [Clef](https://blog.cloudflare.com/clef-decision-models/)
  - [OpenRouter Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router)
  - [Requesty](https://docs.requesty.ai/features/auto-routing)
  - [Not Diamond](https://docs.notdiamond.ai/docs/router-training-quickstart)
  - [Azure model router](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-router)
  - [Bedrock prompt routing](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-routing.html)
- **Research:**
  - [RouteLLM](https://github.com/lm-sys/RouteLLM)
  - [FrugalGPT](https://arxiv.org/abs/2305.05176)
  - [RouterBench](https://arxiv.org/html/2403.12031v2)
  - [LLMRouterBench](https://arxiv.org/html/2601.07206)
  - nearest-neighbour routing ([2505.12601](https://arxiv.org/html/2505.12601v1), [2606.07587](https://arxiv.org/html/2606.07587))
  - [routing survey](https://arxiv.org/html/2603.04445)
  - [NVIDIA prompt classifier](https://huggingface.co/nvidia/prompt-task-and-complexity-classifier)
- **Our measurements:** [auto-without-judge.md](auto-without-judge.md). The hybrid, the classifier and the LiteLLM-scorer figures were run on the same 137 questions and saved judge scores, measured against the judge's second pass.

# Fine-tuning experiment: training a small model on the AI judge's answers

*9 December 2026, updated 10, 14 and 15 December.* **Since 15 December the app runs a round 9 model**, bge-base trained on 22,195 questions with the real AI judge's own scores: see "Rounds 5 to 9" below. The rest of this page describes the earlier rounds.

When the AI judge is down or switched off, something else has to pick Haiku, Sonnet or Opus. Until this experiment it was the word rules ([word-rules-explained.md](word-rules-explained.md)). Earlier tests ([embeddings-experiment.md](embeddings-experiment.md)) found that no free model matched the judge as it came, because each had learned someone else's idea of a "hard" question.

For a plain guide to how the model in the app works, from the training to how a question becomes Fast, Balanced or Deep, see [fine-tuned-model-explained.md](fine-tuned-model-explained.md).

This experiment **fine-tuned** three small embedding models. Fine-tuning means adjusting a model's own internal numbers, not just a classifier on top, so that it learns the judge's idea of hard from about 3,000 questions the judge had scored.

## In short

**The fine-tuned bge-small (34 MB) is the first method to match or beat the word rules everywhere except typos, where they're level:**
- It matched the judge on **92%** of everyday test questions, against **88%** for the rules.
- It matched **70%** of tricky ones, against **43%** for the rules.
- On typos the two are about level: 89% against 91%.

It picked too small a model 31 times out of 333, where the rules did so 48 times. The fine-tuned EmbeddingGemma did best on tricky wording (81%), but it's about ten times bigger, too big for Vercel, and weaker with typos.

**Now in the app, in place of the word rules:** since 10 December the fine-tuned **bge-small** is the AI judge's only backup, and the word rules are retired. It was retrained to score context too (whether a question follows on from earlier ones), which the rules used to supply. That retrained model matches the judge on **92%** of everyday and **81%** of tricky test questions: see "In the app".

## Round 2: 5,146 more questions (14 December 2026)

**Why:** FabInsight will be pointed at other sites (Siemens Opcenter, laser and photonics plants, other MES), and people also ask general questions. The first model had seen only FAB-7 wording.

**The questions.** Eight Claude agents wrote 5,207 questions from one brief, each with its own area:
- **FAB-7:** everyday operations; equipment and quality; bigger analysis and outputs.
- **Other sites:** Siemens Opcenter, electronics and medical devices; laser, photonics and packaging; SAP, FactoryTalk and others, in pharma, battery, automotive and food plants.
- **Messy and tricky wording**, at every site.
- **General questions (about 10%):** coding, SQL, master data, help and small talk.

Repeats and near-copies of the first round's questions were removed (61, including 8 close to test questions), leaving 5,146: **4,110 to learn from, 513 for validation and 523 as a new test**.

**The scores.** The Anthropic API refused calls (the account's usage limit is reached until 1 January 2027). So Claude Code helpers running Haiku scored the questions with the judge's exact instructions, plus 47 examples the real judge had scored. **Every question was scored twice by different helpers**, and training counts a split decision half and half. On 432 old questions hidden among the new ones, the helpers matched the real judge's tier 85–87% of the time, with no lean either way.

**Training.** The first round's settings, on 6,595 questions (old and new): 6 epochs, 66 minutes, best at epoch 4.

**The fair test.** Every test question (856) has three opinions: for first-round tests, the real judge and two helpers; for the new test, three helpers. The tier at least two give is the right answer:

| Same tier as the majority (8 bits, as the app runs it) | First model | **Round 2 model (in the app)** |
|---|---|---|
| First-round tests, everyday (253) | 89.3% | **91.3%** |
| First-round tests, tricky wording (80) | **86.3%** | 78.8% |
| First-round tests, with typos (53) | 83.0% | **90.6%** |
| New test, FAB-7 (198) | 84.3% | **89.9%** |
| New test, other sites (205) | 76.1% | **87.3%** |
| New test, general (55) | 67.3% | **81.8%** |
| **All 856** | 82.8% | **87.7%** |
| The 86% where all three opinions agree | 87.0% | **92.0%** |

Question by question, the round 2 model is right where the first is wrong 79 times, and the other way 37 times (under 0.1% chance of luck). Its one weak spot is the first round's tricky-wording questions (3 against 9, a 15% chance of luck).

Against the real judge's single saved scores (`npm run auto-eval:tuned`), the round 2 model scores 92.1% on everyday, 73.8% on tricky, **87.7% on all 333** and 86.8% with typos. The first model scored 91.7%, 81.3%, 89.2% and 86.8%.

**The ceiling.** A single judge opinion equals the majority of three on 93–95% of questions, so about 95% is the most any model can reach against one opinion.

**Round 3: three opinions for every training question (no gain, not used).** Two more helpers scored every round 2 training and validation question, so each had three opinions, and the model was trained again on all of them (`finetune-v3.py`, 99 minutes). On the fair test it scored 88.1% against the round 2 model's 87.7% (all 856), and 92.4% against 92.0% where all three opinions agree. Question by question, each model was right where the other was wrong 15 and 14 times, which is luck, so the app keeps the round 2 model. Reading the model without rounding each score first (adding up the expected scores, then cutting at 1.8 and 3.0) looked about 1 point better on validation, but only because the validation answers there were averages of two helpers' scores. On the fair test it was 1–2 points worse, so the app keeps rounding.

## Round 4: the real judge's own scores (14 December 2026, the model in the app)

**The real judge again.** The real Haiku judge became reachable again in the afternoon, through llmgate, the team's LiteLLM gateway, so it could score the questions itself. A script (`judge/real-judge.ts`) asks it exactly as the app does. The user capped spending at $5.

| What the real judge scored | Calls | Cost |
|---|---|---|
| A pilot of 20 test questions | 20 | $0.003 |
| Every test question, to three real-judge answers | 2,215 | $0.33 |
| Every round 2 training and validation question, once | 4,623 | $0.70 |
| **Total** | **6,858** | **$1.03** |

**A fairer test.** The fair test above was partly scored by helpers. Now every test question has three answers from the real judge (first-round tests: the saved answer plus two new ones), and the right tier is the one at least two give. This showed three things:
- **The judge is steadier than it looked.** All three answers agree on 93.6% of the 909 test questions, and any two agree 95.6% of the time. That is the ceiling for any model that copies it.
- **The helpers were the limit.** The helpers' majority equals the real judge's majority on 87% of the new test questions, and one helper gives the real judge's tier 86% of the time. The models scored about the same, so they had learned the helpers' slips along with the judge's choices.
- **The models were a little worse than the helper-scored test said:** the round 2 model scores 85.7% against the real judge, not 87.7%.

**Two things that did not help:**
- **A bigger model:** bge-base (110 million weights, three times bge-small) scored 85.3%, no better, and is 111 MB in 8 bits.
- **Three helper opinions per question** (round 3): 86.2%, a tie with round 2.

**What did help: training on the real judge's scores.** The model was trained again on the same 6,595 questions, this time on the real judge's own scores, with the helpers' opinions weighted almost to nothing (7 epochs, 84 minutes, best at epoch 5). A version giving the judge and the helpers half the weight each scored 86.8%.

| Same tier as the real judge's majority (8 bits, as the app runs it) | Round 2 model | **Round 4 model (in the app)** |
|---|---|---|
| First-round tests, everyday and tricky (333) | 87.4% | **88.3%** |
| First-round tests, tricky wording (80) | 73.8% | 73.8% |
| First-round tests, with typos (53) | 86.8% | **88.7%** |
| New test, FAB-7 (198) | 86.9% | **89.4%** |
| New test, other sites (205) | 84.9% | **86.3%** |
| New test, general (55) | 78.2% | **80.0%** |
| **All 856** | 85.7% | **87.4%** |
| The 94% where all three real-judge answers agree | 88.3% | **89.4%** |

Question by question, the round 4 model is right where the round 2 model is wrong 46 times, and the other way 32 times (a 14% chance of luck). Against the real judge's single saved scores (`npm run auto-eval:tuned`), it scores 92.5% on everyday, 75.0% on tricky, **88.3% on all 333** and 88.7% with typos. It is the same size and speed as round 2.

**What's left.** Each round has added about a point. The misses are mostly close calls next to the 1.8 and 3.0 cut-offs, which is where the judge itself wobbles. About 88–90% looks like the practical limit for this approach; the judge's own 95.6% is the ceiling.

Everything for rounds 2 to 4 is in `data/experiments/finetune-2026-12-14/`; its `README.md` has the details, and the same files are on the GitHub branch `experiment/auto-finetune-2026-12-14` (no model files). Earlier models are kept in `data/models/fine-tuned-bge-small-v1-backup/` (first) and `data/models/fine-tuned-bge-small-v2-backup/` (round 2).

## Rounds 5 to 9: towards 90% (15 December 2026)

**Why:** the goal became at least 90% agreement with the judge on unseen MES questions, from end users and developers, and on general questions only lightly related to MES. On two new tests (808 MES and 317 general questions, three judge answers each) the round 4 model managed only 71.9% and 58.4%.

**What was tried, and what it gave:**

| Change | Effect |
|---|---|
| 8,800 more MES questions, some asked after unrelated ones (round 5) | MES 71.9% → about 83% |
| Twice as many questions of the same kind | Nothing: half and all of the questions both gave 85.3% (bge-small, MES and older tests) |
| Reading three earlier questions instead of one; learning the judge's reasons too | No clear gain |
| A bigger model (bge-base, ModernBERT) | About +1 to +2 points |
| An even bigger model (bge-large, 336 MB) | Nothing more: 87.6%, level with bge-base on the same questions |
| Averaging several models | About +1 point, but too big for Vercel |
| **New rule for Deep:** 3.4 or more, or root cause from 2.6 (was 3.0 for everything) | About +3 to +4 points: many questions sat right on the old line |
| **Chat rule:** a context score counts only from 4, a real follow-up | About +1 to +1.5 points on MES |
| 6,800 general questions (rounds 7 to 9) | General 76% → about 83% |

**The result** (right = the tier at least two of the judge's three answers give, with the new rules):

| Model | MES (808) | General (317) | Both | Older test (856) |
|---|---|---|---|---|
| Round 4, bge-small | 78.2%* | 66.6%* | 74.9%* | 90.4%* |
| Round 8, bge-small | 89.0% | 79.8% | 86.4% | 92.2% |
| Round 9, bge-base, first start | 88.5% | 82.0% | 86.7% | 92.3% |
| **Round 9, bge-base, second start (in the app)** | **90.2%** | 82.6% | **88.1%** | 91.5% |
| Round 9, ModernBERT | 89.2% | 83.9% | 87.7% | 92.1% |

*With the Deep rule only, before the chat rule.

**What this means.** The last 3,200 questions moved no model's combined score by more than about half a point, so this looks like the limit for models this size: about 89–90% on MES and 82–84% on general questions. The two starts of the same training differ by 1.7 points on MES, so the 90.2% includes some luck. The judge agrees with itself 96–97% of the time.

Scripts, data and every result are in `data/experiments/finetune-r5/`, with notes in `data/experiments/finetune-2026-12-14/README.md`. The judge's scores cost $5.09 for rounds 2 to 9, on top of $0.42 for round 1. The bge-small of round 8 is kept in `data/models/fine-tuned-bge-small-v8-backup/`.

## Results

Every test question was scored by the AI judge and **never used for training or for choosing settings**; the one exception is that they picked the better of round 9's two bge-base starts (90.2% against 88.5%), so expect 88–91% on new questions. "Same tier" means the method picked the same model (Haiku, Sonnet or Opus) as the judge.

| Same tier as the AI judge | Word rules | EmbeddingGemma as it comes + classifier + rules | **Fine-tuned bge-small** | Fine-tuned mxbai-xsmall | Fine-tuned EmbeddingGemma |
|---|---|---|---|---|---|
| Everyday, older sets (153) | 89.5% | 90.8% | 89.5% | 85.6% | 87.6% |
| Everyday, new set (100) | 86% | 86% | **96%** | 96% | 97% |
| **All everyday (253)** | 88.1% | 88.9% | **92.1%** | 89.7% | 91.3% |
| Tricky wording, older set (40) | 40% | 70% | 85% | 82.5% | **92.5%** |
| Tricky wording, new set (40) | 45% | 67.5% | 55% | **70%** | **70%** |
| **All tricky (80)** | 42.5% | 68.8% | 70.0% | 76.3% | **81.3%** |
| **All 333 test questions** | 77.2% | 84.1% | 86.8% | 86.5% | **88.9%** |
| Held-out questions with typos (53) | **90.6%** | 84.9% | 88.7% | 79.2% | 77.4% |
| Misses on all 333: too small / too big | 48 / 28 | 17 / 36 | 31 / 13 | 24 / 21 | 22 / 15 |
| Size in the app (8-bit) | none | ~309 MB | **~34 MB** | ~24 MB | ~309 MB |

The judge agrees with itself about 97% of the time, so that's the practical ceiling.

**Is it more than luck?** Each method was compared with the rules question by question:

| | Fine-tuned bge-small right, rules wrong | Rules right, bge-small wrong | Chance it's luck |
|---|---|---|---|
| Everyday (253) | 22 | 12 | 12% (likely better, not proven) |
| Tricky (80) | 28 | 6 | 0.02% (clearly better) |
| All 333 | 50 | 18 | 0.01% (clearly better) |
| Typos (53) | 4 | 5 | 100% (the same) |

**Combining with the rules didn't help** once the models were fine-tuned. On the validation questions, the best combination was the fine-tuned model on its own.

## What was done

1. **2,767 new questions.**
   - Five Claude agents wrote practice questions, each with a different focus: lookups and small talk; analysis and root cause; Excel, dashboards and slide decks; follow-up conversations; and messy or misleading wording.
   - A sixth agent, a different model that never saw the practice questions, wrote **100 everyday and 40 tricky test questions**.
   - Any practice question too close in meaning to a test question was removed (28 removed; bge-small similarity 0.92 or above).
2. **The Haiku judge scored all 2,767**, exactly as the app does: **$0.42**, no failures. The practice questions came out at 895 Haiku, 1,161 Sonnet and 571 Opus.
3. **Fine-tuning** on 3,031 practice questions (the earlier 404 plus 2,627 new ones):
   - A fifth of the new questions (by chat thread) were kept back as validation, to pick the best epoch and the best combination with the rules. Validation used only new questions, because the rules had been tuned on the older ones.
   - Each model learned to give the judge's scenario and its reasoning, subtasks and output scores (1–5). Context and input still come from the rules, and the app's formula turns the scores into a tier, as before.
   - The whole model was trained except its word table. Training ran on the laptop's processor: bge-small took 19 minutes (best at epoch 4 of 6), mxbai-xsmall 15 minutes, EmbeddingGemma 47 minutes (3 epochs).
4. **Stage 0, before the new questions.** A better classifier on the saved vectors gave mixed results. A less-smoothed classifier on EmbeddingGemma's vectors reached 72.5% on tricky questions but only 82% on everyday ones. It couldn't be combined fairly with the rules, because the rules were tuned on the same practice questions.

**More questions alone also helped.** EmbeddingGemma as it comes, with a classifier trained on all 3,031 questions, rose from 81% to 87% on everyday questions. Fine-tuning added more on top.

**Caveats**
- The test questions were also written by Claude, though by a separate writer. Real users may ask differently, so real questions from the app are still the best check.
- The scores above were measured at full precision in PyTorch. The 8-bit version the app runs was checked again: see "In the app".

## Where everything is

All of this is uncommitted. Everything under `data/` is ignored by git.

| What | Where |
|---|---|
| The 2,767 questions and the judge's scores | `test/auto-eval/generated/` |
| The model the app runs: bge-small in 8 bits, with its word list and heads | `models/fine-tuned-bge-small/` (meant to be committed with the code) |
| Fine-tuned models (each with `heads.json`, the classifier weights) | `data/models/finetuned/bge-small`, `mxbai-xsmall`, `embeddinggemma` |
| The retrained bge-small that also scores context, at full precision (the source of the app's copy) | `data/models/finetuned/bge-small-ctx` |
| Original training files downloaded from Hugging Face (1.4 GB) | `data/models/train/` |
| Scripts, predictions and logs, including the 8-bit export (`export-onnx.py`, `quantise-weights.py`) and the retraining with context (`finetune-ctx.py`) | `data/experiments/finetune-2026-12-09/` |

To run it again, from `data/experiments/finetune-2026-12-09/` (use Git's bash; plain `bash` in PowerShell starts WSL instead):

```powershell
& "C:\Program Files\Git\bin\bash.exe" run-stage2.sh
```

That rebuilds the question list, trains the three baselines and the three fine-tuned models, and prints the results table. The run takes about 1.5 hours on the laptop.

## In the app

*Packaged on 9 December 2026; the word rules retired on 10 December; replaced by the round 2 model and then the round 4 model on 14 December, both packaged the same way. The figures in this section are the first model's.* The fine-tuned bge-small runs inside the app, on the server's processor, with no model call. It is the AI judge's only backup.

**What runs.** The model is in `models/fine-tuned-bge-small/`:
- `model.onnx` (34.5 MB) holds the model in 8 bits, in ONNX, a standard format for running models outside Python.
- `tokenizer.json` (0.7 MB) is its word list, which splits a question into word pieces.
- `heads.json` (0.2 MB) holds the five small tables that turn the model's 384 numbers into a scenario and four scores.

[src/agent/model-select-tuned.ts](../src/agent/model-select-tuned.ts) runs it with `onnxruntime-node` and `@huggingface/tokenizers`. Both were already installed, and they now count as the app's own dependencies. The model takes under a second to load, then 10–20 ms a question, depending on how busy the processor is.

**8 bits, done carefully.** The usual 8-bit conversion also rounds every intermediate result. Here that changed the tier on between 4 and 16 of the 386 test questions, depending on the variant.

So the app's copy rounds only the stored weights, with one scale per column. The runtime turns them back into ordinary numbers once, when it loads, and then does all the sums at full precision. That changed the tier on 1 question of 386, and that change happened to fix a miss. Node and Python give the same numbers to within 0.00001.

**Retiring the word rules.** The first packaged model scored reasoning, subtasks and output, but took the **context** score from the word rules. Context says whether a question follows on from earlier ones (1 = stands alone, 5 = a follow-up). It matters: a follow-up adds 0.6 to the complexity score, where the tiers are 1.2 apart.

So, to drop the rules, the model had to score context itself. Two ways were tried:
- **A fifth small head on the existing model,** without retraining. It missed obvious follow-ups such as "and for ETCH?" and "export that to Excel", and scored 85.9% on all 333 test questions. It was not used.
- **Retraining bge-small with context as a fifth thing to learn.** This is the same training as before: 6 epochs, 22 minutes. Context is read as its likeliest score, not an average, because the judge nearly always gives 1 or 5. This one is in the app.

| Same tier as the AI judge (8 bits, as the app runs it) | Word rules (retired) | First model, context from the rules | **Retrained model, its own context** |
|---|---|---|---|
| All everyday (253) | 88.1% | 92.1% | **91.7%** |
| All tricky (80) | 42.5% | 71.3% | **81.3%** |
| All 333 test questions | 77.2% | 87.1% | **89.2%** |
| Held-out questions with typos (53) | 90.6% | 88.7% | **86.8%** |
| Misses on all 333: too small / too big | 48 / 28 | 31 / 12 | **22 / 14** |

The retrained model is better on tricky wording and overall, and it picks too small a model less often. On everyday questions and typos, it is one question behind the first model.

Question by question against the word rules, it wins on tricky wording (34 to 3) and overall (55 to 15). Both splits have under a 0.01% chance of being luck. On everyday questions it leads 21 to 12, which is likely better but not proven (16%). On typos the rules lead 5 to 3, which could easily be luck (73%).

> **Changed on 24 December 2026.** The judge and the model now both pick, and the app asks when they differ (`POC_SELECTOR=both`); the admin page is gone. See [fine-tuned-model-explained.md](fine-tuned-model-explained.md#with-the-judge). The rest of this section describes how it was until then.

**How Auto uses it.** This is the default, `POC_SELECTOR=llm-then-model`:
1. **The AI judge decides whenever it answers.** The fine-tuned model scores every question too, and the model line's tooltip says whether it agrees.
2. **When the judge is down or out of quota,** the fine-tuned model decides, for the next minute.
3. **If the model can't load or run as well,** the default model (`POC_MODEL`) answers, with a budget from middling scores. That is what already happened when the judge failed with `POC_SELECTOR=llm`.

On the admin page (`/admin`), switching the AI judge off means the fine-tuned model picks alone. `POC_SELECTOR=model` does the same from the server's settings, and `POC_SELECTOR=llm` is the judge with no backup.

The old settings `POC_SELECTOR=llm-then-rules` and `rules` now mean `llm-then-model` and `model`, with a warning in the log. The rules' code stays in [src/agent/model-select-rules.ts](../src/agent/model-select-rules.ts) as the yardstick for the evaluation scripts, but the app no longer loads it, and it isn't in the Vercel build.

**On Vercel.** The build copies the model and the Linux version of its runtime (about 46 MB) beside the app. The function comes to 87 MB, of the 250 MB allowed. The Linux runtime couldn't be tried on this laptop. The admin page says whether the model works on the server it's running on. If it doesn't, the default model answers whenever the judge can't pick.

**Checking it again.** `npm run auto-eval:tuned` runs the app's own code on the 386 test questions and prints the table above, next to the retired rules. It makes no model calls and takes about 10 seconds. The tests are in `test/model-select-tuned.test.ts` (the model) and `test/model-select.test.ts` (how Auto falls back).

## Later

- **Deep now starts at 3.0** (28 December), and root cause no longer has its own line. The judge can name three more kinds of work, two of which are Deep from 2.2, and the app also asks when both methods agree but the model isn't sure. With these lines the app's model agrees with the judge on 87.6% of the MES test questions, 81.4% of the general ones and 85.9% of both. The model itself is the same. [fine-tuned-model-explained.md](fine-tuned-model-explained.md#with-the-judge) has the results.
- **Deep started at 3.1** from 23 to 28 December, not 3.4; root cause stayed at 2.6. The scores on this page are with the line that applied at the time. At 3.1 the app's model agreed with the judge on 89.4% of the MES test questions, 81.4% of the general ones and 87.1% of both, against 90.2%, 82.6% and 88.1% at 3.4. In exchange it matched 80.1% of an outside set of 1,700 labelled MES prompts, against 68.4%. The line was chosen on that set, so expect less on new prompts: counting its repeated prompts once, the gain is 75.8% to 82.8%.
- **Tried on 23 December, no gain:** training today's model (round 9) further. The upper six of its twelve layers got four more passes over 22,136 questions, now with three real-judge answers for each instead of one (about 3 hours on the laptop). On the 2,813 practice questions:

  | Model | Same tier as the judge |
  |---|---|
  | Today's model | **88.9%** |
  | After each of the four passes | 88.4%, 88.5%, 88.2%, 88.4% |
  | Four blends of the two (averaged weights) | 88.6–88.7% |

  MES practice questions rose by up to 1.1 points and general ones fell by about as much; both are small enough to be luck. The app keeps today's model, and the test questions weren't used. More passes over the same questions are not the way to a higher score.
- Win back the first round's tricky wording (74–75%, against 81% for the first model).
- Retrain with real questions from the app as they build up, scored by the real judge, and check them with `npm run auto-eval:tuned` and `judge/fair-real.py`.
- Done on 14 December: the real judge scored the round 2 questions and the fair test (round 4); a bigger model, bge-base, didn't help. EmbeddingGemma, ten times bge-small's size and too big for Vercel, is no longer planned.

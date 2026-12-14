# Round 2 fine-tuning (14 December 2026)

**Goal:** about 5,000 more questions, mostly MES (FAB-7 and other sites) and about 10% general, scored like the app's AI judge, then retrain the fine-tuned bge-small model on old plus new.

**Result:** the new model is clearly better on other sites' and general wording, the same on everyday FAB-7 questions, and slightly worse on the round 1 tricky questions (not a significant difference). **The app still uses the current model.**

## What was done

1. **Questions.** 8 writers (Claude Code helpers) wrote 5,207 questions from `brief.md`: H, I, J FAB-7; K Siemens Opcenter and electronics; L laser and photonics; M other MES systems and factories; N messy and tricky; O general (coding, SQL, master data, help, small talk). `merge.ts` removed 61 repeats and near-copies of the 3,400 old questions (8 of them close to old test questions), leaving 5,146: 4,110 train, 513 validation, 523 test.
2. **Scores.** The Anthropic API refused calls (the account's usage limit is reached until 1 January 2027), so Claude Code helpers running Haiku scored the questions with the judge's exact instructions plus 47 examples the real judge had scored (`judge/instructions.md`). Every question was scored twice by different helpers; general questions with an extra rule taken from how the real judge treats them (`judge/instructions-general.md`). Training counts a split decision half and half.
3. **Check against the real judge**, on 432 old questions hidden in the batches: first opinion 85.2% same tier, second 87.3%, both opinions agree with each other on 89.6%. The real judge agrees with itself on 91-93%.
4. **Training** (`finetune-v2.py`, the round 1 settings): 6,595 questions, 6 epochs, 66 minutes; best epoch 4, validation 84.5% (old validation 84.8%; the current model scores 83.7% there).
5. **Packaging** (`package.sh`): ONNX, 8-bit weights as in the app, 34 MB, in `data/models/candidate-v2/`.

## Results (`compare.ts`, the app's own code, 8-bit models)

Same tier as the judge. Round 1 tests are scored by the real judge; the new test by the Haiku helpers.

| Questions | Current | New | Only new right / only current right (chance) |
|---|---|---|---|
| Round 1 everyday (253) | 91.7% | 92.1% | 8 / 7 (100%) |
| Round 1 tricky (80) | 81.3% | 73.8% | 3 / 9 (15%) |
| **Round 1 all (333)** | **89.2%** | **87.7%** | 11 / 16 (44%) |
| Round 1 typos (53) | 86.8% | 86.8% | 3 / 3 |
| New: FAB-7 (198) | 84.3% | 89.9% | 18 / 7 (4%) |
| New: other sites (205) | 76.1% | 85.9% | 28 / 8 (0.1%) |
| New: messy, tricky (65) | 81.5% | 83.1% | 6 / 5 |
| New: general (55) | 74.5% | 78.2% | 10 / 8 |
| **New: all (523)** | **79.7%** | **86.2%** | 62 / 28 (<0.1%) |

Caution: the new model learned from the helpers' scores, and the new test is scored by the helpers too, so part of its gain there may be the helpers' habits rather than the real judge's.

## The fair test (majority of three opinions)

Every test question (856) has three opinions; the tier at least two give is the right answer (`judge/fair-*.py`, `judge/fair-compare.ts`). Round 1 tests: the real judge plus two helpers. Round 2 tests: three helpers. "Settled": all three agree (86% of questions). "Defensible": the model's tier is one that at least one opinion gave.

| Questions | All: current | All: new | Settled: current | Settled: new | Only new right / only current right (chance) |
|---|---|---|---|---|---|
| Round 1 everyday (253) | 89.3% | 91.3% | 94.6% | 95.5% | 10 / 5 (30%) |
| Round 1 tricky (80) | 86.3% | 78.8% | 87.3% | 81.0% | 3 / 9 (15%) |
| Round 1 all (333) | 88.6% | 88.3% | 93.0% | 92.3% | 13 / 14 (100%) |
| Round 1 typos (53) | 83.0% | 90.6% | 91.3% | 93.5% | 5 / 1 (22%) |
| Round 2 FAB-7 (198) | 84.3% | 89.9% | 88.6% | 93.7% | 18 / 7 (4%) |
| Round 2 other sites (205) | 76.1% | 87.3% | 78.0% | 90.4% | 29 / 6 (<0.1%) |
| Round 2 messy, tricky (65) | 83.1% | 84.6% | 89.1% | 90.9% | 6 / 5 |
| Round 2 general (55) | 67.3% | 81.8% | 75.6% | 91.1% | 13 / 5 (10%) |
| **Everything (856)** | **82.8%** | **87.7%** | **87.0%** | **92.0%** | 79 / 37 (<0.1%) |

A single opinion equals the majority on 93-95% of questions, so about 95% is the most a model can score against one opinion.

## Round 3: three opinions for every training question (no gain, not used)

Two more helpers scored every round 2 training and validation question (`judge/label-prepare.py`, batches 101–146, `judge/label-collect.py` → `items-v3.json`), so each has three opinions: real judge counted twice, helpers once. Trained with `finetune-v3.py` (6 epochs, best epoch 4, 99 minutes, log in `finetune-v3.log`), packaged with `package-v3.sh` into `data/models/candidate-v3`, scored with `probs.py` and `combos.py` (8 bits, as the app runs it).

| Fair test | Round 2 (in the app) | Round 3 |
|---|---|---|
| All 856 | 87.7% | 88.1% |
| Settled (all three agree) | 92.0% | 92.4% |
| Round 1 all (333) | 88.3% | 88.9% |
| Round 1 tricky (80) | 78.8% | 78.8% |
| Round 2 all (523) | 87.4% | 87.6% |
| Typos (53) | 90.6% | 86.8% |
| Real judge's single scores, round 1 (333) | 87.7% | 88.9% |

With typos (909 questions), only round 3 right 15, only round 2 right 14: luck. Averaging round 2 and 3 gave 88.1% too.

`combos.py --soft` reads the models without rounding first (expected scores added up, then cut at 1.8/3.0). On validation it looked better (round 2: 85.0% against 84.3%), because round 2's validation answers are averages of two opinions' scores; on the fair test it was worse (round 2: 86.6% against 87.7%; round 3: 86.0% against 88.1%). The app keeps rounding.

## The real judge again (llmgate, 14 Dec 2026, afternoon)

The real Haiku judge became reachable through llmgate, the team's LiteLLM gateway (`createLlm()` uses it when `ANTHROPIC_BASE_URL` is set). The user's cap is $5 in all. `judge/real-judge.ts` calls `judgeQuestion()` exactly as the app does, keeps every run per question in `judge/real-scores.json` and a spend ledger in `judge/real-spend.json` (it stops itself at $2).

| Run | Calls | Cost (our count) | llmgate's count |
|---|---|---|---|
| Pilot (20 test questions) | 20 | $0.0030 | not counted yet |
| Fair test: every test question to 3 real-judge runs | 2,215 | $0.3335 | $0.3279 |
| Round 2 training and validation questions, 1 run each | 4,623 | $0.6977 | $0.6952 |
| **Total** | **6,858** | **$1.0342** | |

A call is about 1,167 tokens in and 68 out (Haiku 5.5: $0.10 and $0.50 per million). No call failed.

**The real-judge fair test** (`judge/fair-real.py`): the right tier is the one at least two of three real-judge runs give (round 1 tests: the round 1 score plus two new runs).

- The judge with itself: all three runs agree on 93.6% of the 909 test questions; any two runs agree 95.6%. That is the ceiling for "matches the judge".
- The old fair test (helpers' majority) equals the real judge's majority on 89.7% (round 1 93.3%, round 2 87.0%).
- On round 2 training questions, one helper gives the real judge's tier 86.2% of the time, the helpers' majority 87.5%.

| Real-judge fair test | First model | Round 2 (in the app) | Round 3 |
|---|---|---|---|
| All 856 (no typos) | 83.1% | 85.7% | 86.2% |
| Settled (all three runs agree, 801) | 85.4% | 88.3% | 88.5% |
| Round 1 (333) | 88.6% | 87.4% | 88.3% |
| Round 1 tricky (80) | 80.0% | 73.8% | 75.0% |
| Round 2 (523) | 79.5% | 84.7% | 84.9% |
| Round 2 general (55) | 65.5% | 78.2% | 80.0% |
| Typos (53) | 86.8% | 86.8% | 86.8% |

**A bigger model (bge-base, 110M parameters, 768 numbers per question) did not help.** Trained on the round 3 answers (`finetune-v3.py ... bge-base-en-v1.5 bgebase-v3 - 3e-5 5`, 154 minutes, best epoch 5, validation 85.4% against bge-small's 85.6%), packaged with `package-base.sh` (8-bit file 111 MB against 34 MB): real-judge fair test 85.3% all, 87.3% settled, 83.7% round 2, 88.7% typos. Question by question against round 3 bge-small: only bge-base right 23, only bge-small right 31. Model size is not the limit.

The models sit where the helpers do (about 86-87% of the real judge), so the helpers' scores look like the limit. `judge/label-real.py` builds `items-v4.json`: round 2 training questions get the real judge's score at weight 3 next to helpers A, B and C at 1 each (half the weight, as round 1's real judge has), and round 2 validation questions are checked against the real judge's tier.

**Round 4: bge-small on `items-v4.json`** (`finetune-v3.py items-v4.json ... bgesmall-v4 - 5e-5 5`, 57 minutes, best epoch 5, validation now against the real judge 84.1%; `package-v4.sh` → `data/models/candidate-v4`):

| Real-judge fair test | Round 2 (in the app) | Round 3 | Round 4 |
|---|---|---|---|
| All 856 | 85.7% | 86.2% | 86.8% |
| Settled (801) | 88.3% | 88.5% | 88.9% |
| Round 1 (333) | 87.4% | 88.3% | 87.1% |
| Round 1 tricky (80) | 73.8% | 75.0% | 72.5% |
| Round 2 (523) | 84.7% | 84.9% | 86.6% |
| Round 2 general (55) | 78.2% | 80.0% | 83.6% |
| Typos (53) | 86.8% | 86.8% | 88.7% |

Question by question against round 2: only round 4 right 22, only round 2 right 13 (18% chance of luck). Validation was still rising at epoch 5. Next: `items-v4r.json`, the real judge's score only (weight 1000 against the helpers' 1, round 1 too), 7 epochs (`finetune-v4r.log`).

## Files

`brief.md`, `writers/` (questions as written), `questions.json` (merged and split), `judge/` (batches, helper scores, calibration), `judge-scores.json`, `items-v2.json`, `finetune-v2.py` and `finetune-v2.log`, `onnx-v2/`, `compare.ts`. The trained model is in `data/models/finetuned/bge-small-v2`, the app-ready copy in `data/models/candidate-v2`.

# Embeddings experiment: can meaning beat word rules?

*4 December 2026, with a re-run after the rules were improved the same day.* The word rules ([word-rules-explained.md](word-rules-explained.md)) pick the model and set the budget when the AI judge is down or switched off. They match words, not meaning. This experiment tested whether a small **embedding model**, running inside the app with no network, picks better, either alone or combined with the rules.

## Update: re-run with the improved rules

After the first run (below), the word rules were improved using the 320 newly scored questions, as this experiment recommended. A **fresh set of 100 everyday questions** was then written separately, by another Claude agent, purely for testing ([auto-without-judge.md](auto-without-judge.md#4-december-the-word-lists-extended)). The experiment was run again with the new rules:

| Same model as the AI judge | Word rules | Classifier alone | Classifier + rules |
|---|---|---|---|
| **100 fresh everyday questions**: the fair test | **90%** (5 too small) | 72% (21 too small) | 90% |
| 53 held-out questions | **89%** | 77% | 89% |
| The same 53 with typos | **91%** | 74% | 91% |
| 40 tricky-meaning questions | 40% | **48%** | 40% |
| *320 tuning questions (the rules were tuned on these)* | *93%* | *72%* | *93%* |

**What changed:** the settings for "classifier + rules" are chosen on the 320 tuning questions. With the improved rules, the best setting found is one where the classifier never overrides the rules, so the combination is simply the rules. That choice favours the rules a little, because they were tuned on those 320. The fresh set is fair to both, though: there the classifier alone gets 72% against the rules' 90%.

Embeddings still read tricky meaning better (48% against 40%), but on everyday questions they add nothing.

**Updated recommendation:** keep the word rules as the fallback and don't add embeddings. Their remaining advantage is on tricky wording, and with the AI judge on (the default) the fallback only decides during an outage. Collecting real questions from the app is still the best next step for both methods.

## In short (first run, before the rules were improved)

- **Embeddings alone are not better than the rules.**
- **Combined with the rules, a classifier on embeddings is somewhat better on new phrasing, and much better on questions whose words mislead.** It's slightly worse on the questions the rules were written around.
- **The biggest finding is about the rules themselves:** on 320 freshly written questions, they matched the judge **72%** of the time, not the 89% measured earlier.

| Same model as the AI judge | Word rules | Classifier + rules |
|---|---|---|
| 320 new questions (cross-validated) | 72%, 71 picked too small | **77%, 38 picked too small** |
| 53 held-out questions (the rules' "home style") | **89%** | 83% |
| The same 53 with typos | **87%** | 83% |
| 40 tricky-meaning questions (written separately) | 35% | **48%** |
| **All 466 tested questions** | 72% | **76%** |

**Recommendation:** don't add embeddings to the app yet. The gain is real but modest (about 3–4 points overall) and uneven, and it brings about 460 MB of development packages, a 23 MB model file and extra work to deploy. The cheaper next step is to improve the rules with the 320 newly scored questions, and to collect real questions from the app. Details at the end.

## What was tried

**An embedding model:** a small neural network that turns a sentence into 384 numbers capturing its meaning, so questions that mean the same thing get similar numbers even with different words. It runs inside the app on the CPU, with no network or API key. Two were tested, both downloaded once into `data/models/`:

| Model | Size | Notes |
|---|---|---|
| all-MiniLM-L6-v2 | 23 MB | made for comparing sentences; did better here, so the results below use it |
| bge-small-en-v1.5 | 34 MB | a newer small model; slightly worse here |

**Two ways of using the numbers** ([src/agent/model-select-embed.ts](../src/agent/model-select-embed.ts)):
1. **Nearest examples:** find the 3–10 questions the judge already scored that are most similar, and copy their scores and scenario, weighting the closest more.
2. **A small trained classifier** (logistic regression): it learns which directions in the 384 numbers go with each scenario and each score from 1 to 5, then predicts the scores of a new question.

**Five ways of combining with the rules:**
- the embeddings alone;
- the rules alone;
- the embeddings only when they are confident;
- a blend of the two sets of scores;
- **"max":** each score is the larger of the two, and the scenario comes from the embeddings when they are fairly sure, else from the rules.

"Max" came out best for both methods. It leans towards the bigger model, which matters most here, because a pick that's too small can stop an answer with "This question needs more than its budget".

## The questions

| Set | Questions | Written by | Used for |
|---|---|---|---|
| Original training part | 84 | me, before the rules (Dec 3) | examples |
| **Extra training questions** | **320** | me, for this experiment: many phrasings per need, indirect requests, 25 follow-up threads | examples, and **tuning** (the rules were never tuned on them) |
| Original held-out part | 53 | me, before the rules | final test |
| Held-out with typos | 53 | the same, with 1–2 typical slips each | final test |
| **Tricky-meaning questions** | **40** | **a separate writer** (another Claude agent that never saw the rules or the training questions), asked to hide each question's category from its words | final test |

The AI judge scored all 360 new questions for **$0.054** (in [test/auto-eval/judge-scores.json](../test/auto-eval/judge-scores.json)). The judge spend for the whole piece of work, including the earlier runs, is about **$0.10**.

**The settings were chosen on training questions only:**
- **The 1,728 nearest-examples settings** were scored by leaving one question out at a time: each question was scored from all the *other* examples.
- **The 136 classifier settings** (4 classifier set-ups × 34 ways of combining) were scored by 5-fold cross-validation: the questions were split into five groups, and each group was predicted by a classifier trained without it.

Both were scored on the 320 extra training questions. The chosen settings were then run **once** on the three test sets.

## Results

### Tuning set: 320 new questions, each predicted without itself

| Method | Same model as the judge | Within one tier | Too small / too big | Same scenario |
|---|---|---|---|---|
| Word rules | 72% | 94% | 71 / 19 | 78% |
| Nearest examples alone | 63% | 93% | 80 / 38 | 58% |
| Nearest examples + rules ("max") | 72% | 97% | 41 / 48 | 72% |
| Classifier alone | 72% | 99% | 68 / 22 | 77% |
| **Classifier + rules ("max")** | **77%** | **100%** | **38 / 37** | **81%** |

### Final test sets

| Method | 53 held-out | With typos | 40 tricky-meaning |
|---|---|---|---|
| Word rules | **89%** (96% scenario) | **87%** | 35% (33% scenario) |
| Nearest examples alone | 60% | 55% | 48% |
| Nearest examples + rules | 83% | 75% | 45% |
| Classifier alone | 77% | 74% | 48% (**60%** scenario) |
| **Classifier + rules** | 83% (94% scenario) | 83% | **48%** |

The rules and both combinations stayed within one tier of the judge on all 53 held-out questions, with and without typos. Nearest examples alone did not (98%, and 96% with typos).

### Would more examples help?

The classifier was trained on growing shares of the examples, cross-validated as above:

| Examples | Classifier alone | Scenario right | Classifier + rules |
|---|---|---|---|
| ~85 | 65% | 63% | 73% |
| ~170 | 69% | 70% | 75% |
| ~255 | 70% | 75% | 75% |
| ~340 | 72% | 77% | 77% |

It is still rising, by about 2 points per doubling at the end. About 1,000 examples might give the combination 79–80%. Scoring them is cheap (about $0.15 per 1,000); writing realistic, varied questions is the real cost. Real questions from the app would be better still.

### Speed and size

| | |
|---|---|
| Loading the model from disk | about 0.3 s, once, when the app starts (17 s the very first time, including the download) |
| Embedding one question | about 2 ms |
| Classifier prediction | well under 1 ms |
| Model file | 23 MB (MiniLM) |
| Packages | `@huggingface/transformers` 4.3.2 brings about 460 MB, mostly the model-running engine (`onnxruntime-node`, 301 MB, with builds for every operating system) |

**On Vercel**, a function may be at most 250 MB, so the 301 MB engine won't fit as installed. Deploying it would mean using the engine's smaller WebAssembly build. That still needs checking, so it is extra work before embeddings could go live.

## What this means

1. **The word rules generalise less well than measured before.** On 320 questions written with deliberately varied phrasing, they matched the judge 72% of the time, and 71 of the 320 got too small a model. The earlier 89% came from held-out questions written in the same batch and style as the ones the rules were tuned on. 72% is the more realistic estimate for new users' phrasing. On questions written to hide their category, the rules managed 35%.
2. **Embeddings alone don't fix that.** With about 400 examples, nearest examples (63%) and the classifier (72%) are no better than the rules on fresh phrasing, and worse on the original held-out set.
3. **Meaning plus words does help:**
   - **On fresh phrasing:** 77% against 72%, and **about half as many too-small picks** (38 against 71), which are the ones that can stop an answer.
   - **On tricky meaning:** 48% against 35%, and the right scenario 60% of the time against 33%.
   - **The cost:** it loses 6 points on the original held-out set (3 of 53 questions), and picks a bigger model more often, which costs more during outages.
4. **More examples would help slowly**, about 2 points per doubling.

## Recommendation

Embeddings help, but not yet enough to justify their weight in the app. In order:

1. **Improve the word rules with the 320 newly scored questions.** They show exactly which phrasings the rules miss ("what went wrong", "what's behind", "where did they go", indirect export and dashboard requests…). This needs no new packages, and keeps the rules instant and easy to explain. A fresh set of test questions is needed to measure it fairly, since these 320 would become tuning data.
2. **Collect real questions.** With the judge on, every question in the app already gets the judge's scores and the rules' pick in the server log. A few weeks of real use gives the best possible examples, for the rules or for embeddings.
3. **Revisit embeddings with around 1,000 real examples**, as "classifier + rules". The code and measuring script are ready for it.

**If you'd rather have the meaning-aware fallback now**, "classifier + rules" can be wired in as the fallback in about half a day. That includes loading the model at startup, keeping the rules as the last resort, and the deployment check above. It would make fallback picks somewhat better on new phrasing and on tricky questions, at the costs listed.

## Run it again

```powershell
npm run auto-eval:embed
```

It reports every set, the fresh one included. The models must already be in `data/models/`. Add `-- --download` to fetch them first (about 56 MB), or `-- --details` to list every test question.

## Files

| What | Where |
|---|---|
| The scorer: embedding, nearest examples, classifier | [src/agent/model-select-embed.ts](../src/agent/model-select-embed.ts) (not used by the app) |
| The experiment script | [scripts/auto-eval-embed.ts](../scripts/auto-eval-embed.ts) |
| The new questions (tuning, tricky-meaning and fresh) | [test/auto-eval/questions-extra.json](../test/auto-eval/questions-extra.json) |
| The judge's scores for all questions | [test/auto-eval/judge-scores.json](../test/auto-eval/judge-scores.json) |
| Tests of the maths (no model needed) | [test/model-select-embed.test.ts](../test/model-select-embed.test.ts) |
| The downloaded models | `data/models/` (not in git) |

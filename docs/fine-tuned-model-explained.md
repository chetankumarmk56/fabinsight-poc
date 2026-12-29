# How the fine-tuned model picks the model: a complete guide

*10 December 2026, updated 15 December for the round 9 model now in the app, and 24 December for how it works with the AI judge.* Beside the AI judge, every question is also scored by a fine-tuned **bge-base** that runs inside the app ([src/agent/model-select-tuned.ts](../src/agent/model-select-tuned.ts)). This guide explains what it learned, how it was trained, and how its answers become Fast, Balanced or Deep. The numbers and how they were measured are in [fine-tuning-experiment.md](fine-tuning-experiment.md).

```mermaid
flowchart TD
  Q["Question, after up to three earlier ones"] --> T["Tokenizer: splits it into word pieces"]
  T --> M["bge-base, fine-tuned: 12 layers"]
  M --> V["Meaning vector: 768 numbers"]
  V --> S["Scenario (7 kinds): also sets the budget"]
  V --> R["Reasoning 1–5"]
  V --> U["Subtasks 1–5"]
  V --> O["Output 1–5"]
  V --> C["Context 1–5"]
  I["Input size: measured from the length"] --> W
  R --> W["Weighted score: 0.3R + 0.25S + 0.2O + 0.15C + 0.1I"]
  U --> W
  O --> W
  C --> W
  W --> T{"Tier rule"}
  S --> T
  T --> F["Fast (Haiku): below 1.8"]
  T --> B["Balanced (Sonnet): in between"]
  T --> D["Deep (Opus): 3.0 and above"]
```

## In short

**The model doesn't choose Haiku, Sonnet or Opus directly.** It copies the AI judge's scoring sheet.

- **What the judge gives:** for every question, it names a scenario and gives four scores from 1 to 5.
- **What the app does with those:** it has always turned those scores into a tier with a fixed formula.
- **What the fine-tuned model learned:** to fill in the same sheet the judge would. The same formula then picks the model.

So "classifying" a question is really five small classifications plus one formula:
1. **Scenario:** one of 7 kinds. (Since 28 December 2026 the judge can name three more, which this model hasn't learned.)
2. **Reasoning:** 1–5.
3. **Subtasks:** 1–5.
4. **Output:** 1–5.
5. **Context:** 1–5.

Input size is the one part that isn't learned: it's measured from the question's length.

**Fine-tuning** means taking a model that already understands English and adjusting its internal numbers. It was shown about 22,200 questions with the judge's answers until it gave the same answers itself.

## 1. What it copies: the judge's scoring sheet

| Score | What it measures | 1 means | 5 means | Weight |
|---|---|---|---|---|
| Reasoning | Steps of thinking needed | Read a value | Root cause across several sources | 0.30 |
| Subtasks | Separate data lookups or jobs | One tool | Many, or custom SQL | 0.25 |
| Output | Size of the answer | One fact | A slide deck (4 = dashboard or Excel) | 0.20 |
| Context | How much it leans on earlier questions | Stands alone | Can't be understood without them | 0.15 |
| Input | Length of the question (measured) | Up to 40 tokens | Over 3,000 tokens | 0.10 |

**The formula** ([src/agent/budget.ts](../src/agent/budget.ts)): weighted score = 0.3 × reasoning + 0.25 × subtasks + 0.2 × output + 0.15 × context + 0.1 × input.
- **Below 1.8:** Fast (Haiku).
- **3.0 and above:** Deep (Opus). When the judge says the work is on a **long document**, or a **rollout** (building something and putting it live), it is already Deep from 2.2.
- **In between:** Balanced (Sonnet).

Until 15 December 2026, Deep started at 3.0 for every question. Many questions scored right beside that line, so one point on one score changed the tier. It then moved to 3.4, where fewer questions fall, with root-cause questions kept on the strongest model from 2.6. On 23 December it came down to 3.1: on an outside set of 1,700 MES prompts with their own labels, 3.4 sent most of the planning and review work labelled Opus to Balanced. The model matches 80.1% of those labels at 3.1, against 68.4% at 3.4, and agrees with the judge about 1 point less often on our own test questions (87.1%, from 88.1%).

On 28 December it went back to 3.0, and root-cause questions lost their own line at 2.6, which had sent simple "which step is slowest?" questions to Opus. Questions close to the line are now less of a problem than in early December, because the app asks when it isn't sure.

**Context counts only for a real follow-up** (a score of 4 or 5). After unrelated questions in the same chat, the judge gives 1, 2 or 3 more or less at random, so those all count as 1. A question therefore gets about the same tier late in a chat as in a new one.

**Scenario** affects the tier only for document and rollout work, which only the judge names. It mostly shapes the dollar budget, through the expected number of data rounds and the answer's length. From this model it's one of: greeting, lookup, analysis, root cause, export, dashboard, deck. The judge can also say document, config or rollout.

**Input size** is worked out, not learned. Tokens are estimated as characters ÷ 3.6, then:

| Tokens | Input score |
|---|---|
| Up to 40 | 1 |
| Up to 200 | 2 |
| Up to 800 | 3 |
| Up to 3,000 | 4 |
| More | 5 |

## 2. The training data

**The model in the app (round 9, 15 December 2026)** learned from **22,195 questions**, all scored by the real AI judge exactly as the app asks it:

| Questions | From | About |
|---|---|---|
| 2,485 | Round 1, 10 December | FAB-7 (details below) |
| 4,110 | Round 2, 14 December | FAB-7, Siemens Opcenter, laser and photonics, other MES, messy wording |
| 8,833 | Round 5, 14 December | MES end users and MES developers, at many kinds of plant |
| 6,767 | Rounds 7 to 9, 15 December | General questions only lightly related to MES: explanations, emails, sums, Excel, code, small talk |

- **Who wrote them:** Claude agents, each with its own kind of people and topics. Near-copies of any test question were removed.
- **Cost of the judge's answers:** about $5.50 in all, test questions included: $0.42 for round 1 and $5.09 since.
- **Validation:** 2,813 more questions, used to choose the best pass through the data.
- **Test:** 1,981 questions kept out of training, each with three real-judge answers: 808 MES, 317 general, 856 from rounds 1 and 2. (23 of them, nearly all under four words such as "hi" or "list hot lots", also turn up in training. Leaving them out changes no score by more than 0.3 points.)

**Round 1 (10 December), which everything builds on:**

- **Questions:** 3,031 practice questions.
  - 404 come from the earlier test sets.
  - 2,627 were written by five Claude agents, each with its own focus: lookups and small talk; analysis and root cause; Excel, dashboards and decks; follow-up conversations; messy or misleading wording.
- **Answers:** the Haiku judge scored every question exactly as it does in the app. That cost $0.42, including the test questions.
- **Tier mix:** 1,063 Fast, 1,322 Balanced and 646 Deep.
- **Scenario mix:**
  - lookup 1,196
  - root cause 497
  - analysis 464
  - export 264
  - deck 256
  - dashboard 237
  - greeting 117
- **How it was split:**
  - **Learning:** 2,485 questions to learn from.
  - **Validation:** 546 questions to check progress during training, which was a fifth of the new conversations, kept whole so a follow-up never sat on the other side from its first question.
  - **Test:** 386 questions never used in training. These are 333 written by a separate writer that never saw the practice questions, plus 53 copies with typos.
  - **Duplicates:** practice questions too close to a test question were removed.
- **What the model reads:** up to three earlier questions and the new one, joined with " | " (until 15 December, only the previous one). For example: `How many lots are on hold right now? | and for ETCH?`. That's how it can tell a follow-up from a fresh question.

The questions and the judge's scores are in `test/auto-eval/generated/`.

## 3. The model: bge-base

An **embedding model** reads text and outputs a fixed list of numbers, called a vector, that captures its meaning. Questions that mean similar things get similar numbers.

**BAAI's bge-base-en-v1.5:**
- **Size:** 12 layers and about 109 million internal numbers ("weights").
- **Word table:** 23.4 million of those weights are a word table covering 30,522 word pieces.
- **Output:** 768 numbers per question.
- **Licence:** MIT.

**Why bge-base:** until 15 December the app used its little sister bge-small (34 MB). Trained on the same questions, bge-base and ModernBERT (150 MB) both match the judge slightly more often. bge-base is the smaller and faster of the two (111 MB in 8 bits), fits on Vercel, and was the first to pass 90% on MES questions.

**Why fine-tune at all:** as it comes, the model understands general English but not "what's hard for our fab agent". In the first tests, bge-small with only a simple classifier on top matched the judge on 76 of 100 new everyday questions; fine-tuned, it matched 96.

## 4. The five "heads": turning 768 numbers into answers

Each head is a small table of weights: 768 × 7 for scenario, and 768 × 5 for each score. They're stored in `models/fine-tuned-bge-base/heads.json`. (A sixth one, for the tier itself, helped in training; the app doesn't use it.)

How one head works:
1. Multiply the question's 768 numbers by the table. That gives one number per possible answer.
2. Turn those numbers into chances that add up to 100% (a step called softmax).

## 5. Fine-tuning, step by step

1. **Start point:** BAAI's trained bge-base, plus the heads with random weights.
2. **Batches:** take 16 questions at a time. Each goes through the model, the five heads, and out comes a set of chances.
3. **Measure the error ("loss").** For each head, check how much chance it gave to the judge's actual answer. If it gave the right answer 95%, the loss is small; if 5%, it's large. The five losses are added up.
4. **Adjust.** A method called backpropagation works out, for each weight, which direction reduces the loss. An optimiser (AdamW) then moves every weight a small step that way.
   - **The model's weights move very gently** (learning rate 0.00003), so it keeps its English knowledge.
   - **The heads move faster** (0.001), because they start from nothing.
   - **The word table is frozen**, so its knowledge of rare words and typos stays as BAAI trained it.
5. **Repeat.** One pass through all 22,195 questions is an epoch: 1,388 batches. It ran 5 epochs, and after each one the validation questions were checked for how often they got the real judge's tier:

   | Epoch | 1 | 2 | 3 | 4 | 5 |
   |---|---|---|---|---|---|
   | Same tier as the judge | 86.5% | 88.2% | 88.5% | 88.6% | **88.7%** |

   The best epoch is kept; here it was the last, though the gains had almost stopped by the third.
6. **Cost:** 2 hours 23 minutes on a cloud machine's processor, with no graphics card.

**Two training details:**
- During training, 10% of the 768 numbers are randomly blanked ("dropout"), so the heads don't lean on any single number.
- The vector is multiplied by 10 before the heads, which helps them become confident sooner.

- Each question's target is the judge's answer. Where the judge scored a question two or three times, the target is shared between its answers.

The training script is `finetune-v7.py` in `data/experiments/finetune-r5/`, with `--lr 3e-5 --epochs 5 --seed 1`.

## 6. Reading the answer

- **Scenario:** the likeliest one.
- **Reasoning, subtasks and output:** the average of 1–5, weighted by the chances, then rounded. If subtasks is 50.6% "3" and 48.8% "4", the average is 3.49, which rounds to 3.
- **Context:** the likeliest score, not an average. The judge nearly always gives 1 or 5, and averaging would land on a 3 it rarely uses.

## 7. Two real questions, worked through

These are the actual chances from the model in the app (round 9).

**"Why did probe yield dip last week?"** (no earlier question)

| Head | Chances | Result |
|---|---|---|
| Scenario | root cause 100.0% | root cause |
| Reasoning | 4 = 91.4%, 5 = 8.6% (average 4.09) | 4 |
| Subtasks | 4 = 83.9%, 3 = 16.0% (average 3.84) | 4 |
| Output | 3 = 99.9% | 3 |
| Context | 1 = 92.6% | 1 |
| Input | 10 tokens (measured) | 1 |

Score = 0.3×4 + 0.25×4 + 0.2×3 + 0.15×1 + 0.1×1 = **3.05**. That is above 3.0, so it's **Deep (Opus)**. Asked three times on 28 December, the real judge gave the same scores twice, and once gave subtasks 3 instead of 4. That makes 2.8, which is Balanced, so that time the app would show the card. Most differences look like that: one point on one score, right beside a cut-off.

**"and for ETCH?"** after "How many lots are on hold right now?"
- **What it reads:** the word pieces are `how many lots are on hold right now ? | and for etc ##h ?`.
- **What it says:** it's a lookup (100.0%), reasoning, subtasks and output are all 1, and context is 5 (95.4%). It recognised the follow-up.
- **The result:** 0.3 + 0.25 + 0.2 + 0.15×5 + 0.1 = **1.6, so Fast (Haiku)**. Context alone added 0.6.

## 8. Packaging for the app

- **Format:** the model was converted to ONNX, a standard format for running models outside Python. The weights are stored in 8 bits (111 MB) and turned back into full numbers when it loads. GitHub takes files up to 100 MB, so the model is kept in two parts that the app joins.
- **How it runs:** the app uses `onnxruntime-node` and a JavaScript tokenizer, all inside the app with no API call. It takes about a second to load, then 80–100 ms a question, depending on how busy the processor is.
- **Checked against Python:** Node gives the same answers as Python on 1,979 of the 1,981 test questions. The other two are long questions that the Python check cut short at 128 word pieces; the app reads up to 256.

## 9. When it decides, and how well

- **Judge and model pick the same tier:** that tier's model answers.
- **They pick different tiers:** the app asks you which of the two to use. See "With the judge" below.
- **They pick the same tier, but this model gives another at least a 30% chance:** the app asks too (since 28 December 2026).
- **Judge down:** the model decides for the next minute. Fast picks step up to Balanced, because Haiku is probably down too.
- **Judge off** (`POC_SELECTOR=model`): the model decides alone.
- **Model can't run:** the judge decides alone. If the judge is down too, the default model answers.
- **Model deciding alone, and not sure:** when it's too close to call, the app asks you which model to use. See "When it asks you" below.

**Accuracy, against the majority of three real-judge answers, on questions the model never trained on:**

| Test | Questions | Same tier as the judge | The judge with itself |
|---|---|---|---|
| **MES**, end users and developers | 808 | **89.4%** | 96.5% |
| MES, asked on their own (not later in a chat) | 516 | 90.1% | 97.0% |
| **General**, lightly related to MES | 317 | **81.4%** | 95.2% |
| Both together | 1,125 | 87.1% | 96.1% |
| Rounds 1 and 2 | 856 | 90.4% | 97.7% |

- **These are with the lines used from 23 to 28 December 2026** (Deep from 3.1, root cause from 2.6). With today's lines they are 87.6% for MES, 81.4% for general, 85.9% for both and 88.7% for rounds 1 and 2. (The second row wasn't measured again.) The judge's saved answers are from before it knew the three new kinds.
- **Earlier still:** with 3.4, the line until 23 December 2026, they were 90.2%, 90.7%, 82.6%, 88.1% and 91.5%; older documents and reports quote those.
- **How sure these numbers are:** the same training from another random start scored 1.7 points lower on MES (88.5% against 90.2%, with the line at 3.4), so expect about 87–90% on your own questions, not exactly 89.4%.
- **Before 15 December** the app's model scored 71.9% on the same MES questions. Better training data, the new Deep rule and the chat rule each closed part of the gap.
- **Wrong by two tiers** (Fast instead of Deep, or the other way round) almost never happens.

`node data/experiments/finetune-r5/app-check.ts` checks these numbers through the app's own code, and `npm run auto-eval:tuned` checks the first-round tests. [fine-tuning-experiment.md](fine-tuning-experiment.md) tells the whole story.

### When it asks you

Added on 23 December 2026, for when the model decides alone. A score right by a line can fall either way, so a guess there is often wrong. The app now works out how likely each tier is: every mix of scores the model thinks possible goes through the same scoring and the same lines (1.8 and 3.0), and the chances are added up. **If another tier has at least a 10% chance, the app asks** which of the two models to use, sends nothing until you pick, and prices the budget on your pick.

Measured with the lines used until 28 December 2026 (Deep from 3.1, root cause from 2.6):

| On the test questions | MES (808) | General (317) |
|---|---|---|
| Right without asking | 89.4% | 81.4% |
| How often it asks | 16.8% | 22.7% |
| Wrong picks among the questions it asks about | 29% | 49% |
| Wrong picks among the rest | 7.0% | 9.8% |
| **Right with asking, if the person picks the judge's model** | **94.1%** | **92.4%** |

- **The last row is the best case.** Someone who always takes the suggested model gets the first row.
- **Why not just "close to a line"?** A question can sit near a line and still be clear. "Which lots are on hold, and why?" scores 1.75, but the model is 99% sure it is Fast. For the same number of questions asked, the chances catch more wrong picks: asking on 20% of MES questions gave 95.3%, against 93.8% by distance (measured with the line at 3.4).
- **Why 10%?** It was chosen on the practice questions, not the test ones. Asking more often helps less each time: at 5% it asked about 21% of MES questions for 95.4% (also at 3.4).
- **To change it,** set `POC_ASK_FROM` (0.1 is 10%; above 1, it never asks).
- **It doesn't ask** when you picked a model in the menu, or when one of the two is Haiku while the judge is down (Haiku is probably down too).

### With the judge

Since 24 December 2026 the judge and this model both pick, and the app asks when they differ. Since 28 December it also asks when they agree but this model gives another tier at least a 30% chance (`POC_ASK_WHEN_AGREED_FROM`).

**How often it is right, if the person picks the right one on the card.** How often the card shows is in brackets.

| Prompts | Rules of 24 December | Rules of 28 December |
|---|---|---|
| **300 new ones, run once** | **83.3%** (16%) | **89.7%** (28%) |
| 200 written earlier the same day | 90.5% (14%) | 98.5% (21%) |
| 1,700 from a separate file, labelled by someone else | 91.4% (19%) | 98.5% (28%) |

- **Trust the first row.** The new rules were made after studying the 200, and tuned on part of the 1,700.
- **Of the 31 wrong ones in the 300,** 25 went to a bigger model than needed and 6 to a smaller one.
- **The right answers for the 300 and the 200 come from AI labellers,** and nobody has checked them yet. Where both labellers were sure (169 of the 300), it was right on 97.6%.
- **Someone who always takes the highlighted model** gets 80.7% on the 300, against 77.0% with the old rules.

The rest of this section was measured on 24 December, with that day's rules.

| | MES (808) | General (317) | A separate file, labelled by someone else (1,700) |
|---|---|---|---|
| How often they differ, so it asks | 10.8% | 18.3% | 18.8% |
| Right when they agree | 99.2% | 98.1% | 89.4% |
| **Right overall, if the person picks the right one** | **99.3%** | **98.4%** | **91.4%** |
| Right overall, if the person always takes the judge's pick (the same as the judge alone) | 98.4% | 97.2% | 83.9% |
| *Before: this model alone, asking when not sure, and the person picks the right one* | *94.1%* | *92.4%* | *89.6%* |

- **The first two columns flatter it.** "Right" there means the judge's own majority answer over three runs, so a method that includes the judge is bound to score high. The last column is the fair one: its labels don't come from our judge.
- **Most of what is still wrong** in the last column is Deep questions that both call Balanced: 83.7% of those labelled Deep come out right, against 98.0% of Fast and 93.5% of Balanced.
- **Who is right when they differ?** In the last column the judge 192 times, this model 127 times, neither once. That is why the card highlights the judge's pick.
- **Measured** through the app's own code with the judge's saved answers. In the live app the judge can answer slightly differently each time: it agrees with itself on 95–97% of questions.
### Is it about work at all?

Added on 23 December 2026. The app only answers questions about the fab, manufacturing and work. This model decides that too (since 24 December also while the AI judge is on), with one more small head, the **topic head** (`topic.json`).

- **It reads the middle of the model, not the end.** The five heads read the 768 numbers that come out at the end. Training bent those towards how hard a question is, and what it is about got lost: a topic head on them caught only about 80% of off-topic messages. Halfway through (after layer 6 of 12) the subject is still there.
- **The model itself didn't change.** The head was trained on its own, and the model's files are the same byte for byte; a 145-byte extra part makes the middle layer readable. On 1,578 test questions, every score is the same as before, so the tier picks are too.
- **It learned from** the 22,136 training questions, which all count as work apart from about 40 that were moved or left out, plus about 5,400 new messages: 3,105 off-topic ones and 2,262 near the line (work that sounds private, mixed messages, follow-ups).
- **Retrained the same evening.** The first version let short everyday questions through ("how's the weather?", "will it rain tomorrow?"): one word carries the subject, the rest reads like small talk, and two such questions had been left marked as work. About 1,190 short examples were added, with private and work subjects in the same sentence shapes ("how's the weather", "how's the yield").
- **It reads the new question by itself.** After a few work questions, a change of subject reads like more work. A bare "why?" says nothing about its subject, so it goes through.
- **It turns a question away from a 70% chance.** Lower catches more and turns away more real work.
- **From 90%, the first message of a chat has no way past; everything else goes to a small Haiku call too** (since 29 December 2026, `FINAL_FROM` in `src/agent/topic.ts`). Before that the line was 85%, and the app asked the person instead, with a button. Of the 144 caught below, 132 are at 85% or more.
- **It scores the parts of a message too** (since the same day). "What's the WIP status and give me a movie suggestion" gets 6.7 out of 10 as a whole, but its halves get 0.2 and 9.7. When one part is at 70% or more and another below 50%, it isn't turned away at once, whatever the whole message gets: Haiku looks at it first. The [README](../README.md#what-it-answers) says what happens then.

- **Retrained on 24 December 2026,** from where it was, on about 10,400 examples: some 8,300 new ones, among them about 1,700 pairs that share words but not their answer ("my wife had a baby, how many days leave do I get" and "my wife had a baby, suggest a nice name"), and about 2,100 older work questions. Jokes, insults and personal chat with the app now count as off topic. On 450 new messages, off-topic ones getting through fell from 45 of 200 to 11, and work ones turned away from 26 of 250 to 12. It is weakest on short Hindi follow-ups, as the model underneath is an English one.
- **Retrained on 28 December 2026** with about 850 more examples of one to five words, half work and half not, as very short messages were its weak spot ("good movies" got the button, "good books" went through). On 216 new short messages, off-topic ones getting through fell from 16 of 102 to 5, and work ones turned away from 9 of 114 to 2. The 450 messages above stayed about level: 13 of 200 get through and 7 of 250 are turned away. The table and notes below are for the version before it.

| On messages it had never seen | Result |
|---|---|
| Off-topic messages caught, mostly short ones | 144 of 157 (91.7%), against 138 (87.9%) for the first version; the aim was 95% |
| Real questions wrongly turned away | 8 of 1,981 (0.4%): 1 of the 808 MES ones ("can you make coffee lol"), 6 of the 317 general ones (some of them truly off topic) and 1 of the 856 from rounds 1 and 2 |
| Short work messages, office help, small talk and follow-ups, wrongly turned away | 1 of 128 (0.8%): "is Ravi in today?" |

- **What it misses** is mostly school sums ("area of a circle radius 5"), festivals, and talk about the weather that never names it ("why is it so humid lately"). The answering model's instructions carry the same rule: it declined 28 of the 29 that got past the first version.
- **What it wrongly turns away** is mostly work in everyday words ("what temperature is the oven for soft bake"). Some of these are at 85% or more too (5 of the 8 real questions in the table, and "is Ravi in today?"). From 90% they must be reworded.
- **The AI judge does this better** when it is on: 357 of 360 caught (99.2%) on a similar test, with no MES question turned away.
- **How often each test was looked at.** The table's messages were looked at once, with everything already fixed. They were written by a helper that saw no training examples; 115 of its 400 were left out because the training examples had the same or nearly the same words. Two earlier tests became practice after they were used, so they aren't counted here. The judge's 360 are from the first of those, which its instructions were never adjusted to.
- **If another model replaces this one, fit the topic head again** and measure it again. The head only fits the middle layer it was trained on, and `model.onnx.part-02` names that layer.

## Limits

- **It copies the judge, mistakes included.** Asked the same question twice, the judge picks the same tier about 96% of the time, so that's about the most any model copying it can reach. This one is at 88–92%, depending on the kind of question; the gap is mostly close calls next to a cut-off.
- **Most training questions have one real-judge answer.** Where the judge wobbles, the model learned whichever answer it happened to give.
- **No reasons in words.** Its reason line is only "reads like a lookup (99% sure)".
- **Long questions get cut.** It reads at most 256 word pieces.
- **The test questions were also written by Claude.** Real users' questions are the best next check.

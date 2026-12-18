# How the word rules work: a complete guide

*3 December 2026, updated 4 December.*

> **Retired on 10 December 2026.** The app no longer uses the word rules. A fine-tuned model replaced them as the AI judge's backup: see [fine-tuning-experiment.md](fine-tuning-experiment.md). The code stays in `src/agent/model-select-rules.ts` as a yardstick for the evaluation scripts. This guide is kept as a record.

Before each answer, FabInsight's **Auto** setting has to size up the question: how hard it is, how much data it needs, and what kind of answer it wants. From that it picks the model that answers (Fast, Balanced or Deep) and sets the question's dollar budget.

Two methods can do this sizing up:

- **The AI judge:** one call to Claude Haiku 5.5, which reads the question and scores it.
- **The word rules:** this guide's subject. They work out the same scores from the question's words, with no AI and no model call.

This guide explains the word rules completely:
- every step they take, in order;
- every word list they use, in full;
- the code, with links to the exact lines;
- worked examples traced through the real code;
- how well they match the judge, and where they go wrong.

**Where they live:**
- All the rules are in one file, [src/agent/model-select-rules.ts](../src/agent/model-select-rules.ts) (355 lines).
- The app uses one function from it, `assessByRules(question, earlier)` ([line 304](../src/agent/model-select-rules.ts#L304)).
- The rest of the app turns the scores into a model and a budget ([budget.ts](../src/agent/budget.ts)), and decides when the rules are used ([model-select.ts](../src/agent/model-select.ts), [agent.ts](../src/agent/agent.ts)).

**What changed on 4 December.** The word lists were extended using 320 new questions, which the AI judge scored. The additions cover:
- root causes asked without "why" ("what went wrong", "what's killing yield", "track down the source");
- comparisons without "compare" ("lower yield than", "trending up", "the bigger constraint");
- dashboards, exports and small talk by other names;
- follow-ups.

On 100 fresh everyday questions from a separate writer, the rules now match the judge **90%** of the time, up from 85%. Section 7 has the full numbers.

Line numbers in this guide refer to the files as they are on 4 December 2026. If the code changes, search for the name shown (for example `ROOT_CAUSE`) instead.

## Contents

1. [The job, in one picture](#1-the-job-in-one-picture)
2. [Five ideas to know first](#2-five-ideas-to-know-first)
3. [The steps, one by one](#3-the-steps-one-by-one)
   - [Step 0a: tidy the text](#step-0a-tidy-the-text)
   - [Step 0b: fix spelling mistakes](#step-0b-fix-spelling-mistakes)
   - [Step 1: "yes, go ahead"](#step-1-yes-go-ahead)
   - [Step 2: find the scenario](#step-2-find-the-scenario)
   - [Step 3: set reasoning, subtasks and output](#step-3-set-reasoning-subtasks-and-output)
   - [Step 4: follow-ups and context](#step-4-follow-ups-and-context)
   - [Step 5: input size, and the finished answer](#step-5-input-size-and-the-finished-answer)
4. [From scores to a model and a budget](#4-from-scores-to-a-model-and-a-budget)
5. [How the app uses the rules](#5-how-the-app-uses-the-rules)
6. [Worked examples, traced through the code](#6-worked-examples-traced-through-the-code)
7. [How well they work](#7-how-well-they-work)
8. [Limits](#8-limits)
9. [Changing the rules safely](#9-changing-the-rules-safely)
10. [Where everything is](#10-where-everything-is)
11. [Glossary](#11-glossary)

---

## 1. The job, in one picture

```
 the question, plus up to 3 earlier questions from the same chat
        │
        ▼
 ┌─────────────────────────── assessByRules() ────────────────────────────┐
 │ 0a tidy the text           "Exprot all open HOLDS" → "exprot all open holds"
 │ 0b fix spelling mistakes   "exprot" → "export"
 │ 1  "yes, go ahead"?        → copy the previous question's scores
 │ 2  find the scenario       greeting · deck · dashboard · export · root cause · analysis · lookup
 │ 3  reasoning, subtasks, output   from the scenario, the data named, the answer's shape
 │ 4  follow-up?              context 5 (and maybe the previous question's scores), else 1
 │ 5  input size              measured from the question's length
 └────────────────────────────────────────────────────────────────────────┘
        │  scores 1–5: reasoning, subtasks, output, context, input · scenario · reason
        ▼
 weighted score ──► model: Fast (Haiku) · Balanced (Sonnet) · Deep (Opus)
        │
        └────────► budget in dollars (from the same scores and scenario)
```

What `assessByRules()` returns has **exactly the same shape as the AI judge's answer**, so the rest of the app can't tell the two apart. For "Export all open holds to Excel" it returns:

```json
{
  "dims": { "reasoning": 2, "subtasks": 2, "output": 4, "context": 1, "input": 1 },
  "scenario": "export",
  "reason": "an Excel export of holds data",
  "ms": 0,
  "method": "rules"
}
```

`method: "rules"` is how the model line under an answer knows to say "Auto picked Balanced **(rules)**: an Excel export of holds data."

---

## 2. Five ideas to know first

### 2.1 The five scores

Every question gets five scores, each from 1 (least) to 5 (most). The judge's instructions define them ([model-select.ts](../src/agent/model-select.ts)), and the rules use the same scale:

| Score | Means | 1 | 3 | 5 |
|---|---|---|---|---|
| **Reasoning** (R) | how many steps of thinking | read a value | compare and explain | root cause across several sources |
| **Subtasks** (S) | how many separate data lookups | one tool | about three | many, or custom SQL across tables |
| **Output** (O) | how big the answer is | one fact | an explanation with tables | a slide deck (4 = a dashboard or Excel file; 2 = a short list or small table) |
| **Context** (C) | how much it relies on earlier questions | stands alone | | can't be understood without them |
| **Input** (I) | how long the question is | up to 40 tokens | 201–800 tokens | over 3,000 tokens |

The rules work out R, S, O and C from the words. Input is *measured* from the question's length, the same way for both methods.

### 2.2 The scenario

Each question also gets one **scenario**, the kind of request. It sets the least work the answer can take ([budget.ts line 70](../src/agent/budget.ts#L70)):

| Scenario | Meaning | Data rounds at least | Answer tokens at least |
|---|---|---|---|
| `greeting` | hello, thanks, small talk; no data needed | 0 | 250 |
| `lookup` | read a fact, a list or a table | 1 | 400 |
| `analysis` | compare, explain, forecast, recommend | 2 | 1,200 |
| `root_cause` | find out why | 4 | 1,800 |
| `export` | an Excel file | 2 | 1,400 |
| `dashboard` | a dashboard or chart | 3 | 3,600 |
| `deck` | a PowerPoint slide deck | 4 | 6,000 |

### 2.3 From scores to a model

The five scores become one **weighted score**: each score times its weight, added up ([budget.ts lines 48–65](../src/agent/budget.ts#L48)).

```
weighted score = 0.30 × reasoning + 0.25 × subtasks + 0.20 × output + 0.15 × context + 0.10 × input
```

| Weighted score | Tier | Model and effort |
|---|---|---|
| below 1.8 | **Fast** | Haiku 5.5, medium |
| 1.8 up to 3.0 | **Balanced** | Sonnet 5.5, medium |
| 3.0 or more | **Deep** | Opus 5.5, high |

The weights add up to 1, so the weighted score is also between 1 and 5.

### 2.4 Regular expressions, in two minutes

The rules' word lists are written as **regular expressions** (regex): text patterns. JavaScript writes them between slashes, like `/\b(why|root cause)\b/`. Only a few symbols are used:

| Symbol | Means | Example | Matches |
|---|---|---|---|
| `a\|b` | a **or** b | `why\|how come` | "why", "how come" |
| `( )` | groups choices | `good (morning\|evening)` | "good morning", "good evening" |
| `\b` | a word boundary: the start or end of a word | `\bwhy\b` | "why" but not "whyever" |
| `^` | the very start of the text | `^(hi\|hello)` | "hi there", not "say hi" |
| `$` | the very end of the text | `help me with\??$` | "…help me with" at the end |
| `?` | the thing before is optional | `slides?` | "slide", "slides" |
| `[sz]` | any one of these letters | `summari[sz]e` | "summarise", "summarize" |
| `\w*` / `\w+` | any letters after this / a whole word | `investigat\w*` | "investigate", "investigation" |
| `( \w+){0,3}` | up to three words | `lower( \w+){0,3} than` | "lower than", "lower yield than" |
| `.+` | anything in between | `how did .+ go` | "how did this week go" |
| `\d` / `\d+` | a digit / one or more digits | `top \d+` | "top 5", "top 10" |
| `+` | one or more of the thing before | `hi+` | "hi", "hii", "hiii" |
| `(?<!x)` / `(?!x)` | not right after x / not followed by x | `what happened(?! to lot)` | "what happened?", but not "what happened to lot…" |

`ROOT_CAUSE.test(text)` asks "does this pattern appear anywhere in the text?" and answers true or false. The longer patterns (`ROOT_CAUSE`, `ANALYSIS`) are built from several smaller ones joined with "or" (`new RegExp([...].join('|'))`), so each part can carry its own comment.

### 2.5 "First match wins"

The rules check the scenario patterns **in a fixed order** and stop at the first that matches. Order matters: "Export the root cause data to Excel" contains "root cause", but the export pattern is checked first, so it's an export.

---

## 3. The steps, one by one

| Step | What happens | Code |
|---|---|---|
| 0a | Tidy the text | [line 29](../src/agent/model-select-rules.ts#L29), used on [line 306](../src/agent/model-select-rules.ts#L306) |
| 0b | Fix spelling mistakes | [lines 108–223](../src/agent/model-select-rules.ts#L108) |
| — | Score the previous question first (for follow-ups) | [line 307](../src/agent/model-select-rules.ts#L307) |
| 1 | "Yes, go ahead"? | [lines 314–321](../src/agent/model-select-rules.ts#L314) |
| 2 | Find the scenario | `read()`, [lines 242–265](../src/agent/model-select-rules.ts#L242) |
| 3 | Set reasoning, subtasks, output | `read()`, [lines 248–289](../src/agent/model-select-rules.ts#L248) |
| 4 | Follow-ups and context | `isFollowUp()` [lines 292–297](../src/agent/model-select-rules.ts#L292); [lines 323–352](../src/agent/model-select-rules.ts#L323) |
| 5 | Input size, and the finished answer | [lines 308–312](../src/agent/model-select-rules.ts#L308), [line 355](../src/agent/model-select-rules.ts#L355) |

Here is `assessByRules()` itself, the function that runs the steps ([lines 304–353](../src/agent/model-select-rules.ts#L304)):

```ts
export function assessByRules(question: string, earlier: string[] = [], opts: { spelling?: boolean } = {}): Assessment {
  const started = Date.now();
  const t = opts.spelling === false ? normalise(question) : fixSpelling(normalise(question));   // steps 0a, 0b
  const prior = earlier.length ? assessByRules(earlier.at(-1)!, earlier.slice(0, -1), opts) : null;   // the previous question, scored the same way
  const input = inputSizeScore(estimateTokens(question));   // step 5
  const done = (scenario, r, s, o, context, reason) => { … };   // packs the answer, keeping every score between 1 and 5

  // step 1: "yes, go ahead"
  const rest = t.replace(CONFIRM, '');
  const asksMore = [REQUEST, DECK, DASHBOARD, CHART, EXPORT, ROOT_CAUSE, ANALYSIS, GROUPED].some((re) => re.test(rest)) || domainsIn(rest).length > 0;
  if (prior && prior.scenario !== 'greeting' && CONFIRM.test(t) && !asksMore && t.split(' ').length <= 6 && !t.includes('?')) {
    const d = prior.dims;
    return done(prior.scenario, d.reasoning, d.subtasks, d.output, 5, 'agrees to go on with the previous question');
  }

  const own = read(t);                                    // steps 2 and 3
  if (own.scenario === 'greeting') return done('greeting', 1, 1, 1, 1, own.what);
  if (!prior || !isFollowUp(t)) return done(own.scenario, own.r, own.s, own.o, 1, own.what);   // step 4: stands alone
  // step 4: a follow-up (see below)
  …
}
```

### Step 0a: tidy the text

[Line 29](../src/agent/model-select-rules.ts#L29):

```ts
const normalise = (s: string) => s.toLowerCase().replace(/[‘’`]/g, "'").replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
```

| It does | Example |
|---|---|
| lower-cases everything | "Why did PROBE yield dip" → "why did probe yield dip" |
| straightens curly quotes and backticks | "What’s" → "what's" |
| turns hyphens and underscores into spaces | "PMIC-180" → "pmic 180", "RF-65" → "rf 65" |
| squeezes repeated spaces, trims the ends | "  show   holds " → "show holds" |

Every pattern below is written in lower case and expects this tidied text.

### Step 0b: fix spelling mistakes

The patterns look for exact words, so "exprot" would never match `export`, and the question would fall through to a plain lookup on Fast. So before any pattern is tried, each word the rules don't recognise is compared with the keywords they look for. If it is a small **slip** away from one, it's read as that keyword. A slip is one letter changed, added or dropped, or two neighbouring letters swapped.

#### What happens to each word

`fixSpelling()` ([lines 212–223](../src/agent/model-select-rules.ts#L212)) goes through the words (runs of letters a–z) and checks each in this order:

```ts
export function fixSpelling(t: string): string {
  return t.replace(/[a-z]+/g, (word, at: number) => {
    // Part of a code like ETC03 or L26118: leave it.
    if (/\d/.test(t[at - 1] ?? '') || /\d/.test(t[at + word.length] ?? '')) return word;
    if (SPELLINGS[word]) return SPELLINGS[word];
    // A known word, or its real plural ("targets", "benches"; not "slidees"): left as it is.
    if (KNOWN.has(word) || (word !== stem(word) && KNOWN.has(stem(word)))) return word;
    if (word.length >= 5) return nearestKeyword(word) ?? word;
    if (word.length >= 3) return SHORT_KEYWORDS.find((k) => swapped(word, k)) ?? word;
    return word;
  });
}
```

| Check | Then | Example |
|---|---|---|
| 1. The word touches a digit (part of a code) | left alone | "etc" in "etc03", "l" in "l26118" |
| 2. It's in the shorthand list `SPELLINGS` | replaced | "wy" → "why", "dek" → "deck" |
| 3. It's a word the rules know (`KNOWN`), or a real plural of one | left alone | "holds", "targets", "field" |
| 4. It has 5 letters or more | read as the nearest keyword, if there is exactly one close enough | "exprot" → "export" |
| 5. It has 3–4 letters | read as a short keyword only if two neighbouring letters are swapped | "hlod" → "hold" |
| 6. It has 1–2 letters | left alone | |

Words are runs of the letters a–z, so "what's" is read as two words, "what" and "s".

#### Counting slips

`slips(a, b)` ([lines 173–186](../src/agent/model-select-rules.ts#L173)) counts the fewest slips that turn one word into another. It uses a standard method called *optimal string alignment*, a form of *edit distance*:

| Misspelt | Meant | Slips | Why |
|---|---|---|---|
| exprot | export | 1 | "r" and "o" swapped |
| yeild | yield | 1 | "e" and "i" swapped |
| couse | cause | 1 | "o" changed to "a" |
| dashbord | dashboard | 1 | "a" dropped |
| investgate | investigate | 1 | "i" dropped |
| hlod | hold | 1 | "l" and "o" swapped |
| field | yield | 1 | "f" changed to "y", but a different first letter, so **not** corrected (see below) |

#### How close is close enough

`nearestKeyword()` ([lines 192–207](../src/agent/model-select-rules.ts#L192)) compares a word of 5 letters or more with every keyword in `KEYWORDS`:

1. **Allowed slips:** 1 for words of 5–7 letters, 2 for words of 8 letters or more. Long words can take more slips without becoming another real word.
2. **Same first letter:** typos rarely change the first letter, so a keyword with a different first letter is skipped. The one exception is a swap of the first two letters ("hwich" → "which"). This rule is what keeps "field" from becoming "yield".
3. **One clear winner:** if two *different* keywords are equally close, the word is left alone, because a guess could be wrong.
4. **Plurals count as the same keyword:** "dashboardd" is one slip from both "dashboard" and "dashboards". Those mean the same thing, so it's still corrected. `stem()` ([line 189](../src/agent/model-select-rules.ts#L189)) removes a plural ending to compare them: "benches" → "bench", "targets" → "target", but "glass" stays "glass".

Results from the real code:

| Word | Read as | Word | Read as |
|---|---|---|---|
| exprot | export | whatt | what |
| dashbord | dashboard | shoul | should |
| dashboardd | dashboards | field | *unchanged* (protected) |
| investgate | investigate | lowerr | *unchanged* (no keyword close enough with the same first letter) |
| yeild | yield | hlod | hold (a short-word swap) |
| scaner | scanner | aginst | against |

#### The word lists for spelling

All of these are in [model-select-rules.ts lines 123–170](../src/agent/model-select-rules.ts#L123), copied here exactly.

**`KEYWORDS`: the words a misspelling can be corrected to** ([lines 124–143](../src/agent/model-select-rules.ts#L124)). They are the words that decide the scenario, a data area or a lookup's shape, plus a few short ones that matter (what, should, help…):

```
hello thanks thank morning afternoon evening goodbye cheers awesome perfect brilliant understood
build create compare check count prepare write summarise summarize explain describe which proceed continue
slide slides presentation powerpoint dashboard dashboards chart charts graph graphs visualise visualize
excel spreadsheet spreadsheets workbook export download
cause caused causes causing driving drives driven behind investigate investigating investigation diagnose diagnosis related whether
compared comparison versus against correlate correlation trend trends bottleneck summary forecast predict
recommend recommendation expedite prioritise prioritize outlier outliers faster slower improving growing balanced difference impact affect affected
queue queued stuck waiting moves holds tools equipment scanner scanners etcher etchers chamber chambers furnace furnaces
implanter implanters polisher polishers prober probers bench benches downtime uptime availability maintenance running utilisation utilization
yield yields probe bimodal defect defects particle particles inspection inspections scratch scratches residue excursion excursions
throughput shipped shipment shipments history route products product customer customers operator operators database tables schema
query queries projection keeps repeatedly recurring steps reasons reason areas pareto ranked ranking breakdown distribution daily
status target oldest newest latest bullets briefly instead filter
what should sort built going help about only many much hold list show down deck tool find give make
wrong killing hurting happened responsible source culprit blame triggered trigger changed slowing problem something
trending improved improve improving stable consistent constraint weakest strongest performer relationship related
outlook overall picture would happen focus track target plan board screen refresh refreshable sheet sheets file
overview snapshot health kpis appreciate
```

**`SHORT_KEYWORDS`: short words, corrected only when two neighbouring letters are swapped** ([line 145](../src/agent/model-select-rules.ts#L145)):

```
why how top wip csv hold held list show down many much deck plot tool find give make xlsx most
```

A short word one letter away from a keyword is often another real word ("slow" vs "show", "chat" vs "chart"), so short words get only the safest correction. "hlod", "lsit", "shwo", "mnay", "dwon" are fixed; "manh" isn't.

**`SPELLINGS`: shorthand and misspellings too far off for the rules above** ([lines 147–151](../src/agent/model-select-rules.ts#L147)):

| Typed | Read as | Typed | Read as |
|---|---|---|---|
| wy, whi, whyy | why | thruput, thruputs, tput | throughput |
| hw | how | mny | many |
| dek, dck | deck | exel, xcel, xls | excel |
| keps | keeps | pls, plz | please |
| compair | compare | u, r, ur | you, are, your |

"y" on its own is deliberately *not* read as "why", because "put yield on the y axis" would turn into a root-cause question.

**`NOT_TYPOS`: real words a slip away from a keyword that mean something else, never changed** ([lines 153–157](../src/agent/model-select-rules.ts#L153)):

```
where there their these field fields driver drivers drive expert experts factory lower prove proved pause paused worst weather
setting different effect effects stock holes hole scanned etched detect detects slipped produce scheme protection stops
county crate slice charm tread short abort given shown maker
```

Some examples of what goes wrong without this list:
- "field" → "yield" would add the yield data area to "Field Oxidation";
- "driver" → "drives" would turn "Display Driver" into a root-cause question;
- "different" → "difference" would turn "a different tool" into an analysis;
- "expert" → "export" would make it an Excel export.

**`FAB_WORDS`: the fab's own names, never changed** ([lines 159–162](../src/agent/model-select-rules.ts#L159)). These are step, area, hold-reason, defect-type and tool words:

```
clean oxidation active litho etch implant anneal gate measure spacer deposition contact metal final wafer wafers probe
diff metro test request issue issues engineering violation metrology pattern patterns vertical plasma bench lots priority normal completed
```

**`KNOWN`: every word the rules already know** ([lines 165–170](../src/agent/model-select-rules.ts#L165)). It is built automatically from all the lists above, plus every word written inside the patterns in steps 1–4. The patterns' own words go in by taking each pattern's text, dropping the regex codes such as `\b` and `\d`, and keeping the runs of letters. A known word is never corrected. That's what stops "built" (in "who built you") from being "corrected" to "build" and breaking the small-talk check.

#### What spelling correction achieved

| | Before the fix | After the fix |
|---|---|---|
| **Correctly spelt test questions (137)** | – | scored **exactly the same** as before; the only word changed is "pls" → "please" |
| **The same questions with 1–2 typos each:** same model as the judge, all 137 | 80% (19 picked too small a model) | **92% (6 too small)**, with the 4 December word lists |
| **…held-out 53** | 79% | **91%**, never more than one tier off |

Set `opts.spelling` to `false` to switch correction off; the tests and the measuring script use this to compare.

### Step 1: "yes, go ahead"

A reply like "yes, go ahead" carries no information of its own: it agrees to whatever was being discussed. So it gets **the previous question's scenario and scores**, with context 5 ([lines 314–321](../src/agent/model-select-rules.ts#L314)).

**`CONFIRM`** ([line 36](../src/agent/model-select-rules.ts#L36)), which must be at the very start of the message:

```ts
const CONFIRM = /^(yes|yeah|yep|yup|sure|please do|go ahead|do it|go for it|proceed|continue|carry on|ok(ay)?,? (go ahead|do it|sure|please|proceed|continue))\b/;
```

| Agreement words |
|---|
| yes, yeah, yep, yup, sure, please do, go ahead, do it, go for it, proceed, continue, carry on |
| ok / okay, with an optional comma, followed by: go ahead, do it, sure, please, proceed or continue |

**All of these must be true:**
1. There was a previous question, and it wasn't a greeting.
2. The message starts with an agreement word.
3. **Nothing new is asked after it.** The rest of the message has no request word, no deck, dashboard, chart, export, root-cause, analysis or grouping word, and no data area. "Yes, make it a deck" is a deck request, not agreement. "Yes, dig in" is a root-cause request.
4. It has at most 6 words and no question mark.

| Message, after "is ETC03 the outlier?" | Result |
|---|---|
| "yes, go ahead" | analysis, copied from the previous question, context 5 |
| "yes, make it a deck" | a deck request ("deck" is new) |
| "please export that to excel" | an Excel export ("please" alone isn't agreement, and "export" is new) |

### Step 2: find the scenario

`read()` ([lines 242–289](../src/agent/model-select-rules.ts#L242)) reads the question on its own and picks the scenario. It checks these **in order; the first that matches wins**:

| Order | Check | Scenario | Code |
|---|---|---|---|
| 1 | a greeting or small talk, and no request | `greeting` | [line 248](../src/agent/model-select-rules.ts#L248) |
| 2 | a deck word | `deck` | [line 251](../src/agent/model-select-rules.ts#L251) |
| 3 | a dashboard word | `dashboard` | [line 252](../src/agent/model-select-rules.ts#L252) |
| 4 | a chart word | `dashboard` (a single chart) | [line 253](../src/agent/model-select-rules.ts#L253) |
| 5 | an export word | `export` | [line 254](../src/agent/model-select-rules.ts#L254) |
| 6 | a root-cause word | `root_cause` | [line 255](../src/agent/model-select-rules.ts#L255) |
| 7 | an analysis word | `analysis` | [line 259](../src/agent/model-select-rules.ts#L259) |
| 8 | none of the above | `lookup` | [line 266](../src/agent/model-select-rules.ts#L266) |

The order goes from the most specific request to the most general. A deck about a root cause is still a deck, and an export of a comparison is still an export.

#### 1. Greeting

A message counts as a greeting when **it starts with a greeting word or contains small talk**, and **it asks for nothing**. Small talk counts even if it contains a request word like "what":

```ts
if ((GREETING.test(t) || SMALL_TALK.test(t)) && (SMALL_TALK.test(t) || !REQUEST.test(t.replace(GREETING, '')))) { … }
```

**`GREETING`** ([line 32](../src/agent/model-select-rules.ts#L32)), at the start of the message:

| Greeting words |
|---|
| hi (also hii, hiii…), hello, hey, hiya, yo |
| good morning, good afternoon, good evening, good day, morning |
| thanks, thank you, thx, ty, cheers, appreciate it, much appreciated, many thanks |
| bye, goodbye, see you |
| ok, okay, cool, great, nice, perfect, awesome, brilliant, got it, understood, sounds good |

**`SMALL_TALK`** ([line 33](../src/agent/model-select-rules.ts#L33)), anywhere in the message:

| Small talk |
|---|
| how's it going / hows it going, how are you |
| who are you, who built you, who made you, who am I talking / speaking / chatting to / with |
| what can you do, what can you help, what do you do, what do you help |
| are you a bot / human / person / robot / AI / machine |
| how do / can / should I use this / you / it |
| "help me with" at the very end, but only without a question mark: with one, the pattern misses it (a small quirk; "What can you help me with?" still counts, through "what can you help") |
| what are you, your name |

**`REQUEST`: words that ask for data or work** ([line 35](../src/agent/model-select-rules.ts#L35)). If one of these follows a greeting, it isn't a greeting:

| Request words |
|---|
| show, list, give, get, tell me, find, check, count, send, put, run, write, break, rank |
| export, download, make, build, create, prepare, plot, chart |
| compare, investigate, summarise / summarize, explain, describe |
| why, which, how many, how much, what's the / whats the, what is, what are, what was, what were |

| Message | Scenario | Why |
|---|---|---|
| "hi" | greeting | a greeting, and no request |
| "Hello! I'm new on the yield team." | greeting | a greeting; "yield" names data but isn't a request |
| "What can you help me with?" | greeting | small talk |
| "Are you a bot?" | greeting | small talk |
| "thanks!" | greeting | a greeting, and no request |
| "hi, how many lots are on hold?" | lookup | "how many" is a request |

A greeting always scores 1, 1, 1 and context 1, even in the middle of a chat ([line 324](../src/agent/model-select-rules.ts#L324)).

#### 2. Deck

**`DECK`** ([line 38](../src/agent/model-select-rules.ts#L38)): `/\b(slides?|deck|presentation|power ?point|pptx?)\b/`

| Deck words |
|---|
| slide, slides, deck, presentation, powerpoint, power point, ppt, pptx |

#### 3. Dashboard, and 4. Chart

**`DASHBOARD`** ([line 40](../src/agent/model-select-rules.ts#L40)): a page that stays open and refreshes, by any name.

```ts
const DASHBOARD = /\b(dashboards?|live view|wallboard|(kpi|status|hold|fab) board|(big|a|the|one) screen|page (i|we) can (refresh|keep|check|open)|refreshable)\b/;
```

| Dashboard words |
|---|
| dashboard, dashboards, live view, wallboard, refreshable |
| KPI board, status board, hold board, fab board |
| big screen, a screen, the screen, one screen |
| a page I / we can refresh / keep / check / open |

**`CHART`** ([line 41](../src/agent/model-select-rules.ts#L41)): `/\b(charts?|graphs?|plot|visuali[sz]e)\b/`. Matches: chart, charts, graph, graphs, plot, visualise, visualize.

Both give the scenario `dashboard`, but a single chart scores lower (see step 3).

#### 5. Export

**`EXPORT`** ([line 42](../src/agent/model-select-rules.ts#L42)): `/\b(excel|xlsx|spreadsheets?|csv|workbook|export|download|sheets?|(a|the|in a|as a) file)\b/`

| Export words |
|---|
| excel, xlsx, spreadsheet, spreadsheets, csv, workbook, export, download |
| sheet, sheets ("as a sheet", "one sheet per…") |
| a file, the file, in a file, as a file ("make me a file with…") |

#### 6. Root cause

**`ROOT_CAUSE`** ([lines 43–49](../src/agent/model-select-rules.ts#L43)) is four patterns joined with "or":

```ts
const ROOT_CAUSE = new RegExp([
  /\b(root cause|why|how come|caus(e|ed|es|ing)|driv(ing|es|en)|behind|investigat\w*|diagnos\w*|dig into|dig in|common (factor|cause|thread)|are they related|find out (why|whether|if))\b/.source,
  /\bis it an? (tool|equipment|process|recipe) (issue|problem)/.source,
  // Asking why without "why": what went wrong, what's killing it, where it came from, what's to blame.
  /\b(went wrong|what'?s wrong|wrong with|killing|hurting|end(ed)? up with|going on with|what happened(?! to (lot|l ?\d))|what made|what'?s making|responsible for|source of|main (source|cause|driver|contributor|culprit)|culprit|came from|come from|coming from|in common|what explains|the reason (for|why|that)|what'?s the reason|to blame|led to|lead to|leading to|trigger(ed|s|ing)?|what changed|slowing( \w+)? down|the problem|something'?s (off|wrong)|look(ing)? into|drill (into|down)|get to the bottom|track(ing)? down|figure out (why|what|where)|work out (why|what|where))\b/.source,
  /\bwhere did (it|they|those|these|the \w+( \w+)?) go\b/.source,
].join('|'));
```

| Kind | Root-cause words and phrases |
|---|---|
| asking why | root cause, why, how come, find out why / whether / if, figure out why / what / where, work out why / what / where |
| causes | cause, caused, causes, causing; driving, drives, driven ("what's driving it"; not "driver"); behind; triggered, trigger, triggers, triggering; led to, lead to, leading to |
| what went wrong | went wrong, what's wrong, wrong with, something's off, something's wrong, the problem, is it a / an tool / equipment / process / recipe issue / problem |
| what's hurting it | killing, hurting, what made, what's making, slowing down / slowing it down, end up with, ended up with, going on with |
| where it came from | came from, come from, coming from, source of, main source / cause / driver / contributor / culprit, culprit, where did it / they / the … go |
| blame | responsible for, to blame, in common, common factor / cause / thread, are they related, what explains, the reason for / why / that, what's the reason, what changed |
| what happened | what happened, **but not** "what happened to lot…" or "what happened to L26…", which asks for a lot's history |
| investigating | investigate, investigation… (anything starting "investigat"), diagnose, diagnosis… (anything starting "diagnos"), look into, looking into, drill into, drill down, dig into, dig in, get to the bottom, track down, tracking down |

#### 7. Analysis

**`ANALYSIS`** ([lines 50–64](../src/agent/model-select-rules.ts#L50)) is eight patterns joined with "or":

```ts
const ANALYSIS = new RegExp([
  /\b(compare|compared|comparison|vs|versus|against|correlat\w*|trend\w*|bottleneck|explain|summari[sz]e|summary|forecast|predict|should we|recommend\w*|expedite|prioriti[sz]e|at risk|outliers?|faster|slower|getting (better|worse)|improv\w*|growing|balanced|difference|impact|affect\w*)\b/.source,
  /\b(better|worse|higher|lower|bigger|smaller|more|less|longer|shorter)( \w+){0,3} than (?!\d)/.source,
  /\b(constraint|weakest|strongest|underperform\w*|outperform\w*|worst performer|best performer|stable|stability|consistent|keeping up|keep up|week over week|month over month|day over day|holding up|choke point|stands? out)\b/.source,
  /\b(is it|are they|tied to|due to|linked to|from) (just )?(one|a single|a particular|the same|one particular) (tool|etcher|scanner|chamber|prober|furnace|implanter|polisher|bench)/.source,
  /\bhow did .+ go\b|\bhow (is|are|was|were|has|have) .+ (moving|trending|performing|developing|progressing)\b/.source,
  /\b(relationship|related to|linked to|lines? up with|tied to|depends? on|connection between)\b/.source,
  /\b(what would happen|what if|would it help|if we (add|added|remove|removed|move|moved|stop|stopped|run|ran))\b|\bif .+ (stays|stay|remains) down\b/.source,
  /\b(where should|what should|should i|focus (on|next)|on track|going to (hit|make|meet|miss)|(hit|meet|make|miss) (the|our) (target|plan)|outlook|at the current rate|will we|big picture|overall)\b/.source,
].join('|'));
```

| Kind | Analysis words and phrases |
|---|---|
| comparing | compare, compared, comparison, vs, versus, against, difference, faster, slower, balanced; **better / worse / higher / lower / bigger / smaller / more / less / longer / shorter … than**, with up to three words in between ("lower yield than"), but **not** followed by a number ("more than 2 days" is a threshold, not a comparison) |
| judging performance | constraint, weakest, strongest, underperform…, outperform…, worst performer, best performer, holding up (the line), choke point, stands out / stand out |
| patterns over time | trend, trending… (anything starting "trend"), getting better / worse, improve, improved, improving… (anything starting "improv"), growing, stable, stability, consistent, keeping up, keep up, week / month / day over week / month / day |
| how it's going | how did … go; how is / are / was / were / has / have … moving / trending / performing / developing / progressing |
| relationships | correlate, correlation… (anything starting "correlat"), relationship, related to, linked to, line up with, lines up with, tied to, depends on, connection between, impact, affect… (anything starting "affect") |
| one tool to blame? | is it / are they / tied to / due to / linked to / from + (just) one / a single / a particular / the same + tool / etcher / scanner / chamber / prober / furnace / implanter / polisher / bench ("is it one etcher?") |
| explaining | explain, summarise / summarize, summary, bottleneck, outlier, outliers |
| what if | what would happen, what if, would it help, if we add / added / remove / removed / move / moved / stop / stopped / run / ran, if … stays / stay / remains down |
| looking ahead | forecast, predict, on track, going to hit / make / meet / miss, hit / meet / make / miss the / our target / plan, outlook, at the current rate, will we |
| deciding | should we, should I, what should, where should, focus on / next, recommend, recommendation… (anything starting "recommend"), expedite, prioritise / prioritize, at risk |
| the big picture | big picture, overall |

#### 8. Lookup

Anything else is a `lookup`: reading a value, a list or a table. Most fab questions land here, so lookups have their own detail (step 3).

### Step 3: set reasoning, subtasks and output

Each scenario starts from fixed scores, which then move with the details of the question.

#### 3.1 Data areas

The rules count how many of the fab's main kinds of data a question names. Each area is roughly one more data lookup, so more areas mean more subtasks. **`DOMAINS`** ([lines 68–80](../src/agent/model-select-rules.ts#L68)):

| Data area | Words that name it |
|---|---|
| **WIP** | wip, queue, queued, stuck, waiting, moves, bottleneck |
| **holds** | hold, holds, held |
| **equipment** | tool, tools, equipment, scanner(s), etcher(s), chamber(s), furnace(s), implanter(s), polisher(s), prober(s), bench, benches, downtime, down (but not "break down"), uptime, availability, mtbf, mttr, pm, maintenance, running, oee, utilisation / utilization, **and any tool code of 3 letters and 2 digits** (scn02, etc03, fur01, cmp02…) |
| **yield** | yield, yields, probe, die, bimodal |
| **defects** | defect(s), particle(s), inspection(s), scratch, scratches, residue, void(s), excursion(s) |
| **throughput** | throughput, outs, moved out, move out, ship, shipped, shipment(s) |
| **lot history** | cycle time, due date, due, history, route, process hours |
| **products** | product(s), customer(s), mcu 40lp, pmic 180, sensor 90, rf 65, drv 130 |
| **operators** | operator, operators |
| **the database** | database, tables, schema |

`domainsIn(text)` ([line 238](../src/agent/model-select-rules.ts#L238)) returns the areas found. "Which etchers had particle defects yesterday?" names **equipment** and **defects**: 2 areas.

#### 3.2 Counting questions

`asks` ([line 246](../src/agent/model-select-rules.ts#L246)) counts how many questions are in one message:
- every question mark counts one;
- the phrase ", and who / what / which / how / is / are / when", or "and if so", adds one.

"Which products do we run, and who are the customers?" counts as 2 questions.

#### 3.3 The scores for each scenario

| Scenario | Reasoning | Subtasks | Output | Changes |
|---|---|---|---|---|
| greeting | 1 | 1 | 1 | never; context is 1 too |
| deck | 3 | 4 | 5 | subtasks **3** for a small deck (a `SHORT_DECK` word) |
| dashboard (a dashboard word) | 3 | 3 | 4 | – |
| dashboard (a chart word only) | 2 | 2 | 4 | – |
| export | 2 | 2 | 4 | subtasks 3 if the question names **3 or more data areas** |
| root cause | 4 | 4 | 3 | reasoning **5** if a strong root-cause phrase, 3 or more data areas, or 2 or more questions |
| analysis: a recommendation | 4 | 3 (4 for a big decision) | 3 | a `RECOMMEND` word; subtasks 4 with a `BIG_DECISION` word |
| analysis: a forecast | 3 | 3 | 2 | a `FORECAST` word (and no recommendation word) |
| analysis: anything else | 3 (4 for correlation) | 2 (3 if 2+ data areas or a "broad" word) | 3 (2 if a "brief" word) | see below |
| lookup | depends on the shape | | | see 3.4 |

**Small-deck words, `SHORT_DECK`** ([line 97](../src/agent/model-select-rules.ts#L97)): short, brief, quick, few, one slide, single slide. "A few slides on hold trends" needs fewer data pulls than a full review deck. The fresh test set disagreed on 2 such decks; see section 7.

**Strong root-cause phrases, `STRONG_ROOT_CAUSE`** ([line 86](../src/agent/model-select-rules.ts#L86)), which give reasoning 5:

| Strong root-cause phrases |
|---|
| root cause, investigate… (anything starting "investigat"), diagnose… (anything starting "diagnos"), find out, track down, tracking down, get to the bottom |
| keeps, repeatedly, recurring ("ETC03 keeps going down") |
| which chamber, which tool, which scanner, which etcher |

**Recommendation words, `RECOMMEND`** ([line 82](../src/agent/model-select-rules.ts#L82)): should we, should I, recommend… (anything starting "recommend"), expedite, prioritise / prioritize, at risk, what should, where should, focus on, focus next.

**Big-decision words, `BIG_DECISION`** ([line 84](../src/agent/model-select-rules.ts#L84)), which make a recommendation subtasks 4 (Deep): expedite, prioritise / prioritize, where should, focus on, focus next, what should we do. A yes/no "should we stop running RF-65 on ETC03?" stays Balanced; "which lots should we expedite?" goes Deep.

**Forecast words, `FORECAST`** ([line 85](../src/agent/model-select-rules.ts#L85)): forecast, predict… (anything starting "predict"), projection, will we, on track, going to hit / make / meet / miss, hit / meet / make / miss the / our target / plan, outlook, at the current rate.

These are checked only *after* `ANALYSIS` has matched. Most of them are analysis words themselves; "projection" counts only if the question also has an analysis word.

**"Broad" words** ([line 262](../src/agent/model-select-rules.ts#L262)), which raise an analysis to subtasks 3: state of the fab, overall, everything, whole fab, bottleneck, summarise / summarize, summary.

**"Brief" words, `BRIEF`** ([line 101](../src/agent/model-select-rules.ts#L101)), which lower an analysis to output 2: bullet, bullets, briefly, in short, one line, tl;dr, tldr.

#### 3.4 Lookups: the shape of the answer

How much a lookup reads depends on what kind of answer it wants. The rules check these shapes **in order**, first match wins ([lines 267–289](../src/agent/model-select-rules.ts#L267)):

| Order | Shape | How it's recognised | R | S | O | Reason shown |
|---|---|---|---|---|---|---|
| 1 | custom SQL | an `SQL` word (sql, query, queries, join), and not the word "database" | 2 | 2 | 2 | "a custom SQL query" |
| | …that combines tables | the same, plus a `SQL_JOIN` word (join, both, across, combine / combined / combines, with their, and their) or 2+ data areas | 3 | 4 | 2 | "a custom SQL query across tables" |
| 2 | a round-up | an `OVERVIEW` phrase: KPIs, fab health, health check, today's numbers, overview, snapshot, status report, morning report, state of the fab, every / each tool / scanner / etcher / chamber / machine | 2 | 3 | 2 | "a round-up of the main fab numbers" |
| 3 | many areas | 3 or more data areas | 3 | 3 | 2 | "figures from holds, yield and defects data" |
| 4 | describe | a `DESCRIBE` phrase: describe, what's in the database, what tables | 2 | 2 | 3 | "a description of the database" |
| 5 | one from a ranking | a `TOP_ONE` question: "which / what (one or two words) has / had / is / was / got / saw the most / least / highest / lowest / biggest / largest / smallest / worst / best" | 1 | 1 (+1 if 2+ questions) | 1 | "one value from …" |
| 6 | grouped or ranked table | a `GROUPED` phrase (below) | 2 | 2 (+1 if 2+ questions) | 2 | "a grouped or ranked table of equipment data" |
| 7 | one value | a `SINGLE` phrase (below) | 1 | 1 (+1 if 2+ questions) | 1 | "one value from holds data" |
| 8 | short list | anything else | 1 | 1 (+1 if 2+ questions) | 2 | "a short list from equipment data" |

**`GROUPED`: a grouped or ranked table** ([line 88](../src/agent/model-select-rules.ts#L88)):

| Grouped or ranked phrases |
|---|
| "by" or "per" followed by: step, steps, tool, tools, reason, reasons, product, products, area, areas, day, days, week, shift, lot, operator, equipment, type, chamber |
| top + a number ("top 5") |
| pareto, most, least, rank / ranked / ranking, break down / breakdown, trend, distribution, daily, history |
| for the last / for the past / over the last / over the past + a number ("for the last 10 days") |
| last + a number + days or weeks ("last 7 days") |
| where has it been, where has this lot been; ever, previously; "before" at the end ("has it been on hold before?") |
| for the / for all / for each + scanners, etchers, tools, products, areas or steps |

**`SINGLE`: one value** ([line 90](../src/agent/model-select-rules.ts#L90)):

| One-value phrases |
|---|
| **at the start:** how many, how much |
| **at the start:** what's the / whats the + status, target, state, yield, count, oldest, newest, latest or total |
| **at the start:** what is the + status, target, state, yield, count, oldest or total |
| **at the start:** "is …", "are there …", "does …", "did …", "has …", "any …" (a yes/no question) |
| **anywhere:** how many, oldest, newest |

**`LIST`** ([line 91](../src/agent/model-select-rules.ts#L91)): list, which, show, all, what are, who are. A short list *without* one of these words is marked **vague**: it says nothing about its own shape. A vague follow-up takes the shape of the question before it (step 4).

Lookup examples:

| Question | Shape | Scores (R, S, O) |
|---|---|---|
| "How many lots are on hold right now?" | one value | 1, 1, 1 |
| "Which lots are past their due date?" | short list | 1, 1, 2 |
| "Give me the downtime pareto by reason for the last 7 days" | grouped | 2, 2, 2 |
| "Give me the fab KPIs for today" | round-up | 2, 3, 2 |
| "What's in the database? Describe the tables" | describe | 2, 2, 3 |
| "For each product, show yield, number of holds, and defects per wafer for the last 30 days" | many areas (4) | 3, 3, 2 |
| "Write SQL to count lots per status" | custom SQL | 2, 2, 2 |
| "Run a query that joins holds with lots and shows product and hold reason" | SQL across tables | 3, 4, 2 |

#### 3.5 The reason on the model line

Every result carries a short reason, built from the same pieces. It names up to three of the data areas found (`dataWords()`, [line 239](../src/agent/model-select-rules.ts#L239)), or "fab" when none is named:

| Scenario / shape | Reason |
|---|---|
| greeting | "a greeting or thanks, no data needed" or "small talk, no data needed" |
| deck | "a slide deck of yield and products data" |
| dashboard / chart | "a dashboard of equipment data" / "a chart of throughput data" |
| export | "an Excel export of holds data" |
| root cause | "finding why, across yield data and more" (or "…across several data sources" when no area is named) |
| analysis | "a recommendation from …", "a forecast from …", "comparing or explaining … data" |
| lookup | "one value from …", "a short list from …", "a grouped or ranked table of …", "figures from …", "a round-up of the main fab numbers", "a description of …", "a custom SQL query (across tables)" |
| follow-up | the above + ", following on from earlier", or "a lookup that follows on from earlier", or "more of the earlier work, taken further" |
| "yes, go ahead" | "agrees to go on with the previous question" |

### Step 4: follow-ups and context

The judge reads the last 3 questions of the chat, so the rules do too. The previous question is scored first, with the same rules and *its* earlier questions ([line 307](../src/agent/model-select-rules.ts#L307)). Follow-ups can then build on it.

#### 4.1 Is it a follow-up?

`isFollowUp()` ([lines 292–297](../src/agent/model-select-rules.ts#L292)) is only asked when there are earlier questions. It says yes when any of these is true:

**1. It starts like a follow-up: `FOLLOW_START`** ([line 104](../src/agent/model-select-rules.ts#L104)):

| Follow-up openings |
|---|
| and, but, also, now, then, so |
| what about, how about, what if |
| same, only, just, instead, plus |
| add, sort, filter |
| compare with, compare it with, compare them with, compared to |
| ok / okay (optional comma) + and, now, so, export, show, make, put or can |

**2. It points back at something said before: `BACK_REF`** ([line 105](../src/agent/model-select-rules.ts#L105)), anywhere in the message:

| Words that point back |
|---|
| it, its, their, that, this, there, those, them, they, these |
| same, above, previous, earlier, again, instead, double check |

These are removed first so they don't count: "this week", "this month", "this year", "this morning", "this afternoon", "this evening", "this shift", "this quarter", "that's all" / "thats all" (`NOT_BACK_REF`, [line 106](../src/agent/model-select-rules.ts#L106)).

**3. It is short and names no data of its own:** 6 words or fewer, and no data area. "which reason is growing fastest?" leans on an earlier question.

#### 4.2 What a follow-up gets

| Case | Result | Code |
|---|---|---|
| It's a greeting | greeting, context **1** (step 2 wins) | [line 324](../src/agent/model-select-rules.ts#L324) |
| There are no earlier questions, or it isn't a follow-up | its own scores, context **1** | [line 325](../src/agent/model-select-rules.ts#L325) |
| A follow-up that is only a **lookup**, after a non-greeting question | built from the **previous question's** scores (below), context **5** | [lines 329–348](../src/agent/model-select-rules.ts#L329) |
| Any other follow-up ("why is it lower?", "put it on a dashboard", "how does that compare with yesterday?") | its own scores, context **5**. A "why" gets subtasks 3 at most, because the data is already fetched. A comparison gets at least the previous question's subtasks, because it covers the same data. | [lines 349–352](../src/agent/model-select-rules.ts#L349) |

**How a lookup follow-up builds on the previous question.** "Same for last month" or "only the etchers" usually reshapes the previous answer, so it takes over that work:

```ts
const threshold = /\b(below|above|over|under) (target|spec|plan)\b/.test(t);
const filters = threshold || /\b(those|them|they|these|only|just|sort|filter|which of)\b/.test(t);
if (own.shape === 'single' && !own.vague && (/\bhow (many|much)\b/.test(t) || !threshold)) {
  return done('lookup', 1, own.s, 1, 5, …);                // "how many of those…?", "any of them on hold?" → one value
}
const more = (GROUPED.test(t) && (prior.scenario === 'analysis' || prior.scenario === 'root_cause'))
  || (/^(add|also add|plus|include)\b/.test(t) && domainsIn(t).length > 0)
  || /\b(both|each of them|all of them)\b/.test(t);
const floor = filters || own.shape === 'grouped' ? 2 : 1;
const r = Math.max(d.reasoning, floor);
const s = Math.max(d.subtasks, floor) + (more ? 1 : 0);
const o = prior.scenario === 'lookup' ? Math.max(d.output, own.vague ? 1 : own.o, floor) : d.output;
return done(prior.scenario, r, s, o, 5, …);
```

1. **It asks for one value:** a count ("how many of those…") or a yes/no ("any of them on hold?"). That gives one value, 1, 1, 1, context 5. The exception is a threshold ("any **below target**?"), which filters a list.
2. **Otherwise it takes the previous question's scenario and scores**, then raises them where needed:
   - **Filtering or sorting** (those, them, they, these, only, just, sort, filter, which of, below / above / over / under target / spec / plan) or a grouped phrase: at least 2 for reasoning, subtasks and output.
   - **One more data pull** adds 1 subtask:
     - splitting an earlier analysis or root cause further ("by product");
     - adding a data set ("add yield to it", "plus holds");
     - covering several earlier things ("for both", "each of them", "all of them").
   - **Output** stays the previous question's, except after a lookup, where it can also rise to the follow-up's own.

| Follow-up | After | Result (R, S, O, C) |
|---|---|---|
| "and RF-65?" | "What's the yield for SENSOR-90 this week?" (1, 1, 1) | lookup 1, 1, 1, **5** → Fast |
| "same for last month" | "Give me the downtime pareto by reason for this week" (2, 2, 2) | lookup 2, 2, 2, **5** → Balanced |
| "which of those are hot lots" | "how many lots are on hold" (1, 1, 1) | lookup 2, 2, 2, **5** (filtering) → Balanced |
| "any of them on hold?" | "How many lots does Voltera Power have in the fab?" | lookup 1, 1, 1, **5** (a yes/no) → Fast |
| "any below target?" | "what was their yield?" | lookup 2, 2, 2, **5** (a threshold filter) → Balanced |
| "what about by product?" | "Compare throughput this week vs last week" (analysis 3, 2, 3) | analysis 3, **3**, 3, **5** (one more pull) → Deep |
| "why is it lower?" | two yield lookups | root cause 4, **3**, 3, **5** → Deep |
| "yes, dig in" | "is Metal CMP the main source?" | root cause, context **5** ("dig in" is a new request) → Deep |

### Step 5: input size, and the finished answer

**Input size** ([line 308](../src/agent/model-select-rules.ts#L308)) is measured from the question as typed (before tidying). A token is the unit models read text in, about 3.6 characters of English. The app estimates tokens as characters ÷ 3.6, rounded up ([budget.ts lines 53–57](../src/agent/budget.ts#L53)):

| Tokens | Score | About how much text |
|---|---|---|
| up to 40 | 1 | a normal chat question (up to ~144 characters) |
| 41–200 | 2 | a long paragraph |
| 201–800 | 3 | a page |
| 801–3,000 | 4 | a few pages pasted in |
| over 3,000 | 5 | a long document pasted in |

**Finishing** ([lines 309–312](../src/agent/model-select-rules.ts#L309), [line 355](../src/agent/model-select-rules.ts#L355)):
- Every score is rounded and kept between 1 and 5 (`clamp`).
- The result is labelled `method: 'rules'`.
- `ms` records how long it took, typically under 5 milliseconds.

---

## 4. From scores to a model and a budget

From here on, the judge's scores and the rules' scores take exactly the same path, in [budget.ts](../src/agent/budget.ts) and [agent.ts](../src/agent/agent.ts):

1. **The weighted score and tier.** `weightedScore()` and `tierFor()` ([budget.ts lines 59–65](../src/agent/budget.ts#L59)) apply the weights and cut-offs from section 2.3.
2. **The work the answer needs.** `workloadFor()` ([line 91](../src/agent/budget.ts#L91)) estimates the work from the scores and the scenario:
   - **Data rounds:** the larger of the scenario's minimum and a number set by **subtasks**. Subtasks 1, 2, 3, 4, 5 give 1, 2, 3, 5, 7 rounds ([line 79](../src/agent/budget.ts#L79)).
   - **Model calls:** the data rounds + 1 for the final answer.
   - **Answer length:** the larger of the scenario's minimum and a number set by **output**. Output 1, 2, 3, 4, 5 gives 300, 700, 1,500, 4,000, 7,000 tokens ([line 80](../src/agent/budget.ts#L80)).
   - **Thinking per call:** 150 tokens for each point of **reasoning**, plus 250 tokens for tool calls when there are data rounds ([lines 81–82](../src/agent/budget.ts#L81)).
   - A greeting has no data rounds and a 250-token answer.
3. **The budget.** That work is priced on the tier's model, then multiplied by **1.5**, rounded up to whole cents, with a minimum of **$0.01** ([lines 85–86](../src/agent/budget.ts#L85), [line 118](../src/agent/budget.ts#L118)).

For example, "Why did probe yield dip last week?" scores 4, 4, 3, 1, 1. That is 5 data rounds and 6 model calls, an 1,800-token answer, and 850 tokens per call, priced on Opus. Its budget is **$0.50**.

---

## 5. How the app uses the rules

### 5.1 When the rules decide

The **AI judge switch** on the admin page (`/admin`) and the `POC_SELECTOR` setting choose who scores questions. A switch set on the admin page wins ([settings.ts line 88](../src/agent/settings.ts#L88)):

| Setting | Who scores | When the rules decide |
|---|---|---|
| Admin switch **on**, or `POC_SELECTOR=llm-then-rules` (the default) | the judge **and** the rules, every question | only when the judge is down or exhausted |
| Admin switch **off**, or `POC_SELECTOR=rules` | the rules alone | always |
| `POC_SELECTOR=llm` | the judge alone | never (on failure, the default model answers with middling scores) |

### 5.2 Judge and rules together

`assessQuestion()` ([model-select.ts lines 72–95](../src/agent/model-select.ts#L72)) runs this order:

1. **The rules always score the question** (about 5 ms).
2. **If the judge failed in the last minute,** the rules decide at once. The judge isn't called.
3. **Otherwise the judge is asked,** with up to 8 seconds to answer.
4. **If the judge answers, its pick is used.** The rules' pick is kept alongside for the tooltip and the server log ("The word rules agree" or "would have picked Balanced").
5. **If the judge fails, the rules decide.** How the failure is handled depends on what went wrong ([model-select.ts line 98](../src/agent/model-select.ts#L98)):

| What happened to the judge | Retried? | Starts the one-minute rest? | Reason shown |
|---|---|---|---|
| no answer within 8 s | no | yes | the AI judge did not answer in time |
| server error / overloaded (500–599, 529), dropped connection | once | yes | the AI judge is unavailable |
| rate limit (429) | no | yes | the AI judge is rate-limited |
| LiteLLM budget or Anthropic credit used up | no | yes | the AI judge's budget or credit is used up |
| key refused (401, 403) | no | yes | the AI judge's key was refused |
| a refusal or unreadable answer | no | no | the AI judge gave no answer |
| any other error | no | no | the AI judge's call failed |

### 5.3 Keeping the answer off a model that's down

The judge runs on Haiku 5.5, and Fast answers run on Haiku 5.5 too. When the rules decide because the judge is down, a Fast pick is moved **one tier up, to Balanced** (Sonnet), and its budget is sized for Balanced. Haiku is probably down as well, so this keeps the answer off it ([agent.ts lines 196–204](../src/agent/agent.ts#L196)). The model line says: "…; Haiku 5.5 is unavailable, so one tier up".

If every model is unreachable (the LiteLLM gateway is down, or Anthropic has an outage), the rules still pick a model instantly. No model can write the answer, though, and the chat shows "Model call failed".

### 5.4 What you see

- **The model line** under each answer ([public/app.js line 274](../public/app.js#L274)) says "Auto picked Fast **(AI judge)**: …" or "Auto picked Fast **(rules)**: …".
- **Its tooltip** says who scored, whether the rules agreed, or why the rules decided, and lists all five scores.
- **The server log** has the same on every question ([app.ts line 102](../src/agent/app.ts#L102)): "(auto by judge: …; rules agree)" or "(auto by rules, because the AI judge is rate-limited: …)".

---

## 6. Worked examples, traced through the code

Each trace below was produced by running the real code (checked again on 4 December; the new word lists change none of them). "Budget" assumes a fresh chat (about 9,100 tokens of instructions and tools) plus about 4,000 tokens for each earlier question.

**"How many lots are on hold right now?"**
- **Tidied:** how many lots are on hold right now?
- **Data areas:** holds
- **Scenario:** no scenario word, so lookup. Shape: **one value** ("how many" at the start).
- **Follow-up:** no earlier questions. **Input:** 36 characters → 10 tokens → 1.
- **Scores:** R1 S1 O1 C1 I1 → 0.30 + 0.25 + 0.20 + 0.15 + 0.10 = **1.00 → Fast**
- **Work:** 2 model calls, a 400-token answer. **Budget: $0.01.** Reason: "one value from holds data"

**"Give me the downtime pareto by reason for the last 7 days"**
- **Data areas:** equipment ("downtime")
- **Scenario:** lookup. Shape: **grouped** ("pareto", "by reason", "for the last 7").
- **Scores:** R2 S2 O2 C1 I1 → 0.60 + 0.50 + 0.40 + 0.15 + 0.10 = **1.75 → Fast** (just under 1.8)
- **Work:** 3 model calls. **Budget: $0.01.** Reason: "a grouped or ranked table of equipment data"

**"Why did probe yield dip last week?"**
- **Data areas:** yield ("probe", "yield")
- **Scenario:** ROOT_CAUSE matched on "why", so root cause. No strong phrase, 1 area, 1 question: reasoning 4.
- **Scores:** R4 S4 O3 C1 I1 → 1.20 + 1.00 + 0.60 + 0.15 + 0.10 = **3.05 → Deep** (just over 3.0)
- **Work:** 6 model calls, an 1,800-token answer. **Budget: $0.50.** Reason: "finding why, across yield data and more"

**"PMIC-180 yield has been below target for two weeks. Find the root cause: check defects, the tools the low-yield lots ran on, and any holds."**
- **Tidied:** pmic 180 yield has been below target… ("PMIC-180" → "pmic 180")
- **Data areas:** holds, equipment, yield, defects, products (5)
- **Scenario:** root cause, matched on "root cause". Strong phrase and 3+ areas: reasoning 5.
- **Scores:** R5 S4 O3 C1 I1 → **3.35 → Deep. Budget: $0.54.**

**"Exprot all open holds to excle"**
- **Spelling fixed:** "export all open holds to excel" ("exprot" → export, "excle" → excel: one swap each)
- **Data areas:** holds
- **Scenario:** EXPORT matched on "export", so export. 1 area: subtasks 2.
- **Scores:** R2 S2 O4 C1 I1 → **2.15 → Balanced. Budget: $0.15.** Without the fix it would have been a short list, Fast.

**"Which lots are at risk of missing their due date, and which should we expedite?"**
- **Data areas:** lot history ("due date")
- **Scenario:** ANALYSIS matched on "at risk", then RECOMMEND matched, so a recommendation. "Expedite" is a big decision: 4, 4, 3.
- **Scores:** R4 S4 O3 C1 I1 → **3.05 → Deep. Budget: $0.49.**

**"For each product, show yield, number of holds, and defects per wafer for the last 30 days"**
- **Data areas:** holds, yield, defects, products (4)
- **Scenario:** lookup. Shape: **many areas** (3 or more), which is checked before grouped.
- **Scores:** R3 S3 O2 C1 I1 → **2.30 → Balanced. Budget: $0.13.**

**"and RF-65?"** after "What's the yield for SENSOR-90 this week?"
- **Tidied:** and rf 65?
- **On its own:** a lookup, short list, vague (no list word).
- **Follow-up:** yes (starts with "and").
- **Previous question:** "what's the yield" is one value, 1, 1, 1. The follow-up takes it over.
- **Scores:** R1 S1 O1 **C5** I1 → 0.30 + 0.25 + 0.20 + 0.75 + 0.10 = **1.60 → Fast. Budget: $0.01.**

**"what about by product?"** after "Compare throughput this week vs last week"
- **On its own:** a lookup, grouped ("by product").
- **Follow-up:** yes ("what about").
- **Previous question:** an analysis, 3, 2, 3. A grouped phrase after an analysis adds one more pull: subtasks 3.
- **Scores:** R3 S3 O3 **C5** I1 → **3.10 → Deep. Budget: $0.37.**

**"why is it lower?"** after "What's the yield for SENSOR-90 this week?" then "and RF-65?"
- **On its own:** root cause ("why"), 4, 4, 3. No data area named.
- **Follow-up:** yes ("it"). A follow-up "why" gets subtasks 3 at most.
- **Scores:** R4 S3 O3 **C5** I1 → **3.40 → Deep. Budget: $0.51.**

**"yes, go ahead"** after "Particle defects by tool for the last 7 days" then "is ETC03 the outlier?"
- **Agreement:** "yes" at the start, nothing new after it, 4 words, no "?".
- **Previous question:** "is ETC03 the outlier?" is an analysis ("outlier"), 3, 2, 3. Copied, with context 5.
- **Scores:** R3 S2 O3 **C5** I1 → **2.85 → Balanced. Budget: $0.15.**

**"thanks!"** after "how many lots are on hold"
- **Greeting:** "thanks" at the start, no request. Greeting wins over follow-up, so context 1.
- **Scores:** R1 S1 O1 C1 I1 → **1.00 → Fast. Budget: $0.01.**

To trace your own question, run this from the project folder (it prints the scores, scenario and reason):

```powershell
node -e "import('./src/agent/model-select-rules.ts').then(m => console.log(m.assessByRules('Exprot all open holds to excle', [])))"
```

---

## 7. How well they work

Measured against the AI judge, the reference.

**The question sets:**
- **Training (84) and held-out (53):** the original 137 questions, written by me on 3 December.
- **Tuning (320):** questions I wrote on 4 December in many styles, and used to extend the word lists. They are *not* a fair test any more.
- **Fresh (100):** everyday questions written separately on 4 December, by another Claude agent that never saw the rules.
- **Tricky meaning (40):** questions written separately to hide their category from their words.

Full methods: [auto-without-judge.md](auto-without-judge.md) and [embeddings-experiment.md](embeddings-experiment.md).

| Set | Same model as the judge | Before 4 Dec | Within one tier | Same scenario |
|---|---|---|---|---|
| **Fresh everyday questions (100)** | **90%** | 85% | 100% | 96% |
| **Original held-out (53)** | **89%** | 89% | 100% | 96% |
| Held-out with typos | 91% | 87% | 100% | 96% |
| Tricky-meaning questions (40) | 40% | 35% | 85% | 48% |
| *Tuning questions (320; tuned on)* | *93%* | *72%* | *100%* | *96%* |
| *Original training (84; tuned on)* | *98%* | *98%* | *100%* | *100%* |
| Saved Auto picks from real chats (9) | 9 of 9 | – | 9 of 9 | – |
| *The judge against itself (held-out)* | *98%* | – | *100%* | *100%* |

The last row matters: the judge disagrees with its own earlier answer about 2–3% of the time, so no method could match it every time.

**Where the rules still differ** (the 10 fresh-set and 6 held-out misses):
- **"Why" questions** sit right on the Deep line. The rules give 3.05; the judge gives some of them 2.80–2.95 (Balanced).
- **Simple one-table exports and CSVs:** the judge sometimes calls them Fast (1.60); the rules say Balanced (2.15).
- **"A few slides" / "a short powerpoint":** the tuning set suggested Balanced, so `SHORT_DECK` was added. The fresh set's 2 such decks were judged Deep. This rule errs on the small side and may be worth removing.
- **A forecast** ("forecast wafer outs for next week based on current WIP"): the judge said Deep, the rules Balanced.
- **Follow-ups on the Fast line:** 2 short follow-ups score exactly 1.80 (Balanced), where the judge says Fast.
- **Shorthand:** "whats going on **w/** it" isn't understood.
- **"What happened to lot L26163? its been sitting at Metal Deposition for 2 days":** "what happened to lot…" is deliberately read as a lot's history (Fast); the judge saw a root cause.
- **Held-out misses:**
  - "how long has it been down?" after a "why" is copied as a root cause;
  - "Which product is furthest below target?" is read as a list;
  - "summarise it in 3 bullets" after a root cause gets Deep, from the rule that a comparison keeps the earlier breadth;
  - a simple query the judge rated Balanced is rated Fast.

---

## 8. Limits

**The rules match words; they don't understand meaning.** When the words and the meaning part ways, they go wrong:

| Question | The rules decide | It really is |
|---|---|---|
| "What made the yield drop on Tuesday?" | root cause, Deep ✅ | a root cause (fixed on 4 December: "what made") |
| "Why don't you just list the open holds?" | root cause, Deep | a simple list ("why" as a figure of speech) |
| "Don't export anything, just tell me how many lots are on hold" | export, Balanced | a one-value count ("don't" isn't understood) |
| "SCN02 has been down 3 times this week, whats going on w/ it" | short list, Fast | a root cause ("w/" isn't read as "with") |
| "¿Cuántos lotes están en espera?" | short list, Fast | right tier by luck; no word was understood |

On the 40 tricky-meaning questions, the rules match the judge only 40% of the time. A meaning-aware classifier on embeddings did a little better there (48%); see [embeddings-experiment.md](embeddings-experiment.md).

Other limits:
- **English only, and this fab's vocabulary.** An unfamiliar word adds nothing.
- **Spelling:** a mistake in the first letter, or a letter changed in a short word ("manh" for "many"), isn't corrected. Neither is a word equally close to two different keywords.
- **With the AI judge on**, the default, these limits only matter while the judge is down or switched off. The judge reads meaning, and reads typos well.

---

## 9. Changing the rules safely

### 9.1 Recipes

**Teach a new phrase for an existing kind of question.** For example, make "what's behind the numbers" a root-cause phrase:
1. Add it to the pattern: in `ROOT_CAUSE`, add `|what'?s behind the numbers` inside the brackets of the third part ([line 47](../src/agent/model-select-rules.ts#L47)).
2. If it adds a single word of 4 letters or more, also add the word to `KEYWORDS` ([line 124](../src/agent/model-select-rules.ts#L124)), so misspellings of it get corrected.

**Add a data area.** Add a line to `DOMAINS` ([line 68](../src/agent/model-select-rules.ts#L68)), for example `['recipes', /\b(recipes?|setpoints?)\b/],`, and add its words to `KEYWORDS`.

**Stop a real word being "corrected".** Add it to `NOT_TYPOS` ([line 153](../src/agent/model-select-rules.ts#L153)), or to `FAB_WORDS` ([line 159](../src/agent/model-select-rules.ts#L159)) if it's a fab name.

**Add a shorthand.** Add it to `SPELLINGS` ([line 147](../src/agent/model-select-rules.ts#L147)), for example `wfr: 'wafer'`.

**Change a score.** Edit the numbers in `read()` ([lines 248–289](../src/agent/model-select-rules.ts#L248)). Mind the tier lines at 1.8 and 3.0, because a one-point change in reasoning moves the weighted score by 0.30.

### 9.2 Check every change

Run the tests:

```powershell
npm test
```

They check:
- **Fixed examples** ([test/model-select-rules.test.ts](../test/model-select-rules.test.ts)), 52 questions, give the expected scenario, tier and scores.
- **Misspelt questions** score like their correct spellings, and real words such as "field" and "driver" are left alone.
- **Correctly spelt test questions** score exactly the same with and without spelling correction.
- **Agreement with the saved judge scores** stays at least 90% on the original 137 questions, and never more than one tier off.
- **The judge-down behaviour** ([test/fallback.test.ts](../test/fallback.test.ts)): Fast moves up to Balanced while Haiku is down.
- **The admin switch** ([test/admin.test.ts](../test/admin.test.ts)).

Then measure against the judge again:

```powershell
npm run auto-eval
```

This prints the training-part misses and every agreement number in section 7. Extra options:
- `-- --tuning` lists the 320 tuning questions the rules get wrong: **the place to look for new phrases**.
- `-- --holdout` lists every held-out question.
- `-- --typos` lists the misspelt questions the rules still get wrong.
- `-- --saved` lists real chats where the rules and the judge differ.
- `-- --dims` lists training questions with the same tier but different scores.

Make changes while looking at the **tuning and training** misses only. If you tune on the fresh, held-out or tricky-meaning questions, their scores no longer tell you how the rules do on questions they've never seen. For the next round of changes, write (or collect) a new fresh set first.

---

## 10. Where everything is

| What | Where |
|---|---|
| **The rules** (all steps and word lists) | [src/agent/model-select-rules.ts](../src/agent/model-select-rules.ts) |
| `assessByRules()`, the entry point | [model-select-rules.ts line 304](../src/agent/model-select-rules.ts#L304) |
| Scenario patterns (`GREETING`…`ANALYSIS`) | [lines 32–64](../src/agent/model-select-rules.ts#L32) |
| Data areas (`DOMAINS`) and detail patterns | [lines 68–106](../src/agent/model-select-rules.ts#L68) |
| Spelling correction | [lines 108–223](../src/agent/model-select-rules.ts#L108) |
| `read()`: scenario and scores | [lines 242–289](../src/agent/model-select-rules.ts#L242) |
| `isFollowUp()` | [lines 292–297](../src/agent/model-select-rules.ts#L292) |
| Weights, tier cut-offs, input size, workload, budget | [src/agent/budget.ts](../src/agent/budget.ts) |
| Judge and rules together, failures, the one-minute rest | [src/agent/model-select.ts lines 64–112](../src/agent/model-select.ts#L64) |
| Reading the admin switch, scoring, stepping up from Fast | [src/agent/agent.ts lines 190–236](../src/agent/agent.ts#L190) |
| The admin switch's storage | [src/agent/settings.ts](../src/agent/settings.ts) |
| The admin page | [public/admin.html](../public/admin.html), [public/admin.js](../public/admin.js), `/admin` |
| The model line and tooltip | [public/app.js lines 263–290](../public/app.js#L263) |
| Tests | [test/model-select-rules.test.ts](../test/model-select-rules.test.ts), [test/fallback.test.ts](../test/fallback.test.ts), [test/admin.test.ts](../test/admin.test.ts) |
| Measuring script | [scripts/auto-eval.ts](../scripts/auto-eval.ts) |
| Test questions, and the judge's answers to them | [test/auto-eval/questions.json](../test/auto-eval/questions.json), [test/auto-eval/questions-extra.json](../test/auto-eval/questions-extra.json), [test/auto-eval/judge-scores.json](../test/auto-eval/judge-scores.json) |
| Measurements and design notes | [auto-without-judge.md](auto-without-judge.md) |
| The embeddings experiment | [embeddings-experiment.md](embeddings-experiment.md) |
| Other ways to choose the model | [auto-methods-compared.md](auto-methods-compared.md) |

---

## 11. Glossary

| Term | Meaning |
|---|---|
| **AI judge** | The Haiku 5.5 call that scores a question before it is answered. |
| **Auto** | The model-picker setting that lets the app choose the model per question. |
| **Budget** | The most a question's answer may cost, in dollars, set before the answer starts. |
| **Context (score)** | How much a question relies on earlier ones: 5 for a follow-up, 1 for a stand-alone question. |
| **Data area** | One of the fab's ten kinds of data (WIP, holds, equipment…). Each named area is roughly one more data lookup. |
| **Edit distance / slips** | How many letters must be changed, added, dropped or swapped to turn one word into another. |
| **Fallback** | Using the rules when the judge can't answer. |
| **Follow-up** | A question that leans on an earlier one ("and for ETCH?", "why is it lower?"). |
| **Fresh / held-out / tuning set** | Questions used to measure the rules (fresh, held-out) or to improve them (tuning). Only questions the rules were never tuned on give a fair score. |
| **Keyword** | A word the rules look for. |
| **Normalised text** | The question lower-cased, with hyphens as spaces and spaces tidied (step 0a). |
| **Regular expression (regex)** | A text pattern, like `/\b(why\|root cause)\b/`. |
| **Rest period** | The minute after the judge is found down, during which the rules decide without asking it. |
| **Scenario** | The kind of request: greeting, lookup, analysis, root cause, export, dashboard or deck. |
| **Shape (of a lookup)** | What kind of answer a lookup wants: one value, a short list, a grouped table, a round-up, a description, figures from many areas, or custom SQL. |
| **Stem** | A word without its plural ending ("benches" → "bench"). |
| **Tier** | Fast (Haiku 5.5), Balanced (Sonnet 5.5) or Deep (Opus 5.5). |
| **Token** | The unit models read text in; about 3.6 characters of English. |
| **Weighted score** | The five scores combined with their weights; it decides the tier. |

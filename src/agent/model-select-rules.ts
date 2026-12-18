// RETIRED FROM THE APP on 10 December 2026: the fine-tuned model
// (model-select-tuned.ts) is now the AI judge's only backup, and nothing in the app
// loads this file. It is kept as a yardstick for the evaluation scripts
// (npm run auto-eval, npm run auto-eval:tuned) and for docs/word-rules-explained.md.
//
// Sizes up a question WITHOUT a model call: the same scores the Haiku judge gives
// (src/agent/model-select.ts), worked out from the question's words and the last
// 3 earlier questions. Instant, free and the same every time.
//
// How it reads a question, in order:
//  0. Spelling mistakes in keywords are read as the keyword ("exprot" -> "export");
//     see "spelling mistakes" below.
//  1. A "yes, go ahead" continues the previous question: it gets that question's
//     scores, with context 5.
//  2. The scenario, from the first kind of word it finds: greeting (hello, thanks,
//     "what can you do"), deck (slides), dashboard (dashboard, chart), export
//     (Excel, CSV), root cause (why, what caused), analysis (compare, trend,
//     bottleneck, forecast), else lookup.
//  3. Reasoning, subtasks and output from the scenario, then from the details:
//     how many data areas it names (WIP, holds, equipment, yield…), whether a
//     lookup wants one value, a list or a grouped table, custom SQL, a
//     recommendation.
//  4. Context: 5 for a follow-up ("and for ETCH?", "why is it lower?", "export
//     that"), else 1. A follow-up that is only a lookup ("same for last month")
//     takes the scenario and scores of the question it follows.
// The scores follow the judge's own scale (its prompt is in model-select.ts) and
// were tuned against its answers: docs/auto-without-judge.md has the numbers.

import { estimateTokens, inputSizeScore, type Dimensions, type Scenario } from './budget.ts';
import type { Assessment as AppAssessment } from './model-select.ts';

/** The app's assessment shape, from the rules. */
export type Assessment = Omit<AppAssessment, 'method'> & { method: 'rules' };

/** Lower case, curly quotes straightened, hyphens and underscores read as spaces ("RF-65" = "rf 65"). */
const normalise = (s: string) => s.toLowerCase().replace(/[‘’`]/g, "'").replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

// ── words that decide the scenario ──────────────────────────────────────────
const GREETING = /^(hi+|hello|hey|hiya|yo|good (morning|afternoon|evening|day)|morning|thanks|thank you|thx|ty|cheers|bye|goodbye|see you|ok|okay|cool|great|nice|perfect|awesome|got it|understood|sounds good|brilliant|appreciate( it)?|much appreciated|many thanks)\b/;
const SMALL_TALK = /\b(how'?s it going|how are you|who (are|built|made) you|what (can|do) you (do|help)|help me with\??$|what are you|your name|are you an? (bot|human|person|robot|ai|machine)|who am i (talking|speaking|chatting) (to|with)|how (do|can|should) i use (this|you|it))\b/;
/** Words that ask for data or work: a message that has one is not just a greeting. */
const REQUEST = /\b(show|list|give|get|export|download|make|build|create|compare|find|investigate|check|tell me|count|plot|chart|send|put|prepare|run|write|break|rank|summari[sz]e|explain|describe|why|which|how many|how much|what'?s the|what (is|are|was|were))\b/;
const CONFIRM = /^(yes|yeah|yep|yup|sure|please do|go ahead|do it|go for it|proceed|continue|carry on|ok(ay)?,? (go ahead|do it|sure|please|proceed|continue))\b/;

const DECK = /\b(slides?|deck|presentation|power ?point|pptx?)\b/;
// A page that stays open and refreshes, by any name: a dashboard, a board, a screen.
const DASHBOARD = /\b(dashboards?|live view|wallboard|(kpi|status|hold|fab) board|(big|a|the|one) screen|page (i|we) can (refresh|keep|check|open)|refreshable)\b/;
const CHART = /\b(charts?|graphs?|plot|visuali[sz]e)\b/;
const EXPORT = /\b(excel|xlsx|spreadsheets?|csv|workbook|export|download|sheets?|(a|the|in a|as a) file)\b/;
const ROOT_CAUSE = new RegExp([
  /\b(root cause|why|how come|caus(e|ed|es|ing)|driv(ing|es|en)|behind|investigat\w*|diagnos\w*|dig into|dig in|common (factor|cause|thread)|are they related|find out (why|whether|if))\b/.source,
  /\bis it an? (tool|equipment|process|recipe) (issue|problem)/.source,
  // Asking why without "why": what went wrong, what's killing it, where it came from, what's to blame.
  /\b(went wrong|what'?s wrong|wrong with|killing|hurting|end(ed)? up with|going on with|what happened(?! to (lot|l ?\d))|what made|what'?s making|responsible for|source of|main (source|cause|driver|contributor|culprit)|culprit|came from|come from|coming from|in common|what explains|the reason (for|why|that)|what'?s the reason|to blame|led to|lead to|leading to|trigger(ed|s|ing)?|what changed|slowing( \w+)? down|the problem|something'?s (off|wrong)|look(ing)? into|drill (into|down)|get to the bottom|track(ing)? down|figure out (why|what|where)|work out (why|what|where))\b/.source,
  /\bwhere did (it|they|those|these|the \w+( \w+)?) go\b/.source,
].join('|'));
const ANALYSIS = new RegExp([
  /\b(compare|compared|comparison|vs|versus|against|correlat\w*|trend\w*|bottleneck|explain|summari[sz]e|summary|forecast|predict|should we|recommend\w*|expedite|prioriti[sz]e|at risk|outliers?|faster|slower|getting (better|worse)|improv\w*|growing|balanced|difference|impact|affect\w*)\b/.source,
  // Comparing without "compare": "lower yield than", "the bigger constraint", "weakest performer", "stable".
  // ("More than 2 days" is a threshold, not a comparison: a number after "than" doesn't count.)
  /\b(better|worse|higher|lower|bigger|smaller|more|less|longer|shorter)( \w+){0,3} than (?!\d)/.source,
  /\b(constraint|weakest|strongest|underperform\w*|outperform\w*|worst performer|best performer|stable|stability|consistent|keeping up|keep up|week over week|month over month|day over day|holding up|choke point|stands? out)\b/.source,
  // One tool to blame? "is it one etcher?", "tied to a particular scanner": the judge treats these as comparisons.
  /\b(is it|are they|tied to|due to|linked to|from) (just )?(one|a single|a particular|the same|one particular) (tool|etcher|scanner|chamber|prober|furnace|implanter|polisher|bench)/.source,
  // How something is going, and whether it lines up with something else.
  /\bhow did .+ go\b|\bhow (is|are|was|were|has|have) .+ (moving|trending|performing|developing|progressing)\b/.source,
  /\b(relationship|related to|linked to|lines? up with|tied to|depends? on|connection between)\b/.source,
  // What if, what next, where to focus, will we make it.
  /\b(what would happen|what if|would it help|if we (add|added|remove|removed|move|moved|stop|stopped|run|ran))\b|\bif .+ (stays|stay|remains) down\b/.source,
  /\b(where should|what should|should i|focus (on|next)|on track|going to (hit|make|meet|miss)|(hit|meet|make|miss) (the|our) (target|plan)|outlook|at the current rate|will we|big picture|overall)\b/.source,
].join('|'));

// ── details that move the scores ────────────────────────────────────────────
/** Data areas a question can name; each one is roughly one more tool call. */
const DOMAINS: [string, RegExp][] = [
  ['WIP', /\b(wip|queue|queued|stuck|waiting|moves|bottleneck)\b/],
  ['holds', /\b(holds?|held)\b/],
  // "down" as in a tool that is down, not "break down".
  ['equipment', /\b(tools?|equipment|scanners?|etchers?|chambers?|furnaces?|implanters?|polishers?|probers?|bench(es)?|downtime|(?<!break )down|uptime|availability|mtbf|mttr|pm|maintenance|running|oee|utili[sz]ation|[a-z]{3}\d{2})\b/],
  ['yield', /\b(yields?|probe|die|bimodal)\b/],
  ['defects', /\b(defects?|particles?|inspections?|scratch(es)?|residue|voids?|excursions?)\b/],
  ['throughput', /\b(throughput|outs|moved out|move out|ship|shipped|shipments?)\b/],
  ['lot history', /\b(cycle time|due date|due|history|route|process hours)\b/],
  ['products', /\b(products?|customers?|mcu 40lp|pmic 180|sensor 90|rf 65|drv 130)\b/],
  ['operators', /\boperators?\b/],
  ['the database', /\b(database|tables|schema)\b/],
];
const SQL = /\b(sql|query|queries|join)\b/;
const RECOMMEND = /\b(should we|should i|recommend\w*|expedite|prioriti[sz]e|at risk|what should|where should|focus (on|next))\b/;
/** A recommendation that weighs several things at once: deeper than a yes/no "should we". */
const BIG_DECISION = /\b(expedite|prioriti[sz]e|where should|focus (on|next)|what should we do)\b/;
const FORECAST = /\b(forecast|predict\w*|projection|will we|on track|going to (hit|make|meet|miss)|(hit|meet|make|miss) (the|our) (target|plan)|outlook|at the current rate)\b/;
const STRONG_ROOT_CAUSE = /\b(root cause|investigat\w*|diagnos\w*|find out|keeps|repeatedly|recurring|which (chamber|tool|scanner|etcher)|track(ing)? down|get to the bottom)\b/;
/** A grouped or ranked table: "by step", "top 5", "pareto", "per day", "for the last 10 days". */
const GROUPED = /\b(by|per) (step|steps|tool|tools|reason|reasons|product|products|area|areas|day|days|week|shift|lot|operator|equipment|type|chamber)\b|\btop \d+|\bpareto\b|\bmost\b|\bleast\b|\brank\w*|\bbreak ?down\b|\btrend\b|\bdistribution\b|\b(for|over) the (last|past) \d+|\blast \d+ (days|weeks)\b|\bdaily\b|\bhistory\b|\bwhere has (it|this lot) been\b|\b(ever|previously)\b|\bbefore\??$|\bfor (the|all|each) (scanners|etchers|tools|products|areas|steps)\b/;
/** One value: a count, a status, a yes/no. */
const SINGLE = /^(how many|how much|what'?s the (status|target|state|yield|count|oldest|newest|latest|total)|what is the (status|target|state|yield|count|oldest|total)|is |are there|does |did |has |any )|\bhow many\b|\b(oldest|newest)\b/;
const LIST = /\b(list|which|show|all|what are|who are)\b/;
/** One answer picked from a ranking: "which step has the most?". */
const TOP_ONE = /^(which|what) \w+( \w+)? (has|had|is|was|got|saw) the (most|least|highest|lowest|biggest|largest|smallest|worst|best)\b/;
/** A round-up of the fab's main numbers: several areas at once, kept short. */
const OVERVIEW = /\b(kpis?|fab health|health check|today'?s numbers|overview|snapshot|status report|morning report|state of the fab|(every|each) (tool|scanner|etcher|chamber|machine))\b/;
/** A deck kept small: fewer data pulls than a full review. */
const SHORT_DECK = /\b(short|brief|quick|few|one slide|single slide)\b/;
/** A query that combines tables: "lots that ran on both", "join", "with their yield". */
const SQL_JOIN = /\b(join|both|across|combine[sd]?|with their|and their)\b/;
const DESCRIBE = /\b(describe|what'?s in the database|what tables)\b/;
const BRIEF = /\b(bullets?|briefly|in short|one line|tl;?dr)\b/;

/** Signs a question leans on earlier ones: it starts like a follow-up, or points back at something. */
const FOLLOW_START = /^(and|but|also|now|then|so|what about|how about|same|only|just|instead|add|sort|filter|compare (it |them )?with|compared to|plus|what if|ok(ay)?,? (and|now|so|export|show|make|put|can))\b/;
const BACK_REF = /\b(those|them|they|these|its|it|their|that|this|there|same|above|previous|earlier|again|instead|double check)\b/;
const NOT_BACK_REF = /\bthis (week|month|year|morning|afternoon|evening|shift|quarter)\b|\bthat'?s all\b/g;

// ── spelling mistakes ───────────────────────────────────────────────────────
// A misspelt keyword ("exprot", "dashbord", "yeild") would be missed, and the
// question read as a plain lookup. So before the patterns above are tried, each
// word the rules don't know is compared with the keywords they look for, and read
// as one when it is a slip away, starting with the same letter:
//  - 5-7 letters: one slip (a letter changed, added or dropped, or two
//    neighbouring letters swapped): "exprot" -> "export";
//  - 8 letters or more: up to two slips: "investgate" -> "investigate";
//  - 3-4 letters: only two neighbouring letters swapped ("hlod" -> "hold"), since a
//    short word one letter from a keyword is often another real word;
//  - a few shorthands and common misspellings are listed outright ("wy", "dek").
// Words the rules already know, fab names, and real words a slip away from a
// keyword that mean something else ("field", not "yield") are never changed. If
// two keywords are equally close, the word is left as it is.

/** Keywords worth correcting to: words that decide the scenario, a data area or a lookup's shape. */
const KEYWORDS = `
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
`.trim().split(/\s+/);
/** Short keywords: corrected only when two neighbouring letters are swapped. */
const SHORT_KEYWORDS = ['why', 'how', 'top', 'wip', 'csv', 'hold', 'held', 'list', 'show', 'down', 'many', 'much', 'deck', 'plot', 'tool', 'find', 'give', 'make', 'xlsx', 'most'];
/** Shorthands and misspellings too far from the word for the rules above. */
const SPELLINGS: Record<string, string> = {
  wy: 'why', whi: 'why', whyy: 'why', hw: 'how', dek: 'deck', dck: 'deck', keps: 'keeps', compair: 'compare',
  thruput: 'throughput', thruputs: 'throughput', tput: 'throughput', mny: 'many', exel: 'excel', xcel: 'excel', xls: 'excel',
  pls: 'please', plz: 'please', u: 'you', r: 'are', ur: 'your',
};
/** Real words a slip away from a keyword that mean something else: never "corrected". */
const NOT_TYPOS = `
  where there their these field fields driver drivers drive expert experts factory lower prove proved pause paused worst weather
  setting different effect effects stock holes hole scanned etched detect detects slipped produce scheme protection stops
  county crate slice charm tread short abort given shown maker
`.trim().split(/\s+/);
/** The fab's own names (steps, areas, hold reasons, defect types, tools): never "corrected". */
const FAB_WORDS = `
  clean oxidation active litho etch implant anneal gate measure spacer deposition contact metal final wafer wafers probe
  diff metro test request issue issues engineering violation metrology pattern patterns vertical plasma bench lots priority normal completed
`.trim().split(/\s+/);

/** Every word the rules already know, the words inside their own patterns included. */
const KNOWN = new Set<string>([
  ...KEYWORDS, ...SHORT_KEYWORDS, ...NOT_TYPOS, ...FAB_WORDS, ...Object.values(SPELLINGS),
  ...[GREETING, SMALL_TALK, REQUEST, CONFIRM, DECK, DASHBOARD, CHART, EXPORT, ROOT_CAUSE, ANALYSIS, ...DOMAINS.map(([, re]) => re),
    SQL, RECOMMEND, BIG_DECISION, FORECAST, STRONG_ROOT_CAUSE, GROUPED, SINGLE, LIST, TOP_ONE, OVERVIEW, SHORT_DECK, SQL_JOIN, DESCRIBE, BRIEF, FOLLOW_START, BACK_REF, NOT_BACK_REF]
    .flatMap((re) => re.source.replace(/\\[a-zA-Z]/g, ' ').match(/[a-z]+/g) ?? []),
]);

/** Slips to turn a into b: a letter changed, added or dropped, or two neighbouring letters swapped. */
function slips(a: string, b: string): number {
  const w = b.length + 1;
  const d = new Array<number>((a.length + 1) * w).fill(0);
  for (let i = 0; i <= a.length; i++) d[i * w] = i;
  for (let j = 0; j <= b.length; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(d[(i - 1) * w + j]! + 1, d[i * w + j - 1]! + 1, d[(i - 1) * w + j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[(i - 2) * w + j - 2]! + 1);
      d[i * w + j] = v;
    }
  }
  return d[a.length * w + b.length]!;
}

/** A word without its plural ending, so "dashboard" and "dashboards" count as one keyword. */
const stem = (w: string) => w.replace(/(?<=(s|x|z|ch|sh))es$/, '').replace(/(?<!s)s$/, '');

/** The one keyword a word is a slip or two away from, or null if none, or if two different ones are equally close. */
function nearestKeyword(word: string): string | null {
  const most = word.length >= 8 ? 2 : 1;
  let best: string[] = [];
  let bestSlips = Infinity;
  for (const k of KEYWORDS) {
    if (Math.abs(k.length - word.length) > most) continue;
    // Typos rarely change the first letter; "field" is not a misspelt "yield". (A swap of the first two still counts.)
    if (k[0] !== word[0] && !(k[0] === word[1] && k[1] === word[0])) continue;
    const n = slips(word, k);
    if (n < bestSlips) [best, bestSlips] = [[k], n];
    else if (n === bestSlips) best.push(k);
  }
  if (!best.length || bestSlips > most) return null;
  // Equally close to a keyword and its plural ("dashboardd"): same meaning, so the plural's fine. Anything else: leave it.
  return new Set(best.map(stem)).size === 1 ? best.sort((a, b) => b.length - a.length)[0]! : null;
}

const swapped = (a: string, b: string) => a.length === b.length && a !== b && slips(a, b) === 1 && [...a].sort().join('') === [...b].sort().join('');

/** Reads misspelt keywords as the keywords they were meant to be (see above). Expects normalised text. */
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

type Shape = 'single' | 'list' | 'grouped' | 'describe' | 'multi' | 'overview' | 'sql';

interface Reading {
  scenario: Scenario;
  r: number; s: number; o: number;
  /** What the question asks for, in a few plain words. */
  what: string;
  /** A lookup with no words of its own about its shape: a follow-up can take its previous question's. */
  vague: boolean;
  shape?: Shape;
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const domainsIn = (t: string) => DOMAINS.filter(([, re]) => re.test(t)).map(([name]) => name);
const dataWords = (domains: string[]) => (domains.length ? list(domains.slice(0, 3)) : 'fab');

/** The question on its own: scenario and the three judged scores before context. */
function read(t: string): Reading {
  const domains = domainsIn(t);
  const n = domains.length;
  const about = dataWords(domains);
  const asks = (t.match(/\?/g) ?? []).length + (/, and (who|what|which|how|is|are|when)\b|\band if so\b/.test(t) ? 1 : 0);

  if ((GREETING.test(t) || SMALL_TALK.test(t)) && (SMALL_TALK.test(t) || !REQUEST.test(t.replace(GREETING, '')))) {
    return { scenario: 'greeting', r: 1, s: 1, o: 1, what: SMALL_TALK.test(t) ? 'small talk, no data needed' : 'a greeting or thanks, no data needed', vague: false };
  }
  if (DECK.test(t)) return { scenario: 'deck', r: 3, s: SHORT_DECK.test(t) ? 3 : 4, o: 5, what: `a slide deck of ${about} data`, vague: false };
  if (DASHBOARD.test(t)) return { scenario: 'dashboard', r: 3, s: 3, o: 4, what: `a dashboard of ${about} data`, vague: false };
  if (CHART.test(t)) return { scenario: 'dashboard', r: 2, s: 2, o: 4, what: `a chart of ${about} data`, vague: false };
  if (EXPORT.test(t)) return { scenario: 'export', r: 2, s: n >= 3 ? 3 : 2, o: 4, what: `an Excel export of ${about} data`, vague: false };
  if (ROOT_CAUSE.test(t)) {
    const strong = STRONG_ROOT_CAUSE.test(t) || n >= 3 || asks >= 2;
    return { scenario: 'root_cause', r: strong ? 5 : 4, s: 4, o: 3, what: n ? `finding why, across ${about} data and more` : 'finding why, across several data sources', vague: false };
  }
  if (ANALYSIS.test(t)) {
    if (RECOMMEND.test(t)) return { scenario: 'analysis', r: 4, s: BIG_DECISION.test(t) ? 4 : 3, o: 3, what: `a recommendation from ${about} data`, vague: false };
    if (FORECAST.test(t)) return { scenario: 'analysis', r: 3, s: 3, o: 2, what: `a forecast from ${about} data`, vague: false };
    const broad = /\b(state of the fab|overall|everything|whole fab|bottleneck|summari[sz]e|summary)\b/.test(t);
    const r = /\bcorrelat/.test(t) ? 4 : 3;
    return { scenario: 'analysis', r, s: n >= 2 || broad ? 3 : 2, o: BRIEF.test(t) ? 2 : 3, what: `comparing or explaining ${about} data`, vague: false };
  }
  // A lookup: how much it reads depends on the shape of the answer.
  const shape: Shape = SQL.test(t) && !/\bdatabase\b/.test(t) ? 'sql'
    : OVERVIEW.test(t) ? 'overview'
      : n >= 3 ? 'multi'
        : DESCRIBE.test(t) ? 'describe'
          : TOP_ONE.test(t) ? 'single'
            : GROUPED.test(t) ? 'grouped'
              : SINGLE.test(t) ? 'single'
                : 'list';
  const vague = shape === 'list' && !LIST.test(t);
  const extra = asks >= 2 ? 1 : 0;
  switch (shape) {
    // A query over one table is a lookup; one that combines tables is real work.
    case 'sql': return SQL_JOIN.test(t) || n >= 2
      ? { scenario: 'lookup', r: 3, s: 4, o: 2, what: 'a custom SQL query across tables', vague, shape }
      : { scenario: 'lookup', r: 2, s: 2, o: 2, what: 'a custom SQL query', vague, shape };
    case 'overview': return { scenario: 'lookup', r: 2, s: 3, o: 2, what: 'a round-up of the main fab numbers', vague, shape };
    case 'multi': return { scenario: 'lookup', r: 3, s: 3, o: 2, what: `figures from ${about} data`, vague, shape };
    case 'describe': return { scenario: 'lookup', r: 2, s: 2, o: 3, what: `a description of ${n ? about : 'the data'}`, vague, shape };
    case 'grouped': return { scenario: 'lookup', r: 2, s: 2 + extra, o: 2, what: `a grouped or ranked table of ${about} data`, vague, shape };
    case 'single': return { scenario: 'lookup', r: 1, s: 1 + extra, o: 1, what: `one value from ${about} data`, vague, shape };
    default: return { scenario: 'lookup', r: 1, s: 1 + extra, o: 2, what: `a short list from ${about} data`, vague, shape };
  }
}

/** Does this question lean on the earlier ones? */
function isFollowUp(t: string): boolean {
  if (FOLLOW_START.test(t)) return true;
  if (BACK_REF.test(t.replace(NOT_BACK_REF, ' '))) return true;
  // Short and names no data of its own: "which reason is growing fastest?"
  return t.split(' ').length <= 6 && domainsIn(t).length === 0;
}

/**
 * The rules' assessment of a question: the same shape as the judge's, so the tier,
 * the budget and the model line work unchanged. `earlier` is the last few questions,
 * oldest first. `spelling: false` reads the words exactly as typed (for comparisons).
 */
export function assessByRules(question: string, earlier: string[] = [], opts: { spelling?: boolean } = {}): Assessment {
  const started = Date.now();
  const t = opts.spelling === false ? normalise(question) : fixSpelling(normalise(question));
  const prior = earlier.length ? assessByRules(earlier.at(-1)!, earlier.slice(0, -1), opts) : null;
  const input = inputSizeScore(estimateTokens(question));
  const done = (scenario: Scenario, r: number, s: number, o: number, context: number, reason: string): Assessment => {
    const dims: Dimensions = { reasoning: clamp(r), subtasks: clamp(s), output: clamp(o), context, input };
    return { dims, scenario, reason, ms: Date.now() - started, method: 'rules' };
  };

  // "yes, go ahead": the work it agrees to is the previous question's. Not "yes, and show it by product":
  // anything after the "yes" that asks for something new is a new request.
  const rest = t.replace(CONFIRM, '');
  const asksMore = [REQUEST, DECK, DASHBOARD, CHART, EXPORT, ROOT_CAUSE, ANALYSIS, GROUPED].some((re) => re.test(rest)) || domainsIn(rest).length > 0;
  if (prior && prior.scenario !== 'greeting' && CONFIRM.test(t) && !asksMore && t.split(' ').length <= 6 && !t.includes('?')) {
    const d = prior.dims;
    return done(prior.scenario, d.reasoning, d.subtasks, d.output, 5, 'agrees to go on with the previous question');
  }

  const own = read(t);
  if (own.scenario === 'greeting') return done('greeting', 1, 1, 1, 1, own.what);
  if (!prior || !isFollowUp(t)) return done(own.scenario, own.r, own.s, own.o, 1, own.what);

  // A follow-up. If it is only a lookup, it usually reshapes the previous answer
  // ("same for last month", "only the etchers", "what about by product?").
  if (own.scenario === 'lookup' && prior.scenario !== 'greeting') {
    const d = prior.dims;
    // Filtering or sorting the earlier answer: "which of those", "only the etchers", "any below target?".
    const threshold = /\b(below|above|over|under) (target|spec|plan)\b/.test(t);
    const filters = threshold || /\b(those|them|they|these|only|just|sort|filter|which of)\b/.test(t);
    // One value: "how many of those…" counts, "any of them on hold?" checks. But "any below target?" filters a list.
    if (own.shape === 'single' && !own.vague && (/\bhow (many|much)\b/.test(t) || !threshold)) {
      return done('lookup', 1, own.s, 1, 5, `${own.what}, following on from earlier`);
    }
    // One more data pull: splitting an analysis further ("by product"), adding a data set ("add yield to it"),
    // or covering more than one thing from before ("for both").
    const more = (GROUPED.test(t) && (prior.scenario === 'analysis' || prior.scenario === 'root_cause'))
      || (/^(add|also add|plus|include)\b/.test(t) && domainsIn(t).length > 0)
      || /\b(both|each of them|all of them)\b/.test(t);
    const floor = filters || own.shape === 'grouped' ? 2 : 1;
    const r = Math.max(d.reasoning, floor);
    const s = Math.max(d.subtasks, floor) + (more ? 1 : 0);
    const o = prior.scenario === 'lookup' ? Math.max(d.output, own.vague ? 1 : own.o, floor) : d.output;
    return done(prior.scenario, r, s, o, 5, prior.scenario === 'lookup' ? 'a lookup that follows on from earlier' : 'more of the earlier work, taken further');
  }
  // A "why" about an answer already given starts from data already fetched: fewer new lookups.
  // A comparison of an earlier answer covers as much data as that answer did ("how does that compare with yesterday?").
  const s = own.scenario === 'root_cause' ? Math.min(own.s, 3) : own.scenario === 'analysis' ? Math.max(own.s, prior.dims.subtasks) : own.s;
  return done(own.scenario, own.r, s, own.o, 5, `${own.what}, following on from earlier`);
}

const clamp = (n: number) => Math.min(5, Math.max(1, Math.round(n)));

// Builds docs/explainers/fallback-architecture/index.html from the app's real numbers (fallback-trace.json, written by
// trace-fallback.ts). Usage (project folder): node docs/explainers/build/fallback-page.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const T = JSON.parse(readFileSync('docs/explainers/build/fallback-trace.json', 'utf8'));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ── flowchart pieces ────────────────────────────────────────────────────────
const lines = (x, y, t, small) => t.map((s, i) => `<text x="${x}" y="${y + i * 20}" text-anchor="middle" ${i || small ? 'class="s"' : 'class="h"'}>${esc(s)}</text>`).join('');
/** A box centred on cx; kind: '' plain, 'red' the fallback, 'ink' an end point, 'dash' measured or optional. */
const box = (cx, y, w, h, t, kind = '') => `<g class="n ${kind}"><rect x="${cx - w / 2}" y="${y}" width="${w}" height="${h}"/>${lines(cx, y + h / 2 + 6 - (t.length - 1) * 10, t)}</g>`;
const dia = (cx, cy, w, h, t) => `<g class="n"><path d="M${cx} ${cy - h / 2}L${cx + w / 2} ${cy}L${cx} ${cy + h / 2}L${cx - w / 2} ${cy}Z"/>${t.map((s, i) => `<text x="${cx}" y="${cy + 6 - (t.length - 1) * 10 + i * 20}" text-anchor="middle" class="h">${esc(s)}</text>`).join('')}</g>`;
const go = (d, kind = '') => `<path class="a ${kind}" d="${d}" marker-end="url(#${kind.includes('red') ? 'r' : 'k'})"/>`;
const tag = (x, y, s, anchor = 'start', kind = '') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="t ${kind}">${esc(s)}</text>`;
const fig = (w, h, label, body, caption) => `<figure><div class="scroll"><svg class="flow" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${body}</svg></div><figcaption>${caption}</figcaption></figure>`;

// 1. Who decides
const decide = fig(900, 1070, 'Flowchart: the AI judge decides when it is on and answers; otherwise the fine-tuned fallback model decides; if that cannot run, the default model answers.', [
  box(450, 10, 320, 62, ['A question on Auto', 'with up to 3 earlier questions']),
  go('M450 72V98'),
  dia(450, 150, 270, 104, ['Is the AI judge', 'switched on?']),
  go('M315 150H230V243'), tag(222, 142, 'Yes', 'end'),
  go('M585 150H740V268', 'red'), tag(596, 142, 'No: the fallback decides alone', 'start', 'red'),
  go('M230 230H640V268', 'dash'), tag(435, 223, 'the fallback starts too, so it is ready', 'middle'),
  dia(230, 300, 280, 110, ['Judge found down in', 'the last 60 seconds?']),
  go('M370 300H558', 'red'), tag(380, 291, 'Yes: skip the judge', 'start', 'red'),
  go('M230 355V393'), tag(240, 380, 'No'),
  box(230, 395, 260, 66, ['Ask the AI judge', 'Haiku 5.5, 8-second limit']),
  go('M230 461V478'),
  dia(230, 530, 250, 100, ['Usable answer?']),
  go('M355 530H505V335H558', 'red'), tag(366, 521, 'No', 'start', 'red'),
  tag(495, 428, 'One retry first,', 'end'), tag(495, 446, 'for a brief', 'end'), tag(495, 464, 'outage only', 'end'),
  go('M230 580V638'), tag(240, 612, 'Yes'),
  box(230, 640, 290, 66, ["The judge's scores win", "the fallback's pick is shown too"]),
  box(690, 270, 260, 92, ['Fallback model', 'fine-tuned bge-base, in the app', 'no AI call, about 70 ms'], 'red'),
  go('M690 362V418', 'red'),
  dia(690, 470, 220, 100, ['Did it run?']),
  go('M690 520V638', 'red'), tag(700, 585, 'Yes', 'start', 'red'),
  go('M800 470H868V983'), tag(806, 461, 'No'),
  box(690, 640, 260, 66, ["The fallback's scores", 'a kind of request + 4 scores'], 'red'),
  go('M230 706V776H288'), go('M690 706V776H612', 'red'),
  box(450, 745, 320, 62, ['Weighted score, then the tier rule', 'the same for both']),
  go('M450 807V833'),
  dia(450, 890, 300, 110, ['Judge down, and', 'the pick is Fast?']),
  go('M300 890H252'), tag(292, 881, 'Yes', 'end'),
  box(135, 857, 230, 66, ['One tier up: Balanced', 'Fast uses Haiku, down too']),
  go('M135 923V1018H288'),
  go('M450 945V983'), tag(460, 970, 'No'),
  box(450, 985, 320, 66, ['Fast, Balanced or Deep answers', 'with a budget in dollars'], 'ink'),
  box(770, 985, 250, 66, ['The default model answers', 'Opus 5.5, on middling scores'], 'ink'),
].join(''), 'Red is the fallback’s path. “Down” covers timeouts, rate limits, a spent budget, a refused key and server errors. If someone picks a model by hand, the same scoring still runs, but only to set the budget.');

// 2. Inside the model, with the first question's real numbers
const q = T[0];
const one = (p) => Math.round(100 * Math.max(...p));
const heads = [
  ['Kind', '7 choices', 'root cause', `${one(q.p.scenario)}%`], ['Reasoning', '1 to 5', q.raw.reasoning.toFixed(2), `→ ${q.dims.reasoning}`], ['Subtasks', '1 to 5', q.raw.subtasks.toFixed(2), `→ ${q.dims.subtasks}`],
  ['Output', '1 to 5', q.raw.output.toFixed(2), `→ ${q.dims.output}`], ['Context', '1 to 5', `${one(q.p.context)}% sure`, `→ ${q.dims.context}`],
];
const hx = [85, 231, 377, 523, 669];
const inside = fig(900, 1010, 'Flowchart: text becomes word pieces, passes through twelve layers, becomes 768 numbers, five heads read them, and the formula gives a tier.', [
  box(377, 10, 420, 46, [q.q]),
  go('M377 56V88'),
  box(377, 90, 420, 64, ['Tokeniser: split into word pieces', `${q.ids.length} pieces here, 256 at most`]),
  go('M377 154V186'),
  box(377, 188, 420, 64, ['Word table: look up each piece', '30,522 rows of 768 numbers, plus its position']),
  go('M377 252V300'),
  `<rect class="wrap" x="127" y="280" width="500" height="212"/>`, tag(617, 303, '12 layers, one after another', 'end'),
  box(377, 318, 420, 62, ['Attention: each piece looks at the others', '12 views at once, so “dip” is read with “yield”']),
  go('M377 380V408'),
  box(377, 410, 420, 62, ['Feed-forward: rework each piece', '768 → 3,072 → 768 numbers']),
  go('M377 492V524'),
  box(377, 526, 420, 64, ['Keep the first piece: 768 numbers', 'the meaning of the whole question'], 'red'),
  ...hx.map((x) => go(`M377 590V616H${x}V640`, 'red')),
  ...heads.map((h, i) => box(hx[i], 642, 134, 60, [h[0], h[1]])),
  box(815, 642, 134, 60, ['Input', 'measured'], 'dash'),
  ...hx.map((x) => go(`M${x} 702V732`)), go('M815 702V732'),
  ...heads.map((h, i) => `<g><text x="${hx[i]}" y="752" text-anchor="middle" class="s">${h[2]}</text><text x="${hx[i]}" y="776" text-anchor="middle" class="h">${h[3]}</text></g>`),
  `<g><text x="815" y="752" text-anchor="middle" class="s">10 tokens</text><text x="815" y="776" text-anchor="middle" class="h">→ ${q.dims.input}</text></g>`,
  ...[...hx, 815].map((x) => `<path class="a" d="M${x} 786V806H450"/>`), go('M450 806V828'),
  box(450, 830, 620, 64, ['0.3 × 4 + 0.25 × 4 + 0.2 × 3 + 0.15 × 1 + 0.1 × 1 = 3.05', 'the weighted score']),
  go('M450 894V926'),
  box(450, 928, 420, 64, ['Deep: Opus 5.5', 'a root-cause question, at 2.6 or more'], 'ink'),
  tag(650, 127, 'A long question loses its end.'),
  tag(650, 214, 'Frozen in training, so rare'), tag(650, 233, 'words keep their meaning.'),
  tag(650, 345, 'Each layer adds context.'), tag(650, 364, 'These are the numbers that'), tag(650, 383, 'fine-tuning changed.'),
  tag(650, 552, 'One fixed-size list, however'), tag(650, 571, 'long the question is.'),
].join(''), 'The numbers are what the app’s model gives for this exact question. Each of the five readers (“heads”) is one small table of weights: multiply, add up, and turn the result into chances that total 100%.');

// 3. From questions to the app
const c = [135, 450, 765];
const made = fig(900, 660, 'Flowchart: Claude agents write questions, repeats are removed, the AI judge scores them, they are split into three sets, the model trains, the best pass is kept, exported, stored in 8 bits, tested and put in the app.', [
  box(c[0], 10, 230, 66, ['Claude agents write', 'MES and general questions']), go('M250 43H333'),
  box(c[1], 10, 230, 66, ['Drop repeats', 'and near-copies of tests']), go('M565 43H648'),
  box(c[2], 10, 230, 66, ['The AI judge scores all', 'asked exactly as in the app']),
  go('M765 76V118H135V158'), go('M765 118H450V158'), go('M765 118V158'),
  box(c[0], 160, 230, 66, ['Training: 22,195', 'the model learns from these'], 'red'),
  box(c[1], 160, 230, 66, ['Validation: 2,813', 'checks each pass']),
  box(c[2], 160, 230, 66, ['Test: 1,981', 'never seen in training']),
  go('M135 226V288', 'red'), go('M450 226V288'),
  box(c[0], 290, 230, 72, ['Fine-tune bge-base', '5 passes over the questions'], 'red'),
  box(c[1], 290, 230, 72, ["Same tier as the judge?", 'through the app’s formula']),
  go('M250 312H333', 'red'), tag(291, 304, 'each pass', 'middle'), go('M335 342H252'), tag(293, 363, 'next pass', 'middle'),
  go('M450 362V418'),
  box(c[1], 420, 230, 66, ['Keep the best pass', 'the 5th: 88.7%']), go('M335 453H252'),
  box(c[0], 420, 230, 66, ['Convert to ONNX', '435 MB, full precision']), go('M135 486V568'),
  go('M765 226V528H450V568'),
  box(c[0], 570, 230, 72, ['Store weights in 8 bits', '111 MB, full-precision sums']), go('M250 606H333'),
  box(c[1], 570, 230, 72, ['Score the test set', 'through the app’s own code']), go('M565 606H648', 'red'),
  box(c[2], 570, 230, 72, ['In the app', '90.2% on MES questions'], 'ink'),
].join(''), 'The test set only touches the process at the very end. The MES and general test questions had their own writers, and training questions too close to any test question were dropped.');

// 4. One training step
const step = fig(900, 300, 'Flowchart of one training step: 16 questions, the model, six heads, compare with the judge, work out corrections, adjust, repeat.', [
  box(c[0], 20, 230, 72, ['Take 16 questions', 'of similar length']), go('M250 56H333'),
  box(c[1], 20, 230, 72, ['Run bge-base', '768 numbers for each'], 'red'), go('M565 56H648'),
  box(c[2], 20, 230, 72, ['Six heads guess', 'chances for every score']), go('M765 92V186'),
  box(c[2], 188, 230, 72, ["Compare with the judge", 'cross-entropy loss']), go('M650 224H567'),
  box(c[1], 188, 230, 72, ['Trace the error back', 'backpropagation']), go('M335 224H252'),
  box(c[0], 188, 230, 72, ['Nudge the weights', 'AdamW, a tiny step each']), go('M135 188V94', 'red'),
  tag(148, 146, '1,388 times a pass, 6,940 in all'),
].join(''), 'The sixth head guesses the tier itself. It only helps the model learn; the app ignores it.');

// ── the hero: the question's real 768 numbers ───────────────────────────────
const top = Math.max(...q.v.map(Math.abs));
const levels = {};
q.v.forEach((v, i) => { const k = `${v >= 0 ? 'p' : 'n'}${Math.min(5, Math.ceil(5 * Math.sqrt(Math.abs(v) / top)) || 1)}`; (levels[k] ??= []).push(`M${(i % 32) + 0.04} ${Math.floor(i / 32) + 0.04}h.92v.92h-.92z`); });
const heat = `<svg viewBox="0 0 32 24" role="img" aria-label="The question's 768 numbers as squares: red above zero, black below, stronger colour for bigger numbers">${Object.entries(levels).map(([k, d]) => `<path d="${d.join('')}" fill="var(--${k[0] === 'p' ? 'red' : 'ink'})" fill-opacity="${k[1] / 5}"/>`).join('')}</svg>`;

// ── the score line ──────────────────────────────────────────────────────────
const X = (s) => 20 + (s - 1) * 215;
const band = (y, cuts, name, marks) => {
  const e = [1, ...cuts, 5];
  return `<text x="20" y="${y - 12}" class="h">${name}</text>${['Fast', 'Balanced', 'Deep'].map((t, i) => `<rect x="${X(e[i])}" y="${y}" width="${X(e[i + 1]) - X(e[i])}" height="44" class="b${i}"/><text x="${(X(e[i]) + X(e[i + 1])) / 2}" y="${y + 28}" text-anchor="middle" class="h b${i}t">${t}</text>`).join('')}${cuts.map((k) => `<text x="${X(k)}" y="${y + 64}" text-anchor="middle" class="h">${k}</text>`).join('')}${marks.map(([s, t, a]) => `<path d="M${X(s)} ${y - 2}v-12" class="a"/><circle cx="${X(s)}" cy="${y - 2}" r="5" class="dot"/><text x="${X(s) + (a === 'end' ? -8 : 8)}" y="${y - 12}" text-anchor="${a ?? 'start'}" class="t">${t}</text>`).join('')}`;
};
const scoreLine = `<figure><div class="scroll"><svg class="flow" viewBox="0 0 900 260" role="img" aria-label="Score line from 1 to 5. Most questions: Fast below 1.8, Balanced to 3.4, Deep above. Root cause: Deep from 2.6.">${band(40, [1.8, 3.4], 'Most questions', [[2.5, 'the cycle-time comparison, 2.5']])}${band(170, [1.8, 2.6], 'Root-cause questions', [[3.05, 'the yield dip, 3.05'], [2.25, 'the lot on hold, 2.25', '']])}</svg></div><figcaption>A root-cause question reaches Deep sooner, because it needs the strongest model most. Until 15 December, Deep started at 3.0 for everything, right where many questions sat.</figcaption></figure>`;

// ── tables ──────────────────────────────────────────────────────────────────
const table = (head, rows, cls = 'stack') => `<table class="${cls}"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const KIND = { root_cause: 'Root cause', lookup: 'Lookup', analysis: 'Analysis', dashboard: 'Dashboard', greeting: 'Greeting' };
const examples = table(['Question', 'Kind', 'Reasoning', 'Subtasks', 'Output', 'Context', 'Score', 'Tier'], T.map((o) => [
  `${esc(o.q)}${o.earlier.length ? `<small>after “${esc(o.earlier[0])}”</small>` : ''}`, KIND[o.scenario], o.dims.reasoning, o.dims.subtasks, o.dims.output, o.dims.context, o.score.toFixed(2), `<b>${o.tier}</b>`,
]));
const bar = (name, n, v, judge) => `<div class="acc"><span>${name}<small>${n} questions</small></span><u><i style="width:${v}%"></i><s style="left:${judge}%"></s></u><b>${v}%</b></div>`;

const html = `<!DOCTYPE html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fallback architecture</title>
<meta name="claude:search" content="A detailed architecture guide to the fallback that picks a model on FabInsight's Auto when the AI judge is off or down. Flowcharts show who decides, what happens inside the fine-tuned bge-base embedding model, how scores become Fast, Balanced or Deep, and how the model was fine-tuned and tested. Black, white and red technical explainer with real numbers, tables and diagrams; also known as a system design page or model card.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..800&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#fff,#0e0e0e);--ink:light-dark(#111,#f1f1f1);--grey:light-dark(#5f5f64,#a3a3a8);--line:light-dark(#dcdcdc,#333337);--soft:light-dark(#f3f3f3,#1a1a1c);--red:light-dark(#e4002b,#ff3b5c);--on:light-dark(#fff,#0e0e0e)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
html{scroll-padding-top:72px}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.55 Archivo,system-ui,sans-serif;overflow-x:clip;border-top:12px solid var(--ink)}
header,section,nav{max-width:1240px;margin:auto;padding-inline:max(4vw,16px)}
header{padding-block:clamp(20px,3vw,40px)}
h1,h2,.fig{font-stretch:112%;font-weight:800;line-height:1.05;margin:0;text-wrap:balance}
h1{font-size:clamp(32px,5vw,52px)}h2{font-size:clamp(26px,3vw,36px);margin-bottom:14px}
h3{font-size:19px;font-weight:700;margin:32px 0 8px}
p,ul{max-width:68ch;margin:0 0 14px}ul{padding-left:20px}li{margin-bottom:6px}
.lead{font-size:clamp(17px,1.6vw,20px);margin-top:14px}
a{color:inherit;text-decoration-color:var(--red);text-underline-offset:3px}
code{font-size:.9em;overflow-wrap:anywhere}small{display:block;color:var(--grey);font-size:14px;font-weight:400;line-height:1.4}
.scroll{overflow-x:auto}.scroll a{flex:none}
nav{scrollbar-width:none;display:flex;gap:4px 22px;border-block:1px solid var(--line);background:var(--bg)}
nav a{padding:12px 0;min-height:44px;text-decoration:none;font-weight:600}nav a:hover{color:var(--red)}
a:focus-visible{outline:3px solid var(--red);outline-offset:2px}
section{display:grid;grid-template-columns:200px minmax(0,1fr);gap:0 40px;padding-block:clamp(36px,5vw,68px);border-bottom:1px solid var(--line)}
.fig{font-size:clamp(40px,4.6vw,56px);color:var(--red);font-variant-numeric:tabular-nums}.fig small{font-stretch:100%;margin-top:8px;font-size:15px}
.hero{display:grid;grid-template-columns:1.1fr 1.25fr 1fr;gap:18px 32px;margin-top:28px;padding-top:20px;border-top:3px solid var(--ink);align-items:start}
.hero h2{font-size:17px;font-stretch:100%;line-height:1.3;margin:0 0 10px}.hero .q{font-stretch:112%;font-weight:800;font-size:clamp(22px,2.4vw,30px);line-height:1.15;margin:0 0 16px}
.chips{display:flex;flex-wrap:wrap;gap:5px}.chips span{border:1.5px solid var(--ink);padding:2px 8px;font-weight:600;font-size:15px}
.hero svg{display:block;width:100%}
.read{display:grid;grid-template-columns:1fr auto;gap:5px 12px;margin:0}.read dt,.read dd{margin:0;border-bottom:1px solid var(--line);padding-bottom:5px}.read dd{font-weight:700;text-align:right}
.res{background:var(--red);color:var(--on);padding:12px 14px;margin-top:14px;font-stretch:112%;font-weight:800;font-size:24px;line-height:1.15}.res small{color:inherit;font-stretch:100%;font-size:15px}
figure{margin:24px 0}figcaption{color:var(--grey);font-size:15px;max-width:72ch;margin-top:10px}
.flow{display:block;width:100%;min-width:660px;height:auto}
.flow text{fill:currentColor;font-family:Archivo,system-ui,sans-serif}.flow .h{font-size:17px;font-weight:700}.flow .s{font-size:15px;opacity:.85}.flow .t{font-size:15px;fill:var(--grey)}.flow .t.red{fill:var(--red);font-weight:600}
.n rect,.n path{fill:var(--bg);stroke:var(--ink);stroke-width:2}.n.red rect{stroke:var(--red);stroke-width:3.5}.n.ink rect{fill:var(--ink)}.n.ink text{fill:var(--bg)}.n.dash rect{stroke-dasharray:6 5}
.wrap{fill:var(--soft)}.a{fill:none;stroke:var(--ink);stroke-width:2}.a.red{stroke:var(--red);stroke-width:3}.a.dash{stroke-dasharray:6 5;stroke:var(--grey)}
.dot{fill:var(--ink)}.b0{fill:var(--soft)}.b1{fill:var(--line)}.b2{fill:var(--red)}.flow .b2t{fill:var(--on)}
table{border-collapse:collapse;width:100%;font-size:16px;font-variant-numeric:tabular-nums;margin:14px 0 22px;border-top:3px solid var(--ink)}
th,td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:14px;color:var(--grey);font-weight:600}
tr.on td{font-weight:700}tr.on td:first-child{color:var(--red)}
.acc{display:grid;grid-template-columns:minmax(150px,220px) minmax(0,1fr) 76px;gap:14px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)}
.acc span{font-weight:700}.acc u{display:block;height:30px;background:var(--soft);position:relative;text-decoration:none}.acc i{display:block;height:100%;background:var(--ink)}.acc.main i{background:var(--red)}.acc s{position:absolute;top:-5px;bottom:-5px;width:3px;background:var(--grey)}.acc b{font-size:22px;font-stretch:112%;font-weight:800}
@media(min-width:900px){nav{position:sticky;top:0;z-index:1}}
@media(max-width:1060px){section{grid-template-columns:minmax(0,1fr);gap:14px}.fig{display:flex;gap:14px;align-items:baseline}.fig small{margin:0}}
@media(max-width:899px){.hero{grid-template-columns:1fr 1fr}.hero>:first-child{grid-column:1/-1}}
@media(max-width:600px){table{font-size:15px}.stack thead{display:none}.stack tr{display:grid;padding-block:10px;border-bottom:1px solid var(--line)}.stack td{display:flow-root;border:0;padding:3px 0;padding-inline-start:8em;text-align:start}.stack td::before{content:attr(data-l);float:inline-start;width:7.5em;margin-inline-start:-8em;white-space:normal;color:var(--grey);font-weight:400}.stack td:empty{display:none}.hero{grid-template-columns:minmax(0,1fr)}.acc{grid-template-columns:minmax(0,1fr) 76px}.acc u{grid-column:1/-1;grid-row:2}}
</style>
<script>new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true})</script>
</head><body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><marker id="k" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--ink)"/></marker><marker id="r" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--red)"/></marker></defs></svg>
<header>
<h1>How Auto’s fallback works</h1>
<p class="lead">When the AI judge is off or down, a small fine-tuned model inside the app decides whether Fast, Balanced or Deep should answer. It makes no AI call, takes about 70 milliseconds, and picks the same tier as the judge on <b>90.2%</b> of MES questions it had never seen.</p>
<div class="hero">
<div><h2>It reads the question</h2><p class="q">${esc(q.q)}</p><h2>as ${q.ids.length} word pieces</h2><div class="chips">${q.pieces.map((p) => `<span>${esc(p)}</span>`).join('')}</div></div>
<div><h2>turns it into 768 numbers that hold its meaning</h2>${heat}<small style="margin-top:8px">The real numbers for this question. Red is above zero, black below. No single square means anything on its own.</small></div>
<div><h2>and fills in the judge’s scoring sheet</h2><dl class="read"><dt>Kind of request</dt><dd>root cause</dd><dt>Reasoning</dt><dd>${q.dims.reasoning}</dd><dt>Subtasks</dt><dd>${q.dims.subtasks}</dd><dt>Output</dt><dd>${q.dims.output}</dd><dt>Context</dt><dd>${q.dims.context}</dd><dt>Input (measured)</dt><dd>${q.dims.input}</dd></dl><div class="res">Deep<small>score 3.05, answered by Opus 5.5</small></div></div>
</div>
</header>
<nav class="scroll" aria-label="Sections"><a href="#who">Who decides</a><a href="#inside">Inside the model</a><a href="#tier">Scores to tier</a><a href="#base">The base model</a><a href="#tuning">Fine-tuning</a><a href="#helped">What helped</a><a href="#accuracy">Accuracy</a><a href="#files">Files and limits</a></nav>

<section id="who"><div class="fig">60 s<small>how long a judge that is down gets skipped</small></div><div>
<h2>The judge decides when it can, the fallback when it can’t</h2>
<p>The <b>AI judge</b> is a short call to Haiku 5.5 that scores the question. The <b>fallback</b> fills in the same scoring sheet without a call. Whoever fills it in, the same formula turns it into a tier.</p>
<p><b>On this laptop the judge has been switched off since 14 December, so the fallback decides every question on its own.</b> The switch is on the admin page.</p>
${decide}
</div></section>

<section id="inside"><div class="fig">768<small>numbers for every question, long or short</small></div><div>
<h2>Text goes in, five readings come out</h2>
<p>The model is an <b>embedding model</b>: it turns text into a fixed list of numbers, so that questions with similar meanings get similar numbers. Fine-tuning taught it which of those meanings need more work.</p>
${inside}
<h3>How each reading is taken</h3>
<ul><li><b>Kind of request:</b> the likeliest of seven: greeting, lookup, analysis, root cause, Excel export, dashboard or slide deck.</li>
<li><b>Reasoning, subtasks and output:</b> the average of 1 to 5, weighted by the chances, then rounded. Here subtasks was 84% “4” and 16% “3”, so 3.84 becomes 4.</li>
<li><b>Context:</b> the likeliest score, not an average. The judge nearly always says 1 or 5, and an average would land on a 3 it rarely uses.</li>
<li><b>Input:</b> not guessed. It comes from the question’s length: up to 40 tokens scores 1, and over 3,000 scores 5.</li></ul>
</div></section>

<section id="tier"><div class="fig">3.4<small>where Deep starts, or 2.6 for root cause</small></div><div>
<h2>One formula turns the readings into a tier</h2>
${table(['Reading', 'Weight', 'A 1 means', 'A 5 means'], [
  ['<b>Reasoning</b>', '30%', 'Read one value', 'Root cause across several sources'],
  ['<b>Subtasks</b>', '25%', 'One data lookup', 'Many lookups, or custom SQL'],
  ['<b>Output</b>', '20%', 'One fact', 'A slide deck'],
  ['<b>Context</b>', '15%', 'Stands alone', 'Makes no sense without the earlier questions'],
  ['<b>Input</b>', '10%', 'Up to 40 tokens', 'Over 3,000 tokens'],
])}
<p>Context counts only from 4, a real follow-up. Below that it counts as 1, so a question gets about the same tier late in a chat as in a new one.</p>
${scoreLine}
<p><b>Fast</b> is Haiku 5.5, <b>Balanced</b> is Sonnet 5.5 and <b>Deep</b> is Opus 5.5 at high effort. The kind of request and the scores also set the budget: the yield question is planned as ${q.steps} model calls costing about $${q.cost.toFixed(2)} in a new chat, and a 1.5 times margin makes its budget $${q.budget.toFixed(2)}.</p>
<h3>Six questions through the app’s own code</h3>
${examples}
</div></section>

<section id="base"><div class="fig">109M<small>adjustable numbers inside bge-base</small></div><div>
<h2>It starts from bge-base, a ready-made language model</h2>
<p><b>bge-base-en-v1.5</b> comes from BAAI, a research institute, under the free MIT licence. It’s a BERT-type model: 12 layers, 12 attention views per layer, and 768 numbers per word piece. Straight from BAAI it understands English but has no idea what is hard work for our fab agent.</p>
<h3>Why this one</h3>
${table(['Model, fine-tuned', 'Size in the app', 'MES', 'General', 'Both'], [
  ['bge-small', '34 MB', '89.0%', '79.8%', '86.4%'], ['bge-base (in the app)', '111 MB', '90.2%', '82.6%', '88.1%'], ['ModernBERT', '150 MB', '89.2%', '83.9%', '87.7%'], ['bge-large', '336 MB', '89.4%', '83.3%', '87.6%'],
]).replace('<tr><td>bge-base', '<tr class="on"><td>bge-base')}
<p>The three bigger models are level: gaps of a point or so are within luck. bge-base is the smallest and fastest of them. bge-small and bge-large trained on the 19,295 questions available at the time, the other two on all 22,195.</p>
</div></section>

<section id="tuning"><div class="fig">22,195<small>questions it learned from</small></div><div>
<h2>Fine-tuning taught it to copy the judge</h2>
<p>The method is called <b>knowledge distillation</b>: a big model (the teacher, Haiku 5.5) answers thousands of examples, and a small model (the student, bge-base) learns to give the same answers. The small one then works alone, for free.</p>
${made}
<h3>What it learned from</h3>
${table(['Training questions', 'About'], [
  ['<b>15,428</b>', 'MES: operators, engineers, managers and MES developers, at wafer fabs and other kinds of plant, some with typos and messy wording'],
  ['<b>6,767</b>', 'General questions only lightly related to MES: explanations, emails, sums, Excel, code, small talk'],
])}
<p>About a third (7,630) come later in a chat, so the model learned to spot follow-ups. By the judge’s answers, 44% are Fast, 43% Balanced and 13% Deep. The judge’s scoring cost about $5.50 in all, test questions included.</p>
<h3>One training step</h3>
${step}
<h3>The methods and settings used</h3>
${table(['What', 'Setting', 'Why'], [
  ['<b>Type of training</b>', 'Full fine-tuning: about 85 million of the 109 million numbers were adjusted', 'In the first tests, bge-small with only a classifier on top matched the judge on 76 of 100 new everyday questions. Fully fine-tuned, it matched 96'],
  ['<b>Frozen part</b>', 'The word table, 23 million numbers', 'Rare words and typos keep the meaning BAAI gave them'],
  ['<b>Several goals at once</b>', 'Six heads, all counted equally: kind, four scores, and the tier', 'Learning the whole scoring sheet teaches more than the tier alone'],
  ['<b>Error measure</b>', 'Cross-entropy: small when the judge’s answer got a high chance, large when it got a low one', 'It rewards being sure and right, and punishes being sure and wrong'],
  ['<b>Shared answers</b>', 'Where the judge scored a question 2 or 3 times (4,594 questions), each answer counts for its share', 'The model learns where the judge itself wavers'],
  ['<b>Optimiser</b>', 'AdamW, weight decay 0.01, corrections capped at 1.0', 'The usual choice for this kind of model; keeps training steady'],
  ['<b>Learning rate</b>', '0.00003 for the model, 0.001 for the heads; rises over the first 10% of steps, then falls to zero', 'Gentle on what the model already knows, faster on heads that start from nothing'],
  ['<b>Dropout</b>', '10% of the 768 numbers blanked at random', 'Stops the heads leaning on any single number'],
  ['<b>Passes and batches</b>', '5 passes, 16 questions at a time, 256 word pieces at most', 'Gains had almost stopped by the third pass'],
  ['<b>Tools</b>', 'PyTorch and sentence-transformers, 2 h 23 min on a cloud machine’s processor', 'No graphics card needed'],
])}
<h3>How each pass improved it</h3>
${table(['Pass', 'Error on training questions', 'Same tier as the judge, on validation'], [['1', '4.43', '86.5%'], ['2', '2.53', '88.2%'], ['3', '1.86', '88.5%'], ['4', '1.42', '88.6%'], ['<b>5, kept</b>', '1.13', '<b>88.7%</b>']], '')}
<h3>Packing it for the app</h3>
<p>The trained model is converted to <b>ONNX</b>, a standard format that runs without Python. Its 72 weight tables and the word table are stored in 8 bits instead of 32, which cuts 435 MB to 111 MB. They turn back into ordinary numbers for the sums, so only the stored weights are rounded. The usual 8-bit method also rounds every step in between, and that changed the readings on 12 to 19% of the questions checked.</p>
</div></section>

<section id="helped"><div class="fig">+18<small>points on MES questions since 14 December</small></div><div>
<h2>Better questions and better rules did most of the work</h2>
${table(['Change', 'What it gave'], [
  ['8,833 more MES questions, some asked late in a chat', 'MES from 71.9% to about 83%'],
  ['Deep from 3.4, or 2.6 for root cause', '3 to 4 points'],
  ['6,767 general questions', 'General from 76% to about 83%'],
  ['Counting context only for real follow-ups', '1 to 1.5 points on MES'],
  ['A bigger model: bge-base instead of bge-small', '1 to 2 points'],
])}
<h3>Tried, with no clear gain</h3>
<ul><li>Twice as many questions of the same kind</li><li>bge-large, three times the size of bge-base</li><li>Teaching it the judge’s written reasons as well</li><li>Averaging two models: about 1 point at best in earlier rounds, for twice the size and time</li></ul>
</div></section>

<section id="accuracy"><div class="fig">90.2%<small>same tier as the judge on MES questions</small></div><div>
<h2>It matches the judge on nine MES questions in ten</h2>
<p>Each test question was scored three times by the judge. The fallback is right when it picks the tier that at least two of those gave. All 1,981 were run again for this page, through the app’s own code.</p>
${bar('MES', 808, 90.2, 96.7).replace('acc', 'acc main')}${bar('General', 317, 82.6, 95.6)}${bar('MES + general', '1,125', 88.1, 96.4)}${bar('Earlier rounds’ test', 856, 91.5, 98)}
<p style="margin-top:14px"><small>The grey line is how often the judge agrees with itself (96 to 98%), about the most any copy of it can reach.</small></p>
<ul><li><b>On your own questions, expect 88 to 91%.</b> The same training from another random start scored 88.5% on MES.</li>
<li><b>MES misses are near misses.</b> Of 79, 45 picked one tier too small and 34 one tier too big. None was off by two tiers.</li>
<li><b>More than half of them are close calls.</b> In 46 of the 79, the score was within 0.3 of a cut-off, where one point on one reading can change the tier.</li></ul>
</div></section>

<section id="files"><div class="fig">111 MB<small>the whole model, inside the app</small></div><div>
<h2>Where it lives, and what it can’t do</h2>
${table(['File', 'What it does'], [
  ['<code>src/agent/model-select.ts</code>', 'Decides between the judge and the fallback (the first flowchart)'],
  ['<code>src/agent/model-select-tuned.ts</code>', 'Runs the fine-tuned model and takes the readings (the second flowchart)'],
  ['<code>src/agent/budget.ts</code>', 'The formula, the cut-offs and the budget'],
  ['<code>src/agent/agent.ts</code>', 'Steps up a tier when Haiku is down, then sends the question to the chosen model'],
  ['<code>src/agent/settings.ts</code>', 'The AI judge switch on the admin page'],
  ['<code>models/fine-tuned-bge-base/</code>', 'The model, its word list and the five heads'],
  ['<code>data/experiments/finetune-r5/finetune-v7.py</code>', 'The training script'],
])}
<h3>Limits</h3>
<ul><li><b>It copies the judge, mistakes included.</b> It can’t be better than its teacher.</li>
<li><b>79% of the training questions have one judge answer.</b> Where the judge wavers, it learned whichever answer it happened to get.</li>
<li><b>Claude agents wrote the test questions too.</b> Real questions from your users are the best next check.</li>
<li><b>It reads 256 word pieces at most.</b> Longer questions lose their end.</li>
<li><b>It is only on this laptop so far.</b> Nothing has been committed or deployed to the live site.</li></ul>
</div></section>
</body></html>
`;
mkdirSync('docs/explainers/fallback-architecture', { recursive: true });
writeFileSync('docs/explainers/fallback-architecture/index.html', html);
console.log(`${(html.length / 1024).toFixed(0)} KB`);
